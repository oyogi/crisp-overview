// SPDX-License-Identifier: GPL-2.0-or-later

import Clutter from 'gi://Clutter';
import Shell from 'gi://Shell';

import {Extension, InjectionManager} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {CrispEffect, removeAllEffects} from './effect.js';

const EFFECT_NAME = 'crisp-overview';

function addEffect(actor) {
    if (actor instanceof Clutter.Clone && !actor.get_effect(EFFECT_NAME))
        actor.add_effect_with_name(EFFECT_NAME, new CrispEffect());
}

function* previewChildren(actor) {
    if (actor instanceof Shell.WindowPreview) {
        yield* actor.window_container.get_children();
        return;
    }

    for (const child of actor.get_children())
        yield* previewChildren(child);
}

export default class CrispOverviewExtension extends Extension {
    enable() {
        this._injections = new InjectionManager();
        this._injections.overrideMethod(Shell.WindowPreviewLayout.prototype, 'add_window',
            addWindow => function (...args) {
                const clone = addWindow.call(this, ...args);
                if (clone)
                    addEffect(clone);
                return clone;
            });

        // previews only exist while the overview is shown
        if (Main.overview.visible) {
            for (const actor of previewChildren(Main.layoutManager.overviewGroup))
                addEffect(actor);
        }
    }

    disable() {
        this._injections.clear();
        this._injections = null;
        removeAllEffects();
    }
}
