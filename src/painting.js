// SPDX-License-Identifier: GPL-2.0-or-later

import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import Graphene from 'gi://Graphene';

import {getPipelines, setUniforms} from './shaders.js';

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
    if (!device || !(region.width > 0 && region.height > 0))
        return null;

    // pixels of the window per local unit and per pixel on the screen
    const [sourceWidth, sourceHeight] = actor.get_source().get_size();
    const nativeX = region.scaleX * sourceWidth / width;
    const nativeY = region.scaleY * sourceHeight / height;
    return {
        framebuffer,
        device,
        region,
        size: [width * device.scaleX, height * device.scaleY],
        nativeX,
        nativeY,
        footprintX: nativeX / device.scaleX,
        footprintY: nativeY / device.scaleY,
    };
}

// paints a window, scaled and moved, into a buffer that is drawn with a pipeline
function windowNode(actor, opacity, {framebuffer, texture}, pipeline, scaleX, scaleY, x, y) {
    // cogl defers drawing, so an earlier preview this frame may still have to
    // read the buffer before it is overwritten
    framebuffer.get_context().flush();

    framebuffer.set_modelview_matrix(
        new Graphene.Matrix().init_from_2d(scaleX, 0, 0, scaleY, x, y));
    pipeline.set_layer_texture(0, texture);
    const node = Clutter.LayerNode.new_to_framebuffer(framebuffer, pipeline);
    node.add_child(Clutter.ActorNode.new(actor, opacity));
    return node;
}

// filters a window straight to the screen, for previews in motion. returns null
// when it has to be drawn as usual
export function motionNode(actor, view, scratch, windowEffects) {
    const {region, nativeX, nativeY, footprintX, footprintY} = view;
    const footprint = Math.min(footprintX, footprintY);
    if (footprint < 1.001)
        return null;

    // halved until one to two pixels are left to filter. painting the window
    // at half size does the first step for free, unless effects on it, which
    // are drawn without averaging, are in the way. mipmaps do the others
    const halvings = Math.floor(Math.log2(footprint));
    const painted = windowEffects ? 0 : Math.min(halvings, 1);
    const level = halvings - painted;
    const reduction = 2 ** -painted;
    const scaleX = nativeX * reduction;
    const scaleY = nativeY * reduction;
    // the transparent border lets the edges of the window blend smoothly
    const margin = 2 << level;
    const left = Math.floor(region.x * reduction) - margin;
    const top = Math.floor(region.y * reduction) - margin;
    const width = Math.ceil((region.x + region.width) * reduction) + margin - left;
    const height = Math.ceil((region.y + region.height) * reduction) + margin - top;
    const buffer = scratch.fit(width, height, view.framebuffer);
    if (!buffer)
        return null;

    const {motion, motionMipmaps} = getPipelines();
    const pipeline = level > 0 ? motionMipmaps : motion;
    setUniforms(pipeline, {
        'crisp_pixel': [
            footprintX * reduction / buffer.width,
            footprintY * reduction / buffer.height,
        ],
        // reading between pixels blurs more the fewer of them there are, this
        // keeps the sharpness steady while the size changes
        'crisp_contrast': [
            (halvings > 0 ? 0.62 : 0.4) * 2 ** halvings / footprint,
        ],
    });
    const node = windowNode(actor, -1, buffer, pipeline, scaleX, scaleY, -left, -top);
    const box = Clutter.ActorBox.new(left / scaleX, top / scaleY,
        (left + width) / scaleX, (top + height) / scaleY);
    node.add_texture_rectangle(box, 0, 0, width / buffer.width, height / buffer.height);
    return node;
}

// shows the image of a settled preview. with a scratch buffer the window is first
// averaged into the image again. returns null when there is no memory for that
export function imageNode(actor, view, image, scratch, fade) {
    const {device, region, nativeX, nativeY} = view;
    const {texture, framebuffer, width, height} = image;
    const buffer = scratch?.fit(region.width, region.height, view.framebuffer);
    if (buffer === null)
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
        'crisp_contrast': [0.3],
    });

    // window at native size -> scratch -> averaged image -> screen
    const node = buffer
        ? Clutter.LayerNode.new_to_framebuffer(framebuffer, present)
        : Clutter.PipelineNode.new(present);
    node.add_texture_rectangle(
        Clutter.ActorBox.new(x, y, x + width / device.scaleX, y + height / device.scaleY),
        0, 0, 1, 1);
    if (buffer)
        node.add_child(averageNode(actor, view, image, buffer));
    return node;
}

function averageNode(actor, {region, nativeX, nativeY}, {width, height}, buffer) {
    const {average} = getPipelines();
    setUniforms(average, {
        'crisp_size': [buffer.width, buffer.height],
        'crisp_limit': [region.width, region.height],
        'crisp_footprint': [region.width / width, region.height / height],
    });
    const node = windowNode(actor, 255, buffer, average, nativeX, nativeY,
        -region.x, -region.y);
    node.add_texture_rectangle(Clutter.ActorBox.new(0, 0, width, height),
        0, 0, region.width / buffer.width, region.height / buffer.height);
    return node;
}
