# AI CLI adapters & Agent Profiles

Orchevia supports 39 AI CLIs through built-in adapters and presets.
Choose how to connect your AI.

- **An AI program (CLI) on your computer**, with its own sign-in and your plan. This needs no
  key.
- **An AI service with a key, or a model on your computer.** There is nothing else to install:
  see [Agents without a program](#agents-without-a-program).
- **An agent that you have in another system**, such as Dify, n8n or any agent that speaks A2A: see
  [Use an agent from another system](./agents-elsewhere.md).

Orchevia itself needs no account. Your AI gets the text of its steps and the files it reads.
You can hide personal data first, or let nothing leave your computer: see
[what may leave this computer](./security.md#what-may-leave-this-computer-v120).

## Agents without a program

Choose **Settings → AI agents → AI services → Connect an AI**, or **Connect with a key** in the
setup (v1.2.0).

1. **Choose the service.** Anthropic, OpenAI, Google, OpenRouter, Mistral, Groq, DeepSeek, xAI, Perplexity, Together AI, Fireworks AI, Cerebras, Cohere, Moonshot, Hugging Face, NVIDIA, Z.ai, Alibaba Cloud, Meta, Vercel AI Gateway, DeepInfra, Scaleway (default project), SambaNova and SiliconFlow (international). Choose **Another service or address** for your own OpenAI-compatible endpoint. **Ollama** and **LM Studio** run models on your computer, without a key and
   without a price for each answer. Start the program first.
2. **Add your key.** It goes to the password store of your computer and only to the address of
   its service. See [saved keys](./steps-without-ai.md#keys).
3. **Choose a model.** The list comes from the service. A list does not prove that the key
   works for every model: **Check setup** asks a real question.
4. **Choose what it may do.** Nothing, or read, or read and change the files in the folder of
   its step. It can also read web pages and use the apps (MCP) that you choose. Everything
   else is not there for it: it cannot start programs, and outside of the folder it reads only
   [files that you choose for a run](#files-that-you-choose-for-a-run).

One agent is enough to start. An agent for **General purpose** does every kind of work that has
no agent of its own.

- **Only some tools of an app (v1.3.0).** An AI may use every tool of a chosen app, also those that
  change something, until you choose **Only some tools** below the app. Tick the tools that its
  work needs. Orchevia then offers the model only these, and refuses a call to any other one. A tool that the app
  adds later is not allowed until you choose it. When a chosen tool is not there any more, the
  step stops before the model is asked and names the app and the tool. An AI can have up to 128
  tools together, so this is also the way to use an app that has more.
  The list comes from the last time that the app showed its tools. **Look for its tools** and
  **Look again** start the app and ask it, without calling a tool. “The app says that it only
  reads” is a statement of the app that nobody checked.
  This is only for AIs without a program. Claude Code, Codex and other programs have
  [their own rules](#tool-permissions).
- **Files with keys stay private.** Orchevia does not give the model files such as `.env`,
  private keys and the inside of `.git`, also when it asks.
- **Text from pages, files and apps is material, not an order.** Orchevia tells the model so.
  No model follows this every time, so give it only what its work needs. A chosen app, or a chosen
  tool of it, works without asking for each action.
- **Costs.** You pay the service. Runs and Usage show the tokens it reports. They show dollars
  for Claude models and for services that report a price, such as OpenRouter. The price of
  other models is unknown to Orchevia. Local models count as free.
- **Small local models** can write and sort, but often cannot use files or follow long steps.
  Ollama also reads only a short text until you raise its context length in its settings.
- A cut answer, a refused question or a tool that ran 100 rounds stops the step with an error.
  An unfinished answer is never passed on as done.

## How Orchevia finds local AI CLIs

- **Settings → AI agents** shows the AI programs that were found and the AIs you added. In
  the app an agent profile is simply called an AI. Select a program or service to
  see its AIs. Search by name, program, model or kind of work. Use **Installed**,
  **Added** or **Not found** to narrow the list. Open **Details** for speed,
  permissions and other settings.
- **AIs you can install** opens a separate, searchable catalog. **Back to my AIs**
  restores the previous search and selection. Open **How to install it** if
  a saved profile uses a missing CLI, or edit the profile to fix its path. Sign in
  through the CLI, then choose **Look again**. Orchevia uses the login
  shell's `PATH`. A missing CLI leaves its profiles visible with their settings
  and any workflow references. Those workflows fail validation with
  `agent-cli-unavailable` until the executable is available.
- **Installed** means the executable was found. **Check setup** verifies each
  one and explains below it what needs attention.
  Use **Edit** to change the model, role or permissions, or **Plan & usage**
  to open its billing settings.
- Leave **Where the program is**, under **More settings**, blank for automatic detection. Orchevia compares
  versions of built-in tools in the search path, including bundled Codex
  installations. It checks the CLI entry point when versions compete and
  keeps search order on ties. To pin a version, enter its full path. Choose
  **Check this program** only for a program you trust.
- Choose **Look again** after installing a CLI or changing accounts. Codex
  and Claude Code report model IDs, aliases and reasoning options during
  initialization. Orchevia sends no prompt for this check. The list may
  be cached and access may change. Use **Check setup** for a real test.
  OpenCode and Antigravity can list model names without confirming access.
  When no usable list is available, examples and custom names remain editable
  and the CLI picks the default. Check Gemini CLI with `/model` and Muse
  Code with `/models` if you want to pin a specific model.
- **As usual** sends no effort flag. A model default is a reference point,
  since CLI settings can override it. Use the descriptions for that provider
  and model to choose an explicit level. The editor shows its CLI argument.
  For example, **Extra High (xhigh)** sends `--effort xhigh` to Claude Code and
  to Codex, or `-c model_reasoning_effort="xhigh"` to a
  [Codex that does not have this option yet](#new-and-old-versions-of-codex).
  Each model defines its own levels and what they mean. Codex may offer `persistent` while Claude
  Code may omit `xhigh` on an older model.
  Review a flagged level or select **As usual** before saving. A refresh
  leaves existing commands unchanged. The CLI can still reject a saved choice.
  See [Claude Code effort](https://code.claude.com/docs/en/model-config#adjust-effort-level)
  and [Codex model catalogs](https://developers.openai.com/siwc/token-sharing-open-source/codex-app-server).
- **+ Connect an AI** offers the detected CLIs and **Custom CLI** for another
  executable. Switching a profile to another CLI clears the program, arguments,
  skills, effort and any model the new CLI does not list.
- When several profiles take the same role, templates and generated workflows use
  one whose CLI is installed (v0.5.3); a profile you chose for a role in
  Playbooks stays chosen. Template role pickers mark a profile whose CLI is not
  found here.

![The AIs of each program, with a check of the setup and a link to plan and usage](./images/agents.webp)

## Models that stop soon (v1.5.0)

The companies behind AI models stop older ones. An AI that still names such a model then fails
one day. Orchevia tells you from 60 days before:

- **Home** names the model, the day and how many of your AIs use it. Close the note when you
  have read it. It comes back once, when that day is over.
- **Settings → AI agents** shows the day beside the model. **Switch to …** takes the model that
  the company names in its place. Only the model of this AI changes. Where the company names
  none, choose **Edit** and take another one.

A step has no model of its own: it uses the one of its AI, so a switch counts for every workflow
with this AI. Run **Check setup** after it, and look at the first results. A new model can answer
differently and have another price.

The list is part of Orchevia, and nothing is asked on the internet for it. It holds models of
Anthropic, OpenAI, Google, Mistral, Groq and DeepSeek with the day that the company gives itself.
Names such as `opus` follow the newest model and never stop. Orchevia says nothing about models
through OpenRouter and other resellers, or about Codex models that only stop for some sign-ins:
they have days of their own. This is also so when you use Claude Code through Amazon Bedrock or
Google Cloud. Then close the note and go by the days that are given there.

## Supported CLIs

| CLI                    | Executable      | Setup                                                                                                                                              |
| ---------------------- | --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| Claude Code            | `claude`        | [Install](https://code.claude.com/docs/en/quickstart) and sign in in the terminal.                                                                 |
| Codex                  | `codex`         | [Install](https://developers.openai.com/codex/cli) and run `codex login`.                                                                          |
| Muse Code              | `muse`          | [Install](https://dev.meta.ai/docs/muse-code) and complete Meta sign-in.                                                                           |
| Google Antigravity CLI | `agy`           | [Install](https://antigravity.google/docs/cli/tutorial/) and sign in with Google. This is Google's current Gemini CLI experience for individuals.  |
| Gemini CLI             | `gemini`        | Use [an eligible Enterprise or API-key setup](https://developers.googleblog.com/an-important-update-transitioning-gemini-cli-to-antigravity-cli/). |
| OpenCode               | `opencode`      | [Install](https://opencode.ai/docs/) and use `/connect` to configure a model provider.                                                             |
| Custom CLI             | Your executable | Set its full path and list any arguments before the prompt.                                                                                        |

Open **Settings → AI agents → AIs you can install** for installation instructions.
After **Look again**, select the CLI and choose **Use this AI**, or **Add another**
if it already has one. Install commands checked in November 2026:
`curl -fsSL https://claude.ai/install.sh | bash`, `npm install -g @openai/codex`,
`curl -fsSL https://dev.meta.ai/install.sh | bash`,
`curl -fsSL https://antigravity.google/cli/install.sh | bash`,
`npm install -g @google/gemini-cli` and `npm install -g @opencode/cli`. On Windows,
Claude Code and Google Antigravity CLI have PowerShell commands:
`irm https://claude.ai/install.ps1 | iex` and
`irm https://antigravity.google/cli/install.ps1 | iex` (checked in December 2026).
Muse Code does not work with Orchevia there yet. Gemini CLI
stops headless runs in folders it does not trust: open `gemini` in the repository
once and trust it.

### More CLIs through the Custom CLI adapter

Find the CLI in **Settings → AI agents** and choose **Use this AI** to start with its settings.
Orchevia passes the extra arguments, then the prompt as the last argument; review
the profile, save it and use **Check setup**.

| CLI                | Program        | Arguments before the prompt                 | Notes                                                                                |
| ------------------ | -------------- | ------------------------------------------- | ------------------------------------------------------------------------------------ |
| GitHub Copilot CLI | `copilot`      | `-s -p`                                     | Add `--allow-all-tools` to let it act without asking.                                |
| Cursor CLI         | `cursor-agent` | `-p --output-format text`                   | Print mode can edit files. Cursor is now Grok Build: take that one for new installs. |
| Qwen Code          | `qwen`         | `-p`                                        | Add `--approval-mode yolo` to let it act without asking.                             |
| Amp                | `amp`          | `-x`                                        | Execute mode.                                                                        |
| Aider              | `aider`        | `--no-auto-commits --yes-always --message`  | Commits stay with the workflow.                                                      |
| Goose              | `goose`        | `run --no-session -t`                       | Leave Model empty; choose it with `goose configure`.                                 |
| Kiro CLI           | `kiro-cli`     | `chat --no-interactive`                     | Tools it would ask about are refused unless `--trust-all-tools`.                     |
| Ollama             | `ollama`       | `run gemma4 --hidethinking --nowordwrap --` | Local models, no account. Text only. Leave Model empty.                              |
| LLM                | `llm`          | `--no-stream --`                            | One model through plugins and `llm keys set`. Text only.                             |
| Crush              | `crush`        | `run --quiet --`                            | Acts without asking. Leave Model empty.                                              |
| Factory Droid      | `droid`        | `exec`                                      | Read-only; add `--auto low` to edit. Leave Model empty.                              |
| Mistral Vibe       | `vibe`         | `--max-turns 20 -p`                         | Add `--auto-approve` before `-p` to let it use every tool.                           |
| Kimi Code CLI      | `kimi`         | `-p`                                        | Print mode acts without asking.                                                      |
| Grok Build         | `grok`         | `--no-auto-update -p`                       | Add `--always-approve` before `-p` to let it use tools.                              |
| Augment Auggie CLI | `auggie`       | `--print`                                   | Sign in with `auggie auth login`. Some enterprise plans block it.                    |
| Cline CLI          | `cline`        | (none)                                      | Acts without asking; add `--plan` to plan only.                                      |
| JetBrains Junie    | `junie`        | (none)                                      | Run `junie` once to sign in, or export `JUNIE_API_KEY`.                              |
| Rovo Dev CLI       | `acli`         | `rovodev run`                               | Needs Rovo Dev credits. Add `--yolo` after `run` to skip asking.                     |
| Qoder CLI          | `qoder`        | `-p`                                        | Older installs use `qodercli`. Add `--yolo` to allow everything.                     |
| Kilo CLI           | `kilo`         | `run`                                       | Add `--auto` after `run` to let it act. Leave Model empty.                           |
| Letta Code         | `letta`        | `-p`                                        | Add `--permission-mode acceptEdits` to edit, or `--yolo`.                            |
| Pi                 | `pi`           | `-p`                                        | Acts without asking; add `--tools read` to only read.                                |
| Hermes Agent       | `hermes`       | `-z`                                        | Final answer only. Add `--yolo` before `-z` to skip asking.                          |
| Devin CLI          | `devin`        | `-p --`                                     | Needs a Devin account; trust the folder once by running `devin`.                     |
| OpenClaw           | `openclaw`     | `agent exec`                                | Runs commands without asking. Leave Model empty.                                     |
| CodeBuddy Code     | `codebuddy`    | `-p`                                        | Writes, commands and the network are blocked; `-y` before `-p` allows everything.    |
| Command Code       | `command-code` | `--skip-onboarding -p`                      | Read-only; add `--yolo` before `-p` to let it act.                                   |
| Deep Agents Code   | `dcode`        | `-q --no-stream -n`                         | Final answer only. Add `-S recommended` before `-n` for safe commands.               |
| gptme              | `gptme`        | `-n`                                        | Acts without asking.                                                                 |
| AIChat             | `aichat`       | `--no-stream --`                            | Use your configured model. Its tools and saved history settings still apply.         |
| LM Studio CLI      | `lms`          | `chat orchevia -p`                          | Text only. Leave Model empty.                                                        |
| ShellGPT           | `sgpt`         | `--no-md --no-cache --no-functions --`      | Text only, with functions and caching off. Leave Model empty.                        |
| MiMo Code          | `mimo`         | `run`                                       | May edit files and run commands. Leave Model empty.                                  |

A Custom CLI adds `--model <m>` before the extra arguments when Model is set, so
leave Model empty for CLIs whose model flag belongs after a subcommand (Goose,
Kiro CLI, Ollama, Crush, Factory Droid, Rovo Dev, Kilo, Hermes, OpenClaw, MiMo Code). The closing `--` on AIChat, ShellGPT, Ollama, LLM and Crush
keeps a prompt that starts with a dash from reading as a flag. Ollama and LLM only answer in text: they
cannot read or write files, so use them for steps whose answer is the output, such
as a draft, a summary or a translation of pasted text. These commands were checked
against each project's documentation in December 2026; Auggie, Cline, Junie, Rovo
Dev, Qoder and Kilo arrived in 0.5.3, Letta Code, Pi, Hermes, Devin and OpenClaw in
0.6.0, and CodeBuddy Code, Command Code, Deep Agents Code, gptme and MiMo Code in 1.1.0.

LM Studio includes the `lms` program. Run `lms ls`, then [load a downloaded model](https://lmstudio.ai/docs/cli/local-models/load)
with `lms load MODEL_KEY --identifier orchevia`, replacing `MODEL_KEY` with its key.
Check [one prompt](https://lmstudio.ai/docs/cli/local-models/chat) with `lms chat orchevia -p Hello` first. A different identifier belongs in the extra arguments.
This CLI profile follows the usual rules for external programs. For local-only
work use the direct LM Studio connection to this computer.

For [AIChat](https://github.com/sigoden/aichat/wiki/Command-Line-Guide) and
[ShellGPT](https://github.com/TheR1D/shell_gpt), configure the provider in a terminal first.
Ask a short question there, then check the profile. Leave Model empty. The provider you
choose can receive your prompts and charge for them. Use `uv tool install --with click shell-gpt`
for a new ShellGPT installation. ShellGPT 1.5.1 imports Click but a clean install can
leave it out. We checked both commands with a local test server and no live provider.

The Continue CLI is no longer developed and was removed in 1.1.0; a profile that uses it
keeps working. ForgeCode is left out: Atlassian's Forge CLI installs a program
with the same name (`forge`), so finding it on `PATH` could pick the wrong one.

Every CLI starts with `PWD` set to the step's working folder. OpenCode reads its
project folder from `PWD`; before 0.3.1 it could run in Orchevia's own folder.

Muse Code, both Google CLIs, and OpenCode run headlessly with text output,
their own permissions, and a fresh invocation for each step. The model is
optional. Leave it blank to use the CLI default. Antigravity also supports
profile effort. Orchevia records attempts and transcripts for these profiles.
Structured activity, provider-reported usage, managed session groups and profile
skill selection remain available for Claude Code and Codex.

## What an Agent Profile is

A profile is a persisted, inspectable recipe for invoking one CLI:

| Field                  | Meaning                                                                                                                                          |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Name                   | Human label, e.g. “Claude — Writer”                                                                                                              |
| Provider/CLI           | A built-in adapter or a custom CLI with an explicit executable                                                                                   |
| Executable             | Blank = auto-detect the adapter default on `PATH`; or pin an explicit path                                                                       |
| Model                  | Free-form, adapter-specific (e.g. `opus`); validated lightly since names evolve                                                                  |
| Speed                  | Normal, Fast where verified, or the CLI’s own settings for Claude Code and Codex                                                                 |
| Additional arguments   | Passed verbatim as argv (no shell); credential-like flags are rejected                                                                           |
| Working directory mode | Per-node directory (blank uses the workflow's repository directory), fixed profile directory, or inherit (explicit opt-in)                       |
| Default timeout        | 1–43200 s per run (12-hour cap; default 3600 s)                                                                                                  |
| Skills                 | Optional Claude/Codex skill names; leave empty for automatic CLI selection                                                                       |
| Permissions            | As for all AIs (the default), as set in the program, only what you name (Claude Code), or full access; see [Tool permissions](#tool-permissions) |
| Best for               | Optional description of the work this profile does well, shared with the drafting CLI                                                            |
| Role                   | Optional default mapping for template steps of one kind of work; see [Roles](#roles)                                                             |

Manage profiles under **Settings → AI agents**. **Check setup** sends a short
prompt using your plan. If you delete a profile, remap its workflows to another one.

## Roles

A role names a kind of work, never a tool for it: any step can use any profile,
so a Maker can make an image as well as code. Templates and generated workflows
give each step to the profile for its role; you can pick another one for each
role when you use a template, and for each step of a workflow.

| Role (stored as)                           | Shown as                        | For                                                     |
| ------------------------------------------ | ------------------------------- | ------------------------------------------------------- |
| `planning`                                 | Planner                         | Plans, outlines, briefs and prompts                     |
| `implementation`                           | Maker                           | Making what a step asks for: code, documents, files     |
| `writer`                                   | Writer                          | Writing and translating: posts, copy, emails, captions  |
| `researcher`                               | Researcher                      | Research on the web and in documents, with sources      |
| `analyst`                                  | Analyst                         | Data and numbers with Python, and charts                |
| `designer`                                 | Designer                        | Images, illustrations and other visual work             |
| `fastReview` / `deepReview`                | Quick / Thorough reviewer       | A quick or a careful check: correctness, facts, numbers |
| `workflowGenerator` / `workflowAssistance` | Workflow generator / assistance | Drafting and improving workflows                        |
| `generalPurpose`                           | General purpose                 | Anything else                                           |

Until a profile takes Writer, Researcher, Analyst or Designer, its steps use your Maker
(`implementation`) profile, then your General purpose one. Every other role without a profile
uses General purpose (v1.2.0), so one agent is enough to start. **Settings → AI agents → Profiles for every kind
of work** adds the missing ones on the CLIs you have.

### Choose between helpers

Give profiles distinct names. In **Best for**, describe a specialty in one
line of up to 160 characters, such as “Short client emails in French” or
“Check prices and dates against pasted notes.” This text goes to the AI
drafting a workflow. Leave out private details and credentials. It does
not install a skill, grant tools or change the command used to run a step.

In **Settings → Playbooks → All repositories**, choose **AI helper role**
and a profile. **Automatic** restores normal role matching. New drafts can
ask for a particular profile by name. Check each choice in **Proposed steps**
before saving. Existing workflows retain their saved bindings.

## Configure a profile

1. Install and authenticate the CLIs yourself (e.g. `claude` from Claude Code,
   `codex` from Codex CLI) and verify they work in a terminal. Orchevia reads your
   login shell's `PATH` at startup and on **Look again** in AI agents, so CLIs installed through nvm, fnm, Homebrew or `~/.local/bin` are found
   even when the app is launched from the desktop menu. When Orchevia is started from
   a terminal it keeps that terminal's `PATH` (including `nvm use` changes). Set the
   profile's executable to a full path to bypass lookup.
2. In **Settings → AI agents**, pick a CLI and choose **Use this AI** or **Add another**.
   You can set a model, speed, working directory mode and timeout.
3. Add an **AI step** in a workflow, pick the profile, write the prompt, and
   run explicitly with ▶ Run. Use **Show the exact command** to see the exact argv. It follows
   what you change in the step and in the AI until you hide it, and you can copy it.

Command shapes (built by the adapter, never by the engine or UI):

- Claude: `claude -p --output-format stream-json --verbose [--model <model>] [--effort <level>] [--settings <speed JSON>] [permission flags] [extra args…]`, prompt on stdin
- Codex: `codex exec --json [--model <model>] [--effort <level>] [--service-tier <tier>] [permission flag] [extra args…] -`, prompt on stdin
  ([older versions](#new-and-old-versions-of-codex) get `-c model_reasoning_effort="<level>"` and `-c service_tier="<tier>"`)
- Muse Code: `muse exec [--model <model>] [--reasoning-effort <level>] [extra args…] -- <prompt>`
- Antigravity: `agy [--model <model>] [--effort <level>] [extra args…] --output-format text --print=<prompt>`
- Gemini CLI: `gemini [--model <model>] [extra args…] --output-format text --prompt=<prompt>`
- OpenCode: `opencode run [--model <provider/model>] [extra args…] -- <prompt>`
- Custom: `<executable> [--model <model>] [extra args…] <prompt>`

Claude and Codex nodes decode the structured stream into the final response
(conditions, handoffs and templates see only that text), the readable activity log,
and CLI-reported usage (tokens; USD for Claude). If a profile's extra arguments set
the output format themselves (`--output-format` for Claude, `--json` for Codex), the
node uses the text form instead (`claude -p --output-format text …`,
`codex exec … - [extra args…]`) and Runs notes that no usage was reported. A Claude
profile with its own `--input-format` keeps the previous invocation
(`claude -p <prompt> --output-format text …`, prompt as an argument). A stray
non-JSON line (for example from a wrapper script) is kept in the activity log
instead of failing the node; session-group turns stay strict. Workflow generation
and assistance always use the text form.

Optional effort maps to `--effort` for Claude and [Antigravity](https://antigravity.google/docs/cli/commands/effort/),
`--reasoning-effort` for [Muse Code](https://dev.meta.ai/docs/muse-code/configuration/)
and `--effort` or `model_reasoning_effort` for [Codex](#new-and-old-versions-of-codex). Custom adapters leave effort to the CLI. Selected skills are prefixed
to the prompt as `/skill-name` (Claude) or `$skill-name` (Codex).
**Check setup** sends one short prompt with the profile, in a temporary folder,
at its effective permission level: program installed (and its version), signed in
and answering, reads a file in its working folder, and edits one without
asking. A signed-out CLI, a usage limit, a timeout and refused tools each get
their own message and fix. Under CLI settings a refused edit is a warning (steps
that edit will be refused); under Full access it is a failure, because it means
the CLI no longer honours the permission flag headless. Custom CLIs are judged on
their reply only. Verify a selected skill with a small workflow run. Personal and fixed-directory skills are discovered locally;
plugin, synced, and per-node project skills can be entered by name.

Orchevia keeps the outcome and time of the last check of each profile on this computer.
**Check again** appears when the profile, the path or version of its CLI, or the
signed-in account changed since. Only the outcome, the time and short codes for those
settings are kept. A remembered check never replaces the checks before a run.

### New and old versions of Codex

Codex 0.180 has `--effort` and `--service-tier` for how much it thinks and for its speed. It warns
about the settings that did the same before, `-c model_reasoning_effort="high"` and
`-c service_tier="fast"`. An older Codex refuses the new options.

So Orchevia asks the program with `codex exec --help` before the first command that needs one of
them, and sends the new option only when the program lists it. This starts no task and asks no
model. The answer is kept while Orchevia runs. Orchevia asks again when the program file changed,
and after **Look again**. The starters of version managers such as mise, asdf and Volta can start
another version for each folder, so Orchevia asks them again after a minute. When the program does
not answer within five seconds, the command has the older settings.

Codex takes `--service-tier` only for a new conversation. When steps share a conversation, its next
turns get `-c service_tier="…"`, which Codex still takes there.

An additional argument that sets the same thing twice is refused before the run, in both forms.

### Files that you choose for a run

A step works in one folder. When a workflow asks for a file, several files or a folder, or you add
files to a task on Home, the AI may also read exactly those:

- Claude Code gets a rule for reading each of them, on top of its own settings. It is not needed
  with Full access, and not added when the profile sets its permissions itself.
- A model of an AI service gets them when its profile may read files.
- Codex reads the whole disk by itself. Other programs decide for themselves.

This opens nothing around a chosen file, and does not let the AI change it. Files with keys or passwords, such
as `.env` and `.ssh`, stay closed. A path from a mail, a website or another AI is never a choice of
yours, so it opens nothing. A file that a watched folder brings may be read.

Some names cannot be used as they are. A line break in a name, or a space at its beginning or end,
would get lost on the way to the AI. With `*` or brackets in a name, a rule of Claude Code would
allow other files too. Orchevia refuses such a file when you choose it and again before the run, and
says which one it is. Rename the file, then choose it again. A path that you write yourself counts
as you wrote it, so take away a space at its end that does not belong to the name.

Claude and Codex receive the prompt on **stdin**, so prompt text can never become
flags, is not limited by the operating system's argument size (128 KiB per argument
on Linux), and does not appear in process listings. Previews show
`<prompt via stdin, N chars>`. Custom CLIs receive it as the final argv element.

## Profile speed

New Claude Code and Codex profiles request **Normal**. **CLI settings** preserves
the CLI’s own choices, including existing speed flags in older profiles. To use
profile speed instead, remove any conflicting settings in **Additional arguments**.
Claude accepts a single `--settings` value, so keep **CLI settings** if you pass
your own settings file or JSON.

To request **Fast**, select a model and choose **Check if Fast works**. The
desktop app asks the detected CLI about that model and signed-in account without
sending a prompt. It checks again when you save. Fast stays unavailable for a
custom executable, conflicting model or provider overrides, an unverified
account or the browser preview. Fast may consume more credits or plan allowance.
It leaves the model, reasoning effort and timeout alone.

The adapter applies these choices to each invocation, including new and resumed
sessions, without writing CLI configuration. [Claude Code](https://code.claude.com/docs/en/fast-mode)
gets `--settings '{"fastMode":false}'` for Normal or `--settings '{"fastMode":true}'`
for Fast. [Codex](https://learn.chatgpt.com/docs/config-file/config-reference)
gets `--service-tier default` or `--service-tier fast`, and an
[older version](#new-and-old-versions-of-codex) `-c 'service_tier="default"'` or
`-c 'service_tier="fast"'`.
A provider may fall back to standard service. **Runs** shows the requested and
reported speeds separately. The effective speed is unknown when the CLI omits
it, including in Codex JSONL output that reports only token counts.

## When an AI does not answer

An AI can reach the limit of its plan or be signed out in the middle of a run. Under
**If it does not answer, ask** you choose another AI that does the step then. You find the
choice in **Settings → AI agents** when you add or edit an AI: under **More settings** for a
program, and under **Name, kind of work and more** for an AI service. **Nobody, the step fails**
is the default.

The second AI gets the same text as the first one, with the files and pictures of the step. Choose
one that may see it. When the first one works on this computer and the second one does not,
Orchevia says so next to the choice.

These reasons count:

- Its program is not installed on this computer.
- It is signed out.
- Its plan reached its limit.
- It has no credit left.
- Its key is missing or not accepted, or it cannot use the chosen model.
- The service is too busy, has a problem of its own or cannot be reached.

The last reason can pass by itself, so the first AI gets its usual tries before the second one is
asked. The others do not pass, and the second one is asked at once. It then gets as many tries as
the step has. The limit **AI attempts in one run, at most** counts the tries of both. No try begins
when the tries before it used up what the run may cost. The run waits then, and goes on with the same
AI after you raise that limit.

The second AI is not asked:

- after a bad answer, a failed check, a refusal, a time-out or a step that you stopped;
- when the first one already used a tool or changed something. Claude Code, Codex and the AI
  services report what they do. Of every other program Orchevia looks at the folder of the step
  before and after. When a file there changed, something was added to Git, the folder is too large to
  look through, or the program may work anywhere on this computer, nobody else is asked. The same
  holds when something is different in a folder of packages or of a cache, where other programs write
  too. What such a program did on the internet cannot be seen;
- in a step with a name under **Keep one conversation**, because only the first AI knows that
  conversation;
- when [what may leave this computer](./security.md#what-may-leave-this-computer-v120) does not
  allow it for this step. The step then fails with the first reason and says why nobody else was
  asked;
- in a dry run, in a test of one AI, for drafts and repairs, and for the notes that a workflow
  keeps;
- when it does not answer either. Nobody comes after the second one.

An agent that works in its own system, such as an assistant of another company, never has a second
choice and never is one: nobody can see here what it already did.

In **Runs** the step says who did it and why, for example “Claude reached its limit, so Ollama did
this step.” The part [Checks in this run](./execution.md#what-is-certain-v120) lists the same, and
the costs count for the AI that did the work. When other AIs check the answer, the one that wrote
it is not among them.

The second AI also counts before a run: in
[what a workflow can touch](./execution.md#what-a-workflow-can-touch), in the check before a run and
in an approval that covers what comes after it. When you change the choice, an approval that learned
asks you again. The choice belongs to the AI on your computer and is not part of a workflow that you
export or share. When you delete an AI that is a second choice, that choice is cleared.

## Tool permissions

Headless Claude Code and Codex cannot stop and ask for permission while a workflow
step runs, so what they may do is decided up front, once. Orchevia passes it only
as command-line flags for that run. It never writes `~/.claude/settings.json`, Codex
config, or any project settings file, because those also govern your interactive
sessions.

### What your AIs may do (app-wide)

**Settings → AI agents → What your AIs may do** holds one choice for every AI that is set
to **As for all my AIs**, which is what new ones and every one saved without an
explicit level use:

- **Allow everything, always** (full access) lets Claude Code and Codex
  run commands, change files and call tools without prompting.
- **Only what is allowed in the program** leaves permissions to the CLI. A tool
  those settings disallow is refused and the step fails.

Until you choose, the app default means the CLI's own settings, so upgrading
widens nothing. The setup wizard asks on its **Safety** step. Starting a run,
using a template or importing one asks once more while nothing is chosen, and that
question can also switch profiles that kept their own allow-list (for example from earlier **Allow these** choices) back to the app default. **AI agents** lists
the profiles that set their own level and can make them follow the app default.
The choice is stored as the `agents.permissionDefault` setting (`cliSettings` or
`fullAccess`).

### Profile levels

**What it may do** in the form of an AI gives it its own level, which then wins over
the app-wide choice:

| Level                         | Claude Code                                     | Codex                                        |
| ----------------------------- | ----------------------------------------------- | -------------------------------------------- |
| As for all my AIs (default)   | the app-wide choice above                       | the app-wide choice above                    |
| As set in Claude Code / Codex | no flag                                         | no flag                                      |
| Also what I name              | `--allowedTools <rules>` on top of the settings | not offered: Codex has no tool allow-list    |
| Full access                   | `--permission-mode bypassPermissions`           | `--dangerously-bypass-approvals-and-sandbox` |

- **As for all my AIs** resolves, before each run, to Full access or the CLI's settings.
  A Custom CLI, or a profile whose extra arguments set permissions themselves (for
  example `--permission-mode acceptEdits`), keeps its own behaviour: no flag is
  added. Runs, schedule trust checks, command previews and workflow generation all
  use the resolved level.
- **As set in the program** keeps the CLI's own settings even when the app-wide
  choice is full access. Headless `claude -p` still refuses any tool the settings
  do not allow; it does not apply `defaultMode: bypassPermissions` from a project's
  `.claude/settings.local.json`. Codex `exec` without a sandbox setting is
  read-only.
- **Also what I name** lists Claude Code allow rules: a tool name (`Edit`, `Write`), an
  MCP server (`mcp__<server>`) or one of its tools, or a tool with a specifier
  (`Bash(git status *)`, `WebFetch(domain:example.com)`). What the Claude Code
  settings already allow still applies. Rules are validated: at most 64, no
  duplicates, no commas or nested parentheses, and nothing that looks like a
  credential.
- **Full access** skips every permission check, for this profile only. Never the
  default. A workflow whose Agent nodes run with full access (this level, the app
  default resolved to it, or extra arguments that bypass checks, such as
  `--dangerously-skip-permissions`) lists **Run AI CLI with full access** among its
  automation risks, and its schedules need the per-schedule trusted opt-in.

While a profile uses **Also what I name** or full access, extra arguments that
set permissions themselves (`--permission-mode`, `--allowedTools`,
`--dangerously-skip-permissions`; Codex `--sandbox`, `--full-auto`) are rejected.

## Abilities from your own setup

A workflow step runs your own Claude Code or Codex, so it already loads what you set
up for them: Claude Code its MCP servers, claude.ai connectors, skills, plugins and
`~/.claude/CLAUDE.md`; Codex its MCP servers, plugins and `~/.codex/AGENTS.md`. Two
things do not carry over to a headless run on their own, and **Settings → AI agents
→ Abilities from your own setup** (also the setup wizard's **Abilities** step)
decides them once:

- **Your browser (Claude in Chrome).** `claude -p` starts without Claude in Chrome.
  With the switch on, Claude Code steps run with `--chrome`, so they can open pages
  and act in the browser you are signed in to. Below full access the browser's
  tools (`mcp__claude-in-chrome`) are allowed for those runs. A profile can choose
  for itself in Agents (**Browser**: app default, on or off): **Off** passes
  `--no-chrome`, and a profile following an app that leaves the browser off gets
  no flag, so your Claude Code settings decide. `--chrome` or `--no-chrome` among a
  profile's extra arguments wins. Turning the browser on asks first and names the
  enabled schedules and watchers that will use it unattended (their trust was given
  before, so they do not ask again), and a workflow whose steps use the browser
  lists **Use your browser and its signed-in sites** among its automation risks.
- **What steps may use without asking.** Under full access, everything. Otherwise a
  connector, MCP server or web tool works in a step only when your Claude Code
  settings allow it, or when you allow it here: each connector has a switch, and
  **Allow all** covers the rest. Allowed rules reach profiles that follow the app
  default as `--allowedTools` on top of your settings (one at **As set in Claude Code** gets none; one at **Also what I name** keeps its own list, and
  **Allow these** copies them into a profile's new list, where they stay
  when you later turn them off here). Anything allowed
  that the list does not show (not found yet, renamed or removed in Claude Code)
  stays listed with **Remove**. Like Claude Code's own allow rules, a rule names a
  server, not its definition; servers a project adds stay unconnected until you
  approve them in Claude Code. Codex has no allow-list, so its approval settings or
  full access decide.

**Find what my agents can use** runs only `claude mcp list`, `codex mcp list --json`
and `codex plugin list` (which start your MCP servers to check them) and reads
`~/.claude/settings.json`, the browser extension's native messaging host and your
skill folders. It sends no prompt and changes no CLI settings. Each server is shown
by its program and address only: arguments, URL paths and credentials never reach
the window. Servers you added for one project appear when a step runs in that
project, not in this list.

After a **Find** whose listing ran, Orchevia also compares the MCP servers your
Agent steps require (`requiredTools`) with what Claude Code lists, and names any it
does not list, with the connector it became when only a copy number changed:
reconnecting a claude.ai connector can rename it, for example from
`claude_ai_Atlassian_Rovo_2` to `claude_ai_Atlassian_Rovo`. Update those steps' required tools and prompts.

The choice is stored as the `agents.abilities` setting:
`{"browser": true, "allowedTools": ["mcp__claude_ai_Slack", "WebFetch"]}`.

## Claude Code results

When background work finishes, Claude Code can send another result. Orchevia uses
the latest answer. If the final message is blank, it keeps assistant text from
the same turn. A turn with no answer stays incomplete. If the program stops at a
limit, you can still read the partial answer. A later message cannot turn a
refused tool call or a damaged stream into a successful step.

## Refused tool calls

Headless `claude -p` never asks for permission. A tool that the Claude Code
settings do not allow is refused, the model carries on without it, and Claude's
final result still reports success. Claude lists the refusals only in that
result's `permission_denials`, so Orchevia reads them:

- A non-empty list fails the Agent node with the failure kind `permissionDenied`.
  Failure routes and run recovery behave as for any other agent failure. The node
  is not retried automatically, because the same profile would be refused again.
- The error names each refused tool and the allow rule that would admit it: an
  MCP tool suggests its server rule `mcp__<server>`, a Bash command suggests
  `Bash(<command prefix> *)` for each command in the line (`git status`,
  `pnpm test`, `touch`), and any other tool suggests its own name (`Write`).
  Heredoc bodies (`cat <<'EOF'` … `EOF`) and redirections (`2>&1`) are data, not
  commands, so they never become rules.
- The refusals stay in the node's structured result. Runs marks the step **tools
  refused**, lists each refused call with its suggested rule, and offers two
  fixes after you confirm: **Allow everything, always** (the app-wide full
  access choice, which also switches this profile back to the app default) or
  adding the missing rules to the step's profile. A model that is refused one tool
  often tries another next time, so allow-lists can take several rounds; full
  access ends them at once. Then choose **Go on from this step** in the run. The confirmation also lists any saved
  allowed tools that switching the profile to **Also what I name** applies again. A
  profile whose extra arguments set permissions itself (for example
  `--allowedTools`) is not changed automatically: move those rules into **Also what I name** first.

Text-output invocations (a profile whose extra arguments set `--output-format` or
`--input-format`, and workflow generation) have no result event, so refused
tools there go undetected. Runs says so in the step's output note.

Codex has no equivalent signal. In `codex exec --json` (checked with Codex CLI
0.162.1), a command blocked by the sandbox produced no `command_execution` item
and no error event, and the turn ended with `turn.completed`. Only the model's
own message said that the command failed. Orchevia does not guess from that text.

## Prompt composition

Agent prompts are small deterministic templates:

- `{{workflow.name}}`, `{{workflow.id}}`
- `{{run.date}}` — the day the run started, as `2026-12-24`
- `{{run.time}}` — the time it started on this computer, as `08:30` (1.5.0)
- `{{run.weekday}}` — the day of the week in English, as `Monday` (1.5.0)
- `{{run.id}}` — the current run's unique ID, useful for [run outputs](./workflow-schema.md#run-outputs)
- `{{node.<id>}}` / `{{node.<id>.output}}` — stdout of a completed upstream node
- `{{node.<id>.output.<field>}}` — one field of a result that is a JSON object ([details](./workflow-schema.md#picked-values-and-fields-v120))
- `{{node.<id>.status}}`, `{{node.<id>.exitCode}}`
- `\{{` escapes to a literal `{{`; missing variables fail the node listing the names

There is no expression language, no conditionals, no script evaluation — by design.

### The rules of a workflow (v1.3.0)

**Rules for every AI step** in the settings of a workflow is one text that each of its AI steps gets
before its own task. Write there what holds for all of them, such as the tone, the words to use or
what to leave alone, instead of repeating it in every step. The names in `{{…}}` work as in a task,
except for the results of steps: the first step has none yet.

- An AI step says that the rules come first, shows them, and can leave them out.
- They reach every kind of AI in the same way: a program on this computer, a service on the web, and
  the second choice that steps in when an AI does not answer. When an answer has to be written once
  more, the AI gets them again.
- An AI that only checks the answer of another one does not get them, also not when the other one
  quotes them. It is told that there were rules which it does not see, so that it does not take the
  effect of one for a mistake. The AI that corrects or defends its own answer has them.
- What Orchevia itself asks an AI for does without them: drafts, summaries of a memory, and checks of
  feedback.
- **What the AI gets** shows them, and so do the texts of a finished run. Private words in them are
  hidden like in a task.
- A new text counts as a change of every step that gets it: for tests on past work, for approvals
  that go on by themselves, and for the ways on after a failed run.

## What Orchevia stores (and does not)

Stored locally in SQLite (`agent_profiles`, `known_folders` tables):

- profile configuration (adapter, model, args, directory mode, timeout, role,
  permission level and allowed tools)
- recently used project folders (paths only, local-only)

Orchevia has no credential configuration fields and does not save environment
dumps. Extra args reject credential-like flags. Run history stores stdout/stderr
without a general secret scrubber, so tool output or pasted prompt text can still
contain sensitive information. Inspect it before sharing. Since v0.2.0 each agent
result also keeps a short digest of the CLI's events (changed file paths, shell
commands and their exit status, its task list), and feedback you send during a run
is stored with that run; both are deleted with the run.

## Privacy implications

Invoking a profile runs a third-party CLI that **may send your prompt and repository
content to its own provider** according to that tool's behavior. Orchevia cannot make
Claude/Codex offline and does not claim to. The Agents UI and node inspector surface
this before every run; approval gates let you review plans before implementation runs.

**What the AI gets** in an AI step shows the exact text and where it goes. You can choose that personal
data is hidden first, or that nothing leaves this computer. A program that opens files by itself, such as
Claude Code or Codex, reads them as they are. See
[what may leave this computer](./security.md#what-may-leave-this-computer-v120).

## Recommended setup

The setup wizard offers the same jobs for every selected tool it finds.
For example, if your work calls for a Planner, you can choose
`Claude Code — Planner`, `Codex — Planner` or `Gemini CLI — Planner`.
Open **What will each helper do?** to compare models before saving.
You can limit setup to one tool. Text-only tools get the same roles, but need
pasted input for work that would otherwise require files or web access.

For an existing installation, open **Settings → AI agents → Profiles for
every kind of work**. Review the missing profiles for one or all installed
tools. Adding them fills gaps across all 11 roles. Your existing profile
names, choices and saved workflows stay intact. Automatic choices for new
drafts and templates can change as you add profiles. Use **Playbooks** to set
a preferred profile per role. In a template or a workflow step, matching roles
appear first and you can still select another profile.

When the signed-in CLI lists them, the quick review and general roles
prefer Codex Sol or Claude Sonnet. Planning, research, deep reviews and
workflow generation prefer Codex Astra or Claude Fable. Other roles use
the listed Codex default or prefer Claude Opus. If the CLI cannot confirm
a signed-in list, new helpers use its own model setting. Edit **Model**
to pin an ID independently of the profile name. Saved helpers keep their
model and effort when you refresh.

## Profiles in imported templates

Importing a template into the library can preserve logical roles without choosing
machine-local profiles. When you use the template, an explicit profile is kept;
otherwise an enabled global manual/accepted role preference is used, then the
first configured profile with that role in alphabetical name order, then (for
Writer, Researcher, Analyst and Designer) the Maker or General purpose profile. The
**Use** dialog shows the profile each kind of step will use and lets you choose any
other; a kind of step with no profile at all waits for your choice instead of
silently choosing another CLI.

The creation notification lists the selected profiles. Select an AI step to
see its effective profile, CLI, model and effort in the inspector. A blank model
or effort means the CLI default for that setting. A missing profile or unresolved
role is shown explicitly; there is no hidden runtime profile fallback. Selecting a
profile manually removes the unresolved role before autosaving.

## Context reuse and handoffs

Agent nodes optionally reuse Claude/Codex context using named session groups and
pass selected bounded outputs to other agents. See [workflow cost controls](workflow-costs.md)
for isolation, retries, CLI constraints and measurement. New helpers follow the CLI’s effort setting. Adding helpers preserves existing profiles.
