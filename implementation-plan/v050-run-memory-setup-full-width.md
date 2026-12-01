# Orchevia 0.5.0

Feedback on 0.4.1: pages mix a centred column with the full-width Workflows
editor; the setup wizard sends people to other pages instead of connecting
things itself; and work that spans runs (an epic over several tickets) should be
able to carry what earlier runs did, compacting it when it grows. Plus: find
what to fix, and move toward what enterprise teams and professional developers
need.

## Implementation and handoff

### One full-width layout

- [x] `.main` sets `--page-gutter: 24px` (was `max(24px, (100% - 1360px) / 2)`);
  `--page-max` and the Workflows title bar override are gone. `styles.test.tsx`
  pins the gutter and the absence of a page cap.
- [x] Home's kinds of work use `auto-fit` (they share the row at any width).
  Agent profile cards put the status pill under the name (`.profile-title`,
  `.profile-sub`) so long names stop wrapping next to it.

### Setup wizard

- [x] Steps: Welcome, Tools, Agents, Permissions, Abilities, Connect, Workspace,
  Start. A progress list (`.wizard-progress`, buttons named "Step N: Name",
  `aria-current="step"`) jumps to any step; Back/Next stay in a sticky footer.
- [x] Tools: `AGENT_INSTALL` commands with a Copy button for missing CLIs.
- [x] Connect: GitHub status with **Check again** (`refreshIntegrations`) and the
  sign-in or install command for the platform; MCP servers use Environment's own
  `McpEditor` (preset picker and guide) and `McpServerCard` (List tools, Check
  server, Edit, delete), exported with an `idPrefix` so ids stay unique over
  Environment.
- [x] Workspace: `WorkspaceSection` (exported, `idPrefix`) and the
  `notifications.os` switch.
- [x] Start: **Create and open it** instantiates `first-workflow`, saves it,
  completes onboarding and opens it; **Draft a workflow** hands a goal to
  Workflows (`pendingIntent`); **Browse templates**; then the setup check.

### Memory between runs

Design decisions (not obvious from the code):

- **Name-keyed memories.** Runs and workflows refer to a memory by name
  (`name_key`: trimmed, spaces collapsed, lower case; unique), so a template can
  carry `defaults.memory` without machine ids and the first run creates it.
- **Templated names.** `defaults.memory` may use `{{input.…}}` and
  `{{workflow.name|id}}`; a referenced input that is blank or missing means *no
  memory* (never a shared "Epic"). Rendered names are validated like typed ones.
- **Start-form override.** `RunOptions.memory`: absent uses the workflow default,
  blank means none. The start form sends it only when it differs from the
  default, so existing callers and tests are unchanged.
- **Snapshot at start.** `RunExecution.memory = {id, name, text}`; retries,
  approvals, restarts and recoveries read the same text. Dry runs never read or
  write memory.
