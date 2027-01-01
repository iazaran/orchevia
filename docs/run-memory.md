# Memory between runs

A memory carries what earlier runs did into later ones. Use it when one piece of
work spans several runs: an epic delivered ticket by ticket, a weekly digest that
should skip what it covered last week, or a review that should know which
findings were already fixed. Memories are local, inspectable and editable, like
every other record Orchevia keeps. They hold no vectors and no hidden profile.

## Continue a memory

- **When a run starts.** The start form has a **Memory** field. Pick a memory,
  type a new name to start one, or leave it blank to run without memory.
- **From the workflow.** Press the start in **Steps**, or the background of the **Map**, and set
  **Memory** in the workflow settings. Every run continues it unless the start form picks another
  one or none. Schedules and watchers use this default.
- **One memory per ticket or epic.** The workflow's memory may use
  `{{input.<name>}}` and `{{workflow.name}}`: `Epic {{input.epic}}` gives each
  epic its own memory. When an input the name uses is blank, the run continues
  no memory (never a shared `Epic`).
- **From a finished run.** In Runs, **⋯ → Add to memory** puts a run that succeeded
  or failed into a memory (created if the name is new). A run is added at most
  once per memory.

Names are matched without regard to case or extra spaces. They are at most 80
characters (a longer filled-in name is cut, never refusing a run), on one line,
and hold no `{{…}}` once filled in. Validation warns (`memory-name-invalid`)
when a workflow's memory uses a variable other than a declared input,
`{{workflow.name}}` or `{{workflow.id}}`: such a name would leave every run
without memory.

## What AI steps read

When a run starts, Orchevia captures what the memory says at that moment and
keeps it with the run: retries, approvals, restarts and a recovery read the same
text. Each AI step's prompt ends with a section marked as context:

1. the memory's **summary**, if it has one (at most half the budget);
2. the newest runs **in full**, as many as fit (when the newest one alone does
   not fit, it is shortened in the middle, keeping its start and end, never cut
   to a line);
3. older runs as **one line each**: date, workflow, status, inputs and the first
   step's result;
4. a count of runs left out, when even those lines do not fit.

The whole section never exceeds the memory's **budget**: 2,000–32,000
characters (about 500–8,000 tokens), 8,000 by default. To leave the memory out
of one step, such as a quick check, clear **Include the run's memory** on that
step (`includeMemory: false` in the workflow JSON). Dry runs never read or add
to memory. A rehearsal reads it and adds nothing.

## What a run adds

When a run that continued a memory succeeds or fails, Orchevia adds its notes. The notes are
built from what the run recorded, never written by an agent about itself:

- the run's inputs;
- each step that ran (its latest visit): its kind, status and exit code, and an
  excerpt of what it reported (the start of an agent's reply, the end of a
  command's output, an approval's note);
- the files agents reported changing, and the `https://` links that came up.

Inputs whose names look like credentials (`password`, `token`, `secret`, `key`,
`auth`…) are recorded as `[redacted]`, and `user:password@` is removed from links.
Before they are stored, notes are scrubbed of token-shaped text (`ghp_…`,
`sk-…`, `xoxb-…`, AWS and Google keys, and any unbroken run of 24 or more
letters and digits). Git commit ids, UUIDs and names made of short words, such
as branch, file and test names, are kept. Notes are dated when their run ended,
also when you add a run later. Each run's notes are at most 6,000 characters, and a memory keeps its
newest 200 runs, dropping runs already folded into the summary first.

## Compaction

A memory that grows past its budget is shortened when runs read it (older runs
become one line each). To keep their substance instead, choose **Summarize older
runs with** a profile. When a run pushes the memory past its budget, that CLI
rewrites the summary to include the older runs (one short prompt on your plan,
run in the background after the run ends), and those runs are marked **In the
summary**: kept for reference, no longer sent to runs. The newest two runs always
stay as they are. **Fold older runs in now** does the same on request.

The summary is yours to edit; a summarizer rewrites it within half the budget,
so it may shorten what you wrote. A compaction never overwrites an edit made
while it ran, and saving the memory from a page opened before a compaction keeps
the new summary (or asks you to refresh if you edited it too); if one fails (the CLI is missing, signed out or replies with nothing), the
memory shows why, runs keep reading it with older runs shortened, and nothing
about the run changes.

## Privacy and limits

- Memory lives in the app's local database, next to workflows and runs. Clearing
  run history keeps memories; deleting a memory removes its summary and notes,
  never runs or workflows. Deleting a summarizer profile sets its memories back
  to shortening older runs.
- Runs that fail, including ones a quit or crash stopped, add their notes like
  any finished run; cancelled runs and rejected approvals add nothing.
- Agents read memory as part of their prompt, so it goes wherever the agent's
  CLI sends prompts. Leave memory off for steps or workflows that handle data you
  would not put in a prompt.
- The summarizer only writes text. It runs the chosen profile's CLI and model
  without the profile's permission level or browser: Claude Code with no
  built-in tools and no MCP servers (`--tools "" --strict-mcp-config`), Codex in
  a read-only sandbox, other CLIs with their own settings. A backlog larger than
  one prompt is folded in batches.
