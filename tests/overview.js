// SPDX-License-Identifier: GPL-2.0-or-later

import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Shell from 'gi://Shell';
import St from 'gi://St';
import System from 'system';

import {debugGetSignalTrackers} from 'resource:///org/gnome/shell/misc/signalTracker.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';

export const METRICS = {};

const UUID = 'crisp-overview@oyogi.github.io';

function check(condition, reason) {
    if (!condition)
        throw new Error(reason);
}

async function waitFor(condition, reason) {
    for (let i = 0; i < 250; i++) {
        if (condition())
            return;
        // eslint-disable-next-line no-await-in-loop
        await Scripting.sleep(16);
    }
    throw new Error(reason);
}

// keep the source alive so that destroying the window can't hide leaked signals
function effects(source) {
    const owners = debugGetSignalTrackers().get(source)?._map.keys() ?? [];
    return [...owners].filter(owner => owner.constructor.name === 'CrispEffect');
}

async function open(source) {
    Main.overview.show();
    await waitFor(() => effects(source).some(e => e._image && !e._stale && e._fade === 1),
        'Preview did not settle');
    check(effects(source).length === 1, 'Duplicate preview');
    return effects(source)[0];
}

async function close(source) {
    Main.overview.hide();
    await waitFor(() => !Main.overview.visible, 'Overview did not close');
    check(effects(source).length === 0, 'The window still holds a preview');
}

// the helper window has a flat, half-transparent white center
async function checkFade(effect) {
    const actor = effect.get_actor();
    const [x, y] = actor.get_transformed_position();
    const [w, h] = actor.get_transformed_size();
    const screenshot = new Shell.Screenshot();
    async function sample(progress, stale) {
        effect._fade = progress;
        effect._stale = stale;
        effect.queue_repaint();
        await Scripting.sleep(80);
        const [color] = await screenshot.pick_color(Math.round(x + w / 2), Math.round(y + h / 2));
        return color.red;
    }
    const rest = await sample(1, false);
    check(rest > 90 && rest < 220, 'Expected translucent test content');
    const live = await sample(0.5, true);
    const cached = await sample(0.99, false);
    check(Math.abs(rest - live) <= 2 && Math.abs(rest - cached) <= 2,
        `Opacity changed during the fade (${live}, ${cached}, ${rest})`);
}

async function checkWindow(source, effect) {
    const filter = new Clutter.DesaturateEffect({factor: 0.5});
    source.add_effect(filter);
    await waitFor(() => effect.clone, 'New window effect went unnoticed');
    filter.enabled = false;
    await waitFor(() => !effect.clone && !effect.copyStale, 'Disabled effect still has a copy');
    filter.enabled = true;
    await waitFor(() => effect.clone, 'Reactivated effect has no copy');
    source.remove_effect(filter);
    await waitFor(() => !effect.clone, 'Removed effect still has a copy');
}

async function checkPreviewFilter(effect) {
    const Filter = GObject.registerClass({GTypeName: 'Test_nonlinear_filter_effect'},
        class extends Clutter.DesaturateEffect {});
    const actor = effect.get_actor();
    const filter = new Filter({factor: 0.5});
    actor.add_effect(filter);
    await waitFor(() => effect._otherEffects || !filter.enabled, 'Preview effect went unnoticed');
    check(filter.enabled, 'An unrelated preview filter was disabled');
    check(!effect._image, 'The bypassed preview kept its image');
    actor.remove_effect(filter);
    await waitFor(() => !effect._otherEffects && effect._image && !effect._stale,
        'Preview did not resume after filter removal');
}

async function checkRounded(source) {
    const manager = Main.extensionManager;
    const rounded = manager.lookup('rounded-window-corners@fxgn');
    check(rounded, 'Expected the Rounded Window Corners Reborn ZIP');

    // load crisp last so toggling it leaves the same rounded preview in place
    manager.disableExtension(UUID);
    await waitFor(() => manager.lookup(UUID).state === 2, 'Could not disable Crisp');
    manager.enableExtension(rounded.uuid);
    await waitFor(() => source.get_effect('Rounded Corners Effect')?.enabled, 'Corners were not applied');
    manager.enableExtension(UUID);
    await waitFor(() => manager.lookup(UUID).state === 1, 'Could not enable Crisp');

    const effect = await open(source);
    const actor = effect.get_actor();
    const preview = actor.get_parent().get_parent();
    const shadow = preview.get_children().find(child => child.name === 'Shadow Actor (Overview)');
    const filter = actor.get_effects().find(e => e instanceof Clutter.ShaderEffect);
    check(shadow?.get_source() && filter && !filter.enabled, 'Expected a shadow and a suppressed linear filter');

    const other = new Clutter.DesaturateEffect({factor: 1});
    actor.add_effect(other);
    await waitFor(() => effect._otherEffects, 'Preview did not fall back');
    check(filter.enabled && other.enabled, 'Crisp suppressed the linear filter while bypassed');
    check(!effect.clone && !effect._image, 'Bypassed preview retained a copy');
    other.enabled = false;
    await waitFor(() => !filter.enabled && effect._image && !effect._stale, 'Crisp did not resume');
    other.enabled = true;
    await waitFor(() => filter.enabled, 'Reactivated effect did not restore the linear filter');
    actor.remove_effect(other);
    await waitFor(() => !filter.enabled && effect.clone, 'Removing the other effect did not restore Crisp');
    manager.disableExtension(UUID);
    await waitFor(() => filter.enabled && !effects(source).length, 'Linear filter was not restored');
    manager.enableExtension(UUID);
    await waitFor(() => !filter.enabled && effects(source).length === 1, 'Linear filter was not suppressed again');
    check(shadow.get_source() && source.get_effect('Rounded Corners Effect')?.enabled, 'Corners or shadow lost');
    await close(source);
    console.log(`Tested Rounded Window Corners Reborn ${rounded.metadata.version}`);
}

