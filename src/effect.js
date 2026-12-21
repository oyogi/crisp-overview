// SPDX-License-Identifier: GPL-2.0-or-later

import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';

import {adjustAnimationTime} from 'resource:///org/gnome/shell/misc/animationUtils.js';

import {createBuffer, discard, emptyTrash, MAX_TEXTURE_SIZE, Scratch} from './buffers.js';
import {imageNode, imagePipeline, motionNode, project} from './painting.js';
import {dropPipelines, getPipelines, MAX_FOOTPRINT} from './shaders.js';
import {isSameRegion, SourceWindow} from './sourceWindow.js';
import {cancelAll, nowMs, runEvery, runIdle} from './utils.js';

export const EFFECT_NAME = 'crisp-overview';

// a preview is sharpened once it has kept its size for this long
const SETTLE_MS = 60;
const FADE_MS = 120;
// spreads the work of many previews over a few frames
const RENDERS_PER_FRAME = 3;
// gpu memory for sharp images, four times what the previews on a 4k screen need
const MAX_IMAGE_BYTES = 128 * 1024 * 1024;
const IN_USE_MS = 1000;
// gives up on staying last if another effect keeps moving after this one
const MAX_REORDERS = 3;

const effects = new Set();
// effects that show a sharp image, the one painted the longest time ago first
const sharp = new Set();
const settling = new Set();
const repaintQueue = new Set();
const arrangeQueue = new Set();

let imageBytes = 0;
let rendersThisFrame = 0;
// scale of the monitor being painted, 0 in between, when screenshots are taken
let paintedScale = 0;

// a preview can be drawn moving and sharpened in the same frame, sharing one
// buffer would show one of them at the scale of the other
const motionScratch = new Scratch('motion', repaintAll);
const imageScratch = new Scratch('image', repaintAll);

function repaintAll() {
    for (const effect of effects)
        effect.queue_repaint();
}

function requestRepaint(effect) {
    repaintQueue.add(effect);
    runIdle('repaint', () => {
        const queued = [...repaintQueue];
        repaintQueue.clear();
        for (const e of queued)
            e.queue_repaint();
    });
}

// makes room for a sharp image by dropping those painted the longest time ago.
// images painted lately stay, otherwise previews would take turns forever
function createImageBuffer(width, height) {
    const bytes = width * height * 4;
    for (const effect of sharp) {
        if (imageBytes + bytes <= MAX_IMAGE_BYTES || nowMs() - effect.paintedAt < IN_USE_MS)
            break;
        effect.dropImage();
    }
    const buffer = imageBytes + bytes <= MAX_IMAGE_BYTES ? createBuffer(width, height) : null;
    if (buffer)
        imageBytes += bytes;
    return buffer;
}

// true while the overview opens, closes or follows a swipe, even when the
// fingers rest halfway
function inTransition(actor) {
    const preview = actor?.get_parent()?.get_parent();
    return preview?._overviewAdjustment?.getStateTransitionParams?.().transitioning ?? false;
}

function isSameSize(a, b) {
    return Math.abs(a[0] - b[0]) < 0.01 && Math.abs(a[1] - b[1]) < 0.01;
}

// screenshots and monitors with a lower scale paint a preview at other sizes,
// the one that counts is on the sharpest monitor it touches
function isMainPaint(actor) {
    return actor.peek_stage_views().every(view => view.get_scale() <= paintedScale);
}

function scheduleSettle(effect) {
    settling.add(effect);
    runEvery('settle', SETTLE_MS / 2, () => {
        const now = nowMs();
        for (const e of settling) {
            if (now - e.movedAt >= SETTLE_MS && !inTransition(e.get_actor())) {
                settling.delete(e);
                e.settle();
            }
        }
        return settling.size > 0;
    });
}

