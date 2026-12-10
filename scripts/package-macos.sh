#!/usr/bin/env bash
set -euo pipefail

target=${1:?usage: package-macos.sh <target> <bundles> [Tauri config options]}
bundles=${2:?usage: package-macos.sh <target> <bundles> [Tauri config options]}
shift 2
options=(--ci --verbose --target "$target" "$@")

pnpm tauri build "${options[@]}" --no-bundle -- --locked 2>&1 | tee build.log

bundle_log=$(mktemp "${TMPDIR:-/tmp}/orchevia-macos-bundle.XXXXXX")
trap 'rm -f "$bundle_log"' EXIT
if pnpm tauri bundle "${options[@]}" --bundles "$bundles" 2>&1 | tee -a build.log "$bundle_log"; then
  exit 0
else
  status=$?
fi

# macOS can briefly hold a disk resource while hdiutil creates the image.
grep -Fq 'hdiutil: create failed - Resource busy' "$bundle_log" || exit "$status"
printf '%s\n' 'DMG creation reported a busy resource. Retrying packaging in 10 seconds.' | tee -a build.log
sleep 10
pnpm tauri bundle "${options[@]}" --bundles "$bundles" 2>&1 | tee -a build.log
