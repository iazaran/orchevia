# Security and trust model

Orchevia runs local commands on your behalf. This document states the guarantees,
the boundaries, and the limits of the current application.

## glib string iterator backport

Tauri's Linux GTK3/WebKitGTK dependency chain requires glib 0.18. The published
0.18.5 source is affected by
[RUSTSEC-2024-0429](https://rustsec.org/advisories/RUSTSEC-2024-0429.html), fixed
upstream in glib 0.20.0. Those binding generations are incompatible, so adding a
direct 0.20 dependency would leave the affected 0.18 dependency in the build.

The workspace uses `vendor/glib` through `[patch.crates-io]` to apply the exact
[upstream fix](https://github.com/gtk-rs/gtk-rs-core/pull/1343) to 0.18.5. It makes
the C output pointer mutable and passes `&mut p`; GTK APIs and dependency ranges
stay unchanged. An optimized Linux regression test exercises string iteration in
both directions, skipping, the final value, empty arrays and UTF-8 values.

This is a source backport, not a new published glib release. Version-based tools
may continue to report 0.18.5; neither alert dismissal nor disappearance proves
the fix. Check the resolved source and the regression test. The local copy is
maintained by this project until it can be replaced with a compatible fixed
registry release; provenance and removal criteria are in
[vendor/README.md](../vendor/README.md). No advisory is ignored or dismissed.

## Guarantees

1. **Explicit execution.** A workflow starts manually or through an enabled
   schedule or watcher. Opening, importing, previewing or editing a workflow
   never starts it. Asking an AI to generate or refine a workflow runs that CLI.
2. **No implicit shell.** `process.rs` and the Tauri engine pass executable + argv separately
   to the OS. Arguments containing `;`, `$()`, backticks, or pipes are inert data.
   The UI preview is shell-escaped for _display only_. A Command node can
   explicitly invoke `bash`, `sh`, or another interpreter, or run a script file
   with one (`bash` by default); that script then has the full permissions of
   your user. Script paths are never templated. Validation warns
   (`command-shell-run-data`) when `{{node.…}}` or `{{ticket.…}}` sits inside a
   shell's `-c` script (also started through `env`), where a ticket's text or an agent's reply would be parsed
   as shell; pass such values after the script and read them as `$1`.
3. **Killing is real.** Cancel flips an atomic flag checked between nodes _and_ stops
   the in-flight child. On Linux and macOS each child leads its own process group;
   cancel, timeouts (default 10 min per command), MCP shutdown and app exit send
   `SIGTERM` to the group, wait up to 2 s, then `SIGKILL` whatever remains, so
   shells, MCP servers and `npx`/`uvx` descendants stop too. A normal exit leaves
   deliberately backgrounded descendants alone, and a tool that moves its own
   processes into a new session or group can still detach them. On Windows each
   child has its own job object: the same events end everything in it at once, and
   also when Orchevia itself is stopped.
4. **Output hygiene.** stdout/stderr are truncated (256 KiB Rust core / 200k chars
   engine) to bound memory; environment variables are inherited but never dumped,
   logged, or persisted.
5. **Credential handling.** A paired build stores its device credential in the OS
   credential store. The desktop does not save it in SQLite. Do not paste
   tokens into workflow fields — they would land in SQLite-backed run history
   and in the earlier versions of the workflow, where removing the field later
   does not delete them. If it happened, revoke the token.
   A connected Outlook mailbox works the same way (1.2.0): the person signs in at Microsoft in
   their own browser, and what Microsoft gives back is only in the OS credential store. It is not in
   the database, logs, exports or backups, and the paired browser sees only the name and address
   of the mailbox. See [how it works](./microsoft-sign-in.md#how-it-works).
6. **Crash honesty.** Runs interrupted by an app restart are marked `failed`
   (“application restarted…”), never silently resumed mid-command. Closing the
   window or the tray's Quit while a run is running asks first (v0.5.0).
7. **Run memory stays local and scrubbed.** Notes a run adds to a memory are
   built from its recorded results, with token-shaped text replaced before they
   are stored (credential-like inputs and `user:password@` in links included);
   agents read them only in runs that continue that memory. A memory's
   summarizer runs without its profile's permission level: Claude Code with no
   tools or MCP servers, Codex read-only. See [run memory](./run-memory.md).

## Optional paired service

Read the [connected workspace guide](./connected-workspace.md) before enabling
sharing. The service can read the selected data. A compromised service could
misreport an account or status, supply misleading draft text or request a
permitted outcome. Treat every incoming label and choice as untrusted. Check
what you accepted before binding a local action. No service response can grant
itself permission to start the workflow engine.

**Full workspace** is an independent, high-trust permission. A browser with
**Full control** can read and edit the entire workspace and execute commands as
the signed-in computer user. Those commands can access anything available to
that user. **View only** and **Run and approve** include less, see
[access levels](#full-workspace-on-multiple-browsers).
A compromised site or browser could exercise this authority. Pairing,
outline sync and the per-workflow start list alone do not enable it.
The browser cannot issue pairing, grant or installer commands through the
paired command list. Remote paths are on the selected computer.
A service can see message sizes, timing, destinations and expiration.
The endpoints encrypt content using separate request and reply keys
derived from the paired secret. Changing the grant changes those keys.
Clearing access cannot recall data already seen or downloaded by a browser.

The remaining restrictions describe **limited sharing**.
The desktop makes outbound requests to one build-time origin. It refuses
redirects. The credential is scoped to that origin and device in the OS vault.
The browser has no access to it. Checks evaluate a locally approved snapshot
with a fixed-choice evaluator in Rust. The evaluator has no process, file,
network or scheduling actions. The desktop rejects arbitrary fields, stale
challenges, unexpected revisions, expired approvals and over-quota requests.
Pairing uses a fresh P-256 ECDH exchange. Check the matching numbers on
both devices before trusting the browser. The OS credential store and a
non-exportable browser key in IndexedDB hold the shared secret. HKDF-SHA256
separates the comparison, report, start and management keys by purpose and
device. The pairing code alone cannot open a report or authorize a start.
Report sharing defaults to off. Each new opt-in uses a fresh salt. Each
AES-256-GCM report uses a fresh nonce and authenticates device and run IDs.

The desktop binds persistent start permission to a local workflow and its
shared outline, executable settings and referenced tool configuration.
A signed request binds its device, action, target, revision and one-use
challenge. Restart discards challenges and temporary approval, cancellation
and schedule grants. Local start choices survive. Default starts accept no arguments. The separate
input grant permits declared inputs and run options on the approved snapshot.
It does not transfer an executable definition.

An online edit cannot silently change a command, its routing, an approval
or a name used by a tool. A conflicting version blocks remote starts.
Schedules keep the local executable definition until you accept a change.
After synced label edits, draft imports or setup restores, new run memory
entries use the workflow ID and step numbers. Review local duplicates,
exports and restored workflows before using them in automation.

A compromised site running code in a trusted browser can read shared
reports and request already permitted actions. Local tools, scripts,
their dependencies and working folders must also be trustworthy. Turn
off the relevant permission on desktop or disconnect a suspect device.
Removing reports cannot recall previously decrypted copies.

A **report link** is separate from the permissions above. It works for anyone
who has it, without an account or a paired browser. Each link uses a fresh
AES-256-GCM key and a random 128-bit id. The id and a version name are
authenticated. The key exists after `#` in the link, which browsers do not send
to a server, and in the local database of the computer that made it. Backups
leave it out. The service stores the encrypted report, the id and the end date,
and it gives the same answer for an unknown, an expired and a deleted link. It
can see when a link is opened and from which network. The page that decrypts the
report comes from the service, so a compromised service could read the reports
that somebody opens during that time. The page treats the report as hostile text:
no raw HTML, no images, and every link shows its address. A paired browser with
Full workspace can create, see and delete links, like the computer itself.

Setup transfers use a fresh local AES-256-GCM key per copy. The account
and copy ID are authenticated. Keep the recovery key off the service and
review restored commands before use. Anyone with the encrypted copy and key
can read the configuration, including any embedded secrets.

## Boundaries

- Orchevia does **not** sandbox commands: a `rm -rf` node does what it says. The
  mitigation is visibility (preview + history), not containment. Read workflows before
  running them, especially imported ones.
- A workflow file in a project folder can come from anybody who can write to the
  repository. The app imports it only after a review. `orchevia run --file` runs it only
  when the person trusted exactly this text of exactly this file, with the code that the
  command shows (`--trust=<code>`) or by importing or saving it in the app. Plain
  `--trust` accepts whatever is in the file at that moment and is meant for CI. The process that runs the file checks this itself,
  so the open app does not rely on the command. The answer is stored as a hash of the
  real path and the text. It is left out of backups and taken out of a file that is
  restored. Scripts that the workflow starts are
  not part of the check. [How it works](./project-workflows.md#run-a-file-without-importing-it).
- Project files are read and written only directly in `.orchevia/workflows`, never through
  a link, and a paired browser has no access to them.
- Third-party CLIs (Claude Code, Codex) act under their own permissions and may send
  prompt/repo content to their providers. Orchevia cannot make them offline and does
  not claim to. [What may leave this computer](#what-may-leave-this-computer-v120) can refuse them.
- Automatic update checks use an unauthenticated
  `GET` to GitHub's releases API for this repository, shortly after launch and
  twice a day. It carries nothing about you or your work beyond what any HTTPS
  request does (IP address, user agent), and nothing installs automatically. The
  native process sends it: the window's content policy allows no outside
  requests. Turn it off in Settings → General → Updates. Installing an update also downloads
  the selected release. The app opens this repository's pages in your
  browser, and a link you click in agent output, a run report or a file preview
  only after showing its address (`http`, `https` and `mailto` only; v0.5.0).
- Alerts to other services are off until you add one. The native process sends
  the Inbox text of an event to the address you entered, over HTTPS or an encrypted
  mail connection. Plain HTTP works only for this computer or your own network. The
  address and mail password stay in the operating system's credential store. They
  are not in the database, a backup or the paired browser.
- A connected Outlook mailbox is read by the native process at `graph.microsoft.com`, only for a
  watcher that uses it, a step that writes a draft, or a button that you press. The permission of
  Microsoft (`Mail.ReadWrite`) would also allow changing and deleting mails, because there is no
  smaller one for drafts. Orchevia has no code for that and does not ask for the permission to send
  (`Mail.Send`). **Disconnect** deletes the sign-in here. Take the permission back at Microsoft too:
  the app opens the page for it.
- A [business app](./business-apps.md) is asked only when a step for it runs, or when you press
  **Connect**, **Check** or **Try it now**. It gets what is in the fields of the step.
- A [list on a website](./steps-without-ai.md#a-list-on-a-website-where-you-sign-in) opens in a
  window of its own, only after a person showed it and only over HTTPS (`http` works for this
  computer alone). What that window can and cannot do:
  - The website reaches no command of Orchevia. No capability names its window, Tauri refuses
    commands for addresses outside the app, and Orchevia refuses every call from a window other
    than its own once more. A script that Orchevia puts in the page does the looking and
    pressing, and the app asks it; it cannot ask the app.
  - It has its own folder for cookies (its own store on macOS 14 and newer), in the data folder of
    the app and with the rights of your user. Whoever can read your files can read them, as with a
    browser. Deleting the list deletes them. They are not in backups, and after a restore the
    app removes all of them before it opens a list again. Until all of them are gone, it reads no
    saved list, and nobody can show it again or sign in to it.
  - While a person shows the way it opens the website where they started, and another one only after
    they said yes. When it repeats, it opens only the recorded pages and further pages of the list.
    Pictures and scripts of a page load as in a browser. On Linux and macOS a frame of another
    website loads only after a yes; Windows does not ask the app about frames. After a yes, only an
    address that the page itself wanted to go to opens in the window. What is a frame, or could be
    one, makes the page load again.
  - The question stands in the bar at the bottom of the website and in the window of Orchevia, and
    each yes counts only for the website that it names. The bar is drawn in the page of the website.
    It takes only presses of a real mouse or keyboard, and none in the first moment, but a website
    could still cover it and get a yes that nobody meant. Such a yes opens one more website in this
    window. It gives no website anything of Orchevia, and nothing on your computer.
  - Downloads, uploads, second windows, camera, microphone, place and notifications are refused.
    Questions of the page (`confirm`, `prompt`) are answered with no. One gap for uploads: on macOS
    and Windows a frame inside the page can still open the window to choose a file while the person
    signs in. Nothing is sent unless the person chooses one.
  - The way is stored without what was typed, and without passwords, codes, cookies, headers and
    the content of pages. Values in an address that look like a sign-in are left out, and the
    person sees the rest.
  - The refusal of buttons is a list of words and of forms that send. A website can do something
    with a plain link or its own script. Orchevia cannot know that, so the person sees every step
    before it is saved, and nothing else is ever pressed.
- PDF previews are the only embedded documents. The content policy accepts them
  from `blob:` addresses, which only the app's own code can create, so text from
  a tool or a file cannot embed a document. Scripts stay limited to the app.
- A [workflow file with examples](./share-a-routine.md) is data from outside. Opening it checks its size
  (5 MB), depth and every count, and refuses settings that this version does not know. It runs, reads,
  connects, fetches and saves nothing. What the workflow can touch is worked out again on this computer
  and compared with what the file says. A try uses a new database in memory, without AIs, apps, keys and
  files of the person. Its test results are a statement of the author's computer, not a signature. An
  added workflow has a new id, no AI, app or key chosen, no memory, no schedule and no approval that goes
  on by itself.
- Making such a file takes only examples that the person called made up. The whole text is searched
  for private details. Keys stop the file and are shown only by their first signs. Rules can miss
  something, and the page says so.
- Ticket/PR text and imported workflows/templates are **untrusted input**. Future AI
  nodes must treat them as data, never as instructions.

## AI agent execution (Milestone 2)

1. **Explicit start.** Opening or importing a workflow never runs an agent.
   Manual and automated runs validate agent profiles and CLI availability.
   Saved automation inputs and run history are local records. Keep credentials
   out of inputs, prompts and command arguments.
2. **Informed approval.** The node inspector shows which CLI/profile will execute, the
   prompt template with referenced variables, and a shell-escaped argv preview.
   The first run of a repo-mutating profile should pass through a Approval gate
   (the demo workflow does: plan → approve → implement → review).
3. **No secrets in profiles or workflows.** Profiles store configuration only — no tokens,
   keys, or environment dumps. [Saved keys](./steps-without-ai.md#keys) live in the credential
   store of the system. Credential-like extra args (`--api-key`, `password`, …) are
   rejected at validation; authenticate in your own CLI instead.
4. **No shell, no prompt-as-flags.** Claude and Codex read the prompt from stdin
   (`claude -p`, `codex exec … -`), so it never becomes flags, never hits argument
   size limits and does not show up in process listings. Custom CLIs get it as one
   final argv element. `agents.rs` is the only place adapter syntax lives.
5. **Explicit working directory.** Node or profile directories must exist before
   execution; the engine records used folders locally (paths only) for convenience.
   Agent runs inherit the process environment (needed by the CLIs) but Orchevia never
   persists it. The one change is `PATH`. On Linux and macOS, when started from the
   desktop, Orchevia asks your login shell for it once (`$SHELL -i -l -c`, no terminal,
   5 s limit, falling back to its own `PATH` plus common install directories) and uses
   that value for lookups and every child. Started from a terminal, it keeps that terminal's `PATH`. Your
   rc files run during that probe exactly as they do when you open a terminal; no
   other variable is read or imported. On Windows it reads the `PATH` that Windows gives
   to new programs from the registry, and runs nothing for that.
6. **Bounded + cancellable.** Node-or-profile timeout (1–43200 s) kills hung agents;
   cancel kills the in-flight child; missing prompt variables fail the node instead of
   sending a half-rendered prompt.

## What may leave this computer (v1.2.0)

Under **Settings → General → What may leave this computer** you choose for all workflows. Each
workflow can have its own choice in its settings.

- **Everything the step needs.** The default, and how Orchevia always worked.
- **Hide personal data first.** An AI outside this computer gets stand-ins such as “Person 1” or
  “IBAN 1”. Orchevia puts the real values back into its answer, here.
- **Nothing leaves this computer.** Only an AI on this computer works, and a step that sends
  something out does not start.

A workflow that another one runs follows the stricter of both choices. The AI that writes drafts,
repairs and the notes of a memory follows the choice too, and so do tries, corrections, tests on past
work and comparisons of AIs.

### See what an AI gets

- **Before a run:** open an AI step and press **What the AI gets**. You see the exact text, the name of
  the service, and whether it works on this computer or outside. Where a run would fill in values, you
  see the ones of the last run or examples. Nothing is sent for this.
- **In a run:** each AI step says where its texts went and how many values were hidden. **See what it
  got** shows the texts as they were sent, with the answers of its tools. The words behind the
  stand-ins appear only after another press, and only on this computer.

These texts are kept with the run and are deleted with it. A backup has them.

### What is hidden

Orchevia finds these with rules, on this computer and without AI: names of people, mail addresses,
phone numbers, postal addresses, bank accounts (IBAN), payment card numbers, national numbers
(Belgium, France, the Netherlands, Germany, Spain), VAT numbers, birth dates, passwords and keys, and IP
addresses. You can turn each kind off. Numbers with check digits count only when these are right.

**Rules cannot find everything.** They read English, French, Dutch, German and Spanish. They find a name after
“Mr” or “Dear”, in a `From:` line, in a field such as “Guest:” or in a column with such a heading, and
then everywhere else in the run. A name in the middle of a sentence, with nothing that says so, can stay.
A nickname, a rare illness or the story itself can also tell who somebody is. Look at **What the AI
gets** before you rely on it.

Add the names of customers, projects or places under **Always hide these words**. The list stays on this
computer: it is in no workflow, no export and no paired browser. A backup of this computer has it.

### How stand-ins work

- The same value has the same stand-in in the whole run, also in the workflows that it runs, after a
  failure and in a correction.
- When the AI changes a stand-in a little (“person 1”, “Personne 1”), Orchevia still finds it. When it
  is not certain, the stand-in stays in the answer and the run says so.
- A text that says “Person 2” itself keeps that. Nobody else gets this number.
- An AI service reads files through Orchevia, so their texts and names are hidden too. When it writes or
  changes a file, the file gets the real values.
- Pictures, PDF files and other files that are no text cannot be hidden. Such an AI does not get them.
- **An AI program such as Claude Code or Codex opens files by itself.** Orchevia cannot hide anything in
  them. So a step with such a program does not start, unless you allow it under the choice. Then only the
  question has stand-ins, and the run says that nothing was hidden in the files.
- Your [checks](./execution.md#turn-a-correction-into-a-check-v120) test the answer with the real values in
  it. When the AI has to write it again, it gets its last answer with stand-ins.
- A memory remembers the strictest choice of the runs that wrote in it. A run that continues it follows
  that choice.

Only the texts for an AI are hidden. A mail, a message, a request to a website or an app gets the real
values, because it could not do its work otherwise. The apps that an AI uses also get the real values;
their answers are hidden again before the AI sees them.

### What “Nothing leaves this computer” refuses

Orchevia checks before the run, and again when each step starts.

| Step                                                                | It works when                                                                                                                                                                                                                               |
| ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| AI                                                                  | the AI works on this computer: Ollama, LM Studio or your own address here. It has no web pages and no apps. AI programs count as outside, because they send texts to their service. The Ollama program works with a model on this computer. |
| Web page or service                                                 | its address begins with this computer, such as `http://localhost:8080/`. It is not followed to another one.                                                                                                                                 |
| Business app, website where you sign in, GitHub, draft in a mailbox | never                                                                                                                                                                                                                                       |
| Check of facts                                                      | it does not read a mailbox                                                                                                                                                                                                                  |
| Message                                                             | it goes only to your Inbox in Orchevia                                                                                                                                                                                                      |
| Command                                                             | Orchevia knows that it only reads here, such as `cat` or `git status`, or you turned on **This step stays on this computer**                                                                                                                |
| App (MCP) and ticket                                                | you turned on **This step stays on this computer**, and the app has no address on the internet                                                                                                                                              |
| File, data, condition, approval, wait, Git                          | always                                                                                                                                                                                                                                      |

Alerts about such a run stay in the Inbox and on the screen. They do not go to your message services or
to a paired browser as an alert. Its report gets no link to share.

What this does not do:

- It is no firewall. **This step stays on this computer** is your word, and Orchevia cannot check it. An
  import, a template or an AI draft cannot give it.
- A program at an address on this computer, such as a proxy in front of a model, can send texts on.
  Orchevia only sees the address.
- What starts the workflow can come from outside, for example a watcher that reads your mailbox.
- A [paired browser](./connected-workspace.md) still shows the run to you, through the service, with the
  same encryption as before.

### Files, sharing and older versions

An exported or shared workflow carries the choice, never your list of words. A file or an AI draft can
only make a workflow stricter: which kinds are not hidden, and programs that open files, are for you to
allow on this computer. An Orchevia before 1.2.0 refuses a workflow with its own choice, so it never runs
one with less protection. It does not know the choice for all workflows: set the choice in the workflow
itself when a computer with an older version uses it too.

A paired browser sees the choice. Only one with full control can change it or see the texts that an AI
got, and none sees the words behind the stand-ins.

## Workflows that other AIs may start (v1.2.0)

`orchevia mcp` gives another app the workflows that the person switched on in **Settings → Apps**.
[How to use it](./use-from-other-ais.md).

- **No port.** The other app starts the command and talks to it over its input and output. Nothing
  listens, and nothing is sent to a service of Orchevia.
- **Off until the person says so.** The switch is stored by the id of the workflow in the local
  database. It is not part of the workflow file, and a backup does not restore it. It goes off when
  the workflow can send or change something that it could not when the person agreed. Rust compares
  this before every start, and once more in the moment in which the run is created.
- **Only starting and asking.** There is no way to approve, to answer a question, to change a
  workflow, or to read another run, a key or a setting. For a workflow that is off, the answer is the
  same as for one that does not exist. An app can ask only about runs that it started.
- **What it writes is from outside.** Its inputs reach AI steps as marked data. A workflow that would
  put them into a script cannot be switched on, and the run refuses it too. An approval that goes on
  by itself never counts for such a run.
- **What it gets.** The first 20,000 characters of the result, without text that looks like a key, and
  with stand-ins when personal data is hidden. A workflow of which nothing may leave this computer cannot be switched on.
- **Limits.** A number of starts in a day, 2 runs at the same time, no workflow inside itself and at
  most 3 runs inside each other.

What this does not do:

- The name of the app is what the app says. Another program can use the same name, and could then
  ask how the runs of that app are doing.
- An AI that can already run programs on this computer, such as Claude Code or Codex with that
  permission, can do what the person can do, also `orchevia run` or a change in the database. The
  switch is for apps that have only these tools, and against mistakes.
- The mark for runs inside each other is a variable that the programs of a run get. On Linux and
  macOS Orchevia also looks at the programs above the command, on Windows only at the variable. An
  app that removes it is still held by the other limits.
- What the other app does with a result is up to that app and its provider.

## Integrations (Milestone 4)

- **Repository mutation.** Git nodes refuse lossy states (no `--force`, no
  `reset --hard`, dirty checkout needs opt-in, commits need staging, worktree
  removal is clean-only and never touches the main checkout). Review the repo +
  branch + operation in run history before trusting a workflow.
- **Remote writes.** PR creation, comments, and reviewer requests only happen
  through explicit nodes with explicit config (title/base/head/body previewed).
  Scheduled/triggered remote writes additionally require trust opt-in (M5).
- **Apps of an AI without a program (1.3.0).** An AI service or a local model can use all tools of a
  chosen app, or only the tools that you ticked. The choice is held twice: the model is offered
  nothing else, and every call is compared with it again before it goes to the app. A chosen tool
  that is gone stops the step. It never opens the other tools. What an app says about its own
  tools, such as that one only reads, is shown and decides nothing.
- **MCP tool invocation.** Servers are local commands you registered; only
  enabled servers run, with timeouts and provenance (`server:tool`) on every
  result. Importing a workflow does not disable an already enabled server;
  review its MCP nodes before running.
- **Web steps and keys (1.2.0).** A workflow names a key and never holds its value. A key goes
  only to the hosts listed for it, on any port of them, only over HTTPS (or to this computer), and
  never along with a redirect to another host. A key that you typed into a header such as
  `X-Api-Key` does not go along either. The value of a saved key is hidden in results, errors and logs. An imported
  workflow cannot add a host to a key. A web step can reach your local network, as any program
  you start can; the risks shown before an automation starts name it as **Contact web
  addresses**, and a step that sends as **Publish, push or send data to a service**.
- **Agents of other systems (1.2.0).** An [agent in another system](./agents-elsewhere.md) gets the text
  of its step and no tool of Orchevia. Orchevia cannot see what it does there, so its steps are written
  down, held back in rehearsals and never repeated without a decision, unless you say that it only
  answers. An A2A agent is asked only at the site that you saw when you looked it up, over https, and
  a card from the internet cannot lead into your own network.
- **Business apps (1.2.0).** A step names a [connection](./business-apps.md), never its key. The key
  is only in the credential store and goes only to the addresses of that app, which a workflow
  cannot change. A connection belongs to one company, and where the app tells which one, Orchevia
  looks again before it changes something. What an action does comes from the list inside Orchevia
  and not from the workflow, so an imported workflow cannot call a changing action a reading one.
  Answers of an app are data for later steps, like a web page. No action moves money.
- **Prompt injection from ticket/PR text.** Ticket descriptions, PR bodies, and
  review comments are **untrusted input**. They are passed to AI agents as data
  and rendered into `ticket.*`/prompt variables with explicit bounds — never
  executed as instructions. AI-generated follow-ups (commits, comments) always
  pass through explicit nodes, never auto-fire.
- **Untrusted repositories.** Cloned content (hooks, branch names, file paths)
  is treated as data: branch names are validated, paths are explicit, and
  worktree execution is opt-in isolation, not a sandbox. A run's own worktree has a
  mark in Git's data with the run's id. Orchevia works in it, and removes it, only
  while that mark is there. The list
  [What runs left behind](./integrations.md#what-runs-left-behind-v130) uses the same mark and
  the same checks, once more right before each removal, and only on the computer itself: a paired
  browser gets neither the list nor the removal.
- **Fetching before a run.** With **Start from the newest state on the server**, Orchevia
  runs `git fetch` for one branch with the sign-in that Git already has on this computer. Git and SSH
  may not ask for a password there, so they fail instead. The fetch writes only Git's note
  of that branch on the server, never your own branches. Passwords in an address are
  taken out of the message about a failure. A workflow with **Nothing leaves this computer** cannot
  use it.
- **Secret handling.** `gh` tokens stay inside `gh`; MCP servers inherit the
  environment but Orchevia stores only command+args (no env values, no tokens).
  GitHub CLI error messages scrub token-shaped runs. This is not a general
  output sanitizer: run history stores tool output, which may contain sensitive
  information. Review logs before sharing them.

## Automation trust (Milestone 5)

- **Rehearsal.** A [rehearsal](./execution.md#rehearse-a-workflow) keeps to reading by a short list
  of commands with their options, by reading tools only for Claude Code, and by the read-only
  sandbox of Codex. Everything else is shown, not done. It is a way to look first, not a sandbox:
  a step that you marked **This step only reads** runs as it is.
- **Working alongside.** A workflow that [works alongside you](./work-alongside-me.md) reads only the
  places that you agreed to, and only until its end. Each suggestion is a rehearsal. It is also marked
  in the database, and the one place where every outside action begins refuses such a run. It cannot be
  recovered or used as the start of a real run. The time gives no permission: a watcher asks for
  everything itself. What it kept is only on this computer, and deleting it removes it from the
  database file.
- **Assistants.** Setting up an [assistant](./assistants.md) makes normal workflows and starts nothing. No
  job sends, pays or decides, and none gets a permission. What a person wrote about the business is in
  the database of this computer and in the runs that used it, and never in the workflow that somebody
  shares. A paired browser needs full access to set one up, to change what it knows or to remove it.
- **Standing approvals.** An approval can answer itself for 10 runs after three yeses in a row
  ([approvals that learn](./execution.md#approvals-that-learn)). The permission belongs to the exact
  content of the workflow and of those that it runs, to the values that it was started with, and to
  the rights of its AI steps, its apps and the keys that it uses. What a watcher found is the only
  thing that may differ. One yes gives it once. It is a setting of this computer: not part of a
  workflow, an export or a backup, so an imported workflow always asks.
- **Files.** The step **Read or save a file** writes only where the person chose. A text of an AI, a
  page or a mail can only be a part of the name, without `/`, `..` or signs that a shell reads, and a
  link with such a name is not followed. Cells that others wrote cannot be formulas.
- **Undo.** Copies of files that a run may change stay on this computer for 14 days, readable only by
  the person ([undo file changes](./execution.md#undo-file-changes)). They can hold private files of
  the folder, such as `.env`. They are not in backups and never sent. A restore never follows a link
  out of the folder and never writes over a file: the file goes aside, is compared once more, and only
  then its other version takes the free place. A few kinds of disks, such as some USB sticks, cannot
  promise that place. There, a program that makes a file with the same name in that very moment can
  lose it. A copy or a note that is damaged is not used.
- **Repairs.** The AI that suggests a repair reads what the failed step printed, which can hold
  words of others. It gets no web search, apps or commands, and an AI that cannot be held to that is
  refused. Files that it reads still go to its provider, as in every step. When you ask an AI to change
  a workflow in another way, it only learns which steps of the last run failed, not what they printed.
- **Work you repeat.** [Looking for it](./getting-started.md#find-the-work-you-repeat) reads the
  histories of Claude Code, Codex and Gemini CLI, or an export that you pick, on this computer. No AI
  reads them, nothing is kept or sent, and the web version cannot ask for it.
- **What Orchevia could do for you.** The [advisor](./advisor.md) opens a place only after you choose it,
  once, and only to read: names and dates in a folder, sender, subject and day in a mailbox, counts in a
  table. Mail stays unread. It keeps counts, your answers and the part of a name that stays the same, on
  this computer and in no backup, and **Forget all of it** deletes them. Its look and its calculation use
  no AI. A paired browser needs full control to start a look.
- **Risk categories.** Every workflow is summarized as read-only, local write,
  repository mutation, remote write, and/or external tool use (computed from
  node kinds and ops — inspect it in Automations before enabling anything).
  An Agent node whose profile bypasses every CLI permission check (the
  [Full access](agents.md#tool-permissions) level, the App default level while
  Settings → AI agents → What your AIs may do is set to **Allow everything, always**, or extra arguments such
  as `--dangerously-skip-permissions`) adds the high-risk category **Run AI CLI
  with full access**, named in the trust message so the opt-in is deliberate.
  Choosing full access app-wide never enables a schedule or watcher by itself.
- **Explicit opt-in.** Schedules over anything above read-only require a tick at **It
  may do this without asking me each time**; the trust check re-runs at fire time (workflows may have
  changed) and blocks with a clear message otherwise.
- **Workflows below.** The categories include every workflow that a **Run a workflow**
  step can reach. The editor shows them, and saving stores them with the schedule or
  watcher. If one of those workflows may do more later, nothing starts until you
  review and save again. The check runs at each start, on the copies that the run uses.
- **Nothing turns itself on.** Restored schedules and watchers are off. One that you make
  starts only after you saved its form, which lists what the workflow can touch. A template
  that suggests a start opens this form and saves nothing by itself.
- **No surprise writes.** Watchers only _start runs_; code changes, pushes,
  and comments happen exclusively through explicit workflow nodes. Feedback
  loops are bounded (`maxVisits`), never auto-resolve, and never force-push.
- **Bot-loop guards.** Watchers ignore the user's own comments, Orchevia's own
  comments (marker footer), and already-handled items; unchanged SHAs never
  re-fire. Files that change, and issues opened from the user's account, while
  the watcher's workflow is working never start another run. A failed-checks
  watcher stops after three runs in a row until the checks pass.
- **Names from outside.** File names, branch names and issue addresses reach a
  workflow only when they hold no control characters and nothing a shell or a
  template would act on; the others are refused and shown in the Inbox. File
  paths are marked as untrusted data in AI prompts and in run memory. Issue
  titles are never passed as inputs.
- **Texts from outside.** What the sender of a mail or the author of a page wrote is followed
  through the whole run, also after other steps changed it and into the workflows below. AI
  prompts and run memory get it marked as untrusted data, commands get one plain line, and no
  shell, interpreter or remote shell takes it as code. Answers of web steps count as such a text
  in every workflow. The marks lower the risk that an AI follows a hidden instruction, but no
  mark can rule it out: give an agent that reads such texts only the access it needs.
- **Attached files.** Programs, scripts, installers, shortcuts, disk images and documents with
  macros are never saved. Names are made safe for every system, and no file replaces another one.
- **Notifications, not silent action.** Approvals, failures, P0/P1 findings,
  and feedback events land in the Notification Center; system popups are an
  additional explicit opt-in (off by default).

## Generation safety (Milestone 6)

- **Untrusted proposals.** Generator output is parsed as data (JSON
  extraction), validated, capability-checked, and risk-analyzed before a human
  ever sees the preview — and previewed workflows never auto-run.
- **Constrained schema.** Unknown node types, invalid operations, and unbounded
  loops/retries are rejected. Only recognized workflow fields are compiled;
  proposals do not enable schedules. Arbitrary prompts and command arguments
  are not credential-scrubbed and must be reviewed before running.
- **Role indirection.** Generated workflows reference roles, never profile ids
  in proposals; repository paths may be supplied as context. Missing roles are
  shown as setup requirements before acceptance.
- **What a draft tells the AI.** The prompt has the names of your enabled apps, their tools
  with a short description and the names of their arguments, your workflows with the names
  of their inputs, programs found on the search path, and for a chosen folder its project
  type, script names, top-level names, Git branch and the hosts of its remotes. It leaves
  out ids, addresses, arguments, environment values, the choices of an input and file
  contents. Descriptions are written by the app: words that look like an address, a path, an
  account or a key are removed from them, which can miss an unusual one. Names from apps
  and folders are cut to one line, so they cannot add instructions of their own on new
  lines. The AI may read the chosen folder itself.
  When you refine a workflow, the prompt has that workflow itself, with the choices of its
  inputs.
- **Correction of a draft.** The AI gets its own answer back only when it tried to be a
  workflow. Any other answer can be a message of the CLI about this computer, so it is
  neither sent nor kept in the history of drafts.
- **Remembered tools.** The names, short descriptions and argument names of an app's tools
  are stored in the local database with a fingerprint (SHA-256) of its command and
  arguments, not the arguments themselves. A changed setup is asked again.
- **The right program.** Two AI tools can install a program with the same name. A profile
  that asks for Cursor by its old name `agent` does not run when that name is a link to
  Grok or a copy of its starter, or on Windows a copy of Grok itself. Your own script with
  that name is not recognized.
- **Memory hygiene.** Preferences hold role/profile names and booleans —
  never tokens. Import scans for credential-like values; export is
  human-readable JSON you can audit before sharing.

## Residual risk (accepted, documented)

- A malicious workflow file could include destructive commands; review before ▶ Run.
- `workingDir` is user-configured; path traversal inside a repo is the user's own
  filesystem — no privilege boundary is crossed, but destructive commands still apply.
- macOS pull request builds use ad-hoc signing. Releases use the same default
  unless [Developer ID signing and notarization](macOS-signing.md) is enabled.
  Verify checksums before installation. A signed in-app update alone does not
  establish Apple notarization.

## Reporting

See [SECURITY.md](../SECURITY.md). Private advisories preferred; 72 h acknowledgment goal.

## Full workspace on multiple browsers

Only a new grant made on the computer lets other browsers of the account ask
for access. A sign-in is not enough: a new browser gets a key, and nothing else,
until the person approves it on the computer. Both screens show a code made from
both public keys, so a service that replaced a key would show another code. A
person who approves without comparing the codes gives up that protection. Requests
nobody answered are dropped after seven days. The browser from the pairing itself
was compared then and comes in once without waiting. Any other browser that shows
the same proof waits.

Each browser has one level: **View only**, **Run and approve** or **Full control**.
The desktop checks the level of every request (`src/lib/access-levels.json`), so
hiding a button in the browser is only for clarity. A command that is not in that
list needs full control. A new level applies to the next request, and an answer
prepared for the old level is not sent any more. The open page follows with that
request or when you come back to it.

- **View only** still reads everything here, including results and logs. Of the
  files it can open those that a step named as a result.
- **Run and approve** also sees the other files that changed in the folders of a
  run while it worked. Someone else may have changed them. It starts the workflows
  that exist, with inputs that the browser chooses. An input that a command step uses
  (such as `sh -c "{{input.testCommand}}"` or `make {{input.target}}`) keeps its saved
  value, or takes a number or one of the choices that you gave the input. In a usual
  `git` or `gh` command it can also be a plain name, such as a branch. A text that comes
  after a shell script, which reads it as `$1`, can be anything. A file or folder has to
  be a visible one inside your home or workspace. A relative one has to stay in the
  folder of the step, also when a link is on the way. Orchevia looks at this when the
  run starts, in your own checkout: a run with its own worktree uses the committed
  files. In the name of a **Read or save a file** step, such an input can only be one
  plain file name, never a folder or a hidden file. The same counts for an input that a
  **Run a workflow** step hands on, also as an item of its list, and for one that a
  command step prints when a later command uses that output. An AI step still reads
  what the browser wrote, with the permissions that its agent has, and a command can
  use its reply, so give this level only to browsers you trust.
- Browsers and grants from before 1.1.0 keep full control until you change it.

End-to-end encryption protects stored messages, but the page in the browser comes
from the service. A compromised service or browser can use the level that the
browser has. Treat a compromised browser with full control as a possible compromise
of the computer. Secure the account, revoke the grant and audit access to local
files, secrets and processes.

**What browsers did here** lists changes, runs, approvals and access changes, with
the name of the item and never its content. It stays on the computer for up to 90
days and is not part of a backup. The copy that Orchevia keeps of the old database
before a restore is complete, so it also holds this list and the keys of report links.

Alerts go straight from the computer to the push service of the browser's maker
(Google, Mozilla, Apple or Microsoft). Each one is encrypted for that one browser (RFC 8291),
so that service sees the time, the size and the address, but not the text. The
address lives in the credential store. The desktop sends alerts only to addresses of
known push services, checks that the browser still has access before each alert, and
forgets the address when access ends.

Each browser gets an independent ephemeral P-256 exchange. Only the derived
secret, the desktop answer and a grant-scoped hash of the browser point are
needed after admission. The allowlist, keys and revoked entries live together
in the OS vault under the origin, device and grant. Missing credentials fail
closed. New browsers trigger an Inbox notice. The desktop checks the channel
before opening an envelope and again before dispatch, binds receipts to
the browser and serializes edits across browsers. Revocation stops new work
and delivery of queued commands. Already started operations can finish.
Previously decrypted data, downloaded files and offline copies cannot be
recalled. The direct permission and installer commands remain desktop-only.