// a layout can drop a clone while the window and the clone are still alive
function checkRemoval(source, effect) {
    const actor = effect.get_actor();
    const layout = actor.get_parent().layout_manager;
    layout.remove_window(source.meta_window);
    check(!effect.get_actor() && !effect._image && !effects(source).length,
        'Removed preview still holds graphics resources or signals');
    actor.destroy();
    layout.add_window(source.meta_window);
    check(effects(source).length === 1, 'Replacement preview did not get its own effect');
}

async function checkResize(effect) {
    const preview = effect.get_actor().get_parent().get_parent();
    const [x, y] = preview.get_scale();
    const original = effect._image.width;
    const textures = new Set();
    for (let i = 1; i <= 5; i++) {
        const width = effect._image.width;
        preview.set_scale(x - i * 0.005, y);
        // eslint-disable-next-line no-await-in-loop
        await waitFor(() => effect._image && effect._image.width !== width && !effect._stale,
            'Preview did not resize');
        textures.add(effect._image.buffer.texture);
    }
    check(textures.size <= 2, 'Small resizes keep allocating textures');
    preview.set_scale(x, y);
    await waitFor(() => effect._image?.width === original && !effect._stale, 'Preview did not return to size');
}

// grow the painted area to fill the padded texture without resizing the preview
async function checkPaintVolume(source, effect) {
    const {width, height} = effect._image.buffer;
    const [w, h] = source.get_size();
    const extra = new St.Widget({
        width: Math.round(width * w / effect._size[0]),
        height: Math.round(height * h / effect._size[1]),
    });
    source.add_child(extra);
    await waitFor(() => effect._image?.width === width && effect._image.height === height && !effect._stale,
        'The painted area did not grow');
    const [, , vw, vh] = effect._image.buffer.framebuffer.get_viewport4fv();
    check(vw === width && vh === height, 'The old viewport clips the larger image');
    extra.destroy();
}

export async function run() {
    const settings = St.Settings.get();
    settings.slow_down_factor = 0.1;
    const extension = Main.extensionManager.lookup(UUID);
    check(extension?.state === 1, 'Crisp Overview is inactive');
    Main.overview.hide();
    await waitFor(() => !Main.overview.visible, 'Startup did not finish');
    await Scripting.createTestWindow({width: 700, height: 460, alpha: true});
    await Scripting.waitTestWindows();
    const [source] = global.get_window_actors();
    check(source, 'Test window did not open');

    const first = await open(source);
    await checkFade(first);
    await checkWindow(source, first);
    await checkPreviewFilter(first);
    checkRemoval(source, first);
    await close(source);

    settings.inhibit_animations();
    const instant = await open(source);
    check(!instant._fadeIn, 'Animations are disabled but the preview is still timed');
    const view = {
        region: {width: 23, height: 128},
        footprintX: 15.6, footprintY: 15.6, size: instant._size, deep: false,
    };
    check(!instant._prepareImage(instant.get_actor(), view, 1), 'Average exceeded shader bounds');
    await checkResize(instant);
    settings.uninhibit_animations();
    check(instant._fadeIn, 'Animations did not resume');
    await checkPaintVolume(source, instant);

    const container = instant.get_actor().get_parent();
    Main.extensionManager.disableExtension(UUID);
    await waitFor(() => extension.state === 2, 'Could not disable the extension');
    check(!effects(source).length && !Main.layoutManager.overviewGroup.get_effect('crisp-overview'),
        'An effect survived disable');
    System.gc();
    const decoration = new St.Widget();
    const clone = new Clutter.Clone({source: decoration, visible: false});
    container.add_child(clone);
    Main.extensionManager.enableExtension(UUID);
    await waitFor(() => extension.state === 1 && effects(source).length === 1,
        'Could not attach to an open overview');
    check(!clone.get_effect('crisp-overview'), 'A decoration was treated as a window');
    clone.destroy();
    decoration.destroy();
    await close(source);

    if (GLib.getenv('ROUNDED_ZIP'))
        await checkRounded(source);

    async function cycle() {
        await open(source);
        await close(source);
    }
    for (let i = 0; i < 20; i++) {
        // eslint-disable-next-line no-await-in-loop
        await cycle();
        if (i % 5 === 4)
            System.gc();
    }
    await Scripting.destroyTestWindows();
    console.log('Crisp Overview tests passed');
}
