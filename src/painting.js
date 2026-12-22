// SPDX-License-Identifier: GPL-2.0-or-later

import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import Graphene from 'gi://Graphene';

import {getPipelines, setUniforms} from './shaders.js';
import {paintedRegion} from './windows.js';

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
export function measure(actor, framebuffer, windowEffects) {
    const source = actor.get_source();
    const [width, height] = actor.get_size();
    const device = project(framebuffer, width, height);
    const region = device && source ? paintedRegion(source) : null;
    if (!(region?.width > 0 && region.height > 0))
        return null;

    // pixels of the window per local unit and per pixel on the screen
    const [sourceWidth, sourceHeight] = source.get_size();
    const nativeX = region.scale * sourceWidth / width;
    const nativeY = region.scale * sourceHeight / height;
    return {
        framebuffer,
        windowEffects,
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

// filters a window straight to the screen, for previews in motion and live
// windows. returns null when it has to be drawn as usual
export function motionNode(actor, view, scratch) {
    const {region, nativeX, nativeY, footprintX, footprintY} = view;
    const footprint = Math.min(footprintX, footprintY);
    if (footprint < 1.001)
        return null;
    const {mipmaps, motion} = getPipelines();

    // halved until one to two pixels are left to filter. painting the window
    // at half size does the first step for free, unless effects on it, which
    // are drawn without averaging, are in the way. mipmaps do the others
    const halvings = Math.floor(Math.log2(footprint));
    const painted = view.windowEffects ? 0 : Math.min(halvings, 1);
    const level = mipmaps ? halvings - painted : 0;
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

    const pipeline = motion[level > 0 ? 1 : 0];
    setUniforms(pipeline, {
        'crisp_level': [level],
        'crisp_pixel': [
            footprintX * reduction / buffer.width,
            footprintY * reduction / buffer.height,
        ],
        // reading between pixels blurs more the fewer of them there are, this
        // keeps the sharpness steady while the size changes
        'crisp_contrast': [
            (halvings > 0 ? 0.42 : 0.27) * 2 ** (painted + level) / footprint,
        ],
    });
    const node = windowNode(actor, -1, buffer, pipeline, scaleX, scaleY, -left, -top);
    const box = Clutter.ActorBox.new(left / scaleX, top / scaleY,
        (left + width) / scaleX, (top + height) / scaleY);
    node.add_texture_rectangle(box, 0, 0, width / buffer.width, height / buffer.height);
    return node;
}

// shows the sharp image of a settled preview, painting it first if necessary
export function imageNode(actor, view, image, opacity) {
    const {device, region, nativeX, nativeY} = view;
    const {buffer, width, height, pipeline, scratch} = image;
    // whole device pixels, so nothing resamples the image again
    const originX = region.x / nativeX;
    const originY = region.y / nativeY;
    const deviceX = device.x + originX * device.scaleX;
    const deviceY = device.y + originY * device.scaleY;
    const x = originX + (Math.round(deviceX) - deviceX) / device.scaleX;
    const y = originY + (Math.round(deviceY) - deviceY) / device.scaleY;
    const box = Clutter.ActorBox.new(x, y,
        x + width / device.scaleX, y + height / device.scaleY);

    const color = new Cogl.Color();
    color.init_from_4f(opacity, opacity, opacity, opacity);
    pipeline.set_color(color);

    // window at native size -> scratch -> filtered image -> screen
    const node = scratch
        ? Clutter.LayerNode.new_to_framebuffer(buffer.framebuffer, pipeline)
        : Clutter.PipelineNode.new(pipeline);
    node.add_texture_rectangle(box, 0, 0, 1, 1);
    if (scratch)
        node.add_child(averageNode(actor, view, width, height, scratch));
    return node;
}

function averageNode(actor, {region, nativeX, nativeY}, width, height, buffer) {
    const {average, mipmaps} = getPipelines();
    const footprintX = region.width / width;
    const footprintY = region.height / height;
    // four to eight texels per pixel keep the averaging inside a level negligible
    const level = mipmaps
        ? Math.max(Math.floor(Math.log2(Math.max(footprintX, footprintY) / 4)), 0)
        : 0;
    const pipeline = average[level > 0 ? 1 : 0];
    const ratio = 2 ** -level;

    setUniforms(pipeline, {
        'crisp_size': [buffer.width * ratio, buffer.height * ratio],
        'crisp_limit': [region.width * ratio, region.height * ratio],
        'crisp_footprint': [footprintX * ratio, footprintY * ratio],
        'crisp_level': [level],
    });
    const node = windowNode(actor, 255, buffer, pipeline, nativeX, nativeY,
        -region.x, -region.y);
    node.add_texture_rectangle(Clutter.ActorBox.new(0, 0, width, height),
        0, 0, region.width / buffer.width, region.height / buffer.height);
    return node;
}

export function imagePipeline({texture, width, height}) {
    const pipeline = getPipelines().present.copy();
    pipeline.set_layer_texture(0, texture);
    setUniforms(pipeline, {'crisp_texel': [1 / width, 1 / height]});
    return pipeline;
}
