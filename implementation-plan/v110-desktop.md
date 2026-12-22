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
