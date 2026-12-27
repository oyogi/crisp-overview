# Contributing

Bug reports and pull requests are welcome. For a larger change, open an issue first.

## Set up

You need GNOME Shell 51, and Node.js for the linter.

```sh
git clone https://github.com/oyogi/crisp-overview.git
cd crisp-overview
npm ci
make install
```

Log out and back in to try a change: GNOME Shell loads the code of an extension only
once per session. `journalctl -f -o cat /usr/bin/gnome-shell` shows its errors.

## Test in an isolated Shell

Run `make test` with GNOME Shell 51, its performance helper, Mesa software
rendering, `dbus-run-session`, `timeout` and `diff` installed. It runs
`make install` in a temporary profile with an obsolete file, verifies that
the installed files match `src/` and starts a headless Wayland session with a virtual monitor,
temporary settings and private D-Bus buses. It leaves your running Shell alone.

The test samples a translucent window during the fade, toggles a window effect
and animations, removes a preview while its window is still alive and checks
that enabling the extension in an open overview leaves decorations alone.
It keeps the window alive across 20 more cycles to catch leftover signals and
forces garbage collection to check that graphics resources can be released.

To test with [Rounded Window Corners Reborn](https://extensions.gnome.org/extension/7048/rounded-window-corners-reborn/),
download its GNOME 51 ZIP (tested with version 26) and pass its path to the test.

```sh
make test ROUNDED_ZIP=/path/to/rounded-window-corners.zip
```

The test installs that ZIP only in the temporary profile. It checks that corners
and shadows remain, that the linear filter returns when another effect takes
over, and that toggling Crisp in the open overview restores the right filter.

## Code

| File | What it does |
| --- | --- |
| `src/extension.js` | adds the effect to every window preview |
| `src/effect.js` | decides what a preview shows and when |
| `src/painting.js` | draws previews in motion and at rest |
| `src/shaders.js` | filters and the pipelines that run them |
| `src/buffers.js` | graphics memory |
| `src/windows.js` | facts about the window behind a preview |

## Before a pull request

- Run `npx eslint`.
- Open the overview slowly with a touchpad, hover over a preview and close it again.
  Text should stay readable, never flash, and keep its tone when it stops moving.
- Repeat with a second monitor, fractional scaling, HDR or Rounded Window Corners
  Reborn if you use them.
- Follow [AGENTS.md](AGENTS.md), a summary of the GNOME extensions guide. It is written for
  AI tools, but holds for everyone.
- Use [Conventional Commits](https://www.conventionalcommits.org), such as `fix(effect): …`.
