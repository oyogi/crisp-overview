---
name: gnome-extension-guidelines
description: What the official GNOME extensions guide (gjs.guide) and the reviewers of extensions.gnome.org (EGO) ask of this GNOME Shell extension, including the rules for code written with AI. Use before writing, changing or reviewing anything in src/ or metadata.json, and before packaging, releasing, uploading or adding support for a GNOME version, even if nobody mentions the guide.
---

# GNOME extension guidelines

Crisp Overview is meant for extensions.gnome.org (EGO), where volunteers review the code
before it is published. This is what they look for, as of GNOME 51 and 2026-12-22. If
the guide says something else by now, follow the guide:

- [Review guidelines](https://gjs.guide/extensions/review-guidelines/review-guidelines.html)
- [Best practices](https://gjs.guide/extensions/review-guidelines/best-practices.html)
- [Changes in GNOME 51](https://gjs.guide/extensions/upgrading/gnome-shell-51.html), with
  a page like it for every version

## Code written with AI

The guide says that extensions must not be AI-generated. AI may help an author who can
explain the resulting code, but EGO rejects code that looks generated: more than needed,
in mixed styles, with functions that do not exist or comments that read like prompts.

- Put the notice that the guide asks of AI models into every file you create in `src/`,
  below the license line:

  ```js
  // Generated with AI for personal use.
  // Do NOT upload to extensions.gnome.org (EGO) unless you understand JavaScript
  // and can maintain this code.
  ```

  Only the author removes it, by hand, after reading the file. EGO flags uploads that
  still have it.
- Make sure that a function exists before you call it. Look it up in the
  [API documentation](https://gjs-docs.gnome.org) or in the source code of GNOME Shell
  and Mutter for the supported version.
- Explain what you changed and why, so that the author can answer a reviewer.
- Leave the upload to the author. It is a promise to maintain the extension, so the
  guide asks people who cannot read and debug its JavaScript to keep it for personal use.

## Life cycle

- Create, connect and change nothing before `enable()`. Modules may hold constants and
  plain JavaScript objects, but no GObject instances.
- Undo everything in `disable()`: destroy objects, disconnect signals, remove timeouts
  and idle callbacks, even those that run once, restore overridden methods and empty what
  modules keep.
- `disable()` can come at any moment, such as when the screen locks with the overview
  open. It cannot be `async`.
- Keep `enable()` and `disable()` short and next to each other.
- Each class cleans up what it created, without flags like `_destroyed` or `_enabled`.
- Remove an old timeout right before you create the next one.

## Code

- No `Gtk`, `Gdk` or `Adw` in the shell process, no `Clutter`, `Meta`, `St` or `Shell` in
  `prefs.js`, and no `ByteArray`, `Lang` or `Mainloop` at all.
- Use `try` only for calls that can fail in normal use, and do not check for things that
  GNOME always provides.
- Use `constructor()` instead of `_init()`.
- Keep `extension.js` small, give every module one job, and share code instead of copying
  it.
- Keep the code readable, never minified. Comments give reasons, they do not retell the
  code. Lines have at most 200 characters.
- Log only errors and important messages.
- A call to `run_dispose()` needs a comment on the real situation that requires it, as in
  `src/buffers.js`.
- Leave other extensions alone. `src/effect.js` switches off one filter of Rounded
  Window Corners Reborn, which reviewers judge case by case. Ask the author before you
  touch anything else.
- `ease()` obeys the setting that turns animations off. A `Clutter.Timeline` does not, so
  pass its duration through `adjustAnimationTime()`. What moves across the screen also
  respects `St.ReducedMotion`.
- No telemetry. Controls, preferences, settings, translations, scripts, subprocesses, the
  clipboard and the lock screen have rules of their own: read them before you add one.

## Metadata and package

- `shell-version` lists versions that were tested: stable ones and at most one that is in
  development, never future ones. Read the guide's page about a version before you add it.
- Use only the keys that are needed. EGO sets `version` itself. `version-name` takes up
  to 16 letters, digits, spaces and periods.
- Keep the description true when the behavior changes.
- The package holds only what runs: `metadata.json` and the modules in `src/`.
- Code from another extension names its author in the file and has a license that is
  compatible with GPL-2.0-or-later.
- No logos, brands or media of others without their permission. The name, description,
  icon and screenshot follow the [GNOME Code of Conduct](https://conduct.gnome.org) and
  stay out of politics.

## Before you finish

1. `npx eslint` passes.
2. `make pack` works, and `unzip -l dist/*.zip` lists only what belongs there.
3. `uvx shexli dist/*.zip`, the analyzer that EGO recommends, finds nothing new. Two
   findings are known: `EGO-X-003` about `run_dispose()`, which has to stay because
   graphics memory fills up without it, and `EGO-M-004`, because Shexli 0.2.1 does not
   know GNOME 51 yet.
4. The checks in [CONTRIBUTING.md](../../../CONTRIBUTING.md) pass, first in a nested
   session (`dbus-run-session gnome-shell --devkit --wayland`, which needs
   `mutter-devkit`). It shares files and settings with the real session, but a crash
   there does not close every open app.