// rounded window corners reborn puts a linear filter on every preview to hide
// the blur this extension removes, and it allocates a new buffer per frame while
// the preview changes size, gigabytes during a slow swipe
function isRedundantFilter(effect) {
    return GObject.type_name(effect.constructor.$gtype).includes('linear_filter_effect');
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
        this.paintedAt = 0;
        this._window = null;
        this._image = null;
        this._deviceSize = [0, 0];
        this._settled = false;
        this._fadeIn = null;
        this._seenSerial = -1;
        this._reorders = 0;
        this._nudge = [0, 0];
        this._silenced = [];
    }

    // how much of the settled look is shown over the moving one
    get _fade() {
        return this._fadeIn?.is_playing() ? this._fadeIn.get_progress() : 1;
    }

    vfunc_set_actor(actor) {
        this._detach();
        super.vfunc_set_actor(actor);

        if (actor?.source instanceof Meta.WindowActor) {
            this._window = SourceWindow.acquire(actor.source, this);
            arrangeQueue.add(this);
            if (effects.size === 0) {
                global.stage.connectObject(
                    'before-update', () => arrangeEffects(),
                    'before-paint', (_stage, view) => {
                        paintedScale = view.get_scale();
                        rendersThisFrame = 0;
                    },
                    'after-paint', () => (paintedScale = 0),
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
        this.dropImage();
        this.movedAt = nowMs();
        scheduleSettle(this);
    }

    // an image only fits a preview while it rests
    dropImage() {
        if (!this._image)
            return;
        imageBytes -= this._image.width * this._image.height * 4;
        discard(this._image.buffer);
        this._image = null;
        sharp.delete(this);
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
        // has the buffer ready by the time the preview settles
        if (view && !this._settled)
            imageScratch.request(view.region.width, view.region.height);
        const atRest = view?.fits && this._settled && !this._window.live;
        const image = atRest ? this._prepareImage(view) : null;

        if (!image || this._fade < 1) {
            node.add_child((view && motionNode(actor, view, motionScratch)) ??
                Clutter.ActorNode.new(actor, -1));
        }
        if (image) {
            const opacity = actor.get_paint_opacity() / 255 * this._fade;
            node.add_child(imageNode(actor, view, image, imageScratch, opacity));
            this.paintedAt = nowMs();
            sharp.delete(this);
            sharp.add(this);
        }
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

        const size = [width * device.scaleX, height * device.scaleY];
        // the magnifier paints previews once more
        if (!actor.is_in_clone_paint())
            this._track(size, isMainPaint(actor), flags);
        entry.checkEffects();

        const region = entry.region();
        if (region.width <= 0 || region.height <= 0)
            return null;
        // native window pixels per local unit, and native pixels per device pixel
        const nativeX = region.scale * sourceWidth / width;
        const nativeY = region.scale * sourceHeight / height;
        return {
            fits: isSameSize(size, this._deviceSize),
            hasEffects: entry.hasEffects,
            device,
            region,
            nativeX,
            nativeY,
            footprintX: nativeX / device.scaleX,
            footprintY: nativeY / device.scaleY,
        };
    }

    // notices when the preview changes size and when the window changed
    _track(size, isMain, flags) {
        if (isMain && !isSameSize(size, this._deviceSize)) {
            this._deviceSize = size;
            this.unsettle();
        }

        // dirty without new damage means an effect on the window changed it
        const entry = this._window;
        if (this._settled && (flags & Clutter.EffectPaintFlags.ACTOR_DIRTY) &&
            entry.serial === this._seenSerial)
            entry.touch();
        this._seenSerial = entry.serial;
    }

    // the sharp image of a settled preview and whether it has to be painted first
    _prepareImage({device, region, nativeX, nativeY}) {
        const width = Math.max(Math.round(region.width / nativeX * device.scaleX), 1);
        const height = Math.max(Math.round(region.height / nativeY * device.scaleY), 1);
        const footprint = Math.max(region.width / width, region.height / height);
        if (width > MAX_TEXTURE_SIZE || height > MAX_TEXTURE_SIZE ||
            (!getPipelines().mipmaps && footprint > MAX_FOOTPRINT))
            return null;

        let image = this._image;
        if (image && (image.width !== width || image.height !== height)) {
            this.dropImage();
            image = null;
        }
        const {serial} = this._window;
        if (image) {
            image.refresh = false;
            if (image.serial === serial && isSameRegion(image.region, region))
                return image;
        }

        // an outdated image is better than none until it is this preview's turn
        if (!imageScratch.request(region.width, region.height))
            return image;
        if (rendersThisFrame >= RENDERS_PER_FRAME) {
            requestRepaint(this);
            return image;
        }
        if (!image) {
            const buffer = createImageBuffer(width, height);
            if (!buffer)
                return null;
            image = {buffer, width, height, pipeline: imagePipeline(buffer)};
        }
        rendersThisFrame++;
        this._image = Object.assign(image, {serial, region, refresh: true});
        return image;
    }

    _detach() {
        effects.delete(this);
        settling.delete(this);
        repaintQueue.delete(this);
        arrangeQueue.delete(this);
        this.dropImage();
        this._window?.release(this);
        this._window = null;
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

    motionScratch.drop();
    imageScratch.drop();

    cancelAll();
    emptyTrash();
    dropPipelines();
}
