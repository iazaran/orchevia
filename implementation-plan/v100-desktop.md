# Orchevia desktop 1.0.0

- Keep the standard build account-free. Pairing requires an explicitly configured
  build, user consent and a working OS credential store.
- Show running and paused work by name, keep the selected run stable as it
  finishes, and use previews to distinguish recently edited workflows.
- Exercise pairing against a disposable local relay. Check workflow updates,
  completed runs, revocation and reconnect behavior without using personal data.
- Before tagging, follow the [release checklist](../docs/hardening.md) and
  [smoke tests](../docs/smoke-tests.md). Check both Linux installers and the
  two macOS architectures. Preserve the signed apt repository on Pages.
