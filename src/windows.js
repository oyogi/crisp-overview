// SPDX-License-Identifier: GPL-2.0-or-later

// whether a window is drawn through effects, like rounded corners, which keep a
// full size copy of it
export function hasEffects(source) {
    return [source, ...source.get_children()].some(actor => actor.has_effects() &&
        actor.get_effects().some(effect => effect.enabled));
}

// mutter draws small workspace thumbnails from a half size texture. that is also
// what effects on a window would copy when the thumbnail comes first, and the
// preview would show the blurry copy
export function allowHalfSize(actor, allowed) {
    actor.get_texture?.()?.set_create_mipmaps(allowed);
    for (const child of actor.get_children())
        allowHalfSize(child, allowed);
}

// area painted by a window, in its own pixels
export function paintedRegion(source) {
    const scale = source.get_resource_scale();
    const volume = source.get_paint_volume();
    let x = 0, y = 0, width, height;

    if (volume) {
        ({x, y} = volume.get_origin());
        width = volume.get_width();
        height = volume.get_height();
    } else {
        [width, height] = source.get_size();
    }
    const x0 = Math.floor(x * scale);
    const y0 = Math.floor(y * scale);
    return {
        x: x0,
        y: y0,
        width: Math.ceil((x + width) * scale) - x0,
        height: Math.ceil((y + height) * scale) - y0,
        scale,
    };
}
