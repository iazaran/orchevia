# Orchevia 0.5.2

Feedback on 0.5.1:

1. A workflow that needed a file asked for its path as text and its help said
   "a Markdown or text file", although agents read far more, and there was no
   way to pick the file by clicking.
2. The recommended agent profiles were named for coding (Implementation, Fast
   review, Deep review). Templates also do writing, research, data and images,
   and a profile named for code reads as if it can only do code, even when
   Claude Opus could make the images.
3. More AI CLIs and MCP setups, where they help.

## Implementation and handoff

### Files of any type

- [x] `WorkflowInput.kind` (`file` | `folder`, a string on both sides so an
  unknown kind is a validation message, not an unreadable document).
  `input_settings_problem` / `inputSettingsProblem` refuse an unknown kind and a
  path kind with `options` or `multiline`. Old app versions ignore the field.
- [x] `normalize_path_input` / `normalizePathInput`: trim, one pair of
  surrounding quotes, `file://` (and `file://localhost`) URIs percent-decoded,
  `/C:/…` to `C:/…`; a bad escape or non-UTF-8 keeps the text. Shared cases in
  `src/test/path-inputs.json`.
- [x] Engine `start_run_with_options`: path inputs are stored normalized with
  `~/` spelled out; a full path that is missing or of the wrong kind refuses the
  run (`input-path-missing`, a run-start exemption in the parity fixture).
  Relative paths and dry runs are not checked. The mock normalizes only (no
  file system).
- [x] Start form: a path input is one line with `BrowseButton` (Tauri dialog,
  no type filters, opens at the current full path); blur and Start normalize.
  The Start node editor's **Asks for** select replaces the long-text checkbox
  (text, long text, a file, a folder).
- [x] Templates: Translate a Document, Spreadsheet Insights, Social Video Cuts
  take `kind: file`; Meeting Notes to Actions has an optional transcript file
  (`copy_optional_file` exits 0 on a blank input). Prompts say how to read each
  format without installing anything (`READ_ANY_DOCUMENT`), and the steps that
  may need python3 declare `Read` and `Bash(python3 *)`.

### Roles for every kind of work

- [x] `writer`, `researcher`, `analyst`, `designer` join `well_known_roles`.
  `role_fallbacks` / `ROLE_FALLBACKS` map them to `implementation`, then
  `generalPurpose`, applied in `resolve_role_defaults` and the mock's
  `roleMapDefault`. Those template steps used `implementation` before, so an
  existing setup instantiates every template unchanged.
- [x] Templates: Blog Post, Launch Kit and Translate writing steps use
  `writer`; Research Report `researcher`; Spreadsheet Insights `analyst`;
  Images from a Brief `designer`. Only steps that used `implementation` moved,
  so the fallback keeps every existing setup on the same profile; planning
  steps (outlines, captions, the meeting summary) and reviews keep their roles.
- [x] Labels (`ROLE_LABELS`): Planner, Maker, Quick reviewer, Thorough reviewer,
  Writer, Researcher, Analyst, Designer. Stored role ids are unchanged.
  Recommended names are `<CLI> — <label>`; the Designer recommendation is Codex
  with its default model (its image tool). `suggestedProfiles` is shared by the
  wizard and the new Agents section; on a machine with only some CLIs, every
  uncovered role gets a profile on the first one.
- [x] The template **Use** dialog lists each role a template uses, with its
  steps and a profile picker (any profile), and passes that role map to
  `instantiateTemplate`; Create waits while a role has no profile.
- [x] The generator prompt says what each role is for (`role_purpose`) and that
  an input can be a file or folder.

### More CLIs and MCP setups

- [x] Custom CLI presets checked against vendor docs (December 2026): Ollama
  (`run <model> --hidethinking --nowordwrap`), LLM (`--no-stream`), Crush
  (`run --quiet`), Factory Droid (`exec`), Mistral Vibe (`--max-turns 20 -p`),
  Kimi Code (`-p`), Grok Build (`--no-auto-update -p`). A Custom CLI puts
  `--model` before the extra arguments, so Ollama, Crush and Droid say to leave
  Model empty.
