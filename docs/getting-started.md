# From your first run to a reusable workflow

Orchevia connects the AI tools you already use into a visible sequence, for code
and for everyday work: a YouTube script, a trip plan, a weekly briefing, customer
replies. The first screen starts with a real task from your work; you choose when to
run and where a human decision belongs.

## Install the app

Choose the file for your computer. Each link is the latest release.

- **Debian, Ubuntu and systems based on them:** download
  [the .deb file](https://github.com/iazaran/orchevia/releases/latest/download/Orchevia-linux-x86_64.deb), open a terminal in that folder and run
  `sudo apt install ./Orchevia-linux-x86_64.deb`. To get updates through `apt`, use
  the [install script](../README.md#debian-and-ubuntu) instead.
- **Mac:** download the file for
  [Apple silicon (M1 or newer)](https://github.com/iazaran/orchevia/releases/latest/download/Orchevia-macos-arm64.dmg) or
  [Intel](https://github.com/iazaran/orchevia/releases/latest/download/Orchevia-macos-x86_64.dmg), open it and drag Orchevia to Applications. If
  macOS blocks the first start, see
  [First start on a Mac](../README.md#first-start-on-a-mac).
- **Other Linux:** download
  [the AppImage](https://github.com/iazaran/orchevia/releases/latest/download/Orchevia-linux-x86_64.AppImage), run
  `chmod +x Orchevia-linux-x86_64.AppImage` and open it.
- **Windows 11 (preview):** follow the [Windows page](./windows.md).

The Linux files need an x86_64 (Intel or AMD) processor. They are built on Ubuntu
24.04, and older systems may not run them.

## See a first result

The welcome screen asks what your work is. Choose up to three kinds for examples that
fit you, or **Skip** to go straight to Home. **Show all kinds of work** reveals the full
list. **Try an example** shows how Orchevia finds overdue invoices and writes reminders
using made-up data. It needs no AI or account and sends nothing. Close the example to
return to your choices.

Orchevia begins in the **Simple** view, whatever work you choose. **Advanced** is at the
top of the sidebar, and you can change this [at any time](#simple-and-advanced).

**Show me what it can do** offers a few tasks from your work, such as an
answer to a guest or a reminder for an open invoice. Choose one: a made-up text is
already there, or paste your own. **Do it now** runs it once with your AI, which only
gets that text. You read the result on the same screen. Nothing runs before you choose
the button.

No AI yet? **Connect an AI** opens a window for it over the page where you are, and what
you wrote stays. **These work without an AI** names what you can do at once.

**Look at a folder or this computer** offers a ready sample instead. **What will run**
names the workflow, the tool, the folder and what it may do.

| What Orchevia finds                              | What the sample does                                                                                   |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------ |
| Claude Code or Codex, signed in                  | **Explain a Project**: what the folder you choose is, how it is organized and three next steps         |
| No AI tool, and you choose a Git project         | **What Changed in a Project**: the branch, files that are not committed yet and the ten latest commits |
| No AI tool, and no folder or one without commits | **Check This Computer**: the system, the free space and which common tools your workflows can use      |

- Every sample only reads. The AI sample runs one step with a helper named
  **Claude Code — Reader** or **Codex — Reader**: Claude Code gets only its file
  reading tools, and Codex runs in its read-only sandbox. This holds even if you
  later allow full access for all helpers.
- The AI step uses your own plan, and what it reads goes to your AI provider. The
  samples without AI send nothing. Choose **No AI** if you prefer those.
- The result shows on the same screen and in **Runs**. **Change this workflow**
  opens the sample in the editor: it is an ordinary workflow, also available in
  **Templates**. **Describe your own work** starts a new one.
- **Answer setup questions** opens the setup described
  [below](#add-the-tools-you-need). **Skip** goes to Home. You can do both later from
  **Get set up** on Home. Until you answer, each AI tool follows its own permission
  settings, system notifications are off and no app is connected.

## Try an example with made-up invoices

**Try an example** is on the welcome screen, on **Home** until you have a run of your own, and
always on the page **Templates**. It needs no AI, no account and no app. Orchevia goes through five made-up invoices with
fixed rules and shows at once what came of it: two reminders are ready, one invoice needs a due date,
and nothing was sent.

Nothing of the example is kept: no workflow, no run and no file. **Use it with your own invoices** opens
the setup of the template. There you choose where they are: in a table file or in
[a business app](./business-apps.md#reminders-for-the-invoices-in-your-app).

## See what is new, without any setup

**Show what is new in a folder** and **Collect new headlines** need no AI, no account
and no workflow. You find them on the first screen, on **Home** while you start, in
**Automations** and in the search (**Ctrl/⌘ + K**).

1. Choose a folder such as Downloads, or write the address of a website. You see at once
   what is there: names, sizes and dates, or headlines with their links.
2. Choose **Look again** later. Only what came since the last look is shown as new.
3. If you want to hear about it by itself, choose **Tell me when something new comes**.
   New names or headlines then come to your **Inbox**.

Orchevia only looks. It never opens, moves or changes your files.
[What counts as new, and what happens in a pause](./scheduling.md#new-files-and-headlines-without-setup).

## Try a run with an approval

You can search the 73 built-in templates by the job you want to do.

1. In **Templates**, choose **First Workflow**, then **Create workflow**. It needs
   no AI account.
2. Choose **Run** and check the workflow name at the top of the form.
   Choose **Start run** to execute the local echo commands. To see first what a
   workflow would do, choose **Rehearse**: messages and changes are held back.
3. Orchevia opens **Runs** at the new run. Open **Print a message** to see
   `Hello from Orchevia`, then choose **Approve & continue**. The run succeeds
   and **Finish the run** shows `Approval received`. Select **Show on the map** to
   see the graph saved with the run. On a small screen, use the **Minimap**
   button under the zoom controls to hide or show the overview. Orchevia remembers
   your choice.

While a workflow runs, select its name above the page to open its details.
If several runs are active, choose one by name and start time. Home has its
own **Running now** list. On a Home workflow card, select the status to open
that run. The separate **Run** button starts a new one. The Workflows list
marks running and paused work next to the workflow name.

To try Simple JSON, paste [hello-workflow.json](./examples/hello-workflow.json)
into a new workflow's **More → Edit as JSON** editor.

Contributors can use `pnpm dev` to explore the UI. That browser demo simulates
commands; `pnpm tauri dev` and the installed desktop app execute them.

Orchevia opens on **Home**: type what you want done and choose **Draft a
workflow**, or pick a kind of work. **For you** lists the workflows and ideas that
fit the work you told setup about. Home also shows what is running (with each
run's current step), what needs you (approvals, failures, findings), what runs
next, the last two weeks of runs and this month's usage; every figure opens the
page it comes from. **Ctrl/⌘ + K** finds any view, workflow, template or recent
run from anywhere.

Choose **Review a pull request** or **Investigate a bug** to fill in an editable
goal. You can describe work in any field. In **Templates**, choose **Start from
scratch** to open a blank workflow. Under **Your workflows**, select a graph or
name to edit one of your six most recently updated workflows. **Run** opens
its run setup separately.

![Home with the question what you want done, a note that waits, the next start and shortcuts](./images/home.webp)

## Do a task once, then let it repeat

You do not need a workflow to begin:

1. On **Home**, write what you want done, add files if it needs any, and choose **Do it now**. Your AI starts at once, and **Runs**
   shows its answer. The AI of the role **General purpose** does it, with the permissions that you gave
   it. When no AI has this role, Orchevia asks you once which one does your tasks. Below the box you
   read who does it and where it works; **Change** chooses another one. Files go into a new folder of
   this task, or into the folder of the AI when you gave it one. When you press one of the ideas and
   the box already has a text, Orchevia asks before it replaces it.
2. Is the answer almost right? Write below the report **What should be different?**, such as
   "shorter" or "in French", and choose **Do it again with this change**. The same AI gets your task,
   its files, this answer and your words, and gives a whole new answer in a run of its own. You can do that
   as often as you like: each change starts from the newest answer. When the first answer left files in
   its folder, the AI works on with them there, so only one change at a time can work in that folder.
   When the AI may do something else than when you opened the page, Orchevia says so and waits for you.
3. Was it good, and do you need it more often? Choose **Let it repeat** below the report. Your
   changes are already in the task.
4. Is something different each time, such as a link or a name? Press **Ask me for “…”**, or select the
   words and press **Ask me for the words I select**. Orchevia then asks for it at every start.
5. Choose when it starts: every day, every week, when something happens (a new mail, file or page), or
   only when you start it. The next page has the details filled in. When the task had files, the first
   choice is **When a file in the folder is new or changed**: it then reads only those files, not the
   ones from before.

A task that you do not keep stays out of your workflows. It is only in **Runs**, until you delete it
there. Work that comes back, with several steps or with your yes in between, is better as a workflow:
choose **Build with AI** instead.

**Time given back** on Home shows what your workflows saved you. Select it and say how long you would
need by hand for one run. Orchevia multiplies that by the runs that worked in the last 30 days.
Rehearsals and runs you deleted do not count. The answers are kept on this computer. They are not a part of
the workflow or of an export, but your connected browsers show them too.

### Workflow reliability

On **Home**, open **Workflow reliability** after a run. Choose **Last 7 days** or **Last 30 days**.
Both start at local midnight and include today. A run belongs to the day it started. The report
uses saved history on this computer. Deleted runs stay out. It also works in a paired workspace.
A browser that sees only shared summaries has a separate overview of the runs shared with it.

- The weekly figures and the report count a workflow once, including its child steps.
  Real manual and automatic starts count. Practice, rehearsals and private tests stay out.
- Workflows with the most failures in a row come first, then the most failures overall.
  A success ends a streak. Choose **Open last failure** to see the steps in Runs. This button
  needs desktop 1.4 or newer and a saved run that version can open.
- The success rate counts successes out of successes and failures. Cancelled, waiting and
  running work stays separate. The median uses the same finished runs when both times make
  sense. It includes approval waits. The numbers beside it say how many had times.
- **Save report as CSV** reads the history again and saves all rows on this device. The row numbers match the
  current display and can change on the next report. The file has dates, time zone, totals,
  whole percentages and milliseconds. Names, run IDs, inputs and results stay out.
- A missing rate or time stays blank in the file. A count of unreadable runs refers to the
  whole period. A run without a readable start belongs to no period. When history cannot be
  read, try again before saving. Future starts wait until the clock catches up.

## Everyday helpers

**Templates → Everyday helpers** holds nine workflows that start by themselves:

| Helper                                  | Starts                        |
| --------------------------------------- | ----------------------------- |
| Morning News Brief                      | every weekday at 8:00         |
| A Draft Reply for Every Mail            | when a mail arrives           |
| Invoices from Mail into a Table         | when a mail arrives           |
| Tell Me When a Page Shows It            | when a page changes           |
| Notes from Every New Article or Episode | when a site has something new |
| Posts for Every Channel When I Publish  | when a site has something new |
| A Welcome Letter for Every Booking      | when a mail arrives           |
| A Table from New Documents              | when a file arrives           |
| Is My Website Up?                       | every 15 minutes, needs no AI |

1. Choose **Use template**. **Start by itself** is on. Choose the folder when it asks for one.
2. **Create and set the start** opens the form of the start with what is known already. Fill in
   the rest: the mailbox, the site or the page. **Try it now** shows what it finds.
3. Read what it can touch and save.

Nothing is sent to anybody except you: replies and posts are drafts that wait for you. **Where should
it tell you?** offers your Inbox first; choose a phone, chat or email service there if you want its
messages outside Orchevia. When you
switch **Start by itself** off, or close the form of the start, the workflow is saved and you start
it yourself. Every template that you export or import can carry such a start.

You do not have to set a language. A draft for a guest who writes in French is in French, and the
note for you is in the language of the app. To change it, choose another **Language of the results**
in the form of the template or later in the settings of the workflow. Read more in
[Languages](./languages.md#language-of-the-results).

## Turn a few notes into a follow-up

After [setting up an AI](#add-the-tools-you-need), open **Templates** and
search for **Notes to a Follow-up Email** and choose **Use template** on its card. Check the Writer and leave **Project
folder** on its own workspace. Choose **Create workflow**, then **Run**.
Paste a few lines under
**Your notes**. Try this fictional example.

> Alex will confirm the venue by Friday. We agreed on a morning event.
> Someone still needs to arrange lunch.

Choose **Start run** and read **Draft a follow-up** in Runs. Check that the
email keeps Friday with Alex and marks the lunch owner as unknown. Review
the output before copying it. The template has one AI step and no send step.
Use notes you can share with your AI provider.

## Draft and refine a workflow

1. On **Home**, **Workflows** or **Templates**, choose **Build with AI**. It is the button in
   amber and pink. Describe your work in your own words, or open **Help me describe it** for
   ideas and ready sentences. When you already have a workflow or a template for this goal, it shows under **Already there**.
   Actions of [business apps](./business-apps.md#find-an-action) that fit show under
   **Ready without AI**.
   After a template search, the button takes the words that you searched for. Review the goal and add any project folder or inputs this
   task needs. Pick your AI under **Who drafts it** and generate the draft.
2. Expand **Proposed steps**. Change a helper or choose an app that offers
   the requested tool. **Reset choice** restores the original suggestion.
   Inspect prompts in **Exact draft (JSON)**. Choose **Use this draft** to open
   the workflow. Finish any missing app setup before running.
3. Select the workflow and choose **Refine** to describe a change, such as
   adding an approval after the review. Choose **Preview changes** to open the review view.
   Check any helper changes and the permissions the new helper will have.
   Choose helpers for new steps here. Change existing steps in the workflow.
   Open **Exact changes
   (JSON)** for details, choose **Edit request** to revise your instructions, or
   choose **Apply reviewed changes**. If the proposal is blocked, review the
   reported issues and use **Ask AI to fix it** to request a repair. If the
   repair exceeds 12,000 characters, shorten your hint or use **Edit request**
   to shorten the goal or inputs. This does not spend a repair attempt.

## Work beyond code

Business, content, research, media and data templates need no repository. Open
**Templates**, filter by kind, and use one such as **YouTube Video Kit**, **Trip
Itinerary and Budget**, **Weekly Briefing from Your Notes**, **Customer Reply
Drafts**, **Training Plan**, **Blog Post from a Brief** or **Research Report with
Sources**. Leave **Project folder** empty: the workflow then works in its own
folder, `~/Documents/Orchevia/<Workflow name> (<id>)` (change the root in Settings → Tools & folders →
**Workspace**).

Open **Runs → Files** and choose a tile to preview a result. **Save a copy**
keeps the complete file wherever you choose. **Open** uses its usual app.
For more than 12 results, choose **Show all outputs**. When there are no
outputs, look at the steps of the run. Not happy with what a run did? [Undo its file
changes](./execution.md#undo-file-changes). **Other changed files** below the
results lists what else changed in the run's folders while it worked.

For a new workflow, ask the step to create `outputs/{{run.id}}/` in its
working folder and put only requested files there. This gives each run a
separate folder. An existing script can keep its current paths and print
`Output: reports/summary.csv` on a line of its own for each file it returns.
The same rule works for a requested screenshot, patch, JSON file or log.
See [Run outputs](./workflow-schema.md#run-outputs) for an example.

When a run has a report, read the outcome and check the linked evidence.
**Raw** shows the original text. Choose **Open full report** for a larger view
or **Save as .md…** to keep a Markdown copy. With a connected computer, **Share
report link** lets others [read it in a browser](./connected-workspace.md#share-one-report-with-a-link).
A completed step alone cannot
confirm that a draft, review or other external action was submitted.

![The five files of a Product Launch Kit run](./images/run-files.webp)

- Images use your agent's own image tool: Codex makes real images on a ChatGPT
  plan with no API key; other agents draw SVG illustrations instead.
- Video templates run FFmpeg on your machine. Settings → Tools & folders → **Media
  and documents** shows whether FFmpeg, ImageMagick, Pandoc and Python are
  installed, and template cards show ✕ for anything missing.
- The research template allows your agent's web search; check that your profile
  permits it, or let Orchevia add the rule when it asks.
- A skill or plugin that asks you questions before it works: start from **Use a
  Skill That Asks You First**. The run waits while the AI asks, and Runs shows its
  questions one at a time; choose, type or let the AI decide, review and send.
  Any AI step can do this with **Ask me questions before starting**; see
  [questions from an AI step](./execution.md#questions-from-an-ai-step-v053).

## Find the work you repeat

Not sure what to automate? Choose **Find out** on Home. It looks at a folder, a mailbox, a table or a
process that you describe, and says what could be prepared for you and what it could save. See
[What could Orchevia do for you?](advisor.md)

To look only at what you ask an AI, choose **What do I ask my AI again and again?** on Home, or type
`repeat` in the search (Ctrl/⌘ + K). Orchevia compares what you asked your AI in the last four months and lists what you asked at least
three times, on two days or more: "Asked 6 times, every Monday around 9:00".

1. Press **Automate it** on a line.
2. Check the text. What was another one each time, such as a link or a pasted mail, becomes a question
   that Orchevia asks at every start. **Always use this one** keeps the last one instead. What it was
   the last time is not saved in the workflow.
3. Choose the AI and press **Create workflow**. With a regular time and nothing to ask, the schedule is
   filled in for you to check. **Plan more steps with AI** makes a larger workflow of the same task.

It reads the histories of Claude Code, Codex and Gemini CLI on this computer. Do you use ChatGPT or
Claude in the browser? Ask for an export of your chats there, open **I use ChatGPT or Claude in the
browser** and pick the ZIP file. Nothing is sent or kept, and no AI reads it.

Home also notices workflows that you start yourself at the same time each day or week, with the same
answers. **Let it start by itself** opens a schedule with that time. Nothing starts before you save it.

## Add the tools you need

Setup is optional. Open it with **Answer setup questions** on the first screen or
under **Get set up** on Home,
with **Settings → General → Run setup again**, or
search for **Open setup** in the command palette. Select any step at the top to
jump to it.

1. **Your work.** Pick what you do (developer, CTO, CPO, YouTuber, travel agent or
   tour leader, coach, a local business and more), what you want help with and
   the apps you use. **Suggest from my history** is optional: only when you ask, it
   reads your past requests to Claude Code, Codex and Gemini CLI (and your terminal
   history if you tick it) on this computer, counts their topics and suggests your
   answers. Nothing is sent anywhere; only the answers you confirm are saved.
2. **Your AI.** Search the 39 tools by name, such as ChatGPT or Codex. A CLI
   is the program Orchevia uses to talk to the AI. Review the instructions
   for your computer. If needed, copy the install command into a terminal,
   sign in with the tool and choose **Check again**. **Found** means the
   program is installed. Access and provider charges depend on your setup.
3. **Your setup.** Each selected AI found here gets the same suggested roles.
   Choose one tool to limit setup to it. Open **What will each helper do?**
   to compare names and models, then choose **Set it up**. If you only use
   text tools such as Ollama, setup offers a pasted-notes template. You can
   also select a tool to save profiles before installing it.
4. **Safety, Apps and Ready.** Decide once what headless agents may do, connect
   the apps you use (and free tools for your work, such as flights and weather for
   travel), and finish on a workflow to run.

![Search for ChatGPT, check for Codex and follow the sign-in instructions](./images/setup-ai.webp)

Settings (the gear at the bottom of the sidebar) holds the full pages: **General**
(version, updates, appearance), **Your AIs** (profiles, permissions, abilities),
**Apps**, **Tools & folders**, Playbooks, Memory and Usage & costs. Install
and authenticate each CLI yourself, then check it in setup or in **Settings → AI
agents**. Orchevia reads your login shell's `PATH`, so CLIs
installed with nvm, fnm, Homebrew or into `~/.local/bin` are found even when the
app starts from your system menu. If you install a CLI while Orchevia is open,
choose **Look again** in Settings → Your AIs or Settings → Tools & folders. If a CLI
is still not found, enter its full path in the form of that AI.

In **Settings → Your AIs**, search for your CLI. Choose **Use this AI** for
the first one or **Add another** for another kind of work. Use **AIs you can
install** if the program is missing. **Plan & usage** opens its billing settings.
Leave the model blank for the CLI default or choose one your account supports.
[Profile speed](./agents.md#profile-speed) is separate from reasoning effort.
For Fast, select a supported model and check availability first. Fast can use
more of your plan allowance.
**Check setup** on an AI (or **Check all of them** in Settings → Your AIs and at
the end of the setup wizard) sends one short prompt in a temporary folder. It
shows whether the CLI is installed, signed in, can read a file and, at the
profile's permission level, can edit one without asking, with the fix for
anything that fails. It runs only when you click it and uses your plan like any
other prompt. Test a small agent step before relying on models or skills in a
larger automation.

Headless agents cannot ask for permission while a step runs, so decide once what
they may do: the wizard's **Safety** step or **Settings → Your AIs → What
your AIs may do**. **Allow everything, always** gives Claude Code and Codex full
access to run commands, change files and use connected tools. **Only what
is allowed in the program** leaves the CLI in control. If you skip the choice, the
first run or template asks again. A step whose tool was refused fails, and for Claude Code the
run then offers **Allow these** and shows the rules for what it needed. A rule can cover more,
such as every use of one program or app. See
[tool permissions](./agents.md#tool-permissions).

More CLIs (GitHub Copilot CLI, Cursor CLI, Qwen Code, Amp, Aider, Goose, Kiro CLI,
Ollama for local models, LLM, Crush, Factory Droid, Mistral Vibe, Kimi Code, Grok
Build, Letta Code, Pi, Hermes, Devin, OpenClaw and more) are available in **Settings → Your AIs** under **AIs you can install**. Profiles are named for
the work they do (Maker, Writer, Researcher, Analyst, Designer, Planner, reviewers),
and any step can use any of them.

Open **Settings → Apps → + Add an app** and pick one of 144 setups, such as Google
Workspace (Gmail, Drive, Docs, Calendar and Sheets), Microsoft 365, Slack, Notion,
Jira, GitHub, Trello, ClickUp, Attio, Square, Strava or Kiwi.com flights. Each one shows how to sign in and which variables
to export, and checks that Orchevia can see them. Follow
[integrations](./integrations.md#connection-recipes) for details. Try **Templates →
Summarize a Web Page** with the Fetch setup: it needs no account.

## Check for changes without an AI account

Choose **Templates → Motif · Local change report**, select a Git repository
with a commit and create the workflow. Leave both optional sources empty for
a local Git report. Run it once for a baseline, then again after the next commit.
[Schedule the report](./scheduling.md#motif-change-reports) to check regularly
while Orchevia is running. Adding a GitHub repository contacts GitHub through
`gh`. The separate Claude briefing starts with an allowance of zero.

## Make your first development flow

Choose **More → Samples… → Plan → Implement → Review**. In the Simple view, **Samples…** is
under **Show all** in that menu. Assign profiles, set your repository directory, and read
every prompt before running. Use a sequence such as:

```text
Start → Plan → Approval → Implement → Command: project tests → Review → End
```

Use the repository's actual test command. A Command node takes an executable
and separate arguments: for example, `pnpm` with `test` as one argument. If you
need shell operators such as `&&`, explicitly choose `sh` with `-c` and the
script as separate arguments, or keep the script in a file and switch the step
to **Script file** (it runs with `bash` unless you name another interpreter; a
relative path resolves against the working directory). Review any generated
shell script before running.

The workflow repository default supplies Command, Git and GitHub working
directories when a node has no override. Node configuration wins. Agent steps
use their node/profile working-directory settings; inspect those explicitly
when an agent acts on a different repository than expected.

Inspect validation errors, fill required inputs for this workflow, and press
**Run**. Approval pauses the run durably; approve or reject it under **Runs**.
Each step card in **Runs** says what the step is doing and what it changed; its raw
output sits under **Details and log**. If a step's work needs a change, open
**Feedback** on it while the run is going: the step checks your note before the run
publishes, reaches an approval or finishes, and reruns with it when needed (see
[Feedback during a run](./execution.md#feedback-during-a-run-v020)).
If a step fails, inspect its stderr and partial output before deciding to rerun.

**Runs** lists the 100 newest runs. Choose **Show older runs** at the end of the
list, or search the whole history by workflow name, input value or run ID. Every
word has to match. Filter by status or workflow as well.
Cancellation stops the active child; it does not undo file edits or external writes.

## Draft a workflow from a goal

You do not need a template, and you do not need to write code. Choose **Build with AI** on
**Home**, **Workflows** or **Templates**, and describe your work like you would explain it to a
colleague. Your AI builds the steps, and you check them before anything runs.

![The window Build with AI with a description, the start that was read from it, ideas and sentences](./images/build-with-ai.webp)

**Help me describe it** opens by itself while the text is empty:

- **Ideas for your work** are whole descriptions. They fit the kind of work that you chose in the
  setup. Take one and change the words.
- Under **It works with**, **I get** and **To be on the safe side**, one click adds a plain
  sentence to your text, such as “Ask me before anything is sent.” A second click takes it out.

**When does it start?** follows your words. “Every Monday at 9” or “when an invoice arrives” is
enough, in English, French, Dutch, German or Spanish. You can also choose it in the list. The AI
hears how the work starts, and builds steps that need nobody there. It makes no schedule itself:
after **Use this draft**, Orchevia offers **Set up the start** above the steps. That opens the
filled-in automation. You check it and save it, and nothing starts by itself before that.
Orchevia reads the start from your words without an AI, so look at the choice before you build.

Pick **Who drafts it** (one of your profiles or an installed AI CLI; that AI is the one that
drafts), and provide the repository and inputs when the work needs one. A concrete goal works
better than a general request. For work with a mailbox:

> Every morning, sort the new mails by what they need and draft the simple answers.
> Ask me before anything is sent.

For work with code:

> Plan a change for {{input.task}} with my planning profile. Pause for approval,
> implement it, run this repository's test command, and request one independent
> review. Use native Git/GitHub nodes where supported. Leave changes uncommitted.

Before the AI starts, Orchevia tells it what you already have, so it can use that and
does not need to look for it:

- your apps (MCP) and the tools they offer;
- your other workflows with their inputs, for the step **Run a workflow**;
- programs that are ready on this computer, such as Git, Docker or `pandoc`;
- ready actions of [business apps](./business-apps.md) that you name or that fit your words, and which
  of these apps are connected, but not the names of the connections;
- in the folder you chose: the project type, its scripts and top-level names, the
  current Git branch and where its remotes are hosted.

The AI gets names and short descriptions. It never gets file contents, addresses, keys or
the arguments of an app. Orchevia remembers the tools of an app after a check, so most
drafts start no app. It starts at most four for one draft, those your goal is about first.

When one app, workflow or helper clearly fits a step, the preview has already chosen it and
says so. Change it there if you want another. If a draft has a mistake that Orchevia can
describe, it asks the same AI once to correct it, before you see the preview.

The preview also says how many steps ask an AI each time the workflow runs, for example
“3 of 9 steps ask an AI each time it runs. The others follow fixed rules.” Orchevia counts
this from the steps, whatever the AI wrote about them. It names the steps that can ask more
than once: for each entry of a list, in each round, or because another AI checks the answer.
“No AI is needed to run it” does not mean that nothing leaves your computer, so the preview
also names the steps that use no AI and still send or fetch something.

Follow context preparation, connected app checks, the CLI wait and draft
validation in the footer. A quiet CLI may still be working. **Cancel generation**
stops the request and keeps your text, inputs and folder. Choose **Build it** again to retry.
When a new try fails, the draft from before stays. What you wrote is still there when
you come back from Settings. Closing the window with a finished draft in it asks first.
Expand **How long the AI took** to compare stages and attempts. Times measure
what the app observed, including transport and CLI startup.

The CLI drafts a proposal. Orchevia validates and compiles it into an editable
preview; it never runs the preview automatically. Read compiler notes and setup
requirements, check each profile, and accept only the graph you intend to run.
Explicit instructions such as “CLI only” override the native-node preference.
Unsupported integration operations may need Command nodes or manual steps.

Open **Files, programs and what happens when a step fails**. The preview distinguishes existing
inputs from files created by previous steps. The desktop checks names on the
search path and file metadata inside the chosen repository. Outside files,
dynamic paths and uncertain dependencies need review. Check the age and
contents of a local export even when the file exists. For a script, Orchevia names the
programs that it surely starts. What the script only looks for, or sets itself, is not in the
list, and a script that Orchevia cannot follow is left out. What the draft itself says about
its programs counts more.

**Before it starts by itself** names the steps that stop the run when they fail. Another AI
can do such a step when its AI does not answer: open the settings of the AI under
**Settings → Your AIs** and choose one under **If it does not answer, ask**. You can also
add a step for **If the step fails**. A warning that one step may have sent something when
another fails at the same time is only there when both can run at the same time, never for
the two ways of a condition.

Changing the helper or app rechecks the preview. For example, a shell check
for Codex may conflict with a Claude profile. Review how a first-step failure
would be handled and whether a publishing step could still run. This simulation
does not run commands or call tools. It explores both condition outcomes and
leaves approvals and unresolved dependencies for manual review.

**Examples of what can happen** lists the steps a run takes with sample answers: when every step
works, when a step fails, when a review replies something other than PASS or FAIL, and
when a loop never ends. Check that the order and the ending are what you expect. A
condition reads what the example did so far, such as a step that failed. When it depends
on something only a real run has, such as the text of a reply or an input without a
default, the route stops there and names the steps that may still publish. Drafts with
more than 60 steps show no examples; use a dry run for those. A step that runs
another workflow is one step here, and the review says whether that workflow publishes or
needs you. Scripts and AI responses may have other effects. You can accept a draft to
edit it, also when something is still open before it can start by itself.

## Read a workflow as steps, or as a map

A workflow has two views of the same thing. Change it in either one.

- **Steps** reads from top to bottom, like a list of what to do. Under a question
  you see what happens **If yes** and **If no**, and after a step what happens
  **If it does not work**. **+** between two steps adds one right there. The menu
  of a step moves it up or down, copies it, or deletes it and closes the gap.
  When something only belongs to the step that you delete, Orchevia names it and
  asks first.
- **Map** shows every step as a box with its connections. Use it to connect steps
  freely, for example back to an earlier one.

While you look at a run, both show how far each step is.

## Simple and Advanced

The switch at the top of the sidebar, in **Settings → General** and on a phone
under **More** changes how you work through a task. Both views keep the same
Settings tabs, reports, Run ID and actions for starting and checking work.
Your workflows and access stay the same.

In Simple, **Do it now** asks your AI for one result. **Build with AI** makes
a workflow that you check and use again. Choose **More examples** to see other starting points.
If you already picked files, an example adds only instructions. If you add files
to an untouched example, Orchevia asks before replacing the made-up details.
Switching views keeps the text in the box.

| Place          | Simple                                                                     | Advanced                                                 |
| -------------- | -------------------------------------------------------------------------- | -------------------------------------------------------- |
| Home           | Guided choices and editable everyday examples                              | Compact actions and keyboard hints                       |
| Workflows      | Opens as **Steps** with **Build with AI** beside the **+ New** menu        | Opens as **Map** with **Build with AI** beside **+ New** |
| Workflow menu  | **Show all** reveals technical tools such as JSON                          | All tools                                                |
| A step         | **More settings** names any options already in use                         | Opens the options                                        |
| Adding a step  | Search or choose **Show the steps for developers**                         | All steps                                                |
| Starting a run | Memory and limits together, with Live, Rehearse when available and Dry run | Separate memory and limits                               |
| A schedule     | Day and time, or a cron expression already in use                          | Also offers a new cron expression                        |

A new desktop and a newly paired browser start in **Simple**. Each remembers
its own choice. An existing desktop with your work and no saved preference keeps
**Advanced**. Switching views never changes what a paired browser may do.

## Help on every page

**Help** at the foot of the sidebar names the page that it is about, and so does the
question mark beside the title of a page. On a phone it is under **More**. It says what
the open page is for and how to do the usual things there. **Show me** closes the help and
marks the place on the page.

## Your own Home

**Home** begins with what waits for you, then the box for what you want done. When a
template, a workflow of yours or an assistant already does what you write, it stands
below the box. **Build with AI** opens over Home. Close it, and your text is back in
the box.

**Your workflows** begins with the ones that you kept, and after them those that you run
often or on this day of the week. The bookmark on a workflow keeps it at the top, and a
second click ends that. Orchevia counts this only on your computer.

## On a phone

In a narrow window or a paired browser with Full workspace, the pages are at the
bottom: **Home**, **Workflows**, **Runs**, **Inbox** and **More**. Tap the
workflow name to switch workflows. **Steps** opens first, and a tap on a step
opens its **Details**. On the **Map**, swipe to pan, tap **Move** to drag a step
and **Done** when it is right. **Fit View** shows the whole workflow, and
**Focus step** returns to the selected step. **Tools** holds Duplicate and
Arrange. Tap the sparkle beside **Run** to build a workflow with AI. The menu also
has Build with AI, Undo, Rehearse, New workflow and Refine.

## Reuse the parts that work

- Choose **Templates → Use template** to see the tools, profiles and inputs a
  starter needs. Development templates can ask for a repository or a Jira
  server. Check publishing steps and the test command before you run one.
- Save a workflow as a **Template** to reuse it with new inputs.
- Use **Simple JSON** for readable node keys and portable profile selections.
  **Advanced JSON** preserves the full runtime definition. Importing and editing
  do not execute a workflow. Use **Arrange** when the graph grows.
- In **Settings → Playbooks**, pick a repository and choose **Detect commands**: Orchevia
  reads package.json, Cargo.toml, Makefile, go.mod, pyproject.toml and similar
  files to suggest test, lint and build commands. Review them, add conventions and
  reviewers, and **Save playbook**. Build with AI and Refine then use your real
  commands. Suggestions require acceptance. Promote a command from a successful
  run explicitly; full logs are not copied into the playbook.
- **Workflows → More → Examples and tests → Share with examples** makes one file for somebody else, with made-up
  examples that they can try before they connect anything. See
  [share a workflow that shows that it works](./share-a-routine.md).
- **Workflows → More → Import / Export** moves a workflow to or from **n8n**, with a
  report of what is the same, what is different and what you have to connect again. See
  [n8n import and export](./integrations.md#n8n-import-and-export).
- Add **Automations** only after a manual run works. Schedules run locally while
  Orchevia stays open; opt into background mode to keep them active with the
  window hidden. An automation can also start a workflow for GitHub activity or for new
  files in a folder. Review the repository scope of such an automation and trust permissions.

## Troubleshooting

| Symptom                             | Next step                                                                                                  |
| ----------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| CLI missing in the desktop app      | Check Settings → Your AIs, the app's PATH, or the profile's absolute executable path.                      |
| Model or skill rejected             | Check your CLI's help and account, then try its default model with a small prompt.                         |
| Git step refuses a dirty repository | Inspect and preserve the changes before retrying; do not discard them to bypass the guard.                 |
| PR checks are pending or failed     | Inspect the check results under Runs; retrieving them does not wait for CI to complete or approve a merge. |
| Workflow pauses                     | Open Runs and approve or reject the current gate.                                                          |
| Schedule does not fire              | Keep the app running (background mode), then read the card's last result: skipped, deferred or blocked.    |
| Generated graph needs setup         | Read the preview notes, assign profiles/MCP servers, and validate before Run.                              |

Commands and agents execute with your user permissions. Orchevia does not
sandbox them; your chosen CLIs and MCP servers may contact remote services.
Output stays in the local database and can contain sensitive data. Read
[security](./security.md) before sharing logs or importing workflows from others.

Continue with [execution](./execution.md), [agents](./agents.md),
[workflow JSON](./workflow-schema.md), [memory](./memory.md), or
[development and releases](./development.md).

## Add a step

Press **+ Add a step** above the workflow, or the **+** on the selected step. Orchevia asks
what should happen next. Choose an outcome, such as **Sum it up**, **Ask me before it goes on**
or **Add a row to a table**, or type what you want. When no ready step fits, **Let AI do this**
makes an AI step of your own words.

The new step connects itself and already uses the result of the step before it. **Where?**
puts it in another place:

- after any other step, or on one way of a decision (**if yes**, **if no**),
- **when something goes wrong**: what happens when a step does not work, for example a message
  to you,
- **on its own**, when you want to connect it yourself.

A decision gets both ways at once: **yes** goes on as before and **no** goes to the end, until
you add steps there.

## Change, move and delete a step

Press a step to change it. Press the start, at the top of **Steps**, for the workflow itself: its
name, the folder it works in and what it asks you at the start. The **…** menu beside it moves it up or down, copies it, adds what
happens when it fails, or deletes it. When it cannot move, the menu says why, for example because
the next step needs its result.

**Delete** or **Backspace** deletes the selected step too, in **Steps** and on the **Map**. The
steps around it are connected again, and every way of a decision stays. Orchevia asks first when
other steps would go too, or a way back to an earlier step, because the work would no longer
repeat from there. **Undo** brings a step back. To delete only a connection, choose it on the
**Map**.

**Insert a result or an answer** under a text puts in what an earlier step gave, or what was asked
at the start. In the simple view you see its name in brackets, such as `[Result: Write the
draft]`. With **Advanced** on you see its code, such as `{{node.a1.output}}`. Both mean the same,
and the list only offers what is there by the time the step runs. Always choose it in the list, or
copy it from another text here: a name in brackets that you write yourself stays a text. Only when
the field says exactly the same as before, for example after **Undo**, the value is back.

## Undo changes and go back to an earlier version

### Undo a change

Use the two arrows in the toolbar, or **Ctrl + Z** and **Ctrl + Shift + Z**
(**⌘ + Z** and **⇧ + ⌘ + Z** on macOS). On a small screen they are in the menu at the
top right. Undo covers every change to the open workflow, including a refined
draft or a JSON edit that you applied. Typing in one field and dragging one step
count as one change each. While you type, a text field undoes its own text first.

Orchevia remembers the last 100 changes of each workflow until you close it. The
result is saved like any other edit. After the workflow was changed somewhere
else, you can no longer undo past that version.

### Go back to an earlier version

Choose **History** in the menu at the top right of the workflow. Orchevia keeps:

- One version for about every ten minutes of editing, and the last one before a
  longer pause.
- The version before you apply a refined draft, save a JSON edit, use a newer
  version from a project folder, or restore an older version.
- The version before a change from another device.
- A version that a run used, once you change the workflow.

Select a version to see it on the map, with a list of what restoring it would
change. **Restore** makes it the current version. The one it replaces stays in the
list, and **Undo** brings it back. **Save as copy** keeps it as a separate workflow.

Up to 50 versions and about 5 MB stay for each workflow. The oldest go first.
Deleting a workflow deletes its versions too.

## Messages and saving feedback

Workflow and node edits save automatically. A successful save briefly shows
**Saved** in the corner at the bottom left; the toolbar does not keep a permanent
Saved label. A failed save shows an error and keeps the **Retry save** action.
If the workflow was also saved in another window, on another computer or in a
browser, your edits stay on screen and are not saved over the newer version.
Choose **Use newer version** to drop them, or **Keep mine as a copy** to save them
as a separate workflow. The same choice appears when a workflow changed while you
edited its JSON.

Short messages stand in the corner without moving content and go away by themselves:
information after five seconds, a warning after ten, an error after 15 and one with
something to press after 30. A long text stays longer, and a message stays while the
pointer or the keyboard is on it. While a window is open, nothing covers it: what the
window has to say stands in it, and news wait until you close it. What you must not miss
stays on the page where it happened. Only the newest message is there. A warning or an error that
it covers comes back after it, and what you have read goes away when you open another page or a
window. Long content is capped and scrollable; reduced-motion settings disable fades. New Inbox
events also appear there. Dismissing a popup does not mark its Inbox record read, and existing
Inbox history is not replayed as popups when the app opens.

Structured workflow previews, historical run error details and reference help stay
with their relevant content; other action feedback uses the corner. Validation waits until
you ask for something: a form names what is missing next to its Save button after
the first Save, and the workflow editor keeps what a workflow still needs in a quiet
count above the map (each entry selects its step), in the selected step's
inspector, and in the Start dialog when you press Run.

## Keep related AI work efficient

New AI samples and templates use bounded handoffs and implementation/fix session
groups where useful. Inspect the Agent controls before running and keep independent
reviewers fresh. Existing saved workflows opt in. See [workflow cost controls](workflow-costs.md).

## See whether it helps

After some real runs, **More → What if** in a workflow shows where work waits and what a change
would do. **Settings → Usage & costs → Results** shows what the work brought, and a pilot measures it. See
[What if, and what it brought](what-if-and-benefit.md).
