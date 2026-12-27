// SPDX-License-Identifier: GPL-2.0-or-later

import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import St from 'gi://St';

import {adjustAnimationTime} from 'resource:///org/gnome/shell/misc/animationUtils.js';

import {clearSpares, discard, dropScratch, resizeImage} from './buffers.js';
import {averageWindow, imageNode, measure, motionNode} from './painting.js';
import {dropPipelines, MAX_FOOTPRINT, releaseTextures} from './shaders.js';
import {hasEffects, isDeep, paintedRegion} from './windows.js';

export const EFFECT_NAME = 'crisp-overview';

// a preview is sharpened once it has kept its size for this long
const SETTLE_MS = 60;
const FADE_MS = 120;

const effects = new Set();

// true while the overview opens, closes or follows a swipe, even when the
// fingers rest halfway
function inTransition(actor) {
    const preview = actor.get_parent().get_parent();
    return preview._overviewAdjustment?.getStateTransitionParams().transitioning;
}

// rounded window corners reborn puts a linear filter on every preview to hide
// the blur this extension removes, and it allocates a new buffer per frame while
// the preview changes size, gigabytes during a slow swipe
function isRedundantFilter(effect) {
    return effect instanceof Clutter.ShaderEffect &&
        GObject.type_name(effect.constructor.$gtype) === 'Gjs_effect_linear_filter_effect_';
}

function isSameSize(a, b, tolerance) {
    return Math.abs(a[0] - b[0]) < tolerance && Math.abs(a[1] - b[1]) < tolerance;
}

export class CrispEffect extends Clutter.Effect {
    static {
        GObject.registerClass(this);
    }

