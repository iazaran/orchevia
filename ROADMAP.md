# Roadmap

Orchevia runs visual workflows on your computer. You can start with local
commands, add an AI CLI or a connected app, and decide which steps need your
approval. See the [first-run guide](./docs/getting-started.md) for a short
walkthrough and the [changelog](./CHANGELOG.md) for release history.

## Implemented

| Area            | Current capabilities                                                                                                                                                                                                                                                                        |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Workflow editor | Autosaved canvas, steps chosen by what should happen, conditions as sentences, Generate and Refine with a preview, JSON editing, dependency-aware layout, run snapshots and script-file commands                                                                                            |
| Agent profiles  | 36 AI CLIs across built-in adapters and presets, AI services with only a key and models on this computer, custom executables, 11 role defaults, specialty hints, guided setup, separate model, effort and speed controls where supported                                                    |
| Execution       | Parallel branches and joins, bounded loops, retries, approvals that can learn, rehearsals and dry runs, a label of what a workflow can touch, failed-run recovery with suggested repairs, undo of file changes, usage limits, feedback and interactive questions                            |
| Runs            | Activity and Timing views, step logs, reports with links, review comparisons, plan estimates and CLI-reported usage                                                                                                                                                                         |
| Integrations    | Online services by name, 123 MCP setups and search in the public MCP registry, saved keys, web pages, feeds, lists, files and messages without AI, Git and GitHub operations, Jira and Shortcut tickets, server checks and n8n import and export                                            |
| Reuse           | 51 built-in templates, searchable by kind, portable JSON, project playbooks with command detection and generation history                                                                                                                                                                   |
| Outputs         | Workspace folders, previews of returned files, Save a copy, media and document tool detection                                                                                                                                                                                               |
| Automation      | Schedules in plain words, watchers for mails, feeds, web pages, files, GitHub and other workflows, tasks that are done once and then repeat, finding repeated work, [Motif change reports](./docs/scheduling.md#motif-change-reports), optional Claude briefings, Inbox and background mode |
| Memory          | Named memories, bounded context, run notes, optional summary compaction and editable summaries                                                                                                                                                                                              |
| Onboarding      | A first result from a read-only sample, optional setup for your work, CLI discovery, workspace and app connections, system, light and dark themes                                                                                                                                           |
| Delivery        | Linux and macOS installers, checksums, signed in-place updates (Windows from 1.2.0), APT repository, install and update checks on clean Linux systems, optional signing for macOS (notarized) and Windows, weekly CLI canary and website demo                                               |

## Current priorities

1. Verify installer smoke tests on supported systems and respond quickly to first-user issues.
2. Use real workflow feedback to improve generation accuracy and setup guidance.
3. Improve run observability, failure recovery, accessibility, and interface consistency.
4. Keep documentation, CLI contracts, and installation guidance current.
5. Test the optional [connected workspace](./docs/connected-workspace.md) with
   real desktop workflows, including offline changes and disconnected computers.
   Preserve the account-free desktop experience.

These priorities improve existing capabilities. New features should follow a
concrete use case, fit the existing architecture, and include tests and documentation.

## Next improvements to validate with real use

- Questions from AI steps with real skills and plugins: how reliably each CLI ends
  with the questions block instead of guessing, whether three rounds fit, and
  whether people want to answer from the Inbox or a notification as well as Runs.

- Memory in real epics: which budgets work, whether one-line digests or the
  summarizer keep the right details, whether memory should also reach Command steps
  (a `{{memory.text}}` variable), and whether teams want to export or share a memory.

- Work beyond code with real users: which content, research, media and data templates
  people run, whether Codex's image tool in `codex exec` copies images into the
  workspace as asked, and which media MCP servers (ComfyUI, Hugging Face, Replicate)
  are worth a ready-made setup.
- Run outputs on large projects. Check how well explicit file paths and
  per-run output folders work with older scripts and the 300-file limit.

- n8n round trips with real workflows: which nodes people need converted next, and
  whether MCP steps should become an n8n AI Agent with the MCP Client tool.
- Abilities in real runs: Claude in Chrome in unattended steps (site permissions in
  the extension, several steps sharing one browser), and whether Codex's browser
  plugin works the same in `codex exec`.
- MCP setups against real accounts: sign-in friction per service, and whether an MCP
  Tool step should offer the tools a selected setup lists.

- Feedback during real runs: whether checks decide well, how often a correction is
  needed, and whether the correction-round limit fits; a way to send feedback from
  the canvas as well as the Runs page.
- Readable runs against more CLI versions: keep the recorded event fixtures current
  and add Codex task-list and MCP-call shapes once recorded.
- Workflow recipes exercised in different languages, using each project's test
  command and accepted project knowledge.
- Exercise dry-run fixtures, deliberate recovery and reported-spend guards against
  real project feedback; verify native parallel timing and provider-report coverage.
- Process-tree cleanup with real CLIs that spawn MCP servers, on both macOS
  architectures (cancel, timeout, MCP shutdown and app exit are tested in CI on Linux
  and Apple Silicon); tools that detach into their own session remain out of reach.
- Keep the manual rows of the [desktop smoke-test matrix](docs/smoke-tests.md)
  current for every release, including fresh installs and upgrades on each supported platform.

## Product boundaries

- Orchevia orchestrates tools; it does not provide AI models or manage provider accounts.
- Execution and scheduling remain local. There is no hosted worker or telemetry service.
- Developer workflows come first. Content, research, media and data work is in scope
  when it runs the same local agents and tools with reviews and approvals; general
  SaaS automation (app-to-app triggers, hosted webhooks) stays with tools like n8n.
- Linux x86_64 and macOS Apple Silicon/Intel are the main targets. Windows 11 on Intel
  and AMD is a preview.
- Git and GitHub tasks belong in workflows; a separate file-browser Git client is
  outside the current scope.
