#!/usr/bin/env bash
set +x
set -euo pipefail

# The release workflow compiles before opening the macOS-only signing step.
# Ordinary PRs and unconfigured releases build and package here as before.
notarize=false
if [ "${1:-}" = --notarize-built-app ]; then
  notarize=true
  shift
fi
target=${1:?usage: package-macos.sh [--notarize-built-app] <target> <bundles> [Tauri config options]}
bundles=${2:?usage: package-macos.sh [--notarize-built-app] <target> <bundles> [Tauri config options]}
shift 2
options=(--ci --verbose --target "$target" "$@")
work=$(mktemp -d "${TMPDIR:-/tmp}/orchevia-macos-bundle.XXXXXX")
trap 'rm -rf "$work"' EXIT
bundle_log="$work/bundle.log"

if [ "$notarize" = true ]; then
  for name in APPLE_SIGNING_IDENTITY APPLE_CERTIFICATE APPLE_CERTIFICATE_PASSWORD \
    APPLE_API_ISSUER APPLE_API_KEY APPLE_API_PRIVATE_KEY; do
    if [ -z "${!name:-}" ]; then
      echo "macOS signing is enabled but $name is missing." >&2
      exit 1
    fi
  done
  if [[ "$APPLE_SIGNING_IDENTITY" != 'Developer ID Application: '* ]]; then
    echo 'Set APPLE_SIGNING_IDENTITY to the full Developer ID Application identity.' >&2
    exit 1
  fi
  # Only App Store Connect API key authentication is supported here.
  unset APPLE_ID APPLE_PASSWORD APPLE_TEAM_ID
  export APPLE_API_KEY_PATH="$work/AuthKey.p8"
  (
    umask 077
    printf '%s\n' "$APPLE_API_PRIVATE_KEY" > "$APPLE_API_KEY_PATH"
  )
  unset APPLE_API_PRIVATE_KEY
  # Replace the ad-hoc identity after any updater config. Tauri imports the
  # P12 into a temporary keychain, signs both targets and notarizes the app.
  node -p 'JSON.stringify({bundle:{macOS:{signingIdentity:process.env.APPLE_SIGNING_IDENTITY,hardenedRuntime:true}}})' > "$work/signing.json"
  options=(--ci --target "$target" "$@" --config "$work/signing.json")
else
  # An ambient credential must never enable signing or an upload to Apple.
  unset APPLE_SIGNING_IDENTITY APPLE_CERTIFICATE APPLE_CERTIFICATE_PASSWORD \
    APPLE_API_KEY APPLE_API_ISSUER APPLE_API_KEY_PATH APPLE_API_PRIVATE_KEY \
    APPLE_ID APPLE_PASSWORD APPLE_TEAM_ID
  pnpm tauri build "${options[@]}" --no-bundle -- --locked 2>&1 | tee build.log
fi

bundle() {
  if [ "$notarize" = true ]; then
    # Even ordinary signing output may contain credentials. Never stream it to CI
    # or append it to the retained packaging diagnostics.
    pnpm tauri bundle "${options[@]}" --bundles "$bundles" > "$bundle_log" 2>&1
  else
    pnpm tauri bundle "${options[@]}" --bundles "$bundles" 2>&1 | tee -a build.log "$bundle_log"
  fi
}

if bundle; then
  :
else
  status=$?
  # macOS can briefly hold a disk resource while hdiutil creates the image.
  if ! grep -Fq 'hdiutil: create failed - Resource busy' "$bundle_log"; then
    echo 'macOS packaging failed. For signed builds check the Developer ID and App Store Connect credentials.' >&2
    exit "$status"
  fi
  echo 'DMG creation reported a busy resource. Retrying packaging in 10 seconds.' | tee -a build.log
  sleep 10
  bundle
fi

[ "$notarize" = true ] || exit 0
unset APPLE_CERTIFICATE APPLE_CERTIFICATE_PASSWORD TAURI_SIGNING_PRIVATE_KEY TAURI_SIGNING_PRIVATE_KEY_PASSWORD
root="target/$target/release/bundle"
apps=("$root"/macos/*.app)
images=("$root"/dmg/*.dmg)
if [ "${#apps[@]}" -ne 1 ] || [ ! -d "${apps[0]}" ] ||
  [ "${#images[@]}" -ne 1 ] || [ ! -s "${images[0]}" ]; then
  echo 'Expected exactly one app and one DMG for notarization.' >&2
  exit 1
fi
# The pinned Tauri bundler staples the app before creating the DMG. The
# separately signed disk image still needs its own submission and ticket.
if ! xcrun stapler validate "${apps[0]}" > "$work/stapler.log" 2>&1; then
  echo 'The macOS app is missing its notarization ticket.' >&2
  exit 1
fi
dmg=${images[0]}
echo 'Submitting the signed DMG for Apple notarization.'
if ! xcrun notarytool submit "$dmg" --key "$APPLE_API_KEY_PATH" \
  --key-id "$APPLE_API_KEY" --issuer "$APPLE_API_ISSUER" --wait --output-format json \
  > "$work/result.json" 2> "$work/notary.log" ||
  [ "$(plutil -extract status raw -o - "$work/result.json" 2>/dev/null)" != Accepted ]; then
  submission=$(plutil -extract id raw -o - "$work/result.json" 2>/dev/null || true)
  if [[ "$submission" =~ ^[a-fA-F0-9-]{36}$ ]]; then
    echo "DMG submission $submission" >&2
  fi
  echo 'Apple did not accept the DMG. Review submission history with xcrun notarytool history.' >&2
  exit 1
fi
if ! xcrun stapler staple "$dmg" > "$work/stapler.log" 2>&1; then
  echo 'Could not staple the notarization ticket to the DMG.' >&2
  exit 1
fi
