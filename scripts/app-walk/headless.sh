#!/bin/bash
# A throwaway GNOME session without a screen, for checks that need a real mouse:
#
#   scripts/app-walk/headless.sh <new folder> <command> [arguments]
#
# It has its own HOME, message buses and data in the folder, so an Orchevia that is
# open on this computer is neither found nor touched. Needs gnome-shell 41 or newer.
set -u
work=$1
shift
mkdir -p "$work/home" "$work/run" "$work/tmp"
chmod 700 "$work/run"
unset DISPLAY WAYLAND_DISPLAY XAUTHORITY SESSION_MANAGER GNOME_SETUP_DISPLAY
unset DBUS_SESSION_BUS_ADDRESS XDG_DATA_HOME XDG_CONFIG_HOME XDG_CACHE_HOME XDG_STATE_HOME
export HOME="$work/home" XDG_RUNTIME_DIR="$work/run" TMPDIR="$work/tmp"
export XDG_SESSION_TYPE=wayland XDG_CURRENT_DESKTOP=GNOME
# GNOME asks the bus of the system for much. Here it asks an empty one.
dbus-daemon --session --fork --print-address=3 --print-pid=4 \
  3>"$work/run/system-address" 4>"$work/run/system-pid" >/dev/null 2>&1
DBUS_SYSTEM_BUS_ADDRESS=$(cat "$work/run/system-address")
export DBUS_SYSTEM_BUS_ADDRESS
# shellcheck disable=SC2016
dbus-run-session -- bash -c '
gnome-shell --headless --unsafe-mode --virtual-monitor 1280x900 --wayland-display=orchevia-walk \
  --no-x11 >"$XDG_RUNTIME_DIR/shell.log" 2>&1 &
shell=$!
for _ in $(seq 1 60); do
  [ -S "$XDG_RUNTIME_DIR/orchevia-walk" ] && break
  sleep 0.5
done
export WAYLAND_DISPLAY=orchevia-walk GDK_BACKEND=wayland
"$@"
code=$?
kill $shell 2>/dev/null
wait $shell 2>/dev/null
exit $code' bash "$@"
code=$?
kill "$(cat "$work/run/system-pid")" 2>/dev/null
exit $code
