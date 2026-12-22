# Desktop 1.4.0

What changed, and what to check by hand on a real computer.

## Manual checks

- Draft with your own setup: connect two apps, save two workflows and generate one that
  needs one of them. The preview must have chosen the app or the workflow and say so, and
  **Reset choice** must bring the suggestion back. Generate again: the footer must not
  start the apps a second time.
- Changed app: change the arguments of an app and generate again. Orchevia must start that
  app and read its tools once more.
- Private data: put a key into the arguments of an app and an address with a password into
  a Git remote. Generate, then look at the history of the CLI you used: neither may be
  there, and `mcp_tools` in the database must hold only a fingerprint of the setup, with the
  names and short descriptions of the tools.
- Correction: ask for something an app does not offer. The footer must show the correction
  at most once, and the preview then names what is still missing.
- Already there: type "Turn my meeting notes into a list of actions" on Home. A template
  must show under **Already there** and open in Templates.
- Shared program name: install Grok without Cursor. **Settings → AI agents** must show Grok
  as installed and Cursor CLI as not installed. Install Cursor CLI too: both must show. A
  profile with the executable `agent` must refuse to run and name both programs.
- Changed workflow: draft something that runs a saved workflow, edit that workflow from a
  paired phone, then accept. The preview must ask for another look.
- OpenCode 2: install `@opencode/cli` and open the model list of an OpenCode profile.
- App setups with your own app (Asana, Box, HubSpot): register the redirect address from
  the guide and check the server. The browser must open the sign-in once.
- App setups with an address of your own (n8n, Elasticsearch, Home Assistant): saving must
  be refused until the placeholder is replaced, and the saved server must keep its icon and
  steps.

## Decisions

- The prompt gets facts, not files. Reading the folder stays the job of the drafting AI, so
  its own permission rules apply.
- One automatic correction only. A second one rarely helps and costs another request.
- PayPal is not in the list: its sign-in ends after a few hours and its tools move money.
- GitLab Duo CLI is not in the list: its output for scripts is not documented and it
  approves every action by itself.
- Continue CLI was removed because it is no longer developed.
- No setup and none of the new CLIs was run for this release. Commands, options and names
  come from the documentation of each vendor.
