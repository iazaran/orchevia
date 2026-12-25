# 1.2.0: take repeated work off people's hands

One release, built in parts. Each part has its own commits, tests and review.

## Steps without AI, and saved keys

`web_request.rs`, `web_text.rs`, `data.rs`, `keys.rs`, `alerts.rs` (`message` steps). The
workflow schema stays at version 6. The same cases run against Rust and TypeScript
(`src/test/*.json`). Values of keys live only in the credential store; everything else has
their names.

## Files

`file_step.rs`, with `src/lib/file-step.ts` and `src/lib/table-file.ts` as twins and
`src/test/file-step.json` for both.

- **A place comes from the person, a name can come from anybody.** `Origins` knows the inputs of
  others and the results that hold their words. In the path of a file they become one plain name, so
  `../` leads nowhere. What an own step wrote may be a whole path only for reading. When a part of
  the name is not the person's, a link at the target is not followed.
- **Never over a file, unless asked.** A new file is written beside its place and moved there whole.
- **Rows, not text, for tables.** An AI gives JSON more reliably than CSV with the right columns, so
  fields find their column by name. Fields without a column are told, not lost in silence.
- **No formulas of strangers** (CSV injection): such a cell gets a `'`.
- **CSV and not Excel files.** An `.xlsx` needs a library that can keep the formats, colours and
  formulas of a file of the person. Refused with a hint, instead of a broken file.

## Online services by name

`services.rs` reads OpenAPI 3 and Swagger 2 descriptions into short forms; `src/lib/services.ts`
turns a form into the request of a web step and back.

- **Where descriptions come from:** `everyday.json` and `ready.json` come with the app,
  `known.json` points to descriptions that services publish, and APIs.guru is the directory.
  What is read stays in the cache folder for 7 days, and as a fallback after that.
- **Nothing is contacted before a person asks.** A saved step reads a description by itself
  only from the first three places. Any other address waits for **Read it now**.
- **A page or redirect cannot lead into the own network.** Only an address that a person typed
  may be there.
- **A description is data of a stranger.** It cannot bring variables (`{{…}}`) or names such as
  `__proto__`, and reading one action has a fixed budget. It cannot say which key to enter.
- **A form never drops what it does not know.** Extra values of the request stay. When the
  service moved, the form steps back and the request stays as it was saved.
- **A key is reused only** for the same description, address and way to sign in.

## Agents without a program

`direct.rs` (with `direct/wire.rs` and `direct/tools.rs`) talks to an AI service with a saved key,
or to a model on this computer. Both sides read `src/lib/ai-services.json`.

- **It looks like one more CLI.** The program is `orchevia:ai`, its only argument is the job in
  JSON, and its events have the form of Claude Code. Limits, usage, checks, recovery and reports
  need no second way. Rejected: a second kind of step, which every workflow, template and draft
  would have to know.
- **Three protocols:** Messages, Responses and Chat Completions. A question that a service
  refuses for one field is asked again without that field.
- **Tools are the permission.** A model gets only the tools of its profile, and each call is
  checked again when it runs. There is no shell. Paths are resolved inside the opened folder,
  links do not lead out, and files with keys are not readable.
- **The key** is read at the start of a step, goes only to the hosts it is allowed for, and is
  removed from every error and event.
- **An unfinished answer fails the step.** A cut or refused answer must not reach the next step
  as if it were done.
- **General purpose is the last fallback of every role.** Before, code roles stayed empty. One
  agent must be enough for a person who starts.

## Apps from the public registry

`app_registry.rs` turns an entry of the official MCP registry into a command, arguments and the
names of keys. It leaves out entries with options for Node, Python or Docker, addresses in
private networks and variables that change how programs start. Programs run in one fixed
version. Nothing starts before a person saves it and presses **Check server**.

## Starting when something happens

