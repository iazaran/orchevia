# Connected workspace preview

Orchevia works offline without an account. Standard builds do not have a
workspace address and never contact a workspace service. This preview is
for testing in a build configured by its maintainer.

## Pair a computer

In **Settings → General → Connected devices**, select **Connect this computer**.
Give it a name you are willing to share. Open your trusted workspace in a
browser and enter the 12-character code in Settings. The code expires in five
minutes. Compare the account shown on your computer with the one you used.
Only confirm if you initiated this pairing and recognize the account.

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

Progress covers up to 16 runs started after sharing this version. A workflow
with custom routes or unsupported outline fields can still share progress if
its name is safe to send.

Checks require a valid Start, Condition and End decision tree. For example,
a checklist can ask whether a backup exists and return “Confirm backup first”
when the answer is “No”. A check cannot inspect the backup. The app must be
running and connected. You can cancel a pending request until the computer
claims it. Unknown results require a manual review.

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
already in flight may arrive. **Stop sharing** removes one workflow's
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
fixture, bypasses the vault and uses an in-memory desktop database.

```sh
ORCHEVIA_WORKSPACE_ORIGIN=http://127.0.0.1:8787 cargo test -p orchevia local_workspace_round_trip -- --ignored
```
