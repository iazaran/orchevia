# Desktop 0.8.0

## AI profiles

- Compare distinct built-in executables using their version and headless
  entry point. Keep explicit paths and the existing search cache.
- Reuse the speed-check protocols for Claude and Codex model discovery.
  Keep only display and invocation metadata in memory. Never start a turn
  to populate suggestions. A CLI list can be cached or incomplete.
- Use the same role selector in setup, settings, import and generation.
  Show the selected model's levels and the CLI argument for an explicit
  choice. Keep unverified options labeled and never rewrite saved profiles.

## Desktop navigation

- Include the workflow name in the visible and accessible titles for live
  and dry runs, including workflows without inputs.
- Restore the scroll position if measuring card heights temporarily shrinks
  a grid. Let the browser clamp to the new end after a row is removed.
- Give page headings a shared 160 ms entrance. Keep card updates still and
  respect reduced motion.

## CLI canary

- Exercise each provider's effort values with the same command builders used
  by the desktop app. Run Codex against a temporary local HTTP 401 response
  so the CLI emits events while signed out. Require a real session ID on the
  first turn and the same ID on resume.

## Generation

- Carry optional dependency hints on proposals. Review assignments using
  existing permissions, edge labels, publication detection and validators.
  Probe only bounded metadata on desktop. Treat missing information, human
  decisions and loops as unresolved and keep manual editing available.
- Time each attempt. Report actual stage changes and output activity only.
  Share cancellation across MCP discovery and the generator process group.
  Preserve the prompt, profile, folder and inputs for manual retries.
- Reuse one profile and preference snapshot and skip unrelated app discovery
  for layout-only assistance. The validation pipeline stays in place.

See [desktop smoke tests](../docs/smoke-tests.md) for the verification matrix.
