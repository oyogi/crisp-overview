// SPDX-License-Identifier: GPL-2.0-or-later

import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import Graphene from 'gi://Graphene';

import {getScratch} from './buffers.js';
import {getPipelines, setUniforms} from './shaders.js';

// contrast added to a preview at rest. in motion it also has to make up for
// reading between pixels, which blurs small differences, more so if the window
// was halved. together these keep text equally strong at every size
const REST_CONTRAST = 0.3;
const MOTION_CONTRAST = 0.4;
const HALVED_CONTRAST = 0.62;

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

// where a preview lands on the screen, or null when it has to be drawn as usual
export function measure(actor, framebuffer, region) {
    const [width, height] = actor.get_size();
    const device = project(framebuffer, width, height);
    if (!device || !(region?.width > 0 && region.height > 0))
        return null;

    // pixels of the window per local unit and per pixel on the screen
    const [sourceWidth, sourceHeight] = actor.get_source().get_size();
    const nativeX = region.scaleX * sourceWidth / width;
    const nativeY = region.scaleY * sourceHeight / height;
    const footprintX = nativeX / device.scaleX;
    const footprintY = nativeY / device.scaleY;
    return {
        framebuffer,
        device,
        region,
        size: [width * device.scaleX, height * device.scaleY],
        nativeX,
        nativeY,
        footprintX,
        footprintY,
        halvings: Math.max(Math.floor(Math.log2(Math.min(footprintX, footprintY))), 0),
    };
}

// makes room for a window in the scratch buffer, halved by painting it smaller or
// not, with a transparent border that lets its edges blend smoothly
function placeWindow({framebuffer, region, nativeX, nativeY, halvings}, painted) {
    const reduction = 2 ** -painted;
    const border = 2 << (halvings - painted);
    const left = Math.floor(region.x * reduction) - border;
    const top = Math.floor(region.y * reduction) - border;
    const width = Math.ceil((region.x + region.width) * reduction) + border - left;
    const height = Math.ceil((region.y + region.height) * reduction) + border - top;
    const buffer = getScratch(width, height, framebuffer);
    return buffer && {
        buffer,
        left,
        top,
        width,
        height,
        scaleX: nativeX * reduction,
        scaleY: nativeY * reduction,
    };
}

// paints a window into the scratch buffer, which is then drawn with a pipeline
function windowNode(actor, opacity, {buffer, left, top, scaleX, scaleY}, pipeline) {
    const {framebuffer, texture} = buffer;
    // cogl defers drawing, so an earlier preview this frame may still have to
    // read the buffer before it is overwritten
    framebuffer.get_context().flush();

    framebuffer.set_modelview_matrix(
        new Graphene.Matrix().init_from_2d(scaleX, 0, 0, scaleY, -left, -top));
    pipeline.set_layer_texture(0, texture);
    const node = Clutter.LayerNode.new_to_framebuffer(framebuffer, pipeline);
    node.add_child(Clutter.ActorNode.new(actor, opacity));
    return node;
}

// filters a window straight to the screen, for previews in motion. returns null
// when it has to be drawn as usual
export function motionNode(actor, view, native) {
    const {footprintX, footprintY, halvings} = view;
    const footprint = Math.min(footprintX, footprintY);
    if (footprint < 1.001)
        return null;

    // halved until one to two pixels are left to filter. painting the window at
    // half size does the first step for free, mipmaps do the others
    const painted = native ? 0 : Math.min(halvings, 1);
    const area = placeWindow(view, painted);
    if (!area)
        return null;
    const {buffer, left, top, width, height, scaleX, scaleY} = area;
    const {motion, motionMipmaps} = getPipelines();
    const pipeline = halvings > painted ? motionMipmaps : motion;
    setUniforms(pipeline, {
        'crisp_pixel': [
            footprintX * 2 ** -painted / buffer.width,
            footprintY * 2 ** -painted / buffer.height,
        ],
        // reading between pixels blurs more the fewer of them there are
        'crisp_contrast': [
            (halvings > 0 ? HALVED_CONTRAST : MOTION_CONTRAST) *
                2 ** halvings / footprint,
        ],
    });
    const node = windowNode(actor, -1, area, pipeline);
    node.add_texture_rectangle(
        Clutter.ActorBox.new(left / scaleX, top / scaleY,
            (left + width) / scaleX, (top + height) / scaleY),
        0, 0, width / buffer.width, height / buffer.height);
    return node;
}

// shows the image of a settled preview, averaging the window into it again if it
// is stale. returns null when the window is too large for that
export function imageNode(actor, view, image, stale, fade) {
    const {device, region, nativeX, nativeY} = view;
    const {texture, framebuffer, width, height} = image;
    const average = stale ? averageNode(actor, view, image) : null;
    if (stale && !average)
        return null;

    // whole device pixels, so nothing resamples the image again
    const originX = region.x / nativeX;
    const originY = region.y / nativeY;
    const deviceX = device.x + originX * device.scaleX;
    const deviceY = device.y + originY * device.scaleY;
    const x = originX + (Math.round(deviceX) - deviceX) / device.scaleX;
    const y = originY + (Math.round(deviceY) - deviceY) / device.scaleY;

    const {present} = getPipelines();
    const color = new Cogl.Color();
    const opacity = actor.get_paint_opacity() / 255 * fade;
    color.init_from_4f(opacity, opacity, opacity, opacity);
    present.set_color(color);
    present.set_layer_texture(0, texture);
    setUniforms(present, {
        'crisp_pixel': [1 / width, 1 / height],
        'crisp_contrast': [REST_CONTRAST],
    });

    const node = average
        ? Clutter.LayerNode.new_to_framebuffer(framebuffer, present)
        : Clutter.PipelineNode.new(present);
    node.add_texture_rectangle(
        Clutter.ActorBox.new(x, y, x + width / device.scaleX, y + height / device.scaleY),
        0, 0, 1, 1);
    if (average)
        node.add_child(average);
    return node;
}

function averageNode(actor, view, {width, height}) {
    const {region} = view;
    const area = placeWindow(view, 0);
    if (!area)
        return null;
    const {buffer} = area;
    const {average} = getPipelines();
    setUniforms(average, {
        'crisp_size': [buffer.width, buffer.height],
        'crisp_footprint': [region.width / width, region.height / height],
    });
    const node = windowNode(actor, 255, area, average);
    const x = region.x - area.left;
    const y = region.y - area.top;
    node.add_texture_rectangle(Clutter.ActorBox.new(0, 0, width, height),
        x / buffer.width, y / buffer.height,
        (x + region.width) / buffer.width, (y + region.height) / buffer.height);
    return node;
}
