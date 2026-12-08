<div align="center">

<img src="./docs/favicon.png" alt="Orchevia logo: orbit-and-nodes mark on a blue-violet gradient" width="96" height="96" />

# Orchevia

**Your AI agents, one reviewable workflow — on your machine.**

[![CI](https://github.com/iazaran/orchevia/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/iazaran/orchevia/actions/workflows/ci.yml)
[![Latest release](https://img.shields.io/github/v/release/iazaran/orchevia?sort=semver&color=6ea8fe)](https://github.com/iazaran/orchevia/releases/latest)
[![Downloads](https://img.shields.io/github/downloads/iazaran/orchevia/total?color=34d399)](https://github.com/iazaran/orchevia/releases)
[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue)](./LICENSE)
![Platforms: macOS and Linux](https://img.shields.io/badge/platforms-macOS%20%7C%20Linux-lightgrey)
[![Built with Tauri 2](https://img.shields.io/badge/built%20with-Tauri%202%20%C2%B7%20Rust%20%C2%B7%20React-24c8db)](./docs/architecture.md)
[![GitHub stars](https://img.shields.io/github/stars/iazaran/orchevia?style=flat&color=fbbf24)](https://github.com/iazaran/orchevia/stargazers)

[**Download**](#download) · [Website](https://iazaran.github.io/orchevia/) ·
[Getting started](./docs/getting-started.md) · [Docs](./docs/architecture.md) ·
[Changelog](./CHANGELOG.md) · [Report an issue](https://github.com/iazaran/orchevia/issues/new/choose)

<img src="./docs/images/run-on-canvas.webp" alt="A finished Ticket to Draft PR run on the canvas: Jira ticket, branch, implementation, tests, fast and deep reviews in parallel, a fix loop, human review, commit, push and draft PR. The side panel shows the deep review's P1 finding and the clean second round." width="100%" />

</div>

Orchevia is a free desktop app that runs the AI you already use (**Claude Code, Codex,
Gemini CLI, GitHub Copilot CLI, Cursor CLI, OpenCode, Ollama** and 25 more) as a
visual workflow on your computer. Tell it what you do (developer, YouTuber, travel
agent, coach, shop owner) and it sets up your AI and the workflows that fit. A run
plans the work, pauses for your approval, has a second agent check the first, and
opens with a short result and a table.

**Free and open source · no account · no API keys · your work stays on your computer.**

## Download

Pick the installer for your machine from the **[latest release](https://github.com/iazaran/orchevia/releases/latest)**:

| Platform              | Installer                                                                                                                                                                                                |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| macOS · Apple Silicon | [Orchevia-macos-arm64.dmg](https://github.com/iazaran/orchevia/releases/latest/download/Orchevia-macos-arm64.dmg)                                                                                        |
| macOS · Intel         | [Orchevia-macos-x86_64.dmg](https://github.com/iazaran/orchevia/releases/latest/download/Orchevia-macos-x86_64.dmg)                                                                                      |
| Linux · x86_64        | [AppImage](https://github.com/iazaran/orchevia/releases/latest/download/Orchevia-linux-x86_64.AppImage) · [.deb](https://github.com/iazaran/orchevia/releases/latest/download/Orchevia-linux-x86_64.deb) |

**Debian and Ubuntu:** install from the signed apt repository instead, and
`sudo apt upgrade` keeps Orchevia up to date:

```bash
curl -fsSL https://iazaran.github.io/orchevia/apt/orchevia-archive-keyring.gpg \
  | sudo tee /usr/share/keyrings/orchevia-archive-keyring.gpg > /dev/null
echo "deb [arch=amd64 signed-by=/usr/share/keyrings/orchevia-archive-keyring.gpg]" \
  "https://iazaran.github.io/orchevia/apt stable main" \
  | sudo tee /etc/apt/sources.list.d/orchevia.list
sudo apt update && sudo apt install orchevia
```

| Checksums | [SHA256SUMS](https://github.com/iazaran/orchevia/releases/latest/download/SHA256SUMS) |

<details>
<summary><strong>Install steps and checksum verification</strong></summary>

Download your installer and `SHA256SUMS` into the same folder, keep the published file
names, and check for an `OK` line:

```bash
# Linux
sha256sum -c SHA256SUMS --ignore-missing
# macOS
shasum -a 256 -c SHA256SUMS --ignore-missing
```

- **macOS:** open the DMG and drag Orchevia to Applications. Builds are not notarized
  yet, so macOS blocks the first launch with a warning that it cannot verify Orchevia.
  Close the warning, then choose **Open Anyway** in **System Settings → Privacy &
  Security** (**System Preferences → Security & Privacy** on macOS 12 and earlier), or
  run `xattr -dr com.apple.quarantine /Applications/Orchevia.app`. If an older copy says it
  "is damaged", that was a signing bug fixed in v0.1.21: install the latest DMG, or run
  the same command.
- **Linux (.deb):** `sudo apt install ./Orchevia-linux-x86_64.deb`
- **Linux (AppImage):** `chmod +x Orchevia-linux-x86_64.AppImage`, then run it.

Orchevia tells you when a new version is ready (a banner, an Inbox entry and the
installer link under **Settings → General → Updates**, where you can also turn the check
off). From v0.1.24, AppImage and macOS copies can choose **Install and restart** there:
Orchevia downloads the signed update, checks its signature and restarts. With the apt
repository run `sudo apt update && sudo apt upgrade`; otherwise install the new file
over the old one. Your workflows and history are kept.

</details>

## Your first workflow

1. Install Orchevia. Setup opens on first launch: say what you do, pick the AI you
   subscribe to (it shows how to install its CLI if you need it), and choose the
   ready-made workflows to add. You can open it again from **Settings → General**.
2. Open a workflow, choose **Run**, fill in the short form, and read the result in
   **Runs**. **Templates → First Workflow** needs no account, repository or agent if
   you want to try the routing first.
3. For a code change, run **Settings → AI agents → Check setup** on a profile, start
   from **Implement a Task**, choose your repository, and supply your real test command.

[First-run guide](./docs/getting-started.md) · [Agent setup](./docs/agents.md#supported-clis) ·
[MCP setups](./docs/integrations.md#connection-recipes) · [Import and export](./docs/integrations.md#n8n-import-and-export)

If Orchevia is useful to you, [star the repository on GitHub](https://github.com/iazaran/orchevia).

## What's new

**New in 0.6.1:** **a clearer Settings**: General opens on your version and updates,
AI agents holds what your agents may do, and apps and local tools each have a page ·
**apps with their logos**, and popular apps one click away · **paste any workflow**:
when it names an AI helper you do not have, Orchevia offers to create it ·
**keyboard shortcuts**: Ctrl/⌘ + 1–5 for the main pages, Ctrl/⌘ + , for Settings, ?
for the list · a **What's new** card on Home after each update · setup recommends
creating your AI helpers when you pick no workflow.

**In 0.6.0:** setup made for your work · short results with tables · seven everyday
templates · six more AI CLIs and nineteen more MCP setups. **In 0.5:** memory between
runs · questions an AI step asks before it starts · files of any type.
[Changelog](./CHANGELOG.md)

<img src="./docs/images/settings-apps.webp" alt="Settings → Apps (MCP): four saved MCP servers (GitHub, Google Workspace, Jira &amp; Confluence, Slack) with their brand logos and commands, then Popular apps tiles such as Notion, Microsoft 365, Linear, Figma and Stripe, and a link to all 74 setups." width="100%" />

## Why Orchevia

- **Set up for your work.** Pick what you do, or let Orchevia look at your local AI
  CLI history if you want, and setup creates AI profiles for the subscription you have,
  adds ready-made workflows for your job and explains what a CLI is when you need one.
- **Bring your own tools.** Sign in through the CLIs you already use. Orchevia needs
  no account and keeps workflows and run history in local SQLite.
- **Connect your stack.** 74 ready-made MCP setups — Google Workspace, Microsoft 365,
  Slack, Notion, Jira, GitHub, Trello, ClickUp, Attio, Square, Strava, flights, weather
  and more — with sign-in steps and a check that Orchevia can see your credentials,
  which never enter the app.
- **Approve, answer and give feedback.** Pause at an Approval step, answer the
  questions an AI step asks before it starts, one at a time, or give a running step
  feedback before a push or PR comment.
- **Beyond code.** Templates for content, research, media and data work run in their
  own workspace folder, read the files you pick (Word, PDF, Excel, video and more),
  and each run shows the documents, images, audio and video it made, with previews.
- **A profile for every kind of work.** Maker, Writer, Researcher, Analyst, Designer,
  Planner and reviewers are named for the work, not for code, and any step can use
  any of them.
- **Continue work across runs.** A memory hands each AI step what earlier runs did
  (inputs, results, files, links), within a budget, and folds older runs into an
  editable summary when it grows. [How memory works](./docs/run-memory.md)
- **Reuse and share.** Templates, Playbooks that detect your repository's commands, and
  workflow import and export as portable JSON.

<img src="./docs/images/home.webp" alt="Orchevia's Home: a box asking what you want done with example goals, Get set up at 2 of 3, last-7-days stats (10 runs, 88% success, 1h 57m run time, USD 16.13 estimated cost this month), a Ticket to Draft PR run in progress under Running now, and a Blog Post from a Brief run waiting for review under Needs you." width="100%" />

<img src="./docs/images/run-files.webp" alt="A finished Product Launch Kit run in Runs: the Files panel lists landing-page.md, ads.csv, social-posts.md, launch-email.md and positioning.md made in the workflow's folder, above the run timeline." width="100%" />

## See it in action

<table>
<tr>
<td width="50%" valign="top">

**Edit on a canvas.** Every node has an inspector: agent profile, prompt with
`{{variables}}`, required tools, session reuse, timeouts and loop bounds. Simple JSON
stays in sync, in an editor that colors it and points at mistakes.

<img src="./docs/images/editor-inspector.webp" alt="The workflow editor showing the Ticket to Draft PR graph with the Implement agent step selected; the inspector shows its label, agent profile (Claude Code — Maker), prompt, required tools (Edit, Write), session group and turn limit." />

</td>
<td width="50%" valign="top">

**Read every run.** A full-width progress bar, then each step: what it is for, what it
is doing now and what it changed. A timeline shows parallel steps on one time axis;
raw output and CLI usage stay one click away.

<img src="./docs/images/run-timeline.webp" alt="The Runs view: a succeeded Ticket to Draft PR run for WEB-482 that continues the Epic WEB-470 memory, with its cost on your plans, its API value, a full progress bar with one skipped step, the draft PR #318 report, and the start of a timeline where the fast and deep reviews run in parallel." />

</td>
</tr>
<tr>
<td width="50%" valign="top">

**Know what it used.** Agent attempts, tokens and tool calls per workflow, profile and
model. CLI-reported dollar estimates stay separate from what you actually pay.

<img src="./docs/images/usage.webp" alt="Settings → Usage &amp; costs for the last 30 days: 21 workflow runs, 67 agent attempts, about USD 50.80 estimated on the entered plans, USD 17.81 API value, a cost-by-provider table for Claude Code, Codex and Gemini CLI, and the top of the daily agent-attempts chart." />

</td>
<td width="50%" valign="top">

**Profiles per role.** Planning, implementation, fast and deep review: each with its own
CLI, model, effort and permission level. Missing CLIs show their install command.

<img src="./docs/images/agents.webp" alt="Settings → AI agents: six agent profiles named for the work (Claude Code — Maker, Planner, Researcher and Writer; Codex — Thorough reviewer; Gemini CLI — Quick reviewer), each marked available with its model, effort, timeout and permissions." />

</td>
</tr>
<tr>
<td width="50%" valign="top">

**Connect tools in one form.** Pick one of 74 MCP setups: it fills in the command, shows
how to sign in, writes the `export` lines for your shell and lists the tools to call.

<img src="./docs/images/mcp-setups.webp" alt="The Add an MCP server picker: a search box, category filters (Work &amp; docs, Business &amp; sales, Code &amp; tickets, Apps &amp; releases and more) and brand-logo tiles for Google Workspace, Microsoft 365, Slack, Notion, MarkItDown, Pandoc, Todoist, monday.com and Zapier, with sign-in and read-only badges." />

</td>
<td width="50%" valign="top">

**Start from a template.** Thirty-one templates for code, content, research, media and
data, searchable by kind. Each runs as shipped; change any step on the canvas.

<img src="./docs/images/templates.webp" alt="The Templates page: 31 built-in templates with filters by kind of work, and Software cards such as Implement a Task, Review Pull Request, Investigate Bug and Ticket to Draft PR, each with its steps, what it asks for, and Use template and Export JSON buttons." />

</td>
</tr>
</table>

## Generate a workflow from a goal

<img align="right" width="380" src="./docs/images/generate-dialog.webp" alt="The Generate workflow dialog: a goal describing a ticket-to-PR flow, Claude Code — Planner as the drafter, a repository directory, and a preview with 15 steps, 5 risks, one setup item, two compiler notes and the first proposed steps." />

1. Open **Workflows → ✦ Generate**, choose **Who drafts it** (an AI profile, or the AI CLI you
   use), and optionally point it at
   a repository so the draft uses your real paths and conventions. The AI is asked to
   inspect it without changing anything, but it runs with that profile's permissions.
2. Write the goal like a short spec. Name the agents, the commands that prove the change
   works, where you want to approve, and which writes are allowed:

   > Read Jira ticket {{input.ticket}} and plan it with Claude, then pause for my
   > approval. Implement it on branch {{input.branch}}, run pnpm test, and have Claude
   > and Codex review the diff in parallel. Fix P0/P1 findings (at most twice), then open
   > a draft PR.

3. Review the preview: steps, risk categories, setup items (such as picking the Jira MCP
   server) and every compiler repair. **Ask AI to fix** sends blocking problems back for
   another round.
4. **Accept & edit** opens it on the canvas. Run it with **Dry run** fixtures first if you
   want to test the routing without executing anything.

Generation prefers native Agent, Git, GitHub, Ticket, MCP, Condition and Approval nodes;
Command nodes cover your own tools. Explicit instructions such as "CLI only" win.
**✦ Assist** improves or rearranges an existing workflow through the same reviewed preview.

<br clear="all" />

## What you get

- **Visual workflow canvas.** Start, Command, Human Approval, AI Agent, Condition, Git,
  GitHub, Ticket (Jira or Shortcut via MCP), MCP Tool and End nodes; validation badges, run overlays,
  dependency-aware layout, and Simple/Advanced JSON.
- **Real control flow.** Constrained conditions (no scripting), parallel branches with
  joins, failure edges, bounded retries with backoff, guarded review/fix loops, per-node
  timeouts and typed workflow inputs.
- **Agent profiles.** Model, working directory and setup checks per profile for Claude
  Code, Codex, Gemini CLI, Google Antigravity CLI, OpenCode and Muse Code, plus
  one-click Custom CLI setups for twenty-six more, including GitHub Copilot CLI, Cursor
  CLI, Qwen Code, Amp, Aider, Goose, Kiro CLI, Ollama, Auggie, Cline, Junie, Rovo Dev,
  Qoder, Kilo, Continue, Letta Code, Pi, Hermes, Devin and OpenClaw. + New profile
  offers the CLIs found on this computer. Claude Code
  and Codex also support managed sessions and structured run activity.
  [Supported CLI capabilities](./docs/agents.md#supported-clis)
- **Short results first.** A run's last AI step ends its reply with a short result: the
  outcome in bold, what matters in a few points and a table when it compares or lists
  things. Runs shows it at the top; the full reply is one click away.
- **Readable runs.** Step cards built from what the CLI reported: files changed, test
  results from the runner's own exit code and summary, failed commands, the agent's
  task list and what it is doing now. Text the agent wrote about itself is labelled as
  its words. **Review rounds** shows fixed, still-open, new and reintroduced
  findings with severity changes.
- **Questions before a step starts.** Turn on **Ask me questions before starting** and
  an AI step can stop to ask what only you can decide (audience, scope, tone). Runs
  shows the questions one at a time with their choices; you pick, type or leave one to
  the AI, review and send, and the step continues with your answers, for up to the
  rounds you allow. [How questions work](./docs/execution.md#questions-from-an-ai-step-v053)
- **Feedback during a run.** Write a note on any step while the run is going. Before
  the run publishes, hits an approval or finishes, the step checks it against its work;
  if a change is needed it reruns with your note, and the steps that use its work
  rerun after it. Feedback that arrives after publishing is recorded, never applied.
- **Integrations.** Safe Git operations (dirty or lossy states refused), GitHub through
  your own `gh` (draft PRs, waiting for CI, Actions runs with their artifacts, issues as
  tickets, comments), and 74 ready-made MCP setups for Jira, Shortcut,
  Slack, Google Workspace, Microsoft 365, Notion, GitHub, Linear, Sentry, Firebase,
  Netlify, Vercel, Lovable, mobile devices, Maestro, Canva, Hugging Face, Replicate,
  MarkItDown, Zapier, Airtable, Miro, Perplexity, PostHog, Grafana, Obsidian, ClickUp,
  Trello, Calendly, Granola, Fireflies, Excel, Attio, Pipedrive, Klaviyo, Google
  Analytics, Square, Xero, Kiwi.com flights, Airbnb search, Open-Meteo, Strava,
  YouTube transcripts, DuckDuckGo, Apify, web research, docs and data tools, with **Check server**
  to test one before a workflow depends on it. Steps that push, open pull requests,
  comment, deploy or upload to an app store are marked as publishing.
- **Import and export.** Workflows and templates as portable JSON with no secrets
  inside, and n8n workflow JSON both ways, with notes on what changed.
- **Local automation.** Durable schedules, PR review and feedback watchers with bot-loop
  guards, a notification inbox, and opt-in background mode. Schedules that write need a
  per-schedule trust opt-in.
- **Templates and Playbooks.** Thirty-one built-in templates for code, business and
  daily work, content, research, media and data (three use MCP), searchable by kind, versioned JSON import
  and export, and per-repository test, lint and build commands, conventions
  and reviewer choices that **Detect commands** fills from package.json, Cargo.toml,
  Makefile, go.mod, pyproject.toml and more.
- **Memory between runs.** Named, local memories that runs continue: each AI step
  reads the summary, the newest runs in full and older ones in a line, within a
  character budget; finished runs add their notes (tokens scrubbed), and a summarizer
  profile can compact older runs automatically. Edit or delete any of it on the
  Memory page.
- **Run controls.** Dry runs with fixtures, agent-attempt budgets, an optional guard on
  CLI-reported spend, and recovery of failed runs from their original inputs.

## Workflow recipes

| Start with                    | Typical sequence                                                | What you configure                                                                   |
| ----------------------------- | --------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| A change you want to make     | Plan → Approve → Implement → Test → Review                      | Repository, agent profiles, real test command                                        |
| A tracked ticket              | Read Ticket → Plan → Approve → Implement → Test → Draft PR      | Jira or Shortcut MCP (or a GitHub issue), `git`/`gh`, profiles, explicit write steps |
| A change that must pass CI    | Implement → Push → Wait for CI → on failure, fix and push again | Authenticated `gh`, a pushed branch or PR, a bounded loop                            |
| A build or release in Actions | Approve → Run an Actions workflow → Download its artifacts      | A `workflow_dispatch` workflow, an artifacts folder                                  |
| An existing PR                | Read PR → Independent reviews → Summarize → Human decision      | Authenticated `gh`, PR input, reviewer profiles                                      |
| A nightly sweep               | Schedule or watcher → Review → Inbox notification               | Trusted schedule, read-only scope, reviewer profiles                                 |
| A page, docs or a channel     | MCP tool (Fetch, AWS Knowledge, Slack) → Brief                  | The MCP setup, a planning profile                                                    |
| A blog post or launch         | Outline → Draft → Fact-check loop → Approve → Social posts      | A topic and notes; files land in the workspace                                       |
| A research question           | Research with sources → Second agent checks every source        | Agent web search allowed                                                             |
| Images or a video             | Prompts → Approve → Images · or FFmpeg cuts → Captions          | Codex for images (ChatGPT plan), FFmpeg for video                                    |
| A trip, a week, a customer    | Research → Plan with tables · or one step that drafts replies   | Destination, notes or messages; files land in the workspace                          |

Keep commits, pushes, comments and PR creation explicit in the graph. A review or a
passing test never merges anything unless you add that write step.

## Choose the right node

| Work                                              | Node                       | Configuration                        |
| ------------------------------------------------- | -------------------------- | ------------------------------------ |
| Implement, plan, or review code                   | AI Agent                   | Profile, prompt, repository, timeout |
| Inspect a repository or manage branches/worktrees | Git                        | Supported operation and repository   |
| Inspect a PR, create a draft PR, or add a comment | GitHub                     | Operation through authenticated `gh` |
| Wait for CI, run an Actions workflow, read issues | GitHub                     | Operation through authenticated `gh` |
| Read a Jira issue or a Shortcut story             | Ticket                     | Enabled MCP server and ticket key    |
| Call another integration operation                | MCP Tool                   | Discovered tool and JSON arguments   |
| Run tests, Docker, or unsupported CLI operations  | Command                    | Executable and separate arguments    |
| Choose a path or pause for a decision             | Condition / Human Approval | Condition or approval message        |

More: [execution semantics](docs/execution.md), [agent profiles and permissions](docs/agents.md),
[memory between runs](docs/run-memory.md), [scheduling](docs/scheduling.md),
[workflow costs](docs/workflow-costs.md) and the [workflow schema](docs/workflow-schema.md).

## Safety model

- **Explicit execution.** Opening, importing or previewing a workflow never runs it.
  Executables and arguments are passed separately; a shell runs only when a Command node
  asks for one.
- **Permissions you can read.** Profiles pass permission flags only on the command line;
  Orchevia never edits your Claude Code or Codex settings. Tools that Claude Code refuses
  fail the step instead of passing silently.
- **Untrusted input stays data.** Ticket text, PR content, imported workflows and AI
  output are treated as untrusted. Imports refuse files that contain credential-like
  fields.
- **Your machine, your permissions.** Steps run with your user permissions and are not
  sandboxed. Cancel and timeouts stop the step's process group on Linux and macOS.

Details: [security model](./docs/security.md) and [SECURITY.md](./SECURITY.md).

## Current limits

- **Beta:** Linux x86_64 and macOS (Apple Silicon and Intel). Windows is not supported
  yet. macOS builds are ad-hoc signed but not notarized, so the first launch needs
  **Open Anyway**.
- **Tools and sign-in:** install and authenticate CLIs yourself. Orchevia reads only
  `PATH` from your login shell; Jira and other MCP servers may need credentials in the
  environment the app was started from.
- **Local scheduling:** the app must be running. Background mode keeps it running when
  the window closes (with a tray icon where the desktop shows one); there is no cloud
  worker.
- **Refusal detection:** Codex reports no refusal events, and neither do Claude profiles
  whose extra arguments force text output (`--output-format`), so refused tools in
  those steps are not detected.

## Build from source

```bash
git clone https://github.com/iazaran/orchevia.git
cd orchevia
pnpm install
pnpm tauri dev   # the desktop app; `pnpm dev` is a browser demo with a mock backend
```

You need Node.js 24+, pnpm 10+, Rust stable, and the platform dependencies in
[the development guide](./docs/development.md). The project is split into `src/`
(React UI behind a typed `Backend` interface), `src-tauri/` (thin desktop commands) and
`crates/core/` (workflow model, validation, DAG engine, SQLite, scheduler, CLI adapters
and the generation compiler). Run the same checks as CI before opening a PR:

```bash
pnpm check
cargo test -p orchevia-core
cargo clippy -p orchevia-core --all-targets -- -D warnings
cargo fmt --check
cargo check -p orchevia
```

## Contributing and support

Contributions are welcome: workflow recipes, clearer setup guidance, accessibility
improvements, bug reports with a redacted log, or code. Start with
[CONTRIBUTING.md](./CONTRIBUTING.md), the [Code of Conduct](./CODE_OF_CONDUCT.md) and the
[roadmap](./ROADMAP.md). Questions go through [SUPPORT.md](./SUPPORT.md); please report
vulnerabilities privately as described in [SECURITY.md](./SECURITY.md).

If Orchevia saves you a few terminal round-trips, a ⭐ helps other developers find it.

## License

Apache-2.0 — see [LICENSE](./LICENSE). App and tool logos come from
[Simple Icons](https://simpleicons.org/) (CC0); they name each service and imply no
endorsement. Trademarks belong to their owners.
