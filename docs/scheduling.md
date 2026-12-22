# Scheduling, triggers & background mode

Orchevia is local-first: schedules and watchers run while **the app runs**.
There is no cloud service and no hidden daemon — background mode keeps the app
running when the window closes.

## Inputs for schedules and watchers

After choosing a workflow, enter values for that automation. Only explicit
overrides are saved. **Reset to default** follows the workflow again, even if
the default changes later. Selecting a different workflow clears the draft
overrides. Trigger fields such as a watched PR number come from the event.

You can save an incomplete automation while it is disabled. Enabling, **Run
now** and dispatch check the current required fields and choices. If a choice or
file path has become invalid, edit the automation before retrying. Removed
fields are ignored. Open **Risks** under a schedule to inspect its permissions.
Inputs are saved locally with the automation and run. Keep secrets out of them.

## Motif change reports

1. In **Templates**, choose **Motif · Local change report** and select one Git
   repository with at least one commit. No AI profile is required.
2. Leave the optional sources blank for a local Git check. To include run
   history, choose one other saved workflow by name. Only completed run IDs,
   start times and statuses are read. To include pull requests, enter a specific
   `owner/repository` on GitHub.com. This uses the signed-in `gh` CLI to read
   recent PR numbers, titles, states and update times. It does not fetch diffs.
3. Start a run. In **Runs**, review the first snapshot and the commit IDs,
   run IDs and PR links. Later checks compare the newest 20 records per source
   against the previous successful check for the same workflow, step and sources.
   Busy repositories can have more changes than fit. A missing workflow, Git
   history or GitHub access fails the check and leaves the last snapshot intact.
4. In **Automations**, add a schedule for the saved workflow. Set the sources
   for that schedule. Try **Run now**, then choose an interval of 3600 seconds
   for hourly reports or your own cadence. Choose skip or one catch-up, review
   risks, then enable. The card shows the next slot and last dispatch.
   See **Runs** for the actual report and **Inbox** for configured notifications.
   Pause with the switch. The computer must be awake with Orchevia running,
   including when using background mode.

![A daily Motif schedule includes Ticket to Draft PR history and leaves GitHub blank](./images/automations.webp)

For a summary, use **Motif · AI briefing** with a Claude Code profile and the
model you want. The default allowance is **0**, which disables AI. A positive
value allows one attempt per changed check up to that workflow’s rolling
24-hour limit. Unchanged and exhausted checks explain why they skipped AI.
The summary receives the activity report with selected titles, identifiers,
links and statuses. Only choose sources you can share with the provider.
The template runs Claude from a neutral directory in safe mode, with a
two-minute timeout, no file tools, memory, MCP servers, browser, custom arguments or automatic retries.
You can change the step timeout and workflow usage limits in the editor.
A workflow admits one live check at a time. The snapshot and attempt count use
local run history. Clearing history also clears those records.

## Schedules

Kinds: one-time, fixed interval (60 s – 30 days), daily, weekly, cron
(5-field: minute hour day month weekday, with lists/ranges/steps). Timezones:
`local` (system), `utc`, or fixed `±HH:MM` — IANA names are unsupported by
design (no tz database); the UI offers concrete offsets instead.

Interval schedules use `everySecs` in JSON, matching the desktop and browser
interfaces. Existing saved `every_secs` values are still accepted and are
written back with the current field name.

- New schedules start **disabled** until reviewed.
- Enabling anything above read-only needs the **Trusted** opt-in; the risk
  summary lists what the workflow may do (see Security).
- Pause and resume a schedule or watcher with the switch on its card. Pausing
  clears the next run; resuming, or changing the cadence or timezone, computes a
  fresh one. Renaming keeps a pending slot.
- A slot that comes due while Orchevia runs always runs, even when the check that
  notices it is late. The missed-run policy covers only slots that passed while
  Orchevia was closed or the computer slept: `Skip` moves to the next slot and
  records `skipped: …` on the card (no storm after offline periods); `RunOnce`
  fires a single catch-up. Launch evaluates persisted due slots before advancing
  them, so `RunOnce` catch-up is retained.
- Automatic dispatch shares a two-active-run budget across schedules and watchers;
  pending, running and approval-paused runs count toward the budget. A workflow
  already active is deferred (distinct PR inputs may run separately). A held-back
  slot keeps its place (`deferredSlot`) and runs as soon as capacity frees, however
  long that takes, while Orchevia keeps running; if it quits or the computer sleeps
  first, the missed-run policy decides. **Run now** counts as that slot's run.
  Unstarted revisions remain eligible.
