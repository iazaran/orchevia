# Developer ID and notarization for Mac releases

Release tags build separate Apple Silicon and Intel installers. The default
uses an ad-hoc signature over the entire app. Pull request builds always use
this mode. A release maintainer can enable Developer ID signing and Apple
notarization for both installers with one repository variable.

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

## What the release checks

Only the macOS packaging step receives Apple secrets, after compilation.
Tauri imports the P12 into a temporary keychain, signs the hardened app,
requests notarization and staples the ticket before making the signed DMG.
The packaging script checks the app ticket, submits the disk image separately,
requires Apple to accept it, then staples its ticket. The temporary API key and
private signing output are removed on exit.

Before staging each installer, the verifier checks the configured identity
and timestamp, app signatures and hardened runtime, stapled tickets and
Gatekeeper acceptance for the built app, the DMG and the app inside it. Both
app signatures must match. The existing architecture and launch checks still
apply. For the first signed release, also test a downloaded copy on each Mac
architecture using the [installer smoke tests](smoke-tests.md).

If submission fails, check the selected certificate and API key. Inspect the
submission with `xcrun notarytool history` and `xcrun notarytool log` on a
trusted Mac using your own keychain profile. Follow Apple's
[notarization workflow](https://developer.apple.com/documentation/security/customizing-the-notarization-workflow)
and [troubleshooting guide](https://developer.apple.com/documentation/security/resolving-common-notarization-issues).
