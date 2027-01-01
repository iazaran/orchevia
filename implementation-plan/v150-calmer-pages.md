# Calmer pages in 1.5.0

Somebody who is no developer should see one next step on each page, and lose nothing when a
window closes.

- **One way to an AI.** `ConnectAiWindow.tsx` shows the step "Your AI" of the setup alone, over
  the page that needs it. The page below stays as it was and goes on when the first AI is there.
  Everything else in the setup is for later.
- **The builder knows where it was opened.** The wish to open it carries the page and what Home
  added to the text (`from` and `homeNote` of the `generate` intent in `store.ts`). Closing it
  without a draft goes back there. Accepting a draft stays in Workflows.
- **An assistant keeps its page.** Starting and trying a job use the same windows as Workflows
  (`start-run.ts`, `ExamplesPanel` with `asWindow`). The mailbox still has one place where it is
  connected, the form of the watcher.
- **Home shows each thing once.** A run that waits for an answer is the only thing above the
  question. Workflows that were kept or run often come first in "Your workflows" and say why.
  Empty cards stay away in the Simple view, but never when Orchevia does not know: a late answer
  of the computer still says so.
- **Buttons stay on.** A form says what is missing at the first try and goes there, with
  `goToMissing`. A dimmed button is only for work that is going on.

Words for the search in Templates are in `src/lib/template-words.json`, for each template in five
languages. They are for finding only and are never shown, so they are not in the lists of
translations. The words of the assistants that do the same job count too.
