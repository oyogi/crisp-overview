// SPDX-License-Identifier: GPL-2.0-or-later

import Cogl from 'gi://Cogl';

import {coglContext, nowMs, runEvery, runIdle} from './utils.js';

export const MAX_TEXTURE_SIZE = 8192;
// mipmaps are exact averages when the size of a buffer is a multiple of this
const BUFFER_STEP = 64;
const SCRATCH_IDLE_MS = 5000;

const trash = [];

export function createBuffer(width, height) {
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

export function emptyTrash() {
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
export function discard(buffer) {
    if (!buffer)
        return;
    trash.push(buffer);
    runIdle('trash', emptyTrash);
}

// buffer that windows are painted into one after another, allocated between
// frames and freed once unused
export class Scratch {
    constructor(name, onReady) {
        this._name = name;
        this._onReady = onReady;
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
        runIdle(this._name, () => this._allocate());
        return false;
    }

    _allocate() {
        const [width, height] = this._size
            .map(size => Math.ceil(size / BUFFER_STEP) * BUFFER_STEP);
        discard(this.buffer);
        this.buffer = createBuffer(width, height);
        this._usedAt = nowMs();
        if (!this.buffer) {
            this._limit = this._size[0] * this._size[1];
            this._size = [0, 0];
        }

        runEvery(`${this._name}-idle`, SCRATCH_IDLE_MS, () => {
            const used = nowMs() - this._usedAt < SCRATCH_IDLE_MS;
            if (!used)
                this.drop();
            return used;
        });
        this._onReady();
    }

    drop() {
        discard(this.buffer);
        this.buffer = null;
        this._size = [0, 0];
        this._limit = Infinity;
    }
}
