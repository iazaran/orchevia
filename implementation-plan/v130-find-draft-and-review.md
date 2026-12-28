# 1.3.0: find an action, better drafts, and steps around a review

It comes from notes of people who used 1.2.1, and from a comparison with a workflow that somebody
wrote by hand. The format of workflows is the same (`CURRENT_SCHEMA_VERSION` 6). New fields are
optional.

## What was decided

- **Finding an action asks no AI.** The words are in `src/lib/app-words.json`, in five languages, and
  `app-words.ts` compares them. A word after a "no" or a "without" does not fill in anything. It finds
  the right action for about six in ten new sentences, so the pages always show all apps, too.
- **A draft gets only what fits.** `draft_context.rs` picks the ready actions for the words of a
  person. Named apps come first.
- **What an AI is asked is counted, not guessed.** `src/lib/asks-ai.ts` counts AI steps and commands
  that start a known AI. What it cannot see, it names as not seen.
- **A push shows what goes where, and pushes exactly that.** `push_step.rs` keeps the address, the
  branch and the commit of the approval. When one of them changed, it asks again. Several addresses
  for one server are refused, because the step could look at only one of them first.
- **A push with nothing new succeeds.** A round of a loop can end without a change of code, for example
  when a comment only needs an answer. A branch without commits of its own still stops the run, because
  then something is missing.
- **A review counts for one commit.** `reviewing.rs` takes only reviews of the newest commit. A bot that
  only leaves a check counts after two looks in a row at the same commit. A pull request of somebody
  else whose branch has the same name does not count.
- **A folder with unknown work stays.** `worktree.rs` has lists of what tools are known to write. In a
  folder such as `build`, only that may go. Everything else that Git ignores keeps the copy, and the
  list in Settings says why.
- **Rules for every AI step** reach each AI in the same way. An AI that only checks an answer does not
  get them, and hears nothing of their words.
- **Codex says what it knows.** `codex_options.rs` asks the installed program, in the folder where it
  will run, instead of comparing versions.
- **Untested is said.** An action that nobody tried with a real account says so where people choose,
  connect and use it. Take the note away only after a real try.

## Left for later

- A real try of the business apps. The GitHub steps were tried in a real private repository: a push, a
  new pull request, the wait for a review, answers after an approval, and a second round. A review by
  another person was not, and neither were teams.
- The GitHub steps work in one repository. A draft for a change over several repositories still writes
  scripts for that.
- A rehearsal still turns off the web search of Codex with an option that Codex calls old. It works in
  0.180.0.
- An older Orchevia does not know the choice of single tools and gives an AI all tools of the app.