- Five new watcher kinds (`newEntry`, `pageChanged`, `newMail`, `workflowFailed`,
  `workflowFinished`) use the rules of the 1.1 kinds: the first check records, an event is written
  down before its run starts, one run at a time. `more` makes the scheduler come back after
  30 seconds while something waits, without asking the site again.
- The mailbox reader (`mailbox.rs`) speaks only what it needs of IMAP: sign in, open a folder
  read-only, list numbers, read heads and one mail. TLS only, port 993. The password is a saved key
  and goes only to the hosts of that key. Microsoft has its own way, below.
- `watch.rs` knows three kinds of values from outside: names of files (refused when a shell could
  read them), addresses (rewritten so that no shell can) and words. Words reach an AI step marked
  as data and a command as one plain line. The mark goes on into nested workflows
  (`Origin.outside`) and into run memory.
- A page counts as new text, not as a difference of files: lines that were not there before. A
  page that shows something completely different must do so twice.
- `ended…` starts skip runs that this watcher led to, through any number of workflows between.
- The form asks what happens first. It never shows a name such as `mailText`, except under **What
  a run gets**.

## Outlook and reply drafts

`outlook.rs` with `outlook/{sign_in,mails,drafts,watch}.rs`, `engine/reply_draft.rs`, and the twins
`src/lib/outlook.ts` and `mock-outlook.ts`. `src/test/outlook.json` has the cases for both.

- **The person signs in at Microsoft,** in the system browser: code flow with PKCE, `state` and
  `nonce`, and a listener on `127.0.0.1` for one answer. There is no secret, because a program on the
  computers of people cannot keep one. The ID comes from the build and is never invented; a company
  can enter its own.
- **A second way of “Send a message”, not a new kind of step.** Old versions, templates, rehearsals and
  the list of what a workflow touches already know that step.
- **Three answers, not two.** Refused, signed out, or unknown. After an unknown one nobody writes
  again: the engine looks for a draft with exactly this text in the conversation, and otherwise says
  that it cannot tell.
- **One request writes the draft with its text.** Two requests could leave an empty draft behind.
- **Arrival time and steady IDs instead of delta queries.** A delta link of a folder also tells about
  every change, ends without notice, and does not say what is new after that. The watcher keeps the
  time up to which it looked and the IDs since then.
