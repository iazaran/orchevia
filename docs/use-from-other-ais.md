# Use your workflows from other AIs

Claude Desktop, Claude Code, Codex, Cursor, VS Code, Gemini CLI and other apps can start the
workflows that you switched on for them, and get the result. You ask in the other app, for example
"Make my weekly report", and Orchevia does the work with its steps, checks and approvals.

Everything stays on your computer. The other app starts the command `orchevia mcp` there and talks
to it directly. Orchevia opens no port and needs no account for this.

## Switch a workflow on

Open **Settings → Apps → Let other AIs use your workflows**, or choose **More → Let other AIs use
it** in a workflow. All workflows are off at first.

For each one you see what it can touch. When it sends or changes something without asking you, the
page says so: an AI can then start this without asking you first. Add an approval step before the
part that matters, and you decide each time.

- The switch belongs to this computer. It is not in the workflow, so a shared file, an import, a
  template or a backup never brings it along.
- The workflow stays on when you rename or change it. When a change lets it send or change
  something new, Orchevia switches it off and tells you why in the Inbox. Look at it and switch it
  on again.
- A paired browser needs **Full control** to change this.

**Most starts by other AIs in a day** is 20 at first and counts all apps together. While 2 of these
runs work, no new one starts, and the app hears that it can try again later. A run that waits for you
does not count. When you say yes to it, it goes on at once, whatever else works, and counts again. So
more than 2 can work at the same time, but only when you said so. When Orchevia cannot look how many
work or how many you allow, nothing starts.

Two kinds of workflows cannot be switched on, and the page says which step or setting is the reason:

- Those of which [nothing may leave this computer](./security.md#what-may-leave-this-computer-v120).
  The result would go to the other AI.
- Those that put an answer from the start directly into a script. Another AI could write a command
  there. Put the answer after the script, as an argument of its own.

## Add Orchevia to another app

The second part of the same page is **Add Orchevia to another app**. It opens when a workflow is on.
Choose the app, copy the text and paste it where
the page says. It has the path of your installation already. Orchevia never changes the settings of
another app itself.

| App            | Where the text goes                                                |
| -------------- | ------------------------------------------------------------------ |
| Claude Desktop | Settings → Developer → Edit Config. Quit the app and open it again |
| Claude Code    | A command in the terminal                                          |
| Codex          | `~/.codex/config.toml`                                             |
| Cursor         | `~/.cursor/mcp.json`                                               |
| VS Code        | `~/.copilot/mcp-config.json`                                       |
| Gemini CLI     | A command in the terminal                                          |
| Another app    | Add a local MCP server ("stdio") that runs the command on the page |

These formats are from the documentation of each app in December 2026. If one of them changed since
then, use the program and the argument `mcp` from **Another app**.

When you use the AppImage and later move or rename its file, copy the text again.

On Windows, the text names `orchevia.exe` itself. The file in `bin` is only for
[your own terminal](./windows.md#use-it-in-a-terminal): many apps cannot start a `.cmd` file.

## What the other AI can do

It sees one tool for each workflow that is on, with a name such as `weekly_report`, what the
workflow does and touches, and its inputs. A file or a folder is a path on this computer. One more
tool, `orchevia_run_status`, tells how a run is doing.

1. It starts a workflow. When Orchevia is open, the open app does the run and you can watch it in
   **Runs**. Otherwise the command does it.
2. It gets the result as text. A long result is shortened, and text that looks like a key is taken
   out. With **Hide personal data first**, the result has stand-ins for personal data too.
3. After about 50 seconds the answer is that the run still works, with its number. The AI asks with
   `orchevia_run_status` how it goes on, also when the run has ended meanwhile. When the run is not
   there yet, the answer has the number of the start, and that works in the same way.
4. When the run waits for you, the answer says so and names the place. Open Orchevia and answer in
   **Runs** or in the **Inbox**.

It can never:

- approve a step or answer a question of a run
- see, change, make or switch on a workflow that is off
- read other runs, your keys, your settings or your files through Orchevia

In **Runs**, such a run says **Started by** and the name of the app. The app gives this name itself,
and nobody checks it.

A start by another AI never uses an approval that [goes on by itself](./execution.md#approvals-that-learn): you
are asked. What the other AI wrote into the inputs reaches the AI steps as information from outside.

Another AI may have read something that wants to mislead it. So its values have the same limits as those
of a phone that may only run and approve:

- A file or folder has to be a visible one in your home folder or your workspace.
- An answer that a step uses in a command can only be a number, or a plain name where Git takes one.
  After a script, as an argument of its own, any text is fine.
- An answer in the name of a file can only be a plain name without a folder.

The other AI sees these limits in the description of the workflow.

## Good to know

- **The same start twice.** When an app starts the same workflow with the same inputs while the first
  run still works, it gets that run and not a second one. The same is true for ten minutes after the
  end when it is not sure that the app got the result, for example because it stopped waiting. It is
  sure when the app asks for something else on the same connection after the answer was sent. So an app
  that asks for the same twice in a row gets the same run again, and the answer says so.
- **Stopping.** When you stop the call in the other app, only the waiting ends. Cancel the run in
  **Runs**. When you close the other app, the runs that the command does itself are cancelled. Runs
  of the open app go on.
- **Workflows that start themselves.** When a step of a run asks an AI, and that AI has these tools
  too, Orchevia refuses to start the same workflow inside itself, and more than 3 runs inside each
  other. It knows this from a mark, `ORCHEVIA_RUN`, that the programs of a run get. Codex passes the
  mark on only with the `env_vars` line in the text for it. An app that removes the mark is still
  held by the limit for a day and by the one for runs that work at the same time.
- **Another folder for app data.** If you set `XDG_DATA_HOME` for Orchevia, the other app has to give
  the same value to the command. Without it the command finds no workflows.
- **Versions of MCP.** The command speaks 2026-07-28, 2025-11-25, 2025-06-18, 2025-03-26 and
  2024-11-05. To an app that wants another one, it says which ones it knows.

## When it does not work

| What you see                                           | What to do                                                                                                       |
| ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------- |
| The app does not show Orchevia                         | Start the app again completely. Look whether the path in the text is still where Orchevia is                     |
| It shows only `orchevia_run_status`                    | No workflow is on. Switch one on in **Settings → Apps**. Some apps read the list only when a conversation starts |
| "Unknown tool", or "has not switched this workflow on" | It is off, or it went off after a change. The Inbox says why                                                     |
| "Works on 2 runs for other AIs already"                | Wait until one ends, or cancel one in **Runs**                                                                   |
| "The person allows no more in a day"                   | Raise the number in **Settings → Apps**, or wait until tomorrow                                                  |
| The result says that the run waits                     | Open Orchevia, then **Runs**, and answer there                                                                   |

[What protects you here, and what does not](./security.md#workflows-that-other-ais-may-start-v120)
· [Commands in the terminal](./command-line.md) · [Give your own AI steps more tools](./integrations.md)