    _source = null;
    _size = [0, 0];
    _region = null;
    _image = null;
    // the image no longer shows what is in the window
    _stale = true;
    // how much of the image is shown over the preview in motion
    _fade = 0;
    _fadeIn = null;
    _filters = new Set();
    _otherEffects = false;
    _deep = false;
    // effects on the window keep a copy of it, which CopyEffect renews by painting
    // this second clone. painting the preview itself out of turn can crash, clutter
    // may still point at an effect that was removed from it
    clone = null;
    copyStale = false;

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
            St.Settings.get().connectObject('notify::enable-animations',
                () => effects.forEach(effect => effect._syncAnimations()), effects);
        }
        effects.add(this);

        this._syncAnimations();
        // remove_window() can unparent a preview without destroying it
        actor.connectObject('parent-set', () => actor.remove_effect(this), this);
        // clutter clears the source of a clone before detaching its effects
        this._source = actor.get_source();
        this._source.connectObject('damaged', () => {
            this.copyStale = this.clone !== null;
        }, this);
        this._checkWindow();
    }

    _syncAnimations() {
        this._fadeIn?.stop();
        this._fadeIn = null;
        const duration = adjustAnimationTime(FADE_MS);
        if (!duration) {
            this._fade = 1;
            this.queue_repaint();
            return;
        }

        const actor = this.get_actor();
        this._fadeIn = new Clutter.Timeline({
            actor,
            delay: SETTLE_MS,
            duration,
            progress_mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        });
        this._fadeIn.connect('started', () => {
            if (inTransition(actor))
                this._unsettle();
            else if (this.clone)
                this._refreshCopy();
        });
        this._fadeIn.connect('new-frame', () => {
            this._fade = this._fadeIn.get_progress();
            this.queue_repaint();
        });
    }

    _detach() {
        this.get_actor().disconnectObject(this);
        this._restoreFilters();
        this._source.disconnectObject(this);
        this._source = null;
        this.clone?.destroy();
        this.clone = null;
        this.copyStale = false;
        this._fadeIn?.stop();
        this._fadeIn = null;
        this._dropImage();
        effects.delete(this);
        if (effects.size > 0)
            return;

        // the overview is closed
        global.stage.disconnectObject(effects);
        St.Settings.get().disconnectObject(effects);
        dropScratch();
        releaseTextures();
    }

    // clear_effects() doesn't notify, and an effect can be toggled in place
    _checkEffects() {
        const attached = this.get_actor().get_effects();
        const otherEffects = attached.some(effect =>
            effect !== this && effect.enabled && !isRedundantFilter(effect));
        if (otherEffects && this._otherEffects)
            return;
        this._otherEffects = otherEffects;
        this._checkWindow();

        // the linear filter is only redundant while we draw the preview
        if (this._otherEffects) {
            this._restoreFilters();
            this._dropImage();
            this._region = null;
            return;
        }
        for (const filter of attached) {
            if (filter === this || !filter.enabled || !isRedundantFilter(filter))
                continue;
            if (!this._filters.has(filter)) {
                this._filters.add(filter);
                filter.connectObject('notify::actor', () => this._restoreFilter(filter), this);
            }
            filter.enabled = false;
        }
    }

    _restoreFilters() {
        for (const filter of this._filters)
            this._restoreFilter(filter);
    }

    _restoreFilter(filter) {
        filter.disconnectObject(this);
        this._filters.delete(filter);
        filter.enabled = true;
    }

    _checkWindow() {
        const actor = this.get_actor();
        const source = actor.get_source();
        const active = !this._otherEffects && source !== null && hasEffects(source);
        if (active === (this.clone !== null))
            return;

        this._region = null;
        if (active) {
            this.clone = new Clutter.Clone({source, visible: false});
            actor.add_child(this.clone);
            this._refreshCopy();
        } else {
            this.clone.destroy();
            this.clone = null;
            this.copyStale = false;
        }
        this.queue_repaint();
    }

    // prime the effect at full size without changing the window's mipmap policy
    _refreshCopy() {
        this._source.get_first_child()?.queue_redraw();
        this.copyStale = true;
    }

    // shows the preview as if in motion until it has rested for a while
    _unsettle() {
        if (!this._fadeIn) {
            this._stale = true;
            return;
        }
        this._dropImage();
        this._fade = 0;
        this._fadeIn.stop();
        this._fadeIn.start();
    }

    _dropImage() {
        discard(this._image?.buffer);
        this._image = null;
    }

    vfunc_paint_node(node, paintContext, flags) {
        const actor = this.get_actor();
        if (this._otherEffects) {
            node.add_child(Clutter.ActorNode.new(actor, -1));
            return;
        }
        const source = actor.get_source();
        const monitorScale = Math.max(
            ...actor.peek_stage_views().map(view => view.get_scale()));
        if (!this._region || flags & Clutter.EffectPaintFlags.ACTOR_DIRTY) {
            this._deep = source ? isDeep(source) : false;
            this._region = source &&
                paintedRegion(source, this.clone !== null, monitorScale);
            this._stale = true;
        }
        const view = measure(actor, paintContext.get_framebuffer(), this._region, this._deep);
        const rested = view !== null && this._prepareImage(actor, view, monitorScale);
        // comes first, as windows may blur what is on the screen behind them
        const painted = rested && this._stale
            ? averageWindow(node, actor, view, this._image)
            : null;
        if (painted)
            this._stale = false;

        if (rested && !this._stale) {
            node.add_child(imageNode(actor, view, this._image, this._fade, painted));
        } else {
            node.add_child((view && motionNode(actor, view, this.clone !== null)) ??
                Clutter.ActorNode.new(actor, -1));
        }
    }

    // whether the preview has rested and there is a buffer for its sharp image
    _prepareImage(actor, view, monitorScale) {
        // screenshots, the magnifier and less sharp monitors paint the preview
        // at other sizes, which do not count
        const size = actor.get_transformed_size().map(length => length * monitorScale);
        if (!isSameSize(size, this._size, 0.01)) {
            this._size = size;
            this._unsettle();
        }
        const {region, deep, footprintX, footprintY} = view;
        if (this._fade === 0 || !isSameSize(size, view.size, 0.1) ||
            (!this._fadeIn && inTransition(actor)))
            return false;

        const width = Math.max(Math.round(region.width / footprintX), 1);
        const height = Math.max(Math.round(region.height / footprintY), 1);
        // rounding a narrow preview down can put a pixel beyond the shader's reach
        if (region.width > width * MAX_FOOTPRINT || region.height > height * MAX_FOOTPRINT)
            return false;
        if (this._image?.width !== width || this._image.height !== height || this._image.buffer.deep !== deep) {
            this._image = resizeImage(this._image, width, height, deep, !this._fadeIn);
            this._stale = true;
        }
        return this._image !== null;
    }
}

export function removeAllEffects() {
    for (const effect of [...effects])
        effect.get_actor().remove_effect(effect);
    clearSpares();
    dropPipelines();
}

// effects on a window, like rounded corners, copy it when it changes. if a small
// workspace thumbnail is painted first, mutter gives them half size textures, and
// the preview would show that blurry copy. this effect goes on the whole overview
// and paints changed windows before anything else, clipped to nothing
export class CopyEffect extends Clutter.Effect {
    static {
        GObject.registerClass(this);
    }

    vfunc_paint_node(node) {
        let hidden = null;
        for (const effect of effects) {
            // mutter crashes on some windows if their clone is not on the stage
            if (!effect.copyStale || !effect.clone?.get_stage())
                continue;
            if (!hidden) {
                hidden = Clutter.ClipNode.new();
                hidden.add_rectangle(new Clutter.ActorBox());
            }
            hidden.add_child(Clutter.ActorNode.new(effect.clone, 255));
            effect.copyStale = false;
        }
        if (hidden)
            node.add_child(hidden);
        node.add_child(Clutter.ActorNode.new(this.get_actor(), -1));
    }
}
