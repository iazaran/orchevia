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
  Sign in with another account in a terminal, then check without a refresh: the result
  must stay after a refresh and must not say that the account changed.
- Example routes: generate a workflow with a review and a loop. The review must list
  **Example routes** for the normal run, a failed step, an unclear verdict and the loop,
  and the same steps must follow in a dry run. No CLI may start while the review is open.
  Add a condition that publishes only when a step failed: the route of that failed step
  must show the publication. A condition on the text of a reply must end the route there
  and name what it may still publish.
- Step outcomes: run a workflow whose last command prints nothing. The report must be a
  table with each step and how it ended, readable at 390 px. End another run with a test
  command: the table must show the test counts, and **Open full report** the whole log,
  also when the test runner writes to stderr as Jest does. Copy and Save must give the
  same text. In a dry run each of them, and a shared link, must start by saying so.
- Plan names: in **Usage & costs**, open **Your plans** and type in the plan name of
  Claude Code and Codex. The list must offer the current names, and a name saved before
  the update, such as "Max 5×", must stay.
- Run a workflow: make a workflow with one input and a Command step. In a second
  workflow add **Run a workflow**, choose the first one and fill in its input with a
  result of an earlier step. Run it. The step must show one run with **Open run**, and
  that run must link back. Choose another workflow in the step and then the first one
  again: the value you filled in must still be there.
- For each item: turn on the list, give three lines and use `{{item}}` in the value.
  Expect three runs one after another and one readable result for each. Make the second
  item fail: with **Stop** the third never starts, with **Go on** the step succeeds and
  names it.
- Worktree for each item: turn on the worktree in the inner workflow, let it make a
  branch and a commit, and run a list of three tickets. Each item must have its own
  folder, and `git status` in your checkout must stay the same. Let the second item fail
  with an uncommitted file. Its folder stays, and its run says that recovering the first
  run continues there. Recover the first run: the second item goes on in that folder with
  its branch, and the third gets a new one.
- Worktree of the outer run only: the inner run must say that it works in the worktree of
  the run that started it, see the files of the steps before it, and have no **Remove
  worktree…** button.
- Delete a run with a kept inner folder: the question must name the folder. After the
  delete, a folder with uncommitted work is still there and a clean one is gone.
- AI attempts with a list: open the start form of an outer workflow whose list comes from
  an input. It must count one item and say so, then change with the lines you fill in.
  A list that comes from the default of an input of the inner workflow counts its lines.
- Verdict from another workflow: let the inner workflow end with an AI step that replies
  exactly PASS or FAIL and check it in the outer one with **is exactly PASS or FAIL**.
- Approval below: put a Human Approval in the inner workflow. The outer run must wait
  with **Open the waiting run**, Home must list only the inner run, and approving there
  must continue both. Do the same with a question from an AI step.
- Restart: close Orchevia while the second of three items works, then open it again.
  Both runs must be failed and nothing may start by itself. Recover the outer run with
  **Execute again**: the first item is kept, the second continues at the step that
  worked, and the third runs. Then restart while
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
- Project files that run each other: save an outer and an inner workflow to the same
  project folder. The outer file must name `./<inner file>`. Open both in another
  Orchevia data folder, also the outer one first: it must say which file is missing, and
  the step must be complete after you open the inner one. Then run the outer file with
  `orchevia run --file`: it must list both files, and changing the inner one must ask for
  trust again.
- Input rules through a step: give a phone **Run and approve**. Let an inner Command
  step use an input in a shell script and hand that input on from the outer workflow. A
  changed value on the phone must be refused and must name the input.
- Paired browser and website: with Full workspace, open the outer run and approve an
  inner step. With limited access the outer workflow can only be followed, not edited.

## The first start and the install script

Use a separate home folder, never your own data.

- First start with a signed-in Claude Code, then again with only Codex: the first
  screen names the tool. **Choose a folder and run** opens the folder picker.
  Closing the picker runs nothing. After choosing a project, the result shows on
  the same screen in about two minutes, and `git status` in the project is
  unchanged.
- The same with an AI tool that is signed out: the sample runs without AI unless you
  choose the tool. If you do, the failure is explained, and **Use a sample without
  AI** works.
- First start without an AI tool: a Git project gives **What Changed in a Project**,
  a new project without commits and any other folder give **Check This Computer**.
  Both reports are readable on Linux and on macOS.
- **Change this workflow** opens the sample in the editor. Change a step and run it.
- **Skip**, then **Answer setup questions** under **Get set up** on Home. After setup
  is finished or skipped, that entry is gone. Restart: neither screen opens again.
- Use the first screen with the keyboard only and with a screen reader, in a narrow
  window and in dark mode.
- Open a home folder that already finished setup with 1.1.0: no new screen, and Home
  looks the same.
- After the Pages deployment, on a fresh Debian 13 and a fresh Ubuntu 24.04 system:
  run the three install script commands from the README, start Orchevia, run the
  script again, then remove everything with the commands at the top of the script.
- On both systems, install the downloaded `.deb` with the README command first and run
  the script afterwards: apt keeps one `orchevia` package.
- On Fedora or another system without apt, the script stops and changes nothing.