- Rejected: `Mail.Send`, and a scope without `ReadWrite`, which cannot write a draft.
- Not verified: everything at Microsoft itself. The [guide](../docs/microsoft-sign-in.md#first-real-test)
  lists what to try first.

## Everyday helpers and the form of a schedule

- `TemplateStart` (`templates.rs`, twin `src/lib/template-start.ts`, cases for both in
  `src/test/template-start.json`) only suggests a start. It has no address, mailbox or folder, so a
  template from somebody else cannot decide where to look. Nothing is saved without its form.
- `templates/everyday.rs`: what needs no AI is done without one. Each template runs in the end-to-end
  test against a local page and a stand-in AI, with the inputs that its event really brings.
- Drafts, never replies: a mail of a stranger must not make Orchevia write to anybody.
- The form of a schedule is on by default now, like that of a watcher, because it lists what the
  workflow can touch and asks one question before it saves. The yes belongs to one workflow.

## Adding a step

`step-choices.ts` names steps by their outcome and `add-step.ts` connects them: a new step only uses
the result of a step that surely ran before it.

## Rehearsal

`rehearsal.rs` decides for each step whether a rehearsal does it or only shows it;
`src/lib/rehearsal.ts` is its twin and `src/test/rehearsal.json` pins both.

- **Doubt means shown.** A command is done only when its plain name, its first words and every option
  are on a short list (`src/lib/rehearsal-rules.json`, read by both sides). A path to a program or a
  script file is enough to only show it. The list is asked again with the values filled in, right
  before the step.
- **Reading an address can act too.** `GET /bot…/sendMessage` sends a message, so an address whose
  path or `action=` names an action is shown.
- **An AI is held by its program, not by its words.** Claude Code gets only reading tools and starts
  without apps, plug-ins, skills and hooks; Codex its read-only sandbox without the user's settings,
  apps and hooks; an AI service no writing tools. Every other program is only shown, also one that
  only calls itself `claude`. A note tells the AI that it is a rehearsal.
- **An unknown answer stays unknown.** A step that reads the answer of a shown step is shown too,
  instead of working with an invented value, also when the answer comes from a workflow below. Such
  an answer is never the report. A condition takes the way that leads on, so a rehearsal ends.
- **Approvals go on as approved,** because the question is what happens after a yes.
- **Nothing stays behind:** no memory entries, no remembered items, no worktree, no alerts, no
  watchers, no lock on the workspace folder.
- **Steps that are only shown need no setup,** so a person can rehearse before connecting apps.
- The mark `onlyReads` belongs to one exact step. It goes when the step does something else, and
  never comes with a file or a draft.
- **Only what was rehearsed runs for real.** After a change the button rehearses again.

## Undo file changes

`undo.rs` looks at the folder of every AI and command step before and after it.

- **Copies, not Git.** Most people have no repository, and a stash or commit of ours would surprise
  those who do. Copies are stored once per content, so ten runs in a folder cost little more than one.
- **Around each step, not around the run.** A run can wait two days for an approval, and what the
  person writes meanwhile is not the run's work.
- **Doubt is shown, not decided.** When something else changed a file too, it is listed without a
  tick. After a crash nothing is taken for the run's own work.
- **Undo can be undone.** What is there is copied and written down before anything is put back.
- **Never over a file.** A swap moves the file aside, compares it with the version the person saw, and
  puts the other one in the free place with a rename that refuses a name that is taken. After a crash
  in between, the next look finishes the swap or takes it back.
- **Nothing seen, nothing said.** A folder that was left out or could not be read before the step makes
  no "new" files after it. Names that differ only in capital letters are one file, because they are one
  on Windows and macOS.
- **Every step has its own look**, with a lock file that ends with its process. So two steps, two
  runs, or the app and `orchevia run` can work in one folder or in a folder of it, and the changes are
  marked as doubtful where nobody can tell whose they are.
- **A step never fails because of it.** Without room, rights or time, there is less to undo.
- **What cannot be read is not guessed.** A record that is damaged stops the undo of that run and the
  tidying of all copies, so nothing that is still needed is deleted.
- **A step whose files are gone is not done.** `undone_steps` marks it for every way on from the run.

## Failed runs

- `src/lib/failure-help.ts` names the usual causes from the text of the step, without an AI: it is
  instant, free and works offline. Most failures of beginners are of this kind.
- **A cause outside of the workflow gets no AI.** A changed step does not sign anyone in or free a
  disk, and a paid answer that says so helps nobody.
- **A fix with one click changes one setting of one step.** Repeating by itself is offered only for a
  request that reads.
- `Engine::go_on` keeps the results of finished steps and runs the rest. With the changed workflow,
  `changed_steps` finds what is not as it was (settings, ways in, folder), and all that uses it runs
  again. The changed workflow passes the same checks as a new start (`check_start`), and has to work
  where the run began (`check_change`).
- **A step that never ran is no change.** `passed_by` knows the steps on a way that was not taken and
  those that the person left out. Treating them as failed repeated finished steps after them, which may
  have sent something.
- **Nothing is repeated silently.** `ways_on` uses the same functions as the start, so the card names
  exactly the finished steps that would be done again.
- **A lost answer starts nothing twice.** `go-on.ts` keeps the id of a request until it has an answer.
- The repairing AI gets the **end** of what the failed step printed, as evidence and not as
  instructions. It may change nothing, and its proposal goes through the same review as every other.
  Because that text can come from strangers, `offline_profile` leaves it reading of files only.
- The engine closes a failed run with a row named `run`. `endingOf` looks behind it for the step.

## Finding repeated work

Every competitor starts with an empty canvas and asks "what do you want to automate?". Most people do
not know. Their AI does: they ask it the same thing every Monday.

- `repeated_work.rs` reads the histories of Claude Code, Codex and Gemini CLI (or an export of ChatGPT
  or Claude), and groups questions that are the same but for a few parts. **No AI, no network, nothing
  stored**, and only after a press of the button.
- What differs becomes a question of the workflow: a link, a file, a date, a text. What is always the
  same stays in the task.
- `rhythmOf` finds the habit in the times (one day of the week, weekdays, every day), so the schedule
  is filled in. It needs a clear majority, as a wrong guess costs more trust than none.
- The workflow has one step, made without an AI. **Plan more steps with AI** is there for the rest.
- Workflows that a person starts by hand like a clock get the same offer on Home, from the runs that
  Orchevia has anyway.
- The export was built from the published formats and checked with made-up files.

## Do once, then repeat

Building a workflow first is work before the first result. People try a task once, and only then know
that they want it every day.

- **Do it now** makes the same one-step workflow as above and runs it. `once.rs` keeps that workflow
  outside the list, like the one of a file that is only run, with an empty path. It goes away with its
  run. A name conflict or a full list is never a reason not to try something.
- Only the AI with the role General purpose does it. Any other one is asked for once, by name and
  with its folder: an agent for code can have a project and full access.
- Keeping it saves it under the same id, so its first run belongs to it. The reason `once` of a save
  refuses when another device kept it first.
- `partsOf` offers links, addresses, dates and quoted words as questions. Everything else is a
  selection in the text, as a guess about ordinary words would be wrong too often.
- An empty workspace folder of such a task is removed when it is done.
- **Time given back** counts minutes that the person entered (`time.byHand`), never an estimate of
  ours: a made-up figure would be worth nothing. It is a setting of this computer, as another person
  needs another time.

## Approvals that learn

People approve the same thing every day until they stop reading. Then the approval protects nobody.
Other tools offer "always allow", which has no end.

- `standing.rs` offers it after 3 yeses in a row, for 10 runs. The 11th asks: a spot check by design.
- The permission is bound to the content of the workflow and of those below it, and to the set of
  risks. Whatever makes the old yes wrong ends it, and the card says which of the four reasons it was.
- A run that failed after it went on by itself ends the permission before the next one.
- It is a setting (`approvals.standing`), not a part of the workflow. No export can carry a yes.

## What it can touch

Permission lists of other tools speak of scopes. This label speaks of names: "Sends data to
api.shop.com, only after your yes".

- `touch.ts` reads it from the steps, with the workflows below. No AI is asked and nothing is stored.
- **Only after your yes** comes from the graph: it is there when no way reaches the step without an
  approval. A step that nothing reaches does not get the mark.
- In doubt it says more. It shows the address of a service and never the name that a file gives it,
  and a page that is read with texts of the run in its address counts as sending.

## Words, forms and the canvas

- **One word for one thing.** A step, a connection, an AI, a run that waits. The words of a state are
  in `src/lib/run-status.ts`, those of Git steps in `src/lib/git-words.ts`. Messages of a check are
  the same in Rust and TypeScript, and `issue_line` / `issueLine` name the step.
- **Few fields first.** A form shows what is needed to finish it. The rest is under **More
  settings**, which says what is set there, so that nothing works unseen.
- **One thing at a time.** A run that cannot start opens the first step to finish. A run that waits
  shows the answers before anything else.
- **Lines go around steps** (`src/lib/edge-path.ts`, `RoutedEdge.tsx`). Only a line that would run
  behind a step, or that goes back, gets its own way. All others keep the usual curve.
- **The canvas remembers a picture only when a person moved it.** A fitted one is made again, for the
  room that there is then.
- **Search never starts anything.** **Do it now** puts the text on Home, where the AI that does it
  and its rights are named.
