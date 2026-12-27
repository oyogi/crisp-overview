// SPDX-License-Identifier: GPL-2.0-or-later

import Cogl from 'gi://Cogl';

// largest texture that every gpu supports
const MAX_SIZE = 8192;
// mipmaps are exact averages when the size of a buffer is a multiple of this
const STEP = 64;

const spares = new Set();
let scratch = null;

export function coglContext() {
    return global.stage.get_context().get_backend().get_cogl_context();
}

// disposing a texture by hand can crash cogl when the last reference goes
// away. reuse it until the garbage collector takes it back
function takeTexture(width, height, deep) {
    for (const ref of spares) {
        const buffer = ref.deref();
        if (!buffer) {
            spares.delete(ref);
        } else if (buffer.width === width && buffer.height === height && buffer.deep === deep) {
            spares.delete(ref);
            return buffer.texture;
        }
    }
    return null;
}

export function clearSpares() {
    spares.clear();
}

// a deep buffer also holds the colors of hdr windows, for twice the memory
function createBuffer(width, height, deep) {
    if (width > MAX_SIZE || height > MAX_SIZE)
        return null;
    const {RGBA_8888_PRE, RGBA_FP_16161616_PRE} = Cogl.PixelFormat;
    const texture = takeTexture(width, height, deep) ??
        Cogl.Texture2D.new_with_format(coglContext(), width, height,
            deep ? RGBA_FP_16161616_PRE : RGBA_8888_PRE);
    const framebuffer = Cogl.Offscreen.new_with_texture(texture);
    try {
        framebuffer.allocate();
    } catch {
        return null;
    }
    framebuffer.orthographic(0, 0, width, height, -1, 1);
    return {texture, framebuffer, width, height, deep};
}

// when there is no fade, even a one-pixel resize needs a fresh average.
// keep the visible rectangle exact and let nearby sizes share the allocation
export function resizeImage(image, width, height, deep, immediate) {
    const capacity = size => immediate ? Math.ceil(size / STEP) * STEP : size;
    const w = capacity(width);
    const h = capacity(height);
    let buffer = image?.buffer;
    if (buffer?.width !== w || buffer.height !== h || buffer.deep !== deep) {
        discard(buffer);
        buffer = createBuffer(w, h, deep);
    }
    if (!buffer)
        return null;
    // a reused buffer can still have a smaller viewport after animations resume
    if (immediate || buffer === image?.buffer) {
        buffer.framebuffer.set_viewport(0, 0, width, height);
        buffer.framebuffer.orthographic(0, 0, width, height, -1, 1);
    }
    return {buffer, width, height};
}

// each buffer holds megabytes of gpu memory that the garbage collector does not
// see, waiting for it to free them ran systems out of memory after opening the
// overview a few dozen times
export function discard(buffer) {
    if (!buffer)
        return;
    coglContext().flush();
    buffer.framebuffer.run_dispose();
    spares.add(new WeakRef(buffer));
}

// the buffer that windows are painted into one after another, or null if one is
// too large. it starts as large as the monitor, so that it rarely has to grow
export function getScratch(width, height, deep, monitor) {
    if (scratch?.width >= width && scratch.height >= height && (scratch.deep || !deep))
        return scratch;
    if (width > MAX_SIZE || height > MAX_SIZE)
        return null;

    const [w, h] = [
        Math.max(width, scratch?.width ?? monitor.get_width() + 1),
        Math.max(height, scratch?.height ?? monitor.get_height() + 1),
    ].map(size => Math.min(MAX_SIZE, Math.ceil(size / STEP) * STEP));
    dropScratch();
    scratch = createBuffer(w, h, deep);
    return scratch;
}

export function dropScratch() {
    discard(scratch);
    scratch = null;
}
