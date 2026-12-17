# Orchevia desktop 1.0.0

- Keep the standard build account-free. Pairing requires an explicitly configured
  build, user consent and a working OS credential store.
- Show running and paused work by name, keep the selected run stable as it
  finishes, and use previews to distinguish recently edited workflows.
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
