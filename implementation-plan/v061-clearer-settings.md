# Orchevia 0.6.1

Feedback after 0.6.0:

1. Settings → About → **Guide** showed "Only Orchevia's own GitHub pages can be
   opened."
2. Settings had a different header from the other pages (title inline with the
   tabs); other pages show the header, then tabs under it.
3. Connections & tools mixed MCP servers with the version, updates and agent
   rules. Rearrange it (remove nothing): the version first on General, MCP on
   its own, with each app's icon.
4. Pasting an older workflow as JSON stopped at "No Agent Profile named
   'Claude Code — Analyst'".
5. When nothing is picked in setup, recommend creating AI helpers.
6. Modern, animated, simple to use; README install-first with new screenshots;
   website counts rechecked and n8n mentioned less.

## Implementation and handoff

### Fixes

- [x] `allowed_external_url` / `allowedExternalUrl` accept the repository page
  with a `#fragment` (Guide is `…/orchevia#readme`), still refusing look-alike
  hosts and user-info tricks. Tests on both sides.
- [x] `find_profile_by_name` + `role_from_profile_name` (Rust) and
  `findProfileByName` + `roleFromProfileName` (TS): a missing `profileName`
  falls back to the step's role, else the role its name ends with. Shared
  fixture `src/test/profile-name-roles.json`.
- [x] `helpersNeeded` / `helperProfile` (`missing-helpers.ts`) and
  `offerMissingHelpers` (Edit as JSON save, Import) offer to create the
  missing helpers for the AI CLI in use; `confirmDialog` gained `cancelLabel`.
- [x] Wizard "Your setup": with nothing picked, a recommendation and the button
  "Create my AI helpers"; leaving the step without them asks first.

### Settings

- [x] `SettingsHeader` on every Settings page; tabs under the header with an
  underline that grows in.
- [x] General: an About hero (version, update state, Run setup again, Guide,
  Keyboard shortcuts, Report an issue), Updates, Your work, Appearance,
  Diagnostics.
- [x] AI agents: profiles, AI CLIs with install guide link, then "What your
  agents may do" (Agent permissions, Abilities, Setup check), More AI CLIs.
- [x] Apps (MCP): your servers with brand icons, Popular apps tiles (one click
  to a filled-in form), the setup guide in the hint.
- [x] Tools & folders: Git and GitHub, media tools (with icons), Workspace.
- [x] Every message pointing at "Connections & tools" names the new page
  (TS and Rust).

### New

- [x] `BrandIcon` (Simple Icons, CC0; initials for brands it leaves out).
- [x] Keyboard shortcuts (`lib/shortcuts.ts`): Ctrl/⌘ + 1–5, Ctrl/⌘ + ,, ?;
  the sheet from ?, Search and General.
- [x] What's new on Home (`lib/whats-new.ts`, `whatsNew.seen` allowed on both
  sides): only for people who used an earlier version, once per release.
- [x] Motion: page fade, sidebar marker, card lift; reduced motion off.

### Docs

- [x] README: hook, Download first, What's new, Why Orchevia; n8n in one line.
- [x] Website: 0.6.1 section with New tags, earlier releases folded, n8n
  section shortened, stale counts fixed (FAQ said 55 MCP setups).
- [x] New screenshots of today's UI.

## Deferred

- A celebration after the first successful run.
- Light-theme screenshots for the website.
