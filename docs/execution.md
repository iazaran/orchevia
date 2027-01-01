# Execution semantics (workflow engine v3)

This document is the contract for how Orchevia runs workflows. The persisted
workflow definition captured when the run starts is the source of truth;
canvas positions never affect execution.

## Graph rules

- **Entry:** exactly one `start` node. Validation rejects zero or multiple.
- **Acyclic by default:** any cycle must pass through a `condition` node (loop
  guard) and every node on the cycle must set `maxVisits >= 2` (explicit bound,
  max 100). Otherwise validation fails with `cycle-needs-condition` /
  `cycle-unbounded`. Loop edges into `end` are rejected.
- **Scheduling:** a node runs when all its non-loop incoming edges have
  resolved (a join waits for every branch) and at least one was taken. Loop-back
  edges never gate readiness; a taken loop edge re-arms its target's cycle.
- **Determinism:** ready nodes start in workflow definition order. Parallel
  branches run concurrently (bounded, see below) so _completion_ order varies,
  but routing decisions are pure functions of recorded results.
- **Skips are records:** untaken branches are recorded as `skipped` node
  results (visible on canvas overlay and in run history), never silent gaps.
  Nodes unreachable from Start remain validation warnings, receive a durable
  skip, and do not prevent connected paths or joins from completing. Resuming
  an approval preserves those skip rows without duplicating them.

## Node behaviors

| Node                | Behavior                                                                                                                                                                                                                                                                                                                                                                     |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `start` / `end`     | Instant success markers.                                                                                                                                                                                                                                                                                                                                                     |
| `command` / `agent` | Run a local process with separate arguments (a shell only when explicit), optional bounded retries and per-node timeout up to 12 hours. Commands default to 600 seconds; agents use their profile default. Non-zero exit fails the node. A Command with a `scriptFile` runs `<executable or bash> <resolved script> <args…>`; Runs shows the exact command each attempt ran. |
| `approval`          | Pauses the run durably (`paused` row + run status `paused`). Resumes via approve (records `approved` + optional note) or fails via reject. Approvals engage only when no other branch is in flight.                                                                                                                                                                          |
| `condition`         | Evaluates a constrained expression (see below) and routes to the `true` or `false` labeled edge. Missing variables or type errors fail the node.                                                                                                                                                                                                                             |

## Edge labels (routing)

| Label               | Meaning                                                                          |
| ------------------- | -------------------------------------------------------------------------------- |
| _(none)_, `success` | Taken when the source succeeds.                                                  |
| `failure`           | Taken when the source fails (recovery path).                                     |
| `true` / `false`    | Taken when a `condition` evaluates accordingly. Only valid on condition outputs. |

A failed node with no taken `failure` edge fails the run immediately
(fail-fast: siblings are cancelled). A failed node _with_ a failure edge keeps
going — the recovery branch is a normal path from there. Unknown labels warn at
validation and behave as success edges.

Structured Agent responses that identify a provider budget/turn limit, or that
lack a completed structured result, are incomplete work. They fail the run without
taking ordinary failure edges, so a publish or approval fallback cannot treat an
unfinished review as clearance. Partial output is preserved. Adjust any provider
profile cap and use deliberate failed-run recovery before replaying such work;
extending an Orchevia attempt budget does not change a provider's own cap.
Explicit local process timeouts retain their configured retry and failure-recovery
behavior; they are distinguished from unexpected missing terminal responses.

The next steps start once the result of a step is saved. When the database cannot take it, for example
because the disk is full, Orchevia tries to save it again for about 20 seconds and does not do the work
of the step again. After that the run fails, without the failure route of the step, and says why.
What the AI cost still counts.

## Conditions

Small deterministic formulas: `<variable> <operator> <literal>`, joined by one
logic (`and` / `or`; mixing is rejected). Operators: `==`, `!=`, `contains`,
`not contains`, `verdict`, `>`, `<`, `>=`, `<=`. No scripting, no function calls, no eval.

**is exactly PASS or FAIL** is for an AI review that decides. Ask the reviewer to
reply with `PASS` or `FAIL` and nothing else. `PASS` and `FAIL` pick a branch. Any
other reply, such as `Verdict: PASS`, fails the step, so an unclear answer never
continues as a decision. Connect a failure edge to handle that case.

Conditions can use `workflow.name`, `workflow.id`, `run.id`, `input.<name>` (declared workflow
inputs), `node.<id>`, `node.<id>.output`, `node.<id>.output.<field>`, `node.<id>.status`,
`node.<id>.exitCode`, `node.<id>.severity`, `node.<id>.visits`. Unknown names
fail validation (`condition-unknown-ref` / `prompt-unknown-variable`) and, if
somehow reached at runtime, fail the node instead of guessing a branch.

