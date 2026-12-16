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
- Changes to a shared local workflow require a fresh preview. A conflicting
  web change stays separate. Automatic activation, approval, remote pause of
  normal runs and hosted execution are outside this preview.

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
