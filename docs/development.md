# Development, build, and release

## Prerequisites

Node 24+, pnpm 10+, Rust stable. Linux needs Tauri system libraries:

```bash
sudo apt update
sudo apt install libwebkit2gtk-4.1-dev libxdo-dev librsvg2-dev patchelf \
  libsoup-3.0-dev libjavascriptcoregtk-4.1-dev build-essential curl wget file \
  libssl-dev libgtk-3-dev libayatana-appindicator3-dev
```

macOS: `xcode-select --install`.

## Day-to-day

```bash
pnpm install
pnpm dev            # browser UI with mock backend (fastest loop)
pnpm tauri dev      # full desktop app
pnpm check          # versions + format + lint + types + delivery tests + UI tests
cargo test -p orchevia-core   # Rust core (works without system webview libs)
cargo clippy -p orchevia-core --all-targets -- -D warnings
cargo fmt --all -- --check
cargo check -p orchevia
```

## Why two Rust test scopes?

- `orchevia-core` is Tauri-free: runs everywhere, including minimal containers.
- The `orchevia` Tauri binary needs WebKit/GTK dev packages to link; it is compiled in
  CI (`desktop` job) and on contributor machines with system deps. Keep business
  logic in core so it stays covered regardless.

## Texts

Write them in English, in the component or in the core, then run
`node scripts/languages.mjs collect`. [Languages](./languages.md) explains how they are
translated.

## Changes that current users have to know

`src/lib/important-changes.ts` has one list for the desktop app and the online workspace.
Its newest entry stands in a bar at the top until somebody closes it. While the list is
empty there is no bar.

**Add an entry** when somebody who used Orchevia yesterday would be surprised today, or has
to do something:

- something stands at another place, has another name that people look for, or is gone;
- a workflow, a schedule or an AI that they set up does something else without their help;
- a limit, a price or what leaves the computer is different;
- they have to sign in, pair or choose again.

**Add none** for a new feature (`src/lib/whats-new.ts` and the changelog), for a repair, for
a look that explains itself, or for a change that a person meets with its own explanation.
When you are not sure, leave it out: a bar that comes often is a bar that nobody reads.

An entry has an `id` that was never used before, the `version` that it comes with, a `text`
of one or two short sentences that says what is different and what to do, and a `link` to a
guide when there is more to say. The newest entry comes first. Remove an entry after about
three minor versions.

- Only people from before that version see it. The app notes the version of a first start in
  the setting `ui.importantChanges`, together with the entries that were closed. A computer
  that has runs or a finished setup without that note counts as an earlier user.
- A browser that may only look, or that is paired with an older computer, remembers it by
  itself. So does the online workspace.
