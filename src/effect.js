// SPDX-License-Identifier: GPL-2.0-or-later

import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';

import {adjustAnimationTime} from 'resource:///org/gnome/shell/misc/animationUtils.js';

import {createBuffer, discard, Scratch} from './buffers.js';
import {imageNode, imagePipeline, measure, motionNode} from './painting.js';
import {dropPipelines, MAX_FOOTPRINT} from './shaders.js';
import {allowHalfSize, hasEffects} from './windows.js';

export const EFFECT_NAME = 'crisp-overview';

// a preview is sharpened once it has kept its size for this long
const SETTLE_MS = 60;
const FADE_MS = 120;

const effects = new Set();

// a preview can be drawn moving and sharpened in the same frame, sharing one
// buffer would show one of them at the scale of the other
const motionScratch = new Scratch();
const imageScratch = new Scratch();

// true while the overview opens, closes or follows a swipe, even when the
// fingers rest halfway
function inTransition(actor) {
    const preview = actor.get_parent()?.get_parent();
    return preview?._overviewAdjustment?.getStateTransitionParams?.().transitioning ?? false;
}

// rounded window corners reborn puts a linear filter on every preview to hide
// the blur this extension removes, and it allocates a new buffer per frame while
// the preview changes size, gigabytes during a slow swipe
function isRedundantFilter(effect) {
    return GObject.type_name(effect.constructor.$gtype).includes('linear_filter_effect');
}

function isSameSize(a, b, tolerance) {
    return Math.abs(a[0] - b[0]) < tolerance && Math.abs(a[1] - b[1]) < tolerance;
}

// the size of a preview on the sharpest monitor it touches. screenshots, the
// magnifier and other monitors paint it at other sizes, which do not count
function targetSize(actor) {
    const scale = Math.max(...actor.peek_stage_views().map(view => view.get_scale()));
    return actor.get_transformed_size().map(size => size * scale);
}

export class CrispEffect extends Clutter.Effect {
    static {
        GObject.registerClass(this);
    }

    _size = [0, 0];
    _image = null;
    // the image no longer shows what is in the window
    _stale = true;
    // how much of the image is shown over the preview in motion
    _fade = 0;
    _fadeIn = null;
    _filter = null;
    _otherEffects = false;
    _windowEffects = false;

    vfunc_set_actor(actor) {
        if (this.get_actor())
            this._detach();
        super.vfunc_set_actor(actor);
        if (actor)
            this._attach(actor);
    }

    _attach(actor) {
        // other extensions add their effects later, but before the next frame
        if (effects.size === 0) {
            global.stage.connectObject('before-update',
                () => effects.forEach(effect => effect._checkEffects()), effects);
        }
        effects.add(this);
        this._fadeIn = new Clutter.Timeline({
            actor,
            delay: SETTLE_MS,
            duration: adjustAnimationTime(FADE_MS) || 1,
            progress_mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        });
        this._fadeIn.connect('started', () => {
            if (inTransition(actor))
                this._unsettle();
            else
                this._checkWindow(actor.get_source());
        });
        this._fadeIn.connect('new-frame', () => {
            this._fade = this._fadeIn.get_progress();
            this.queue_repaint();
        });
        this._checkWindow(actor.get_source());
    }

    _detach() {
        this._fadeIn.stop();
        this._dropImage();
        effects.delete(this);
        if (effects.size > 0)
            return;

        // the overview is closed
        global.stage.disconnectObject(effects);
        motionScratch.drop();
        imageScratch.drop();
        for (const source of global.get_window_actors())
            allowHalfSize(source, true);
    }

    // shows the preview as if in motion until it has rested for a while
    _unsettle() {
        this._fade = 0;
        this._dropImage();
        this._fadeIn.stop();
        this._fadeIn.start();
    }

    _dropImage() {
        discard(this._image?.buffer);
        this._image = null;
    }

    vfunc_paint_node(node, paintContext, flags) {
        const actor = this.get_actor();
        if (flags & Clutter.EffectPaintFlags.ACTOR_DIRTY)
            this._stale = true;
        const view = this._otherEffects
            ? null
            : measure(actor, paintContext.get_framebuffer(), this._windowEffects);
        const image = view ? this._prepareImage(actor, view) : null;

        if (!image || this._fade < 1) {
            node.add_child((view && motionNode(actor, view, motionScratch)) ??
                Clutter.ActorNode.new(actor, -1));
        }
        if (image) {
            const opacity = actor.get_paint_opacity() / 255 * this._fade;
            node.add_child(imageNode(actor, view, image, opacity));
        }
    }

    // effects of other extensions on the preview
    _checkEffects() {
        this._otherEffects = false;
        for (const effect of this.get_actor().get_effects()) {
            if (effect === this || !effect.enabled)
                continue;
            if (isRedundantFilter(effect)) {
                effect.enabled = false;
                this._filter = effect;
            } else {
                this._otherEffects = true;
            }
        }
    }

    // effects on the window, which can get new surfaces as well
    _checkWindow(source) {
        const found = hasEffects(source);
        allowHalfSize(source, !found);
        if (found !== this._windowEffects) {
            this._windowEffects = found;
            (source.get_first_child() ?? source).queue_redraw();
        }
    }

    // the sharp image of a preview at rest, painted again if the window changed
    _prepareImage(actor, view) {
        const size = targetSize(actor);
        if (!isSameSize(size, this._size, 0.01)) {
            this._size = size;
            this._unsettle();
        }
        const {region, footprintX, footprintY} = view;
        if (this._fade === 0 || !isSameSize(size, view.size, 0.1) ||
            Math.max(footprintX, footprintY) > MAX_FOOTPRINT)
            return null;

        const width = Math.max(Math.round(region.width / footprintX), 1);
        const height = Math.max(Math.round(region.height / footprintY), 1);
        if (this._image?.width !== width || this._image.height !== height) {
            this._dropImage();
            this._stale = true;
        }
        const scratch = this._stale
            ? imageScratch.fit(region.width, region.height, view.framebuffer)
            : null;
        if (this._stale && !scratch)
            return null;
        if (!this._image) {
            const buffer = createBuffer(width, height);
            if (!buffer)
                return null;
            this._image = {buffer, width, height, pipeline: imagePipeline(buffer)};
        }
        this._stale = false;
        this._image.scratch = scratch;
        return this._image;
    }

    // puts the preview back as it was found
    restore() {
        if (this._filter)
            this._filter.enabled = true;
        this.get_actor().remove_effect(this);
    }
}

export function removeAllEffects() {
    for (const effect of [...effects])
        effect.restore();
    dropPipelines();
}
