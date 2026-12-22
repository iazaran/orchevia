# Orchevia desktop 1.1.0

- Runs: with more than 100 runs, choose Show older runs, then search for a word
  that only an old run has. Open it, and check that the search text and the list
  stay. Delete it and check that it leaves the list. In a paired browser with an
  older desktop, the page must say that only recent runs were searched.
- Run files: let a step edit a tracked source file, write an ignored log and an
  ignored PDF, and name one result. Expect one result tile. Open Other changed
  files and expect the source file and the PDF, not the log. Preview both, then
  try the same in a paired browser. A run without results shows only that line.
- Schedules: open a weekly schedule saved by 1.0.x and expect its one day chosen.
  Choose Monday, Wednesday and Friday and preview: the next runs must be on those
  days. The last chosen day cannot be turned off.
- Time zones: a new schedule must show this computer's zone. Type a city in
  another country, choose it and preview. Times are in your own zone. Save, and
  check that the card shows the zone. A fixed offset saved by 1.0.x must still
  show and run.
