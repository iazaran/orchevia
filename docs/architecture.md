# Architecture

## Layers

```text
┌────────────────────┐
│  React UI          │  presentation only: canvas, inspector, runs, environment
│  src/              │  NEVER spawns processes or opens SQLite directly
└─────────┬──────────┘
          │ Tauri `invoke` (typed commands)
┌─────────▼──────────┐
│  Tauri shell       │  thin adapters: argument validation + task spawning
│  src-tauri/        │  commands.rs (per-command fns), main.rs (setup, recovery)
└─────────┬──────────┘
          │ in-process calls
┌─────────▼──────────┐
│  Engine            │  run lifecycle: validate → plan → execute → persist
│  src-tauri/engine  │  durable progress, approval resume, cancellation
└─────────┬──────────┘
┌─────────▼──────────┐
│  orchevia-core     │  Tauri-free library, unit-testable anywhere:
│  crates/core/      │  workflow.rs (model+validation+planning)
│                    │  db.rs (SQLite, WAL, migrations)
│                    │  process.rs (shell-free runner, timeouts, process groups)
│                    │  tools.rs (CLI discovery, login-shell PATH)
└────────────────────┘
```

## Why this split

- **Testability**: `orchevia-core` has zero GUI/system-webview dependencies, so
  `cargo test -p orchevia-core` runs on any machine (including CI containers and
  contributor laptops without GTK/WebKit dev packages).
- **Future adapters**: Milestone 2 adds Claude/Codex behind a trait in core; the engine
  and UI only see the adapter interface, so new CLIs mean new adapter + tests, not engine
  surgery.
- **UI stays honest**: the frontend mirrors the domain types (`src/lib/workflow.ts`) and
  re-validates locally for responsiveness, but the Rust backend is authoritative.

## AI CLI adapters (Milestone 2)

```text
┌──────────────┐   build_agent_command()   ┌──────────────┐
│ AgentProfile │ ────────────────────────▶ │ CommandSpec  │ ──▶ existing runner
│ (DB row)     │   claude.rs / codex.rs    │ (exe + argv) │     (no shell)
└──────────────┘   logic lives in          └──────────────┘
                   agents.rs only
```

