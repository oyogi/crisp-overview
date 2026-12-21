// SPDX-License-Identifier: GPL-2.0-or-later

import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Graphene from 'gi://Graphene';
import Meta from 'gi://Meta';

import {adjustAnimationTime} from 'resource:///org/gnome/shell/misc/animationUtils.js';

export const EFFECT_NAME = 'crisp-overview';

const MAX_TEXTURE_SIZE = 8192;
// window pixels per screen pixel that can be averaged without mipmaps
const MAX_FOOTPRINT = 16;
// strength of the edge contrast added to previews, from 0 to 1
const SHARPNESS = 0.6;
// a preview is sharpened once it has kept its size for this long
const SETTLE_MS = 60;
const FADE_MS = 120;
// spreads the work of many previews over a few frames
const RENDERS_PER_FRAME = 3;
// windows damaged this often in a row are live, their previews are only smoothed
const LIVE_INTERVAL_MS = 100;
const LIVE_STREAK = 3;
const LIVE_COOLDOWN_MS = 400;
// normal and hovered size
const RENDITIONS_PER_WINDOW = 2;
const KEEP_ALIVE_SECONDS = 30;
// buffer sizes are rounded up, so previews of similar size reuse each other's
// and mipmaps are exact averages
const BUFFER_STEP = 64;
const SPARE_BUFFERS = 8;
const SCRATCH_IDLE_SECONDS = 5;
// gives up on staying last if another effect keeps moving after this one
const MAX_REORDERS = 3;

const AVERAGE_DECLARATIONS = `
uniform vec2 crisp_size;
uniform vec2 crisp_limit;
uniform vec2 crisp_footprint;
`;

// glsl es 1.00, used by the gles2 driver, has no textureLod in fragment shaders
const FETCH_LEVEL = `
uniform float crisp_level;
vec4 crisp_fetch(sampler2D s, vec2 uv) { return textureLod(s, uv, crisp_level); }
`;
const FETCH_BASE = `
vec4 crisp_fetch(sampler2D s, vec2 uv) { return texture2D(s, uv); }
`;

// adds the difference between a color and its four neighbors where there is room
// for more contrast, which keeps small text defined without halos. previews in
// motion and at rest share it, otherwise text would turn brighter once they stop
const SHARPEN = `
vec4 crisp_sharpen(vec4 color, float share, vec3 center, vec3 a, vec3 b, vec3 c, vec3 d) {
    vec3 low = min(center, min(min(a, b), min(c, d)));
    vec3 high = max(center, max(max(a, b), max(c, d)));
    vec3 room = clamp(min(low, vec3(color.a) - high) / max(high, vec3(1e-4)), 0.0, 1.0);
    vec3 weight = sqrt(room) * ${(SHARPNESS * 0.8).toFixed(2)};
    vec3 difference = center - (a + b + c + d) / 4.0;
    vec3 sharp = color.rgb + share * weight / (1.0 - weight) * difference;
    return vec4(clamp(sharp, vec3(0.0), vec3(color.a)), color.a);
}
`;

// average of the window over exactly one target pixel, which keeps the text of
// settled previews clean. every bilinear tap covers two texels
const AVERAGE = `
vec2 center = cogl_tex_coord.st * crisp_size;
vec2 lo = max(center - 0.5 * crisp_footprint, vec2(0.0));
vec2 hi = min(center + 0.5 * crisp_footprint, crisp_limit);
vec2 first = floor(lo);
vec4 sum = vec4(0.0);

for (int j = 0; j < 9; j++) {
    float y = first.y + 2.0 * float(j);
    if (y >= hi.y)
        break;
    float wy0 = clamp(min(hi.y, y + 1.0) - max(lo.y, y), 0.0, 1.0);
    float wy1 = clamp(min(hi.y, y + 2.0) - max(lo.y, y + 1.0), 0.0, 1.0);
    float wy = wy0 + wy1;
    float ty = (y + 0.5 + wy1 / max(wy, 1e-6)) / crisp_size.y;
    for (int i = 0; i < 9; i++) {
        float x = first.x + 2.0 * float(i);
        if (x >= hi.x)
            break;
        float wx0 = clamp(min(hi.x, x + 1.0) - max(lo.x, x), 0.0, 1.0);
        float wx1 = clamp(min(hi.x, x + 2.0) - max(lo.x, x + 1.0), 0.0, 1.0);
        float wx = wx0 + wx1;
        float tx = (x + 0.5 + wx1 / max(wx, 1e-6)) / crisp_size.x;
        sum += (wx * wy) * crisp_fetch(cogl_sampler, vec2(tx, ty));
    }
}
cogl_texel = sum / (crisp_footprint.x * crisp_footprint.y);
`;

