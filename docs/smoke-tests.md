# Desktop smoke tests

The maintained matrix of desktop flows per installer: what CI, the release workflow
and the weekly CLI canary check automatically, and what a maintainer checks by hand
before calling a release verified on that installer. Keep it current when a check
moves from manual to automated, or when an installer is added.

## Matrix

| Flow                                 | Linux x86_64 `.deb` | Linux x86_64 AppImage | macOS arm64 DMG                 | macOS Intel DMG     |
| ------------------------------------ | ------------------- | --------------------- | ------------------------------- | ------------------- |
| Install and first launch             | Release             | Release               | Release, CI (packaging inputs)  | Release (Rosetta)   |
| First Workflow without an AI account | Manual              | Manual                | Manual                          | Manual              |
| Local generation                     | Manual              | Manual                | Manual                          | Manual              |
| Approvals                            | Manual              | Manual                | Manual                          | Manual              |
| Automation (schedules and watchers)  | Manual              | Manual                | Manual                          | Manual              |
| Restart recovery                     | Manual              | Manual                | Manual                          | Manual              |
| MCP and process cleanup              | CI (core); Manual   | CI (core); Manual     | CI (core, macOS inputs); Manual | Manual              |
| Feedback during a run                | Manual              | Manual                | Manual                          | Manual              |
| MCP server check                     | Manual              | Manual                | Manual                          | Manual              |
| Clean systems, removing, going back  | Release, Linux run  | Release (start only)  | Manual                          | Manual              |
| Data of older versions               | CI (core); Release  | CI (core)             | CI (core)                       | CI (core)           |
| Updates                              | Release (apt)       | Manual (updater)      | Manual (updater)                | Manual (updater)    |
| Agent CLIs accept Orchevia's flags   | Weekly              | Weekly                | Weekly (Linux CLIs)             | Weekly (Linux CLIs) |
| MCP setups and templates (v0.3.1)    | Manual              | Manual                | Manual                          | Manual              |
| n8n import and export (v0.3.1)       | Manual              | Manual                | Manual                          | Manual              |
| Playbook detection (v0.3.1)          | Manual              | Manual                | Manual                          | Manual              |

