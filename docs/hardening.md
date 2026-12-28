# Hardening notes (Milestone 7 audit)

What the pre-beta audit covered, what changed, and what residual risk the
project accepts. Honest limitations beat aspirational claims.

## Audit results

- **No TODO/FIXME debt** in shipped code; no `unsafe` Rust anywhere; no `any`
  in TypeScript (strict + exact optional properties throughout).
- **Panics:** production paths avoid `unwrap`/`expect`. Preview errors and
  desktop startup failures return or report errors instead of panicking.
- **Process safety:** spawns are argv-based without an implicit shell. A node
  may explicitly run an interpreter. Cancellation and timeouts stop the direct
  child; independently spawned descendants are not guaranteed to stop.
- **Secrets:** no credential configuration fields; `gh` authentication stays
  in `gh`; MCP stores command+args only. GitHub errors scrub token-shaped runs.
  A template with something that looks like a password or a key is refused, and
  memory imports scan credential markers. Stored command output is not
  generally scrubbed and must be reviewed before sharing.
- **Persistence:** idempotent migrations (new tables + added columns);
  corrupt definition rows are skipped loudly instead of failing whole lists;
  run history retains captured output; interrupted `running` runs are failed honestly
  on boot; `paused` runs stay resumable.
- **Performance:** 200-node validation benchmarks (Rust + frontend, <2 s
  budget); memoized canvas nodes; bounded parallelism (≤4); conservative
  poll intervals (1.5 s runs, scheduler waking at due times and at least every
  60 s, ≥300 s GitHub watchers, ≥30 s folder watchers with a bounded walk).

## Residual risks (accepted)

- Commands are **not sandboxed**: a destructive node does what it says.
  Mitigation is visibility (previews, history, risk summaries), not containment.
- Third-party CLIs act under their own permissions and may phone home.
- Verify the installer against `SHA256SUMS`. macOS builds use ad-hoc signing
  unless the release enables [Developer ID signing and notarization](macOS-signing.md).
  Only ad-hoc builds may need **Open Anyway** on first launch.
- Loop-exit reasoning for exotic re-convergent diamonds across loop
  iterations is best-effort (review/fix cycles, also nested ones, are exact).
- Named time zones use the IANA database compiled into Orchevia, so a rule change
  a country announces later needs an app update. `local` follows the system.
- OS notifications depend on `notify-send`/`osascript` presence.

## Diagnostics

Settings → General → Help with a problem → **Show the report**: versions, counts, tool presence,
recent error titles. No prompts, files, or credentials. Review before sharing;
nothing ever uploads automatically.

## Updater decision

Since v0.1.20 Orchevia tells you when a new release is ready: shortly after
launch and twice a day it asks GitHub's public releases API for this
repository's latest version (no identifiers, no account; turn it off in
Settings → General → Updates). A newer version shows a banner, one Inbox entry and,
when desktop notifications are on, one desktop notification, with a link to the
matching installer.

Debian and Ubuntu users can install from the signed apt repository at
`https://iazaran.github.io/orchevia/apt` (key `orchevia-archive-keyring.gpg`
there), so `sudo apt upgrade` installs new versions; the app then suggests that
command instead of a download. The [install script](../scripts/install.sh) sets this
up: it downloads over HTTPS, installs only the signing key whose SHA-256 it holds, limits
that key to this repository with `signed-by`, and never removes another package.

Since v0.1.24 AppImage and macOS copies can also install an update in place:
**Settings → General → Updates → Install and restart** (after a confirmation, never on
its own). The Tauri updater downloads the release's `latest.json`, verifies the
update bundle's minisign signature against the public key pinned in
`src-tauri/tauri.conf.json`, replaces the app and restarts. It refuses while a
workflow is running, and Debian packages never update this way: apt (or a
downloaded `.deb`) owns their files. Never weaken the signature check.

Since 1.2.0 a copy that the Windows installer put there does the same with
`latest-windows.json`. The signature covers the installer and its version, so an older
signed installer cannot be offered as an update. The installer then runs with a small
progress window and opens Orchevia again. Copies before 1.2.0 never read that file. The
certificate of Windows ([`WINDOWS_SIGN`](./windows-signing.md)) is a second signature, and
the update does not depend on it.

Releases sign the update bundles with the `TAURI_SIGNING_PRIVATE_KEY` secret
(and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`). The publish job writes `latest.json`
only after every signature verifies against the pinned public key
(`scripts/updater-manifest.mjs`); without the secret a release ships its
installers only and copies keep offering the download. Losing the private key
means existing copies cannot verify later updates and must be reinstalled once
by hand, so keep a backup of it and its password.

## Release checklist (maintainers)

1. All versions `x.y.z` in sync: `package.json`, `src-tauri/tauri.conf.json`,
   `src-tauri/Cargo.toml`, `crates/core/Cargo.toml`.
2. Move changes to `## [x.y.z] - Unreleased` in `CHANGELOG.md` during testing.
   Once approved, replace `Unreleased` on that line with the release date
   (`YYYY-MM-DD`), update the comparison links and run
   `pnpm version:check vx.y.z`. The tag check refuses an undated candidate.
3. `pnpm check`, `cargo test -p orchevia-core`, clippy/fmt clean.
4. Tag `vx.y.z` → release workflow validates, builds Linux/macOS artifacts,
   refuses a macOS app not signed as a whole bundle
   (`scripts/verify-macos-app.sh`), writes SHA256SUMS, publishes with the
   macOS first-launch notice.
5. Verify artifacts install + launch; attach notes to the release.
6. Docs already served from `docs/` via the Pages workflow.
7. After publishing, the release workflow dispatches the Pages workflow, which
   rebuilds the signed apt repository from the newest three releases (secret
   `APT_SIGNING_KEY`). Check `https://iazaran.github.io/orchevia/apt/dists/stable/InRelease`
   lists the new version's `Packages` hash.

## Branch protection (recommended)

Required check: `CI result`. It aggregates every CI job and also reports for
docs-only changes, so no pull request waits for a skipped job. Require PR review;
dismiss stale approvals on push; no force pushes to `main`.