const MOTION_DECLARATIONS = `
uniform vec2 crisp_pixel;
uniform float crisp_contrast;
vec4 crisp_pair(sampler2D s, vec2 uv, vec2 offset) {
    return crisp_fetch(s, uv - offset) + crisp_fetch(s, uv + offset);
}
`;

// filter for previews in motion, where an average makes text flicker because
// every size lines up differently with the pixels of the window. eight taps are
// spread so that a line weighs the same wherever it falls on the pixel grid, the
// center and the corners give back the contrast this costs. single taps differ
// more than the pixels of a settled image, so a share of that is enough
const MOTION = `
vec2 uv = cogl_tex_coord.st;
vec2 unit = crisp_pixel / 8.0;
vec4 smoothed = (crisp_pair(cogl_sampler, uv, unit * vec2(1.0, 5.0)) +
    crisp_pair(cogl_sampler, uv, unit * vec2(5.0, 1.0)) +
    crisp_pair(cogl_sampler, uv, unit * vec2(1.0, -3.0)) +
    crisp_pair(cogl_sampler, uv, unit * vec2(3.0, -1.0))) / 8.0;
vec2 across = crisp_pixel * vec2(1.0, -1.0);
vec4 center = crisp_fetch(cogl_sampler, uv);
vec4 a = crisp_fetch(cogl_sampler, uv - crisp_pixel);
vec4 b = crisp_fetch(cogl_sampler, uv + crisp_pixel);
vec4 c = crisp_fetch(cogl_sampler, uv - across);
vec4 d = crisp_fetch(cogl_sampler, uv + across);
vec4 color = smoothed + crisp_contrast * (center - (a + b + c + d) / 4.0);
cogl_texel = crisp_sharpen(clamp(color, 0.0, 1.0), 0.7, center.rgb, a.rgb, b.rgb, c.rgb, d.rgb);
`;

const PRESENT_DECLARATIONS = `
uniform vec2 crisp_texel;
uniform vec2 crisp_last;
`;

// shows the image of a settled preview one to one
const PRESENT = `
vec2 uv = cogl_tex_coord.st;
vec4 center = texture2D(cogl_sampler, uv);
cogl_texel = crisp_sharpen(center, 1.0, center.rgb,
    texture2D(cogl_sampler, vec2(uv.x, max(uv.y - crisp_texel.y, 0.0))).rgb,
    texture2D(cogl_sampler, vec2(uv.x, min(uv.y + crisp_texel.y, crisp_last.y))).rgb,
    texture2D(cogl_sampler, vec2(max(uv.x - crisp_texel.x, 0.0), uv.y)).rgb,
    texture2D(cogl_sampler, vec2(min(uv.x + crisp_texel.x, crisp_last.x), uv.y)).rgb);
`;

const windows = new Map();
const effects = new Set();
const settling = new Set();
const repaintQueue = new Set();
const arrangeQueue = new Set();
const spares = [];
const trash = [];
const sources = {};

let pipelines = null;
let rendersThisFrame = 0;

const nowMs = () => GLib.get_monotonic_time() / 1000;

const roundUp = size => Math.ceil(size / BUFFER_STEP) * BUFFER_STEP;

function coglContext() {
    return global.stage.get_context().get_backend().get_cogl_context();
}

function schedule(key, add) {
    if (!sources[key])
        sources[key] = add();
}

function unschedule(key) {
    if (sources[key])
        GLib.source_remove(sources[key]);
    sources[key] = 0;
}

