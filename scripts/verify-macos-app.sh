#!/usr/bin/env bash
# Refuse a macOS build that a downloaded copy could not open. Apple Silicon runs
# signed code only, and the linker's automatic signature covers the executable
# alone: without a signature over the whole bundle, Gatekeeper reports a
# downloaded app as "damaged" and offers no way to open it (v0.1.20).
#
#   scripts/verify-macos-app.sh <bundle-dir> [--launch | --use [screenshots-dir]]
#
# <bundle-dir> is Tauri's target/[<triple>/]release/bundle. The .app, the copy
# inside the DMG and the one in the update archive (<app>.tar.gz, when there is
# one) must carry the same signature over the whole bundle.
# --launch also starts the DMG's copy with an empty home folder and requires it
# to open its window and its database there and to know the workflows in it, under
# Rosetta for an Intel build on Apple Silicon, unless this Mac cannot run that
# architecture. --use launches it too, and then
# clicks through it like a person (scripts/app-walk), again with an empty home
# folder. Run it on a CI runner: an Orchevia already running here would take the
# launch instead, and the terminal needs access to Accessibility.
set -euo pipefail

usage='usage: verify-macos-app.sh <bundle-dir> [--launch | --use [screenshots-dir]]'
bundle=${1:-}
mode=${2:-}
shots=${3:-}
case "$mode:$#" in
  :1 | --launch:2 | --use:[23]) ;;
  *) bundle= ;;
esac
if [ -z "$bundle" ]; then
  echo "$usage" >&2
  exit 2
fi
walk=$(cd "$(dirname "$0")" && pwd)/app-walk
settle=${VERIFY_SETTLE_SECONDS:-5}
startup=${VERIFY_STARTUP_SECONDS:-60}
listing=${VERIFY_LIST_SECONDS:-30}
app=$(find "$bundle/macos" -maxdepth 1 -type d -name '*.app' -print -quit 2>/dev/null || true)
dmg=$(find "$bundle/dmg" -maxdepth 1 -type f -name '*.dmg' -print -quit 2>/dev/null || true)
if [ -z "$app" ] || [ -z "$dmg" ]; then
  echo "Expected an .app under $bundle/macos and a .dmg under $bundle/dmg" >&2
  exit 1
fi

plist() { plutil -extract "$2" raw -o - "$1/Contents/Info.plist"; }

# With the hardened runtime macOS refuses without a word when a step (osascript,
# an AI CLI) wants to control another app, unless the app is signed for asking
# the person and says why. Apple refuses to notarize an app open to debuggers.
permitted() {
  local rights
  rights=$(codesign --display --entitlements - --xml "$1" 2>/dev/null) || return 1
  if ! grep -q 'com\.apple\.security\.automation\.apple-events' <<<"$rights" ||
    ! plist "$1" NSAppleEventsUsageDescription >/dev/null; then
    echo "$1 is not signed for asking to control other apps (src-tauri/Entitlements.plist, Info.plist)." >&2
    return 1
  fi
  if grep -q 'com\.apple\.security\.get-task-allow' <<<"$rights"; then
    echo "$1 is signed for debugging, which Apple does not notarize." >&2
    return 1
  fi
}

# Print the CDHash of an app signed as a whole bundle, or explain what is missing.
# Written for the system bash 3.2, so failures are returned explicitly.
sealed() {
  local app=$1 details id hash problems=
  codesign --verify --deep --strict --verbose=2 "$app" || return 1
  details=$(codesign --display --verbose=4 "$app" 2>&1) || return 1
  id=$(plist "$app" CFBundleIdentifier) || return 1
  grep -qxF "Identifier=$id" <<<"$details" || problems="$problems; it is not signed as $id"
  grep -q '^Info\.plist entries=' <<<"$details" || problems="$problems; Info.plist is not bound"
  grep -q '^Sealed Resources version=2' <<<"$details" ||
    problems="$problems; resources are not sealed"
  if grep -q 'linker-signed' <<<"$details"; then
    problems="$problems; only the linker signed the executable"
  fi
  hash=$(sed -n 's/^CDHash=//p' <<<"$details")
  [ -n "$hash" ] || problems="$problems; the signature has no CDHash"
  if [ -n "$problems" ]; then
    printf '%s\n' "$details" >&2
    echo "$app: ${problems#; }, so macOS would report a download as damaged." >&2
    return 1
  fi
  permitted "$app" || return 1
  echo "$hash"
}

# In opt-in releases the app and outer disk image each need their own
# Developer ID signature, ticket for offline use, and Gatekeeper acceptance.
verify_notarized() {
  local target=$1 details assessment
  local policy=(--type execute)
  if [[ "$target" == *.dmg ]]; then
    codesign --verify --strict --verbose=2 "$target"
    policy=(--type open --context context:primary-signature)
  fi
  details=$(codesign --display --verbose=4 "$target" 2>&1)
  if [[ ${APPLE_SIGNING_IDENTITY:-} != 'Developer ID Application: '* ]] ||
    ! grep -qxF "Authority=$APPLE_SIGNING_IDENTITY" <<<"$details" ||
    ! grep -q '^Timestamp=.' <<<"$details"; then
    echo "Expected a timestamped signature from the configured Developer ID Application on $target." >&2
    return 1
  fi
  if [[ "$target" == *.app ]] && ! grep -Eq '^CodeDirectory .*flags=.*[(,]runtime[,)]' <<<"$details"; then
    echo "Hardened runtime is missing from $target." >&2
    return 1
  fi
  xcrun stapler validate "$target"
  if ! assessment=$(spctl --assess --verbose=4 "${policy[@]}" "$target" 2>&1) ||
    ! grep -qxF 'source=Notarized Developer ID' <<<"$assessment"; then
    echo "Gatekeeper did not accept $target as notarized Developer ID." >&2
    return 1
  fi
}