- `crates/core/src/agents.rs`: `AdapterKind`, `AgentProfile`, validation,
  per-adapter argv construction and `AdapterInfo` for the UI. Profiles carry
  model, effort and optional speed choices. See [supported CLIs](agents.md#supported-clis). Optional
  profile skills become CLI-native prompt mentions (`/name` for Claude Code,
  `$name` for Codex). Discovery reads only local `SKILL.md` metadata from the
  selected CLI's personal and fixed-profile repository directories. It never
  copies skill bodies into Orchevia's database or runs skill scripts itself.
- `crates/core/src/prompt.rs`: deterministic `{{variable}}` templating (no eval).
  Engine exposes workflow vars + completed node outputs; missing names fail the node.
- `db.rs`: `agent_profiles` + `known_folders` tables (paths only, local-only).
- Engine `start_run` checks profile existence + CLI-on-PATH up front
  (`agent-profile-missing` / `agent-cli-unavailable`); `run_agent_node` renders the
  prompt, builds argv, validates the working directory, and runs via the existing
  cancellable runner with node-or-profile timeout.
- Tauri `commands.rs` adds `list_adapters`, profile CRUD, `preview_agent_command`,
  `test_agent_profile`, `list_known_folders`. Frontend mirrors in `src/lib/agents.ts`
  with the same validation rules; `AgentsView` + agent node inspector consume them.

## Integrations (Milestone 4)

- `git.rs`: safe repository operations over argv (`status`, `diff_summary`,
  `branch_create`, `checkout` with dirty guard, explicit `stage`, staged-only
  `commit`, `worktree_add/remove/list` with clean-only removal, `remotes`,
  conflict detection). No `--force`, no shell, lossy states refused.
- `github.rs`: `GhRunner` (configurable executable for fixture tests) wrapping
  `gh --json` with tolerant parsing into normalized PR/file/check/comment
  structs; auth reduced to boolean + username; stderr scrubbed of token shapes.
- `mcp.rs`: minimal stdio JSON-RPC client (initialize → tools/list → tools/call)
  on a worker thread with timeout/cancellation kill; server registry in SQLite
  (command + args only, never secrets).
- `ticket.rs`: `TicketSource` trait + Jira-over-MCP source with provider-neutral
  `NormalizedTicket` and bounded prompt context; ticket text stays untrusted data.
- Engine runs Git/GitHub/Ticket/Mcp nodes on blocking threads with provenance
  (`git`, `gh`, `jira-mcp`, `mcp:server:tool`) in `structured_json`, and exposes
  `ticket.*` aliases from the latest ticket result. `start_run` checks `git`/`gh`
  availability and MCP server state up front.

## Automation (Milestone 5)

- `schedule.rs`: schedule/watcher types, minimal 5-field cron, IANA zones
  (`chrono-tz`) and fixed offsets, pure `next_run`/`evaluate` over injected `now`
  (fake clocks in tests). `src/lib/schedule-times.ts` is the TypeScript twin and
  `src/test/schedule-times.json` the fixture both must match. Missed-run
  Skip/RunOnce, disabled-by-default. Each automation stores explicit overrides. Dispatch resolves current defaults and validates
  inputs, including values supplied by a trigger. [Motif](scheduling.md#motif-change-reports)
  uses the same workflow engine and scheduler.
- `scheduler.rs`: thin async driver over a `RunStarter` seam — claims due
  schedules (bounded concurrency, fire-time trust re-check), polls watchers
  with SHA/handled-set dedup and bot-loop guards, records notifications.
- `lookout.rs`: what is new in a folder or on a site, without setup. The `lookouts`
  table keeps what somebody saw there. A watcher that only tells borrows that memory,
  and `hold` lets only one of them work with it at a time. `resume` decides about
  what came in a pause. `src/lib/mock-lookout.ts` is its twin in the browser preview.
- `alongside.rs`, `engine/alongside.rs`: a workflow that [works alongside](work-alongside-me.md)
  somebody. `alongside/look.rs` reads the places that the person agreed to,
  `alongside/compare.rs` says what is the same, and each suggestion is a rehearsal that is
  deleted once its words are kept. `RunExecution.alongside` marks such a run, and
  `actions::begin` refuses every outside action of it. The tables `alongside` and
  `alongside_items` are in no backup. `src/lib/alongside-judge.ts` and
  `src/lib/mock-alongside.ts` are the twins, and `src/test/alongside.json` the fixture that
  both must match.
- `advisor.rs`: [what could be handed over](advisor.md). `advisor/places.rs` and `advisor/mails.rs`
  read one place once, `group.rs` and `rhythm.rs` find what comes back and how regularly,
  `calculate.rs` holds the fixed calculation and `steps.rs` splits a described process. It reads
  AI questions through `repeated_work.rs` and measures through `benefit.rs`. The words in five
  languages and the next steps are in `src/lib/advisor-catalog.json`, which both sides use. The table
  `advisor` is in no backup. `src/lib/advisor.ts` and `src/lib/mock-advisor.ts` are the twins, and
  `src/test/advisor.json` the fixture that both must match.
- `assistants.rs`: the [ready-made assistants](assistants.md). The kinds, their jobs and the names of
  columns are in `src/lib/assistants.json`, which both sides read. A job is a template
  (`templates/business.rs`) and a normal workflow. The tables `assistants`, `assistant_jobs` and
  `business_knowledge` only link to it and keep what the person wrote. `filled` gives a run that text
  for the inputs that are empty, so the workflow itself never carries it.
  `src/lib/mock-assistants.ts` is the twin.
- `rows.rs`: days between dates, sums of a row and matches between two tables for the Data step.
  `src/lib/rows.ts` is the twin, and `src/test/data-change.json` the fixture.
- `watch.rs`, `watch_poll.rs`: the failed-checks, new-issue and folder watchers.
  `watch.rs` holds the state types, the bounded folder walk (same skip rules as
  `outputs.rs`) and the rules for names from outside; `watch_poll.rs` is one check.
  The state is a settings row per watcher scope, saved before each start.
  `src/lib/watch.ts` mirrors the rules and `src/test/watchers.json` is the fixture
  both must match.
- `review.rs`: finding model, fenced-block extraction, FNV fingerprints,
  cross-agent dedup, per-run collection.
- `notify.rs`: preference-gated `emit_event` → Notification Center rows +
  opt-in OS dispatch (no new dependencies).
- `trust.rs`: risk categories from node mix + enable gates.
- `nested.rs`: the step that runs another workflow. It starts ordinary runs linked to the
  step's result row (`runs.parent_run_id`, `parent_result_id`, `item_index`; a unique
  index allows one run per item), one item per dispatch, and holds or resumes the runs
  above. The first run stores all definitions below it. `src/lib/nested.ts` mirrors the
  checks and the list rules.
- `worktree.rs`: the Git worktree of a run. Its owner cleans it up; a run below without
  one shares it (`plan_below`). A failed run below keeps its own until the first run can
  no longer be recovered (`release`). `worktree/newest.rs` fetches the commit that it starts from
  when the workflow asks for the newest state on the server. `worktree/left_behind.rs` lists the
  folders that stayed. It decides nothing about a removal itself (`clean_up`).
- The engine reports failures and actionable findings. Scheduled runs carry the `run-sched-` prefix.
- Tauri: tray (generated icon, Show/Quit), hide-on-close background mode,
  start at sign-in (`login_start.rs`), keeping the computer awake (`awake.rs`),
  single-instance guard, due-time scheduler loop (at most 60 s between checks;
  the 30–3600 s setting was removed in v0.1.20), settings allowlist, ~15 new
  commands. Frontend: Automations view (schedules/watchers/notifications/
  prefs), inbox bell, per-run findings, PR-review demo template.

## Generation, templates, memory (Milestone 6)

- `generation.rs`: versioned proposal schema, prose→JSON extraction, compile
  (known kinds, bounded numerics, edge/label checks, role resolution, full
  validation, risk analysis), generator prompt builder, blocking CLI runner.
  Proposals are untrusted until compiled; commands/shell/credentials/loops
  beyond bounds are rejected structurally.
  Generated Git/GitHub nodes carry an explicit tagged `gitOp`/`githubOp` from
  the proposal; missing operations fail compilation rather than defaulting to
  a read action. The prompt selects the smallest useful graph from supported
  capabilities while respecting explicit node restrictions. Ticket/MCP server
  wiring remains an after-preview setup step, while generated `mcpArgs` are
  preserved for the selected tool. Preview and accept never run the workflow.
- `templates.rs`: versioned built-ins shared with the frontend and user templates in
  SQLite; setup-tolerant instantiation (machine-local config reported, not
  fatal); import/export with credential scans.
- `memory.rs`: structured preferences, threshold suggestions (N=3, no
  re-nag after reject until reset), scoping, role-map application, portable
  export/import. DB: `preferences`, `observation_counts`, `generations`,
  `user_templates` tables.
- `workflow.rs`: `agent_role` refs + `resolve_agent_roles` (schema v5);
  engine rejects unresolved roles at start.
- Tauri: ~19 commands (generation flow, templates, memory, role map).
  The frontend exposes **Build with AI** and **Refine** in Workflows. The template
  gallery lists starters. Settings separates project Playbooks from run Memory.

## Readable runs and feedback (v0.2.0)

- `agent_output.rs`: besides parsing CLI output, builds a bounded `AgentDigest` from
  the CLI's own events (files changed, commands with their reported exit status, the
  task list, the current action). The engine stores it as `agentDigest` result
  metadata and refreshes it on the live row; `is_test_command` decides which commands
  count as test runs (shared cases with the UI in `src/test/test-commands.json`).
