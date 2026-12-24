# Security Policy

## Supported versions

Fixes come in a new release. [Update](./docs/install-and-recover.md#update) before you
report a problem of an older version.

| Version            | Supported          |
| ------------------ | ------------------ |
| The latest release | :white_check_mark: |
| Older versions     | :x:                |

## Reporting a vulnerability

Include your exact version from **Settings → General**.

Please **do not** open a public issue for security vulnerabilities. Instead, open a
[private security advisory](https://github.com/iazaran/orchevia/security/advisories/new)
or contact the maintainers directly. We aim to acknowledge reports within 72 hours.

## Trust model

Orchevia executes local commands **on your behalf**. The design principles:

- **Execution.** Opening, importing or previewing a workflow never starts it.
  Asking an AI to generate or refine a workflow runs the selected CLI. Runs
  can start manually or through an enabled schedule or watcher. Review
  automation inputs and permissions before enabling a trigger.
- **No implicit shell.** Executables and argument lists are passed separately to the OS; shell
  metacharacters in arguments are inert. Command previews are shell-escaped for display
  only. Command nodes can explicitly invoke a shell or interpreter.
- **Visible commands.** The inspector shows exactly which executable + arguments will run;
  run history records exit codes, stdout/stderr (truncated), and errors.
- **Cancellation + timeouts.** Runs can be cancelled; in-flight children are stopped with
  the processes in their process group, or in their job object on Windows. Commands have a
  bounded timeout.
- **Authentication stays in your tools.** Orchevia has no credential fields and
  does not persist environment dumps. Workflow text and command output are stored
  locally and may contain sensitive information. Do not paste credentials into
  workflow fields; review output before sharing.
- **Untrusted content.** Ticket/PR text, imported workflows, and AI output are treated as
  untrusted input — review before running.
- **Local-first.** No analytics, no telemetry, no accounts, no Orchevia cloud. Third-party
  CLIs (Claude Code, Codex) may contact their own providers per their own behavior; that is
  outside Orchevia’s control and is explained in **Settings → General**.

## Known limitations (honest)

- macOS pull request builds use ad-hoc signing, as do releases by default.
  Verify the download first. An ad-hoc build may then require **Open Anyway**
  on first launch. Release maintainers can enable [Developer ID signing and
  notarization](./docs/macOS-signing.md). Updater signatures are separate.
- Approval gates pause durably, but a run interrupted by a crash mid-command is marked
  failed on next launch rather than resumed mid-command — resuming arbitrary external
  processes automatically would be unsafe.
