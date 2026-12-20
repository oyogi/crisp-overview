# Crisp Overview

A GNOME Shell extension that keeps window previews in the overview sharp.

![The same window in the overview at 31% scale, with GNOME's default rendering on the left and Crisp Overview on the right. Below, its text at 3× zoom.](media/comparison.png)

## Why previews look blurry

GNOME draws each preview by sampling the window's texture straight at the
preview size:

- **From 50% to 100%** it takes a single bilinear sample per screen pixel.
  Most window pixels are skipped, so text strokes come out uneven and fine
  patterns turn into moiré.
- **Below 50%** mutter switches to a half resolution mipmap and picks the
  nearest level, which is often coarser than the screen needs, so the preview
  gets blurry.

## How it works

- Each preview is drawn from a copy of the window at its native resolution.
  Mutter renders that copy pixel for pixel, so colors, subsurfaces, shadows and
  server side decorations stay exactly as on the desktop.
- A shader computes the exact area average of the window pixels that fall
  under each screen pixel (a box filter), reading from a mipmap level fine
  enough not to soften the result.
- The copy is redrawn only when the window reports new content, so a still
  overview costs nothing extra and videos keep playing live.
- During the open and close animations a cheaper mipmap level is used. Once a
  preview stops moving it is redrawn once at full quality.
- Copies are allocated between frames, so opening the overview never waits
  for them, and are kept for 10 seconds after it closes, so reopening it is
  instant.

## Results

Measured in a headless GNOME Shell 51.2 on Intel Iris Xe graphics. Each
preview was compared with an ideal Lanczos resampling of the same window
(higher is better).

| Scenario | Preview scale | GNOME (PSNR / SSIM) | Crisp Overview (PSNR / SSIM) |
| --- | --- | --- | --- |
| 10 windows, 1920×1080 | ~0.33 | 22.1 dB / 0.858 | 24.8 dB / 0.883 |
| 5 windows, 1920×1080 | ~0.48 | 22.5 dB / 0.887 | 27.2 dB / 0.949 |
| 5 windows, 3840×2160 at 200% | ~0.48 | 23.6 dB / 0.953 | 26.1 dB / 0.973 |
| 1 window, 1920×1080 | ~0.94 | 29.2 dB / 0.986 | 29.8 dB / 0.987 |

With 10 windows, frame pacing during the overview animations matched stock
GNOME (15 to 19 ms between frames at 60 Hz), and painting each frame took
about 0.2 ms more CPU time.

Each copy takes about 2.3 times the memory of the window's own pixels
(the texture, its mipmaps and the depth and stencil buffer that Cogl attaches
to offscreen framebuffers). Copies only exist while the overview is open and
for 10 seconds after it closes.

## Compatibility

- GNOME Shell 51.
- Wayland and X11 (Xwayland) windows.
- Integer and fractional display scaling.
- Desktop OpenGL drivers. With the GLES2 driver the shader runs without
  mipmaps, and very small previews fall back to GNOME's rendering.
- Extensions that add their own effects to window previews, such as
  Rounded Window Corners Reborn. Crisp Overview keeps its effect innermost,
  so those effects receive the sharpened preview.

## Installation

Install it from [extensions.gnome.org](https://extensions.gnome.org) once it is
published there, or from source:

```sh
git clone https://github.com/oyogi/crisp-overview.git
cd crisp-overview
make install
```

Log out and back in, then enable it in the Extensions app or with:

```sh
gnome-extensions enable crisp-overview@oyogi.github.io
```

## Development

```sh
npm install   # eslint
make lint
make pack     # writes dist/crisp-overview@oyogi.github.io.shell-extension.zip
```

To try changes without logging out, run a nested session with
`dbus-run-session gnome-shell --devkit --wayland`, as described in the
[GJS guide](https://gjs.guide/extensions/development/debugging.html).

## License

[GPL-2.0-or-later](LICENSE)