- `feedback.rs`: feedback items and statuses, who handles feedback on a step
  (`feedback_target`), the check prompt and its decision block, and the correction
  plan (`roots`, `affected`, `refreshed`).
- Engine: publishing steps, Approval steps and End are feedback checkpoints. While
  feedback waits they are held; once nothing else runs, `feedback_round` checks it
  (a `checked` row on the AI step) and starts a correction round, marked by a
  `__feedback` row that replay applies at the same point. The first publishing
  dispatch claims the feedback cutoff under the same database lock as submissions.
- `db.rs`: `run_feedback` table; the cutoff, round count and feedback pause live in
  the run's execution JSON.
- `mcp.rs`: `check_server` runs the MCP handshake and `tools/list` for **Check
  server**, without calling a tool.
- Frontend: `StepFeedback.tsx` (composer, per-step list, pause dialog),
  `lib/step-summary.ts` (step cards from the digest) and `lib/feedback.ts`; the mock
  mirrors the engine's rounds through `replayGraph`.

## Data flow of a run

1. A user starts a workflow or an enabled automation dispatches it. The engine
   resolves inputs from defaults, overrides and trigger data. Missing required
   values block the start.
2. For manual runs, `run_workflow` validates the workflow, creates a `runs` row
   and spawns a Tokio task. The command returns the run ID immediately.
3. The DAG engine schedules ready nodes in definition order (up to 4 concurrent):
   `Start`/`End` record instantly; `Command`/`Agent` run via `tokio::process`
   (no shell, piped output, prompt on stdin, timeout, process-group stop on
   cancel/timeout) with bounded retries;
   `Condition` evaluates and routes; `Approval` pauses durably when nothing else
   is in flight. Untaken branches record `skipped`.
4. Command/Agent nodes create a `running` result row and update captured streams
   during execution; final status replaces the same row. Other node results
   (including `retrying` attempts and `skipped`) are written to SQLite before
   routing continues (durable progress with attempt/duration/structured extras).
