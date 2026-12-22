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
