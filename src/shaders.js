// SPDX-License-Identifier: GPL-2.0-or-later

import Cogl from 'gi://Cogl';

import {coglContext} from './buffers.js';

// window pixels per screen pixel that the average can cover
export const MAX_FOOTPRINT = 16;

// average of the window over exactly one target pixel, which keeps the text of
// settled previews clean. every bilinear tap covers two texels
const AVERAGE_DECLARATIONS = `
uniform vec2 crisp_size;
uniform vec2 crisp_footprint;
`;
const AVERAGE = `
vec2 center = cogl_tex_coord.st * crisp_size;
vec2 lo = center - 0.5 * crisp_footprint;
vec2 hi = center + 0.5 * crisp_footprint;
vec2 first = floor(lo);
vec4 sum = vec4(0.0);

for (int j = 0; j < ${MAX_FOOTPRINT / 2 + 1}; j++) {
    float y = first.y + 2.0 * float(j);
    if (y >= hi.y)
        break;
    float wy0 = clamp(min(hi.y, y + 1.0) - max(lo.y, y), 0.0, 1.0);
    float wy1 = clamp(min(hi.y, y + 2.0) - max(lo.y, y + 1.0), 0.0, 1.0);
    float wy = wy0 + wy1;
    float ty = (y + 0.5 + wy1 / max(wy, 1e-6)) / crisp_size.y;
    for (int i = 0; i < ${MAX_FOOTPRINT / 2 + 1}; i++) {
        float x = first.x + 2.0 * float(i);
        if (x >= hi.x)
            break;
        float wx0 = clamp(min(hi.x, x + 1.0) - max(lo.x, x), 0.0, 1.0);
        float wx1 = clamp(min(hi.x, x + 2.0) - max(lo.x, x + 1.0), 0.0, 1.0);
        float wx = wx0 + wx1;
        float tx = (x + 0.5 + wx1 / max(wx, 1e-6)) / crisp_size.x;
        sum += (wx * wy) * texture2D(cogl_sampler, vec2(tx, ty));
    }
}
cogl_texel = sum / (crisp_footprint.x * crisp_footprint.y);
`;

// both filters end by adding the difference between a pixel and the ones around
// it, which keeps small text as defined as text drawn at that size. they have to
// agree on the result, otherwise text would change tone once a preview stops. only
// hdr highlights are brighter than their alpha
const CONTRAST_DECLARATIONS = `
uniform vec2 crisp_pixel;
uniform float crisp_contrast;
vec4 crisp_pair(sampler2D s, vec2 uv, vec2 offset) {
    return texture2D(s, uv - offset) + texture2D(s, uv + offset);
}
vec4 crisp_add(vec4 color, vec4 center, vec4 around) {
    vec3 sharp = color.rgb + crisp_contrast * (center.rgb - around.rgb / 4.0);
    return vec4(clamp(sharp, vec3(0.0), max(color.rgb, vec3(color.a))), color.a);
}
`;

// shows the image of a settled preview one to one
const PRESENT = `
vec2 uv = cogl_tex_coord.st;
vec4 center = texture2D(cogl_sampler, uv);
cogl_texel = crisp_add(center, center,
    crisp_pair(cogl_sampler, uv, vec2(crisp_pixel.x, 0.0)) +
    crisp_pair(cogl_sampler, uv, vec2(0.0, crisp_pixel.y)));
`;

// filter for previews in motion, where an average makes text flicker because
// every size lines up differently with the pixels of the window. eight taps are
// spread over a pixel so that a line weighs the same wherever it falls on the
// grid, a little closer because reading between pixels smooths as well
const MOTION = `
vec2 uv = cogl_tex_coord.st;
vec2 unit = 0.95 * crisp_pixel / 8.0;
vec4 color = (crisp_pair(cogl_sampler, uv, unit * vec2(1.0, 5.0)) +
    crisp_pair(cogl_sampler, uv, unit * vec2(5.0, 1.0)) +
    crisp_pair(cogl_sampler, uv, unit * vec2(1.0, -3.0)) +
    crisp_pair(cogl_sampler, uv, unit * vec2(3.0, -1.0))) / 8.0;
cogl_texel = crisp_add(color, texture2D(cogl_sampler, uv),
    crisp_pair(cogl_sampler, uv, crisp_pixel) +
    crisp_pair(cogl_sampler, uv, crisp_pixel * vec2(1.0, -1.0)));
`;

let pipelines = null;

export function getPipelines() {
    if (pipelines)
        return pipelines;

    const {LINEAR, NEAREST, LINEAR_MIPMAP_NEAREST} = Cogl.PipelineFilter;
    const create = (filter, declarations, lookup) => {
        const snippet = Cogl.Snippet.new(Cogl.SnippetHook.TEXTURE_LOOKUP, declarations, null);
        snippet.set_replace(lookup);
        const pipeline = Cogl.Pipeline.new(coglContext());
        pipeline.set_layer_null_texture(0);
        pipeline.set_layer_filters(0, filter, filter === NEAREST ? NEAREST : LINEAR);
        pipeline.set_layer_wrap_mode(0, Cogl.PipelineWrapMode.CLAMP_TO_EDGE);
        pipeline.add_layer_snippet(0, snippet);
        return pipeline;
    };
    pipelines = {
        locations: {},
        average: create(LINEAR, AVERAGE_DECLARATIONS, AVERAGE),
        present: create(NEAREST, CONTRAST_DECLARATIONS, PRESENT),
        motion: create(LINEAR, CONTRAST_DECLARATIONS, MOTION),
        motionMipmaps: create(LINEAR_MIPMAP_NEAREST, CONTRAST_DECLARATIONS, MOTION),
    };
    return pipelines;
}

// the pipelines outlive the overview and would keep its last textures alive
export function releaseTextures() {
    if (!pipelines)
        return;
    const {average, present, motion, motionMipmaps} = pipelines;
    for (const pipeline of [average, present, motion, motionMipmaps])
        pipeline.set_layer_null_texture(0);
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
