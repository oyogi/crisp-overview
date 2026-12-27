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
vec4 crisp_pair(sampler2D s, vec2 uv, vec2 offset) {
    return texture2D(s, uv - offset) + texture2D(s, uv + offset);
}
vec4 crisp_add(vec4 color, vec4 center, vec4 around, float contrast) {
    vec3 sharp = color.rgb + contrast * (center.rgb - around.rgb / 4.0);
    return vec4(clamp(sharp, vec3(0.0), max(color.rgb, vec3(color.a))), color.a);
}
`;

// shows the image of a settled preview one to one
const REST = `
uniform vec4 crisp_image;
vec4 crisp_rest(sampler2D s, vec2 coord) {
    vec2 uv = coord * crisp_image.zw;
    vec2 dx = vec2(crisp_image.x, 0.0);
    vec2 dy = vec2(0.0, crisp_image.y);
    vec2 edge = crisp_image.zw - 0.5 * crisp_image.xy;
    vec4 center = texture2D(s, uv);
    vec4 horizontal = texture2D(s, uv - dx) + texture2D(s, min(uv + dx, edge));
    vec4 vertical = texture2D(s, uv - dy) + texture2D(s, min(uv + dy, edge));
    vec4 around = horizontal + vertical;
    return crisp_add(center, center, around, 0.3);
}
`;
const PRESENT = `
cogl_texel = crisp_rest(cogl_sampler, cogl_tex_coord.st);
`;

// filter for previews in motion, where an average makes text flicker because
// every size lines up differently with the pixels of the window. eight taps are
// spread over a pixel so that a line weighs the same wherever it falls on the
// grid, a little closer because reading between pixels smooths as well
const MOTION_DECLARATIONS = `${CONTRAST_DECLARATIONS}
uniform vec2 crisp_pixel;
uniform float crisp_contrast;
`;
const MOTION = `
vec2 uv = cogl_tex_coord.st;
vec2 unit = 0.95 * crisp_pixel / 8.0;
vec4 color = (crisp_pair(cogl_sampler, uv, unit * vec2(1.0, 5.0)) +
    crisp_pair(cogl_sampler, uv, unit * vec2(5.0, 1.0)) +
    crisp_pair(cogl_sampler, uv, unit * vec2(1.0, -3.0)) +
    crisp_pair(cogl_sampler, uv, unit * vec2(3.0, -1.0))) / 8.0;
cogl_texel = crisp_add(color, texture2D(cogl_sampler, uv),
    crisp_pair(cogl_sampler, uv, crisp_pixel) +
    crisp_pair(cogl_sampler, uv, crisp_pixel * vec2(1.0, -1.0)), crisp_contrast);
`;

// mix premultiplied colors before compositing. drawing one over the other
// would make translucent windows and shadows more opaque during the fade
const FADE_DECLARATIONS = `${MOTION_DECLARATIONS}${REST}
uniform float crisp_fade;
`;
const FADE = `${MOTION}
vec4 settled = crisp_rest(cogl_sampler1, cogl_tex_coord1_in.st);
cogl_texel = mix(cogl_texel, settled, crisp_fade);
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
    const fade = create(LINEAR, FADE_DECLARATIONS, FADE);
    fade.set_layer_null_texture(1);
    fade.set_layer_filters(1, NEAREST, NEAREST);
    fade.set_layer_wrap_mode(1, Cogl.PipelineWrapMode.CLAMP_TO_EDGE);
    // the lookup on layer zero has already sampled both textures
    fade.set_layer_combine(1, 'RGBA = REPLACE (PREVIOUS)');

    pipelines = {
        fade,
        locations: {},
        average: create(LINEAR, AVERAGE_DECLARATIONS, AVERAGE),
        present: create(NEAREST, CONTRAST_DECLARATIONS + REST, PRESENT),
        motion: create(LINEAR, MOTION_DECLARATIONS, MOTION),
        motionMipmaps: create(LINEAR_MIPMAP_NEAREST, MOTION_DECLARATIONS, MOTION),
    };
    return pipelines;
}

// the pipelines outlive the overview and would keep its last textures alive
export function releaseTextures() {
    if (!pipelines)
        return;
    const {average, present, motion, motionMipmaps, fade} = pipelines;
    for (const pipeline of [average, present, motion, motionMipmaps, fade])
        pipeline.set_layer_null_texture(0);
    fade.set_layer_null_texture(1);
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