function getPipelines() {
    if (pipelines)
        return pipelines;

    const context = coglContext();
    const gles = GObject.type_name(context.get_driver().constructor.$gtype).includes('GLES');
    const {LINEAR, NEAREST, LINEAR_MIPMAP_NEAREST} = Cogl.PipelineFilter;

    const create = (filter, declarations, lookup) => {
        const snippet = Cogl.Snippet.new(Cogl.SnippetHook.TEXTURE_LOOKUP, declarations, null);
        snippet.set_replace(lookup);
        const pipeline = Cogl.Pipeline.new(context);
        pipeline.set_layer_null_texture(0);
        pipeline.set_layer_filters(0, filter, filter === NEAREST ? NEAREST : LINEAR);
        pipeline.set_layer_wrap_mode(0, Cogl.PipelineWrapMode.CLAMP_TO_EDGE);
        pipeline.add_layer_snippet(0, snippet);
        return pipeline;
    };
    const fetch = gles ? FETCH_BASE : FETCH_LEVEL;
    const average = [fetch + AVERAGE_DECLARATIONS, AVERAGE];
    const motion = [fetch + SHARPEN + MOTION_DECLARATIONS, MOTION];
    pipelines = {
        mipmaps: !gles,
        present: create(NEAREST, SHARPEN + PRESENT_DECLARATIONS, PRESENT),
        average: [create(LINEAR, ...average), create(LINEAR_MIPMAP_NEAREST, ...average)],
        motion: [create(LINEAR, ...motion), create(LINEAR_MIPMAP_NEAREST, ...motion)],
    };
    return pipelines;
}

function createBuffer(width, height) {
    const texture = Cogl.Texture2D.new_with_size(coglContext(), width, height);
    const framebuffer = Cogl.Offscreen.new_with_texture(texture);
    try {
        framebuffer.allocate();
    } catch {
        return null;
    }
    framebuffer.orthographic(0, 0, width, height, -1, 1);
    return {texture, framebuffer, width, height};
}

function emptyTrash() {
    if (trash.length === 0)
        return;
    coglContext().flush();
    // each buffer holds megabytes of gpu memory that the garbage collector does
    // not see, waiting for it to free them ran systems out of memory after
    // opening the overview a few dozen times
    for (const {framebuffer, texture} of trash.splice(0)) {
        framebuffer.run_dispose();
        texture.run_dispose();
    }
}

// returns gpu memory once the frame using the buffer is submitted, instead of
// whenever the garbage collector runs
function discard(buffer) {
    if (!buffer)
        return;
    trash.push(buffer);
    schedule('trash', () => GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
        sources.trash = 0;
        emptyTrash();
        return GLib.SOURCE_REMOVE;
    }));
}

// drivers keep freed memory around for a while, so constantly allocating
// buffers fills it up, reusing them does not
function acquireBuffer(width, height) {
    const w = roundUp(width);
    const h = roundUp(height);
    let best = -1;
    spares.forEach((b, i) => {
        const area = b.width * b.height;
        if (b.width >= width && b.height >= height && area <= 2 * w * h &&
            (best < 0 || area < spares[best].width * spares[best].height))
            best = i;
    });
    return best < 0 ? createBuffer(w, h) : spares.splice(best, 1)[0];
}

function releaseBuffer(buffer) {
    spares.push(buffer);
    for (const old of spares.splice(0, spares.length - SPARE_BUFFERS))
        discard(old);
}

// buffer that windows are painted into one after another, allocated between
// frames and freed once unused
class Scratch {
    constructor(name) {
        this._name = name;
        this._size = [0, 0];
        this._limit = Infinity;
        this._usedAt = 0;
        this.buffer = null;
    }

    // whether a window of this size can be painted now
    request(width, height) {
        const {buffer} = this;
        if (buffer && buffer.width >= width && buffer.height >= height) {
            this._usedAt = nowMs();
            return true;
        }
        const w = Math.max(this._size[0], width);
        const h = Math.max(this._size[1], height);
        if (w > MAX_TEXTURE_SIZE || h > MAX_TEXTURE_SIZE || w * h >= this._limit)
            return false;

        this._size = [w, h];
        schedule(this._name, () => GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            sources[this._name] = 0;
            this._allocate();
            return GLib.SOURCE_REMOVE;
        }));
        return false;
    }

    _allocate() {
        const [width, height] = this._size.map(roundUp);
        const idle = `${this._name}-idle`;
        discard(this.buffer);
        this.buffer = createBuffer(width, height);
        this._usedAt = nowMs();
        if (!this.buffer) {
            this._limit = this._size[0] * this._size[1];
            this._size = [0, 0];
        }

        schedule(idle, () => GLib.timeout_add_seconds(GLib.PRIORITY_LOW,
            SCRATCH_IDLE_SECONDS, () => {
                if (nowMs() - this._usedAt < SCRATCH_IDLE_SECONDS * 1000)
                    return GLib.SOURCE_CONTINUE;
                sources[idle] = 0;
                this.drop();
                return GLib.SOURCE_REMOVE;
            }));
        for (const effect of effects)
            effect.queue_repaint();
    }

    drop() {
        discard(this.buffer);
        this.buffer = null;
        this._size = [0, 0];
        this._limit = Infinity;
    }
}

