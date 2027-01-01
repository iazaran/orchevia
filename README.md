<div align="center">

<img src="./docs/favicon.png" alt="Orchevia" width="72" height="72" />

# Orchevia

**Describe your work. AI builds the steps. You check them and decide when they run.**

[**Download Orchevia**](#download) · [Try it in your browser](https://orchevia.dev/demo) ·
[Open Orchevia Web](https://orchevia.dev/app) · [Getting started](./docs/getting-started.md)

[![CI](https://github.com/iazaran/orchevia/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/iazaran/orchevia/actions/workflows/ci.yml)
[![Latest release](https://img.shields.io/github/v/release/iazaran/orchevia?sort=semver&color=6ea8fe)](https://github.com/iazaran/orchevia/releases/latest)
[![Downloads](https://img.shields.io/github/downloads/iazaran/orchevia/total?color=34d399)](https://github.com/iazaran/orchevia/releases/latest)
[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue)](./LICENSE)

</div>

Orchevia is a free, open-source **AI workflow builder** for your computer.
Say in your own words what you do again and again, and **Build with AI** turns it into
steps that you can check, change and run. You do not need to write code. Turn meeting notes
into follow-up emails, answer customers on WhatsApp or Telegram, sort your mails each morning or
review pull requests. Connect the AI agents and apps you already use, and choose where the workflow
should stop for your approval.

**Start without an Orchevia account.** Orchevia runs workflows locally and
collects no telemetry. Your AI provider and connected apps may charge for their services.

## Download

Choose your computer to get the [latest release](https://github.com/iazaran/orchevia/releases/latest).

| System                      | Download                                                                                                         | Install                                                                     |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| macOS · Apple silicon       | [Download DMG](https://github.com/iazaran/orchevia/releases/latest/download/Orchevia-macos-arm64.dmg)            | Drag Orchevia to Applications. [First launch](#first-start-on-a-mac)        |
| macOS · Intel               | [Download DMG](https://github.com/iazaran/orchevia/releases/latest/download/Orchevia-macos-x86_64.dmg)           | Drag Orchevia to Applications. [First launch](#first-start-on-a-mac)        |
| Debian or Ubuntu · x86_64   | [Download DEB](https://github.com/iazaran/orchevia/releases/latest/download/Orchevia-linux-x86_64.deb)           | [Install with apt](#debian-and-ubuntu)                                      |
| Other Linux · x86_64        | [Download AppImage](https://github.com/iazaran/orchevia/releases/latest/download/Orchevia-linux-x86_64.AppImage) | [Allow it to run](#other-linux-systems)                                     |
| Windows 11 · x86_64 preview | [Open the latest release](https://github.com/iazaran/orchevia/releases/latest)                                   | Look for the setup EXE under **Assets**. [Preview notes](./docs/windows.md) |

Linux requires a system from 2024 or newer. The Windows preview is available
when the release includes the installer. [Install, update or recover Orchevia](./docs/install-and-recover.md).

## Your first workflow

Open Orchevia and pick a starting point.

- **Start without AI.** Choose **Try an example** on the welcome screen or in
  **Templates**. Orchevia uses sample data and sends nothing.
- **Get one result.** After [connecting an AI](#connect-your-tools), paste
  meeting notes on Home and ask for a follow-up email. Choose **Do it now**.
  Is the answer almost right? Write below it what should be different.
- **Let it come back.** Choose **Build with AI** and describe your work, such as
  "Every morning, sort the new mails and draft the simple answers. Ask me before anything is sent."
  [Check the steps](#build-with-ai) before you run them.

<details>
<summary><strong>Try the invoice example without an account or AI</strong></summary>

[Open the demo](https://orchevia.dev/demo#try-invoices). On 14 December, which
customers should get a reminder if you wait seven days after the due date?

| Invoice | Customer    | Amount       | Due    | Paid |
| ------- | ----------- | ------------ | ------ | ---- |
| INV-204 | Ada Lind    | 1,250.50 EUR | 20 Nov |      |
| INV-205 | Blue Harbor | 480.00 EUR   | 1 Dec  | yes  |
| INV-206 | Tom Becker  | 86.40 EUR    | 10 Dec |      |
| INV-207 | Pine Studio | 320.00 EUR   |        |      |
| INV-208 | Lea Moreau  | 99.00 EUR    | 1 Dec  | open |

Two reminders are ready. Ada Lind is 24 days late and Lea Moreau is 13 days late.
Blue Harbor already paid. Tom Becker is only four days late, and Pine Studio needs
a due date. You can inspect the results before connecting any of your own data.

</details>

### Simple or Advanced

- **Simple** starts with a list of steps. Search for a developer step or choose
  **Show the steps for developers**. Open **More settings** to adjust technical options.
- **Advanced** starts with the map, shows all step types and expands the technical options.

Switch between Simple and Advanced in the sidebar or under **More** on a phone.
Both keep **Build with AI**, **Dry run**, run IDs, budget estimates, reports and every
Settings tab. Orchevia keeps your draft, permissions and any explicit choice of
Steps or Map. [Compare the views](./docs/getting-started.md#simple-and-advanced).

### Connect your tools

Open **Settings → Your AIs** to set up Claude Code, Codex, Gemini CLI,
GitHub Copilot CLI, Cursor CLI, OpenCode, Ollama and 32 more command-line tools.
You can also use one of [24 hosted AI services](./docs/agents.md) with your own key or run a
model locally. Orchevia supports English, French, Dutch, German and Spanish.

[Agent setup](./docs/agents.md#supported-clis) · [MCP setups](./docs/integrations.md#connection-recipes) ·
[App actions](./docs/business-apps.md) · [Import and export](./docs/integrations.md#n8n-import-and-export)

## What's new

**Version 1.5** answers your customers and makes it easy to build your own workflow.

- [Messages from customers](./docs/messages.md) on WhatsApp, Telegram, Slack, Discord and Microsoft Teams
  start a workflow. Your AI prepares the answer from your own facts, and it goes back into the same
  conversation after your yes. The page **Conversations** shows who waits for you. This part is new and
  was tested with stand-ins, not with real accounts.
- [Build with AI](#build-with-ai) makes the steps from your own words, helps with the words and
  prepares the start.
- [Is an answer almost right?](./docs/getting-started.md#do-a-task-once-then-let-it-repeat) Write
  below it what should be different, such as "shorter" or "in French". The first answer stays.
- [Read the whole answer](./docs/execution.md#short-results-v060) to a task from Home in **Runs**, without another click.
- A mail to copy looks like a quote, bold file names show no stars, and web addresses can be clicked.
- [Checks in this run](./docs/execution.md#what-is-certain-v120) is the new name of **What is certain**. It is one closed line when no check ran.

[Read the changelog](./CHANGELOG.md) · [Report an issue](https://github.com/iazaran/orchevia/issues/new/choose)

## Take your work with you

Start a workflow on your computer. Follow it on your phone, check the result
and approve the next action.

1. On desktop, open **Settings → General → Connected devices**. Name your
   computer and choose **Connect this computer**.
2. Scan the QR code with your phone and sign in to [Orchevia Web](https://orchevia.dev/app).
   Compare the numbers on both screens. If they match, tap **Yes, they match** on the phone.
3. On desktop, choose **View only**, **Run and approve** or **Full control** for
   the browser and select **Confirm pairing**. Keep the computer awake, online
   and running Orchevia.

**Editing an online draft?** Desktop saves update the shared outline.
For changes made to a linked draft online, open **Workflows → Online drafts**
on desktop. **Accept changes** updates the existing workflow. **Reject changes**
restores the saved desktop outline online. **Save separate local copy** leaves
the original alone.

**Full workspace** opens your desktop workspace in a paired browser. With
**Full control**, edits there change the desktop workflow directly.

The service can read shared outlines and progress. Full workspace messages
and shared reports are encrypted between the computer and browser.
[Review what syncs and how to disconnect](./docs/connected-workspace.md).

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
- **It shows what really ran.** Each run separates its
  [tests and checks](./docs/execution.md#what-is-certain-v120) from what an AI only said, and
  [what it brought](./docs/what-if-and-benefit.md) opens every number to the runs behind it.
- **No AI is a must.** Give an AI a [second one](./docs/agents.md#when-an-ai-does-not-answer) for when
  it does not answer, use [agents from other systems](./docs/agents-elsewhere.md), and let [other AIs
  use your workflows](./docs/use-from-other-ais.md).

Not sure whether it fits? [Compare it yourself](comparison/README.md) with the same 18 cases, for
Orchevia, another tool or doing it by hand.

<img src="./docs/images/home.webp" alt="Home asks what you want done. A note waits for a decision, with shortcuts to the work that comes back." width="100%" />

<img src="./docs/images/run-files.webp" alt="The Product Launch Kit with its five files: the landing page, the posts, the email, the ads and the positioning." width="100%" />

## See it in action

[Turn a ticket into a draft pull request](https://orchevia.dev/templates/ticket-to-pr).
Plan the change, run the tests and get a second review before sharing the result.

<img src="./docs/images/run-on-canvas.webp" alt="Ticket to Draft PR on the map. The deep review found that a discount was lost, and the review after the fix has no further findings." width="100%" />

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
model and permissions. **AIs you can install** shows the others.

<img src="./docs/images/agents.webp" alt="Your AIs under Claude Code, Codex, Gemini CLI and AI services, with filters, a check of the setup and a link to plan and usage." />

</td>
</tr>
<tr>
<td width="50%" valign="top">

**Connect your apps.** 31 business apps offer 108 ready actions without AI. 144 guided setups are for
the apps that your AI may use. Each one says how you sign in.

<img src="./docs/images/mcp-setups.webp" alt="Add an app: business apps such as Odoo and Pennylane, and apps for an AI step such as Google Workspace and Slack, with how you sign in." />

</td>
<td width="50%" valign="top">

**Start from a template.** Search 73 templates for code, content, research, media
and data, or for mail, news and invoices that start by themselves. Many bring made-up examples, so
you can test them first. If nothing fits, **Build with AI** starts from your words.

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

## Build with AI

<img align="right" width="380" src="./docs/images/build-with-ai.webp" alt="The window Build with AI: a description in everyday words, the start “Every Monday at 9:00” that was read from it, and ideas and sentences that help." />

This is the heart of Orchevia, and it is made for everybody. When no template fits, describe
your work like you would explain it to a colleague. The AI that you already use builds the steps.
You find the button in amber and pink on **Home**, **Workflows** and **Templates**.

> Every morning, sort the new mails by what they need and draft the simple answers.
> Ask me before anything is sent.

- **You do not know what to write?** Ideas for your kind of work and ready sentences help.
- **It starts when you want.** Orchevia reads “every Monday at 9” or “when an invoice arrives”
  from your words. After the draft, you check the filled-in start and save it.
- **Nothing runs unseen.** You see each step, what it can touch and where it asks you.

It is as useful for work with code:

> Find the open pull requests that need my review. If there are none, stop.
> Use GitHub to get the changes and checks. Ask my AI to review the code.
> Show me the findings and wait for my approval before posting anything.

Orchevia looks for matching actions in your connected apps, MCP tools
and local commands. For example, GitHub can list changed files and report
build results, leaving the code review to your AI. The preview shows which
steps use AI each time you run the workflow.

<img align="right" width="380" src="./docs/images/generate-dialog.webp" alt="A draft of a workflow with one AI that writes an email in French, another one that checks dates and promises, and an approval." />

1. Choose **Who drafts it**. If you select a project folder, Orchevia asks the AI
   to inspect it without making changes. The AI still runs with its profile's permissions.
2. Check the proposed tools, inputs and commands.
3. Review what happens when a step fails and where approval is required.
   If the draft has a blocking problem, choose **Ask the AI to fix it**.
4. Choose **Use this draft** to edit it. If the draft needs new AI profiles,
   the button offers to add them first. Accepting a draft does not run it.

In **Dry run**, you supply sample results and the steps do no real work.
When **Rehearse** is available, it uses real data and AI while holding back
messages and changes.

[Review a generated workflow](./docs/getting-started.md#draft-a-workflow-from-a-goal) ·
[See an AI workflow example](https://orchevia.dev/guides/ai-workflow-automation)

<br clear="all" />

## Answer your customers

<img src="./docs/images/conversations.webp" alt="The page Conversations: three guests wrote on Telegram and WhatsApp. One asks about a payment and waits for a person." width="100%" />

Customers write on **WhatsApp, Telegram, Slack, Discord or Microsoft Teams**, and their message
starts a workflow on your computer. Your AI prepares the answer from your own facts. It goes out
after your yes, or clear ones go alone. Complaints, refunds and what your facts do not say are
handed over to you.

Telegram, Slack and Discord cost nothing extra. WhatsApp and Teams need a few more steps, and Meta
or Twilio can charge for messages. [See what each service needs](./docs/messages.md).

## What you can build

| Your work                 | For example                                                                         | It needs                                    |
| ------------------------- | ----------------------------------------------------------------------------------- | ------------------------------------------- |
| Mails that come in        | Draft a reply for each one, checked against your prices and opening hours           | A mailbox, an AI                            |
| Messages from customers   | Answer on WhatsApp, Telegram, Slack, Discord or Teams, with your yes or by itself   | A connection, an AI                         |
| Invoices                  | Read each one, add it to your table once, and show you what is not clear            | A folder. E-invoices need no AI             |
| Who arrives tomorrow      | Make the list from your bookings each evening                                       | A table, no AI                              |
| Unpaid invoices           | Prepare friendly reminders in your words                                            | Your list of invoices, or your business app |
| News and changed pages    | Tell you what is new, or sum it up each morning                                     | Addresses. The sum-up needs an AI           |
| A post, a video, a launch | Outline → Draft → Check the facts → You approve → Posts for each channel            | An AI, your notes                           |
| A question to research    | Research with sources → A second AI checks every source                             | An AI that may search the web               |
| Applications              | Put the facts of each one side by side. It decides nothing                          | A mailbox or a folder, an AI                |
| A change in your code     | Plan → You approve → Implement → Test → Review                                      | A project folder, an AI program             |
| A ticket                  | Read the ticket → Plan → You approve → Implement → Test → Draft pull request        | Jira, Shortcut or GitHub, `git` and `gh`    |
| A pull request            | Independent reviews → Summary → You approve the exact comment                       | `gh`, one or more AIs                       |
| A failed check            | Wait for the checks → on failure, fix and push again, at most as often as you allow | `gh`, a pushed branch                       |

Workflows [start by themselves](./docs/scheduling.md) at a time you choose, on a new message, mail, post
or file, on a changed page, or when something happens on GitHub. They wait for you where you want to
decide, on the computer or on [your phone](#take-your-work-with-you).

### The steps

| What should happen                                 | Step                                                                      |
| -------------------------------------------------- | ------------------------------------------------------------------------- |
| Let an AI write, read, plan, review or change code | AI step                                                                   |
| Read a page, a feed or an online service           | [Web page or service](./docs/steps-without-ai.md#web-page-or-service)     |
| Look something up or prepare it in a business app  | [Business app](./docs/business-apps.md)                                   |
| Answer a customer in a chat, or take over yourself | [Conversations](./docs/messages.md)                                       |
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

- **Two-way messages.** A message on Telegram, Slack, Discord, WhatsApp or Teams starts a workflow, and the
  answer goes back into the same conversation. The page **Conversations** keeps the history and hands a
  conversation over to you. [How to begin](./docs/messages.md)
- **144 ready-made MCP setups** for the apps your AI may use, such as Google Workspace, Microsoft 365,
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

## Installation details

If you use versions 1.0.0 through 1.0.2, update manually or with apt once.
These versions cannot check for updates.

### Debian and Ubuntu

Each release goes through installation, launch, update and removal on Debian 13,
Ubuntu 24.04 and Ubuntu 26.04. Run this command in the folder where you downloaded the file.

```bash
sudo apt install ./Orchevia-linux-x86_64.deb
```

To update Orchevia together with your other packages, add its signed package
repository. A [short script](./scripts/install.sh) does this and installs the app.
Read it before running it.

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
names, and look for an `OK` line.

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
restart** there. Orchevia downloads the signed update, checks its signature and restarts.
If you use the package repository, run `sudo apt update && sudo apt upgrade`.
Otherwise, install the new file over the old one. Your workflows and history are kept.

If an older Mac copy says it "is damaged", install the latest DMG.
Version 0.1.21 fixed the signing issue.

</details>

## Build from source

[![Built with Tauri 2](https://img.shields.io/badge/built%20with-Tauri%202%20%C2%B7%20Rust%20%C2%B7%20React-24c8db)](./docs/architecture.md)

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

If Orchevia helps you, [star the repository](https://github.com/iazaran/orchevia) to help others find it.

## License

Apache-2.0 — see [LICENSE](./LICENSE). App and tool logos come from
[Simple Icons](https://simpleicons.org/) (CC0); they name each service and imply no
endorsement. Trademarks belong to their owners.