- **CI**: [`ci.yml`](../.github/workflows/ci.yml) on pull requests and `main`.
  _CI (core)_ is the **Rust** job's `cargo test -p orchevia-core` on Linux, which
  tests the engine, not an installed package. _CI (core, macOS inputs)_ is the
  **Desktop macOS** job's process-tree cleanup tests on Apple Silicon; that job runs
  when macOS packaging inputs or `crates/core/src/process.rs` change, and also
  packages the app, launches it from the DMG and
  [uses it like a person](./development.md#using-the-finished-app-like-a-person).
- **Release**: [`release.yml`](../.github/workflows/release.yml) on a version tag,
  before anything is published. **Verify the macOS app** checks the signature and
  launches the DMG's app; **Verify the Linux packages launch** starts the app from
  the unpacked `.deb` and the AppImage. Each must open its database in an empty home
  folder and keep running. **Install the Linux packages on clean systems** installs,
  starts, updates and removes them on Debian 13, Ubuntu 24.04 and Ubuntu 26.04. The
  _Linux run_ ([`linux.yml`](../.github/workflows/linux.yml)) does the same for pull
  requests that change the packages.
- **Windows**: [`windows.yml`](../.github/workflows/windows.yml) installs, starts, uses
  and removes the [Windows preview](./windows.md) on GitHub's computers. It is not in
  the matrix: its [manual checks](../implementation-plan/v110-windows.md) are still to do.
- **Weekly**: [`cli-canary.yml`](../.github/workflows/cli-canary.yml) installs the
  newest Claude Code and Codex and runs, signed out, every command Orchevia builds
  for them (Agent nodes at each permission level, effort and speed, text output, workflow
  generation, a session group's first and resumed turn). It fails when a flag is
  refused or ignored, when `--version` stops showing a version, or when Orchevia's
  decoder cannot read the structured output, and names the CLI version and flag.
- **Manual**: the steps below, on the installer in that column.

The core tests behind _CI (core)_ also cover approvals, schedules, watchers and
restart recovery in the engine and database. They run on Linux only and use stand-in
CLIs, so the manual steps stay for every installer.

Linux packages build and launch on Ubuntu 24.04. The AppImage carries libraries
from the build runner. Test every release AppImage on Debian 13 x86_64 to catch
compatibility regressions.

## Manual steps

Use a disposable project folder with a Git repository, and real, signed-in
Claude Code and Codex. On macOS, check both the arm64 and the Intel DMG (Intel on an
Intel Mac, or under Rosetta).

**Install and first launch.** Install the release file as the README describes
(`.deb` via the file, and via the install script on a fresh Debian or Ubuntu system;
AppImage made executable; DMG dragged to Applications). Orchevia opens the first screen on Home. **Settings → Tools & folders** lists
Git and the GitHub CLI. **Settings → AI agents** lists the installed AI CLIs.

**First result.** In a fresh profile, follow
[See a first result](./getting-started.md#see-a-first-result) once with a signed-in
Claude Code or Codex and once with **No AI**. Check that nothing runs before the
click, that the result appears on the same screen and that `git status` in the
chosen project is unchanged.

**First Workflow without an AI account.** Follow
[Try a run with an approval](./getting-started.md#try-a-run-with-an-approval).
Check that the run waits after printing `Hello from Orchevia`, succeeds after
**Approve & continue**, and shows `Approval received` when you select
**Open full report** above the Report preview.

**Personal setup and draft review.** Start with no tools selected and
confirm setup adds no AI profiles. Select a CLI in **Your AI**, install and
sign in separately, then use **Check again**. Verify a helper with **Check
setup**. Try **Notes to a Follow-up Email** with fictional notes and check
the step response. Name a writer in a new draft, switch profiles and verify
the selection in the saved workflow. With one unrelated app connected,
confirm that a ticket step stays unassigned. Refine a workflow, check
the helper changes and choose **Edit request**. Cancel and open a new goal.
Confirm that prior inputs, folder and branch are absent.

**Template handoff.** Search for a fictional task with no matches. Choose
**Build with AI** and check that the goal is editable and generation
has not started. At 960 × 660, open a template, reach all setup controls with
the keyboard and check that the action buttons stay visible. Hide the minimap,
reopen the workflow and show the minimap again.

**Run files.** In a disposable step folder, create `summary.json` and print
`Output: summary.json` on a line of its own. During the run also make a
clipboard screenshot, a queue file, scratch patches and a bare Git clone.
Only the JSON should appear. Verify its preview and the bytes of **Save a copy**.
Repeat with an explicitly returned PNG and patch. With many files, **Show all
outputs** must still omit every incidental file. An unrelated file by itself
should leave Timing next to the report. Try an older named deliverable too.

**Reports and timing.** Try a Command report with two review links, one confirmed
and one awaiting verification. Even on a successful run, the next action for
the second stays visible. Compare the full report, copy and export with stdout.
Follow overlapping steps, a retry, an approval and a skipped branch using the
keyboard. Check the durations, links and scrolling in **Timing**.

**Settings and automation.** At 960 × 660 and desktop width, try light, dark
and reduced motion. Search for a profile, a missing CLI and a new install.
Check setup, plan navigation and the speed selector without changing global
CLI settings. Check both New actions below the tabs. Resize the page. Ordinary
cards should align and each Risks disclosure should follow its own schedule.
Test a saved override, reset, a changed required choice and a watcher PR value.

**Change reports.** Follow [Motif](scheduling.md#motif-change-reports). Check
a manual and an hourly report, one change, an unchanged run, revoked access,
and sleep then resume with both missed-run policies. With a test CLI, choose
one summary per day and confirm another change only produces a local report.

**Build with AI.** In Simple and Advanced, choose it on Home with an empty text. **Help me describe
it** is open. Take an idea, add and remove a sentence, and check that **When does it start?** follows
the words until you choose one yourself. Write “every Tuesday at 7:30” and the same in another
language. Use the draft, choose **Set up the start** and check the filled-in schedule. Nothing may
start before it is saved. Without an installed AI, the footer leads to the choice of an AI.

**Local generation.** Generate a workflow from a one-line goal with each CLI and the
repository selected. At 960 × 600, confirm **Proposed steps** starts expanded and
**Accept & edit** stays visible while the proposal scrolls. Open **Exact draft
(JSON)**, then accept the draft and open it on the canvas. Use
**Refine → Preview changes** to add an approval. Check that focus moves to the
proposal heading and the apply button stays visible while the details scroll.
Open **Exact changes (JSON)**, focus **Proposal details**, and scroll through
the JSON with the keyboard. Choose **Edit request** and confirm the instructions
are still there and focused. Preview again, apply, and confirm the new step is
on the canvas before running.

**Readable runs and feedback (v0.2.0).** Use the built-in **Implement a Task** template on
the disposable repository with a local bare remote. While the run tests, open its
implementation step and send feedback ("Keep the old function name as an alias").
Check that the step card says what it is doing while it runs, that the feedback reads
_Waiting_, then _Being checked_, then _Being addressed_ or _Already satisfied_, that a
correction reruns the tests before the push, and that the push happens once. Send
feedback after the push started and check that it reads _Arrived after publishing_.
Quit Orchevia during a feedback check, reopen it, and check that the run failed, the
feedback reads _Not processed_, and **Go on from this step** carries it over.

**MCP server check (v0.2.0).** In **Settings → Apps**, **Check this app** on a working server
lists its tools; on a server whose command is wrong it fails at _Program found_ or
_Starts and completes the MCP handshake_ with the server's error output. Check that
no MCP process is left afterwards (`ps -ef | grep <server>`).

**Approvals.** Run a workflow with an approval step. The run pauses; approve once
and reject once. Approving continues the run, rejecting fails it, and both show in
the run’s **Timing** view.

**New CLI profiles (v0.3.0).** For Muse Code (`muse`), Antigravity (`agy`), Gemini
CLI (`gemini`), and OpenCode (`opencode`), record the installed version and run
**Settings → AI agents → Check setup** after signing in. Test an Agent step with a blank model
field and then with a model your CLI lists. For a built-in review loop, choose
one of these CLIs as the implementer and confirm that the generated workflow uses
a fresh invocation with the review handoff. The automated canary covers Claude
Code and Codex, and the new adapters have offline argument-contract tests.

**Connection recipes (v0.3.0).** Follow the [provider setup](./integrations.md#connection-recipes)
and choose **Check this app** for each installed recipe. Confirm Slack shows the
bot credential's presence without displaying its value. Use an authorized read
operation to verify the contents and permissions of each service you connect.

**Automation.** Enable a schedule due in two minutes and a watcher on the
repository, turn on background mode and close the window. Both start a run on
time. Watch a folder, copy a file into it and expect one run after two checks. On
GNOME without the AppIndicator extension, confirm the documented no-tray behaviour.

**Restart recovery.** Start a long Command step (`sleep 120`), request Quit
from the tray and cancel the confirmation. Check that the run continues.
Request Quit again, confirm and relaunch. The run is marked failed with
"Orchevia closed while this run was in progress". A run paused at an
approval is still waiting.

**MCP and process cleanup.** Run an Agent node whose CLI starts an MCP server (for
example through `npx`) and cancel it (a run that waits for you, or that works for
more than two minutes, asks first); then let a node time out; then quit the app
during a run. Each time, `ps ax | grep -E 'claude|codex|npx|node'` shows nothing
left from that run.

**MCP setups and templates (v0.3.1).** In **Settings → Apps → + Add an app**, set up
Fetch web pages (no account), save it and choose **Check this app**: it starts and
lists `fetch`. In **Templates → Summarize a Web Page**, confirm that no app
is preselected. Check Fetch, choose it for **Fetch the page** and choose a
planning profile. Create the workflow and run it with a public changelog URL.
The brief should cite the page. With your own accounts, repeat the
check for Google Workspace (the first tool call opens Google sign-in) and Slack, then
run **Slack Channel Digest** on a channel the token can read.

**n8n import and export (v0.3.1).** Export **Ticket to Draft PR** as n8n JSON, paste it
onto an empty canvas in a local n8n, and check that the nodes, the If branches and the
error output of **Run tests** are connected. Export a small n8n workflow (Manual
Trigger → Execute Command → If) and import it through **Import / Export**: it opens as
Start → Command → Condition with its report, and a run stops at the command. Choose **Use this
command** in that step: the next run succeeds. With a local n8n, get an execution of that workflow
from its API (`GET /api/v1/executions/<number>?includeData=true`), add it in the report and choose
**Compare with n8n**: the condition is **Same**, and the command is **Not tested**.

**Playbook detection (v0.3.1).** In **Playbooks**, choose a Node project with a lock
file and **Detect commands**: test, lint and build use its package manager. Repeat in
a Rust or Go repository and in a folder with a Makefile. **Save playbook**, then
generate a workflow there and check that **Included project memory** lists the
commands. Run an OpenCode step in a repository and check that it edits that
repository (its `PWD` matches the step's folder).

**Settings, shortcuts and shared workflows (v0.6.1).** Open **Settings → General →
Guide**: the repository page opens in your browser. Walk every Settings tab and check
that each shows the Settings header with its tabs under it, that Apps, the AI CLI
cards and Tools & folders show logos, and that a Popular apps tile opens a filled-in
server form. Press Ctrl/⌘ + 2, Ctrl/⌘ + , and ? outside a text field. Paste a workflow
naming a helper you do not have (for example `"profileName": "Claude Code — Analyst"`)
into **Edit as JSON** and save: it offers to create the helper, and the workflow saves
either way.

**Navigation and run forms (v0.8.0).** Open **Run options…** and **Rehearse** for a
workflow with no inputs. Check its name in the heading. Switch modes and
repeat with a long name and enough inputs to scroll. The title and buttons
stay in view. Delete a saved template partway down the library and again
at the bottom. The page should move only as far as a shorter list requires.
Check that titles enter together with the page and that reduced motion
disables both effects.

**AI profiles and generation (v0.8.0).** Try two Codex installations with
different models. Choose **Look again**, check the chosen version, then pin the
older path. Recheck after changing accounts. Compare Claude and Codex effort
lists and command previews. Verify that choosing CLI default omits the flag.
Reopen a saved profile with an unavailable level and confirm it stays visible.

Draft a workflow that reads an old export and checks for a different CLI.
Switch helpers and verify the warning updates. Test first-agent failure with
no recovery, with a safe recovery and with a route to publishing. Preview
must never run any of those steps. Simulate a silent six-minute wait and
cancel from the footer at 960 × 600. Retry and compare attempt timings.

**Dialog layout (v0.7.6).** At 960 × 600 and at desktop width, switch through
all seven Settings tabs. Scroll each page and check the gap between its heading
and content. On a scrolled **AI agents** page, edit a profile. The dimmed
backdrop should cover the sidebar and header too. Scroll to both ends, then
keep scrolling over the fields and backdrop. Only the fields should move.
Tab to the final field and back to **Close**. Clear the name and save. Check
that the error, **Save AI** and **Cancel** stay in view. Press Escape: the
app asks before it drops the change. Choose **Leave** and check that focus and
scroll position return to the original profile.

Open **Build with AI**, expand **More options**, show the inputs and scroll.
The title, close button and **Build it** should stay in view. Repeat with a
schedule, an MCP setup, a template and **Start run**. In a Codex profile,
choose `gpt-6.3-astra`, save, reopen and check the model. Repeat with a custom
model name.

**The same job on four AIs.** With Claude Code, Codex, Gemini CLI and a
preset selected, compare their Planners under **Your setup**. Run setup twice
and check that each tool still has one Planner. Open **AI agents** and add
the missing profiles for all tools. Check that each of the 11 roles is
available on all four tools, including text-only presets. In Playbooks select
a Planner, then check the selection on a new template. Changing the helper
for one step should leave the default and older workflows unchanged.

**Known models at minimum window width.** Open **Settings → AI agents → Known models**
and narrow the window to 960 px. Each **Add** button fits on one line beside its
input. Tab to a model input, type a model name, then Tab to **Add** and press Enter.
The name appears as a suggestion for that CLI.

**In-place updates.** Install the previous release, open it, and update:

- AppImage and macOS (0.1.24 or later, from a release built with the update
  signing secret): **Settings → General → Updates → Check now**, then **Install and
  restart**. Check the AppImage and both macOS builds with a signed previous
  release. Confirm the prompt, the guard while a workflow is running, and the
  restart on the new version. The release's `latest.json` lists the AppImage and
  both macOS bundles.
- A release built without the signing secret has no `latest.json`: **Install and
  restart** is not offered, and the download steps show instead.
- Windows (from 1.2.0 to a later release, both with the update signing secret): the same as
  for the AppImage. The release has `latest-windows.json`. Orchevia closes, a small window of
  the installer shows its progress, and the new version opens by itself, also with background
  mode on. Then check **Installed apps**: Orchevia is there once.
- `.deb`: `sudo apt update && sudo apt upgrade` from the signed apt repository. The release
  tests this with a repository of its own.
  First check that the release's Pages run passed and that
  `https://iazaran.github.io/orchevia/apt/dists/stable/main/binary-amd64/Packages`
  lists the new version: a failed Pages run leaves apt on the previous one.

Confirm that workflows, runs and settings are still there, then approve a run
that was waiting before the update.

## Running the automated checks locally

```bash
# Process-tree cleanup tests, as the Desktop macOS job runs them
cargo test -p orchevia-core --lib -- process::tests:: mcp::tests:: \
  tools::tests::noisy_login_shell tools::tests::hung_login_shell \
  engine::integration_tests::cancel engine::integration_tests::timeout_

# Linux launch check (needs Xvfb and xwininfo; uses an empty home folder and its own display)
pnpm tauri build --bundles deb,appimage
bash scripts/verify-linux-app.sh target/release/bundle

# Install, remove, update and go back on clean systems (needs Docker or Podman)
# "latest" is the newest release before this version that has its files
bash scripts/verify-linux-install.sh target/release/bundle latest

# macOS signature and launch check
bash scripts/verify-macos-app.sh target/aarch64-apple-darwin/release/bundle --launch
# The same, then every page, a run and an approval, with a picture of each step
bash scripts/verify-macos-app.sh target/aarch64-apple-darwin/release/bundle --use pictures

# CLI canary against installed copies with temporary homes and no credentials.
# Codex needs a free loopback port for the test provider's HTTP 401 response.
ORCHEVIA_CANARY_CLAUDE=$(command -v claude) ORCHEVIA_CANARY_CODEX=$(command -v codex) \
  cargo test -p orchevia-core --lib cli_canary -- --ignored --nocapture
```

The launch checks never touch an existing install's data. The macOS check needs no
other Orchevia running, since the app allows one copy per user.
