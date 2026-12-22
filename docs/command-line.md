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

For a short name on macOS or with the AppImage, add an alias to your shell's
settings file:

```sh
alias orchevia='/Applications/Orchevia.app/Contents/MacOS/orchevia'
```

## Commands

- `orchevia run <workflow>` runs a saved workflow. Give its name or its id. Put a
  name with spaces in quotes. When two workflows have the same name, use the id.
- `orchevia run --file <path>` runs a workflow file without importing it, for example
  one that a team keeps in its project. You have to
  [trust the file first](./project-workflows.md#run-a-file-without-importing-it).
- `orchevia list` shows your workflows with their ids and inputs.
- `orchevia status <run id>` shows how a run is doing.
- `orchevia --help` and `orchevia --version`.

Options for `run`:

| Option                   | Meaning                                                       |
| ------------------------ | ------------------------------------------------------------- |
| `--input <name>=<value>` | Set an input. Repeat it for more inputs                       |
| `--wait`                 | Wait until the run ends. This is the default                  |
| `--no-wait`              | Only start the run and print its id. Orchevia has to be open  |
| `--timeout <minutes>`    | Cancel the run when it takes longer                           |
| `--trust`                | With `--file`: you read this version of the file and trust it |
| `--json`                 | Print one JSON object, also for `list` and `status`           |

An input that you leave out has its default value. A file or folder may be
relative to the folder you are in. Do not pass passwords or keys as an input:
other programs on the computer can read a command line.

## Output

Progress goes to stderr. The result of the run goes to stdout, so
`orchevia run "Weekly notes" > notes.md` writes only the result. With `--json`,
stdout has one object with `runId`, `workflowId`, `workflowName`, `status`,
`startedAt`, `finishedAt`, `steps`, `result`, `error`, `waitsFor`, `waitsIn` and
`exitCode`. `waitsIn` names the workflow that waits when a step **Run a workflow**
started it. Its approval is in Runs too, and the first run goes on by itself.
Fields without a value are left out. When a run cannot start, the object has only
`error` and `exitCode`.

Orchevia never prints the inputs of a run. It removes text that looks like a key
or token, and the values of inputs whose names say that they are secret.

## Exit codes

| Code | Meaning                                                          |
| ---- | ---------------------------------------------------------------- |
| 0    | The run succeeded, or `--no-wait` started it                     |
| 1    | The run failed or was cancelled                                  |
| 2    | The command line is wrong                                        |
| 3    | The run waits for you                                            |
| 4    | The run could not start                                          |
| 124  | The time from `--timeout` is over and the run was cancelled      |
| 130  | You stopped watching with Ctrl+C. The open app continues the run |

`list` and `status` return 0 when they can answer, also for a run that failed.
Otherwise they return 4.

**Code 3** means that a step needs an approval or an answer, or that the run
reached a limit. Nothing is lost: open Orchevia, choose **Runs** and continue the
run there.

**Code 124** always means that the run was cancelled. A script that stops waiting
must not leave AI steps at work that nobody watches.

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
profiles. A workflow file runs only after you trusted this version of it. The command uses your login shell's `PATH`, also in cron.

Good to know:

- If the command is killed (`kill -9`), its run is marked failed when you next use
  Orchevia or `orchevia status`. Steps that were at work may go on for a while.
- Do not open a version before 1.2.0 while a command works. It does not know about
  commands and marks their runs failed.
- When a restored backup waits for a restart, commands refuse until you open the
  app once.
- Commands need a folder that supports file locks. Some network folders do not.