// a preview can be drawn moving and sharpened in the same frame, sharing one
// buffer would show one of them at the scale of the other
const motionScratch = new Scratch('motion');
const imageScratch = new Scratch('image');

function requestRepaint(effect) {
    repaintQueue.add(effect);
    schedule('repaint', () => GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
        sources.repaint = 0;
        const queued = [...repaintQueue];
        repaintQueue.clear();
        for (const e of queued)
            e.queue_repaint();
        return GLib.SOURCE_REMOVE;
    }));
}

function setUniforms(pipeline, uniforms) {
    for (const [name, value] of Object.entries(uniforms))
        pipeline.set_uniform_float(pipeline.get_uniform_location(name), value.length, 1, value);
}

// position and scale of the local origin in device pixels, for axis aligned
// transforms only
function project(framebuffer, width, height) {
    const m = framebuffer.get_modelview_matrix()
        .multiply(framebuffer.get_projection_matrix()).to_float();
    const [vx, vy, vw, vh] = framebuffer.get_viewport4fv();
    const at = (x, y) => {
        const w = x * m[3] + y * m[7] + m[15];
        return [
            vx + (1 + (x * m[0] + y * m[4] + m[12]) / w) * vw / 2,
            vy + (1 - (x * m[1] + y * m[5] + m[13]) / w) * vh / 2,
        ];
    };
    const [ox, oy] = at(0, 0);
    const [ax, ay] = at(width, 0);
    const [bx, by] = at(0, height);
    const scaleX = (ax - ox) / width;
    const scaleY = (by - oy) / height;
    if (!(scaleX > 0 && scaleY > 0) || Math.abs(ay - oy) > 0.01 || Math.abs(bx - ox) > 0.01)
        return null;
    return {x: ox, y: oy, scaleX, scaleY};
}

function scheduleCleanup() {
    unschedule('cleanup');
    schedule('cleanup', () => GLib.timeout_add_seconds(GLib.PRIORITY_LOW,
        KEEP_ALIVE_SECONDS, () => {
            sources.cleanup = 0;
            for (const entry of [...windows.values()]) {
                if (entry.users.size === 0)
                    entry.dispose();
            }
            for (const buffer of spares.splice(0))
                discard(buffer);
            return GLib.SOURCE_REMOVE;
        }));
}

function scheduleCooldown() {
    schedule('cooldown', () => GLib.timeout_add(GLib.PRIORITY_LOW, LIVE_COOLDOWN_MS, () => {
        let live = false;
        for (const entry of windows.values()) {
            entry.coolDown();
            live ||= entry.live;
        }
        if (live)
            return GLib.SOURCE_CONTINUE;
        sources.cooldown = 0;
        return GLib.SOURCE_REMOVE;
    }));
}

// true while the overview opens, closes or follows a swipe, even when the
// fingers rest halfway
function inTransition(actor) {
    const preview = actor?.get_parent()?.get_parent();
    return preview?._overviewAdjustment?.getStateTransitionParams?.().transitioning ?? false;
}

function scheduleSettle(effect) {
    settling.add(effect);
    schedule('settle', () => GLib.timeout_add(GLib.PRIORITY_DEFAULT, SETTLE_MS / 2, () => {
        const now = nowMs();
        for (const e of settling) {
            if (now - e.movedAt >= SETTLE_MS && !inTransition(e.get_actor())) {
                settling.delete(e);
                e.settle();
            }
        }
        if (settling.size > 0)
            return GLib.SOURCE_CONTINUE;
        sources.settle = 0;
        return GLib.SOURCE_REMOVE;
    }));
}

// rounded window corners reborn puts a linear filter on every preview to hide
// the blur this extension removes, and it allocates a new buffer per frame while
// the preview changes size, gigabytes during a slow swipe
function isRedundantFilter(effect) {
    return GObject.type_name(effect.constructor.$gtype).includes('linear_filter_effect');
}

// sharp images of a window at the exact sizes its previews are shown
class WindowRenditions {
    static acquire(source, effect) {
        let entry = windows.get(source);
        if (!entry) {
            entry = new WindowRenditions(source);
            windows.set(source, entry);
        }
        entry.users.add(effect);
        return entry;
    }

    constructor(source) {
        this.source = source;
        this.users = new Set();
        this.renditions = [];
        this.serial = 0;
        this.live = false;
        this.hasEffects = false;
        this._damagedAt = 0;
        this._streak = 0;

        source.connectObject(
            'damaged', () => this.touch(),
            'destroy', () => this.dispose(),
            this);
    }