- The texts go through the five languages like all others. See [Texts](#texts).
- The website takes over the file with its `scripts/sync-desktop-ui.mjs`. Never write an
  entry there.

## Models that stop

`src/lib/model-ends.json` lists the AI models that their maker stops. Before a release, open each
`source`, add what is new and set `read` to that day. Take only a day that the maker gives for
exactly that `where`, write every name of the model into `ids`, and leave out models whose
requests go on with another model. `next` is the model that the maker names, if it names one.

## Shared fixtures between the core and the UI

Several JSON files under `src/test/` are read by both `cargo test` and vitest, so
the Rust authority and its TypeScript mirror cannot drift apart:
`validation-parity.json` (validation codes), `publishing-commands.json` (which
commands publish), `feedback-parity.json` (who handles feedback, the correction plan,
check decisions) and `agent-digest-claude.json` (the digest shape the run page
reads). `crates/core/src/fixtures/` keeps recorded Claude Code and Codex event
streams, with paths rewritten and long outputs trimmed; record new ones when a CLI
changes its events, and keep personal paths out of them.

## Agent profile skills

Profiles may name up to eight Claude Code or Codex skills. The core validates
names and prefixes them to each prompt using the CLI's native invocation form.
The Tauri skill list reads file-backed metadata from the selected CLI's personal
skill directory, and from the repository when the profile has a fixed working
directory. The browser mock returns an empty discovered list because it has no
filesystem access; manual skill names remain available in both modes. Plugin,
synced, and per-node project skills can be entered manually. A name appearing
in the editor does not prove the CLI will load it; run a small workflow with
that profile before relying on the skill in an automation. The profile's
**Test** button checks CLI availability, not skill invocation.

## CI (`.github/workflows/ci.yml`)

On every PR, the frontend check runs version consistency,
repository formatting, delivery-script tests, and public-documentation tests.
Changed frontend inputs also run lint, typecheck, all UI tests, and a production
build. Native inputs run core fmt/clippy/tests and Linux desktop compilation and
command tests. Shared manifests, locks, build scripts, and unfamiliar inputs run
both stacks. Edits to the existing workflows run actionlint and the delivery
regressions without compiling unchanged application code (CI and release edits
also package for macOS, see below); new workflows fail safe
and run both stacks as well. Pure prose changes avoid compilers; formatting still runs.

`scripts/ci-changes.mjs` compares the PR head with its merge base, or the entire
before/after range on a main push. Deleted and renamed inputs remain visible.

Every push to `main` starts CI and reports **CI result**. `scripts/ci-main.mjs`
can reuse a merged PR's successful checks when the head tree, the tree tested
against the previous main commit and the new main tree all match. It checks
the previous main run, the PR run, **CI result** and the applicable jobs. Missing
evidence, API errors, changed locks or Rust settings, or missing exact Rust caches
run all checks and refresh the caches. **CI result** fails on an unexpected skip,
failure or cancellation.
Use **CI result** as the required check if adding branch rules; **Validate docs site**
runs only for site changes, so it must not be required. The old Tauri matrix check names have been retired; no status contexts were
required when this change was prepared. Repository protection is not changed here.

PR and main runs upload no installers. Linux desktop compilation uses the
production `custom-protocol` feature, which requires `dist/`. When native checks
apply, the frontend job builds it once and shares a one-day `ci-frontend` artifact
with the read-only desktop job in the same run. That artifact is never consumed by
release jobs; tag builds produce their own frontend from the tag source.
Desktop CI uses `cargo test -p orchevia --locked --all-targets`: it compiles the
entire shell with production default features and runs its tests in one profile.
A preceding `cargo check` would compile dependencies again as metadata only.
All three real platform packages are built on release tags. A UI-only change runs
frontend validation; a core or desktop
change also compiles/tests the Linux shell. Changes to macOS packaging inputs (the
Tauri config, icons and manifests under `src-tauri/`, both workflows,
`scripts/verify-macos-app.sh`, locks and unfamiliar files) also build the Apple
Silicon app and DMG and run the release's macOS checks (**Desktop macOS**), and then
[use the app like a person](#using-the-finished-app-like-a-person). That
job first runs the core's process-tree cleanup tests (cancel, timeouts, MCP
shutdown, app exit) against macOS process groups, so `crates/core/src/process.rs`
is a macOS input too. Other macOS compilation is verified at release time, so
platform-specific Rust failures can first appear there. The
[smoke-test matrix](./smoke-tests.md) shows what each check covers per installer.

pnpm caches its store by lockfile. Rust caches the actual workspace `target/`
(no redundant `src-tauri/target`), with separate core-check and desktop-check keys.
Main and PRs save successful CI dependency caches. GitHub isolates PR writes in their
merge-ref scope, so later updates of that PR can restore them, while main and release
tags cannot. After a push to main, a separate job checks the state of each PR with
merge-ref caches and removes only those for closed PRs. A scheduled run every four
hours catches unmerged closures and late writes. Failed and cancelled jobs leave the
Rust caches alone. Release validation restores the trusted main core cache without saving.
Release builds use no cache at all: caches from one tag cannot be restored by another
tag, so saving them only cost time and cache space. Toolchain/lock changes also cause
misses. Compiled workspace crates and installers are not a release reuse path.

### Keeping Actions usage low

Private repositories spend the account's included Actions minutes, and macOS minutes
count at a premium; public repositories run standard GitHub-hosted runners for free.
The workflows stay frugal either way:

- Both macOS DMGs build on Apple Silicon (the Intel one cross-compiled) instead of on
  a slow Intel runner, and release builds skip caches that could never be restored.
- Release installer artifacts live for one day and `ci-frontend` for one day; the
  published release assets are the permanent copies. Release assets do not count
  toward Actions storage.
- Pages runs only for site changes, CI skips compilers for prose, and Dependabot
  batches updates monthly.

Old Actions artifacts that are still within their retention period can be removed
under **Actions → Caches/Artifacts** or with `gh api`; deleting them is permanent.

Linux CI and release jobs share `scripts/install-linux-deps.sh`. The hosted runner's
mirror list normally prefers Azure, which returned packages very slowly in the
[v0.1.4 release run](https://github.com/iazaran/orchevia/actions/runs/36889916059):
APT fetched 78.3 MB in 20:42 at 63.1 KB/s, making setup take 21:12. The script removes
that mirror only when Ubuntu's archive fallback is present. Signed source definitions,
security indexes, and the full packaging/media dependency set stay intact. Connection
timeouts and three retries bound stalled requests; timing output distinguishes index
refresh from installation. No host dependency installation is skipped on cache hits.

## CLI canary (`.github/workflows/cli-canary.yml`)

Every Monday, and on manual dispatch, an Ubuntu job installs the newest Claude Code
and Codex from npm and runs the ignored `cli_canary` checks in `orchevia-core`.
They build every command Orchevia sends those CLIs with the engine's own builders,
run each signed out with a temporary home folder and a cleared environment, and
check every effort level in the provider catalog and both speeds. Claude Code stops at sign-in.
Codex 0.177.4 checks for a login before emitting events, so its temporary
configuration points to a loopback provider that returns HTTP 401. Each Codex
turn must reach that provider. The CLI still generates the JSON and session IDs.
As in the app, Codex is asked first which options it lists (`codex_options.rs`), so
the same check passes with an older Codex: set `ORCHEVIA_CANARY_CODEX` to its file.

The checks fail when a flag is refused or ignored, when `--version` stops showing
a version, or when Orchevia's decoder cannot read the structured output
(including a resumed session keeping its ID). Failures name the CLI version, the
command and the flag in annotations on the run. The job uses no secrets and
restores `main`'s core cache without saving one. Run it locally with the command in the
[smoke-test matrix](./smoke-tests.md#running-the-automated-checks-locally).

## Using the finished app like a person

`scripts/app-walk/` starts an installed app with an empty data folder and does what a new
user does: the first check, every page and every tab of Settings, a template, a run that
waits for an approval, the approval, quit, and a second start that has to show the
earlier runs. The steps are in `scenario.mjs`, in the words on the screen. Every step
keeps a picture. The walk fails when a text or a button is missing, a view crashes, the
page reports an error, two buttons touch, or the app does not quit.

The computers of GitHub have a screen of 1024 × 768, so Orchevia shows its layout for a small
window there. A text that the walk looks for has to be on the page in both layouts.

| System  | How the walk reads and presses                                                                                                                                                                                             |
| ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| macOS   | `mac.swift`, a small program that uses the Accessibility interface of macOS, as VoiceOver does. `scripts/verify-macos-app.sh <bundle> --use [folder]` copies the app from the DMG, compiles the helper and starts the walk |
| Windows | The debugging port of WebView2. A policy opens it for `orchevia.exe` during the test only. `scripts/verify-windows-app.ps1 <bundle> -Walk <folder>` installs the package, starts the walk and uninstalls                   |
| Linux   | The remote inspector of WebKitGTK, which only a debug build offers                                                                                                                                                         |

CI runs it on macOS 15 (**Desktop macOS**), on macOS 26, on Windows Server and on
Windows 11. The jobs for macOS 26 and Windows are not part of the required **CI result**.
GitHub has no macOS older than 15 and no Windows 11 on Intel, so that job runs the Intel
app on an ARM computer. To look at the pages yourself, download the artifacts whose names end
in `-screens` from the run.

On Linux, with a screen or under Xvfb:

```sh
pnpm tauri build --debug --no-bundle
HOME=$(mktemp -d) node scripts/app-walk/walk.mjs target/debug/orchevia pictures
```

### A list on a website

`scripts/app-walk/website.mjs` shows the app a list on a made-up shop
(`scripts/fixtures/website-export/server.mjs`) and lets it read the list again: with a sign-in, a
filter, several pages, renamed and swapped columns, two equal tables, a session that is over, and a
count of requests that could change something, which has to stay 0. The website takes only a real
mouse and keyboard as a person, so the walk runs in a GNOME session without a screen. That session
has its own home folder and message buses, and does not touch an Orchevia that is open:

```sh
pnpm tauri build --debug --no-bundle
scripts/app-walk/headless.sh "$(mktemp -d)" \
  node scripts/app-walk/website.mjs target/debug/orchevia pictures
```

It needs `gnome-shell` 41 or newer and `gdbus`. It is not part of CI. macOS and Windows have no
such walk yet, so how the window shows, hides and signs in is not checked there.

### The 18 cases of the comparison

`scripts/app-walk/field.mjs` goes through the cases of `comparison/cases.json` in the finished
app, as a person does: it presses buttons by their words, fills in forms and looks at the real
files, table rows and comments afterwards. The AIs, GitHub and the place for comments are small
programs of this computer, so it needs no account and no network. It prints one line for each case
and ends with an error when one failed:

```sh
scripts/app-walk/headless.sh "$(mktemp -d)" \
  node scripts/app-walk/field.mjs target/debug/orchevia pictures
```

Add `a`, `b`, `c` or `d` at the end for some of the four jobs, or `x` for two short moments that
it tries many times: the app ends, or somebody pauses, while a watcher tells about a file.
`APP_WALK_VIEW=simple` goes through everything in the simple view. All words that it looks for
are in `scripts/app-walk/field/words.mjs`. The walk is not part of CI.

Case B5 needs phones that are paired with the computer. Give it `APP_WALK_SERVICE`, a folder with a
copy of the web service, and an app that was built with
[the address of a local service](./connected-workspace.md#developer-checks). It then starts the
service, a password store and two Chrome windows of its own, and needs `google-chrome` and
`gnome-keyring-daemon`. Without the folder, B5 says that it is not possible here.

## Windows preview (`.github/workflows/windows.yml`)

Pull requests that touch Rust or packaging files also run on Windows: Clippy and the
tests of the core and the app, then the NSIS installer. `scripts/verify-windows-app.ps1`
installs it, starts the app, [uses it like a person](#using-the-finished-app-like-a-person),
uses the terminal command and removes it again. The run keeps the installer and a
picture of every page for five days. A second job repeats this on Windows 11. The workflow is not part
of the required **CI result**. No Windows computer is needed to change the code: push,
and read the run.

A release builds the preview in jobs of its own: `windows-build`, `windows-sign` (only when
[signing](./windows-signing.md) is on), `windows-update` and `windows-publish`. They add the
installer, its `.sha256` file and, with the update signing secret, its `.sig` and
`latest-windows.json` after the Linux and macOS files are published. When one of them fails,
the run is red, but the release is complete without Windows. Run the failed jobs again to add
it. Windows has its own update manifest, so copies before 1.2.0 see no change and only tell
people about a new version.

## Linux packages (`.github/workflows/linux.yml`)

`scripts/verify-linux-install.sh` installs the `.deb` in a new container of each system that
the README promises, the way people do, and starts it as an ordinary person. It checks the
libraries, the menu entry and its icon, removing with the data left alone, a damaged database,
the AppImage, the install script, and an apt repository with a throwaway key: install the
last release, add a workflow, update, go back and update again. A start only counts when the
window of the app opens and `orchevia list` names that workflow. The window that offers a copy
has its own title, and only the damaged database may bring it. On Debian 12, apt has to refuse
the package. The release runs it before anything is published. This workflow runs it for pull
requests that change the packaging, and by hand. It is not part of **CI result**.

It has already found two problems: the package did not say that it needs glibc 2.38, so it
installed on Debian 12 and never started. And one more recommended package made
`apt upgrade` on Ubuntu 24.04 hold Orchevia back. So **do not add a dependency or a
recommendation lightly**: people would stay on their version without a word.

## Data of older versions

`crates/core/src/fixtures/databases/` has databases that the code of 1.0.2 and 1.1.1 wrote from
invented data. `upgrade_tests.rs` opens them, interrupts the first start at many points, goes
on with a waiting approval and restores them as backups. When a release changes a table, add a
database of the version before it: build an example with its code (`git show v<version>:…`),
dump it as SQL, and write `{{folder}}` for the folder of the runs.

## Releases (`.github/workflows/release.yml`)

A matching `v*.*.*` tag checks the version and selects the macOS signing mode.
Interface and Rust validation run alongside the Linux, macOS and Windows builds.
Publication waits for both suites and the Linux and macOS builds. Windows signing
and update preparation also wait for validation. Windows remains a separate preview.
The Linux build produces x86_64 `.deb` and AppImage packages.
The two DMGs build on Apple Silicon `macos-15` runners:
`aarch64-apple-darwin` natively and `x86_64-apple-darwin` cross-compiled, which is
much faster than an Intel runner. Before staging, every executable in the `.app`
must report exactly the requested architecture (`lipo -archs`), so an Apple Silicon
binary can never ship as the Intel DMG. The macOS jobs request `app,dmg`: with `dmg`
alone, Tauri deletes the `.app` after packaging and there would be nothing to check. The Linux runner's architecture is checked
too. Each build uploads only its staged installers. A transient upload failure gets
one upload-only retry in the same job, without rebuilding. Release concurrency
serializes attempts for the same tag without cancelling an active build.

The variable `ORCHEVIA_MICROSOFT_CLIENT_ID` of the repository goes into every release build. Without
it, the app cannot sign in to Outlook and says so. [How to get one](./microsoft-sign-in.md).

Release builds keep no dependency caches: a tag run can restore only caches saved
by the same tag or by `main`, so a cache saved by one release is never reused by
the next. Validation restores `main`'s Rust cache read-only.

Publication accepts only artifacts from that tag workflow run, never PR artifacts
or a `workflow_run` handoff. It requires all four expected nonempty installer files
before generating `SHA256SUMS` and publishing with generated notes. Builds and
validation have read-only contents permission; only publication has contents write.
Pull requests and unconfigured releases use ad-hoc macOS signing. For
[Developer ID signing and notarization](macOS-signing.md), configure the
release credentials and opt in before tagging. Apple Silicon runs signed code only, and the
linker's automatic signature covers the executable alone: v0.1.20 shipped that,
and macOS reported every downloaded copy as damaged. `scripts/verify-macos-app.sh`
runs before staging and refuses an app whose signature does not bind
`Info.plist`, seal the resources and carry the bundle identifier, checks that the
DMG holds the same signature, and launches the DMG's copy until it opens its
window and its database and `orchevia list` names the sample workflow (the Intel
build under Rosetta). Pull requests that change packaging
inputs run the same build and checks for Apple Silicon in CI
(`Desktop macOS`). On Linux, `scripts/verify-linux-app.sh` starts the app from
the unpacked `.deb` (the program its desktop entry names) and the AppImage on an
Xvfb display, each with an empty home folder, and requires it to open its window and
its database, to keep running, and to name its workflows. A database alone is not
enough, because an app that hangs right after it leaves one too. A log that says that
the database could not be opened fails both checks. The Linux packaging runner is pinned to Ubuntu 24.04 because
bundled libraries inherit the runner's glibc requirements. Release installer
artifacts are kept for one
day (publication follows within minutes); packaging failure logs and the generated
DMG script are retained for 7 days.

Tauri's verbose log exposes generated DMG-script stdout/stderr, which otherwise
appears only at debug level. Packaging failures also print macOS version, Xcode,
architecture, disk space, and mounted disk images. CI and Release use
`scripts/package-macos.sh` to compile first and bundle separately. If
`hdiutil create` reports `Resource busy`, the script waits 10 seconds and retries
bundling once using the compiled binary. Both attempts are captured in
`build.log`. The resulting app and DMG go through signature and launch checks.

### Merge is the beginning of release verification

1. Run `pnpm deps:update`, fold in any open Dependabot PR, run the complete local
   gate below, and open a PR against `main`.
2. Merge after **CI result** passes (and **Validate docs site**, when the PR changes
   the site). Main CI checks the
   merged source; Pages deploys changed site files. Neither builds installers.
3. Fetch and check out the merged release commit, then run
   `pnpm version:check v<version>` against the exact tag you plan to push. A tag
   such as `v0.7.3` requires `0.7.3` in the app manifests, Cargo lock workspace
   packages, website metadata and changelog.
4. Create a fresh `v<version>` tag on that checked commit and push the tag.
   Do not move or recreate an existing version tag. If validation fails, prepare
   a new version and tag it after merging. The tag starts the Release workflow,
   which publishes the public GitHub release after verifying all installers.
5. Verify the successful Release run and all four nonempty installer assets plus
   `SHA256SUMS`. With the `TAURI_SIGNING_PRIVATE_KEY` secret set, the release also
   carries the signed update files (`Orchevia-linux-x86_64.AppImage.sig`, the two
   `.app.tar.gz` bundles and their `.sig`) and `latest.json`, which the publish job
   writes only after every signature verifies against the public key in
   `src-tauri/tauri.conf.json`. The README and project page link to
   `releases/latest/download/<file>`, so they need no edit per release; check that
   those links now serve the new version. Download the checksum file and compare its
   hashes with GitHub's asset digests; verify each downloaded installer before using it.
6. Smoke-test installation and a small real workflow on Linux, Apple Silicon and
   Intel macOS before claiming those native paths are verified, following the
   manual steps in the [smoke-test matrix](./smoke-tests.md).

Example maintainer commands, **after merge** and after checking the intended commit
(substitute the release version for `<version>`):

```bash
git switch main
git pull --ff-only
pnpm version:check v<version>
git tag v<version>
git push origin v<version>
gh run list --workflow release.yml --limit 5
gh release view v<version> --json url,assets
```

The [README's installer links](../README.md#download) always resolve to the latest
release's `.deb`, AppImage, arm64 DMG, x86_64 DMG and `SHA256SUMS`. Temporary Actions
artifacts expire and are not install guidance. A release page without all its files
is not an installer-ready release.

If release jobs fail, separate packaging, upload and validation failures before
retrying. Retained verbose bundler logs are the starting point for DMG failures.
Ask before additional expensive reruns; retry only failed jobs when approved.
Never rerun an older tag expecting it to gain a newer workflow's fixes.

## GitHub Pages (`.github/workflows/pages.yml`)

The Pages workflow starts only for changes under `docs/`, to the workflow itself or
to `scripts/ci-changes.mjs`. Only changed site files (HTML, images, robots/sitemap,
or the Pages workflow) deploy on main; Markdown documentation edits do not republish
the site. Manual dispatch on main remains available for an approved redeploy. PRs
never deploy. Site validation checks that the page parses, links every installer
and `SHA256SUMS` from the latest release, never calls the GitHub API, and ships
every local image it references. CI runs the documentation tests
(`src/test/public-docs.test.ts`) on every PR, including the page's interactive demo,
tabs and download recommendation.

### Screenshots

Use the running browser build (`pnpm dev`) with a fresh browser profile and
fictional data. The website serves `docs/images/` directly. The README and guides
reference the same files. Keep each filename stable when refreshing a view.

1. Seed `orchevia.mock-backend.v1` with demo workflows, profiles, MCP setups,
   plan estimates and saved runs. Use fictional paths, links and output. Never
   copy a personal database, sign-in, terminal history or customer data.
2. In the dark theme, open the real views and dialogs. Capture the steps
   and **Timing** of the same run. Include an approval, parallel reviews, a
   return to the reviewer and a run with named files. The Build with AI preview
   uses a sample proposal because the browser backend cannot invoke an AI CLI.
3. Capture WebP directly with Chrome DevTools `Page.captureScreenshot` at
   1440 × 1000 CSS pixels and 2× device scale. Verify **2880 × 2000** in the
   output. For Build with AI, capture just the panel and set the website dimensions
   to its CSS size. For the hero, the run and the schedule editor, capture a
   second WebP at 1× (1440 × 1000) with the `-1x` suffix for smaller displays.
   Check each caption and alt text against the new image.
4. Check the page at phone and desktop widths. Scroll to lazy-loaded images,
   open each tour tab and try the interactive demo. Run `pnpm check`.
5. Update `social-preview.jpg` (1280 × 640) when the brand, catalog totals or
   featured screen change. Pages uses it for link previews. GitHub's repository
   card uses a separate upload in **Settings → Social preview**.

## Dependency updates

Dependencies are refreshed in every release PR, alongside automatic patch PRs:

```bash
pnpm deps:update   # pnpm update + cargo update within declared ranges, then checks
```

It updates npm packages and the Cargo lockfile within the ranges in `package.json`
and `Cargo.toml`, re-runs `pnpm version:check`, and lists what it did not update:
`pnpm outdated` for npm, and Cargo's `Unchanged … (available: …)` lines for crates
held back by their ranges. Treat those as deliberate upgrades in their own change.
Then run the complete gate below; no test or security rule is relaxed.

Dependabot (`.github/dependabot.yml`) opens monthly grouped patch version PRs for
npm and Cargo, with at most one open version PR per ecosystem. The `allow` rules
restrict routine version updates to patches; security updates remain independent
and can propose a larger upgrade when needed and resolvable. GitHub Actions
retains its monthly grouped updates. If a bot PR is open when a release PR is
prepared, include its commit and close it with a link. PRs still need review and
passing checks; nothing merges automatically.

Keep compatible ranges: npm `^2.12.2` permits compatible 2.x releases, and Cargo
`"2.12"` means `>=2.12.0, <3.0.0`. Both already allow patch releases. A blanket
`2.12.*` would narrow those ranges. Cargo's 0.x compatibility boundaries differ:
`"0.18"` allows 0.18 patches but excludes 0.19 and 0.20. Commit both lockfiles to
keep builds reproducible; updates change the lockfiles through reviewed PRs.

The workspace currently patches glib to `vendor/glib` to backport
RUSTSEC-2024-0429 without mixing incompatible GTK binding generations. See
[the backport notes](../vendor/README.md) for provenance, verification and removal
criteria. Dependabot does not maintain this local source copy: review it when
the parent dependencies change, and remove the override when they support a
fixed registry release. Flexible ranges cannot solve incompatible parent ranges.

`pnpm version:check` fails when a Tauri npm package and its Rust crate differ in
major.minor (`@tauri-apps/api` ↔ `tauri`, `@tauri-apps/plugin-<name>` ↔
`tauri-plugin-<name>`), because Tauri refuses to build that combination. Upgrade
both sides together, along with `@tauri-apps/cli`. Never ignore a Tauri version
mismatch to get a green build.

## Generation and release checks

The desktop generator reads configured Agent Profile mappings and probes enabled
MCP servers for actual tool names and required argument keys. Its prompt must
use discovered tool names rather than a hard-coded Jira example. This is read-only and
bounded (up to four servers, 12 seconds each). Generated previews name the environment
variables that a script needs and that are not set (`crates/core/src/shell_variables.rs`).
The programs and files of a script are found by `src/lib/shell-text.ts`. Both say nothing
when a script is not clear to them. Orchevia's Jira MCP setup uses
`JIRA_URL`, `JIRA_USERNAME`, and `JIRA_API_TOKEN` for Cloud; if a proposal
contains `JIRA_BASE_URL` or `JIRA_EMAIL`, inspect and replace that raw Command
with the configured MCP tool before running.

The release workflow stages `Orchevia-linux-x86_64.deb`, `Orchevia-linux-x86_64.AppImage`,
`Orchevia-macos-arm64.dmg`, `Orchevia-macos-x86_64.dmg`, and `SHA256SUMS`. Keep these
names stable: the README and project page link to them through `releases/latest`.
Check the version in `src-tauri/tauri.conf.json` before tagging.

### apt repository

Every Pages deployment runs `scripts/build-apt-repo.sh`, which downloads the `.deb`
of the newest three published releases, checks them against each release's
`SHA256SUMS`, and writes a repository under `/apt` signed with the
`APT_SIGNING_KEY` secret (an armored ed25519 signing key without passphrase). The
release workflow dispatches the Pages workflow on `main` after publishing, so a
new version reaches `apt upgrade` within minutes. To rebuild by hand:

```bash
gh workflow run pages.yml --ref main
```

The same deployment serves `scripts/install.sh` at
`https://iazaran.github.io/orchevia/install.sh`. The script adds this repository and
installs the package. `scripts/install.test.mjs` runs a copy with fake `curl`, `wget`,
`sudo` and `apt-get` commands in a temporary folder. Never run it from a test directly. The
README's manual commands and the script write the same two files, so change both
together.

GitHub sometimes lists a freshly uploaded Pages artifact seconds late, so the deploy
step waits briefly and tries up to three times; each run attempt uploads under its own
name, so **Re-run jobs** works as well. If a release's Pages run still fails, apt keeps
serving the previous version until a later run succeeds, so check
`dists/stable/main/binary-amd64/Packages` after each release.

Pull requests run the same script with a throwaway key and check the signature
with `gpgv`. If the key ever changes, users must download the new
`orchevia-archive-keyring.gpg`; keep a backup of the secret key outside GitHub.
`scripts/install.sh` installs only the key file whose SHA-256 it holds in `key_sha256`,
so change that value together with the secret (a longer validity of the same key changes
the file too). The deployment stops with the new value when they differ.

## Complete local quality gate

```bash
pnpm check
pnpm build
cargo test -p orchevia-core
cargo clippy -p orchevia-core --all-targets -- -D warnings
cargo fmt --check
cargo check -p orchevia
cargo test -p orchevia
pnpm version:check v<version>
git diff --check
```

Substitute the release version under preparation for `<version>`.

When changing behavior, find the existing implementation pattern first, add a
regression that fails for the original issue, and run it after the fix. Keep
browser/native semantics aligned through `Backend`; mirror model and validation
changes in TypeScript and Rust. Use the shared dialogs, notices, timestamps and
error helpers rather than introducing parallel conventions.

For async views and saves, preserve newer drafts and ignore stale responses after
selection or navigation changes. React's [effect cleanup guidance](https://react.dev/reference/react/useEffect#fetching-data-with-effects)
explains the lifecycle principle. TypeScript's
[exact optional properties](https://www.typescriptlang.org/tsconfig/exactOptionalPropertyTypes.html)
and [checked indexing](https://www.typescriptlang.org/tsconfig/noUncheckedIndexedAccess.html)
match this repository's contract rules. For local processes, Rust's
[Child documentation](https://doc.rust-lang.org/std/process/struct.Child.html)
describes explicit child cleanup; cancellation and timeout tests must retain
partial output. Verify CLI contracts against their installed help and official
manuals, including [GitHub check fields and exit codes](https://cli.github.com/manual/gh_pr_checks).
