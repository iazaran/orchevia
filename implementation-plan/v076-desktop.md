# Desktop 0.7.6

## Dialogs and Settings

- Mount the shared dialog backdrop on the document body, as we do for notices.
  A view can animate or scroll without clipping the backdrop.
- Use a padded, scrollable body between the title and footer. Keep validation
  next to the actions. Preserve the generator request during proposal review,
  and let the command palette scroll its result list separately.
- Give all Settings sections the same space above and below their heading.
- Build missing roles independently for each chosen provider, including
  presets. Compare exact names and model settings before saving. Keep tool
  limitations visible separately from the role list.
- Reuse the existing role labels for names and show matching profiles first.
  Preserve saved profile IDs, names, explicit choices and workflow bindings.
  Use GPT-6.3 Astra for new Codex helpers and keep the model field editable.

## Verification

Use the [desktop smoke tests](../docs/smoke-tests.md) in both themes.
Check scroll boundaries, focus return, confirmations over an editor and long
titles at the minimum window size. Verify that keyboard navigation reaches
the last field and the actions while the underlying page stays still.
