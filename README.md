<div align="center">

<img src="media/icon.png" width="112" alt="">

# Crisp Overview

**Sharp window previews in the GNOME overview.**

![GNOME 51](https://img.shields.io/badge/GNOME-51-4a86cf?logo=gnome&logoColor=white)
![Version 1.1.1](https://img.shields.io/badge/version-1.1.1-62a0ea)
[![CI](https://github.com/oyogi/crisp-overview/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/oyogi/crisp-overview/actions/workflows/ci.yml)
[![License GPL-2.0-or-later](https://img.shields.io/badge/license-GPL--2.0--or--later-1a5fb4)](LICENSE)

[Install](#install) · [Update](#update-from-main) · [Compatibility](#compatibility) · [Português](README.pt-BR.md)

<img src="media/comparison.png" width="820" alt="An overview with four windows. Below it, code and text from two of the previews at 4 times their size: blurry and uneven in GNOME 51, clean and readable with Crisp Overview">

*Text and code from two window previews at 4× magnification.*

</div>

When GNOME scales down windows in the overview, small letters can blur and
thin lines shimmer. Crisp Overview filters each window on the GPU as it moves.
Once the window stops, it renders a preview at the exact size shown on screen.

<details>
<summary>Watch the overview open in slow motion</summary>

<img src="media/motion.gif" width="820" alt="The same lines of code while the overview opens. In GNOME 51 the letters flicker between thick and thin, with Crisp Overview they stay even">

</details>

## Install

Check that `gnome-shell --version` reports **51**. You also need Git, Make
and the `gnome-extensions` command. Run the following as your regular user.

```sh
git clone https://github.com/oyogi/crisp-overview.git
cd crisp-overview
make install
```

Log out and back in, then turn on **Crisp Overview** in the Extensions app.
Press <kbd>Super</kbd> with a text editor open. Compare the thin strokes in
the preview with the extension on and off.

## Update from main

Run these commands in your existing clone on the `main` branch.

```sh
git pull --ff-only origin main && make install
```

The installer checks that the files on disk match your checkout. Run
`make verify` to repeat that check without reinstalling.

GNOME Shell keeps the previous code in memory until you log out and back in.
After signing back in, check the version in **Extensions** or run
`gnome-extensions info crisp-overview@oyogi.github.io`.

## Compatibility

GNOME 51, with Wayland, X11 and HDR windows at any display scale. Crisp Overview
keeps the corners and shadows from Rounded Window Corners Reborn. It temporarily
disables the redundant linear filter while sharpening a preview and restores it
when another effect takes over or Crisp Overview is disabled.

If GNOME restarts Rounded Window Corners Reborn 26 while the overview is open,
its shadows can disappear until you close and reopen the overview.

## Remove

Turn off **Crisp Overview** in Extensions. From the same checkout, run
`make uninstall` and log out and back in.

[Accessibility](ACCESSIBILITY.md) · [Testing in an isolated GNOME session](CONTRIBUTING.md#test-in-an-isolated-shell) · [GPL-2.0-or-later](LICENSE)

[Contributing](CONTRIBUTING.md) · [Report a bug](https://github.com/oyogi/crisp-overview/issues/new?template=bug.yml) · [Security](SECURITY.md)
