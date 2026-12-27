#!/bin/bash
# SPDX-License-Identifier: GPL-2.0-or-later

set -euo pipefail

uuid=crisp-overview@oyogi.github.io
home=$(mktemp -d)
trap 'rm -r -- "$home"' EXIT
export HOME="$home" XDG_RUNTIME_DIR="$home/run" XDG_DATA_HOME="$home/data"
export XDG_CACHE_HOME="$home/cache" XDG_CONFIG_HOME="$home/config" XDG_STATE_HOME="$home/state"
export GSETTINGS_BACKEND=keyfile XDG_SESSION_TYPE=wayland XDG_CURRENT_DESKTOP=GNOME
export LIBGL_ALWAYS_SOFTWARE=1 GSK_RENDERER=cairo GTK_A11Y=none
unset DISPLAY WAYLAND_DISPLAY SESSION_MANAGER DBUS_SESSION_BUS_ADDRESS
ulimit -c 0

dest="$XDG_DATA_HOME/gnome-shell/extensions/$uuid"
mkdir -m 700 -p "$XDG_RUNTIME_DIR" "$dest"
# exercise replacement of an existing installation in the temporary profile
touch "$dest/obsolete.js"
make install XDG_DATA_HOME="$XDG_DATA_HOME"
if [[ -n ${ROUNDED_ZIP:-} ]]; then
    gnome-extensions install "$ROUNDED_ZIP"
fi
touch "$XDG_DATA_HOME/gnome-shell/lock-warning-shown"
gsettings set org.gnome.shell enabled-extensions "['$uuid']"
gsettings set org.gnome.shell disable-user-extensions false
gsettings set org.gnome.desktop.background picture-options none
gsettings set org.gnome.desktop.background primary-color '#365067'

# keep both buses private, even when run from a live gnome session
timeout 120 dbus-run-session -- bash -ec '
    export DBUS_SYSTEM_BUS_ADDRESS="$DBUS_SESSION_BUS_ADDRESS"
    exec dbus-run-session -- gnome-shell --wayland --no-x11 --headless \
        --virtual-monitor 1024x768 --wayland-display crisp-test --force-animations \
        --automation-script "$PWD/tests/overview.js"
' 2>&1 | tee "$home/shell.log"
grep -q 'Crisp Overview tests passed' "$home/shell.log"
if grep -Eq 'JS ERROR|CRITICAL' "$home/shell.log"; then
    exit 1
fi