5. `approve_run` records the decision (+ optional note) and resumes by replaying
   history — including after an app restart, since progress lives in the DB.
6. On startup, runs still marked `running` whose process has ended are failed with
   “Orchevia closed…”, because their child processes are gone and silently
   resuming external work would be unsafe; their open feedback is marked not
   processed. `paused` runs stay resumable.

## The app and commands in a terminal

`main.rs` reads the arguments before Tauri starts, so [`orchevia run`, `list` and
`status`](command-line.md) need no display. Their logic is in
`crates/core/src/terminal/`. The app and any number of commands share one
database, and every run has exactly one owner (`ownership.rs`):

- Each process has a random token and holds an exclusive `flock` on its own file
  in the `locks` folder beside the database until it ends. The system frees the
  lock when a process ends in any way, so a lock cannot become stale.
- `runs.owner` holds the token of the process that executes the run. Every
  statement that makes a run `running` also sets it. Continuing a paused run makes
  it the work of the process that continues it.
- A run is marked failed only when the lock of its owner is free. When that cannot
  be told, also because this process could not get a lock itself, the run counts as
  alive. Closing a run is one transaction that starts with a conditional `UPDATE`, so
  two processes cannot both do it and the next check repeats one that failed.
- Runs without an owner come from versions before 1.1.0. Only the start of the app
  closes them, as before: an older app may still be open while a command works.
- The app also holds `app.lock`. A command that finds it held never runs an engine:
  it writes a row in `run_requests` (`run_requests.rs`), and the app takes it within
  a second (`src-tauri/src/terminal.rs`). A request expires after ten seconds, and
  taking and withdrawing it are atomic, so it cannot start twice or later by
  surprise. It carries a version number, so an app that cannot read it refuses it, and
  the `updatedAt` of a saved workflow, so that only the version the command saw runs.
  Requests and trusted files never come in with a restored backup.
- To cancel a run of another process, set `runs.cancel_requested`. Its owner looks
  for that and cancels the run as usual.
- `turn.lock` is held for a moment while a process opens the database, which may
  change its tables, and while it starts a run, which checks that no other run
  works in the same folder. A start that does not get its turn is refused.
- `memory-<id>.lock` is held while a process summarizes that memory, so that two runs
  that end together do not pay for the same summary twice.
- The app replaces the database for a restore only when no command is alive.
  Commands refuse to start while a restore waits.

Only the app has a scheduler, and `app.lock` allows one app per database.

## Workflows that other AIs start (v1.2.0)

