// SPDX-License-Identifier: GPL-2.0-or-later

import Cogl from 'gi://Cogl';
import GObject from 'gi://GObject';

import {coglContext} from './buffers.js';

// window pixels per screen pixel that can be averaged without mipmaps
export const MAX_FOOTPRINT = 16;
// strength of the edge contrast added to previews, from 0 to 1
const SHARPNESS = 0.6;

const AVERAGE_DECLARATIONS = `
uniform vec2 crisp_size;
uniform vec2 crisp_limit;
uniform vec2 crisp_footprint;
`;

// cogl may lower the level by half, which is halfway between two levels and up to
// the driver. a quarter more stays closest to the right one with or without that
const FETCH_LEVEL = `
uniform float crisp_level;
vec4 crisp_fetch(sampler2D s, vec2 uv) { return textureLod(s, uv, crisp_level + 0.25); }
`;
// glsl es 1.00, used by the gles2 driver, has no textureLod in fragment shaders
const FETCH_BASE = `
vec4 crisp_fetch(sampler2D s, vec2 uv) { return texture2D(s, uv); }
`;

// adds the difference between a color and its four neighbors where there is room
// for more contrast, which keeps small text defined without halos. previews in
// motion and at rest share it, otherwise text would turn brighter once they stop
const SHARPEN = `
vec4 crisp_sharpen(vec4 color, float share, vec3 center, vec3 a, vec3 b, vec3 c, vec3 d) {
    vec3 low = min(center, min(min(a, b), min(c, d)));
    vec3 high = max(center, max(max(a, b), max(c, d)));
    vec3 room = clamp(min(low, vec3(color.a) - high) / max(high, vec3(1e-4)), 0.0, 1.0);
    vec3 weight = sqrt(room) * ${(SHARPNESS * 0.8).toFixed(2)};
    vec3 difference = center - (a + b + c + d) / 4.0;
    vec3 sharp = color.rgb + share * weight / (1.0 - weight) * difference;
    return vec4(clamp(sharp, vec3(0.0), vec3(color.a)), color.a);
}
`;

// average of the window over exactly one target pixel, which keeps the text of
// settled previews clean. every bilinear tap covers two texels
const AVERAGE = `
vec2 center = cogl_tex_coord.st * crisp_size;
vec2 lo = max(center - 0.5 * crisp_footprint, vec2(0.0));
vec2 hi = min(center + 0.5 * crisp_footprint, crisp_limit);
vec2 first = floor(lo);
vec4 sum = vec4(0.0);

for (int j = 0; j < 9; j++) {
    float y = first.y + 2.0 * float(j);
    if (y >= hi.y)
        break;
    float wy0 = clamp(min(hi.y, y + 1.0) - max(lo.y, y), 0.0, 1.0);
    float wy1 = clamp(min(hi.y, y + 2.0) - max(lo.y, y + 1.0), 0.0, 1.0);
    float wy = wy0 + wy1;
    float ty = (y + 0.5 + wy1 / max(wy, 1e-6)) / crisp_size.y;
    for (int i = 0; i < 9; i++) {
        float x = first.x + 2.0 * float(i);
        if (x >= hi.x)
            break;
        float wx0 = clamp(min(hi.x, x + 1.0) - max(lo.x, x), 0.0, 1.0);
        float wx1 = clamp(min(hi.x, x + 2.0) - max(lo.x, x + 1.0), 0.0, 1.0);
        float wx = wx0 + wx1;
        float tx = (x + 0.5 + wx1 / max(wx, 1e-6)) / crisp_size.x;
        sum += (wx * wy) * crisp_fetch(cogl_sampler, vec2(tx, ty));
    }
}
cogl_texel = sum / (crisp_footprint.x * crisp_footprint.y);
`;

const MOTION_DECLARATIONS = `
uniform vec2 crisp_pixel;
uniform float crisp_contrast;
vec4 crisp_pair(sampler2D s, vec2 uv, vec2 offset) {
    return crisp_fetch(s, uv - offset) + crisp_fetch(s, uv + offset);
}
`;

