// SPDX-License-Identifier: GPL-2.0-or-later

import Clutter from 'gi://Clutter';

// whether a window is drawn through effects, like rounded corners, which keep a
// full size copy of it
export function hasEffects(source) {
    return [source, ...source.get_children()].some(actor => actor.has_effects() &&
        actor.get_effects().some(effect => effect.enabled));
}

// mutter makes a half size texture of windows that it draws small, which is of no
// use when effects keep a copy of the window
export function allowHalfSize(source, allowed) {
    source.get_texture()?.set_create_mipmaps(allowed);
}

// pixels per local unit at which nothing resamples a window. with fractional
// scaling clutter rounds the scale up, but most windows are not that large
function bufferScale(source, windowEffects, monitorScale) {
    const rounded = source.get_resource_scale();
    const content = source.get_texture();
    const texture = content?.get_texture();
    if (windowEffects || rounded === monitorScale || !texture)
        return [rounded, rounded];
    const [, width, height] = content.get_preferred_size();
    return [texture.get_width() / width, texture.get_height() / height]
        .map(scale => Math.min(Math.max(scale, monitorScale), rounded));
}

// whether 8 bits per color are not enough for what a window shows, like hdr video
export function isDeep(actor) {
    const {UINT8} = Clutter.EncodingRequiredFormat;
    return actor.get_color_state().required_format() !== UINT8 ||
        actor.get_children().some(isDeep);
}

// area painted by a window, in its own pixels
export function paintedRegion(source, windowEffects, monitorScale) {
    const [scaleX, scaleY] = bufferScale(source, windowEffects, monitorScale);
    const volume = source.get_paint_volume();
    let x = 0, y = 0, width, height;

    if (volume) {
        ({x, y} = volume.get_origin());
        width = volume.get_width();
        height = volume.get_height();
    } else {
        [width, height] = source.get_size();
    }
    const left = Math.floor(x * scaleX);
    const top = Math.floor(y * scaleY);
    return {
        x: left,
        y: top,
        width: Math.ceil((x + width) * scaleX) - left,
        height: Math.ceil((y + height) * scaleY) - top,
        scaleX,
        scaleY,
    };
}
