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
