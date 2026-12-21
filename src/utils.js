// SPDX-License-Identifier: GPL-2.0-or-later

import GLib from 'gi://GLib';

const sources = new Map();

export const nowMs = () => GLib.get_monotonic_time() / 1000;

export function coglContext() {
    return global.stage.get_context().get_backend().get_cogl_context();
}

// runs the callback once the shell is idle, one per key at a time
export function runIdle(key, callback) {
    if (sources.has(key))
        return;
    sources.set(key, GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
        sources.delete(key);
        callback();
        return GLib.SOURCE_REMOVE;
    }));
}

// repeats the callback until it returns false, one per key at a time
export function runEvery(key, ms, callback) {
    if (sources.has(key))
        return;
    sources.set(key, GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
        if (callback())
            return GLib.SOURCE_CONTINUE;
        sources.delete(key);
        return GLib.SOURCE_REMOVE;
    }));
}

export function cancelAll() {
    for (const id of sources.values())
        GLib.source_remove(id);
    sources.clear();
}
