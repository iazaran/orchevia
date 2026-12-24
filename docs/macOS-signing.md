# Developer ID and notarization for Mac releases

Release tags build separate Apple Silicon and Intel installers. The default
uses an ad-hoc signature over the entire app. Pull request builds always use
this mode. A release maintainer can enable Developer ID signing and Apple
notarization for both installers with one repository variable.

**No notarized release has been made yet.** What is proven without an Apple account is in
[What the checks prove](#what-the-checks-prove). Windows has its own page:
[Signing the Windows app](./windows-signing.md).

## What it costs and who can do it

The [Apple Developer Program](https://developer.apple.com/programs/whats-included/) costs 99 USD
for each membership year, or a price in your own currency (Apple's page of December 2026).
Notarization costs nothing more. As an individual your own legal name is on the certificate,
and people can see it. An organization needs a D-U-N-S number and shows its own name. A
Developer ID certificate lasts for years, but no new one can be made without a membership.

## Set up a release

Use an Apple Developer Program team with a **Developer ID Application**
certificate for distribution outside the Mac App Store. Export the certificate
and its private key from Keychain Access as a password-protected P12. Create a
team API key in App Store Connect with Developer access, then download its P8.
See [Tauri's macOS code signing guide](https://v2.tauri.app/distribute/sign/macos/)
for the certificate and API key steps.

In GitHub, open **Settings → Secrets and variables → Actions**. Configure these
values for trusted release tags. Keep the P12, P8 and passwords out of Git,
issues and build logs.

| Kind     | Name                         | Value                                                                                                                                                 |
| -------- | ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| Variable | `APPLE_SIGNING_IDENTITY`     | Full public certificate name, including the team ID, from `security find-identity -v -p codesigning`. It must start with `Developer ID Application:`. |
| Secret   | `APPLE_CERTIFICATE`          | One-line base64 encoding of the P12, obtainable with `openssl base64 -A -in certificate.p12 -out certificate.txt`.                                    |
| Secret   | `APPLE_CERTIFICATE_PASSWORD` | P12 export password.                                                                                                                                  |
| Secret   | `APPLE_API_ISSUER`           | App Store Connect issuer ID.                                                                                                                          |
| Secret   | `APPLE_API_KEY`              | App Store Connect key ID.                                                                                                                             |
| Secret   | `APPLE_API_PRIVATE_KEY`      | Original multiline P8 text including the private key delimiters.                                                                                      |
| Variable | `MACOS_NOTARIZE`             | Set to `true` **last** to enable signing on the next release. Set to `false` or remove it to return to ad-hoc releases.                               |

The release workflow reads the mode once for both architectures and release
notes. Unknown values fail validation. With signing enabled, missing credentials
or a failed check stop publication. Tauri's updater signing keys remain
independent and continue to sign update archives.

The first signed release also needs these steps:

1. Download both DMG files with a browser on a real Mac, so macOS marks them as downloaded.
   Open them without **Open Anyway**.
2. Run a workflow with a step that asks another app something, for example
   `osascript -e 'tell application "Finder" to get name of startup disk'`. macOS has to ask
   the person once, with the sentence from `src-tauri/Info.plist`.
3. Update a copy of the version before with **Install and restart**. macOS sees another
   signature than before, so it can ask again for permissions that people gave earlier.
4. Correct the sentences about warnings in the [README](../README.md) and in
   [Install and recover](./install-and-recover.md).

## What the app is allowed to do

The hardened runtime is on in every build, signed or not. It stops an app from loading foreign
code. The web view runs its own code in processes of macOS, so Orchevia needs no exception for
it, and the AI assistants and commands that it starts have their own signatures.

There is one permission in `src-tauri/Entitlements.plist`: `com.apple.security.automation.apple-events`.
Without it, macOS silently refuses when a step such as `osascript` or an AI CLI wants to
control another app, because it holds Orchevia responsible for the programs it starts. With
it, macOS asks the person. Add nothing else without a real need: Apple refuses an app that is
open to debuggers (`com.apple.security.get-task-allow`), and every exception weakens the app.

## What the release checks

Only the macOS packaging step receives Apple secrets, after compilation.
Tauri imports the P12 into a temporary keychain, signs the hardened app,
requests notarization and staples the ticket before making the signed DMG.
The packaging script checks the app ticket, submits the disk image separately,
requires Apple to accept it, then staples its ticket. The temporary API key and
private signing output are removed on exit.

Before staging each installer, the verifier checks the configured identity
and timestamp, app signatures and hardened runtime, stapled tickets and
Gatekeeper acceptance for the built app, the DMG, the app inside it, and the app in
the update archive. The archive is made last, from the app that already has its ticket.
All app signatures must match. The existing architecture and launch checks still
apply. For the first signed release, also test a downloaded copy on each Mac
architecture using the [installer smoke tests](smoke-tests.md).

## What the checks prove

- Every pull request runs both scripts with stand-ins for the certificate and for Apple
  (`scripts/verify-macos-app.test.mjs`, `scripts/workflows.test.mjs`): each missing secret is
  named before anything starts, no secret reaches a log, a refused submission or a missing
  ticket stops the release, and the update archive must hold the app with its ticket.
- When something for the Mac changes, the macOS job runs the same tests with the shell and the
  tools of macOS. Then it packages the app with an ad-hoc signature, and checks the hardened
  runtime, the permission above and the whole bundle with Apple's own `codesign`.
- Not proven: the import of a real certificate, the answer of Apple's service, and what
  Gatekeeper shows for a downloaded copy.

If submission fails, check the selected certificate and API key. Inspect the
submission with `xcrun notarytool history` and `xcrun notarytool log` on a
trusted Mac using your own keychain profile. Follow Apple's
[notarization workflow](https://developer.apple.com/documentation/security/customizing-the-notarization-workflow)
and [troubleshooting guide](https://developer.apple.com/documentation/security/resolving-common-notarization-issues).