- **Injection.** After handoffs and feedback corrections, each Agent step gets
  `run_memory::agent_section`, unless `includeMemory: false` (new optional node
  field, in both document formats' config key lists).
- **Entries are built, never written by agents.** `build_entry`: inputs, each
  step's latest non-check row (Start/End/skipped/`__…` rows left out) with an
  excerpt (agent head 600, command tail 300, approval note), `agentDigest.files`,
  `https://` links; `scrub_secrets` (known prefixes and long mixed tokens; 40/64
  hex commit ids kept); 6,000 characters. Added for Succeeded and Failed runs
  only (a rejected approval or cancel adds nothing); `UNIQUE(memory_id, run_id)`
  makes adding idempotent. Entry rows have no foreign key to runs, so clearing
  history keeps notes.
- **Rendering within budget.** Summary (≤ budget/2, head and tail), newest
  entries in full while they fit (80 characters kept in reserve), then one-line
  digests (`entry_headline`: inputs — first step with its first line), then a
  count of runs left out; hard cap at the budget. `render` is pinned between Rust
  and TS by `src/test/memory-render.json` (regenerate with
  `cargo test -p orchevia-core write_memory_render_fixture -- --ignored`, then
  prettier).
- **Compaction.** With a summarizer profile, `record_finished_run` returns the
  memory id when open entries exceed the budget; the engine runs `compact` on a
  blocking task (text-mode CLI via `generation::run_generator_cli`). It folds all
  open entries but the newest two, writes the cleaned reply (fences stripped, cut
  to budget/2) only if the summary did not change meanwhile, and records a
  failure on the memory (`last_compaction_error`), never on the run. The browser
  preview folds digests instead of calling a CLI.
- **Storage.** `memories`, `memory_entries` tables (created idempotently); at most
  200 entries per memory, oldest folded first. Memory DB methods live in
  `run_memory.rs` through `SqliteDb::connection()`.

UI: `RunMemoryView` (nav "Memory", view `runMemory`, icon `memory`), the start
form's **Memory** field with a hint saying what this run will do, the workflow
settings' **Memory** field, an AI step's **Include the run's memory**, Runs'
**Add to memory** and the memory chip (`RememberRun.tsx`). Tauri commands:
`list_memories`, `get_memory`, `save_memory`, `delete_memory`,
`delete_memory_entry`, `remember_run`, `summarize_memory`, all with mock twins.

### Audit fixes

A read-only audit of 0.4.1 reported 20 items. Fixed:

- [x] Canvas: React Flow's own `selected` follows the app's selection (initial
  nodes, reconcile, Add, Duplicate), so Delete removes the highlighted step.
- [x] Quit while running: `CloseRequested` (background mode off) and the tray's
  Quit emit `orchevia://quit-requested` when a run is running; the app confirms
  and calls `quit_app` or `cancel_quit`. A second request while one waits goes
  through (`AppState.quit_pending`). Capabilities gained
  `core:event:allow-listen`/`allow-unlisten`.
- [x] Links: `desktop::web_link_ok` / `webLinkOk` (http, https, mailto; no
  quotes, spaces or a leading `-`), `open_link` command, a confirm with the
  address, one delegated handler in `MarkdownText`.
- [x] Report download: `save_text_as` opens the Save dialog from Rust
  (`DialogExt::blocking_save_file` on a blocking task); the page never names the
  path. The mock still downloads.
- [x] Deleting a workflow deletes its schedules and watchers in the same
  transaction (`json_extract(definition, '$.workflowId')`); orphans from older
  versions read "Deleted workflow (delete this automation)".
- [x] Engine poll loop checks `try_wait` before the deadline.
- [x] `NotifyEvent::ApprovalNeeded` carries a `PauseReason` with its own text.
- [x] `command-shell-run-data` warning (both validators, parity case).
- [x] Inspector previews keyed by node; Modal focus trap includes `summary` and
  skips fields inside closed `<details>`; Playbooks and the JSON editor confirm
  before dropping edits; schedule preview in local time; Run now once per press;
  delete disabled on live runs; input removal confirms when it has settings;
  blank labels removed; palette reports a missing run.

### Review rounds

- Round 1 (two reviewers): a stale Memory page could undo a compaction (now
  `summaryBase`), the newest run could shrink to a line (now cut in the middle),
  scrubbing removed branch and test names (now per word segment), run lists
  carried memory text (now blanked in `list_run_rows`), deleted summarizer
  profiles, entry dates, failed and interrupted runs, memory-name validation
  (`memory-name-invalid`), Memory page drafts; the summarizer ran with the
  profile's permissions (now `summarizer_profile`: no bypass, Claude `--tools ""
  --strict-mcp-config`, Codex `--sandbox read-only`), credentials in inputs and
  links, snapshot consistency (`memory_with_entries`), folds over deleted runs,
  prompt-sized batches, notes recorded before the run shows as finished, ⌘Q
  (`RunEvent::ExitRequested { code: None }`), atomic report saves, `env`-wrapped
  shells, link schemes, canvas multi-selection, preview keys, Load playbook.

## Notes for the next release

- macOS ⌘Q: the default Quit menu item may terminate through Cocoa without
  `ExitRequested`; a custom app-menu Quit that calls `request_quit` would make it
  ask too (not verified on a Mac in this release).
- Found by the second review outside this release's changes, left for later:
  GitHub Actions runs matched by time when `gh` returns no dispatch id (native
  and n8n export), Wait for CI polling past its deadline, OpenCode `PWD` for a
  relative working folder, watcher input classification for `defaults.memory`,
  n8n import/export edge cases (independent triggers, partial filters, branch
  fallback, `sh -c` flattening and escaping), Files panel scope for changed
  folder modes and dry runs, the image preview cache, the Draft default CLI
  after a partial setup, and `deno.jsonc` comments in command detection.

- Not changed from the audit: steps stopped by fail-fast still say "Cancelled by
  user." (needs a stop reason through six executors); a reached spend limit can
  pause at End with no agent work left; Refresh buttons have no busy state on
  most pages; Automations' Risks result is unlabelled; the autosave debounce is not flushed on quit; a cancel
  in the instant between start and execute can be missed.
- Memory is not part of Playbooks export/import, and Command steps cannot read it
  (`{{memory.text}}` was left out to keep variables and validation unchanged).
- The automatic compaction's CLI usage is not recorded in Usage & costs.