// filter for previews in motion, where an average makes text flicker because
// every size lines up differently with the pixels of the window. eight taps are
// spread over a pixel so that a line weighs the same wherever it falls on the
// grid, a little closer because reading between pixels smooths as well. the
// center and the corners give back the contrast this costs. single taps differ
// more than the pixels of a settled image, so a share of its contrast is enough
const MOTION = `
vec2 uv = cogl_tex_coord.st;
vec2 unit = 0.95 * crisp_pixel / 8.0;
vec4 smoothed = (crisp_pair(cogl_sampler, uv, unit * vec2(1.0, 5.0)) +
    crisp_pair(cogl_sampler, uv, unit * vec2(5.0, 1.0)) +
    crisp_pair(cogl_sampler, uv, unit * vec2(1.0, -3.0)) +
    crisp_pair(cogl_sampler, uv, unit * vec2(3.0, -1.0))) / 8.0;
vec2 across = crisp_pixel * vec2(1.0, -1.0);
vec4 center = crisp_fetch(cogl_sampler, uv);
vec4 a = crisp_fetch(cogl_sampler, uv - crisp_pixel);
vec4 b = crisp_fetch(cogl_sampler, uv + crisp_pixel);
vec4 c = crisp_fetch(cogl_sampler, uv - across);
vec4 d = crisp_fetch(cogl_sampler, uv + across);
vec4 color = smoothed + crisp_contrast * (center - (a + b + c + d) / 4.0);
cogl_texel = crisp_sharpen(clamp(color, 0.0, 1.0), 0.45, center.rgb, a.rgb, b.rgb, c.rgb, d.rgb);
`;

const PRESENT_DECLARATIONS = `
uniform vec2 crisp_texel;
`;

// shows the image of a settled preview one to one
const PRESENT = `
vec2 uv = cogl_tex_coord.st;
vec4 center = texture2D(cogl_sampler, uv);
cogl_texel = crisp_sharpen(center, 1.0, center.rgb,
    texture2D(cogl_sampler, uv - vec2(0.0, crisp_texel.y)).rgb,
    texture2D(cogl_sampler, uv + vec2(0.0, crisp_texel.y)).rgb,
    texture2D(cogl_sampler, uv - vec2(crisp_texel.x, 0.0)).rgb,
    texture2D(cogl_sampler, uv + vec2(crisp_texel.x, 0.0)).rgb);
`;

let pipelines = null;

export function getPipelines() {
    if (pipelines)
        return pipelines;

    const context = coglContext();
    const gles = GObject.type_name(context.get_driver().constructor.$gtype).includes('GLES');
    const {LINEAR, NEAREST, LINEAR_MIPMAP_NEAREST} = Cogl.PipelineFilter;

    const create = (filter, declarations, lookup) => {
        const snippet = Cogl.Snippet.new(Cogl.SnippetHook.TEXTURE_LOOKUP, declarations, null);
        snippet.set_replace(lookup);
        const pipeline = Cogl.Pipeline.new(context);
        pipeline.set_layer_null_texture(0);
        pipeline.set_layer_filters(0, filter, filter === NEAREST ? NEAREST : LINEAR);
        pipeline.set_layer_wrap_mode(0, Cogl.PipelineWrapMode.CLAMP_TO_EDGE);
        pipeline.add_layer_snippet(0, snippet);
        return pipeline;
    };
    const fetch = gles ? FETCH_BASE : FETCH_LEVEL;
    const average = [fetch + AVERAGE_DECLARATIONS, AVERAGE];
    const motion = [fetch + SHARPEN + MOTION_DECLARATIONS, MOTION];
    pipelines = {
        mipmaps: !gles,
        locations: {},
        present: create(NEAREST, SHARPEN + PRESENT_DECLARATIONS, PRESENT),
        average: [create(LINEAR, ...average), create(LINEAR_MIPMAP_NEAREST, ...average)],
        motion: [create(LINEAR, ...motion), create(LINEAR_MIPMAP_NEAREST, ...motion)],
    };
    return pipelines;
}

export function dropPipelines() {
    pipelines = null;
}

// locations are the same for all pipelines
export function setUniforms(pipeline, uniforms) {
    const {locations} = getPipelines();
    for (const name in uniforms) {
        const value = uniforms[name];
        locations[name] ??= pipeline.get_uniform_location(name);
        pipeline.set_uniform_float(locations[name], value.length, 1, value);
    }
}
