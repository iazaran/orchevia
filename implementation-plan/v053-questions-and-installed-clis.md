# Orchevia 0.5.3

Feedback on 0.5.2:

1. **+ New profile** listed CLIs that are not installed on this computer. It
   should list the ones found here, plus Custom CLI at all times.
2. A user's skills and plugins ask many questions before they work (a
   brainstorming skill, a PRD skill, a plugin's setup). A headless run cannot
   show those prompts, so the user wants to see the questions in Runs and answer
   them one by one, and wants a template to start from.
3. More AI CLIs, templates and MCP setups, plus any fixes found along the way.

## Implementation and handoff

### Questions from an AI step

- [x] `NodeConfig.askQuestions` / `maxQuestionRounds` (1–10, default 3;
  `agent-question-rounds-invalid` otherwise, or when set without
  `askQuestions`). Added to `CONFIG_KEYS`, the inspector ("Ask me questions
  before starting", "Question rounds") and the generator prompt. No schema
  bump.
- [x] `questions.rs` / `questions.ts`: the `orchevia-questions` block (the last
  fenced block; up to 12 questions, 8 options each, bounded text with control
  characters removed), answer validation with the same messages, the prompt's
  protocol and history sections, and `pending_questions`. Shared cases in
  `src/test/questions-parity.json`.
- [x] Engine: a reply that ends with a block on a round the step may still ask
  is recorded as `asking` (metadata `questions`), not as a result. The scheduler
  keeps that node out of the ready set; when nothing else runs it pauses the
  run with `execution.questionsPause` and a `Questions` notification.
  `answer_questions` records an `answered` row (`answers`,
  `questionsResultId`) under the flags lock; it resumes the run only when it
  was paused for answers, so answers that arrive while other work runs are
  simply picked up. The step runs again with its visit's questions and answers;
  the last allowed round is told to decide and do the work.
- [x] `asking` is a dispatched attempt (usage, spend and the attempt limit
  count it); `answered` is neither an attempt nor spend. Both stay out of
  variables, context references, memory, findings and reports. An approval
  cannot continue a run paused for answers; a cancel ends it.
- [x] `answer_step_questions` command; `Backend.answerQuestions` with a mock
  twin that pauses, validates and resumes like the engine
  (`backend-questions.test.ts` mirrors `questions_engine_tests.rs`).
- [x] Runs: a panel per waiting step with one question at a time (radio or
  checkbox cards with number keys, a text field, Back, **Let the AI decide**,
  Next), a step bar and **Review & send** with **Change** per answer. The
  header's **Answer questions** focuses it; Approve/Reject hide while it
  waits. Step cards show each round's questions and answers; the run list
  shows a Questions pill; Home says the run has questions for you.
- [x] Templates: **Use a Skill That Asks You First** (getting started; asks up
  to three rounds, then plans and does the work with the named skill),
  **Write Anything After a Few Questions** (content; brief, draft, review and
  up to two revisions) and **Plan a Feature With Your Answers** (feature;
  interview, approval, implementation, tests, review). The replay test answers
  their questions.

### Only the CLIs you have

- [x] Preset CLIs are detected (PATH lookup only, never started) from the shared
  `src/lib/cli-presets.json`; **+ New profile** lists installed built-ins and
  presets, then Custom CLI. The profile editor keeps the profile's own CLI.
- [x] Role defaults prefer profiles whose CLI is installed:
  `resolve_role_defaults_with` (Rust, `find_executable` in the Tauri command)
  and `resolveRoleDefaults` (TypeScript) try accepted preferences, then
  installed profiles with the role and their fallbacks, then the rest.
  Template role pickers mark a profile whose CLI is not found.
- [x] Agents suggests a profile for a role that only a missing CLI holds.

### More AI CLIs, MCP setups

- [x] Presets for Augment Auggie, Cline, JetBrains Junie, Atlassian Rovo Dev,
  Qoder (`qodercli` as an alternative name) and Kilo, checked against each
  project's documentation in December 2026. Cline's headless mode is now
  documented (it was left out of 0.5.2 for that).
- [x] MCP setups for Airtable, Intercom, Miro, Mermaid Chart, Perplexity,
  PostHog, Neon, MongoDB, Grafana, Obsidian, Time and Webflow (55 in all).
  PostHog, Neon, MongoDB and Grafana open read-only.

### From the audit

- [x] Duplicate names: new profiles, preset profiles, suggestions and a second
  server from one MCP setup get " (2)", " (3)"… (`uniqueName`).
- [x] Switching a profile's CLI clears its program, extra arguments, skills and
  a model the new CLI does not list; an unsaved profile with a generated name
  is renamed for the new CLI.
- [x] Role-change observations use the preference field names
  (`generatorProfile`), and only for roles a preference can set.
- [x] The Templates "setup needed" notice is app-wide, so it survives the
  switch to the new workflow.
- [x] Runs: the feedback composer follows `canFeedback`; an older feedback
  list never replaces a newer one; step statuses read as words.
- [x] The mock counts agent attempts like the engine (dispatched statuses only).
- [x] MCP server validation messages match the core word for word.
- [x] The site's counts and New tags are pinned by `public-docs.test.ts`.

### From the reviews

- [x] A run no longer pauses while an answer waits to be used: answers sent
  after the scheduler stopped (the run was still running, so they resumed
  nothing) left that step waiting for another step's answers.
  `pause_for_questions` declines while a step's latest row is `answered`, and
  the engine schedules again.
- [x] Answers sent while a long parallel step runs continue their step right
  away: while a step waits for answers the scheduler re-checks every 250 ms
  (`ANSWER_POLL`) instead of waiting for the running step to finish.
- [x] A step in a session group resumes its session after the answers (the
  `asking` row carries the session id; Rust and the mock).
- [x] A feedback check (`checked` row) on a step no longer closes its open
  questions (`FEEDBACK_CHECK` is skipped in Rust, SQL and TypeScript).
- [x] A preset found under an alternative name (`cursor-agent`, `qodercli`) is
  set up with that name (`presetExecutable`, from the detected path).
- [x] The mock usage summary counts `checked` and `asking` attempts like the
  core (`DISPATCHED_STATUSES`).
- [x] Run details say "waiting for your answers" only while the run is paused.
- [x] The key hint under a question without options says Ctrl+Enter; with
  options it names the real range (1 to the option count). The review card is a
  labelled group.
- [x] Second round: the pause declines only for answers recorded after the
  newest row the scheduler read (`QuestionsPaused { seen }`), so answers to a
  step held by a feedback correction no longer make the engine retry without
  end. The 250 ms answer poll reads one `MAX(id)` and runs a full tick only
  when a row was added or the run was cancelled.
- [x] A preset profile reads as installed only when its own program was found
  (as the core checks it), and "Answers saved" replaces "continues" while the
  run is paused for an approval or a limit.

## Left out on purpose

- Questions are asked by the step's own reply, not by a live prompt inside the
  CLI: a headless CLI cannot pause mid-run for input, and a session resumed
  with answers would depend on each CLI's session support. Re-running the step
  with the questions and answers in its prompt works for every CLI.
- An asking reply's tool calls are not rolled back: the protocol tells the AI to
  stop before starting the work, and a step that edits first then asks is the
  same as any step that writes.
