# Build with AI in 1.5.0

People who are not developers can describe their work and get a workflow, but the
button said **Generate** or **Draft a workflow** and looked like its neighbors. One
button, **Build with AI**, now has one name and one color wherever it stands. No
other button uses these colors.

**When does it start?** is read from the words with rules in five languages, without
an AI (`src/lib/build-start.ts`). The AI that drafts gets the start as a fact. It does
not create schedules. After the draft, Orchevia offers the schedule or the watcher
filled in, and a person saves it. The wish stays in this window's storage until then.

The list of models that stop (`src/lib/model-ends.json`) holds only what the company
behind a model says on its own page, with the address and the day on which it was
read. Resellers and models that continue under another name stay out. There is a
button only when the company names one replacement. `docs/development.md` says how to
keep the list.
