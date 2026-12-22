# Orchevia desktop 1.0.x

- For 1.1.0, use an installed package, not `pnpm dev`: the browser preview has
  no content policy, which is how the update check broke unnoticed. Open
  Settings → General → Updates, choose Check now and expect an answer.
- The live socket opens with `?idle=1`. A relay that supports it answers
  `idle:<seconds>` (used between 60 and 900), sends `wake` for new mail and
  `sync` for other changes on the web. The desktop then sends `ping` every 30
  seconds, expects `pong` within 30 more, and contacts the relay only for a
  hint, a change of its own or once per period. Older relays ignore the query
  and keep the 1.0.2 pace. Check a paired computer with Full workspace: leave
  it unchanged for 15 minutes, expect **Connected**, then rename a workflow on
  each side and start a run from the browser. Turn off the network and expect
  the browser to show the computer as offline within about a minute.
- Lock the login keyring, start the app and close the password prompt. It must
  not come back by itself. Choose Reconnect and unlock it. On macOS, also try
  Deny. A dismissed prompt was checked on Linux with a fake Secret Service;
  the macOS status codes (-128 and -25293) still need a real Mac.
- In a virtual machine, set the clock ten minutes back and pair it. Expect a
  message with the difference instead of "Invalid pairing code." Then correct
  the clock and expect the warning in Connected devices to go away.
- Turn off the network and run a synced workflow from the desktop. It must
  start within a few seconds. Repeat after disconnecting the computer on the web.
- Preview a PDF from a run in the installed app on Linux and macOS. The policy
  allows embedded documents from `blob:` only. WebKitGTK was checked with this
  policy; the macOS webview was not.
- For 1.1.0, start with a slow or offline `gh`: the workspace must open at once
  and Settings → Tools fill in later. Edit one workflow in two windows or in a
  paired browser: the second save offers both versions, and the copy keeps the
  edits. A Codex step must survive a short network loss.
- For 1.0.2, check a 40+ step workflow at phone, tablet and desktop widths.
  Jump to a late step, edit its details, return to the graph, fit the full
  workflow and refocus. Check that read-only snapshots stay read-only and
  the saved wide viewport survives resizing. Check both themes.

- Keep local use account-free. Tag builds use https://orchevia.dev. Pairing
  requires consent and a working OS credential store. Check Connected devices
  at narrow and wide widths, in dark and light themes.
- Confirm that only encrypted read requests use the live channel. Check
  concurrent browsers, revoked sessions, locks, reattachment, large results,
  delayed replies, relay outages and durable offline edits.
- In a paired browser, test loss of the computer mid-run and at approval.
  Reopen the offline workspace. Confirm history remains, live badges and
  next slots disappear, and account controls stay reachable. Reconnect and
  check the run list, selected steps and schedules recover independently.
- Show running and paused work by name, keep the selected run stable as it
  finishes, and use previews to distinguish recently edited workflows.
- Check that the Runs divider stays between history and details as they
  scroll, both side by side and stacked on a phone.
- Check that prompts opened immediately on startup appear above setup and
  still require a choice. Cancelling must leave the original dialog open.
- Compare node colors on the canvas, run cards, Activity and Timing in both
  themes. Check retries and unknown steps. Keep status text independent of
  the node color and the LIVE indicator still when reduced motion is on.
- Exercise pairing against a disposable local relay. Check workflow updates,
  completed runs, revocation and reconnect behavior without using personal data.
- Exercise two paired computers, an encrypted restore and an expired control
  key. Verify new run names with mixed sharing. Keep success alerts silent.
- Before tagging, follow the [release checklist](../docs/hardening.md) and
  [smoke tests](../docs/smoke-tests.md). Check both Linux installers and the
  two macOS architectures. Preserve the signed apt repository on Pages.