built=$(sealed "$app") || exit 1
echo "Signed bundle: $app ($built)"

hdiutil verify -quiet "$dmg"
if [ "${MACOS_NOTARIZE:-false}" = true ]; then
  verify_notarized "$app"
  verify_notarized "$dmg"
fi
work=$(mktemp -d)
mount="$work/dmg"
mkdir "$mount"
attached=
pid=
# Stop the launched app, forcing it after ten seconds.
stop() {
  kill "$pid" 2>/dev/null || return 0
  for _ in $(seq 10); do
    kill -0 "$pid" 2>/dev/null || return 0
    sleep 1
  done
  kill -9 "$pid" 2>/dev/null || true
}
cleanup() {
  [ -z "$pid" ] || stop
  # Leave the folder rather than delete through a volume that is still mounted.
  if [ -n "$attached" ] && ! hdiutil detach -quiet "$mount" &&
    ! hdiutil detach -quiet -force "$mount"; then
    echo "Could not detach $dmg; it stays mounted at $mount" >&2
    return
  fi
  rm -rf "$work"
}
trap cleanup EXIT
hdiutil attach -quiet -readonly -nobrowse -noautoopen -mountpoint "$mount" "$dmg"
attached=1
shipped="$mount/$(basename "$app")"
packed=$(sealed "$shipped") || exit 1
if [ "$packed" != "$built" ]; then
  echo "$dmg holds another signature ($packed) than the built app ($built)" >&2
  exit 1
fi
echo "DMG copy matches: $dmg"
# Copies that update themselves get this archive instead of the DMG. It has to be
# packed after the app got its ticket.
update="$app.tar.gz"
unpacked=
if [ -f "$update" ]; then
  mkdir "$work/update"
  tar -xzf "$update" -C "$work/update"
  unpacked="$work/update/$(basename "$app")"
  packed=$(sealed "$unpacked") || exit 1
  if [ "$packed" != "$built" ]; then
    echo "$update holds another signature ($packed) than the built app ($built)" >&2
    exit 1
  fi
  echo "Update archive matches: $update"
fi
if [ "${MACOS_NOTARIZE:-false}" = true ]; then
  verify_notarized "$shipped"
  [ -z "$unpacked" ] || verify_notarized "$unpacked"
  echo "Developer ID and notarization verified for the app, the DMG${unpacked:+ and the update}."
fi

[ -n "$mode" ] || exit 0
executable=$(plist "$shipped" CFBundleExecutable)
archs=$(lipo -archs "$shipped/Contents/MacOS/$executable")
if [ "$archs" != "$(uname -m)" ] &&
  ! { [ "$archs" = x86_64 ] && arch -x86_64 /usr/bin/true 2>/dev/null; }; then
  echo "Launch skipped: this Mac is $(uname -m) and cannot run the $archs app."
  exit 0
fi
# Install it the way a user drags it out of the DMG. The empty home folder means
# a database from an earlier run cannot pass for this one, and no existing
# install's data is touched.
mkdir "$work/Applications" "$work/home"
copy="$work/Applications/$(basename "$app")"
ditto "$shipped" "$copy"
database="$work/home/Library/Application Support/$(plist "$copy" CFBundleIdentifier)/orchevia.db"
program="$copy/Contents/MacOS/$executable"
swiftc -swift-version 5 -o "$work/window" "$walk/window.swift"
HOME="$work/home" "$program" >"$work/launch.log" 2>&1 &
pid=$!
ready=
for _ in $(seq "$startup"); do
  if [ -s "$database" ] && "$work/window" "$pid"; then ready=yes; fi
  if [ -n "$ready" ] || ! kill -0 "$pid" 2>/dev/null; then break; fi
  # Then only the window that offers a copy is there, and the app runs on.
  if grep -q 'Failed to open database' "$work/launch.log"; then break; fi
  sleep 1
done
# A crash while opening the window comes after the database exists.
[ -z "$ready" ] || sleep "$settle"
if grep -q 'Failed to open database' "$work/launch.log"; then
  cat "$work/launch.log" >&2
  echo "The app from the DMG could not open its database." >&2
  exit 1
fi
if [ -z "$ready" ] || ! kill -0 "$pid" 2>/dev/null || ! "$work/window" "$pid"; then
  cat "$work/launch.log" >&2
  echo "The app from the DMG did not keep running with its window and its database open." >&2
  exit 1
fi
# The first start makes a sample workflow. macOS has no timeout command.
HOME="$work/home" "$program" list >"$work/list" 2>>"$work/launch.log" &
lists=$!
for _ in $(seq "$listing"); do
  kill -0 "$lists" 2>/dev/null || break
  sleep 1
done
kill -9 "$lists" 2>/dev/null || true
if ! wait "$lists" || ! grep -q '^  id: ' "$work/list"; then
  cat "$work/launch.log" "$work/list" >&2
  echo "The app from the DMG does not know its workflows." >&2
  exit 1
fi
stop
pid=
echo "Launched from the DMG: it opened its window and its database and knows its workflows."

[ "$mode" = --use ] || exit 0
swiftc -swift-version 5 -o "$work/mac" "$walk/mac.swift"
mkdir "$work/new-home"
HOME="$work/new-home" APP_WALK_MAC="$work/mac" \
  node "$walk/walk.mjs" "$copy/Contents/MacOS/$executable" ${shots:+"$shots"}
