# Orchevia desktop 1.1.0

- Runs: with more than 100 runs, choose Show older runs, then search for a word
  that only an old run has. Open it, and check that the search text and the list
  stay. Delete it and check that it leaves the list. In a paired browser with an
  older desktop, the page must say that only recent runs were searched.
- Run files: let a step edit a tracked source file, write an ignored log and an
  ignored PDF, and name one result. Expect one result tile. Open Other changed
  files and expect the source file and the PDF, not the log. Preview both, then
  try the same in a paired browser. A run without results shows only that line.
- Undo and redo: add, move, connect and delete a step, change a setting and the
  name, then undo everything with Ctrl + Z and redo it. Type a long prompt, leave
  the field and undo once: the whole text goes. Inside the field, Ctrl + Z must
  undo only the last words. On macOS check that ⌘ + Z and ⇧ + ⌘ + Z reach the
  editor and not only the Edit menu.
- Undo and conflicts: change a workflow in a paired browser while the desktop has
  it open, then undo on the desktop. The browser's version must stay. After Use
  newer version, Undo must be off.
- History: apply a refined draft, open History and look at the version before it.
  Restore it, undo that, and save it as a copy. Run a workflow, change it, and
  expect a version marked Used by a run.
- History and upgrades: open a copy of a 1.0.3 data folder with this version, edit
  a workflow, then open the same folder with 1.0.3 again. Both must work.
- History in a paired browser: with Full workspace the panel must work the same.
  With only Run inputs and options, no earlier version may be reachable.
- Start at sign-in: turn on **Start when you sign in**, sign out and in again.
  With background mode on, no window opens and the tray icon shows. Opening
  Orchevia from the app menu shows the window. With background mode off, the
  window opens. Install an update from a copy that started without a window: the
  window must open after the restart. Turn it off and check that the file is gone.
- Keep awake: start a run with a long step and list the inhibitors with
  `gnome-session-inhibit -l`, `systemd-inhibit --list` or `pmset -g assertions`.
  Orchevia is listed until the run ends or waits for an approval. End Orchevia
  with `kill -9` and check that the entry disappears.
- Backup: save one, change a workflow, restore the file. Expect one confirmation
  with the date and counts, a restart with a visible window, the old workflow,
  schedules switched off and an Inbox entry. Restore the automatic copy to come
  back. With a running workflow or a connected web workspace, the page must say
  what to do first. Restore the file on a second computer as well.
- Alerts: under Automations → Notifications, add a phone with ntfy, a Slack
  webhook and an email account. Each one must receive the first test. Start a
  workflow with an approval and expect one message in each. Break one address and
  expect the reason next to it, while the others still arrive. Restart and check
  that a real event still arrives without entering the address again.
- Monthly budget: set one slightly above this month's reported cost, run a Claude
  step and expect one Inbox entry at 80 percent and one at 100. With the hold on, a
  schedule with an AI step shows why it was skipped, a schedule without one still
  runs, and Run now still works. Raise the budget: the next slot runs again.
