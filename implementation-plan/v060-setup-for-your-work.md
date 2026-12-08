# Orchevia 0.6.0

Feedback after 0.5.3:

1. Setup should understand what the person does (YouTuber, developer, CTO, CPO,
   travel operator, tour leader, factory owner, beauty salon, sports coach…),
   optionally from their AI CLI history if they want, confirm it in a clear
   form, then offer AI profiles and useful ready-made workflows. Custom
   workflows take a few minutes of their own AI, so ready-made ones matter.
2. Most people do not use CLIs: explain what a CLI is and help set up the one
   for the AI they already subscribe to.
3. The generator and Assist forms should be nicer, and choosing Claude must
   never draft with a Codex profile.
4. Short, formatted final results with tables.
5. Simple main pages; advanced things behind a gear. The setup steps showed a
   bar and an outline for the active step: one is enough.
6. More AI CLIs and MCP setups; README and the website updated with new
   "New" labels only for this version.

## Implementation and handoff

### Setup made for your work

- [x] `src/lib/work-profiles.json`: topics (with keywords), kinds of work (icon,
  topic weights, profile roles, templates best first, ideas, free MCP tools),
  apps (each mapped to an MCP setup). Rust reads the same file
  (`work_signals.rs`, topics only).
- [x] `scan_work_signals` (Rust, Tauri command) runs only when the person asks:
  it reads local Claude Code, Codex and Gemini CLI prompt history (and shell
  history if ticked), counts topics and known programs and returns only the
  counts; nothing is stored or sent. The mock returns `demoWorkSignals`.
- [x] `personal.profile` setting (`roles`, `tasks`, `apps`, `ideas`; text lists,
  8,000 bytes) validated with the same message on both sides
  (`validate_personal_setting` / `validatePersonalSetting`) and allowed in both
  allowlists.
- [x] `personal.ts`: `guessProfile`, `recommendFor` (interleaved templates per
  kind of work, ideas, app setups and free tools), `profilesToCreate` (built-in
  CLIs, or a More-CLIs preset such as Copilot or Cursor), `AI_SUBSCRIPTIONS`.
- [x] Wizard: Welcome → Your work → Your AI (what a CLI is, install command and
  sign-in for the subscription) → Workflows (profiles and templates wired to
  them, ideas handed to the generator) → Safety → Apps (app setups and free
  tools for the work) → Ready. One stepper with a single active indicator.
- [x] Home **For you**: the templates and ideas for the saved work profile.

### Generator and Assist

- [x] One **Who drafts it** picker (`drafterOptions`, `defaultDrafter`,
  `parseDrafter`): profiles and installed AI CLIs; the chosen value is exactly
  what drafts. Generate remembers the last choice.

### Short results

- [x] `workflow::result_step_ids` / `resultStepIds`: Agent steps leading to End
  past conditions and approvals, that no other working step follows directly
  (a retry that loops back doesn't count), and whose output no other step
  reads.
- [x] `prompt::FINAL_RESULT_SECTION` appended after memory, before the
  questions history, by the engine and the mock. Shared fixture
  `src/test/final-result.json` (section text, result steps, Result headings).
- [x] Runs Report shows the text under the last `## Result` heading outside
  code blocks, only for a step that was asked for one, with **Open full
  report** for the rest. The mock's final step ends with a sample
  result table.

### Templates, CLIs, MCP setups

- [x] Seven templates: YouTube Video Kit, Content Calendar for a Month, Trip
  Itinerary and Budget, Weekly Briefing from Your Notes, Product Spec from an
  Idea (asks first), Customer Reply Drafts, Training Plan. One to three AI
  steps each; replayed end to end. New **Business & daily work** domain.
- [x] CLI presets: Continue, Letta Code, Pi, Hermes Agent, Devin CLI, OpenClaw
  (32 CLIs). ForgeCode left out: Atlassian's Forge CLI installs `forge` too.
- [x] MCP setups: ClickUp, Trello, Calendly, Granola, Fireflies, Excel
  workbooks, Attio, Pipedrive, Klaviyo (read-only), Google Analytics
  (read-only), Square, Xero, Kiwi.com flights, Airbnb search, Open-Meteo,
  Strava, YouTube transcripts, DuckDuckGo, Apify (74). New categories
  **Business & sales** and **Travel & sports**.

### Simpler pages

- [x] Sidebar: Home, Workflows, Templates, Runs, Automations; a Settings gear
  opens General, AI agents, Connections & tools, Playbooks, Memory, Usage &
  costs with a tab strip. Every message that named Agents or Environment says
  where to look in Settings (Rust and TypeScript).
- [x] Workflows toolbar: rarely used actions in an accessible **More** menu
  (`Menu.tsx`: arrow keys, Home/End, Escape returns focus, outside click).

## From the reviews

- A step another working step follows directly is no longer asked for the
  short result; one followed by a condition or an approval still is, since the
  run may end with its reply (a short path past a condition).
- A `## Result` heading inside a code block is not taken for the result, and
  only steps that were asked for a short result show one in Runs.
- A drafter picked in the generator that was deleted, or whose CLI got a
  profile since, falls back to the default instead of drafting unseen.
- **Set it up** pressed again adds no second copy of a workflow and keeps what
  the first press added in the summary and on the last step; existing
  workflow names are skipped. Its busy state lives in the wizard, so leaving
  the step and coming back mid-setup cannot start a second one.
- The history scan runs from the wizard, not the step: a scan that ends after
  the person left and came back fills only what is still empty then, and keeps
  the templates and ideas ticked meanwhile.
- A chosen More-CLIs AI found here (Copilot, Cursor) gets the profiles even
  when another built-in CLI such as OpenCode is installed too; of two chosen,
  the installed one.
- Code templates take an optional **Project folder** chosen in setup (Browse),
  so they are ready to run; left empty, the workflow lists it as a setup item.
  The folder is kept across steps, and **Set up again** adds it to the code
  workflows this setup added without one.
- Focus moves to the new step's title when Next, Back or Change takes the
  clicked button away.
- The history scan skips headless `claude -p` and `codex exec` sessions
  (Orchevia's own steps among them) and subagent prompts: only what the person
  typed counts. Headless files are told apart from their first lines and don't
  count toward the 120 session files read; a folder counts as a project only
  when the person typed something there.
- Accepted: a run from before v0.6.0 whose last AI step happened to write a
  `## Result` heading shows the text under it first; the full reply is one
  click away.
- The YouTube transcript setup is pinned to its `v0.8.5` tag.
- Apps step wording: **Connect an app** and **Remove the app** instead of MCP
  server jargon.

## Not done here

- In-app install of a CLI for the person (setup shows the command to copy).
- Pinning `mcp-remote` to a version: it changed maintainers in August 2026 and
  releases often; every remote setup still runs it unpinned.
