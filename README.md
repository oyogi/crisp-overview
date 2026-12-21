<div align="center">

<img src="media/icon.png" width="112" alt="">

# Crisp Overview

**Sharp window previews in the GNOME overview.**

![GNOME 51](https://img.shields.io/badge/GNOME-51-4a86cf?logo=gnome&logoColor=white)
![Version 1.0](https://img.shields.io/badge/version-1.0-62a0ea)
![License GPL-2.0-or-later](https://img.shields.io/badge/license-GPL--2.0--or--later-1a5fb4)

<img src="media/comparison.png" width="820" alt="The same previews in GNOME 51 and with Crisp Overview. While the overview opens, fine lines stay even instead of forming patterns. At rest, small text is readable instead of blurry">

</div>

GNOME shrinks window previews with a cheap filter, so small text turns blurry and
fine lines shimmer. Crisp Overview filters every pixel of the window on the GPU
instead: previews stay smooth while they move, then settle into an image made for
their exact size.

## Install

```sh
git clone https://github.com/oyogi/crisp-overview.git
cd crisp-overview
make install
```

Log out and back in, then turn on **Crisp Overview** in the Extensions app.

## Compatibility

GNOME 51, with Wayland and X11 windows at any display scale. Works alongside
Rounded Window Corners Reborn, whose own fix for blurry previews is turned off
meanwhile.

## License

[GPL-2.0-or-later](LICENSE)