    // the window painted something new
    touch() {
        const now = nowMs();
        this.serial++;
        this._streak = now - this._damagedAt < LIVE_INTERVAL_MS ? this._streak + 1 : 0;
        this._damagedAt = now;

        if (!this.live && this._streak >= LIVE_STREAK) {
            this.live = true;
            scheduleCooldown();
        }
    }

    coolDown() {
        if (!this.live || nowMs() - this._damagedAt < LIVE_COOLDOWN_MS)
            return;
        this.live = false;
        for (const effect of this.users)
            effect.unsettle();
    }

    // effects on the window, like rounded corners, keep a full size copy of it.
    // mutter fills it from a half size texture when a workspace thumbnail is
    // drawn first, which would blur the previews too, so that is turned off
    checkEffects() {
        const found = [this.source, ...this.source.get_children()]
            .flatMap(actor => actor.get_effects().filter(effect => effect.enabled));
        if (this.hasEffects === found.length > 0)
            return;
        this.hasEffects = !this.hasEffects;
        this._allowHalfSize(this.source, !this.hasEffects);
        for (const effect of found)
            effect.queue_repaint();
    }

    _allowHalfSize(actor, allowed) {
        actor.get_texture?.()?.set_create_mipmaps(allowed);
        for (const child of actor.get_children())
            this._allowHalfSize(child, allowed);
    }

    // area painted by the window, in native pixels
    region() {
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
        const x0 = Math.floor(x * scale);
        const y0 = Math.floor(y * scale);
        return {
            x: x0,
            y: y0,
            width: Math.ceil((x + width) * scale) - x0,
            height: Math.ceil((y + height) * scale) - y0,
            scale,
        };
    }

    find(width, height) {
        const index = this.renditions.findIndex(r => r.width === width && r.height === height);
        if (index < 0)
            return null;
        const [rendition] = this.renditions.splice(index, 1);
        this.renditions.unshift(rendition);
        return rendition;
    }

    add(width, height) {
        for (const {buffer} of this.renditions.splice(RENDITIONS_PER_WINDOW - 1))
            releaseBuffer(buffer);
        const buffer = acquireBuffer(width, height);
        if (!buffer)
            return null;
        const rendition = {buffer, width, height, serial: -1};
        this.renditions.unshift(rendition);
        return rendition;
    }

    release(effect) {
        this.users.delete(effect);
        if (this.users.size > 0)
            return;
        if (this.hasEffects)
            this._allowHalfSize(this.source, true);
        this.hasEffects = false;
        scheduleCleanup();
    }

    dispose() {
        if (windows.get(this.source) === this)
            windows.delete(this.source);
        this.source.disconnectObject(this);
        this.users.clear();
        this.hasEffects = false;
        for (const {buffer} of this.renditions.splice(0))
            releaseBuffer(buffer);
    }
}

// runs before each frame is laid out, so that nothing is painted out of order
function arrangeEffects() {
    const queued = [...arrangeQueue];
    arrangeQueue.clear();
    for (const effect of queued)
        effect.arrange();
}

export class CrispEffect extends Clutter.Effect {
    static {
        GObject.registerClass(this);
    }

    constructor() {
        super();
        this.movedAt = 0;
        this._window = null;
        this._present = null;
        this._shown = null;
        this._deviceSize = [0, 0];
        this._settled = false;
        this._fadeIn = null;
        this._seenSerial = -1;
        this._reorders = 0;
        this._nudge = [0, 0];
        this._silenced = [];
        this._color = new Cogl.Color();
    }

    // how much of the settled look is shown over the moving one
    get _fade() {
        return this._fadeIn?.is_playing() ? this._fadeIn.get_progress() : 1;
    }

    vfunc_set_actor(actor) {
        this._detach();
        super.vfunc_set_actor(actor);

        if (actor?.source instanceof Meta.WindowActor) {
            this._window = WindowRenditions.acquire(actor.source, this);
            arrangeQueue.add(this);
            if (effects.size === 0) {
                global.stage.connectObject(
                    'before-update', () => arrangeEffects(),
                    'before-paint', () => (rendersThisFrame = 0),
                    effects);
            }
            effects.add(this);
        }
    }

