// SPDX-License-Identifier: GPL-2.0-or-later

import Clutter from 'gi://Clutter';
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
    await close(source);

    settings.inhibit_animations();
    const instant = await open(source);
    check(!instant._fadeIn, 'Animations are disabled but the preview is still timed');
    const view = {
        region: {width: 23, height: 128},
        footprintX: 15.6, footprintY: 15.6, size: instant._size, deep: false,
    };
    check(!instant._prepareImage(instant.get_actor(), view, 1), 'Average exceeded shader bounds');
    settings.uninhibit_animations();
    check(instant._fadeIn, 'Animations did not resume');

    Main.extensionManager.disableExtension(UUID);
    await waitFor(() => extension.state === 2, 'Could not disable the extension');
    check(!effects(source).length && !Main.layoutManager.overviewGroup.get_effect('crisp-overview'),
        'An effect survived disable');
    System.gc();
    Main.extensionManager.enableExtension(UUID);
    await waitFor(() => extension.state === 1 && effects(source).length === 1,
        'Could not attach to an open overview');
    await close(source);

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
