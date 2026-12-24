# Run workflows from the terminal

`orchevia` with no arguments opens the app. With a command it runs without a
window, so it also works over SSH, in a script, in cron and in CI.

```sh
orchevia list
orchevia run "Weekly notes" --input topic=releases
orchevia status run-8dee04a66b10497f9ce244bd9bdf2811
```

## How to call it

| Installed from | Command                                                                 |
| -------------- | ----------------------------------------------------------------------- |
| apt or `.deb`  | `orchevia` (it is `/usr/bin/orchevia`)                                  |
| AppImage       | `./Orchevia-linux-x86_64.AppImage run "Weekly notes"`                   |
| macOS          | `/Applications/Orchevia.app/Contents/MacOS/orchevia run "Weekly notes"` |
| Windows        | `%LOCALAPPDATA%\Orchevia\bin\orchevia.cmd run "Weekly notes"`           |

For a short name on macOS or with the AppImage, add an alias to your shell's
settings file:

```sh
alias orchevia='/Applications/Orchevia.app/Contents/MacOS/orchevia'
```

On Windows, see [Use it in a terminal](./windows.md#use-it-in-a-terminal).

## Commands

- `orchevia run <workflow>` runs a saved workflow. Give its name or its id. Put a
  name with spaces in quotes. When two workflows have the same name, use the id.
- `orchevia run --file <path>` runs a workflow file without importing it, for example
  one that a team keeps in its project. You have to
  [trust the file first](./project-workflows.md#run-a-file-without-importing-it).
- `orchevia list` shows your workflows with their ids and inputs.
- `orchevia status <run id>` shows how a run is doing.
- `orchevia mcp` lets other AIs start the workflows that you switched on for them. You do not
  type it yourself: another app starts it. See
  [Use your workflows from other AIs](./use-from-other-ais.md).
- `orchevia --help` and `orchevia --version`.

Options for `run`:

| Option                   | Meaning                                                                            |
| ------------------------ | ---------------------------------------------------------------------------------- |
| `--input <name>=<value>` | Set an input. Repeat it for more inputs                                            |
| `--wait`                 | Wait until the run ends. This is the default                                       |
| `--no-wait`              | Only start the run and print its id. Orchevia has to be open                       |
| `--timeout <minutes>`    | Cancel the run when it takes longer                                                |
| `--trust=<code>`         | With `--file`: trust the version with this code, which Orchevia shows when it asks |
| `--trust`                | With `--file`: trust whatever is in the file now, for CI                           |
| `--json`                 | Print one JSON object, also for `list` and `status`                                |

For an input that asks for several files, repeat it with the same name:
`--input letters=a.txt --input letters=b.txt`.

An input that you leave out has its default value. A file or folder may be
relative to the folder you are in. Do not pass passwords or keys as an input:
other programs on the computer can read a command line.

## Output

Only the result of the run goes to stdout, so `orchevia run "Weekly notes" > notes.md`
writes only the result. When the last step printed nothing, stdout stays empty; **Runs** in
the app shows how each step ended. Progress, and why a run failed or waits, go to stderr.

With `--json`, stdout has exactly one object, however the command ends. It has
`runId`, `workflowId`, `workflowName`, `status`, `startedAt`, `finishedAt`, `steps`,
`result`, `error`, `waitsFor`, `waitsIn` and `exitCode`. Fields without a value are left
out. `waitsIn` names the workflow that waits when a step **Run a workflow** started it.
Its approval is in Runs too, and the first run goes on by itself.
When no run started, for example after a wrong option, the object has only `error`
and `exitCode`.

Orchevia never prints the inputs of a run. It removes text that looks like a key
or token, and the values of inputs whose names say that they are secret.
`orchevia list --json` shows the default values of the other inputs only.

## Exit codes

| Code | Meaning                                                     |
| ---- | ----------------------------------------------------------- |
| 0    | The run succeeded, or `--no-wait` started it                |
| 1    | The run failed, or somebody cancelled it in the app         |
| 2    | The command line is wrong                                   |
| 3    | The run waits for you                                       |
| 4    | The run could not start                                     |
| 124  | The time from `--timeout` is over and the run was cancelled |
| 130  | You pressed Ctrl+C, or something else ended the command     |

`list` and `status` return 0 when they can answer, also for a run that failed.
Otherwise they return 4.

**Code 3** means that a step needs an approval or an answer, or that the run
reached a limit. Nothing is lost: open Orchevia, choose **Runs** and continue the
run there.

**Code 124** always means that the run was cancelled. When the open app does not
cancel the run within 15 seconds, the code is 1 and the message names the run: it
still works in the app. Look at it in **Runs**.

**Code 130**: the open app continues its run. Without the app, the run was
cancelled, or it never started when you were that fast.

## With the app open, and without it

- **The app is open:** the command asks it to do the run and shows the progress.
  You also see the run in **Runs**. Ctrl+C stops watching, not the run.
- **The app is not open:** the command does the run itself. Ctrl+C cancels the run
  and stops everything it started. Press it again to stop at once. Closing the
  terminal does the same, except with `nohup`. Schedules and watchers do not run,
  they need the app.

You can open the app while a command works. Both show the same run, and **Cancel**
in the app also cancels a run of a command. The app starts no second copy.

The same rules apply as for **Run** in the app: the workflow is checked first,
required inputs must be there, and AI steps have the permissions of their
profiles. A workflow file runs only after you trusted this version of it. When a saved
workflow changes just before the start, the command refuses and you can try again. The
command uses your login shell's `PATH`, also in cron.

Good to know:

- If the command is killed (`kill -9`), its run is marked failed when you next use
  Orchevia or `orchevia status`. Steps that were at work may go on for a while.
- Do not open a version before 1.1.0 while a command works. It does not know about
  commands and marks their runs failed. Continue a paused run of a command with 1.1.0
  or later too, and not in an older version that is still open: a command could
  mark that run failed while it works.
- Cancelling stops the programs of the steps that are at work. A program that an
  earlier step left in the background on purpose, such as a server started with `&`,
  goes on. Stop it in a step of its own.
- When a restored backup waits for a restart, commands refuse until you open the
  app once.
- Commands need a folder that supports file locks. Some network folders do not.