    // effects added by other extensions run inside this one, where they would
    // shrink the window before it is copied, so this effect moves itself last
    arrange() {
        const actor = this.get_actor();
        const actorEffects = actor?.get_effects() ?? [];
        for (const effect of actorEffects) {
            if (effect !== this && effect.enabled && isRedundantFilter(effect)) {
                effect.enabled = false;
                this._silenced.push(effect);
            }
        }
        if (actor && actorEffects.at(-1) !== this && this._reorders++ < MAX_REORDERS) {
            actor.remove_effect(this);
            actor.add_effect_with_name(EFFECT_NAME, this);
        }
    }

    // shows the preview as if in motion until it has rested for a while
    unsettle() {
        this._settled = false;
        this.movedAt = nowMs();
        scheduleSettle(this);
    }

    // the preview came to rest, fade its sharp image in
    settle() {
        const actor = this.get_actor();
        if (!actor)
            return;

        if (actor.get_effects().some(effect => effect !== this && effect.enabled))
            this._snapToPixels(actor);
        this._settled = true;
        // easing a property of the preview would mark it as changed at the end
        // and render its image once more
        this._fadeIn?.stop();
        this._fadeIn = new Clutter.Timeline({
            actor,
            duration: adjustAnimationTime(FADE_MS),
            progress_mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        });
        this._fadeIn.connect('new-frame', () => this.queue_repaint());
        this._fadeIn.start();
        this.queue_repaint();
    }

    // effects around this one copy the preview as a whole, which only keeps it
    // sharp when it starts at a whole pixel
    _snapToPixels(actor) {
        const extents = actor.get_transformed_extents();
        const [width] = actor.get_size();
        const scale = actor.get_resource_scale();
        const ratio = extents.size.width / width * scale;
        const offsetX = Math.round(extents.origin.x * scale) - extents.origin.x * scale;
        const offsetY = Math.round(extents.origin.y * scale) - extents.origin.y * scale;
        if (!(ratio > 0) || (Math.abs(offsetX) < 0.01 && Math.abs(offsetY) < 0.01))
            return;
        this._move(actor, offsetX / ratio, offsetY / ratio);
    }

    _move(actor, x, y) {
        actor.translation_x += x;
        actor.translation_y += y;
        this._nudge[0] += x;
        this._nudge[1] += y;
    }

    vfunc_paint_node(node, paintContext, flags) {
        const actor = this.get_actor();
        const view = this._view(paintContext, flags, actor);
        const atRest = view && this._settled && !view.cloned && !this._window.live;
        const image = atRest ? this._image(view) : null;

        if (!image || this._fade < 1) {
            node.add_child((view && this._smoothNode(actor, view)) ??
                Clutter.ActorNode.new(actor, -1));
        }
        if (image)
            this._addImage(node, actor, view, image);
    }

    // where the preview lands on screen, or null when it has to stay stock
    _view(paintContext, flags, actor) {
        const entry = this._window;
        const {source} = actor;
        if (!entry || entry.source !== source ||
            (flags & Clutter.EffectPaintFlags.BYPASS_EFFECT))
            return null;

        if (actor.get_effects().at(-1) !== this) {
            if (this._reorders < MAX_REORDERS) {
                arrangeQueue.add(this);
                requestRepaint(this);
            }
            return null;
        }

        const [width, height] = actor.get_size();
        const [sourceWidth, sourceHeight] = source.get_size();
        if (!width || !height || !sourceWidth || !sourceHeight)
            return null;
        const device = project(paintContext.get_framebuffer(), width, height);
        if (!device)
            return null;

        // the magnifier paints previews once more at another size
        const cloned = actor.is_in_clone_paint();
        if (!cloned)
            this._track(width * device.scaleX, height * device.scaleY, flags);
        entry.checkEffects();

        const region = entry.region();
        if (region.width <= 0 || region.height <= 0)
            return null;
        // native window pixels per local unit, and native pixels per device pixel
        const nativeX = region.scale * sourceWidth / width;
        const nativeY = region.scale * sourceHeight / height;
        return {
            cloned,
            device,
            region,
            nativeX,
            nativeY,
            footprintX: nativeX / device.scaleX,
            footprintY: nativeY / device.scaleY,
        };
    }

    // notices when the preview changes size and when the window changed
    _track(deviceWidth, deviceHeight, flags) {
        if (Math.abs(deviceWidth - this._deviceSize[0]) > 0.01 ||
            Math.abs(deviceHeight - this._deviceSize[1]) > 0.01) {
            this._deviceSize = [deviceWidth, deviceHeight];
            this.unsettle();
        }

        // dirty without new damage means an effect on the window changed it
        const entry = this._window;
        if (this._settled && (flags & Clutter.EffectPaintFlags.ACTOR_DIRTY) &&
            entry.serial === this._seenSerial)
            entry.touch();
        this._seenSerial = entry.serial;
    }

