# Paired workspace verification

The desktop owns execution and persistent state. The signed-in browser can
use the same App, CSS, store and command argument mapping. Both clients use
the same Rust validation and engine. A browser never changes its own grants.

## Permission checks

1. Pair with no additional access. Existing outline sync and automatic
   reports still work. Only explicit local approval can expose the Run form.
2. Approve an input workflow, then enable Run inputs and options. Confirm
   required fields, cancel, incorrect choices, defaults, memory, dry run and
   limits. Change the definition, rotate the challenge and revoke approval
   with the form open. No stale request should start a run.
3. Allow Full workspace after comparing browser identifiers. Select the
   same computer online, then compare navigation and settings in both
   windows. Test editing workflows, schedules, profiles, servers and memory.
   Use synthetic records and leave test automations paused.
4. Disconnect each side separately. Save competing versions of one item
   and unrelated changes to different items. Only the competing version
   should fail. Repeat across a desktop restart and a browser reload. Revoke
   locally before reconnecting and confirm old requests no longer apply.

## Command contract

The policy in `src/lib/paired-commands.json` classifies the renderer's
commands. The delivery test compares it with both the TypeScript backend
and Rust dispatcher. Local operations remain under host control. Limited
operations require the existing workflow grant plus input permission.
Live actions and reads expire after 90 seconds if the computer has not
accepted them. A read-command name identifies an edit's version source.
The browser binds edits to the last observed record for up to seven days.
The native process records each mutation identifier before dispatch, so
an interrupted operation cannot execute twice. An uncertain outcome
requires checking the computer. Permission changes invalidate queued
messages. Check both the command contract and browser compatibility when
changing a parameter or the protocol version.
