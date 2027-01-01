# Workflow generation, templates and playbooks

Orchevia feels personal without owning an AI connection: a configured local
agent drafts workflows, versioned templates capture good shapes, and memory is
an inspectable preference table — all local.

## Describe what you want to do

Choose **Workflows → Build with AI**, describe the goal and select a trusted CLI
or profile under **Who drafts it**. Add a repository under **More options**
when the draft should follow its playbook. Each new request starts without
the last goal’s folder, branch or declared inputs. **Edit request** keeps
those choices for the same draft. Choosing **Build it** starts the following
process.

1. Orchevia sends a constraining prompt (schema, known kinds, bounded numbers, role
   refs — never raw profile ids).
2. It extracts JSON (fenced block preferred, brace fallback; prose never runs).
3. It checks step types, numeric limits, edges, roles and risks.
4. The preview lists steps, profiles, missing tools, risky writes, warnings
   and the explanation from the CLI.
5. Orchevia waits for your decision. **Use this draft** opens the graph without running
   it. **Edit request** revises the goal. **Retry** asks the CLI again.

The generator cannot invent executable kinds (`shell` rejected), credentials,
unlimited loops, hidden triggers/schedules, or path-like commands (bare tool
names only — edit explicitly if you mean otherwise). Generated Command nodes
surface as risky writes in the preview. Ticket/MCP nodes are never generated
with servers bound. [Choose the app](./integrations.md#choose-an-app-in-a-draft)
yourself in the preview or in the workflow. The same goes for the connection of a
[business app](./business-apps.md#add-a-step): one choice in the preview counts for
all steps of that app.

### What a draft should think of (v1.3.0)

The AI is asked for the workflow that a careful colleague would make:

- What changes from time to time, such as names of people, a limit or a folder, is a
  question on the start form with a usual answer.
- When the workflow sends or publishes something, you can choose how far a run goes, for
  example **Only prepare it** or **Send it**.
- When there is nothing to do, the run ends well and says so.
- A step that corrects something runs only when a review found something. Later changes
  get a short review of their own, unless they are small.
- A check that had nothing to test says so. People are asked for a review only after the
  automatic checks are green.
- Every way ends in a report that says what was sent and what is still open, also when
  the last round is used up or a step could not send.

An AI can still forget one of these points, so read the draft before you use it.

A draft can set two things for all of its steps, and the preview shows them under **For
all steps**: [rules for every AI step](./agents.md#the-rules-of-a-workflow-v130), and
[a copy of the project for each run](./integrations.md#a-worktree-for-each-run-v110) when
it is about code. When you let an AI change a workflow, it can add both and rewrite the
rules, but not take one of them away.

## Role resolution

Choose a default for any of the [11 roles](./agents.md#roles) under
**Settings → Playbooks → All repositories**. Templates use configured
defaults, then prefer installed tools with matching roles or their fallback.
Setup limits its new helpers to your chosen tools. **Who drafts it** is a
separate choice from who runs each step.

For generation, describe the work or name a profile. The drafting CLI sees
profile names, role defaults, adapter and recognized preset, model, effort,
speed, installation status, text-only hints and optional **Best for** text.
The profile list omits executable paths, launch arguments, working directories
and skills. The goal, any included project context and app discovery are
separate inputs. A specialty is a suggestion. Check the proposed assignment.

An exact unique `profileName` takes priority over the role map. A missing
or ambiguous name needs correction. For a role with no mapping, pick a
profile in the preview or approve creating one on the drafter’s built-in
CLI. A custom drafter reuses its own profile. Choosing another helper
changes just that step. Retrying generates a new proposal.

New generated workflows use fresh sessions for profiles that cannot resume a
managed session. The preview or acceptance message lists the affected steps.
Use output handoffs to pass context between these steps.

## Templates

Try **Shift Handover** with two conflicting pickup times or **Triage a failing build**
with a missing input file. Choose **Test it** after creating the workflow to use
the saved examples. For a real run, remove private details from the notes or log
and choose a profile without tool or file access. Review the answer in **Runs**.

Search the 70 built-in templates by name or kind. Try **First Workflow** for
a local command and approval, **Ticket to Draft PR** for a code review loop,
or **Product Launch Kit** for writing. [Motif](./scheduling.md#motif-change-reports)
compares changes between runs. Templates use the `v1` schema.

- **Use template** shows run inputs and any tool permissions the selected
  helpers lack. Development starters ask for the repository. For other work,
  expand **Project folder** only if you need a particular folder.
- Check the suggested profiles. If Orchevia cannot load the defaults, choose
  **Retry profiles** or **Choose manually**. Check a connected app to list its
  tools. Choose the account for each unassigned step or finish in the workflow.
  **Create workflow** opens a new copy with fresh IDs.
- Each development starter asks for what it needs as run inputs (task, bug, PR number, test
  command, branch, base branch), declares the tools its implementation steps need,
  and is replayed end to end in the core tests with stub CLIs.
- **Save as template** keeps exact choices locally. Portable export uses roles
  and exact unique profile names; configure the corresponding profiles on import.
- Built-in starters use ordinary handoffs for steps whose selected CLI cannot
  resume a managed session. Orchevia lists those steps when it opens the workflow.
- **Import/export** accepts a supported plain Simple/Advanced workflow document
  directly as a new template, an existing template envelope, or an n8n workflow
  (converted first, with a list of what is not the same). Export offers Orchevia or n8n JSON. No selected
  workflow is needed. Structural/semantic errors leave the source available for
  correction. Machine-only profile IDs need a configured profile or portable role.
  JSON is validated; credential-like content is refused on
  both paths. Inspect prompts and command arguments before sharing.

## Playbooks and saved preferences

Examples: default profile per role, `pr.startAsDraft`, commit-only-after-tests,
fix-loop on P0/P1, max review cycles, prefer worktrees, learning toggle.

- **Observe:** role-default changes (and other mapped edits) count toward a
  suggestion after **3 consistent** occurrences.
- **Suggest:** pending items appear under **Playbooks → Suggestions** with their evidence note.
- **You decide:** accept, reject (never re-asked until reset), edit, disable
  per item, or reset everything.
- **Scope:** global (`*`) and repository playbooks (`repo:<canonical directory>`).
- **Export/import:** portable JSON with a credential scan on import.
- **Retention:** generation history keeps the last 100 (setting
  `history.generations`, 10–1000).

No vectors, no hidden profile, no telemetry: open **Playbooks** to inspect the saved records. Data lives in SQLite (`preferences`, `observation_counts`,
`generations`, `user_templates`); export from **Playbooks → Import, export and reset**; profile references stay
local (re-map by name after moving machines).

For development starters with a Test step, enter your project's `testCommand`
before running. Clone a starter and edit it with Simple JSON, or save a configured
workflow as a user template. Portable export retains explicit reviewer names.

## Project playbooks

Open **Playbooks** and select a repository to load it. Browse for a folder or enter a path and choose **Load playbook** for a new repository.
**Detect commands** reads the repository's own files and fills empty fields:
Makefile and justfile targets first, then package.json scripts (with the package
manager its lock file names), composer.json, deno.json, Cargo.toml, go.mod,
pyproject.toml (uv or Poetry when locked), Gradle, Maven and mix.exs. AGENTS.md
and CLAUDE.md become a conventions suggestion. Nothing runs, each file is capped
at 512 KiB, and a field you already typed keeps its value with the suggestion
offered beside it. One **Save playbook** button saves every changed field; a
detected value records where it came from as its evidence, and emptying a saved
field clears it.
Save test/lint/build commands, repository conventions, exact reviewer names,
or a user-template reference with an evidence note. Existing preference controls
let you edit, disable, delete, export, import, or reset records. Select the global
default for any role, such as **Thorough reviewer**, when several profiles share it.
The global and repository pickers list matching roles first.

Repository keys use FNV-1a64 namespacing with the canonical directory retained
as scope. Collisions are refused; imports validate every record and commit as one
transaction. Values are scalar, project fields are strings; key/scope/value/note
limits are 120/600/4000/4000 characters. Credential-like values or evidence are
refused consistently by manual saves, imports and observations.

New or changed Command nodes labeled test, lint, or build count as concrete
edit observations for that repository. Three matching targets suggest a record;
no automatic acceptance occurs. Rejected keys stay quiet until reset. Changing
repository defaults does not carry edit observations into a new project. Profile
role changes follow the existing global observation flow.

Runs exposes Save command to playbook only for a successful Command in a
successful run, inside that step's card under **Save this command to the project
playbook…**. It fetches that run's snapshot and latest result again, retains
argument quoting and working directory, and records the run ID as evidence.
Process output is never copied. Commands with unresolved node-output variables
cannot be promoted. Save a useful graph as a user template, then link it from the
playbook's Reusable workflow template field.

Generator → Included project memory previews enabled manual/accepted global
and selected-repository records (bounded to 16000 characters). Suggestions,
rejections, disabled values and other repositories are excluded. Explicit goal
instructions win; commands require repository verification and ordinary preview
and Run approval. Browser preview persists templates, preferences and observation
counts using guarded storage. Browser paths normalize syntactically; desktop
paths resolve filesystem aliases through canonicalization.

JSON and inspector saves share the command-observation path. A node-specific
working directory is preserved as an explicit `cd` prefix in suggested command
text, so accepting a command learned in a repository subdirectory keeps its
execution context.

## Improve an existing workflow

Open **Workflows → Refine** and choose **Change steps and settings** or
**Arrange layout only**. Select a local CLI profile, describe the change and
choose **Preview changes**. Review the graph, inputs and settings before
choosing **Apply reviewed changes**. The workflow keeps its ID and stays idle.
Editing, deleting or switching the source while the proposal is pending
requires a fresh proposal.

The draft includes the complete saved definition, internal generation rules,
accepted/enabled global and same-project memory, and the names of the steps that
failed in the latest run of that workflow in the same canonical repository. What
those steps printed is left out, because it can hold words of others; a
[suggested repair](execution.md#when-a-run-fails) reads it, with an AI that can
only read. Successful retry attempts replace earlier failures.
The CLI runs in the selected repository without changing its profile defaults.
Ambiguous repository scope uses global memory only and excludes unrelated run
context. Explicit developer instructions take priority.

**Arrange layout only** keeps execution settings intact. **Change steps and settings**
retains existing node IDs/types, inputs, profile/server bindings and advanced
configuration; removing steps or changing kinds requires manual editing. Proposals
that exceed the context limit fail with guidance instead of silently losing steps.
Project observations remain pending until reviewed; assistance does not create
automatically accepted error notes.