[How to use it](use-from-other-ais.md) · [What protects the person](security.md#workflows-that-other-ais-may-start-v120)

- `terminal/for_ais.rs` is the MCP server behind `orchevia mcp`, on standard input and output. It answers
  the version 2026-07-28, which has no handshake, and older ones with `initialize`. It opens the database
  only while a call needs it, because the other app keeps the command alive for days.
- `other_ais.rs` has the rules. `other_ai_tools` holds the workflows that are on, with what each could
  send and change when the person agreed. `other_ai_starts` holds each start, written before it happens.
  `claim` checks the switch and the limits in one transaction, and `Engine::start_for_ai` asks `admit`
  again when it creates the run. `settle` switches off what can do more by now.
- `other_ais/mark.rs` gives the programs of a run the variable `ORCHEVIA_RUN` with the runs above them, and
  `other_ais/names.rs` makes the names of tools and shortens the name of an app.
- A run keeps who started it in `execution.startedBy`. The inputs that the other AI gave count as text from
  outside (`Origins::of_ai`).
- `src/lib/mock-other-ais.ts` is the twin for the browser preview. `src-tauri/tests/other_ais.rs` talks to the
  real program over pipes.

## Workflows with examples in one file (v1.2.0)

`routine.rs` reads the file of [Share with examples](share-a-routine.md). `src/lib/mock-routines.ts` is its
twin for the browser preview, and `src/test/routine.orchevia.json` is a file of version 1 that has to
open in both.

- `routine/pack.rs` makes the file: AIs become roles, apps and services become names, and an example
  keeps only its values, answers and expected result. `routine/private.rs` searches the whole file with
  the rules of `redact.rs` and with the names, folders and accounts of this computer. As long as something is
  undecided, there is no file.
- `routine/proof.rs` tries the examples with a new engine and a new database in memory. The export and the
  import use the same code, so the author's result and the one here can be compared.
- `reach.rs` works out what a workflow can touch, with the same words as `src/lib/touch.ts`
  (`src/test/reach.json` keeps both the same). `routine/fit.rs` lists needs and the systems.
- `routine/arrive.rs` adds the workflow and its examples. The table `routines` keeps the text of the file for
  **What its file says**; it goes with the workflow.
- `routine/made_up.rs` turns a real example into a made-up one. It replaces the values in the inputs, the
  answers and the expected result, and then tests it. A result that differs stays visible as a
  difference and does not become the expected one.

## Workflow files in a project

`project_files.rs` reads and writes [`.orchevia/workflows/*.json`](project-workflows.md);
`src/lib/project-files.ts` is its twin for the browser preview. Both use the import and
export of Simple JSON.

- `workflow_files` links a workflow to one file. It keeps the text of the file and the
  workflow from when both were last the same, so either side can be compared with it.
  Layout, key order and canvas positions are not changes.
- The list, a review and the preview of a save each come with the hash (`stamp`) of the
  text they show. Linking, taking the newer version and saving send it back, and are
  refused when that text changed since.
- `take_project_file` replaces the workflow, saves the copy, links the file and trusts it
  in one transaction.
- A save refuses to replace text that nobody here has seen. It writes a temporary file
  in the same folder, reads the old file once more and renames. A new file is created
  only when there is none by then.
- `approved_files` holds a hash of the real path and the text of each trusted file.
  `RunTarget::workflow` checks it in the process that runs the file.
- `orchevia run --file` needs a row in `workflows` for its runs. That row has
  `file_path`, is not listed as a workflow, and goes away with its last run.

## Persistence

- SQLite (bundled build, WAL mode, foreign keys on). Location: Tauri `app_data_dir`
  (`~/.local/share/dev.orchevia.app/orchevia.db` on Linux).
- Tables: `workflows(id, name, definition JSON, created_at, updated_at)`,
  `workflow_files`, `approved_files`, `run_requests`,
  `other_ai_tools`, `other_ai_starts`,
  `runs(id, workflow_id, status, started_at, finished_at, inputs JSON)`,
  `node_results(run_id, node_id, status, exit_code, stdout, stderr, error,
attempt, duration_ms, structured_json, …)`,
  `agent_profiles(id, name, definition, …)`, `known_folders(path, last_used)`,
  `run_feedback(run_id, node_id, text, status, …)`,
  `workflow_history(workflow_id, reason, definition JSON, saved_at, …)`.
- `workflow_history.rs` decides which earlier workflow versions stay. Every write
  that replaces a workflow calls it in the same transaction.
- Workflow `definition` is the versioned JSON document (see `workflow-schema.md`,
  currently schema v6). Execution semantics: [execution.md](./execution.md).

## Frontend

- React 19 + TypeScript strict + Vite; Zustand store (`store.ts`); React Flow canvas.
- `lib/backend.ts` abstracts Tauri vs. browser: outside Tauri (plain `pnpm dev`) a
  `localStorage` mock simulates execution so contributors can iterate on UI without
  system deps. Real execution happens only in the desktop app.
- Settings pages (`SettingsView.tsx`) share `SettingsHeader`: the page header with
  tabs for General, AI agents, Apps, Tools & folders, Playbooks, Memory
  and Usage & costs. Section actions sit below the tabs. `pendingSettingsSection` scrolls a page to a
  section (the update banner opens General → Updates).
- `BrandIcon.tsx` draws app, AI CLI and local-tool marks from Simple Icons (CC0,
  bundled through named imports so only the used glyphs ship); brands Simple Icons
  leaves out get their initials on their colour.
- App-wide keys live in `lib/shortcuts.ts` (pure, tested) and the sheet ? opens
  lists them from the same table. `lib/whats-new.ts` holds the highlights of a minor
  version, which Home shows once (`whatsNew.seen`). A patch adds a line there at most.
- Runs uses the same stored results for **Timing** and step
  details. [File outputs](workflow-schema.md#run-outputs) are associated with
  the selected run. Preview and save operations recheck that association.

## Performance notes

- Canvas renders memoized nodes only; run output arrives via 1.5 s polling and
  status badges — raw log tails never sit in high-frequency UI state, so
  200-node graphs and long agent sessions stay interactive (see validation
  benchmarks in core/frontend tests).
- When automations exist, the scheduler checks for due work at least once
  a minute while the app runs. Users can disable update checks in Settings.
- Parallel branches are bounded (≤4 concurrent nodes); SQLite writes serialize
  briefly on the DB mutex.
- Startup opens local SQLite storage, lists workflows, recomputes schedule
  slots and probes the login shell for `PATH` in the background with a
  five-second limit. Tool detection checks executable versions locally.
