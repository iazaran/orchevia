# Connected workspace

[Orchevia Web](https://orchevia.dev/app) is a free companion to Orchevia
Desktop 1.0.0 and later. Follow a run from your phone or pick up work on
another computer. Keep the original computer awake, online and running
Orchevia. You can still use the desktop offline without an account.

## Pair a computer

The quickest way is a phone. On the computer, open **Settings → General →
Connected devices**, enter a name you are willing to share and select **Connect
this computer**. A QR code appears. Scan it with the camera of the phone. Sign in
with the same Google account and compare the numbers on both screens. Choose
**Yes, they match** on the phone. Then choose on the computer what the phone may do
and select **Confirm pairing**.

Without a camera, choose **Sign in & sync** on Home or in the sidebar to open
**Settings → General → Connected devices**. Choose **Sign in with browser**
and sign in with Google. Back on the computer, enter a
name you are willing to share and select **Connect this computer**. In the
browser, open **Settings → General → Connected devices** and enter the
12-character code. Choose **Request pairing** within five minutes. Back on
desktop, compare the email and the four groups of characters with the website.
Cancel if either differs. Only confirm a request you started.

For an existing connection, choose **Pair browser** on desktop and enter
the code on the website. This keeps your current connection and permissions.
Use **Change paired browser** if you clear site data or switch browsers.
One browser holds the original key for limited controls and shared reports.
Replacing that key ends Full workspace. Use the signed-in browser option
below to keep existing browsers connected.

Before confirming, choose **Sync everything** or **Custom**. Preview the
names, labels and fixed choices. The service can read those fields. Check
them for private information, including on workflows you create later.
You can pair up to five computers. Each keeps its own credential in the key
store of its system: Secret Service on Linux, Keychain on macOS or Credential
Manager on Windows. It makes outbound requests only.

## Use the workspace in a paired browser

In **Connected devices** on the computer, compare the browser identifier and
choose the narrowest access you need. Existing connections keep their permissions.
Pairing alone never gives a browser control of the workspace.

- **Run inputs and options** lets you fill in the usual run form for workflows
  you also allow under **Remote controls**. The paired browser sees input
  definitions and defaults. It can pass arguments to local commands, choose a
  memory and override limits. Only grant this for workflows you trust with
  those choices. Inputs and options travel encrypted.
- **Full workspace** opens your real workspace in the browser: all local
  workflows with their earlier versions, run history, logs, file previews,
  profiles, tools, approvals, schedules and watchers. That includes workflows
  outside limited sharing. You choose for each browser what it may do. Enable
  this only on a trusted browser and service. It requires all four online
  permission categories and a build that supports paired controls.

### Choose what a browser may do

| Level               | What it includes                                                                                           |
| ------------------- | ---------------------------------------------------------------------------------------------------------- |
| **View only**       | Read workflows, runs, results and the files that steps name as a result. Change and start nothing.         |
| **Run and approve** | Also start and cancel runs, approve steps, answer questions and see which files changed. Good for a phone. |
| **Full control**    | Also change workflows, agents, automations and settings. This can run any command with your permissions.   |

You choose a level when you pair or approve a browser. Change it later next to
the browser under **Connected devices**. Making and opening a
[workflow file with examples](./share-a-routine.md) needs **Full control**: the file shows examples, and
adding it makes a workflow. With **Run and approve**, a browser cannot put its own words into a
command: not at the start, not in place of an answer that a check stopped, and not in the note or the changed words of
an approval. The computer checks each request, and the
open page follows with the next one or when you come back to it. **What browsers did here** lists the
changes, runs and approvals of each browser for up to 90 days. It is kept only on
this computer.

### Get alerts on a phone

Open the workspace on the phone and choose **Turn on alerts** on Home, or later in
**Settings**. You then get an alert when a run waits for you or fails, also while the
page is closed. Tap it to open that run. **Send a sample approval** shows how it
works and runs nothing. On an iPhone or iPad, add Orchevia Web to the Home Screen
first and open it from there.

Your computer sends the alerts and encrypts them for that browser, so it must be
awake with Orchevia open. The choices under **Automations → Notifications** decide
which events send one. Alerts wait up to 12 hours for a phone that is offline. They
stop when you turn them off, revoke the browser or pause web access.

### Sign in on another phone or computer

Choose **Allow full workspace** on the computer. Existing grants for one
browser stay that way until you choose **Include other browsers**.
Then sign in on the other device with the same Google account. The page shows a
code and waits. On the computer, open **Connected devices**, compare the code,
choose a level and select **The codes match, approve**. The page then continues by
itself. Orchevia also puts a note in the Inbox when a browser asks.

Approve only a browser that you just opened yourself. If you do not know it,
**Decline** it and check who can sign in to your account, including through your
email. A request that nobody answers disappears after seven days. Browsers that you
used before 1.1.0 keep full control until you change it.
If a session is too old to register a new browser, sign out and sign back in.

**Pause new browsers** keeps current ones working and stops new requests. New
browsers must sign in after access resumes. If the OS key store is locked, unlock it
and let the desktop reconnect automatically. If you close its prompt, the desktop
does not open it again by itself. Choose **Reconnect** or **Sync now** when you are
ready, or grant new access. Local work continues in the meantime. **Revoke browser**
ends that browser’s access and alerts and drops its queued changes. It can ask again
after a new sign-in. If you suspect compromise, revoke
Full workspace, secure your account and review this computer and its credentials.
**Sign out everywhere** in the web app ends every web session of your account, but
approved browsers stay approved.
Up to 32 browsers fit in a grant. To start over, revoke Full workspace and enable
it again.

Full workspace hides the limited controls. Revoking it restores the original
browser's still-valid workflow and input permissions. Temporary access ends
when switching modes. Encrypted report sharing remains independent. Browsers
with Full access already have live access to local run history and results.

In a Full workspace, open **Account & sync** from Home or the sidebar.
Your signed-in account and **Sign out** appear above the computer settings.
When a computer is unreachable, Home shows its last contact. Unfinished
runs keep their last known status in Runs until the computer responds.
The browser cannot confirm approvals or the next scheduled run while
offline. A disconnected browser does not stop local work.
A run started on the computer first asks the service for a newer version of
the workflow. If the service does not answer within a few seconds, the saved
local version runs. It stops only for a version conflict that is already
known. A run started in a browser, also with **Run now** on a schedule, needs
the confirmed latest version.

Open **Account & sync** to select the computer. The browser keeps using that
computer until you change it. Use **Run** to start a workflow without inputs
or open the input form. More workflow actions also offers **Run options**.
The desktop validates and runs each request. Browser downloads save to the
browser machine, including original document bytes up to 20 MiB. Opening a
file or showing its folder on the computer requires confirmation. Typed paths and tool commands refer to the paired computer.
Only the computer itself can change its access grants or install an update.

The browser stores encrypted edits while disconnected. Reopen the same
account and browser to send changes that have not reached the service.
Once delivered to the service, queued edits wait up to seven days for the
computer even if the tab closes. A live action such as Run or Approve
requires a recent connection and expires within 90 seconds. Both devices
need the right date and time, so keep automatic time on. Orchevia names the
clock that is wrong when it can tell. Wait for
**Applied**. If versions conflict, review the saved version before retrying.
Check Runs before repeating an action with an unknown outcome. Revoking
access, pausing sharing or changing the paired browser ends the grant.
Already started work continues until you stop it on the computer.

## Choose what to share with limited access

**Sync everything** covers four categories for existing and future workflows.
Use **Custom** to turn off categories or select particular workflows.

| Category          | Shared information                                                                                                                 |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| Workflow outlines | Workflow and step names, positions, types, supported routes, fixed choices and simple comparisons. Actions appear as placeholders. |
| Run progress      | Name, opaque identifiers, status, timing and numbered steps for new runs. Matching outlines supply step names and colors.          |
| Schedules         | Schedule and workflow names, timing, timezone, enabled status and last and next run times.                                         |
| Appearance        | Theme choice and sidebar layout. The existing account preference wins when pairing another computer.                               |

Changes to a selected local workflow update its outline automatically.
**Connected devices → Change sync permissions** changes this selection.
On the web, choose the computer in **Settings → General → Connected devices**
to pause or resume categories already allowed on that desktop. Online drafts
already shared remain until deleted. Each computer can share up to 24
workflows and 64 schedules. An account holds up to 48 active drafts across all
computers. Delete unneeded online drafts to free space. Long, hidden or unsupported fields may limit an
outline to progress only. Check **Preview sharing** for details. The panel also reports how many
selected schedules exceed the limit or have names that cannot be shared.

All paired computers reconnect automatically. Older pairings keep their
approved scope. If you want broader sharing, choose **Set up automatic sync**
on Home once. No manual refresh is needed. **Preview sharing** follows
future edits by default for the selected permissions. Turn off **Keep
future edits in sync** for a single version. A local edit suspends that
exception. Saving automatic permissions replaces individual workflow grants. Stopped workflows remain excluded. Select a stopped or restored
workflow and choose **Include in automatic sync** to include it again.

**Allow fixed-choice checks for 30 minutes** shares the outline and sends
back a matching end label. This permission is separate from remote controls.
Checks require a valid Start, Condition and End decision tree. For example,
a checklist can ask whether a backup exists and return “Confirm backup first”
when the answer is “No”. A check cannot inspect the backup. The app must be
running and connected. You can cancel a pending request until the computer
claims it. Unknown results require a manual review.

## Follow a run in your browser

Enable workflow outlines and progress before starting a run. Use **Runs**
for progress and **Workflows** for its editable outline. Progress alone
creates a read-only listing and uses numbered steps. Run inputs, files,
error text and intermediate logs remain local. Final reports are optional.
Moving nodes on the canvas preserves step names for a run already in
progress. During continuous automatic sharing, runs from up to 16 earlier
watched versions use numbered steps when anything beyond position changed.
Remote actions only apply within the existing execution grant.

Full workspace uses an encrypted live connection for frequent reads such as
step results. You can still edit and control runs through the existing queue
during a temporary interruption. Live reads retry more slowly until the
connection recovers. Revoking the grant ends both paths.

The desktop normally shares progress about every five seconds. While the
live connection is active, it refreshes summaries about every 15 seconds.
If nothing changed, it only checks in about every ten minutes. It keeps the
usual pace while a workflow allows remote checks or starts, because those need
fresh permission. A change on
the computer is still sent within about 15 seconds, and the service tells
the computer at once about a request, draft or permission from the web.
When the service cannot be reached, the desktop waits longer between
attempts, up to a minute, or five minutes after too many requests.
The browser checks separately, so updates can take a few more seconds. The first
automatic sync can take up to 20 seconds if the desktop was idle. A short run
may first appear as completed. Each sync covers up to 16 runs across selected
workflows, prioritizing active runs and reserving one place for the latest
eligible finish. Older results can fall outside this window. Each run includes
up to 64 step summaries.

Check **Connected devices** for the last successful sync and each workflow's
progress setting. **Progress pending** means the first sync for that version
has yet to finish. **Sync delayed** appears when the desktop could not
confirm for a minute that everything was sent, so the browser may show an
older status. The desktop keeps trying when the network or credential store
becomes available. **Resume sharing** is only needed after an explicit pause.

## Work on another computer

Saving on desktop updates the shared outline. Edits to the online draft
wait for you on desktop, including changes to names and positions. A paired
**Full workspace** edits the desktop directly with the permissions you gave it.
Private commands, profiles, prompts and credentials stay out of shared outlines.

Open **Workflows → Online drafts** or **Connected devices → Online drafts and
version history**. Choose **Review changes** to compare both outlines.

- **Accept changes** updates the current workflow. Matching steps keep their
  local settings. Check routes, approvals and schedules before accepting.
- **Reject changes** leaves the desktop workflow alone and publishes its
  saved outline as the latest online version. If the draft changes while
  you decide, sync and review the new version.
- **Save separate local copy** keeps an independent outline. Set up tools
  and schedules on desktop. The original stays available for review.
  For simultaneous edits, **Keep both and share** publishes a second outline.

**View draft** shows a matching copy or a draft without a linked workflow on
this computer. An unlinked draft can be saved as a new workflow or removed
with **Delete online draft**. Deleting it removes it from the online workspace
for all devices. Local workflows are unaffected.

**Version history** keeps the current outline and up to four earlier ones.
The desktop keeps local settings for its retained versions in the local
database. Disconnecting removes that private history. Restoring publishes a
new version and can restore earlier tool settings, so check your schedules.
On the website use **More workflow actions → Version history** to restore a
shared outline. An open editor follows incoming saves while it has no
unsaved changes. An active run finishes on the version it started with.

**History** in the desktop's workflow editor is separate. It keeps complete
earlier versions in the local database and never adds them to an online outline.
A browser can read them only with **Full workspace**.

### View reports on the website

Turn on **Connected devices → Encrypted reports** on the computer that
runs the workflow. This opt-in also covers recent shared runs. Keep
reports private by pairing a browser only on a computer you trust. In that
browser, select a run under **Runs**. Its **Report** opens automatically.
The website can read the displayed output. Sign out when you finish.

Only successful runs with final output are eligible. The desktop encrypts
each report before sending it. The per-report limit is 48 KB and the shared
batch has a separate size limit. Intermediate logs and error streams remain
local. Stop sharing reports to remove them on the next sync. Previously
downloaded or decrypted copies cannot be recalled.

### Share one report with a link

To show a report to somebody without an account, open the finished run in
**Runs** and choose **Share report link**. The dialog shows the exact text that
will be shared. Check it for private details, choose 1, 7 or 30 days and select
**Create link**. Copy the link and send it yourself.

- Anyone who has the link can read the report, so treat it like the report itself.
  The reader sees the name of the workflow, when the run finished and the text.
  Files, logs and other steps are not included.
- Your computer encrypts the report with a new key for every link. The key is
  only in the link and on your computer. Orchevia stores the encrypted report and
  its end date.
- **Delete** ends a link early. You find the links of a run in the same dialog and
  all links in Settings under **Report links**, below Connected devices. A reader may
  have kept a copy.
- An account can have 20 active links. A report can have up to about 149,000
  characters, less with many accents or emoji. Save a longer one as a file.
- The link stays the same report. Create another link after a new run.
- The computer has to be connected to create or delete a link. It can be off while
  others read. Disconnecting the computer deletes its links. When the service does
  not answer then, Orchevia tells it again later and an Inbox entry says so.

### Transfer your setup

For runnable configuration, use **Transfer setup to another computer**.
Select workflows and choose **Create encrypted copy**. These point-in-time
copies contain commands, prompts, defaults and paths as entered. Remove
embedded credentials before creating one. Keep the recovery key private.
On another paired desktop enter that key and choose **Restore setup**.
The service stores encrypted data. A lost key cannot be recovered.

Restore creates independent workflows, the portable AI profiles these
workflows use and paused, untrusted schedules. Custom CLI steps need a
new local profile binding before they can run. Check local paths and command arguments. Reconnect tools,
review profile permissions and re-enter schedule inputs. Do not enable the
same schedule on two computers unless both should run it. History, app
credentials and permission grants are excluded. Delete old copies in web
Settings. An account can hold five encrypted copies of up to 720 KB each.

## Manage work from a browser

Select the owning computer in web Settings. **Automations** shows its actual
schedules separately from draft proposals. Keep the computer awake and Orchevia running. When the service allows
remote runs, select individual workflows during pairing or under **Connected
devices → Remote controls** on desktop. Choose only workflows you trust.
The paired browser can start them with their saved defaults and incur costs.
Use **Run** on the website. There is no second confirmation or key to paste.

Permission remains until you clear that workflow, stop sharing its outline
or progress, disconnect or change what it executes. Restarting or reconnecting
keeps the selection. Step labels and layout can change. Changes to executable
settings, routes or approvals need new desktop permission. Run waits for
the latest saved version to sync. Resolve conflicts on desktop. To provide
inputs in the browser, also allow **Run inputs and options**.

**Temporary actions** is independent. Choose workflows separately to let the
browser cancel runs, decide standard approvals and manage shared schedules,
including **Run now** with saved inputs. This access ends after 12 hours or
sooner on restart, pause or changes to sync permissions. Questions, budget
decisions and watcher setup still require desktop access. If a request has
an unknown outcome, check the computer before trying again.

## Stop sharing

**Pause sharing** stops the connection, checks and temporary actions.
Web starts are suspended until you resume. An upload
already in flight may arrive. Resuming can send progress for recent runs
started during the pause. **Stop sharing** removes one workflow's
permissions. **Disconnect** forgets the pairing and cached drafts locally.
The computer keeps opaque draft identifiers and revision numbers to prevent
duplicates when sharing again with the same account and service. These carry no access.
When offline, Orchevia tells the service later while the app is open. To end it
at once, also remove the computer on the website. A disconnected
computer needs a new pairing. Previously shared drafts remain online until
you remove them or delete your account. Saved local workflows remain yours.

## Developer checks

Official installers use `https://orchevia.dev`. Source builds have no service
address unless you configure one. A test pairing belongs to its original service.
Disconnect it before switching to an official build and pair again.

The mock backend in `pnpm dev` simulates the pairing flow locally. The
native build reads `ORCHEVIA_WORKSPACE_ORIGIN` at compile time. Use an
exact HTTPS origin with no trailing slash. Only debug builds also accept
`http://127.0.0.1:8787` for a disposable local fixture. Do not point tests
at a real account. The optional round-trip test requires a fresh loopback
fixture, bypasses the vault and uses an in-memory desktop database. It checks
that a running step and its final state reach the browser workspace under
the same run identifier without executing a workflow.

```sh
ORCHEVIA_WORKSPACE_ORIGIN=http://127.0.0.1:8787 cargo test -p orchevia local_workspace_round_trip -- --ignored
```

The ignored Linux test `isolated_vault_and_workflow` also exercises Secret
Service, retry, approval after reopening the local database, progress-only
cancellation and revocation. Use a disposable home, a private D-Bus session
with a fresh unlocked keyring and a clean loopback fixture. It requires the
same debug origin and `ORCHEVIA_TEST_VAULT=isolated`. Never run it against
a personal keyring.
