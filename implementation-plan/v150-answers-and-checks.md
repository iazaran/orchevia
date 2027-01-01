# Answers and checks in 1.5.0

A task from Home asks for one answer, so the engine does not ask for a short
result and Runs shows the whole reply. The run records this, because earlier
runs follow the length rule of saved workflows.

A change to an answer starts a new run. Its prompt has the first task, the
earlier wishes, the newest answer and the new words, never a prompt inside a
prompt. Before it starts, read again what the AI may do. Only one open run works
in the folder of a task, also when two devices ask for it. File names that stand
only in the earlier answer are not expected files.

One renderer formats reports in the app and in shared reports. Logs stay logs: a
quote counts as formatting only when it has more than one paragraph. Code never
becomes a link or bold text, and an address with a user name or password stays
text.

The list in `src/lib/important-changes.ts` tells current users what works
differently. The website takes it over with its sync script. `docs/development.md`
says when a change needs an entry. No change to the workflow format or database.
