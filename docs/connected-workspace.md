# Connected workspace preview

Orchevia works offline without an account. Standard builds do not have a
workspace address and never contact a workspace service. This preview is
for testing in a build configured by its maintainer.

## Pair a computer

In **Settings → General → Connected devices**, choose **Open workspace in
browser** to sign in with your invited account. Back on the computer, enter a
name you are willing to share and select **Connect this computer**. In the
browser, open **Settings → General → Connected devices** and enter the
12-character code. The code expires in five minutes. Back on the computer,
choose **Check pairing**, compare the reported account with the one you used,
and confirm only if you started the pairing and recognize the account.

The desktop initiates outbound requests. It opens no listening port. An
unlocked Linux Secret Service or macOS Keychain is required. Restarting
Orchevia leaves sharing paused. Choose **Resume sharing** to reconnect.

## Choose what to share

Start with one workflow. Use **Preview sharing** and review the actual fields,
including all names, labels and choices. Remove private text before continuing.
Secrets can look like ordinary text and cannot always be detected.

| Permission          | What leaves the computer                                                                                                                  |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Progress            | Workflow name, opaque run identifier, status, times and numbered step summaries. Logs, output and error text stay local.                  |
| Draft editing       | Workflow name, step names, kinds, layout, supported connections, fixed choices and simple matching rules. Actions appear as placeholders. |
| Fixed-choice checks | The outline plus the selected end label for each accepted set of choices. The permission expires after 30 minutes.                        |

Checks require a valid Start, Condition and End decision tree. For example,
a checklist can ask whether a backup exists and return “Confirm backup first”
when the answer is “No”. A check cannot inspect the backup. The app must be
running and connected. You can cancel a pending request until the computer
claims it. Unknown results require a manual review.

## Follow a run in your browser

1. Pair this computer with the account you use in the browser. Pairing alone
   leaves progress off.
2. Under **Share from this computer**, select a workflow and choose
   **Preview sharing**. Check **Share progress for new runs** and choose
   **Share this version**. You can share progress alone even if the outline
   is unsupported, as long as the workflow name is safe to send.
3. Start a new run on this computer. Keep Orchevia open and connected. The
   browser shows numbered steps as the run progresses and its final status.
   Only runs that start after you share this version appear. Local edits
   suspend sharing until you preview and share the updated version. The browser
   may keep the last status until the next sync. Runs from an earlier version
   stop updating. Renewing uninterrupted progress sharing for the same version
   keeps a run in progress visible.

The desktop syncs about every five seconds while sharing progress. The
browser checks separately, so updates can take a few more seconds. The first
automatic sync can take up to 20 seconds if the desktop was idle. A short run
may first appear as completed. Each sync covers up to 16 runs across selected
workflows, prioritizing active runs and reserving one place for the latest
eligible finish. Older results can fall outside this window. Each run includes
up to 64 step summaries.

Check **Connected devices** for the last successful sync and each workflow's
progress setting. **Progress pending** means the first sync for that version
has yet to finish. After a minute without a fresh sync, **Sync delayed** warns
that the browser may show an older status. Check the connection and choose
**Sync now**. If sharing is paused, choose **Resume sharing**.

## Work on both copies

The computer sends the previewed version and checks periodically for changes.
You can edit an online draft while the computer sleeps. On reconnect, open the
draft under **Online drafts**. Compare both outlines and save a separate local
copy. Edits never replace an existing workflow or turn on a schedule. Review
each step and configure local actions before running the copy. If both sides
changed, keep both versions. Review and share local changes again before they
can leave the computer.

## Stop sharing

**Pause sharing** stops the local connection and disarms checks. An upload
already in flight may arrive. Resuming can send progress for recent runs
started during the pause. **Stop sharing** removes one workflow's
permissions. **Disconnect** forgets the pairing and cached drafts locally.
When offline, also revoke the computer in the browser. A disconnected
computer needs a new pairing. Previously shared drafts remain online until
you remove them or delete your account. Saved local workflows remain yours.

## Developer checks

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