- The scheduler wakes when the next slot or watcher poll is due and checks at
  least once a minute; saves wake it at once. There is no interval setting. A
  schedule runs at most once per check: if checks fall behind by more than one
  interval, it runs once and continues from the next slot, never a backlog.
- A slot that cannot start (the workflow now needs trust, it was deleted, or the
  start failed) is skipped; the Inbox reports it once per change, not on every
  check.
- Missed one-time runs within 15 minutes still fire once (late boot grace);
  ancient ones retire (Skip) instead of surprising you. A one-time schedule is
  complete once it ran at or after its time, so an earlier **Run now** does not
  use it up and a completed one cannot start again on the next check. Its card
  shows **Done** (or **Expired** when the time passed unrun); pick a new time to
  run it again.
- Use **Run now** to fire manually; the card shows the last run time and result.
- Scheduled and watcher-started runs share the manual run cancellation controls.
  Cancel them under **Runs**; partial process output stays in history. Cancellation
  does not undo changes or remote writes already performed.

Intervals are exactly N seconds apart, on a grid aligned to midnight in the
schedule's timezone (standard time for `local`): a 15-minute schedule has
quarter-hour slots and an hourly one runs on the hour, also in half-hour zones.
A daily interval runs at midnight, or at 01:00 while daylight saving time is on;
use a Daily schedule for a fixed wall-clock time. Daily, weekly and cron
schedules in `local` follow the system zone's daylight-saving rules for every
slot: a time skipped by the spring-forward jump runs an hour later (cron skips
it), and a time repeated by the fall-back hour runs once, at its first
occurrence. A cron with `*` in the hour field keeps running through the repeated
hour, as standard cron does. Fixed offsets never shift. In cron, when both the day of month
and the day of week are restricted, a date matching either one runs (standard
cron); expressions that can never match, such as 31 February, are rejected.

## Background mode

Automations → **Background mode** switch. Off (default): closing the window
quits. On: the window hides and schedules and watchers keep running. Opening
Orchevia again (app menu, dock, desktop file) shows the running window: only one
copy ever runs, so there is only one scheduler. Quit from the tray menu or with
**Quit Orchevia** on the Background mode card.

Some desktops show no tray icons, for example GNOME without the AppIndicator
extension (`sudo apt install gnome-shell-extension-appindicator`, then log out
and back in). Orchevia detects this, says so on the card, and the first time the
window hides it sends a desktop notification explaining how to get back.

**Start when you sign in** is off at first. When you turn it on, Orchevia writes
one file in your own account: `~/.config/autostart/orchevia.desktop` on Linux,
or `~/Library/LaunchAgents/dev.orchevia.app.login.plist` on macOS. Turning it
off deletes the file. With background mode on, Orchevia starts without a window.
Schedules that were missed while the computer was off follow their missed-run
policy.

**Keep the computer awake** stops automatic sleep **While a workflow runs**. A run
that waits for your answer or approval does not count. Choose **As long as
Orchevia is open** if schedules should also start while nobody uses the computer,
or **Never**. The screen can still turn off and lock. Closing a laptop, an empty
battery or choosing Suspend yourself still puts the computer to sleep. Linux
needs `gnome-session-inhibit` or `systemd-inhibit`, which most desktops include.

Successful runs and routine schedule starts stay in Runs. They create no
Inbox entry, desktop alert or popup. Failures, blocked schedules and actionable
findings still have their own notifications.

Scheduler and watcher desktop notifications follow the same switch as every
other event (Notification preferences → desktop notifications) and the
**Failures** preference.

## Alerts on your phone and in chat

**Automations → Notifications → Add a service** sends the events you chose above
to places outside the app:

| Service                         | What you need                                                                                |
| ------------------------------- | -------------------------------------------------------------------------------------------- |
| Phone (ntfy app)                | The free ntfy app, subscribed to the topic Orchevia suggests. Your own ntfy server works too |
| Slack, Discord, Microsoft Teams | An incoming webhook address of the channel                                                   |
| Email                           | Your mail server, port 465 or 587, a user name and an app password                           |
| Other webhook                   | Any address that accepts a POST request with JSON                                            |

A message says what the Inbox entry says: what happened, the name of the workflow
or watcher, and a short reason. It holds no prompts and no results. Your computer sends each message
itself, so it must be on and connected. If a service is busy, Orchevia tries twice
more. If a message does not arrive, the reason appears next to the service.

