<div align="center">

<img src="./docs/favicon.png" alt="Orchevia logo: orbit-and-nodes mark on a blue-violet gradient" width="96" height="96" />

# Orchevia

**Your AI agents, one reviewable workflow — on your machine.**

[![CI](https://github.com/iazaran/orchevia/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/iazaran/orchevia/actions/workflows/ci.yml)
[![Latest release](https://img.shields.io/github/v/release/iazaran/orchevia?sort=semver&color=6ea8fe)](https://github.com/iazaran/orchevia/releases/latest)
[![Downloads](https://img.shields.io/github/downloads/iazaran/orchevia/total?color=34d399)](https://github.com/iazaran/orchevia/releases)
[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue)](./LICENSE)
![Platforms: macOS, Linux and a Windows preview](https://img.shields.io/badge/platforms-macOS%20%7C%20Linux%20%7C%20Windows%20preview-lightgrey)
[![Built with Tauri 2](https://img.shields.io/badge/built%20with-Tauri%202%20%C2%B7%20Rust%20%C2%B7%20React-24c8db)](./docs/architecture.md)
[![GitHub stars](https://img.shields.io/github/stars/iazaran/orchevia?style=flat&color=fbbf24)](https://github.com/iazaran/orchevia/stargazers)

[**Download**](#download) · [Open Orchevia Web](https://orchevia.dev/app) ·
[Getting started](./docs/getting-started.md) · [Docs](./docs/architecture.md) ·
[Changelog](./CHANGELOG.md) · [Report an issue](https://github.com/iazaran/orchevia/issues/new/choose)

<img src="./docs/images/run-on-canvas.webp" alt="Ticket to Draft PR on the canvas. The Deep review step shows a discount bug and the follow-up review confirming the fix." width="100%" />

</div>

Orchevia is a free desktop app that runs the AI you already use (**Claude Code, Codex,
Gemini CLI, GitHub Copilot CLI, Cursor CLI, OpenCode, Ollama** and 29 more) as a
visual workflow on your computer. Tell it what you do (developer, YouTuber, travel
agent, coach, shop owner) and it sets up your AI and the workflows that fit. A run
plans the work, pauses for your approval, has a second agent check the first, and
opens with a short result and a table.

**Orchevia Desktop and Orchevia Web are free.** The desktop app is open source,
runs locally without an account and sends no telemetry. Your AI providers and
connected apps may charge for their own services. Try the first workflow below
without an AI account.

## Take your work with you

Start a workflow before you leave your desk. On your phone, follow each step,
check the result and approve the next action. You can also open your workspace
from another computer.

1. Install **Orchevia Desktop 1.1.0** or newer. Open **Settings → General →
   Connected devices**, sign in with Google, scan the QR code with your phone and
   compare the numbers.
2. Choose what each device may do: **View only**, **Run and approve** or
   **Full control**. A new device waits until you approve it on the computer. Turn on
   alerts on the phone to know when a run needs you.
3. Keep the computer **awake and online with Orchevia running**. Open
   [orchevia.dev](https://orchevia.dev/) on your phone or another PC and sign
   in with the same Google account. Your computer runs each workflow.

[Review what syncs and how to disconnect](./docs/connected-workspace.md).
The service can read shared outlines and progress. Full workspace messages
and shared reports are encrypted between the computer and browser.

## Download

Every link below is the [latest release](https://github.com/iazaran/orchevia/releases/latest).

| Your computer                            | Download                                                                                                                      | Then                                       |
| ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ |
| Debian, Ubuntu and systems based on them | [Orchevia-linux-x86_64.deb](https://github.com/iazaran/orchevia/releases/latest/download/Orchevia-linux-x86_64.deb)           | Install it with the command below          |
| Mac with Apple silicon (M1 or newer)     | [Orchevia-macos-arm64.dmg](https://github.com/iazaran/orchevia/releases/latest/download/Orchevia-macos-arm64.dmg)             | Open it and drag Orchevia to Applications  |
| Mac with an Intel processor              | [Orchevia-macos-x86_64.dmg](https://github.com/iazaran/orchevia/releases/latest/download/Orchevia-macos-x86_64.dmg)           | Open it and drag Orchevia to Applications  |
| Other Linux                              | [Orchevia-linux-x86_64.AppImage](https://github.com/iazaran/orchevia/releases/latest/download/Orchevia-linux-x86_64.AppImage) | Allow it to run as a program, then open it |

The Linux files need an x86_64 (Intel or AMD) processor and a system from 2024 or
newer. From 1.2.0, each release is installed, started, updated and removed on Debian 13,
Ubuntu 24.04 and Ubuntu 26.04 before it is published.

**Need help?** [Install, update and recover](./docs/install-and-recover.md) explains the
warnings you can see, how to go back to an older version, and what to do when Orchevia does
not start.

**Windows 11 is a preview.** Read [how to install it, what differs and what was not
tested](./docs/windows.md) before you download it.

### Debian and Ubuntu

Open a terminal in the folder with the download and run:

```bash
sudo apt install ./Orchevia-linux-x86_64.deb
```

To update Orchevia together with your other packages, add its signed package
repository. A [short script](./scripts/install.sh) does this and installs the app.
Read it, then run it:

```bash
wget -O install.sh https://iazaran.github.io/orchevia/install.sh
less install.sh
sh install.sh
```

After that, `sudo apt update && sudo apt upgrade` brings new versions. The first
lines of the script say what it changes and how to remove it.

<details>
<summary><strong>Add the repository without the script</strong></summary>

```bash
wget -qO- https://iazaran.github.io/orchevia/apt/orchevia-archive-keyring.gpg \
  | sudo tee /usr/share/keyrings/orchevia-archive-keyring.gpg > /dev/null
echo "deb [arch=amd64 signed-by=/usr/share/keyrings/orchevia-archive-keyring.gpg]" \
  "https://iazaran.github.io/orchevia/apt stable main" \
  | sudo tee /etc/apt/sources.list.d/orchevia.list
sudo apt update && sudo apt install orchevia
```

</details>

### First start on a Mac

macOS may block the first start with a warning that it cannot verify Orchevia,
because Apple has not checked (notarized) this app. If you trust the download, close
the warning and choose **Open Anyway** in **System Settings → Privacy & Security**
(**System Preferences → Security & Privacy** on macOS 12 and earlier). You can also
run `xattr -dr com.apple.quarantine /Applications/Orchevia.app`.

### Other Linux systems

```bash
chmod +x Orchevia-linux-x86_64.AppImage
./Orchevia-linux-x86_64.AppImage
```

<details>
<summary><strong>Check the download</strong></summary>

Download [SHA256SUMS](https://github.com/iazaran/orchevia/releases/latest/download/SHA256SUMS) into the same folder, keep the published file
names, and look for an `OK` line:

```bash
# Linux
sha256sum -c SHA256SUMS --ignore-missing
# macOS
shasum -a 256 -c SHA256SUMS --ignore-missing
```

</details>

<details>
<summary><strong>Updates</strong></summary>

Orchevia tells you when a new version is ready (a banner, an Inbox entry and the
installer link under **Settings → General → Updates**, where you can also turn the check
off). AppImage and macOS copies, and Windows copies from 1.2.0, can choose **Install and
restart** there: Orchevia downloads the signed update, checks its signature and restarts. With the
package repository run `sudo apt update && sudo apt upgrade`; otherwise install the
new file over the old one. Your workflows and history are kept.

If an older Mac copy says it "is damaged", that was a signing bug fixed in v0.1.21:
install the latest DMG, or run the `xattr` command above.

</details>

## Your first workflow

1. Install and open Orchevia. The first screen asks what you do and offers real
   tasks from that work, with a made-up text to try them on. Nothing runs before
   you choose its button.
   - Signed in to Claude Code or Codex: the AI gets only that text and uses your
     own plan.
   - Without AI: see what is new in a folder or on a website, or check this computer.
2. Read the result there. Choose **Change this workflow** to edit the sample, or
   **Describe your own work** to draft a new one.
3. The setup questions are optional. Open them from **Get set up** on Home or
   **Settings → General → Run setup again**. On **Your AI**, search for the tool
   you use, follow its install and sign-in steps and choose **Check again**.
   Review the helpers under **Your setup**.
4. Choose **Notes to a Follow-up Email** at the top of **Templates**. Review
   the Writer and choose **Create workflow**. Choose **Run**, paste a few notes
   and start the run. Read the draft and checklist in **Runs**. Nothing is sent
   by email. You don’t need a project folder or a connected app.

[First-run guide](./docs/getting-started.md) · [Agent setup](./docs/agents.md#supported-clis) ·
[MCP setups](./docs/integrations.md#connection-recipes) · [Import and export](./docs/integrations.md#n8n-import-and-export)

If Orchevia is useful to you, [star the repository on GitHub](https://github.com/iazaran/orchevia).

## What's new

**Version 1.2** takes repeated work off your hands. Type a task on Home and your AI does it
at once; keep it if it should repeat. Workflows start on a new mail, a new post, a changed
page or a file, and use [online services by name](./docs/steps-without-ai.md). An AI needs
only a key now, or runs on your own computer. [Rehearse](./docs/execution.md#rehearse-a-workflow)
a workflow before it does anything, see what it can touch, and
[undo](./docs/execution.md#undo-file-changes) what it did to your files. Orchevia also
[finds the work you repeat](./docs/getting-started.md#find-the-work-you-repeat), says why a
run failed and suggests a repair. Every screen now speaks plain words. From 1.0.0 to 1.0.2,
install it once by hand or with apt: these versions could not check for updates.

Downloads track the [latest published release](https://github.com/iazaran/orchevia/releases/latest).
Check its version before pairing. See the [changelog](./CHANGELOG.md) for earlier releases.

## Why Orchevia

- **Set up for your work.** Pick what you do, or let Orchevia look at your local AI
  CLI history if you want, and setup creates AI profiles for the subscription you have,
  adds ready-made workflows for your job and explains what a CLI is when you need one.
- **Bring your own tools.** Sign in through the CLIs you already use. Orchevia needs
  no account and keeps workflows and run history in local SQLite.
- **Connect your stack.** 123 ready-made MCP setups — Google Workspace, Microsoft 365,
  Slack, Notion, Jira, GitHub, Trello, ClickUp, Attio, Square, Strava, flights, weather
  and more. Follow the sign-in steps and check which environment variables
  are present without displaying their values.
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

<img src="./docs/images/home.webp" alt="Home with a workflow prompt, recent runs, usage and a review waiting for a decision." width="100%" />

<img src="./docs/images/run-files.webp" alt="The Product Launch Kit report and five returned files, including the landing page, launch email and ads spreadsheet." width="100%" />

## See it in action

<table>
<tr>
<td width="50%" valign="top">

**Edit on a canvas.** Every node has an inspector: agent profile, prompt with
`{{variables}}`, required tools, session reuse, timeouts and loop bounds. Simple JSON
stays in sync, in an editor that colors it and points at mistakes.

<img src="./docs/images/editor-inspector.webp" alt="The Implement step selected on the workflow canvas with its Claude Code profile, prompt, tool permissions and session settings." />

</td>
<td width="50%" valign="top">

**Compare step durations.** Timing puts each attempt on one axis. See which
reviews overlapped and how long the workflow waited for approval.

<img src="./docs/images/run-timeline.webp" alt="Timing bars for two rounds of parallel reviews, a fix and human approval in Ticket to Draft PR." />

</td>
</tr>
<tr>
<td width="50%" valign="top">

**Know what it used.** AI attempts, tokens and tool calls per workflow, profile and
model. CLI-reported dollar estimates stay separate from what you actually pay.

<img src="./docs/images/usage.webp" alt="Usage and costs for the last 30 days with estimated plan costs and CLI-reported API values by provider." />

</td>
<td width="50%" valign="top">

**Profiles per role.** Give your planner, maker and reviewers different models,
effort levels and permissions. Use **Find an AI to install** to explore other tools.

<img src="./docs/images/agents.webp" alt="AI agents grouped under Claude Code, Codex and Gemini CLI, with filters, profile checks and a link to plan settings." />

</td>
</tr>
<tr>
<td width="50%" valign="top">

**Connect tools in one form.** Pick one of 123 MCP setups: it fills in the command, shows
how to sign in, writes the `export` lines for your shell and lists the tools to call.

<img src="./docs/images/mcp-setups.webp" alt="The MCP setup picker with search, categories and sign-in requirements for Google Workspace, Slack and other services." />

</td>
<td width="50%" valign="top">

**Start from a template.** Search 69 templates for code, content, research, media
and data, or for mail, news and invoices that start by themselves. Choose a helper and check the apps each step needs. If nothing
matches, **Draft from this search** opens your words in the workflow editor.

<img src="./docs/images/templates.webp" alt="Templates with First Workflow and Notes to a Follow-up Email shortcuts, filters and cards showing the required inputs." />

</td>
</tr>
<tr>
<td width="50%" valign="top">

**Find the step that needs you.** Open **Activity** to read the latest results.
Select a step for its log or switch to Timing to compare earlier attempts.

<img src="./docs/images/activity.webp" alt="Activity shows step outcomes and durations with links to the run details below." />

</td>
<td width="50%" valign="top">

**Schedule a change report.** Choose a Git project for Motif. Optionally
include the history of one workflow or recent PRs from a GitHub repository.

<img src="./docs/images/automations.webp" alt="A daily Motif schedule with Ticket to Draft PR history selected and the optional GitHub field empty." />

</td>
</tr>
</table>

The screenshots show the browser build with fictional projects and run data.

## Generate a workflow from a goal

<img align="right" width="380" src="./docs/images/generate-dialog.webp" alt="A client follow-up draft with separate profile pickers for writing a French email and checking dates before approval." />

1. Open **Workflows → ✦ Generate**, choose **Who drafts it** (an AI profile, or the AI CLI you
   use), and optionally point it at
   a repository so the draft uses your real paths and conventions. The AI is asked to
   inspect it without changing anything, but it runs with that profile's permissions.
2. Describe the result and any limits in your own words. For example, “Use
   Client updates to draft an email in French from my notes. Have a different
   helper check dates and promises. Let me review it without sending it.”
   For software work, you can also specify commands and approval points.

   > Read Jira ticket {{input.ticket}} and plan it with Claude, then pause for my
   > approval. Implement it on branch {{input.branch}}, run pnpm test, and have Claude
   > and Codex review the diff in parallel. Fix P0/P1 findings (at most twice), then open
   > a draft PR.

3. Under **Proposed steps**, check the suggested profiles. Change an individual
   helper or choose an app that offers the required tool. Review risk labels,
   setup items and any repairs. **Ask AI to fix it** sends blocking problems
   back for another round. Check the request size before retrying. The
   12,000-character limit includes inputs and repair notes.
4. **Accept & edit** opens it on the canvas. **Rehearse** it first: it works with real data
   and real AI, and shows every message or change instead of doing it.

Drafts start from what you already have: your apps and their tools, your other workflows,
the programs on your computer and the kind of project in your folder. Clear matches are
chosen for you in the preview, and you can change each one. The AI gets names and short
descriptions, never keys or file contents.

Generation prefers native Agent, Git, GitHub, Ticket, MCP, Condition and Approval nodes;
Command nodes cover your own tools. Explicit instructions such as "CLI only" win.
**✦ Refine** proposes edits or layout changes to an existing workflow.

<br clear="all" />

## What you get

- **Visual workflow canvas.** Start, Command, Approval, AI step, Condition, Git,
  GitHub, Ticket (Jira or Shortcut via MCP), App tool, Run a workflow and End nodes; validation badges, run overlays,
  dependency-aware layout, and Simple/Advanced JSON.
- **Real control flow.** Constrained conditions (no scripting), parallel branches with
  joins, failure edges, bounded retries with backoff, guarded review/fix loops, per-node
  timeouts and typed workflow inputs.
- **Agent profiles.** Model, working directory and setup checks per profile for Claude
  Code, Codex, Gemini CLI, Google Antigravity CLI, OpenCode and Muse Code, plus
  one-click Custom CLI setups for thirty more, including GitHub Copilot CLI, Cursor
  CLI, Qwen Code, Amp, Aider, Goose, Kiro CLI, Ollama, Auggie, Cline, Junie, Rovo Dev,
  Qoder, Kilo, Letta Code, Pi, Hermes, Devin, OpenClaw, CodeBuddy Code, Command Code,
  Deep Agents Code, gptme and MiMo Code. + Add an AI
  offers the CLIs found on this computer. Claude Code
  and Codex also support managed sessions and structured run activity.
  [Supported CLI capabilities](./docs/agents.md#supported-clis)
- **Reports with evidence.** Check the outcome, item status and next actions
  at the top of a finished run. Open the full report, compare it with **Raw**
  or save a Markdown copy. Check receipts for actions outside Orchevia.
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
  tickets, comments), and 123 ready-made MCP setups for Jira, Shortcut,
  Slack, Google Workspace, Microsoft 365, Notion, GitHub, Linear, Sentry, Firebase,
  Netlify, Vercel, Lovable, mobile devices, Maestro, Canva, Hugging Face, Replicate,
  MarkItDown, Zapier, Airtable, Miro, Perplexity, PostHog, Grafana, Obsidian, ClickUp,
  Trello, Calendly, Granola, Fireflies, Excel, Attio, Pipedrive, Klaviyo, Google
  Analytics, Square, Xero, Kiwi.com flights, Airbnb search, Open-Meteo, Strava,
  YouTube transcripts, DuckDuckGo, Apify, Microsoft Learn, OpenAI Docs, HubSpot, Asana,
  Box, n8n, Datadog, BigQuery and Kubernetes. Use **Check this app**
  to test one before a workflow depends on it. Steps that push, open pull requests,
  comment, deploy or upload to an app store are marked as publishing.
- **Import and export.** Move workflows and templates as portable JSON or use
  [n8n workflow JSON](./docs/integrations.md#n8n-import-and-export) with conversion notes.
  Inspect commands and prompts for sensitive data before sharing.
- **Local automation.** Durable schedules in any time zone, watchers for PRs, failed
  checks, new issues and folders with loop guards, a notification inbox and opt-in
  background mode. Get approvals and failures through ntfy, Slack, Discord, Microsoft
  Teams, email or a webhook. [Save inputs per
  automation](./docs/scheduling.md#inputs-for-schedules-and-watchers) or follow
  workflow defaults. Write-capable automations require explicit trust.
- **Workflows in your repository.** Keep a team's workflows as files in the project,
  see what changed in Git, and choose which version to use.
  [Share workflows in a project folder](./docs/project-workflows.md)
- **Command line.** `orchevia run "Weekly notes"` starts a workflow from a terminal,
  a script or cron, with clear exit codes and JSON output. It works without a
  display. [Commands and exit codes](./docs/command-line.md)
- **Templates and Playbooks.** Fifty-one built-in templates for code, business and
  daily work, content, research, media and data (four need an app over MCP), searchable by kind, versioned JSON import
  and export, and per-repository test, lint and build commands, conventions
  and reviewer choices that **Detect commands** fills from package.json, Cargo.toml,
  Makefile, go.mod, pyproject.toml and more.
- **Memory between runs.** Named, local memories that runs continue: each AI step
  reads the summary, the newest runs in full and older ones in a line, within a
  character budget; finished runs add their notes (tokens scrubbed), and a summarizer
  profile can compact older runs automatically. Edit or delete any of it on the
  Memory page.
- **Rehearsal.** See what a workflow would send or change, with real data and real AI,
  before anything happens.
- **Run controls.** Dry runs with fixtures, agent-attempt budgets, an optional guard on
  CLI-reported spend, and failed runs that go on from the step that failed. A monthly
  budget for AI steps can hold schedules and watchers until the next month.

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

| Work                                              | Node                 | Configuration                        |
| ------------------------------------------------- | -------------------- | ------------------------------------ |
| Implement, plan, or review code                   | AI step              | Profile, prompt, repository, timeout |
| Inspect a repository or manage branches/worktrees | Git                  | Supported operation and repository   |
| Inspect a PR, create a draft PR, or add a comment | GitHub               | Operation through authenticated `gh` |
| Wait for CI, run an Actions workflow, read issues | GitHub               | Operation through authenticated `gh` |
| Read a Jira issue or a Shortcut story             | Ticket               | Enabled MCP server and ticket key    |
| Call another integration operation                | App tool             | Discovered tool and JSON arguments   |
| Run tests, Docker, or unsupported CLI operations  | Command              | Executable and separate arguments    |
| Run another workflow, once or for each list item  | Run a workflow       | Workflow, its inputs, optional list  |
| Choose a path or pause for a decision             | Condition / Approval | Condition or approval message        |

Not sure whether it fits? [Compare it yourself](comparison/README.md) with the same 18 cases, for
Orchevia, another tool or doing it by hand.

More: [install, update and recover](docs/install-and-recover.md),
[the Windows preview](docs/windows.md),
[running from the terminal](docs/command-line.md),
[workflows in a project folder](docs/project-workflows.md),
[execution semantics](docs/execution.md), [agent profiles and permissions](docs/agents.md),
[memory between runs](docs/run-memory.md), [scheduling](docs/scheduling.md),
[workflow costs](docs/workflow-costs.md) and the [workflow schema](docs/workflow-schema.md).

For everyday work: [steps without AI](docs/steps-without-ai.md),
[teach by example](docs/teach-by-example.md), [work alongside me](docs/work-alongside-me.md),
[assistants for a small business](docs/assistants.md), [business apps](docs/business-apps.md), [e-invoices](docs/e-invoices.md),
[what if and what it brought](docs/what-if-and-benefit.md) and
[share a workflow with examples](docs/share-a-routine.md).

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
  sandboxed. Cancel and timeouts stop a step together with the programs it started.

Details: [security model](./docs/security.md) and [SECURITY.md](./SECURITY.md).

## Current limits

- **Beta:** Linux x86_64 and macOS (Apple Silicon and Intel). Check the release notes for
  [macOS signing](./docs/macOS-signing.md). Ad-hoc builds may need **Open Anyway** on
  first launch.
- **Preview:** Windows 11 x86_64. The notes of a release say whether its installer is
  [signed](./docs/windows-signing.md). See its [differences and limits](./docs/windows.md).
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
