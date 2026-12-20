// SPDX-License-Identifier: GPL-2.0-or-later

import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Graphene from 'gi://Graphene';
import Meta from 'gi://Meta';

// without mipmaps the filter reads every texel, so tiny previews use the stock path
const MAX_FOOTPRINT = 16;
const MAX_TEXTURE_SIZE = 8192;
// unused copies are kept for a while so reopening the overview is instant
const KEEP_ALIVE_SECONDS = 10;
// previews that stop moving are redrawn at full quality after this delay
const SETTLE_MS = 120;
// gives up on staying last if another effect keeps moving after this one
const MAX_REORDERS = 3;

const DECLARATIONS = `
uniform vec2 crisp_size;
uniform vec2 crisp_footprint;
uniform float crisp_level;
`;

// glsl es 1.00, used by the gles2 driver, has no textureLod in fragment shaders
const FETCH_LEVEL = `
vec4 crisp_fetch(sampler2D s, vec2 uv) { return textureLod(s, uv, crisp_level); }
`;
const FETCH_BASE = `
vec4 crisp_fetch(sampler2D s, vec2 uv) { return texture2D(s, uv); }
`;

// exact box filter over the footprint of the screen pixel, two texels per bilinear tap
const LOOKUP = `
vec2 center = cogl_tex_coord.st * crisp_size;
vec2 lo = max(center - 0.5 * crisp_footprint, vec2(0.0));
vec2 hi = min(center + 0.5 * crisp_footprint, crisp_size);
vec2 start = floor(lo);
vec4 sum = vec4(0.0);
float y = start.y;
for (int j = 0; j < 9; j++) {
    if (y >= hi.y)
        break;
    float wy0 = clamp(min(hi.y, y + 1.0) - max(lo.y, y), 0.0, 1.0);
    float wy1 = clamp(min(hi.y, y + 2.0) - max(lo.y, y + 1.0), 0.0, 1.0);
    float wy = wy0 + wy1;
    float ty = (y + 0.5 + wy1 / max(wy, 1e-6)) / crisp_size.y;
    float x = start.x;
    for (int i = 0; i < 9; i++) {
        if (x >= hi.x)
            break;
        float wx0 = clamp(min(hi.x, x + 1.0) - max(lo.x, x), 0.0, 1.0);
        float wx1 = clamp(min(hi.x, x + 2.0) - max(lo.x, x + 1.0), 0.0, 1.0);
        float wx = wx0 + wx1;
        float tx = (x + 0.5 + wx1 / max(wx, 1e-6)) / crisp_size.x;
        sum += (wx * wy) * crisp_fetch(cogl_sampler, vec2(tx, ty));
        x += 2.0;
    }
    y += 2.0;
}
cogl_texel = sum / (crisp_footprint.x * crisp_footprint.y);
`;

const captures = new Map();
const effects = new Set();
const allocationQueue = new Set();
const settling = new Set();
const reorderQueue = new Set();
let allocationSourceId = 0;
let cleanupSourceId = 0;
let settleSourceId = 0;
let reorderSourceId = 0;
let basePipeline = null;
let mipmapped = false;

function getBasePipeline(context) {
    if (!basePipeline) {
        const driver = GObject.type_name(context.get_driver().constructor.$gtype);
        mipmapped = !driver.includes('GLES');

        basePipeline = Cogl.Pipeline.new(context);
        basePipeline.set_layer_null_texture(0);
        basePipeline.set_layer_filters(0, mipmapped
            ? Cogl.PipelineFilter.LINEAR_MIPMAP_NEAREST
            : Cogl.PipelineFilter.LINEAR, Cogl.PipelineFilter.LINEAR);
        basePipeline.set_layer_wrap_mode(0, Cogl.PipelineWrapMode.CLAMP_TO_EDGE);

        const snippet = Cogl.Snippet.new(Cogl.SnippetHook.TEXTURE_LOOKUP,
            DECLARATIONS + (mipmapped ? FETCH_LEVEL : FETCH_BASE), null);
        snippet.set_replace(LOOKUP);
        basePipeline.add_layer_snippet(0, snippet);
    }
    return basePipeline;
}

