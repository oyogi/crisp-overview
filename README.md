<div align="center">

<img src="media/icon.png" width="112" alt="">

# Crisp Overview

**Sharp window previews in the GNOME overview.**

![GNOME 51](https://img.shields.io/badge/GNOME-51-4a86cf?logo=gnome&logoColor=white)
![Version 1.0](https://img.shields.io/badge/version-1.0-62a0ea)
![License GPL-2.0-or-later](https://img.shields.io/badge/license-GPL--2.0--or--later-1a5fb4)

<img src="media/comparison.png" width="820" alt="Window previews in GNOME 51 and with Crisp Overview, moving and at rest: fine lines without moiré and small text that stays readable">

</div>

GNOME shrinks window previews with a cheap filter, so text comes out jagged or
blurry. Crisp Overview averages every pixel of the window on the GPU instead:
previews stay smooth while they move and settle into an image made for their
exact size, shown pixel for pixel.

## Install

```sh
git clone https://github.com/oyogi/crisp-overview.git
cd crisp-overview
make install
```

Log out and back in, then turn on **Crisp Overview** in the Extensions app.

Works with GNOME 51, Wayland and X11 windows, and any display scale.

Rounded Window Corners Reborn is supported: its own overview blur workaround is
switched off while Crisp Overview is on.

## License

[GPL-2.0-or-later](LICENSE)