    // previews in motion and live windows are filtered straight to the screen
    // every frame
    _smoothNode(actor, {region, nativeX, nativeY, footprintX, footprintY}) {
        const footprint = Math.min(footprintX, footprintY);
        if (footprint < 1.001)
            return null;
        const {mipmaps, motion} = getPipelines();
        // has the other buffer ready by the time the preview settles
        if (!this._settled)
            imageScratch.request(region.width, region.height);

        // halved until one to two pixels are left to filter. painting the window
        // at half size does the first step for free, unless effects on it, which
        // are drawn without averaging, are in the way. mipmaps do the others
        const halvings = Math.floor(Math.log2(footprint));
        const painted = this._window.hasEffects ? 0 : Math.min(halvings, 1);
        const level = mipmaps ? halvings - painted : 0;
        const reduction = 2 ** -painted;
        const scaleX = nativeX * reduction;
        const scaleY = nativeY * reduction;
        // the transparent border lets the edges of the window blend smoothly
        const margin = 2 << level;
        const left = Math.floor(region.x * reduction) - margin;
        const top = Math.floor(region.y * reduction) - margin;
        const width = Math.ceil((region.x + region.width) * reduction) + margin - left;
        const height = Math.ceil((region.y + region.height) * reduction) + margin - top;
        if (!motionScratch.request(width, height))
            return null;

        const {buffer} = motionScratch;
        const pipeline = motion[level > 0 ? 1 : 0];
        setUniforms(pipeline, {
            'crisp_level': [level],
            'crisp_pixel': [
                footprintX * reduction / buffer.width,
                footprintY * reduction / buffer.height,
            ],
            // reading between pixels blurs more the fewer of them there are, this
            // keeps the sharpness steady while the size changes
            'crisp_contrast': [
                (halvings > 0 ? 0.56 : 0.45) * 4 ** (painted + level) / footprint ** 2,
            ],
        });
        const node = this._scratchNode(buffer, pipeline, scaleX, scaleY, -left, -top);
        node.add_texture_rectangle(new Clutter.ActorBox({
            x1: left / scaleX,
            y1: top / scaleY,
            x2: (left + width) / scaleX,
            y2: (top + height) / scaleY,
        }), 0, 0, width / buffer.width, height / buffer.height);
        node.add_child(Clutter.ActorNode.new(actor, -1));
        return node;
    }

    // the sharp image of a settled preview and how to refresh it
    _image({device, region, nativeX, nativeY}) {
        const width = Math.max(Math.round(region.width / nativeX * device.scaleX), 1);
        const height = Math.max(Math.round(region.height / nativeY * device.scaleY), 1);
        const footprint = Math.max(region.width / width, region.height / height);
        if (width > MAX_TEXTURE_SIZE || height > MAX_TEXTURE_SIZE ||
            (!getPipelines().mipmaps && footprint > MAX_FOOTPRINT))
            return null;

        const entry = this._window;
        let rendition = entry.find(width, height);
        if (rendition?.serial === entry.serial)
            return {rendition, refresh: false};
        if (!imageScratch.request(region.width, region.height))
            return rendition && {rendition, refresh: false};
        if (rendersThisFrame >= RENDERS_PER_FRAME) {
            requestRepaint(this);
            return rendition && {rendition, refresh: false};
        }
        rendition ??= entry.add(width, height);
        if (!rendition)
            return null;
        rendition.serial = entry.serial;
        rendersThisFrame++;
        return {rendition, refresh: true};
    }