// allocating a framebuffer takes milliseconds, so it happens between frames
function requestAllocation(capture) {
    allocationQueue.add(capture);
    if (allocationSourceId)
        return;

    allocationSourceId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
        const [next] = allocationQueue;
        allocationQueue.delete(next);
        next.allocate();

        if (allocationQueue.size > 0)
            return GLib.SOURCE_CONTINUE;

        allocationSourceId = 0;
        return GLib.SOURCE_REMOVE;
    });
}

function scheduleCleanup() {
    if (cleanupSourceId)
        GLib.source_remove(cleanupSourceId);

    cleanupSourceId = GLib.timeout_add_seconds(GLib.PRIORITY_LOW, KEEP_ALIVE_SECONDS, () => {
        cleanupSourceId = 0;
        for (const capture of [...captures.values()]) {
            if (capture.users.size === 0)
                capture.dispose();
        }
        return GLib.SOURCE_REMOVE;
    });
}

function scheduleSettle(effect) {
    settling.add(effect);
    if (settleSourceId)
        return;

    settleSourceId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, SETTLE_MS, () => {
        const now = GLib.get_monotonic_time();
        for (const e of settling) {
            if (now - e.movedAt >= SETTLE_MS * 1000) {
                settling.delete(e);
                e.queue_repaint();
            }
        }

        if (settling.size > 0)
            return GLib.SOURCE_CONTINUE;

        settleSourceId = 0;
        return GLib.SOURCE_REMOVE;
    });
}

// effects added later by other extensions run inside this one, where they would
// shrink the window before it is copied, so this effect moves itself last
function requestReorder(effect) {
    reorderQueue.add(effect);
    if (reorderSourceId)
        return;

    reorderSourceId = GLib.idle_add(GLib.PRIORITY_HIGH, () => {
        reorderSourceId = 0;
        const queued = [...reorderQueue];
        reorderQueue.clear();

        for (const e of queued) {
            const actor = e.get_actor();
            if (!actor)
                continue;

            const name = e.get_name();
            actor.remove_effect(e);
            actor.add_effect_with_name(name, e);
        }
        return GLib.SOURCE_REMOVE;
    });
}

// size in framebuffer pixels of the local vectors (width, 0) and (0, height)
function projectedSize(framebuffer, width, height) {
    const m = framebuffer.get_modelview_matrix()
        .multiply(framebuffer.get_projection_matrix()).to_float();
    const [, , viewportWidth, viewportHeight] = framebuffer.get_viewport4fv();
    const project = (x, y) => {
        const w = x * m[3] + y * m[7] + m[15];
        return [
            (x * m[0] + y * m[4] + m[12]) / w * viewportWidth / 2,
            (x * m[1] + y * m[5] + m[13]) / w * viewportHeight / 2,
        ];
    };
    const [ox, oy] = project(0, 0);
    const [xx, xy] = project(width, 0);
    const [yx, yy] = project(0, height);
    return [Math.hypot(xx - ox, xy - oy), Math.hypot(yx - ox, yy - oy)];
}

// full resolution copy of a window, shared by every clone of it
class Capture {
    static acquire(source, effect) {
        let capture = captures.get(source);
        if (!capture) {
            capture = new Capture(source);
            captures.set(source, capture);
        }
        capture.users.add(effect);
        return capture;
    }

    constructor(source) {
        this.source = source;
        this.users = new Set();
        this.texture = null;
        this.framebuffer = null;
        this.region = [0, 0, 0, 0];
        this.scale = 1;
        this._serial = 0;
        this._renderedSerial = -1;
        this._failedSize = '';

        source.connectObject(
            'damaged', () => this._serial++,
            'destroy', () => this.dispose(),
            this);
    }

    get stale() {
        return this._renderedSerial !== this._serial;
    }

    get size() {
        const [x0, y0, x1, y1] = this.region;
        return [x1 - x0, y1 - y0];
    }

    markRendered() {
        this._renderedSerial = this._serial;
    }

    release(effect) {
        this.users.delete(effect);
        if (this.users.size === 0)
            scheduleCleanup();
    }

