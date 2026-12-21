// SPDX-License-Identifier: GPL-2.0-or-later

import {nowMs, runEvery} from './utils.js';

// windows damaged this often in a row are live, their previews are only smoothed
const LIVE_INTERVAL_MS = 100;
const LIVE_STREAK = 3;
const LIVE_COOLDOWN_MS = 400;

const windows = new Map();

function hasEnabledEffects(actor) {
    return actor.has_effects() && actor.get_effects().some(effect => effect.enabled);
}

function scheduleCooldown() {
    runEvery('cooldown', LIVE_COOLDOWN_MS, () => {
        const all = [...windows.values()];
        all.forEach(entry => entry.coolDown());
        return all.some(entry => entry.live);
    });
}

export function isSameRegion(a, b) {
    return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height &&
        a.scale === b.scale;
}

// a window with previews, which only have to be updated when it changes
export class SourceWindow {
    static acquire(source, effect) {
        let entry = windows.get(source);
        if (!entry) {
            entry = new SourceWindow(source);
            windows.set(source, entry);
        }
        entry.users.add(effect);
        return entry;
    }

    constructor(source) {
        this.source = source;
        this.users = new Set();
        this.serial = 0;
        this.live = false;
        this.hasEffects = false;
        this._damagedAt = 0;
        this._streak = 0;

        source.connectObject(
            'damaged', () => this.touch(),
            'destroy', () => this._forget(),
            this);
    }

    // the window painted something new
    touch() {
        const now = nowMs();
        this.serial++;
        this._streak = now - this._damagedAt < LIVE_INTERVAL_MS ? this._streak + 1 : 0;
        this._damagedAt = now;
        // it may have new surfaces
        if (this.hasEffects)
            this._allowHalfSize(this.source, false);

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
        let found = hasEnabledEffects(this.source);
        for (let child = this.source.get_first_child(); child && !found;
            child = child.get_next_sibling())
            found = hasEnabledEffects(child);
        if (this.hasEffects === found)
            return;
        this.hasEffects = found;
        this._allowHalfSize(this.source, !found);
        for (const actor of [this.source, ...this.source.get_children()])
            actor.get_effects().forEach(effect => effect.queue_repaint());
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

    release(effect) {
        this.users.delete(effect);
        if (this.users.size > 0 || windows.get(this.source) !== this)
            return;
        if (this.hasEffects)
            this._allowHalfSize(this.source, true);
        this._forget();
    }

    _forget() {
        windows.delete(this.source);
        this.source.disconnectObject(this);
    }
}
