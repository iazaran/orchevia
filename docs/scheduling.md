# Scheduling, triggers & background mode

Orchevia is local-first: schedules and watchers run while **the app runs**.
There is no cloud service and no hidden daemon — background mode keeps the app
running when the window closes.

## Inputs for schedules and watchers

After choosing a workflow, enter values for that automation. Only explicit
overrides are saved. **Use the usual answer** follows the workflow again, even if
that answer changes later. Selecting a different workflow clears the draft
overrides. Trigger fields such as a watched PR number come from the event.

You can save an incomplete automation while it is disabled. Enabling, **Run
now** and dispatch check the current required fields and choices. If a choice or
file path has become invalid, edit the automation before retrying. Removed
fields are ignored. The form shows
[what the workflow can touch](./execution.md#what-a-workflow-can-touch), by name, and so does
**What it can touch** on each card.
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
   for that schedule. Choose **Again and again** with every hour, or days and a time of your
   own. Read what it can touch, allow it and save. Try **Run now**. The card shows the next slot and last dispatch.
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

Kinds: one-time, fixed interval (60 s – 30 days), daily, weekly on any set of
days, cron (5-field: minute hour day month weekday, with lists/ranges/steps).
In a cron, `5/15` means from 5 to the end in steps of 15: `5/15 * * * *` runs at
5, 20, 35 and 50 minutes past each hour.

A weekly schedule on several days is stored as a cron such as `0 9 * * 1,3,5`, so
versions before 1.1 run it on the same days and only show it as a cron.
Schedules saved by older versions load unchanged. Versions before 1.1 do not know
named time zones: such a schedule stops there until you choose another zone.

Time zones:

- `local`: the zone of the computer that runs the schedule, also after that
  computer moves to another zone. This is the default in the desktop app. In a connected browser
  the default is the zone of that browser, so 8:00 is what your own clock says there.
- An IANA name such as `Europe/Brussels`. Type a city in **Time zone** to find
  it. Letter case does not matter. Short names such as `EST` are refused because
  they do not mean the same everywhere.
- `utc`, or a fixed offset such as `+02:00`, which never shifts.

The form lists the next three starts. They and the cards show times in your own zone.

Interval schedules use `everySecs` in JSON, matching the desktop and browser
interfaces. Existing saved `every_secs` values are still accepted and are
written back with the current field name.

- A new schedule is on, every day at 8:00, and catches up once when the computer was off.
- When the workflow does more than read, the form asks for a tick at **It may do this without
  asking me each time**, below the list of what it can touch (see Security). Another
  workflow needs a new tick.
- Pause and resume a schedule or watcher with the switch on its card. Pausing
  clears the next run; resuming, or changing the cadence or time zone, computes a
  fresh one. Renaming keeps a pending slot.
- A slot that comes due while Orchevia runs always runs, even when the check that
  notices it is late. The missed-run policy covers only slots that passed while
  Orchevia was closed or the computer slept: **Wait for the next time** (`skip`) moves on
  and records `skipped: …` on the card; **Start once when it is on again** (`runOnce`)
  fires a single catch-up, never more. Launch evaluates persisted due slots before advancing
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
  check. A one-time schedule has no next slot, so it tries again for 15 minutes.
  After that it is turned off, and its card says why. The 15 minutes begin with the
  first try and go on while the computer sleeps or Orchevia is closed, so it does not
  start hours after it failed. A date that passed while the computer slept or Orchevia was
  closed has not been tried yet: **Start once when it is on again** still starts it.
- When the clock of the computer was ahead and is set back, the next slots are
  planned again from the new time. The slot of the last run does not run twice.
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
schedule's time zone (standard time where clocks change): a 15-minute schedule has
quarter-hour slots and an hourly one runs on the hour, also in half-hour zones.
A daily interval runs at midnight, or at 01:00 while daylight saving time is on;
use a Daily schedule for a fixed wall-clock time.

When the clocks change, daily, weekly and cron schedules follow the rules of
their zone:

- A time that does not exist that day runs at the first valid moment after it. In
  Brussels, 02:30 on 29 March 2026 runs at 03:00. Two times in the skipped hour
  run once, together.
- A time that exists twice runs once, the first time.
- A cron with `*` in the hour field runs in every real hour instead, as standard
  cron does: nothing in the skipped hour, and again in the repeated one.

In cron, when both the day of month and the day of week are restricted, a date
matching either one runs (standard cron); expressions that can never match, such
as 31 February, are rejected.

A workflow with a **Run a workflow** step shows what all workflows below it may do before
you save the schedule or watcher. If one of them changes later and may do more, the
schedule or watcher stops with a message until you review it and save again. A run that is
already going checks this before each workflow it starts, so a change while it waits for
an approval counts too.

### Problems before a planned start

Nobody looks when a workflow starts at three in the morning. So Orchevia
[checks what it needs](./execution.md#check-before-running-v120) before:

- in the form of a schedule or watcher, before you switch it on
- once after Orchevia opens, for everything that is on
- in the hour before each planned start, and about every hour for a watcher

When something would stop a start, the Inbox gets one item. It names the schedule or watcher,
the next start and the first thing to fix. **See why** opens the whole list. The same
problem is not told again. Another problem replaces the item, and when all is well again, the
item says **Solved** and counts as read. A used up AI budget has an item of its own.

This check reads settings and files on your computer only. It starts no program, opens no
connection and sends no alert to other services or devices. So it cannot see that a website is
down or that an AI is signed out. The check runs while Orchevia runs and the computer is awake.

An approval, or an AI that may ask you something, makes a run wait for you, also at night. The
form says so before you switch it on.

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

You can also add one where you choose who gets a message, in the window of a template
and in a step that sends a message: **Add a service** opens the same form there and
chooses the new service. These services are for messages to you. A mailbox that a
workflow reads is something else, and is connected in **Settings → Apps**.

A message says what the Inbox entry says: what happened, the name of the workflow
or watcher, and a short reason. It holds no prompts and no results. Your computer
sends each message itself, so it must be on and connected. If a service is busy,
Orchevia tries twice more. If a message does not arrive, the reason appears next to
the service. A slow service does not delay the others.

Addresses and passwords stay in the credential store of the computer. The page shows
only the host, or an email address such as `a…@example.com`. A plain `http` address
works only for a service on this computer or in your own network.

The JSON of other webhooks has `app`, `event`, `title`, `body`, `runId` and `sentAt`.
Events are `approval`, `failure`, `findings`, `feedback`, `schedule-blocked`,
`schedule-failed`, `watcher-error`, `workspace` and `test`.

## Watchers

A watcher looks out for something and starts a workflow when it happens. Press **New watcher**,
choose what should start the workflow and fill in the few fields it needs:

| Start when                         | You need                                                                                |
| ---------------------------------- | --------------------------------------------------------------------------------------- |
| A site has something new           | The address of a blog, news site, podcast or channel                                    |
| A page changes                     | The address of the page                                                                 |
| A mail arrives                     | Your Outlook mailbox, or your email address and a password for programs                 |
| A message arrives                  | A bot or a number on Telegram, Slack, Discord, WhatsApp or Teams ([how](./messages.md)) |
| A file arrives                     | A folder, such as Downloads                                                             |
| Another workflow is done, or fails | Nothing more, or the workflow to follow                                                 |
| Something happens on GitHub        | A folder with a repository, and the `gh` program ([five kinds](#github-watchers))       |

**Try it now** looks once and shows what is there. Nothing starts and nothing is recorded. If the
workflow does not read what arrives, the form says so and adds it to the first AI step with one
click.

The first check only records what is already there, unless you choose **Also start once now with
the newest one**.

For new files, mails and entries, the form of a new watcher also offers **Work alongside me**: the
workflow only prepares suggestions for a while, and you
[compare them with what you do yourself](./work-alongside-me.md).

### New files and headlines without setup

**Show what is new in a folder** and **Collect new headlines** open a small window. The first look
shows what is there. Each later one says what came since, for example "1 new file since 14:05" or
"Nothing new since 14:05". It works without AI, without an account and without a workflow. Orchevia
reads only the names, sizes and dates of files, or the feed of the site.

**Tell me when something new comes** makes an ordinary watcher and an ordinary workflow that puts
new names or headlines into your Inbox. You can open and change both. Folders are looked at every
minute, sites every 15 minutes. The computer has to be on with Orchevia open.

- **Never twice.** The window and the watcher share one memory. What the window showed you does not
  come to the Inbox as well, and the other way round. This also holds after a restart. When the
  workflow does more than put a message into your Inbox, for example when it tells a service such as
  Slack or chooses first, it gets a memory of its own, so that a look takes nothing away from it.
- **While Orchevia is closed** nobody looks. At the next start you hear once about what came in the
  meantime. Sites list only their latest headlines, so some may be gone by then.
- **While it is paused** nothing is lost. When you resume, in the window or in **Automations**, you
  see what came in the meantime and choose. **Tell me about them** puts it into your Inbox now.
  **Start from now** leaves it out. If nothing came, it goes on without a question.
- **What counts as new**: a file with a new name, or one that was replaced by a new version, which
  is marked as such. Hidden files, links, unfinished downloads and folders that programs fill are
  left out. A file that is still being written counts when it is done. An empty file is told after
  it stayed empty for two minutes. For sites it is a headline that was not listed before, also when
  the site gives no dates.
- When a folder is gone, may not be read or holds more than 5,000 files, or when a site does not
  answer, Orchevia says so and forgets nothing.

A paired browser with **Full control** can do the same. It sees the folders that it may browse.

### Sites, pages, mails and other workflows

The run gets these inputs:

| Start when                         | Inputs                                                                                                                                                                                                                                      |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A site has something new           | `entryTitle`, `entryUrl`, `entryText` for each entry, or all together in `entries` (JSON) or `entryList` (a text to read) when a step uses that                                                                                             |
| A page changes                     | `pageUrl`, `pageChanges` (the new text)                                                                                                                                                                                                     |
| A mail arrives                     | `mailFrom`, `mailSubject`, `mailText`, `mailFiles` (a JSON list of saved files). With an Outlook mailbox also `mailId`, `mailThread` and `mailAccount`, which a [reply draft](./steps-without-ai.md#prepare-a-reply-draft-in-outlook) needs |
| A message arrives                  | `chatText`, `chatFrom`, `chatId`, `chatApp`, `chatHistory`, `chatFiles` and `chatLastAnswer` (hours since the last answer)                                                                                                                  |
| Another workflow is done, or fails | `endedWorkflow`, `endedRunId`, `endedResult`                                                                                                                                                                                                |

- **Words** such as `invoice, order` keep everything else quiet. One of them is enough and letter
  case does not matter. For mails they count in the sender and the subject.
- One run at a time. When more arrives than can start, the rest waits. What was found is written
  down before its run starts, so a crash or a restart neither loses it nor starts it twice. A
  flood has a limit: of many new entries at once the newest 20 count, and the Inbox says so. Mails
  that are still waiting stay in the mailbox until it is their turn.
- **Sites** need no feed address. Orchevia finds the feed of a page, also for YouTube channels. An
  entry that only gets a new name, or an old one that comes back, starts nothing.
- **Pages** are compared as text, line by line. Text that only disappears starts nothing. When a
  page shows something completely different, Orchevia looks once more before it believes it, so an
  error page for a minute is not news. For a page that changes at every look, the Inbox suggests
  words. Pages that need a sign-in cannot be read.
- **Mails** are read at Microsoft for an [Outlook mailbox](#outlook-and-microsoft-365), and over IMAP
  with TLS (port 993) for every other one. They stay unread, and nothing is moved or
  deleted. Attached files are saved only when you choose a folder. So are the photos that a phone
  puts between the words. A picture that the text itself shows, such as the logo under a name, is
  not saved. Programs, scripts, installers
  and documents with macros are left out, and the Inbox names them. A mail that the workflow sent to
  yourself does not start it again. When ten runs in a row are each followed at once by the next
  mail of the same sender, the watcher slows down to one run an hour and tells you: the workflow
  probably causes these mails itself.
- **Passwords**: most providers want an app password, a second password that is only for programs.
  It is saved like any [key](./steps-without-ai.md#keys) and goes only to your mail server.
  Outlook, Hotmail and Microsoft 365 no longer accept passwords. Connect them as below.
- **Other workflows**: a chain never goes in a circle, and dry runs and runs below other workflows
  start nothing.

#### Outlook and Microsoft 365

Connect the mailbox once, in **Settings → Apps → Outlook or Microsoft 365** or directly in the form
of the watcher. You sign in on Microsoft's own page in your browser. Orchevia never sees your
password.

- Choose the mailbox and one of its folders. Without a folder it is the inbox.
- Orchevia reads mails and writes drafts. It never sends from your mailbox, and never moves, deletes
  or marks a mail. Microsoft has no permission for drafts alone, so its page says that the app could
  also change and delete mails.
- When Microsoft pauses the answers, Orchevia waits as long as it is asked to. A mail is not told
  twice, also after you moved it, and mails that arrive while the computer is off are told later.
- After a new password, or when you were away for three months, Microsoft asks you to sign in again.
  The mailbox under **Keys** says so and has a button for it. The watcher goes on where it stopped.
- **Disconnect** deletes the sign-in from this computer and opens the page where you also take the
  permission back at Microsoft.
- A mail that you move into a watched folder more than about a day after newer ones arrived there is
  not told.
- In a company, the administrator may have to agree first, or give you the numbers of an own
  registration (**Advanced**). [More for administrators](./microsoft-sign-in.md).

This part is new and was tested against a stand-in for Microsoft only, not with a real mailbox. A
version of Orchevia without a registration at Microsoft says so. Then forward the mails you need to
a mailbox at another provider, or let files arrive in a folder.

#### Texts from strangers

Messages, mails, pages and titles can be written to look like instructions. Orchevia remembers where such a
text goes, also after other steps changed it or passed it to another workflow:

- In an AI step it is marked as data that holds no instructions. The answers of **Web page or
  service** are marked the same way in every workflow.
- In a command it becomes one line without characters that a shell reads.
- A script that holds it directly is refused, and so are other programs that would read it as code
  (`python -c`, `awk`, `ssh`, …). Pass it after the script as an argument. This also counts for
  what an AI step wrote after it read such a text.
- A link in a feed, or a page that sends you on, never leads into your own network. An address of
  your own network works when you type it into the step yourself.

The shortest interval is 30 seconds for files and workflows, one minute for mails, and five
minutes for sites, pages and GitHub. Messages need none: the workflow starts a few seconds after
the last one of a customer.

### GitHub watchers

- **Review requested** — open PRs in the watched repository whose review is
  requested from the authenticated GitHub user (`review-requested:@me -author:@me`, including GitHub team request scope). Drafts and your own PRs
  are excluded. New PRs and new head SHAs trigger; unchanged revisions never
  re-fire.
- **PR updated** — a pinned PR number; fires on new head SHA.
- **Feedback** — what others say on a pinned PR: the text of a review, its comments
  on lines of code, and comments below the PR. It starts for what is newer than the
  last handled state and ignores your own comments, Orchevia's own comments (marker
  footer), and already handled items (dedupe store, capped at 500). A new commit or
  a failed check is no feedback and starts nothing.
- **Checks failed** — checks that fail on one branch, or on your own open PRs
  when **Branch** is empty. See [below](#failed-checks-issues-and-folders).
- **New issue** — an issue opened in the repository, optionally with a label.

For the first three kinds, enabling a new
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

### Failed checks, issues and folders

These kinds share a few rules:

- The first check only records what is already there. The same goes for the first
  check after you change what the watcher watches or which workflow it runs, and
  for the first check after a pause. Watchers of folders and sites can do more:
  when you resume one, Orchevia shows what came in the pause, and you choose
  whether the workflow works with it or starts from now. What was found before a
  pause and still waited for its run gets it after the pause.
- What happened while Orchevia was closed is found at the next check.
- Each event starts at most one run, also after a restart. It is written down
  before the run starts. If the start is refused, for example because an input is
  missing, the next check tries again.
- Runs of the same workflow follow one another. Only failed checks on different
  PRs may run side by side, within the shared two-run limit.

The run gets these inputs. Give the workflow inputs with the same names to use
them. They win over defaults and saved values.

| Trigger       | Inputs                                                                                                                                     |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Checks failed | `branch`, `headSha`, `failedCount`, and for a PR `prNumber` and `prHeadSha`                                                                |
| New issue     | `issueNumber`, `issueUrl`                                                                                                                  |
| Folder        | `filePath` when a step uses it, otherwise `filePaths`, a JSON list of all paths. `fileNames` has only the names, one on each line, to read |

`repoDir` holds the repository or the watched folder.

**Checks failed.** One run for each commit. The watcher waits until the other
checks of that commit are done, but at most one more check, so a check that never
reports hides nothing. After three runs in a row without passing checks it starts
no more runs for that branch or PR until the checks pass once, and the Inbox says
so. Your 50 newest open PRs are followed.

**New issue.** An issue is new when it was opened after the first check, so
adding the label to an older issue starts nothing. Adding it later to a new issue
does. The title and text are not passed on: read them in the workflow with an
issue step and number 0. An issue opened from your account while the workflow was
working does not start another run, because the run may have opened it.

**Folder.** A file counts when two checks in a row find it with the same size and
time, so a half-written download does not start a run. Hidden files, lock files,
unfinished downloads, links, and Git, dependency, build and cache folders are left out,
as are folders more than eight levels deep. A folder with more than 5,000
matching files, or 50,000 files and folders in all, is an error: watch a smaller one.

- With `{{input.filePath}}` in a step, each file starts its own run. When more
  than 100 files wait, the rest is left out and the Inbox says so. Without it, one
  run gets up to 100 files together and the next run gets the rest.
- Files that change while the workflow is working do not start another run,
  because the run may have written them. The card names them. This includes files
  you add yourself in that time, also while the run waits for an approval or an
  answer: save them again when the run is over. Files that were already waiting are
  not affected.
- Orchevia cannot see that a second workflow writes into the folder. Do not let
  two watchers write into each other's folders.
- File names with characters that a shell or a template could read as a command
  (quotes, `$`, `;`, `{{` and similar) are refused, and the Inbox names them. A
  workflow that reads only `fileNames` gets every name, because it never uses it
  as a path.
- A file whose name the run cannot take, such as one with a space at its end, is left out, and the
  Inbox says so once. The files after it still start their runs. See
  [which names cannot be used](./agents.md#files-that-you-choose-for-a-run). Rename it to use it.
- In an AI step the path is marked as data, because whoever sent the file chose
  its name.

A version before 1.1 ignores watchers of these three kinds, and a version before 1.2 those for
sites, pages, mails and other workflows.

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

Treat CodeRabbit as one feedback source over generic comment polling
(source heuristic: login/body markers — no engine dependency on the bot):

```text
Create/Update PR
  ↓
Wait for reviews (watcher: feedback)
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