- [x] Model suggestions: Claude 5.5 ids and Fable 5.2; Codex `gpt-6.2-sol`
  (the CLI default since 0.171), `gpt-6.2-astra`, `gpt-6.1-sol`,
  `gpt-6.1-terra`, `gpt-6-luna` (dropped `gpt-5.5`, retired for ChatGPT sign-in,
  and two names the docs do not list); Gemini CLI aliases; Antigravity slugs;
  OpenCode `provider/model`.
- [x] Fifteen MCP setups (43): MarkItDown, Pandoc, Todoist, monday.com, Zapier;
  Hugging Face, Canva, Replicate under a new **Media & design** category; Exa,
  Firecrawl, Tavily, arXiv, Wikipedia, Google Maps; Vercel.
  Hosted servers were checked for dynamic client registration, which
  `mcp-remote` needs. Tool argument names that are not published are left
  blank rather than guessed.
- [x] Notion uses its hosted server (`mcp-remote https://mcp.notion.com/mcp`):
  the local `@notionhq/notion-mcp-server` is no longer maintained. Servers
  saved from the old setup match its `legacy` entry and offer the update.

### From the feature audit

- [x] MCP Tool steps send each value as the type the tool's input schema asks
  for (`mcp::coerce_arguments`, after one `tools/list` in the same session):
  numbers, booleans, JSON lists and objects, and one plain value as a list of
  one. Text, untyped properties and values that do not parse stay text.
- [x] Chrome DevTools was dropped from the setups: every MCP Tool step starts a
  fresh server and browser, so a page opened in one step is gone in the next.
- [x] Ollama, LLM and Crush presets end with `--`, so a prompt starting with a
  dash is not read as a flag; the profile editor warns when Model is set while
  the first extra argument is a subcommand.
- [x] Custom CLIs get the 120 KiB prompt check (Rust and mock).
- [x] Draft inputs lose only the setting that cannot stay.
- [x] The browser preview's workflow document import accepts every
  well-known role; the mock cleans path inputs before the required check; the
  Use dialog keys roles exactly as instantiation does; `~` alone is the home
  folder.
- [x] Wizard: a failed **Create recommended profiles** refreshes profiles
  before a retry; a picked assistance profile survives profile refreshes.
  Agents offers only roles no profile takes.

### From the reviews

- [x] Ticket steps send the Jira key under the name the tool's schema
  declares (`issue_key` for mcp-atlassian), or under every common name when
  the server lists no schema; `call_first_listed` hands the builder the
  picked tool's schema.
- [x] Video cuts: a fresh `.part-` file per output, `ffmpeg -n`, then `mv`.
- [x] Coercion accepts integral floats for integers and finds list items in
  `anyOf` / `oneOf`; `~//a` stays under home; dry runs never stat paths;
  TypeScript trims paths and kinds with Unicode White_Space like Rust.
- [x] Agents offers profiles only once a built-in CLI is found; editing a
  server on an older setup says so above the current guide.

## Left out on purpose

- MCP discovery has no budget of its own: a server that answers calls but
  stalls on `tools/list` uses the step's timeout. Servers must answer
  `tools/list`, so this waits for a real case.
- Two runs copying different files of the same name into one folder at the
  same moment could share a name; one run per workspace folder already
  keeps this from happening there.

- A step folder inside a hidden or build folder of the workflow's repository
  (`/r/.worktrees/x`) shows no files: the 0.5.1 walk skips hidden folders by
  design. Changing which folders a run lists is its own change.

- ElevenLabs (local server archived; hosted server has no dynamic client
  registration), HubSpot and Asana v2 (no dynamic client registration),
  Excalidraw (an interactive MCP App), YouTube transcripts (stale package),
  Continue CLI (alpha, open advisory on headless Bash), Cline (plain-text
  output undocumented), OpenHands CLI (unmaintained), Plandex (wound down).
- No drag and drop onto file inputs: the Browse button and pasted paths cover
  it without hit-testing Tauri's window-level drop events.