The JSON of other webhooks has `app`, `event`, `title`, `body`, `runId` and `sentAt`.
Events are `approval`, `failure`, `findings`, `feedback`, `schedule-blocked`,
`schedule-failed`, `watcher-error`, `workspace` and `test`.

## Watchers (triggers)

Three trigger kinds, evaluated separately from execution:

- **Review requested** — open PRs in the watched repository whose review is
  requested from the authenticated GitHub user (`review-requested:@me -author:@me`, including GitHub team request scope). Drafts and your own PRs
  are excluded. New PRs and new head SHAs trigger; unchanged revisions never
  re-fire.
- **PR updated** — a pinned PR number; fires on new head SHA.
- **Feedback** — review/comments newer than the last handled state: ignores
  your own comments, Orchevia's own comments (marker footer), and already
  handled items (dedupe store, capped at 500).

Watcher intervals range from 300 s to 30 days (default 900 s). Enabling a new
watcher, re-enabling one, or changing its repository/workflow/PR scope queues
an immediate eligible check. Already open requested PRs are eligible on that
first check; enabling does not establish a baseline that silently skips them.
Existing handled revisions stay deduplicated when a watcher is re-enabled.
Later checks are relative to the last check, including quiet and error checks;
a first check at 17:21:24 with a 900-second interval is next eligible at
17:36:24, not 17:30. The global scheduler tick may delay a due check. Status
shows the last check, next eligibility time, quiet/deferred/error outcome and
accepted run IDs; the Automations view refreshes those statuses while open.

For a workflow that consumes `prNumber` through a reachable native PR operation
with `number: 0`, a rendered template or a condition's left operand, each new
PR revision receives a distinct dispatch within the shared run limit. A declared
but unused input, literal condition right operand, escaped template or unreachable
node does not make a workflow consume the PR. A workflow that scans the repository
independently receives one batch run, with `prNumbers`/`prHeadShas` provenance.
This prevents starting several copies of the same repository scan for one poll.
Pending revisions are reconsidered on the next eligible check.

Declared execution directories must agree with the watched repository. Native
checks resolve Git roots and canonical paths; node directories take precedence
over applicable workflow/profile defaults, exactly as in execution. Enabling a
mismatch is rejected, and runtime dispatch validates the definition it actually
starts. `input.repoDir` does not override working directories. The browser mock
checks normalized declared paths and cannot resolve filesystem symlinks or Git
roots. Arbitrary CLI scripts and agent prompt instructions remain user-controlled.

Each accepted run stores `automationKind`/`automationId` plus its watcher kind,
repository and PR revision or batch inputs. A `run-sched-` ID alone does not
identify whether a schedule or a watcher started it. Accepted dispatches are
checkpointed individually, so a failure starting a later PR cannot duplicate an
earlier one. Cancelling or failing an accepted run does not automatically retry
an unchanged revision: use an explicit manual run when needed.

Failures back off by leaving `last_checked_at` set — no hammering. Feedback keeps a separate
successful-handling watermark, so a failed poll or run start does not consume
unhandled comments. The next eligible poll can retry them; handled events remain
deduplicated. PR-scoped watchers pass
`prNumber`/`prHeadSha`/`feedbackCount` as workflow inputs; use `number: 0` in
GitHub nodes to consume `prNumber` at runtime.

## Review workflow

Automations → demo **PR review** creates:

```text
Start (input: prNumber)
  ↓
Load PR + changed files (gh)
  ↓
Parallel: Claude Review + Codex Review (finding-block convention)
  ↓
Condition: actionable P0/P1?
  ├─ Yes → post draft note (explicit node, Orchevia marker footer)
  └─ No  → mark checked (echo)
  ↓
End
```

Severity comes from the agents' own `severity:` fields (see Review findings),
never from Orchevia-owned AI. Unchanged revisions are not re-reviewed.

## CodeRabbit-style feedback loop

Treat CodeRabbit as one feedback source over generic comment/check polling
(source heuristic: login/body markers — no engine dependency on the bot):

```text
Create/Update PR
  ↓
Wait for checks/reviews (watcher: feedback)
  ↓
Collect new actionable feedback
  ↓
Condition: actionable?
  ├─ No → Finish
  └─ Yes → AI fix (bounded maxVisits) → Tests → AI review → Commit → Push → wait again
```

Every loop carries: maximum cycles (`maxVisits`), no auto-resolve, commit
safety (staged-only, explicit messages), full visibility in run history,
cancellation, and **no silent force-push** (the adapter has no force path at
all). Automated code changes only ever happen through explicit workflow nodes
you configured — never as a watcher side effect by itself.