`node.<id>.severity` is the highest severity an Agent step reported. ```finding
blocks win when present; otherwise a `P0`–`P3` tag in the prose counts unless it
names the scale (`P0–P3`) or is negated right before it (`no P1`, `zero P0 or
P1`, `no blocking (P0/P1)`), so "No P0/P1 issues found" reports nothing while
"Found P0/P1 issues" reports P0. When in doubt it reports the tag rather than
hiding it. A review with no findings reads as an empty string, so `severity
contains P1` is simply false, and a later visit replaces an earlier one.

## Retries

`retry: { maxAttempts: 1–10, delayMs: 0–60000, backoff: bool }`. Every attempt
is a history row: non-final failures are `retrying`, the final one is
`succeeded`/`failed`. Backoff doubles the delay per attempt (capped at 60 s).
Delays are cancellation-aware. Timeouts count as failures and are retried under
the same policy. A Claude node whose tool calls were refused
([refused tool calls](agents.md#refused-tool-calls)) fails without automatic
retries, because the same profile would be refused again. Its failure route still
runs. A step that publishes something by itself (`publishes`) is tried again only
when it certainly did nothing, for example because the program did not start or the
AI reached its limit before any work.

When the AI of a step does not answer, for example because its plan reached its limit, the step can
go on with [another AI that you chose](agents.md#when-an-ai-does-not-answer). That one gets the
retries of the step again.

## Loops

Review/fix pattern: `… → review → condition(true → fix → review, false → end)`.
Each loop-back needs `maxVisits >= 2` on the cycle nodes; exceeding it fails the
run with `Loop limit exceeded`. While a loop can still go round, edges that leave
it stay pending: the pass that takes one resolves it, and the ones left are
skipped once every step of the loop has finished, so exits are never skipped
prematurely. This also holds when the condition's taken branch loops back through
another step (`condition -true-> fix -> tests -> … -> condition`) and for failure
routes out of the loop; branches inside the loop resolve as usual. When several
reviewers feed the condition, loop the fix back to all of them
so none keeps a stale finding. Side nodes off the cycle path run once (documented limitation: put
per-iteration work on the cycle with its own bound).

Each pass decides the steps after the loop again (since 0.1.23). A step the
previous pass skipped downstream of the loop, such as a failure route that pass
did not take or the steps after a condition a failure skipped, runs if the next
pass takes it. Each edge counts once per pass, so a step's second visit is not the
arrival of another branch at a join after the loop. A step that fails when its only
failure route already ran fails the run.

`node.<id>.visits` exposes completed visit counts for loop-exit conditions.

### Nested loops

A loop can run inside another (since 0.1.24), for example a fix loop inside a
review loop:
`… → tests → gate(true → fix → tests, false → review) → again(true → tests, false → publish)`.
The outer loop may go back to the inner loop's first step, as here, or to a step
before it.

- A loop is the steps its loop-back repeats. An inner loop is only its own
  steps; an outer loop includes the loops inside it.
- Leaving the inner loop is an exit even though the path comes back through the
  outer loop: while the fix loop goes round, `review` waits instead of being
  skipped. The steps after the outer loop, including a join fed by another
  branch, wait for the outer loop's last pass.
- Going round the inner loop re-runs only its steps; going round the outer loop
  re-runs everything inside it, inner loop included.
- `maxVisits` and `node.<id>.visits` count the whole run, not one outer pass. An
  inner step's bound must cover all its rounds on every outer pass; the pass
  that goes over fails the run with `Loop limit exceeded`.
- A failure route that leaves both loops ends them: the steps after the loops
  that it does not lead to are skipped.

## Running another workflow (v1.1.0)

A **Run a workflow** step starts another of your workflows as a run of its own, with
its own steps, folder, approvals and limits. The step waits for it. Its result is the
result of that run: what its last step before End said.

**Values.** Each input of the chosen workflow has a field that takes the same variables
as other steps. An empty field uses the input's default. A result that is not there,
because its step was skipped, fails the step instead of passing an empty text. When you
choose another workflow, every value stays. The step names the values that the chosen
workflow has no input for, so you can copy or remove them.

**A list.** With **Run once for each item of a list** the step reads a list from its
**List** field: a JSON list, alone or in the last code block of a text, or one item for
each line. `{{item}}` and `{{itemIndex}}` (1, 2, 3…) are then usable in the values. The
list is read once, when the step starts. Items run one after another. An empty list
succeeds with an empty result, but not when the step that makes the list was skipped:
then the step fails and says so. The step's output is a JSON list in the order of the
items, each `{"item", "status", "output"}` or `{"item", "status", "error"}`.

**When an item fails.** _Stop_ fails the step, and the items after it do not start.
_Go on_ runs the rest. The step then succeeds and names the failed items, or fails when
every item failed.

**Limits.** At most 3 levels of workflows below the first, 50 items in a list and 200
started runs below one run. A workflow can never run itself, also not through others:
that is refused when you save and again when a run starts. Steps that run a workflow take
turns: the next one starts when the whole list of the one before is done.

**What runs is fixed at the start.** The first run keeps a copy of every workflow below
it. A change you make meanwhile counts for the next run. When the workflow changes on another device
right when you press **Start run**, nothing starts: look at it, then press again.

**Waiting.** When a run below asks for an approval or an answer, or reaches a limit, the
runs above it wait as soon as nothing else in them can go on. Decide in the run that
asks (it has an Inbox entry, and the step has a button to open it). The others then
continue by themselves.

**Folders.** Only one run works in a workspace folder at a time. An item whose folder is
in use by a run that works waits for it. If that run is paused, the item fails with a
message, because the wait could last for days.

With [a worktree for each run](./integrations.md#a-worktree-for-each-run-v110), the
setting of the workflow that runs decides:

| The workflow below                                                         | Where it works                                                                                                                                                                                                                 |
| -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Has the setting on                                                         | In a worktree of its own, one for each item. It starts from the last commit of the project folder, so it does not have the files of the run above. It waits for no other run.                                                  |
| Has it off, the run above has a worktree, and both use the same repository | In the worktree of the run above. It sees the files there, and your checkout stays as it is. The run above removes the folder at its end. It does not start when it works in two repositories that each have a worktree above. |
| Has it off otherwise                                                       | In its project folder, as usual.                                                                                                                                                                                               |

A worktree can also start from
[the newest state on the server](./integrations.md#start-from-the-newest-state-on-the-server-v130)
instead of the last commit (v1.3.0). Orchevia fetches it before the first step, and the run stops
there when that fails. Folders that had to stay after their runs are in
[one list](./integrations.md#what-runs-left-behind-v130).

To hand work from one item to the next, commit it on a branch or leave the setting off
for the workflow below.

**Usage limits and cost.** AI attempts and reported spend of the runs below count for the
limits of the runs above. A run below gets its own saved limits, but never more than what
is left above it. When it stops at a limit and you let it go on, the runs above that have
too little left get as much more. Going on without a limit is possible only when no run
above has one. In **Usage & costs** and in the monthly budget each step counts once,
in the run where it ran.

**Cancel, restart, recover.** Cancelling a run cancels the runs below it. Cancelling a run
below fails that item. After a restart, runs that waited still wait. Runs that worked are
closed as failed, with those above and below them, also when the step is set to _Go on_.
No item starts again by itself.
**Go on from this step** on the first run keeps the items that succeeded with the same
values. The item that failed
continues where it stopped, in the same folder: it uses the results of the steps that
succeeded and starts at the one that failed. If its worktree is gone, it starts from its
first step, but only when that sends nothing a second time; otherwise the item fails and says so. The items after it then run. In a loop this counts for the round that failed;
rounds before it run again. All items start again when the step itself had succeeded, or
when a step before it runs again too, because its work may be different now. A run below is
recovered and deleted only with the run that started
it. A failed run stays in the history while a run that recovers it is open. When the run of
an item that succeeded was deleted, a later recovery stops at that item, because doing it
again could publish something twice.

**Strict conditions.** **is exactly PASS or FAIL** works on the result of the step, when
the last step of the other workflow gives that reply. When that last step prints nothing,
the condition fails; an earlier PASS does not count. Orchevia then does not ask that
step for a short result, which would add text to the reply. A list of results is never PASS or FAIL, so such a condition fails
after a step with a list.

**Dry run.** The step goes through the other workflow as a dry run: its steps succeed, its
approvals are given and nothing real starts. A step that a strict condition reads
replies PASS. A fixture for the step replaces that.

**Import, export and Build with AI.** The step keeps the id of the workflow. On another
computer, or after that workflow is deleted, the step asks you to choose one. Build with AI
and Refine can add the step but leave the choice to you. An export to n8n gets a
placeholder with a note.

## Parallelism

Up to 4 nodes execute concurrently per run (separate processes; SQLite writes
serialize briefly on the DB mutex). Cancellation and fail-fast propagate via a
shared flag that stops in-flight children. On Linux and macOS every child leads
its own process group: cancel and timeouts send `SIGTERM` to the group, allow 2 s,
then `SIGKILL` the rest, so descendants (shells, MCP servers, `npx`/`uvx`) stop
with it and partial output is kept. A normal exit does not signal the group.
On Windows every child has its own job object, and cancel and timeouts end
everything in it at once.
Command and Agent stdout/stderr snapshots are stored in the running node row about
every 250 ms when output changes, and every 2 s once they are long. The Runs view polls while a run is running or
paused (every 1.5 s); a finished selected run is not reloaded unless its results can
still change. Canvas overlays show status badges rather than log tails.

A run's page opens with its facts (start, duration, step count with skipped and
failed steps, agent attempts, cost on your plans and API value), then a
**Report** taken from the step that leads straight to an End node (a summary
step), falling back to the last agent output. Leading `Key: value` and
`KEY=value` lines show as a two-column list; the rest is formatted text. A
failed run's report names the step it stopped at, or the approval that was
rejected. Condition and approval steps never supply the report themselves.

When a run succeeds but its last working step printed nothing, or only a test log, PASS
or FAIL, or data such as JSON, the report is a table with the last result of each step.
Below it stands a short answer to a task that was done once, also when it is data.
It comes from the recorded results: no AI writes or checks it. Text from an earlier step
stays below the table, because it cannot confirm what the final step did. **Open full
report**, **Copy** and **Save as .md…** give the same: the table and the full text. After
a test command they also have what the test runner wrote to stderr. The report of a dry
run always says that its results are simulated, also in a shared link. The table is only in
Runs: `orchevia run` and a shared link give what a step printed.

Open **Raw** for the original text, **Open full report** for the expanded view
or **Save as .md…** for a Markdown copy. Check links and receipts before treating
an external action as confirmed. A successful process exit alone cannot prove it.

**Timing** links to the numbered step cards. A step has the same number as under
**Steps** in the workflow, and a second visit keeps it. Numbers,
card edges and timing bars use the node colors from the workflow snapshot.
For example, an AI step stays pink and a Command stays blue through retries.
Read the status label for the outcome. The **LIVE** badge marks a running
or paused run. Each card also shows available actions such as saving a
command to the project playbook.

Command and Agent output is capped at 200,000 characters per stream; capture
retains at most 800,004 bytes per stream to accommodate UTF-8. Additional output
is drained and discarded while still extending an output-sensitive deadline.
Blocking CLI calls (including workflow generation) drain both streams while the
child runs and retain at most 256 KiB per stream. Truncated output carries a
visible marker and never splits a UTF-8 character.
After the direct child exits or is stopped, blocking calls drain for at most two
seconds, preserving captured output even when a descendant holds the pipes open.
MCP exchanges never wait on such a pipe: a timeout or cancel returns once the
server's group is stopped.

Claude and Codex prompts are written to the CLI's stdin, which is then closed; a CLI
that exits without reading it does not delay the node. Children receive the search
`PATH` resolved from your login shell (see [agents.md](./agents.md)).

## Approvals, recovery, restarts

- Command and Agent results appear as `running` rows before completion;
  final status and output replace the same row. Other results (including
  `retrying`, `skipped`, `paused`) are written before routing continues. Resume
  replays terminal history only.
- `paused` runs survive app restart and resume via approve/reject (with optional
  annotating note stored on the decision row).
- Approval decisions atomically claim a currently paused run and record the
  decision. Repeated or concurrent decisions are rejected; cancelling a paused
  run prevents later approval. Downstream work starts once after approval.
- The UI sends the paused result row's ID with each decision. The transaction
  checks that ID against the current gate, so a delayed duplicate cannot approve
  another gate or a later visit to the same gate. Core callers may omit the ID
  when deliberately deciding whichever gate is currently paused.
- New runs persist an immutable workflow definition and use it when resuming,
  so later saved edits affect future runs. Older runs without a snapshot use
  the current saved definition; their original definition cannot be recovered.
- Workflow deletion is refused while it has running or paused runs. Deleting
  an inactive workflow also deletes its finished run history and node results.
- Runs whose process has ended are marked `failed` ("Orchevia closed…"):
  their child processes are gone and silently resuming external work is unsafe.
  A run that a [command in a terminal](command-line.md) still works on goes on.
  Any `running` node result is also marked failed while its captured output is
  preserved.
- `retrying` rows are intermediate: a restart during a retry delay re-runs the
  node from attempt 1 (prior attempts stay visible in history).

### Approve the exact words

With **Show exactly what will be sent** on, an approval prepares what the steps after it are
about to do, before it asks. It comes on by itself when a step after the approval sends, posts or
saves something, also when you set that up later. If you switch it off, it stays off. You read,
on the run page, in the Inbox and on a paired phone:

- each comment, message, request, app call and file, with where it goes and as whom, and the
  finished text;
- for a step that keeps records in a table, the rows it would add, and how many entries need a
  look;
- for a step that makes or sends an [e-invoice](./e-invoices.md), its number, customer and amount;
- what it was made from: the commit of a pull request, or a file, and whether that is still the
  same;
- which steps after it cannot be shown, such as an AI that has not written anything yet.

You can change the words. Your yes stands for this text and nothing else: the step sends it as it
is, and no AI is asked again.

Right before it sends, Orchevia looks once more. It sends nothing and asks you again when

- the pull request got a new commit, was closed or merged, or a file it read was changed;
- a table was changed so that other rows would be added now;
- it would now go to somebody else, or run as somebody else;
- the text in the workflow is a different one, or your yes is older than 24 hours.

What the run changed itself is no news. That is a commit that one of its Git steps made, and what a
step of it changed or committed in the run's [own worktree](./integrations.md#a-worktree-for-each-run-v110)
while it was at work. In a folder that you use too, Orchevia cannot tell a commit of a program or an AI
from one of yours, so it asks. Do not work in the worktree of a run yourself while its steps are at
work: at that moment your changes count as those of the run.

**When an earlier try got no answer.** Going on with a run asks for a yes to exact words again. Orchevia
first looks for what the earlier try sent, and the card says above its buttons what it found:

| The card says                     | What a yes does                                                                            |
| --------------------------------- | ------------------------------------------------------------------------------------------ |
| It is there                       | It is not done a second time                                                               |
| It is not there                   | Orchevia looks once more, and does it only when it is still not there                      |
| Nobody can tell                   | Nothing yet. Look there, say **It is there** or **It is not there**, and then decide       |
| The same is done once more        | It changes nothing when it is there already, such as a request that replaces a whole entry |
| Another run is doing it right now | Nothing yet. Wait until that run is finished, then look again                              |

When you changed the words and then say **It is there**, your change is left out. What is there stays as
it is, and you change it in the service itself.

When everything that the approval is about is there already, there is nothing to ask. The run goes on
by itself with what is there, and the step says so. A changed file still asks, because it can be gone
again. An ordinary approval keeps its earlier yes and does not show this. The step after it looks, and
stops when nobody can tell.

**Check the new version** runs only the steps again whose source changed, and those that build on
them, and then asks again. A service cannot promise more than it offers: GitHub accepts a comment
without checking the commit it is about, so between that last look and the comment there is a
moment that nobody can close. The card says so.

**When the facts were checked.** With a step that
[checks the facts](steps-without-ai.md#check-the-facts-in-a-text) before the approval, the card
says for each text "3 facts checked, 1 has no source", shows each fact with the words of its
source, and marks in the text what has none.

- Words that you change are compared again with the same sources. You can say yes when the result
  for exactly these words is there.
- Something without a source can go out this one time when you write why. Your reason stays with the
  run. The next run asks again. When two checks stop the same words, each one needs its own reason. When
  a source says something else since you wrote it, the field is empty again and the card says why.
- When a source takes the text back while it waits, such as a mail that cancels the booking, the
  Inbox moves it from the texts that only need your yes to those that are not ready, and says why:
  "Noor cancelled on 10 May at 14:12." An older window or another device cannot send it any more.
- When a source cannot be read, nothing is sent, and the card says which one.

Orchevia looks at the sources again when you open the card, right before it sends, and when a
watcher of the same workflow finds a new mail or file. It does not look all the time. To hear of a
cancellation while a text waits, let new mails or new files start the workflow. An ordinary approval
shows no facts, but the step after it stops when a source changed them since the check.

These approvals never answer themselves, and a browser that shows an older version of Orchevia can
only reject them. An ordinary approval, and feedback for a finished step, work as before.

### Sent and changed

Before a step sends, posts or writes something outside, Orchevia writes a line for it, and closes
the line with the answer. **Runs → Sent and changed** lists all of them, and each run shows its
own. A message that only comes to your own Inbox is nothing outside. It has no line, and an approval
before it asks again when you go on with a run.

When an answer gets lost, because the line, the program or the power was gone, the line says
**Please look**. Whoever goes on with the run, on any device, meets the same line:

- When Orchevia can look there itself, as for a comment, a pull request, a reply draft in Outlook or a
  file, it does. What it finds is not done again. A new file whose name was taken has a number, such as
  `report (2).txt`, and is found also when `report.txt` is gone since. A step that saves over the file
  before it is only done when that file itself has the new text, exactly as the step writes it.
- Otherwise the step stops and you say **It is there** or **It is not there**. It is never sent
  again on a guess.
- What an earlier try confirmed is not repeated, also after a restart, a second tap or a press on
  another device.
- An approval that [shows exactly what will be sent](#approve-the-exact-words) says all this before you
  answer.

A look only counts when it is certain. Orchevia asks you, and says why, when

- the list that it got was not whole, or an entry in it had no time.
- you are signed in with another account now than at that try. It names both.
- several things could be the one it looks for. A draft in Outlook is the one of the step only with the
  same people, title and text, and when it was made after the try began.
- a comment of yours on GitHub is newer than that try and has other words. You can have corrected it
  there. A comment that another step or run of Orchevia posted does not count. One with the same words
  from just before the try, or from the same second, is no proof then either.
- a job on GitHub was started and the answer got lost. A run of the same person on the same branch is
  shown to you, and it is no proof.

A web request that a service answers with **another page**, as many forms do, does not stop the step.
The page does not say whether it worked, so the line says **Please look**, and a run that goes on from
there asks you.

This holds for a run and for everything that went on from it, also when you delete a run in between.
When you go on twice from the same failed run, both know what the other one did, and the same thing is
still done once. When the other one is at it at that moment, this one stops and says so. When an
earlier try sent **other words**, for example because an AI wrote the text again, the step stops once
and shows you what went out. Your yes then means a second one beside exactly that.

A step that [keeps records in a table](./steps-without-ai.md#keep-records-in-a-table) has a line for
each row. When a save broke off, the step looks into the table and adds only the rows that are not
there. A row that you marked as **It is there** is left out, also when the table does not have it.
Entries that wait for a decision do not stop the run: it goes on, and they wait in
**Inbox → Entries for your tables** until somebody decides.

The same [e-invoice](./e-invoices.md#send-an-e-invoice) goes to the same address only once, also from
another run. If an earlier run sent it, the step takes the answer from then. If that answer got lost, the
step stops until you say whether it is there.

A program or an AI that publishes by itself is written down as well, but nobody except the program
can say what it did. So it is not tried again by itself once it was at work, also when the step has
more tries. You look and say **It is there** or **It is not there**. An agent of another system that
can do more than answer is treated the same way.

- `git push` is the exception: it goes out again by itself while it would push the same commits to the
  same place. Orchevia compares that right before each new try, also after the wait between two tries.
  With another commit, or with a forced push, you are asked. A pattern such as `refs/*:refs/*` also sends
  what was fetched from other places, so a change there counts too. You are asked as well when the project
  has thousands of branches or tags, too many to compare, or when its settings say what to push.
- An AI that asks you something may have done a part of its work before that. The page with the
  question says so, and your answer starts the step again.

After putting back a backup, runs from before it are treated as unsure, because the backup does not
know what was sent since. Orchevia looks where it can and asks you where it cannot. When you put back
another backup later, it asks again.

### Approvals that learn

A waiting approval says what follows a yes: **After your yes: sends data to api.example.com**.

The third time in a row that you say yes, without a note, the approval offers **With my yes, go on by
itself the next 10 times**. If you tick it, the following runs record the approval as **Went on by
itself, as you agreed** and do not stop. There is no "always": after 10 times you look once, and one
yes with the tick renews it.

It asks again earlier when

- the workflow, or one that it runs, changed. New labels and positions do not count.
- it was started with other values. What a watcher found, such as a new mail, may differ every time.
  What you set in the watcher, such as the page or the pull request that it follows, may not.
- another workflow runs it, or the one that runs it changed. What comes after your yes is up to that
  one too.
- an AI, a key or an app that it uses changed, for example after you gave an agent more rights, or
  its messages go to another service or browser.
- a run that went on by itself failed, was cancelled, or you undid its files. Deleting that run does
  not change this.
- you press **Ask me again**, in the run or on the approval step.

When you change who gets a message while such a run is still on its way, the message is not sent and
its step fails. The next run asks you.

It never answers an approval that is asked again after a correction, and never in a rehearsal or dry
run. When a failed run goes on, an approval that went on by itself is asked, and so is one before a
step that you changed. A backup does not restore it. A paired browser needs **Full access** to turn it on.

## What a workflow can touch

**What it can touch** lists, by name:

- **Leaves this computer**: services, websites and channels that get something, also as a part of
  a web address.
- **Changes on this computer**: folders, files and programs, and which file a step replaces.
- **Only reads**: websites, files, GitHub, and the mailbox that a check of facts reads.
- **AI that reads the texts**: which AI gets the texts, and whether it runs on this computer.
- **Keys it signs in with.**

**only after your yes** marks what no way through the workflow reaches without an approval. Workflows
that it runs are included, also when one of them asks you. You find the label under **More workflow actions**, before a run, in every
schedule and watcher, before you use a template and before you import a workflow.

A step marked **This step only reads** is listed as **Should only read, but can…** when Orchevia
cannot see that for itself, because a workflow from somebody else can carry this mark. An approval
that goes on by itself now does not count as your yes.

While a run waits for you, **After your yes** names what follows, up to the next question. It reads
the workflows as they were when the run began, and it also counts the runs above this one.

Below the lists stands [what may leave this computer](./security.md#what-may-leave-this-computer-v120)
in this workflow, and the steps that do not start with that choice.

The label is read from the settings of the steps, and in doubt it says more, not less. It is no
sandbox: a program or an AI with full access can do whatever you can do on this computer.

## Validation before execution

Errors block `start_run`; warnings don't. Beyond the schema rules, the engine
checks: required inputs supplied, referenced Agent Profiles exist with executable
CLIs on the search `PATH` (login shell `PATH`, Orchevia's own `PATH` and common
install directories), condition/prompt variable references resolve, true+false branches
present, label placement, cycle guards and bounds, retry/timeout bounds, input
name validity and uniqueness. See `workflow-schema.md` for the code list.

## Check before running (v1.2.0)

A folder that was moved, a program that was removed or a key that is gone shows up
before a run, not in the middle of it. The start form says **Ready** or, for example,
**2 things to fix first**. **See what to do** opens the list. You also find it under
**More workflow actions** as **Check before running**, and in every
[schedule and watcher](./scheduling.md#problems-before-a-planned-start).

The check looks at what the steps of this workflow need, and at the workflows that they
run:

- folders and files: they are there, Orchevia may read them, or write where the step
  writes, the disk has room, and a Git step has a Git project
- programs and AIs: the program is found, and Git, the GitHub CLI and the AI programs that
  Orchevia knows can say their version. When a step names the tools that it needs, the AI
  may use them
- keys: saved, and allowed for the host of the step
- environment variables: those that a script of a Command step cannot do without
- apps: saved, turned on, their program is there, and the app had the tool when Orchevia
  last looked, with the fields that the step fills in
- mailboxes, message services and websites that you showed: connected, on and still saved
- the values of the start form, the monthly AI budget, and in an automation also what you
  allowed
- [what may leave this computer](./security.md#what-may-leave-this-computer-v120): each step that does
  not fit the choice of the workflow. When bank accounts, card numbers, national numbers or many names
  are about to go to an AI outside as they are, it offers once to hide personal data first

**Fix this first** would stop the run. **This may stop it** depends on something the check
cannot know, such as a file that an earlier step still makes, or a step with a way on for
its failure. You can start anyway. **Good to know** is no problem, for example a path that
is only known in the run. The button beside an entry opens the place where you can change
it. The list never blocks more than before: what cannot start is decided when you press
Start. When you change an answer in the start form, the check looks again, and a result never
stands beside other answers than its own.

The check only reads. It changes nothing, gives no permission, sends no message, not even a
test, and asks no AI. So it cannot always tell whether an AI is signed in. It then says so
and uses the result of the last check in **Settings → Your AIs**, if there is one.
Windows does not say beforehand whether a folder can be written to, so there the check only
names a file that is read-only.

**Environment variables.** Orchevia looks at the text of a step that runs `bash -c`, `sh -c`
or `dash -c`. A variable is needed when the script says so with `${NAME:?…}`, or when it uses
a name in capitals after `set -u`. Orchevia only asks whether it is there. It never keeps or
shows the value. The entry says how to set it on Linux, macOS or Windows, so that an app
that you open from a menu sees it too. Nothing is said when the script sets the variable
itself, has another value for it (`${NAME:-x}`), or reads another file with `source`, and
nothing about a script in a file of its own. The preview of a new draft names the same
variables, and only those that are missing.

**An app that changed.** Orchevia remembers which fields each tool of an app has. The list
says when a tool needs a field that the step does not fill in, or refuses one that it does.
It goes by the last time that Orchevia asked the app for its tools. **List tools** in
Settings → Apps asks again.

**Check the connections** is the one part that uses the network, and only when you press
it. The names of the hosts stand above the button. A site or an AI service online gets one
request for the head of its start page, without a key, a path or a word of the workflow. An
AI program on your computer is asked for the list of its models. A mail server gets a
connection, and nobody signs in. The GitHub CLI asks github.com whether you are signed in.

**Try it safely** offers a [rehearsal](#rehearse-a-workflow), which asks the real AI, and
the [test on past work](#test-a-change-on-past-work) when the workflow has examples.

A [paired browser](./connected-workspace.md) shows what your computer finds. With **View
only** or **Run and approve**, it shows the list for the saved workflow, and it has no
buttons to change something or to check the connections.

## Inbox and run graphs

Inbox shows unread notifications by default. Mark read removes an item from
that view; Show read history makes it accessible again. Open run retrieves that
specific run directly, including runs beyond the recent list, and opens it in
Runs with its details selected; the selection survives list refreshes. A
successful navigation marks the item read; errors remain visible and leave it
unread. Show on the map in Runs opens the same run's saved graph and results as
a read-only overlay instead. Run graphs are read-only snapshots and refresh
their outputs while displayed.
A run that waits for a person shows its question first and keeps the buttons for
the answer in view. A finished run offers Run again, which opens the start form
with the same answers, and Change how it works, which opens its workflow.
What an event brought, such as the text of a mail, still counts as written by
somebody else when the run starts again. A run that a chat message started works
with the example conversation then, so nobody gets the answer a second time.
Use Edit saved workflow to return to the editable definition. Historical runs
created before snapshots use the saved definition as their existing fallback.

## Agent context controls

Optional session groups serialize related Agent turns within a run and exact
profile/directory. Only completed successful explicit CLI sessions are reused.
Failed resumed turns bypass automatic retries; later group members start fresh.
Selected completed-node handoffs have a combined excerpt budget; stored logs remain
available. See [workflow cost controls](workflow-costs.md) for limits and examples.

### Memory between runs (v0.5.0)

A run that continues a memory captures its text at start (in
`execution.memory`) and appends it, marked as context, to each AI step's prompt
after handoffs and feedback, unless the step sets `includeMemory: false`. When
the run succeeds or fails, its notes are added to the memory; a memory with a
summarizer profile may then fold older notes into its summary in the background.
Neither ever changes the run's status. Dry runs skip memory, and a recovery
reuses the failed run's text. Details: [run memory](run-memory.md).

## Rehearse a workflow

**Rehearse** shows what a workflow would do before it does anything. Choose it next to **Run**,
or at the top of the start form. It reads real data and asks the real AI, but holds back what
would send or change something. The form lists both groups before you start.

| Really done                                                                                                                    | Only shown to you                                                                                |
| ------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------ |
| Pages and services that are only read, lists, conditions, tickets                                                              | Messages, and requests that send something or whose address names an action, like `/sendMessage` |
| AI steps with Claude Code, Codex or an [AI service](./agents.md#agents-without-a-program), held to reading                     | AI steps with another program: Orchevia cannot hold it to reading                                |
| Commands known to only read: `ls`, `cat`, `head`, `tail`, `wc`, `git status`, `git diff`, `git log`, `gh pr view` and the like | Every other command                                                                              |
| Reading Git and GitHub steps                                                                                                   | Branches, commits, pull requests and comments                                                    |
| Steps you marked **This step only reads**                                                                                      | Apps, because an app could do anything                                                           |
| Workflows that the workflow runs; the same rules count there                                                                   | Waits and approvals: the rehearsal goes on at once                                               |

A step that needs the answer of a step that was only shown is only shown too: nobody knows that
answer yet. An AI step gets a note instead, and writes as well as it can without it. A condition
that needs such an answer takes the way that leads on, and says so.

Orchevia decides with the values filled in, right before the step. A `git log` that receives
`--output=file` from an earlier step is only shown.

The run is labeled **REHEARSAL**. **What it would have done** lists every held back step, and
opens the exact text of a message or request. **Run it for real** starts the same workflow with
the same answers. The AI is asked again, so its words can differ. Only what you rehearsed can start
this way: if this workflow or one that it runs changed in the meantime, rehearse it again.

- AI steps count for your plan, credit and limits, like in a real run.
- A step that was only shown needs no key, program or service, so you can rehearse before you
  connect everything.
- A rehearsal reads a run memory that exists and adds nothing to it. "Only new items" lists keep
  no item, so the real run gets the same ones. No watcher starts from it, and no alert is sent.
- A step that keeps records reads the real table and shows the rows it would add. Later steps get
  the same numbers as in a real run, and nothing is put into the list of entries that wait.
- A step that checks e-invoices really reads them. One that makes or sends an e-invoice checks it and
  shows it.
- Reading is real: a website sees the visit, and a service may count the request. A ticket is read
  with your own app, so that app starts. GitHub's own program may keep a copy of what it read.
- Claude Code and Codex run without your apps, plug-ins, skills and hooks, because those could do
  more than read. They can still search the web. An AI setup that names a program by its folder, or
  another program than `claude` or `codex`, is only shown.
- A page that leads on to an address that names an action, like `/delete`, is not followed.
- Git commands start without outside diff programs. Filters that a repository sets up for its own
  files, such as Git LFS, still run.
- A rehearsal is not shared with the web version by itself, and a Motif workflow has none.
- The mark **This step only reads** is yours to give. It goes when you change what the step does,
  when a draft changes it, and when a workflow comes from a file. The form names the steps that have
  it. Do not set it on a step that changes something.

To rehearse everything that comes in for a week, and to compare it with what you do yourself, let the
workflow [work alongside you](./work-alongside-me.md).

## Test a change on past work

You change one sentence in a workflow. Does it still handle last month's difficult mail? Keep that run
as an example, and Orchevia tells you.

1. Open a run that went well and choose **⋯ → Keep as an example**. Or open the workflow, choose
   **More → Examples and tests**, and pick from its past runs. Three to ten different ones are a good
   start.
2. Change the workflow. A moment after each change, Orchevia tries it on up to ten of your newest
   examples and shows a note at the top when one of them comes out differently. **Test on …
   examples** tries all that are on, up to 50.
3. Open an example to see the difference: each text, each field of a table or a JSON text, and each
   thing it would send or change, **Then** and **Now**. If the new one is better, choose **The new one
   is right**. From then on, this is what later changes are compared with.

**Nothing is sent or changed in a test.** Its rules are those of a [rehearsal](#rehearse-a-workflow).
It does not appear in **Runs**, keeps no item of a "Only new items" list, adds nothing to a memory and
starts no other workflow.

An example keeps what each step answered then. A test uses that answer for as long as the step asks the
same question, so it is free and does not depend on today's web page. `{{run.date}}` is the day of the
example. An answer of an AI belongs to the AI that really wrote it, with the settings that it had then. It
does not count for another model, also when the second choice of an AI stood in. The same goes for the
[AIs that check it](#let-another-ai-check-the-answer-v120). What failed then fails in the test too, also a
message that could not go out.

When the change makes a step ask something else, the answer of then does not count any more. Then the
example is **Not tested** until you decide:

- **Ask the AI** names who gets the texts of the examples and gives the number of AI attempts, with the
  cost range that earlier attempts suggest. The AI can only read. Its new answer is kept in the example,
  so the same question is never paid for twice.
- **Read them now** opens the changed pages, files and apps of the named steps anew. This yes is also
  needed for an app step that first looks up a name, for example a customer, for a table that records go
  into, and for an e-invoice that a web request sends.

A step that keeps records is another question as soon as its table, its fields or its other settings
change. After your yes, the test works it out on the table as it was then: without the rows that Orchevia
added since. It compares the values that the table would get, so a day that is read as another day is a
difference. A limit such as `today` means the day of that run, not the day of the test. When nobody can
tell any more what the table held, for example because one of these rows was corrected, the run is
deleted or an earlier step of the workflow writes in the same table, the example stays **Not tested**.
When several steps write in one table, the answer of an unchanged step counts only while the steps before
it that write there are the same, with the same entries and in the same order. A step on GitHub that got
another folder shows this folder, and the test does not look into it.

A yes is only about the steps that you see there. When the new answer leads to another step that asks an
AI or reads something, the test stops there and asks you again. It is also only about the AI with the
settings that it had when you said yes. When somebody gives it another model, service or right meanwhile,
Orchevia asks you again before it gets any text. While the page cannot read these settings, it offers no
yes. Press **Try again** there.

| Result     | Meaning                                                                          |
| ---------- | -------------------------------------------------------------------------------- |
| Same       | The same result, and the same things sent and changed. Line ends do not matter.  |
| Different  | Something came out differently. Only you know whether that is better.            |
| Went wrong | It ended with an error.                                                          |
| Not tested | A step could not be tried. It never counts as passed, and it says which and why. |

A workflow that you [brought from n8n](./integrations.md#compare-with-n8n) can have a run of n8n as an
example. Then the test shows each step beside what n8n did, and what both ended with. Such a test opens no
table and no e-invoice.

Each result also says when an example was different before your change already. A step that runs another
workflow is not tested here: give that workflow examples of its own. The same goes for an AI program that
Orchevia cannot hold to reading.

An example can also travel with the workflow, when all its values are made up. See
[share a workflow that shows that it works](./share-a-routine.md).

**When an AI proposes a change** (**Refine**), **Test it on … examples** tries the draft before you take
it.

### Compare AIs on the same past work

Would a smaller or a local AI do this job as well? **Examples and tests → Compare AIs** answers it with
your own work, not with a ranking on the internet.

1. Choose the AI step, or all of them, and up to three other AIs that you have connected. Each one says
   whether your texts go to a service or stay on this computer. Tick **My texts must stay on this
   computer** to leave the others out, also of the advice. Another answer can be a new question for the
   other AIs of the workflow, so they are named there too. With that tick, those that would send your texts
   away are not asked.
2. Every AI does the same examples. The AI of today keeps its answers of then. Nothing is sent or changed.
3. Answers that differ from what you accepted come one after the other, without the name of the AI. You
   see everything that an answer leads to: each thing it would send, where to and how often. Only answers
   that are equal in all of that come once. Say **Better**, **As good** or **Worse**.

Then a table shows for each AI how many results were right, how much is left to correct, the time and the
[API value](workflow-costs.md). When an AI does not report what an answer cost, the table says so and the
advice never calls it cheaper. Orchevia suggests a change only from three examples on, and only to an AI
that was right at least as often as yours. Both must have done every example. Until then it says **Too early
to say**.

### Does this step need an AI?

Some AI steps only filter, sort, count or fill in a text. A fixed rule does that at once, always the same
way and without an API value. Open an AI step and choose **Does this step need an AI?**, or let **Usage &
costs → Steps that may not need an AI** look through all workflows.

1. Orchevia reads what the step was given in past runs and what the AI answered. This happens on your
   computer, and no AI is asked. Rehearsals, tests and runs with another task do not count. It needs at
   least five answers to different texts.
2. It looks for a rule in the older answers: which entries stay, their order, the first ones, a total, how
   a line is written, or which values of a text go into a sentence. In JSON the number `1` and the text
   `"1"` are not the same answer.
3. It tries the rule on the newer answers, which it did not learn from. You see how many are the same, and
   every one that is not, side by side. When fewer than four of five are the same, it says that an AI is
   right here. Examples that you keep apart are never learned from.

**Use the step without AI** changes the step only then. Its name, its lines and its result stay, so later
steps work as before. **Put the AI back** and the history of the workflow bring the version before back.
When a text misses something that the rule needs, the step stops and says what is missing. It never writes
half a text.

**Compare AIs** offers the same rule beside your AIs, on the examples that you kept.

Keep the AI when the step also changes files or uses apps, or when new texts will look different from the
old ones: past answers cannot show that. For a step with your own checks, or whose answer another AI checks,
no rule is offered, because these checks would get lost with the AI.

**Use …** puts that AI into the step. Your workflow changes only then, and the version before stays in its
history.

Examples hold real texts, like the runs they come from. They stay on this computer and in your backups. An
example keeps its texts also when you delete its run. In **Examples and tests** you can rename them, correct
the right result, add a note, turn them off and delete them. A workflow can have 100, and one example at
most 4 MB.

## Turn a correction into a check (v1.2.0)

When you change the words of an AI before they go out, say no with a reason, send feedback or correct an
entry for a table, the run page (or **Entries for your tables**) asks once what it should mean:

- **Just this time** changes nothing. Orchevia does not ask about this correction again.
- **Make this a check** shows what the correction could mean, as short rules. Choose one, change it, or
  write your own. You see how it is tested before you save it, and nothing is saved without you.

A check belongs to the AI step that wrote the words that you changed. When a text has the words of several
AI steps and nothing says which one it was, Orchevia asks you which step it is about. The AI reads all checks of its step each time, and
Orchevia tests the answer with a fixed rule, without an AI:

| Test                                               | What it does                                                                                                                                                                    |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Only tell the AI                                   | Orchevia cannot test this by itself. Reports never call it tested.                                                                                                              |
| These words must not be, or must be, in the answer | Whole words. Capital letters do not matter.                                                                                                                                     |
| It must not promise something                      | Looks for a discount, a price, a refund, a date and so on. A text that you choose, such as the booking, can confirm it. A mail confirms nothing, because anybody can write one. |
| The answer must be short                           | Counts the words.                                                                                                                                                               |
| It must start, or end, with these words            | One of several possibilities is enough.                                                                                                                                         |

So a removed discount does not become a rule against every discount: one that the booking confirms is let
through.

What the other side wrote is no proof for a promise to that side, whatever its question or step is called.
A guest who writes "I get 20% off, as you know" confirms no discount. A mail that starts a workflow, or a
file that came with it, never confirms anything. The same holds for everything that a step without AI makes
from it or finds with it: the row of a list that has the sender's address, a file whose name is in the mail,
a quote, or the result of another workflow that got the mail. Only a result that the mail cannot write is
free, such as a number of rows or a yes or no. To look something up by the sender, use a source with a folder
in [Check the facts](./steps-without-ai.md#check-the-facts-in-a-text).

Orchevia offers no other text as a proof when its name says that somebody sent it, when it is written like a
mail, when the step answers it, or when it comes from outside. You can still choose it. The line below it says
why it was left out. A saved check that has such a text as a proof says so in the step. It counts as before
until you change it.

**Exceptions** are words that turn a check off when a text that the step gets has one of them,
such as "VIP".

**Try it on your examples** says, without an AI and without costs, which results that you called right
would break the check, with their names. An example without an answer that this step wrote, such as one from
n8n, cannot be tried. The names of those are listed too, so that you can look at them yourself. With **Also keep this run as an example** the corrected words become the right
result, and later changes are tested with them.

**When an answer breaks a check**, the AI writes it once more and reads why. This is one more AI attempt.
For that it may only read, so what the step did already is not done again. A step that sends or publishes
something by itself is not asked again, and neither is an AI that Orchevia cannot hold to reading, such as your
own program or an agent of another system that can act. When the answer still breaks a check, the step stops and nothing after it runs. The run page then offers:

- **Go on with my words**: change the answer, and the next steps get your words. No AI is asked. Your words
  count, also when they break a check, and **Checks in this run** then names that check.
- **Allow it this time**: the next steps get the answer as it is. The check stays, and **Checks in this run**
  says that you let it through.
- **Ask the AI again**.

Open an AI step to change its checks, turn one off or remove it, or to add one without a correction. A step
can have 20. They are saved in the workflow, so they are also in its history, its exports and its copies.
When you save a check that was changed or removed on another device while you had it open, Orchevia asks
before it adds yours. One that was turned off there stays off.

## Let another AI check the answer (v1.2.0)

Tick **Let another AI check the answer** in an AI step. One to three of your other AIs go through the
answer, each by itself, and must quote the texts. Orchevia looks for every quote. The first AI corrects a
mistake or defends its answer, and what stays open comes to you. See the
[guide with examples](./second-opinion.md).

## Undo file changes

After a run, its page says what it did to your files, for example "3 changed, 1 new". **Undo file
changes…** lists them. Tick what you want back and press **Put files back**. Changed your mind?
**Bring the changes back** restores what the run did, also days later.

Before an AI step or a command starts, Orchevia copies the files of its folder. Files that did not
change since the last time are not copied again, so usually only the first run in a folder needs a
moment. No Git is needed.

- **Files that something else changed too** are in the list, but not ticked: for example, you edited
  them after the run.
- **A file that another run changed too stays as it is**, such as a table to which both runs added rows.
  The list names that run. When it came later, undo it first. Then this one can go back too. When the
  record of a later run is damaged, nobody knows what it changed, so the file stays as it is too.
- **New files are removed** when you put them back, with the folders the run made for them.
- **Your work comes first.** The list shows each file as it is at that moment. A file that changes
  after that stays as it is, and so does one that you edit after putting it back. **Save the run's
  version beside it** then gives you both, for example `plan.md` and `plan (kept).md`. What is
  replaced is copied first, and without room for a copy it is not replaced.
- **When something goes wrong**, for example another program holds a file, the page names the file and
  why it stayed as it is. The next look finishes what was begun, or takes it back.
- **Not copied:** files over 20 MB, more than 500 MB or 20,000 files in one folder, your whole home
  folder, and folders that tools make again (`.git`, `node_modules`, build output and caches).
- **Not listed:** what Git steps, apps and online services did. Commits stay. After a change of the
  branch the page says so, because Git is the better way back then.
- A run in its [own Git worktree](#parallelism) never touched your folder, so there is nothing to undo.

The copies stay on this computer, in Orchevia's own folder, readable only by you. They go after 14
days, when you delete the run, or when they take more than 1 GB after a run. They are not in backups. Turn them
off in **Settings → Tools & folders → Undo file changes**, which also deletes them.

## Dry-run workflow tests

A dry run contacts nothing at all: you write the result of every step. It tests the route
through conditions, loops and retries.

Choose **Rehearse** and then **Dry run** in Workflows, review the inputs and edit the fixture JSON.
Fixtures are keyed by node id; each array supplies successive attempts/visits:

```json
{
  "review": [
    {
      "status": "succeeded",
      "stdout": "needs fixes",
      "structured": { "severity": "P1" }
    },
    { "status": "succeeded", "stdout": "ready", "structured": { "severity": "P2" } }
  ],
  "approval": [{ "status": "paused" }],
  "fix": [{ "status": "succeeded", "stdout": "fixed" }]
}
```

Commands, Agents, Git, GitHub, Ticket and MCP nodes use fixtures before any tool,
profile or directory lookup. Start/End/Condition nodes use the ordinary scheduler.
Every reached effectful attempt needs a fixture; exhaustion records a failure and
never invokes a real tool. A missing Approval fixture pauses for a human decision;
provided Approval fixtures use `approved`, `rejected` or `paused`. Each effectful
fixture uses `succeeded` or `failed`; stdout/stderr, exitCode and structured output
are optional. Reserved session/usage/provenance/`command` metadata is rejected.
Bounds: 1000 fixture attempts per node, 800000 output/structured bytes per fixture.
A simulated Command step still records the command it would have run (shown as
**Would run** in Runs); its script file is not looked up.

Normal structural validation, required inputs, failure routing, retry policies,
joins and loop limits apply. Supplied fixtures and execution mode persist through
approval/restart continuation. Test runs are labeled **REHEARSAL** and remain
inspectable, but cannot supply actual spend, actionable findings or verified
playbook commands. Fixtures verify the supplied scenario, not real tool behavior.
The browser follows these routing scenarios but does not prove native concurrency.

## Backing up workflows and run history

**Settings → General → Backup → Save a backup** writes one file with your
workflows, runs, automations, templates, memories and settings. It contains
prompts and results, so keep it private. It does not contain keys from the
computer's keyring, the connection to a web workspace or what a workflow prepared
while it [worked alongside you](./work-alongside-me.md).

**Restore a backup** first checks the file and shows what it holds. After you
confirm, Orchevia restarts with it. If the restart does not happen within an hour,
your current data stays. Automations start switched off, so that two
computers never do the same work. Finish running workflows, save open edits
and disconnect the web workspace before a restore. A file from a newer Orchevia needs that
version or a later one.

Orchevia also makes a copy before the first start of another version and before
each restore. It keeps the last two of each in the `backups` folder of its app
data. On Linux the app data is `dev.orchevia.app` under `$XDG_DATA_HOME`, which
defaults to `~/.local/share`. On macOS it is
`~/Library/Application Support/dev.orchevia.app`, and on Windows
`%APPDATA%\dev.orchevia.app`. If Orchevia cannot open its data at the start, its window
says why and offers these copies. [Install, update and recover](./install-and-recover.md)
has every step, also without that window.

To move one workflow, use **More → Import / Export**, choose **Export** and
**Orchevia Simple JSON**. To give it to somebody else together with examples that show that it
works, use [Share with examples](./share-a-routine.md).

Copy the workspace folder separately to keep files that runs made there. Its path
is shown in **Settings → Tools & folders → Workspace**. Restore the folders with
Orchevia closed, then open the app and check your workflows, settings and history.

## When a run fails

Open the run. The card at the top says in plain words what went wrong and what to do about it:
the step ran out of time, the AI is signed out, the limit of your plan was reached, a folder is
gone, and so on. Orchevia recognizes these causes itself, without asking an AI. **What it said**
shows the original text.

- **A fix with one click.** Where one setting solves it, the button names it, for example **Give it
  20 minutes and go on**. It changes the saved workflow and goes on with the run.
- **Suggest a repair** asks an AI that you choose. It gets the workflow, the end of what the failed
  step printed and what you know about it. It suggests the smallest change that helps. You see every
  change first, then choose **Apply and go on with the run** or **Only apply**. When the cause is not
  in the workflow, it changes nothing and says what to do. The button is missing when Orchevia
  already knows that a change cannot help, such as a full disk. What the step printed can hold words
  of others, so this AI can only read files and has no web search, apps or commands: Claude Code,
  Codex or an [AI service](./agents.md#agents-without-a-program).
- **A check of yours stopped the answer.** Change the words and go on, or allow them once. See
  [Turn a correction into a check](#turn-a-correction-into-a-check-v120).
- **Go on from this step** tries again. When you changed the workflow yourself since the run, choose
  **Go on with the changed workflow** or **without the changes**.

Finished steps keep their results and are not done again, also those of an earlier round of a loop.
There are two exceptions, and the card names these steps before you press a button, with those inside
of the workflows that it runs. When something else changed in the meantime, nothing starts and the
card shows the new list:

- With a changed workflow, the steps that you changed and all steps after them that use their results.
  New names and positions do not count as a change, and neither does a step on a way that the run did
  not take. It also uses the workflows that it runs as they are saved now.
- Steps whose files you put back with [**Undo file changes**](#undo-file-changes), and those after them.

For a step that runs a workflow for each item of a list, this counts for each item: items that worked
are kept, and the card names the steps of an item that has to start from its beginning. An item whose
folder is gone starts again only when its finished steps did nothing but read.

The step that failed starts over: what it already sent or changed stays. A run goes on in the place
where it began. When the changed workflow now works in a separate copy of the project, start a new
run instead.

**Choose for each step…** opens the list of all steps that do something. For each one choose **Keep
its result**, **Do it again** or **Skip it**. A skipped step gives nothing to the steps after it, so
they may be skipped too.

Going on creates a new, linked run; the failed one is unchanged. Without **the changed workflow** it
uses the workflow and the answers of the failed run. Very old runs that were saved without their
workflow cannot go on.

### What is done again

Failed/cancelled work invalidates graph and data dependents,
including context/input handoffs and loop cycles. Changing an upstream choice to
replay or skip also prohibits dependent reuse. Retained results enter routing
when ready, so joins still wait correctly; unaffected completed approvals are
historical reuse, while affected approvals ask again. Reused Agents never import
source provider-session metadata. Unavailable additional visits fail instead of
silently replaying a tool. Repeated requests with the same recovery request id
return the existing child; conflicting decisions are rejected.

## Timeline, spend and usage pauses

Open **Runs → Timing** to see which steps ran together, where the workflow
waited and which step needs attention. Select a step to read its details and log.
Compare attempts and repeated visits on a common axis.

![Timing view of two rounds of parallel reviews and an approval](./images/run-timeline.webp)

Concurrent bars overlap. Elapsed time comes from the run start and end times.
Approval and spend waiting extend to the decision or terminal run timestamp.
Unknown timing is labeled, and reused outputs appear as historical reuse with no
new duration. Older integration rows with only measured duration show that duration
with an unknown axis position. Output links scroll to the existing result details.

The optional [reported-spend guard](workflow-costs.md#reported-spend-guard) creates
a distinct durable pause. Ordinary Approve cannot bypass it. Review the spend
pause to increase the threshold or explicitly continue without it; Cancel remains
available. Pure graph completion after the final tool can finish without a pause.

The [workflow usage budget](workflow-costs.md#workflow-usage-limits-v0114) works
the same way for dispatched Agent attempts: exhaustion records a `guardPaused`
usage row (never a success marker) and pauses durably. Choose **Decide about the usage limit** to allow
more or to go on without this limit; ordinary approval
cannot clear it, and stale or duplicate continuations are rejected. Budget-limited
reviews contribute no findings, approvals or publications for unfinished work.

Inbox and desktop notices for a paused run say why it waits: an Approval step,
the spend limit, the agent attempt budget or feedback (v0.5.0).

A step's process is checked for exit before its deadline on every poll, so a step
that finished just as its timeout arrived counts as finished, never as timed out
and retried (v0.5.0).

The program of an AI can stay open after its answer, for example for a server that it
started. When Claude Code or Codex reported a whole and good answer and then nothing for
60 seconds, Orchevia ends the program and takes the answer (v1.3.1); the step says so.
While Claude Code reports work that goes on in the background, Orchevia waits for it
until the time limit of the step, as before.

## Reading a run (v0.2.0)

The divider separates run history from the selected run’s details. In a narrow
window, the details appear below the line. Each region scrolls independently.
Use Tab to focus either region. For a run with repeated reviews, **Review rounds**
compares the completed visits and links back to the original results.
[Review findings guide](./pr-review.md#review-rounds)

Each step card leads with what the step is for (its label and the first line of
its prompt, the command it runs, or its Git/GitHub operation), what it is doing
now while it runs, and what it achieved. Those facts come only from evidence the
engine recorded:

- **Agent steps** keep a bounded digest of the CLI's own events (`agentDigest`
  result metadata): files changed (from Claude `Edit`/`Write` tool inputs and their
  results, Codex `file_change` items), shell commands with the exit status the CLI
  reported, test runs among them (a known test runner such as `cargo test`,
  `pnpm test` or `pytest`), the agent's task list (Claude `TaskCreate`/`TaskUpdate` or
  `TodoWrite`, Codex `todo_list`), and its current action. A refused or failed edit
  is not listed. The live row's digest is refreshed with its output, so "Editing
  src/a.ts" or "Running cargo test" shows while the step runs. The agent's latest
  message is shown labelled as its own words. Shapes were checked against recorded
  Claude Code 2.1.303 and Codex 0.166.0 streams, kept as test fixtures.
- **Command steps** report their exit code; a test command (or output with a
  cargo, vitest, jest or pytest summary) reads "Tests passed: 12 passed" or "Tests
  failed (exit 1)". Every runner summary in the output counts, so a failure one
  runner reports is never hidden by another's pass, and a summary that counts
  failures reads as failed even with exit code 0. Simulated rows claim nothing about
  a real process.
- **What counts as a test run** (for agents and Command steps alike): a known runner
  in command position (after `cd … &&`, environment assignments, `npx`, `python -m`
  and similar wrappers), with nothing but `&&` after it, so its exit status is the
  command's. `cargo test | tail`, `pnpm test || true` and `cat vitest.config.ts` are
  ordinary commands, and so is a runner that only builds, lists or describes tests
  (`cargo test --no-run`, `pytest --collect-only`, `vitest list`, `--help`).
  Claude reports a failed call's exit code; a successful call has none, and none is
  shown.
- **Conditions, approvals, feedback checks** state the branch taken, the decision,
  or the check's verdict.

Labels tell executions apart: **Attempt 2 of 3**, **Visit 2** (a loop pass),
**Reused from run-…**, **Simulated**, **Correction for feedback #4** and **Feedback
check**. The run header shows how many steps finished, failed, were skipped or are
still to run, and which steps are running now ("in parallel" when more than one).

Commands, their output, what the program reported, what the AI did and what it used sit
under one closed part **Details and log** per step, open by default for a failed or cancelled step. An agent's
final answer, an integration's result and a short command output stay in view.
Errors, refused tools, findings and feedback are never hidden. Runs from before
v0.2.0 have no digest; their agent steps keep the earlier layout.

<a id="what-is-certain-v120"></a>

### Checks in this run

An AI can say that something works. Every run that waits or is over has a part **Checks in
this run**, with what really ran and how it ended, kept apart from what an AI only says.
It had the name **What is certain** before.

It is one closed line, **Checks in this run: none**, when no test or check ran, nothing is
open, and nothing was sent, changed or decided. Open it to see what the AI says and in which
language it was asked to write. Read such an answer yourself before you use it.

In all other runs the part is open. Its first line says in a few words what ran and what is
open, such as "3 checks ran, 1 was skipped. 1 thing is open." It counts a check once, with
its last result. The list below also has the earlier tries and the results of an earlier
run, and the first line then says how many. The details open below it:

| Part                                               | What is in it                                                                                                                                                                                                                                                                                             |
| -------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **What is still open**                             | What nobody knows, such as a message without an answer; entries, questions and approvals that wait; checks that failed or did not run; facts without a source; problems that a person let through, with their note; steps that did not finish; feedback that is not solved                                |
| **What was checked**                               | Each check that really ran, with how it ended: test commands and other checking commands with their exit code, decisions of condition steps, facts compared with sources, entries for a table, checks on GitHub. A check that did not run says why. A failure that a later try repaired stays in the list |
| **What other AIs say about an answer**             | Each [opinion of another AI](./second-opinion.md) with its quotes, whether Orchevia found them, what the first AI replied and what a person decided                                                                                                                                                       |
| **Where reviewers disagree**                       | What each side says, whose answer the run went on with, and what a person decided after it. [Review findings guide](./pr-review.md#when-reviewers-disagree)                                                                                                                                               |
| **What an AI says**                                | The words of AI steps, always as statements                                                                                                                                                                                                                                                               |
| **What people decided**                            | Approvals with their words, changed words, answers, feedback with the steps that were done again, entries, approvals that went on by themselves, and on which device                                                                                                                                      |
| **What this run sent or changed outside Orchevia** | The lines of [Sent and changed](#sent-and-changed): whether each one happened, how Orchevia knows, and the id and the address that the service gave                                                                                                                                                       |
| **What this is about**                             | Files that the run read, made, changed or deleted, with their size and checksum; commits; pull requests with the commit that was read; tables with the number of rows; messages, drafts and comments                                                                                                      |

No AI is asked for this. It comes from what Orchevia recorded while the run worked:

- **Words of an AI are never a result.** When an AI step says "all tests pass", the
  page puts the test commands that really ran beside that sentence. When there is
  none, it says "No step of this run did this test." A test that an AI proposes is
  shown as not run.
- **A command counts as a check** when it runs tests or looks for mistakes (such as
  `cargo clippy`, `eslint` or `ruff`), or when the workflow goes another way after it
  fails. Tests that an AI ran inside its step are listed too, with the end that its
  program reported.
- **One invoice says nothing about another.** A problem with an invoice counts as solved only when a
  later check looked at the same invoice again.
- **Rehearsals, dry runs and tests on past work** carry their name beside the title.
  Steps that only showed something, or used a sample result, count as skipped.

**Changed since** marks a line whose file, folder or commit is not the same any more.
Orchevia compares when you open the run and when you press **Compare with the files now**,
and the last line says when that was. It reads files and Git on the computer. Only **Compare
with the files now** also asks GitHub whether a pull request has newer commits. The button is
there when the run has a check, a file or another thing that can be different by now. A check is compared
with the files of its folder in Git: when they changed after it ran, its result is
about an older version. A mix of files from before and after the check counts as changed
too, because nobody tested it. Mails, web pages and folders without Git cannot be compared
later, and the page does not say that they are the same.

A paired browser that is set to **View only** sees the same, without the names of
files that no step named as a result, and it cannot ask GitHub. Runs from before
v1.2.0 have the part too. What was not recorded then is missing in it: the files that
a check ran on, and on which device somebody decided.

### A copy to share (v1.2.0)

**Share these checks…** makes a new text of all this for somebody else. Private
details are replaced by neutral words, and the same detail always gets the same word:
"Person 1", "Mail address 1", "Folder 1". These are names of people, mail addresses,
phone numbers, folders, names of computers, links, passwords and keys, and accounts.
Amounts stay unless you tick them.

You see each detail with its word, and you can turn it off, add your own words to
replace, and change the text. Before the copy is saved, Orchevia looks at your changes
too. When it finds more, it replaces that and asks you to read the text again.

Save the copy as a web page or as Markdown, or copy it. A web page is one file that
loads nothing from anywhere. Nothing is uploaded, and the run stays as it is.

The details are found by rules, and rules miss things: a name in the middle of a
sentence, for example. Read all of the copy before you share it. It says so on top, with
the kinds of details that were replaced.

## Feedback during a run (v0.2.0)

While a run is running or paused, **Feedback** on a step's latest result sends a
message about that step, for example "Keep compatibility with the old
configuration." It is stored at once and never reaches a CLI that is already
running: the step finishes first. The feedback waits for the run's next
**checkpoint**:

- the first step that **publishes** (a GitHub step that changes something there,
  such as `createPr`, `postComment` or `pushBranch`, or any step whose `publishes` flag is on, such as the built-in templates' push);
- an **Approval** step, so you approve the corrected work;
- the **end** of the run.

While feedback waits, ready checkpoints are held and other ready work keeps
running. Once nothing else runs, the engine handles the feedback:

1. **Who handles it.** An AI step handles feedback on itself. Feedback on any other
   step goes to the nearest AI step whose work it uses (through edges first, then
   data references such as `{{node.impl.output}}`; the fix step of a loop only when
   nothing else reaches an AI step). With none, the feedback needs your attention.
2. **Check.** That AI step's profile, in its own folder, gets one fixed prompt: its
   instructions, its latest result, the feedback quoted as your words, and an
   instruction to change nothing. The reply must end with an `orchevia-feedback`
   block deciding `satisfied` (with an explanation) or `change` (with what to
   change). A missing or unreadable block, a failed call or a check whose recorded
   tool use shows an edit needs your attention; it is never treated as satisfied.
   The check is recorded as a `checked` row on that step, which never counts as one
   of its visits.
3. **Already satisfied.** The explanation is recorded and nothing reruns.
4. **Correction.** One `__feedback` row marks a correction round: the AI steps that
   need a change run again with the feedback, the check's requested change and their
   earlier result appended to their own prompt, and every step that uses their work
   through ordinary edges or data references reruns after them by normal routing, with
   a fresh visit allowance. Steps that only a loop's way back leads to (the tests
   before a corrected review in a fix loop) keep their results and get a fresh
   allowance: they rerun only if the corrected work sends the loop round again. The
   steps after such a loop (the push after a corrected fix step) wait for the loop to
   decide again; its earlier pass no longer decides them. A step routing skipped that
   only reads the corrected work by reference stays skipped. Steps outside the round
   keep their results, including parallel branches. Original
   results stay in history; corrected ones and the reruns are labelled. Resuming after
   an approval, spend or usage pause replays the round from the marker row. In a
   recovered run, a step the round reruns runs for real even if recovery chose to
   reuse it, and an approval it covers is asked again.
5. **Addressed.** At the first checkpoint after the corrected step ran again, the
   feedback is marked addressed, or needs your attention if the correction failed
   and the run carried on along its failure route. An approval the corrected steps
   must pass first (an approval between two corrected steps) is asked as usual; the
   later step's feedback stays _being addressed_ until that step reruns.

**Approvals.** Feedback adds no approval of its own: when corrections and the steps
after them finish, the run continues by itself. An Approval step the author placed
still behaves as usual; one that the correction affects is asked again, because the
work it approved changed.

**Bounds.** A run makes at most `limits.maxCorrectionRounds` correction rounds (1–5,
default 2). Feedback past the limit, a check that cannot decide, a correction that
failed while the run carried on, a correction that cannot run before the next
publishing step, or feedback no AI step can handle **pause the run before the
checkpoint**. Its **Decide about the corrections** dialog lists what needs attention and
**Continue as it is** goes on, publishing included; Cancel stops the run. An
approval cannot clear a feedback pause. A correction is an ordinary execution of its
step: if it fails with no failure route, the run fails like any failed step, its
feedback reads _not processed_, and recovery carries it over. Checks and corrections
count toward the agent-attempt budget, the spend guard and usage like any other
attempt; the spend target is checked before every check. When the budget or the
spend target stops a round partway, the changes already decided still start their
correction (resumed with the run) and unchecked feedback waits for the next pass.

**Cutoff.** The first publishing step's dispatch is the feedback cutoff (a step
recovery skips publishes nothing and opens no cutoff). A recovered run that reuses a
publishing step's result starts past its cutoff: the failed run already published
it, and a correction would publish it again. Submitting
feedback and claiming that dispatch happen under the same database lock, so each
message lands wholly before it (and is handled first) or after it. Feedback after
the cutoff is recorded as **arrived after publishing**: what was already pushed,
opened or posted cannot be recalled, and the feedback is not applied in that run.
Once a run claims its finish, new feedback is refused.

**Ending early.** When a run fails or is cancelled, including a paused run that is
cancelled or whose approval is rejected, waiting feedback is marked **not
processed**. Feedback sent while a check runs waits for the next pass; it does not
pause the run. At startup, runs that were running are failed as before; their open
feedback is marked not processed and a check that was running closes as a check.
Recovering the failed run carries that feedback into the new run, where it is
handled at its first checkpoint.

**Limits.** Commands, custom CLIs, MCP tools and agents can publish without the
`publishes` flag; Orchevia cannot see that, so feedback is only guaranteed to come
before steps marked as publishing. A check is asked not to change anything but
cannot be forced; a check whose recorded tool use shows an edit needs your
attention. Feedback on a step that has not started yet is refused.

**Dry runs.** Checks read `feedback:<AI step id>` fixtures in order (the same
shape as other fixtures; `stdout` carries the reply with its decision block).
Corrections take the step's next fixture. A missing check fixture needs attention
and runs nothing real.

## Questions from an AI step (v0.5.3)

Some skills and plugins interview you before they work: a brainstorming skill
asks about the audience, a PRD skill about scope. A headless CLI cannot show
those prompts, so an AI step can ask through Orchevia instead. Turn on **Ask me
questions before starting** in the step's inspector (`config.askQuestions`), and
optionally set **Question rounds** (`config.maxQuestionRounds`, 1 to 10,
default 3).

1. **Asking.** The step's prompt ends with a short protocol: when the AI needs
   something only you can decide, it asks everything at once and ends its reply
   with one `orchevia-questions` block (JSON with up to 12 questions, each with a
   short header, the question, up to 8 options and `multiSelect`). That reply is
   recorded as an `asking` row, not as a result: nothing after the step runs on
   it and its text never reaches `{{node.<id>.output}}`.
2. **Waiting.** Other ready work keeps running. Once nothing else runs, the run
   pauses and Runs says it is waiting for your answers; Home says it has questions
   for you, and the Inbox and a desktop notification point to it.
3. **Answering.** Runs shows the questions one at a time. Pick an option with a
   click or its number key, choose several where the question allows it, type
   your own answer or more detail, or choose **Let the AI decide**. **Review &
   send** lists every answer with **Change** buttons. Sending records an
   `answered` row and continues the run; answers checked against the questions
   (unknown ids, two choices for a single-choice question, text over 4,000
   characters) are refused with the reason.
4. **Continuing.** The step runs again with its earlier questions and your
   answers in the prompt (a question you left reads "No answer: decide this
   yourself"). It may ask another round until it has used its rounds; the last
   attempt is told to decide anything still open, state its assumptions and do
   the work, and a block it still writes is not read as questions.

Each reply that asks is a real CLI call: it counts toward usage, spend and the
agent attempt limit like any attempt, but it is not a failure and never uses a
retry. Your answers cost nothing. A cancel ends a run that waits for answers. An
Approval cannot continue it. Answers sent while other steps still run continue
their step right away, and a step in a session group resumes the session it
asked from. The step's card shows each round's questions and your answers. The **Use a Skill That Asks You First**, **Write Anything After a Few
Questions** and **Plan a Feature With Your Answers** templates use this.

### Short results (v0.6.0)

The AI steps whose reply is the run's result are asked to end it with a short
`## Result` section: the outcome in bold, at most five points, a Markdown table
when the reply compares options or lists items that share fields, and the files
written, in under 200 words. A step gets this instruction when it is an Agent
step that leads to an End node (looking past conditions and approvals), no
other working step follows it directly (one that loops back to it, as a retry
does, doesn't count; after a condition or an approval the run may end with its
reply, so both a draft before an approval and the publishing step after it are
asked), and no other step reads its output: no condition clause, prompt or
argument mentions `node.<id>` in any form, and no context or input reference
names it. Steps whose
output something reads keep their prompt exactly as written, so a condition that
parses a verdict or JSON is never disturbed. The instruction also says that an
exact output format the prompt asks for wins. A task that is done once is not
asked: its reply is the answer. It is asked like every other workflow once you
keep it.

The Report at the top of a finished run shows the whole reply when it is short:
up to 1,500 characters above its last `## Result` (or `# Result`, `### Result`)
heading outside code blocks. So a message or an answer that you asked for is
there without a click. With a longer text above the heading, the Report shows
only the short result under it, and **Open full report** has the whole reply. A
reply without the heading is always shown as it is, and so is the reply of a task
that was done once. Before version 1.5.0 such a task was asked for a short result
too, so its run in the history follows the same rule as the others. Text that an AI puts in a quote, such as a mail to copy, has a
line at its side. A quote of one paragraph in a reply without any other formatting
keeps its `>` signs, because logs have such lines too. Every web address can be
clicked, also one without a text of its own, and Orchevia shows where it goes
before it opens. An address with a user name or a password in it stays text, also
when the password is hidden, as in `https://me:****@example.com`. The engine
(`result_step_ids`, `FINAL_RESULT_SECTION`) and the browser
demo share one fixture, `src/test/final-result.json`.

## Reading run output and findings

Long stdout, stderr and agent activity use **Show full output** rather than a
newline count, since one source line may wrap across many screen lines. Expanding
output scrolls to its latest text. While a step is running, new text keeps the
expanded viewport at the bottom. Scroll up to read earlier text without being
pulled down; **Follow latest** resumes following. Each stream has its own bounded
viewport, including formatted and raw Markdown.

Review findings appear inside each source agent's latest successful step, matching
the backend's finding extraction. Findings shared by several agents appear at each
source step with their deduplicated attribution. Findings whose sources cannot be
matched to a stored step remain visible in a separate fallback section. Long text,
paths, suggested fixes and Markdown code/tables wrap instead of widening the page.
