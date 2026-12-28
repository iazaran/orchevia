# 1.3.1: a second look

Releases 1.1 to 1.3 brought a lot in a short time. This one adds nothing. Eight areas of the app and the
website were read again from the start, and what did not hold was repaired with a test.

## What was decided

- **Text that a person typed is never lost without a question.** `useUnsaved` asks before a form closes.
  A `Modal` around it asks too, for Escape, a press outside and its corner button (`LeaveQuestions` in
  `src/lib/windows.ts`). Answers, decisions and feedback of a run stay in the store until they are sent.
- **Stop rather than guess.** A table with too many filled cells or an open quotation mark stops the step
  and names the line. This can stop a saved workflow that put values under the wrong name before.
- **A conversation is counted once.** Claude Code since 2.1.277 and Codex report what the whole
  conversation used. Each session row keeps these totals, and the next turn counts only what it added.
  When the numbers do not fit together, the reported one stays. Runs that are saved already keep theirs.
- **An answer counts when it is whole**, also when its program does not end. After 60 quiet seconds the
  program is ended and the step goes on (`AgentOutput::settled`). Not while Claude Code has work in the
  background or set itself a time to go on.
- **Words from a browser that may only run and approve never reach a command**: not from its inputs, a
  note, the changed words of an approval, nor through the tool of an app (`browser_inputs.rs`).
- **What a program changes by itself is no conflict** when a browser saves an automation, a memory or an
  example. The version of 1.3.0 still counts, so an old page and a new app understand each other.
- **A run whose end could not be saved** is ended later by the process that worked on it, and by no
  other one.
- **After Stop a commit gets ten more seconds.** Then Git is ended as at a time limit, so that it takes
  its lock away. Every other Git command finishes first.
- **No step builds on a result that is not saved** (`engine/saving.rs`). The result waits in memory and is
  written again after 1, 4 and 15 seconds. No command and no AI runs again for it. After that the run
  fails, without its failure route. What an AI cost is kept.
- **Undo keeps 14 days and 1 GB.** The number of runs is no limit any more.
- **A form asks before it brings back what was deleted.** Only what was saved before counts
  (`toChange` in `mayReplace.ts`). Another page can open a form for something new that already has an id.
- **"Start with the newest one" is a person's choice until the first check.** After it, while the watcher is
  on, the program unticks it. Both the form and `paired.rs` use this rule.
- **A yes of a browser is checked with the workflows that its run kept** (`run_tree`), not with the saved
  ones, because the run uses the kept ones.
- **The 15 minutes of a single date go on** during sleep and after a restart (`schedule.<id>.trying`).

## Traps

- `git checkout NAME` takes a name that is no branch for a file or folder and sets its changes back. The
  `--` after the name prevents that.
- `total_cost_usd` and the tokens of Codex are totals of a conversation, not of one turn.
- A copy of the search patterns for private texts for each search is far slower than one set that is
  replaced after 30 seconds.
- A page that asks something for every step of a workflow must not look at all other steps each time. Work
  that is the same for all of them is done once for the drawing.
- A worktree can hold the only copy of a file in a folder such as `build/`, or the project's own file can be
  a link into it. The list of copies and the step look for both.

## Left for later

- A result that waits in memory is lost when Orchevia closes while nothing can be written.
- Only the last run of a schedule is stored. After a clock that was many hours ahead, an earlier time of the
  same day can run twice.
- An update straight from before 1.1.0 can bring the sample workflow back once.
- The rules for private texts have a limit of length for mail addresses. Without it, a long text takes
  seconds in a browser.
- The word "copy" in the name of a copied step is not translated.
- Not tried for real: a full disk, an update on a dead line, an app that sends files, macOS and Windows.