    // true once the framebuffer covers what the window paints, in native pixels
    prepare() {
        const {source} = this;
        const scale = source.get_resource_scale();
        const volume = source.get_paint_volume();
        let x = 0, y = 0, width, height;

        if (volume) {
            ({x, y} = volume.get_origin());
            width = volume.get_width();
            height = volume.get_height();
        } else {
            [width, height] = source.get_size();
        }

        const region = [
            Math.floor(x * scale),
            Math.floor(y * scale),
            Math.ceil((x + width) * scale),
            Math.ceil((y + height) * scale),
        ];
        if (region.some((v, i) => v !== this.region[i]) || scale !== this.scale) {
            this.region = region;
            this.scale = scale;
            this._serial++;
        }

        const [textureWidth, textureHeight] = this.size;
        if (this.texture?.get_width() === textureWidth &&
            this.texture?.get_height() === textureHeight)
            return true;

        if (textureWidth > 0 && textureHeight > 0 &&
            textureWidth <= MAX_TEXTURE_SIZE && textureHeight <= MAX_TEXTURE_SIZE &&
            this._failedSize !== `${textureWidth}x${textureHeight}`)
            requestAllocation(this);
        return false;
    }

    allocate() {
        const [width, height] = this.size;
        if (this.texture?.get_width() === width && this.texture?.get_height() === height)
            return;

        this.texture = null;
        this.framebuffer = null;

        const context = this.source.get_context().get_backend().get_cogl_context();
        const texture = Cogl.Texture2D.new_with_size(context, width, height);
        const framebuffer = Cogl.Offscreen.new_with_texture(texture);
        try {
            framebuffer.allocate();
        } catch {
            this._failedSize = `${width}x${height}`;
            return;
        }

        framebuffer.orthographic(0, 0, width, height, -1, 1);
        this.texture = texture;
        this.framebuffer = framebuffer;
        this._renderedSerial = -1;

        for (const effect of this.users)
            effect.queue_repaint();
    }

    dispose() {
        if (captures.get(this.source) === this)
            captures.delete(this.source);
        allocationQueue.delete(this);
        this.source.disconnectObject(this);
        this.users.clear();
        this.texture = null;
        this.framebuffer = null;
    }
}

export class CrispEffect extends Clutter.Effect {
    static {
        GObject.registerClass(this);
    }

    constructor() {
        super();
        this.movedAt = 0;
        this._capture = null;
        this._pipeline = null;
        this._texture = null;
        this._cloneScale = 0;
        this._reorders = 0;
        this._color = new Cogl.Color();
    }

    vfunc_set_actor(actor) {
        this._release();
        super.vfunc_set_actor(actor);

        if (actor?.source instanceof Meta.WindowActor) {
            this._capture = Capture.acquire(actor.source, this);
            effects.add(this);
        }
    }

    vfunc_paint_node(node, paintContext, flags) {
        const actor = this.get_actor();
        if (!this._paintCrisp(node, paintContext, flags, actor))
            node.add_child(Clutter.ActorNode.new(actor, -1));
    }

