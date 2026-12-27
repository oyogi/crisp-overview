// SPDX-License-Identifier: GPL-2.0-or-later

import Clutter from 'gi://Clutter';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';

import {Extension, InjectionManager} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {CopyEffect, CrispEffect, EFFECT_NAME, removeAllEffects} from './effect.js';

function addEffect(actor) {
    if (actor instanceof Clutter.Clone && actor.get_source() instanceof Meta.WindowActor &&
        !actor.get_effect(EFFECT_NAME))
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

        const {overviewGroup} = Main.layoutManager;
        overviewGroup.add_effect_with_name(EFFECT_NAME, new CopyEffect());

        // previews only exist while the overview is shown
        if (Main.overview.visible) {
            for (const actor of previewChildren(overviewGroup))
                addEffect(actor);
        }
    }

    disable() {
        this._injections.clear();
        this._injections = null;
        Main.layoutManager.overviewGroup.remove_effect_by_name(EFFECT_NAME);
        removeAllEffects();
    }
}
