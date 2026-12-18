# Connected desktop preview

Use the existing Backend interface, native commands and local mock. Keep the
optional connection offline by default. The standalone app, existing SQLite
workflows and current workflow schema continue to work without pairing.

- The native session owns the vault credential, short pairing offer, network
  requests and session generation. Dropping the session invalidates pending
  check challenges. The native connector opens the configured sign-in page in
  the system browser. The pairing code stays out of the URL.
- Progress and checks use the existing five-second poll. The desktop reads
  status and time metadata for watched workflows, prioritizing active runs
  and looking back over the latest 32 finishes. Each snapshot must match
  the consented version and start within its sharing window. Sync sends up
  to 16 runs with 64 numbered step summaries each. Settings flags syncs
  older than a minute and distinguishes enabled, paused and suspended access.
- The core projects a bounded outline. Review uses text and JSON in the shared
  modal. Saving inserts a fresh workflow with no execution bindings. The
  editor remains the only place to bind local actions.
- Each check revalidates the local definition and permission inside a SQLite
  transaction. A separate evaluator accepts only fixed alternatives and
  returns a terminal label. No generic workflow execution is exposed. Check
  receipts are unique by request and challenge and limited to six per minute.
- All confirmed computers reconnect unless paused or revoked. Keep older
  permissions intact and offer the automatic categories once on Home.
  Individual grants follow edits by default with a single-version choice.
  A restart keeps explicit per-workflow start choices and drops temporary
  checks and management grants. Conflicting drafts stay separate.
  Test mixed grants, revocation,
  duplicate names, stale commands, lost responses and setup restore across devices.
- During pairing, compare the browser and desktop verification values.
  Store only the comparison tag, report salt and selected start permissions
  in workspace state. A replacement browser must be approved on desktop.
  Existing connections keep sync access without browser authorization.
- Remote actions require both the service gate and a local version grant.
  Check the signed target, expiry, one-use challenge and current desktop state
  before invoking the existing engine or scheduler. The service runs no tools.

Before enabling a service in releases, verify secure storage, pairing,
revocation and restart on Linux and macOS. Test a real workflow, a sleeping
computer, conflicting changes, interrupted responses and a lost device.
Check keyboard navigation, zoom, overlay scrollbars and classic scrollbars.
See the [user guide](../docs/connected-workspace.md) and
[security notes](../docs/security.md).

## Desktop and browser run visibility

Home and Workflows use the existing merged recent and active runs. Show running
work first, then paused work. Within each group, including finished runs,
show the most recently started run. Match on
the desktop workflow ID even when names coincide. The shortcut and Search
open a run by ID using the existing navigation action. Verify one run, two
simultaneous runs of the same workflow, an older run outside recent history,
and the transition to a completed state. No additional polling or sharing
permissions are required.

## Full workspace across browsers

- Keep v1 pairing for limited permissions and existing single-browser grants.
  New Full grants use a separate accountAccess identifier and vault roster.
  A missing roster cannot fall back to a v1 command channel.
- Keep the same manifest, command dispatch, expiry, conflict checks and
  encrypted queues. Exercise a second browser and mobile viewport alongside
  the original. Verify the correct desktop handles setup probes and results.
- Compare all seven Settings tabs after opening device management. Check
  incoming profile changes, narrow layouts, early run selection, delayed
  snapshots, empty results, reconnect and individual and whole-grant revoke.
