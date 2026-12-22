# Orchevia desktop 1.3.0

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