    _paintCrisp(node, paintContext, flags, actor) {
        const capture = this._capture;
        const {source} = actor;
        if (!capture || capture.source !== source ||
            (flags & Clutter.EffectPaintFlags.BYPASS_EFFECT))
            return false;

        const actorEffects = actor.get_effects();
        if (actorEffects[actorEffects.length - 1] !== this) {
            if (this._reorders++ < MAX_REORDERS)
                requestReorder(this);
            return false;
        }

        const [width, height] = actor.get_size();
        const [sourceWidth, sourceHeight] = source.get_size();
        if (!width || !height || !sourceWidth || !sourceHeight || !capture.prepare())
            return false;

        // native window pixels per local unit of the clone
        const scaleX = capture.scale * sourceWidth / width;
        const scaleY = capture.scale * sourceHeight / height;
        const [pixelsX, pixelsY] =
            projectedSize(paintContext.get_framebuffer(), width, height);
        const footprintX = scaleX * width / pixelsX;
        const footprintY = scaleY * height / pixelsY;
        if (!(footprintX > 0 && footprintY > 0))
            return false;

        const {texture} = capture;
        const pipeline = this._ensurePipeline(texture);
        if (!mipmapped && (footprintX > MAX_FOOTPRINT || footprintY > MAX_FOOTPRINT))
            return false;

        // a clone changes scale on every frame of an animation
        const cloneScale = width / sourceWidth;
        const moving = cloneScale !== this._cloneScale;
        const repainted = !moving && (flags & Clutter.EffectPaintFlags.ACTOR_DIRTY);
        this._cloneScale = cloneScale;
        if (moving) {
            this.movedAt = GLib.get_monotonic_time();
            scheduleSettle(this);
        }

        // at rest a screen pixel spans two to four texels of the sampled level,
        // so the averaging inside the level barely widens the filter; while
        // moving, one to two texels keep every frame cheap
        const [textureWidth, textureHeight] = capture.size;
        const span = Math.min(footprintX, footprintY) / (moving ? 1 : 2);
        const level = mipmapped
            ? Math.min(Math.max(Math.floor(Math.log2(span)), 0),
                Math.floor(Math.log2(Math.max(textureWidth, textureHeight))))
            : 0;
        const levelWidth = Math.max(Math.floor(textureWidth / 2 ** level), 1);
        const levelHeight = Math.max(Math.floor(textureHeight / 2 ** level), 1);

        const opacity = actor.get_paint_opacity() / 255;
        this._color.init_from_4f(opacity, opacity, opacity, opacity);
        pipeline.set_color(this._color);
        pipeline.set_uniform_float(this._sizeLocation, 2, 1, [levelWidth, levelHeight]);
        pipeline.set_uniform_float(this._footprintLocation, 2, 1, [
            footprintX * levelWidth / textureWidth,
            footprintY * levelHeight / textureHeight,
        ]);
        pipeline.set_uniform_1f(this._levelLocation, level);

        const [x0, y0, x1, y1] = capture.region;
        const box = new Clutter.ActorBox({
            x1: x0 / scaleX,
            y1: y0 / scaleY,
            x2: x1 / scaleX,
            y2: y1 / scaleY,
        });

        // a dirty clone at an unchanged scale means the window repainted for a
        // reason other than damage, e.g. an effect on it
        if (capture.stale || repainted) {
            capture.markRendered();

            const transform = new Graphene.Matrix().init_scale(scaleX, scaleY, 1);
            transform.translate(new Graphene.Point3D({x: -x0, y: -y0, z: 0}));
            capture.framebuffer.set_modelview_matrix(transform);

            const layerNode = Clutter.LayerNode.new_to_framebuffer(
                capture.framebuffer, pipeline);
            layerNode.add_rectangle(box);
            node.add_child(layerNode);
            layerNode.add_child(Clutter.ActorNode.new(actor, 255));
        } else {
            const pipelineNode = Clutter.PipelineNode.new(pipeline);
            pipelineNode.add_rectangle(box);
            node.add_child(pipelineNode);
        }
        return true;
    }

    _ensurePipeline(texture) {
        if (!this._pipeline) {
            this._pipeline = getBasePipeline(texture.get_context()).copy();
            this._sizeLocation = this._pipeline.get_uniform_location('crisp_size');
            this._footprintLocation =
                this._pipeline.get_uniform_location('crisp_footprint');
            this._levelLocation = this._pipeline.get_uniform_location('crisp_level');
        }
        if (this._texture !== texture) {
            this._pipeline.set_layer_texture(0, texture);
            this._texture = texture;
        }
        return this._pipeline;
    }

    _release() {
        effects.delete(this);
        settling.delete(this);
        this._capture?.release(this);
        this._capture = null;
        this._pipeline = null;
        this._texture = null;
        this._cloneScale = 0;
    }
}

export function removeAllEffects() {
    for (const effect of [...effects])
        effect.get_actor()?.remove_effect(effect);
    effects.clear();
    settling.clear();
    reorderQueue.clear();

    for (const capture of [...captures.values()])
        capture.dispose();

    for (const id of [allocationSourceId, cleanupSourceId, settleSourceId, reorderSourceId]) {
        if (id)
            GLib.source_remove(id);
    }
    allocationSourceId = 0;
    cleanupSourceId = 0;
    settleSourceId = 0;
    reorderSourceId = 0;
    basePipeline = null;
}
