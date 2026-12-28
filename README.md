<div align="center">

<img src="./docs/favicon.png" alt="Orchevia logo: orbit-and-nodes mark on a blue-violet gradient" width="96" height="96" />

# Orchevia

**Hand over the work that comes back. Check it before it goes out. Keep it on your computer.**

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

</div>

Orchevia is a free desktop app for work that comes back: answering mails, putting invoices
into a table, collecting news, checking a pull request. Say what you want in your own words,
try it on real work without sending anything, and let it repeat when you trust it.

**A list of invoices goes in**, here on 14 December:

| Invoice | Customer    | Amount       | Due    | Paid |
| ------- | ----------- | ------------ | ------ | ---- |
| INV-204 | Ada Lind    | 1,250.50 EUR | 20 Nov |      |
| INV-205 | Blue Harbor | 480.00 EUR   | 1 Dec  | yes  |
| INV-206 | Tom Becker  | 86.40 EUR    | 10 Dec |      |
| INV-207 | Pine Studio | 320.00 EUR   |        |      |
| INV-208 | Lea Moreau  | 99.00 EUR    | 1 Dec  | open |

**This comes out: 2 reminders ready · 1 invoice needs a due date · nothing was sent.** Ada Lind is 24
days late and Lea Moreau 13, so there is a reminder for each. Tom Becker is late for only 4 days, and
this workflow waits for 7. Pine Studio has no due date, so you decide. Fixed rules do this, without an
AI and without an account. [Try it in your browser](https://orchevia.dev/demo#try-invoices), with
these made-up invoices.

**What you need:** a computer with macOS or Linux, or Windows 11 as a preview. For a job that needs an
AI, use the one you already have (**Claude Code, Codex, Gemini CLI, GitHub Copilot CLI, Cursor CLI,
OpenCode, Ollama** and 29 more), an AI service with a key, or an AI that runs only on your computer.
**Rehearse** shows what a workflow would do and sends nothing. **Run** does it.

- **For any work.** A hotel, a shop, an office, a studio or a software team. Choose what you do
  and start with a real task from it.
- **You decide.** Read the exact words before they are sent. Orchevia keeps a line for each
  thing it sent or changed, and asks you when it is not sure that something arrived.
- **On your computer.** No account, no telemetry, and your workflows and results stay here. You
  see which service gets which text.

**Orchevia Desktop and Orchevia Web are free**, and the desktop app is open source. Your AI
providers and connected apps may charge for their own services. English, French, Dutch, German
and Spanish.

**For developers:** a ticket becomes a draft pull request, with a review that finds a mistake and a fix
before anybody else sees it. [See its steps](https://orchevia.dev/templates/ticket-to-pr).

<img src="./docs/images/run-on-canvas.webp" alt="Ticket to Draft PR on the map. The deep review found that a discount was lost, and the review after the fix has no further findings." width="100%" />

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

**Version 1.2** is made for everyone who has work that comes back, not only for developers.

- **Begin at once.** The first screen offers real tasks from your work. [Do it now](./docs/getting-started.md#do-a-task-once-then-let-it-repeat)
  does a task once, and **Let it repeat** keeps it.
- **Read a workflow like a plan.** Steps go from top to bottom, also on a phone. **Simple** shows
  what most people need, **Advanced** shows everything.
- **[Assistants](./docs/assistants.md)** for the front desk, bookkeeping, the office, sales,
  customer care, deliveries and recruitment prepare work and leave the decision to you.
- **[Business apps](./docs/business-apps.md) and [e-invoices](./docs/e-invoices.md)**: Odoo, Pennylane,
  Billit, Excel, HubSpot and more, in small forms.
- **[Teach by example](./docs/teach-by-example.md)** and [work alongside me](./docs/work-alongside-me.md):
  show what you want, or let Orchevia prepare in private for a week and compare.
- **Know before it runs.** [Rehearse](./docs/execution.md#rehearse-a-workflow) with real data, see what a
  workflow can touch, [test a change on past work](./docs/execution.md#test-a-change-on-past-work), and
  [undo](./docs/execution.md#undo-file-changes) what it did to your files.

From 1.0.0 to 1.0.2, install it once by hand or with apt: these versions could not check for
updates. See the [changelog](./CHANGELOG.md) for everything else and for earlier releases.

## Why Orchevia

- **It stops before a mistake goes out.** You [approve the exact version](./docs/execution.md#approve-the-exact-words)
  that is sent. When the mail, the file or the pull request behind it changed in the meantime, the yes
  no longer counts and Orchevia asks again.
- **It checks what an AI says.** Prices, dates and promises are [compared with your own
  sources](./docs/steps-without-ai.md#check-the-facts-in-a-text), and [another AI can check the
  answer](./docs/second-opinion.md) and has to quote what it read.
- **It does not do things twice.** After a crash or a lost answer, Orchevia looks whether the message
  or the entry arrived. When it cannot know, it asks you.
- **It learns from your corrections.** Correct an answer once and [make it a
  check](./docs/execution.md#turn-a-correction-into-a-check-v120) for every later run.
- **It uses less AI when it can.** Orchevia finds steps that a [fixed
  rule](./docs/execution.md#does-this-step-need-an-ai) does as well, and compares AIs on your own
  examples before you pay for a bigger one.
- **It says what is certain.** Each run separates what was
  [observed](./docs/execution.md#what-is-certain-v120) from what an AI only said, and
  [what it brought](./docs/what-if-and-benefit.md) opens every number to the runs behind it.
- **No AI is a must.** Give an AI a [second one](./docs/agents.md#when-an-ai-does-not-answer) for when
  it does not answer, use [agents from other systems](./docs/agents-elsewhere.md), and let [other AIs
  use your workflows](./docs/use-from-other-ais.md).

Not sure whether it fits? [Compare it yourself](comparison/README.md) with the same 18 cases, for
Orchevia, another tool or doing it by hand.

<img src="./docs/images/home.webp" alt="Home asks what you want done. A note waits for a decision, with shortcuts to the work that comes back." width="100%" />

<img src="./docs/images/run-files.webp" alt="The Product Launch Kit with its five files: the landing page, the posts, the email, the ads and the positioning." width="100%" />

## See it in action

<table>
<tr>
<td width="50%" valign="top">

**See it as steps or as a map.** The list of steps reads from top to bottom. The map shows
every way at once. Select a step to change what it does, which AI does it and what it may use.

<img src="./docs/images/editor-inspector.webp" alt="The step Implement selected on the map, with its task, its AI, its questions and its checks beside it." />

</td>
<td width="50%" valign="top">

**See where the time went.** **Timing** puts each step on one line: which reviews ran at the
same time, and how long the workflow waited for you.

<img src="./docs/images/run-timeline.webp" alt="Timing bars for two rounds of parallel reviews, a fix and human approval in Ticket to Draft PR." />

</td>
</tr>
<tr>
<td width="50%" valign="top">

**Know what it costs.** AI attempts and costs for each workflow and each AI. What your plan
costs stays apart from the API value that an AI reports.

<img src="./docs/images/usage.webp" alt="Usage and costs of 30 days: the estimated cost of each AI, the API value where it reports one, and how often AIs worked on each day." />

</td>
<td width="50%" valign="top">

**An AI for each kind of work.** Let one AI write and another one check, each with its own
model and permissions. **Find an AI to install** shows the others.

<img src="./docs/images/agents.webp" alt="AI agents under Claude Code, Codex, Gemini CLI and AI services, with filters, a check of the setup and a link to plan and usage." />

</td>
</tr>
<tr>
<td width="50%" valign="top">

**Connect your apps.** 17 business apps work in a step without any AI. 123 more setups are for
the apps that your AI may use. Each one says how you sign in.

<img src="./docs/images/mcp-setups.webp" alt="Add an app: business apps such as Odoo and Pennylane, and apps for an AI step such as Google Workspace and Slack, with how you sign in." />

</td>
<td width="50%" valign="top">

**Start from a template.** Search 69 templates for code, content, research, media
and data, or for mail, news and invoices that start by themselves. Many bring made-up examples, so
you can test them first. If nothing matches, **Draft from this search** starts from your words.

<img src="./docs/images/templates.webp" alt="Templates with shortcuts to A Draft Reply for Every Mail and Morning News Brief, filters, and cards that say what each one asks for." />

</td>
</tr>
<tr>
<td width="50%" valign="top">

**Find the step that needs you.** Open a run and select a step under **Timing** to read its
result, also those of earlier tries.

<img src="./docs/images/activity.webp" alt="A run: the deep review found that a discount was lost, and a later step fixed it." />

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

<img align="right" width="380" src="./docs/images/generate-dialog.webp" alt="A draft of a workflow with one AI that writes an email in French, another one that checks dates and promises, and an approval." />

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

## What you can build

| Your work                 | For example                                                                         | It needs                                 |
| ------------------------- | ----------------------------------------------------------------------------------- | ---------------------------------------- |
| Mails that come in        | Draft a reply for each one, checked against your prices and opening hours           | A mailbox, an AI                         |
| Invoices                  | Read each one, add it to your table once, and show you what is not clear            | A folder. E-invoices need no AI          |
| Who arrives tomorrow      | Make the list from your bookings each evening                                       | A table, no AI                           |
| Unpaid invoices           | Prepare friendly reminders in your words                                            | Your list of invoices                    |
| News and changed pages    | Tell you what is new, or sum it up each morning                                     | Addresses. The sum-up needs an AI        |
| A post, a video, a launch | Outline → Draft → Check the facts → You approve → Posts for each channel            | An AI, your notes                        |
| A question to research    | Research with sources → A second AI checks every source                             | An AI that may search the web            |
| Applications              | Put the facts of each one side by side. It decides nothing                          | A mailbox or a folder, an AI             |
| A change in your code     | Plan → You approve → Implement → Test → Review                                      | A project folder, an AI program          |
| A ticket                  | Read the ticket → Plan → You approve → Implement → Test → Draft pull request        | Jira, Shortcut or GitHub, `git` and `gh` |
| A pull request            | Independent reviews → Summary → You approve the exact comment                       | `gh`, one or more AIs                    |
| A failed check            | Wait for the checks → on failure, fix and push again, at most as often as you allow | `gh`, a pushed branch                    |

Workflows [start by themselves](./docs/scheduling.md) at a time you choose, on a new mail, post or file,
on a changed page, or when something happens on GitHub. They wait for you where you want to
decide, on the computer or on [your phone](#take-your-work-with-you).

### The steps

| What should happen                                 | Step                                                                      |
| -------------------------------------------------- | ------------------------------------------------------------------------- |
| Let an AI write, read, plan, review or change code | AI step                                                                   |
| Read a page, a feed or an online service           | [Web page or service](./docs/steps-without-ai.md#web-page-or-service)     |
| Look something up or prepare it in a business app  | [Business app](./docs/business-apps.md)                                   |
| Sort, filter, compare or add up a list             | [Work on a list](./docs/steps-without-ai.md#work-on-a-list)               |
| Take names, dates and amounts out of a text        | [Pick values](./docs/steps-without-ai.md#pick-values-out-of-a-text)       |
| Keep each record once in a table                   | [Read or save a file](./docs/steps-without-ai.md#keep-records-in-a-table) |
| Tell you or somebody else                          | [Send a message](./docs/steps-without-ai.md#send-a-message)               |
| Ask you, or choose a way                           | Approval, Condition                                                       |
| Use an app through MCP                             | [App tool](./docs/integrations.md#connection-recipes), Ticket             |
| Work with a project                                | Git, GitHub, Command                                                      |
| Run another workflow, once or for each item        | Run a workflow                                                            |

Commits, pushes, comments, messages and changes in an app are always steps of their own. A good review
or a passed test never merges or sends anything unless you add that step.

### And also

- **123 ready-made MCP setups** for the apps your AI may use, such as Google Workspace, Microsoft 365,
  Slack, Notion, Jira, GitHub, Canva and Airtable, thousands more from the public registry, and any
  [online service that describes itself](./docs/steps-without-ai.md#find-a-service-by-name).
- **Questions and feedback.** An AI step can [ask you first](./docs/execution.md#questions-from-an-ai-step-v053),
  and you can write a note on a step while it runs.
- **[Memory between runs](./docs/run-memory.md).** A workflow can know what earlier runs did. You can read,
  change and delete all of it.
- **Costs in view.** AI attempts, estimates and limits for each run and each month.
- **Take it along.** Share a [workflow with made-up examples](./docs/share-a-routine.md), bring one [from
  n8n](./docs/integrations.md#bring-a-workflow-from-n8n) with a report of what still needs you, or keep a
  team's workflows [in the project folder](./docs/project-workflows.md).
- **From a terminal.** `orchevia run "Weekly notes"` works in scripts and cron, with clear [exit
  codes](./docs/command-line.md).

More guides: [getting started](docs/getting-started.md), [AIs and what they may
do](docs/agents.md), [how a run works](docs/execution.md), [starting by itself](docs/scheduling.md),
[what could Orchevia do for you?](docs/advisor.md), [costs](docs/workflow-costs.md),
[languages](docs/languages.md), [the Windows preview](docs/windows.md) and the [workflow
schema](docs/workflow-schema.md).

## Safety model

- **What may leave this computer.** Choose for each workflow: everything a step needs, hide
  personal data first, or [nothing leaves this computer](./docs/security.md#what-may-leave-this-computer-v120).
  Rules cannot find every private detail, so each AI step shows the exact text it sends.
- **Explicit execution.** Opening, importing or previewing a workflow never runs it.
  Executables and arguments are passed separately; a shell runs only when a Command node
  asks for one.
- **Permissions you can read.** Profiles pass permission flags only on the command line;
  Orchevia never edits your Claude Code or Codex settings. Tools that Claude Code refuses
  fail the step instead of passing silently.
- **Untrusted input stays data.** Ticket text, PR content, imported workflows and AI
  output are treated as untrusted. That lowers the risk of hidden instructions in a mail or a
  page but cannot rule it out, so keep an approval before anything important. Imports refuse
  files that contain credential-like fields.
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

If Orchevia gives you back some time, a ⭐ helps others find it.

## License

Apache-2.0 — see [LICENSE](./LICENSE). App and tool logos come from
[Simple Icons](https://simpleicons.org/) (CC0); they name each service and imply no
endorsement. Trademarks belong to their owners.
