# Desktop 1.3.0

What changed, and what to check by hand on a real computer.

## Manual checks

- A worktree for each run: create **Ticket to Draft PR** for a test repository and
  start it for two tickets at once. Both runs must work in their own folder below
  `Worktrees` in the workspace, and `git status` in your checkout must stay the same.
  Quit Orchevia while one run waits for approval, start it again and approve: the run
  continues in the same folder. After the push, the folder is gone and the run names
  the branch. Fail a run with an uncommitted file, recover it, and check that the
  file is still there. Then use **Remove worktree…** and expect the reason why it stays.
- Strict condition: let an AI step reply with exactly PASS or FAIL and test it with
  **is exactly PASS or FAIL**. Then ask it for "Verdict: PASS": the Condition must fail
  with a clear message, and a failure edge must be followed.
- AI attempts before a run: open the start form of a workflow with a fix loop. The
  number must match its visits, retries and question rounds, and change with the limit.
  After three runs with a Claude model, the form shows a cost range; compare it with
  **Usage & costs**.
- Remembered setup check: check a profile, restart Orchevia, and expect the result with
  its time. Change the model, update the CLI, or sign in with another account: the row
  must say **Check again** and what changed. Put the model back: the result returns.
- Example routes: generate a workflow with a review and a loop. The review must list
  **Example routes** for the normal run, a failed step, an unclear verdict and the loop,
  and the same steps must follow in a dry run. No CLI may start while the review is open.
- Step outcomes: run a workflow whose last command prints nothing. The report must be a
  table with each step and how it ended, readable at 390 px. End another run with a test
  command: the table must show the test counts, and **Open full report** the whole log.
- Plan names: in **Usage & costs**, open **Your plans** and type in the plan name of
  Claude Code and Codex. The list must offer the current names, and a name saved before
  the update, such as "Max 5×", must stay.
- Run a workflow: make a workflow with one input and a Command step. In a second
  workflow add **Run a workflow**, choose the first one and fill in its input with a
  result of an earlier step. Run it. The step must show one run with **Open run**, and
  that run must link back.
- For each item: turn on the list, give three lines and use `{{item}}` in the value.
  Expect three runs one after another and one readable result for each. Make the second
  item fail: with **Stop** the third never starts, with **Go on** the step succeeds and
  names it.
- Approval below: put a Human Approval in the inner workflow. The outer run must wait
  with **Open the waiting run**, Home must list only the inner run, and approving there
  must continue both. Do the same with a question from an AI step.
- Restart: close Orchevia while the second of three items works, then open it again.
  Both runs must be failed and nothing may start by itself. Recover the outer run with
  **Execute again**: the first item is kept, the second and third run. Then restart while
  an inner approval waits: it must still wait, and approving it must continue the outer
  run.
- Loops: let the inner workflow run the outer one. The choice must be off in the list,
  and saving the same through JSON must be refused with a message.
- Delete the inner workflow. The confirmation must name the outer one, and its step must
  then ask for another workflow.
- Limits: allow 2 AI attempts in the outer workflow and run a list of three items with an
  AI step. The outer run must pause after the second item and go on when you extend the
  limit, and Usage & costs must count each attempt once.
- Trust: schedule an outer workflow with an inner one that only reads. Then add a push
  step to the inner one. The next slot must not start and must say why. Open the
  schedule, check the list and save: it runs again.
- Older version: open the exported workflow with 1.1.0. It must be refused with a
  message. A copy of a 1.3.0 data folder must still open there: the workflow is not in
  the list, and it is back when 1.3.0 opens the folder again.
- Paired browser and website: with Full workspace, open the outer run and approve an
  inner step. With limited access the outer workflow can only be followed, not edited.
