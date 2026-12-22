// SPDX-License-Identifier: GPL-2.0-or-later

import Cogl from 'gi://Cogl';

// largest texture that every gpu supports
const MAX_SIZE = 8192;
// mipmaps are exact averages when the size of a buffer is a multiple of this
const STEP = 64;

let scratch = null;

export function coglContext() {
    return global.stage.get_context().get_backend().get_cogl_context();
}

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

// each buffer holds megabytes of gpu memory that the garbage collector does not
// see, waiting for it to free them ran systems out of memory after opening the
// overview a few dozen times
export function discard(buffer) {
    if (!buffer)
        return;
    coglContext().flush();
    buffer.framebuffer.run_dispose();
    buffer.texture.run_dispose();
}

// the buffer that windows are painted into one after another, or null if one is
// too large. it starts as large as the monitor, so that it rarely has to grow
export function getScratch(width, height, monitor) {
    if (scratch?.width >= width && scratch.height >= height)
        return scratch;
    if (width > MAX_SIZE || height > MAX_SIZE)
        return null;

    const [w, h] = [
        Math.max(width, scratch?.width ?? monitor.get_width() + 1),
        Math.max(height, scratch?.height ?? monitor.get_height() + 1),
    ].map(size => Math.ceil(size / STEP) * STEP);
    dropScratch();
    scratch = createBuffer(w, h);
    return scratch;
}

export function dropScratch() {
    discard(scratch);
    scratch = null;
}