    _addImage(node, actor, view, {rendition, refresh}) {
        const {device, region, nativeX, nativeY} = view;
        const {buffer, width, height} = rendition;
        // whole device pixels, so nothing resamples the image again
        const originX = region.x / nativeX;
        const originY = region.y / nativeY;
        const deviceX = device.x + originX * device.scaleX;
        const deviceY = device.y + originY * device.scaleY;
        const x = originX + (Math.round(deviceX) - deviceX) / device.scaleX;
        const y = originY + (Math.round(deviceY) - deviceY) / device.scaleY;
        const box = new Clutter.ActorBox({
            x1: x,
            y1: y,
            x2: x + width / device.scaleX,
            y2: y + height / device.scaleY,
        });

        const present = this._presentPipeline(buffer, width, height);
        const opacity = actor.get_paint_opacity() / 255 * this._fade;
        this._color.init_from_4f(opacity, opacity, opacity, opacity);
        present.set_color(this._color);

        const s = width / buffer.width;
        const t = height / buffer.height;
        if (!refresh) {
            const image = Clutter.PipelineNode.new(present);
            image.add_texture_rectangle(box, 0, 0, s, t);
            node.add_child(image);
            return;
        }

        // window at native size -> scratch -> filtered image -> screen
        const image = Clutter.LayerNode.new_to_framebuffer(buffer.framebuffer, present);
        image.add_texture_rectangle(box, 0, 0, s, t);
        node.add_child(image);
        const filter = this._averageNode(view, width, height);
        image.add_child(filter);
        filter.add_child(Clutter.ActorNode.new(actor, 255));
    }

    _averageNode({region, nativeX, nativeY}, width, height) {
        const {buffer} = imageScratch;
        const {average, mipmaps} = getPipelines();
        const footprintX = region.width / width;
        const footprintY = region.height / height;
        // four to eight texels per pixel keep the averaging inside a level negligible
        const level = mipmaps
            ? Math.max(Math.floor(Math.log2(Math.max(footprintX, footprintY) / 4)), 0)
            : 0;
        const pipeline = average[level > 0 ? 1 : 0];
        const ratio = 2 ** -level;

        setUniforms(pipeline, {
            'crisp_size': [buffer.width * ratio, buffer.height * ratio],
            'crisp_limit': [region.width * ratio, region.height * ratio],
            'crisp_footprint': [footprintX * ratio, footprintY * ratio],
            'crisp_level': [level],
        });
        const node = this._scratchNode(buffer, pipeline, nativeX, nativeY, -region.x, -region.y);
        node.add_texture_rectangle(new Clutter.ActorBox({x1: 0, y1: 0, x2: width, y2: height}),
            0, 0, region.width / buffer.width, region.height / buffer.height);
        return node;
    }

    _presentPipeline(buffer, width, height) {
        this._present ??= getPipelines().present.copy();
        if (this._shown !== buffer) {
            this._present.set_layer_texture(0, buffer.texture);
            this._shown = buffer;
        }
        const texel = [1 / buffer.width, 1 / buffer.height];
        setUniforms(this._present, {
            'crisp_texel': texel,
            'crisp_last': [(width - 0.5) * texel[0], (height - 0.5) * texel[1]],
        });
        return this._present;
    }

    // paints its child, the window, scaled and moved into a buffer that is drawn
    // with a pipeline
    _scratchNode(buffer, pipeline, scaleX, scaleY, x, y) {
        // cogl defers drawing, so earlier previews this frame may still have to
        // read the scratch or a reused buffer before they are overwritten
        coglContext().flush();

        const transform = new Graphene.Matrix().init_scale(scaleX, scaleY, 1);
        transform.translate(new Graphene.Point3D({x, y, z: 0}));
        buffer.framebuffer.set_modelview_matrix(transform);
        pipeline.set_layer_texture(0, buffer.texture);
        return Clutter.LayerNode.new_to_framebuffer(buffer.framebuffer, pipeline);
    }

    _detach() {
        effects.delete(this);
        settling.delete(this);
        repaintQueue.delete(this);
        arrangeQueue.delete(this);
        this._window?.release(this);
        this._window = null;
        this._present = null;
        this._shown = null;
        this._settled = false;
        this._fadeIn?.stop();
        this._fadeIn = null;
        this._deviceSize = [0, 0];

        if (effects.size === 0)
            global.stage.disconnectObject(effects);
    }

    // undoes the changes made to the preview, only called while it is alive
    restore() {
        const actor = this.get_actor();
        if (!actor)
            return;
        this._move(actor, -this._nudge[0], -this._nudge[1]);
        for (const effect of this._silenced)
            effect.enabled = true;
        actor.remove_effect(this);
    }
}

export function removeAllEffects() {
    for (const effect of [...effects])
        effect.restore();
    global.stage.disconnectObject(effects);
    effects.clear();
    settling.clear();
    repaintQueue.clear();
    arrangeQueue.clear();

    for (const entry of [...windows.values()])
        entry.dispose();
    for (const buffer of spares.splice(0))
        discard(buffer);
    motionScratch.drop();
    imageScratch.drop();

    for (const key of Object.keys(sources))
        unschedule(key);
    emptyTrash();
    pipelines = null;
}
