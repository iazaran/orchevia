# Workflow data model

Workflows are canvas-independent, serializable, versioned JSON. The persisted definition
is the source of truth; node positions are carried along for the editor but execution
depends only on nodes + edges.

## Document

```json
{
  "schemaVersion": 6,
  "id": "wf-...",
  "name": "Sample: Environment Check",
  "nodes": [
    {
      "id": "node-...",
      "type": "command",
      "position": { "x": 80, "y": 180 },
      "config": { "executable": "uname", "args": ["-a"] },
      "label": "Inspect Environment"
    }
  ],
  "edges": [{ "id": "edge-...", "source": "node-a", "target": "node-b" }]
}
```

## Node types (schema v4)

| `type`      | Config                                                                                                                                       | Semantics                                                                                                                                                        |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `start`     | —                                                                                                                                            | Single entry point; exactly one required                                                                                                                         |
| `command`   | `executable` (required unless `scriptFile`), `args[]`, `workingDir?`, `scriptFile?`                                                          | Run a local process, no shell; a script file runs as `<executable or bash> <script> <args…>`                                                                     |
| `approval`  | `message?` (templates ok)                                                                                                                    | Pause the run until approved/rejected; the person reads the message with the run's values                                                                        |
| `agent`     | `agentProfileId` (required), `prompt` (required), `workingDir?`, `timeoutSecs?`, `inputRefs[]?`, `retry?`, `maxVisits?`                      | Run a local AI CLI via an Agent Profile; prompt is a `{{variable}}` template                                                                                     |
| `condition` | `condition` (required: `logic` + `clauses[]`), `maxVisits?`                                                                                  | Branch on a constrained expression; needs `true` + `false` labeled edges                                                                                         |
| `git`       | `gitOp` (required), `workingDir` (required repo dir)                                                                                         | Safe repo ops; lossy states refused                                                                                                                              |
| `github`    | `githubOp` (required), `workingDir` (required repo dir)                                                                                      | PRs, checks, waiting for CI, Actions runs, issues and comments via local `gh`                                                                                    |
| `ticket`    | `ticketKey` (required, templates ok), `mcpServerId` (required)                                                                               | Load a Jira issue or Shortcut story via MCP → `ticket.*` vars                                                                                                    |
| `mcp`       | `mcpServerId` + `mcpTool` (required), `mcpArgs` (templates ok)                                                                               | Call one MCP tool with provenance                                                                                                                                |
| `workflow`  | `workflowId` (required), `workflowInputs?`, `forEach?`, `onItemFailure?` (`stop` or `continue`)                                              | Run another workflow, once or for each item of a list ([details](./execution.md#running-another-workflow-v110))                                                  |
| `http`      | `http` (required: `url`; `method?`, `query?`, `headers?`, `body?`, `auth?`, `keep?`), or `appAction`                                         | Read or send with a web address (1.2.0, [details](./steps-without-ai.md)), or [act in an app](#app-actions-120)                                                  |
| `data`      | `data` (required: `source`, `changes[]`; `read?`, `write?`)                                                                                  | Change a list without AI (1.2.0)                                                                                                                                 |
| `file`      | `file: {action, path, text?, replace?, records?, invoice?}`; `action` is `read`, `list`, `save`, `add`, `record`, `invoice` or `makeInvoice` | Read a file, list a folder, save a text, add to a file, [keep records](#records-in-a-table-v120), or [read, check and make e-invoices](#e-invoices-v120) (1.2.0) |
| `wait`      | `waitSecs` (required, 1 to 43200)                                                                                                            | Pause (1.2.0)                                                                                                                                                    |
| `message`   | `message` (required, templates ok), `subject?`, `sendTo?` (`inbox` or a service id), or `draft?`                                             | Write to the Inbox and the person's own services, or a [reply draft](#reply-drafts-120) in Outlook (1.2.0)                                                       |
| `end`       | —                                                                                                                                            | Terminal node; at least one required                                                                                                                             |

A version refuses a workflow with a type it does not know. Full integration guide: [integrations.md](./integrations.md).

### Reply drafts (1.2.0)

With `draft`, a `message` step sends nothing. It writes its `message` as a draft into the
conversation of a mail in Outlook:

```json
{
  "message": "{{node.answer.output}}",
  "draft": {
    "account": "{{input.mailAccount}}",
    "replyTo": "{{input.mailId}}",
    "all": false
  }
}
```

- `account`: a connected mailbox (`outlook-` and 16 letters) or a `{{variable}}`. `replyTo`: the ID
  of the mail or a `{{variable}}`. `all` addresses everyone who got the mail.
- `subject` and `sendTo` do not go with it. Such mistakes have the code `draft-invalid`. A mailbox
  that is not connected on this computer stops a run before it starts (`reply-mailbox-missing`).
- The output is the text. The structured result has
  `message.draft: { account, id, thread, link, subject, to }`. When nobody can tell whether the draft
  was written, the step fails with `message.draftUnknown: { account, thread, notBefore }`.

### App actions (1.2.0)

With `appAction`, an `http` step does one ready action in a [business app](./business-apps.md). It
has no `http` then:

```json
{
  "appAction": {
    "app": "odoo",
    "action": "create-invoice-draft",
    "account": "My company",
    "fields": {
      "customer": "{{node.find.id}}",
      "due": "2027-01-31",
      "lines": "[{\"description\":\"Consulting\",\"quantity\":\"2\",\"price\":\"90\"}]"
    }
  }
}
```

- `app` and `action` are ids of `src/lib/business-apps.json`. `account` is the name of a connection
  on this computer, or the address of a Microsoft account. It is never a key.
- Every value in `fields` is a text and can hold `{{variables}}`. `lines` takes a JSON list, or the
  output of a step that gives one. `most` limits a list (1 to 1000, usually 100).
- A missing field and an unknown action have the code `http-invalid`. A connection that is not on
  this computer is a warning in the editor and stops a run before it starts
  (`app-connection-missing`).
- The output is JSON: a list, or one object. When exactly one thing was found or made,
  `{{node.<id>.<value>}}` holds each value of it, such as `id`, `number`, `customer`, `total` or
  `link`. A list also has `count`, and `note` (since 1.3.0), which says what is missing in the list,
  such as that the app has more. `text` is the result in lines that a person reads.
- The structured result has `app: { app, action, account, company, values }`.
- Version 1.1.1 and older refuse such a workflow, because they do not know the `http` step.

### Where steps run

A Command or Agent step runs in its own `workingDir` when set, else in the
workflow's `defaults.repoDir` (the project folder). With neither, it runs in the
workflow's **workspace folder**, `<workspace root>/<Workflow name> (<id>)`, created on
the first run (never by a dry run). The workspace root is `~/Documents/Orchevia`
(or `~/Orchevia` without a Documents folder) unless Settings → Tools & folders → Workspace saves
another absolute path (`workspace.root`). The folder name keeps letters, digits,
spaces and `-_.()+`, turns anything else into `-`, drops leading dots and is cut
at 80 characters; `(<id>)` is the last six letters or digits of the workflow id,
so two workflows with the same name (two uses of one template) never share a
folder. Before 0.4.0 such steps ran in the app's own folder. Codex
steps whose folder is outside any Git repository get `--skip-git-repo-check`.
Git and GitHub steps always need a repository. The folder is recorded when a
run starts (a recovery keeps the failed run's), so changing the root or renaming
the workflow never moves a run that is waiting. While a run of a workflow is open
in its workspace folder (running or paused), another run of it is refused; dry
runs are not. A workflow that relied on the folder the app was launched from needs
its project folder set.

Templates that take a file (Translate a Document, Spreadsheet Insights) first copy
it into `inputs/` in the step's folder, print the copy's absolute path for the
agents, and never replace a different file already there: the copy takes a new
name (`inputs/2-sales.csv`), is created exclusively, and links are not followed.
Video templates accept a local file only.

### Run outputs

Runs → **Files** shows deliverables from Command and Agent steps. For a new
workflow, tell the step to create `outputs/{{run.id}}/` in its working folder
and put only finished results there. Each run gets a distinct name, even when
several runs share a workspace. Use the same path in later steps that read the
result. Keep temporary files and copied inputs outside that directory.

For example, a Command step can write a report using these settings.

```json
{
  "executable": "sh",
  "args": [
    "-c",
    "mkdir -p \"$1\" && printf 'Done\\n' > \"$1/report.txt\"",
    "orchevia",
    "outputs/{{run.id}}"
  ]
}
```

If a file must stay elsewhere in the step folder, the step can print
`Output: reports/final.csv` on its own line for each returned file. A JSON
result can name files with `{"outputs":["reports/final.csv","proof.png"]}`.
Keep the original output format when another step relies on it. A command
can also declare its destination with `--output reports/final.csv`.

Older workflows can still return named files. Orchevia recognizes explicit
Agent requests such as `Write report.md`, the file lists requested by older
creator templates, and literal Command writes such as `> outputs/result.csv`.
A shared `outputs/` folder or a recent change alone does not identify a result.
A requested screenshot, JSON file, patch or log follows the same rules as any
other deliverable.

Files that changed without being named are listed under **Other changed files**
in the run. Orchevia looks for them only when you open that list, because other
programs can change files in the same folders.

The app checks that a file changed during this run and still resolves inside
the step folder. It skips links, hidden entries, Git metadata including bare
repositories, copied inputs in `inputs/`, package locks, caches, build and
dependency folders, and temporary files. A dry run returns no local files.
The panel flags a missing named result as unavailable. If someone rewrites
the file after the run, it drops out of the earlier run. **Refresh** checks
the original paths again.

The panel shows up to 12 tiles at first. **Show all outputs** expands the
same verified list, capped at 300 files, newest first. Preview text and
Markdown up to 512 KiB and images, audio, video and PDFs up to 20 MiB.
**Save a copy** copies the complete file to a location you choose, including
files too large to preview. **Open** uses the default app for supported
documents and media. **Show in folder** reveals the original. Orchevia
checks the output again for each action.

### A start in a template (v1.2.0)

A template file can say how its workflow starts by itself. The person still decides, and
fills in the rest (the mailbox, the address, the folder).

```json
{ "by": "time", "at": { "kind": "daily", "hour": 8, "minute": 0 } }
```

```json
{ "by": "event", "kind": "newMail", "words": "invoice, receipt", "folder": true }
```

`at` is a schedule that repeats. `kind` is one of the watcher kinds. `words` fits messages, mails,
entries and pages, `pattern` files, and `folder` asks for the folder to watch or the folder for
the files of a mail. Anything else is refused, and so is text that looks like a credential.
Versions before 1.2 ignore the field.

### Where a template gets its list from (v1.3.0)

A built-in template can take its list from a business app instead of a table file. Its `sources` name
each app, the `nodes` that then take the place of those with the same id, and the inputs that nobody
has to fill in (`leavesOut`). The person chooses in the setup, and the new workflow has only the
chosen steps. Exports leave `sources` out, and an import ignores it.

### Records in a table (v1.2.0)

```json
{
  "action": "record",
  "path": "~/Invoices.csv",
  "text": "{{node.read.output}}",
  "records": {
    "fields": [
      { "name": "Source", "type": "source" },
      { "name": "Supplier", "type": "text", "key": true },
      { "name": "Number", "type": "text", "key": true },
      { "name": "Date", "type": "date", "required": true, "max": "today" },
      { "name": "Amount", "type": "amount", "required": true, "max": "5000" },
      { "name": "Currency", "type": "currency", "required": true }
    ],
    "decimals": "comma",
    "dates": "dayFirst",
    "ask": true
  }
}
```

- `type`: `text`, `whole`, `amount`, `currency`, `date`, `yesNo` or `source`. A `source` is never
  compared and never a key.
- `key`: these fields together tell one record from another. At least one is needed, and a key is
  always required.
- `min` and `max`, for `whole`, `amount` and `date`: outside of them an entry is unusual and waits. A
  date can be `today`, also as `aujourd'hui`, `vandaag`, `heute` or `hoy`.
- `decimals` (`comma` or `point`) and `dates` (`dayFirst` or `monthFirst`) say how the source writes
  them. Without them, a value that can mean two things waits.
- `ask`: new entries wait too.

The result is JSON with `summary`, `table`, `added`, `alreadyThere`, `toReview`, `decidedBefore`,
`records` (the added ones) and `review` (those that wait, with the reason). Entries that wait are in
the table `record_entries` of the database. They stay there when a run is deleted, and what you
typed for an entry is used when it comes again.

An entry with `toCheck` (a text or a list of texts) waits for a person with these sentences.

### E-invoices (v1.2.0)

```json
{
  "action": "invoice",
  "path": "~/Bills",
  "text": "{{node.orders.output}}",
  "invoice": { "rules": "peppol", "earlier": "~/Invoices.csv" }
}
```

```json
{
  "action": "makeInvoice",
  "path": "Invoice {{run.date}}.xml",
  "text": "{{node.order.output}}",
  "invoice": {
    "form": "cii",
    "own": { "supplier": "Molenbos Print BV", "supplierVat": "BE0123456749" }
  }
}
```

- `invoice` reads a file, a folder, or a JSON list of files. `text` is what the invoices are compared
  with, `rules` is `auto` (without it) or `peppol`, and `earlier` is a table with earlier invoices.
- `makeInvoice` makes one file from `text`. `form` is `peppol` (without it) or `cii`. `own` is what is the
  same on each invoice: `supplier`, `supplierVat`, `supplierCompanyNumber`, `supplierStreet`,
  `supplierPostcode`, `supplierCity`, `supplierCountry`, `supplierPeppol`, `supplierContact`,
  `supplierEmail`, `supplierPhone`, `account`, `currency` and `terms`. It holds no values of the run.

A web step sends one with `"invoice"`, the path of the file:

```json
{
  "url": "https://api.example.com/send",
  "method": "post",
  "invoice": "{{node.make.output}}",
  "body": {
    "type": "json",
    "text": "{\"to\": \"{{invoice.receiver}}\", \"file\": \"{{invoice.base64}}\"}"
  }
}
```

The file is checked with the Peppol rules first. `{{invoice.…}}` has `xml`, `base64`, `number`, `sender`,
`receiver`, `process`, `documentType` and `fingerprint`. What they mean is in
[E-invoices](./e-invoices.md).

### Times and answers in a condition (v1.5.0)

`>`, `>=`, `<` and `<=` also compare two times of a day, such as `08:30` or `18:00`.

`right` is a text, also when it looks like `{{input.closes}}`. With `"variable": true` it is the value of
one answer of the start form or of the run, such as `{{run.weekday}}`. Nothing else may stand beside it, and the
result of a step is not allowed there (`condition-unknown-ref`).

```json
{
  "left": "run.time",
  "op": "greaterOrEqual",
  "right": "{{input.closes}}",
  "variable": true
}
```

In the text form, `run.time >= {{input.closes}}` takes the value and `run.time >= "{{input.closes}}"` the
text. Versions before 1.5.0 ignore `variable` and compare with the text. A number that is blank, or written
in another way than `12`, `-0.5` or `1e3`, fails the step.

### Strict PASS or FAIL conditions (v1.1.0)

A clause with `"op": "equals"` and `"strict": true` accepts only `PASS` or `FAIL`
from its variable. Spaces and line breaks around the word do not count; any other text
fails the step. `right` must be `PASS` or `FAIL` (`condition-verdict-invalid`).

```json
{ "left": "node.review.output", "op": "equals", "right": "PASS", "strict": true }
```

The text form is `node.review.output verdict PASS`. Imports and AI drafts may also
write `"op": "verdictIs"`. Versions before 1.1.0 ignore `strict` and compare the text.
Generated workflows use it for new steps that compare a whole AI reply with `PASS` or
`FAIL`. Conditions you already have do not change.

### Checking facts (v1.2.0)

`check` is the last change of a `data` step. Only `take` can stand before it, and `write` stays
`auto`. The output is `PASS` or `FAIL`.

```json
{
  "op": "check",
  "about": "{{input.guest}}",
  "sources": [
    { "name": "Bookings", "text": "{{node.bookings.output}}", "at": "2027-05-01" },
    { "name": "Rules of the house", "from": "file", "text": "~/Hotel/rules.txt" },
    { "name": "Booking files", "from": "folder", "text": "~/Hotel/bookings" },
    { "name": "Mails", "from": "mail" }
  ],
  "rules": [
    {
      "says": "Do not offer discounts",
      "never": "discount",
      "exceptConfirmed": true,
      "source": "Bookings"
    }
  ],
  "pass": ["unclear"]
}
```

- `from` is `text` (default), `file`, `folder` or `mail`. `theirs: true` marks a text of the
  customer, which confirms nothing. At most 20 sources and 50 rules.
- `at` is a day, such as `2027-05-01`, or a time with its zone, such as
  `2027-05-01T09:00:00+02:00`. A time without a zone is newer only when it is surely newer in every
  zone.
- `never` is `discount`, `free`, `refund`, `guarantee`, `availability`, `price`, `date`, `time` or
  `words`, with the list `words`.
- `pass` lists verdicts that pass besides `supported`: `contradicted`, `unclear`, `outdated`,
  `notSupported`. A rule that is broken and a source that takes the whole matter back never pass.

Each item of `claims` has `kind`, `words`, `start` and `end` in UTF-16 units, `value`, `verdict`,
`key`, and when there are any `why` and `passages` with `source`, `words` and `at`.

### Picked values and fields (v1.2.0)

`{{node.<id>.output.<field>}}` is one field of a step whose last result is a JSON object, also in
a code block. Fields inside others have dots (`customer.name`). Names keep their letters, so
`{{node.read.output.Prénom}}` works. Up to 100 fields, three levels deep, of a result of at most
65,536 characters. A field of a result from outside is treated like the whole result: it cannot
get into a script or a command.

A Data step with the change `pick` makes such an object without AI:

```json
{
  "data": {
    "source": "{{input.text}}",
    "read": "text",
    "changes": [
      {
        "op": "pick",
        "values": [
          {
            "name": "status",
            "from": { "place": "part", "number": 1 },
            "known": ["Confirmed"]
          },
          { "name": "guest", "from": { "place": "after", "text": "Name:" } },
          {
            "name": "total",
            "from": { "place": "line", "number": -1 },
            "shape": "number"
          }
        ],
        "usual": ["Name"]
      }
    ]
  }
}
```

- `from`: `after` (`text`), `part` (`number`, `by`, `line`), `between` (`after`, `before`),
  `word` (`number`, `line`), `line` (`number`), `field` (`path`) or `all`. Numbers count from 1,
  and from the end below zero.
  A `path` of the form `["Invoice no."]` is one name as it stands, with its points and brackets.
- `shape`: `text` (default), `number`, `money`, `currency`, `date`, `time` or `done`. `write`: `asIs` (default), `capital`,
  `small`, `large` or `plain`. `done` gives `yes` or `no`: `known` then lists more words that mean a yes,
  a date is a yes, an empty value is a no, and everything else is a problem.
- `number` and `money` take a number in JSON as it is: `1.234` without quotes is never 1234, whatever
  `decimals` says.
- `money` is an amount that keeps its currency: `1250.50 EUR`. The currency comes from the text or from
  the first value of the shape `currency` beside it. When the two name different ones, that is a problem.
- `known` lists the only values that are right. `optional` allows a missing one. `lead` is written in
  front of a value, and only when there is one.
- `expected` belongs to a field that somebody chose by its name: when no field has this name, that is a
  problem, also with `optional`. An empty field is not the same as one that is gone. A table that has
  only its first line has no item that could say so, so there the step fails.
- `usual` lists the only other words that a text has. Everything else is a problem.
- `strict` lets the step fail when there is a problem, so nothing goes on with half a text.
- `decimals` and `dates` say how the texts write numbers and dates, as in
  [records](#records-in-a-table-v120).

The result has every value and `problems`, which is empty when nothing is wrong. With another
`read`, each item of the list gets its values, its `text` and its own `problems`.

### Dates, sums and two lists (v1.2.0)

Three changes of a Data step work on every item, without AI:

```json
[
  { "op": "days", "field": "due", "to": "left" },
  {
    "op": "calc",
    "left": "price",
    "how": "times",
    "right": "quantity",
    "to": "sum",
    "places": 2
  },
  {
    "op": "match",
    "with": "{{node.invoices.output}}",
    "read": "csv",
    "pairs": [
      { "own": "text", "other": "number", "how": "has" },
      { "own": "amount", "other": "amount", "how": "amount" }
    ],
    "take": [{ "from": "customer" }]
  }
]
```

- `days` counts the days from the day of the run until the date in `field`. `since: true` counts the
  days since then. The date has to look like `2026-12-31`.
- `calc` takes `how`: `plus`, `minus` or `times`. `places` rounds to 0 to 6 decimals. A result with
  three decimals, such as 1.234, is written as `1.2340`, so that no later step takes it for 1234. `pick`
  does the same.
- `match` compares each item with the list `with`. `how` of a pair is `same` (default), `amount`,
  `inside` (the own value stands inside of the other one) or `has` (the other way round). Each item gets
  `match`: `sure` when everything fits exactly one entry, `unclear` when only a part fits or several
  entries do, else `none`. `why` says what a person has to look at. `take` copies fields of a sure entry.
- An amount with another currency is another amount. When only one side names a currency, or an entry
  has `problems` of its own, the match is `unclear`. The same sign on both sides, such as `$` and `$`,
  is the same currency: both tables belong to the same person.
- `calc` and `sum` keep the currency. Two currencies in one calculation give an empty field, and a sum
  over several currencies gives one sum for each: `70 USD + 20 EUR`.
- A value that is missing or not clear gives an empty field and never a guess.
- Columns of a table that have the same name are called `Price (1)`, `Price (2)`.
- `total` takes `places` too, and `text` takes `empty`: the text when the list has no items.
- `text` takes `local`: the fields with a date or a number that the text shows as people write them, in
  the [language of the results](#the-language-of-the-results-v120), such as `["due", "amount"]`. Only
  `2026-12-31` and plain numbers change. `1.234` stays, because it can mean two amounts. `item` is the
  whole item of a list without fields.
- `pick` finds a field by its name. In a workflow with a language of the results, a table may name a
  column that the ready-made templates know, such as `Customer`, in one of the five languages. The exact
  name comes first. When it is empty and another column that fits has a value, `problems` says so.
  For `done`, all of these columns are read: `problems` says so when the exact one is empty or a no, and
  another one is a yes, or when the exact one is empty and another one is neither yes nor no.
- `why` and `problems` are in the language of the results. `keep` and a condition of a later step find
  such a reason in any of the five languages, as a whole sentence (`Nothing fits.`) or up to its colon
  (`Only a part fits`).

### Script files

A Command step can run a script file instead of a long `bash -c '…'` argument:

```json
{
  "type": "command",
  "config": { "scriptFile": "scripts/ci.sh", "args": ["--fast"], "workingDir": "/repo" }
}
```

The step runs `<executable, or bash when blank> <resolved script> <args…>`, so
`executable` is the interpreter ("Run with": `python3`, `node`, `sh`…). A
relative `scriptFile` resolves against the step's working folder: its own
`workingDir`, else the workflow's `defaults.repoDir`. `~/` is your home folder
and absolute paths are used as they are. The path is never templated (pass
values as `args`, which render like any other argument). The script needs no
execute permission. A missing or unreadable file fails the step with an error
naming the resolved path. Run details, dry runs and the "Save this command to
the project playbook" control all show the real program and arguments.

In the inspector, a Command step offers **Command** or **Script file**. Switching
keeps everything: `bash scripts/ci.sh --fast` becomes script `scripts/ci.sh`
with argument `--fast`, and back; any other command keeps its executable and
arguments and waits for a script path.

## Generated native operations

The generation proposal uses the same tagged operation objects as the stored
workflow. A generated Git or GitHub node must name a supported operation in
`config.gitOp` or `config.githubOp`; the label alone never selects the action.
The compiler rejects missing or unknown operations for the generator's repair
flow. It uses the existing workflow validator for required operation fields.

```json
{"type":"git","config":{"gitOp":{"op":"branchCreate","name":"feature/x"}}}
{"type":"github","config":{"githubOp":{"op":"createPr","title":"Feature x","base":"main","head":"feature/x","draft":true}}}
```

The [Motif templates](scheduling.md#motif-change-reports) use
`{"op":"activity"}` for a bounded, read-only change report. This operation
restricts the entire workflow to one activity source, routing and at most one
fresh Claude Code summary. Choose it only for dedicated reports. The optional
`motifWorkflow`, `motifGitHub` and `motifLimit` values must be declared to
use them. Export to n8n marks the local report and briefing as placeholders.

Git push has no native `GitOp` variant; the GitHub operation `pushBranch` does it.
A Command node with `executable: "git"` and explicit `args` is for what that
operation cannot do; it is classified as a remote write. A newly created local
branch needs a push before `createPr`. Generated MCP nodes preserve `mcpArgs` when supplied, while
the selected server and argument names need inspection on the canvas. Generation
prefers Agent Profiles for AI work but honors a goal that explicitly excludes
Agent nodes. Such a Command bypasses Agent Profiles and is flagged in preview.
Accepting a generated workflow saves it for editing; it never runs the graph.

## Steps around a review on GitHub

Four operations of `config.githubOp` (schema stays 6). `number` is optional: 0 or
absent is the `prNumber` run input, else the open pull request of the current branch.

| `op`                  | Fields                                                                                       |
| --------------------- | -------------------------------------------------------------------------------------------- |
| `pushBranch`          | `allowMain` (optional): also the main branch of the project                                  |
| `askReview`           | `reviewers` (required text), `again` (optional): also who reviewed an older commit           |
| `waitReview`          | `reviewer` (optional, absent is anybody), `goOn` (optional): the end of the time is a result |
| `answerConversations` | `answers` (required text, a JSON list), `markSolved` (optional)                              |

- Missing texts are `github-reviewers-required` and `github-answers-required`.
- `pushBranch`, `askReview` and `answerConversations` publish. `waitReview` only reads.
- `{{node.<id>.decision}}`, `{{node.<id>.open}}` and `{{node.<id>.conversations}}` exist only
  for `waitReview`. What they mean is in [integrations.md](./integrations.md).
  Versions before 1.3.0 do not know these operations and refuse a workflow with one of
  them, as a file and from a paired browser. In a data folder that such a version opens,
  the workflow is left out of the list and is not changed.

## A worktree for each run (v1.1.0)

- `defaults.worktree` (optional boolean, off when absent): each run works in its own
  Git worktree of the project folder's repository. The saved workflow and the run's
  snapshot keep the original folders. The run records its folder in
  `execution.worktree` (`repo`, `path`, `owner`, then `note`, `kept` or `removed`). A
  run in the folder of the run that started it has `shared: true` and the `owner` of
  that run.
- `defaults.worktreeFresh` (optional boolean, v1.3.0, off when absent): that worktree starts
  from the newest state of `defaults.branch` on the server, or of the server's main branch
  when there is none or a `branchCreate` step makes it. Orchevia fetches it before the first
  step, and the run stops there when that fails. Without `defaults.worktree`, validation
  refuses it (`worktree-fresh-alone`). An older version ignores it and starts from the last
  commit on the computer.
- Validation refuses `worktreeAdd` and `worktreeRemove` steps in such a workflow
  (`git-worktree-managed`).
- No schema bump: older versions ignore the field and run in the project folder.

See [a worktree for each run](./integrations.md#a-worktree-for-each-run-v110).

## The language of the results (v1.2.0)

- `defaults.language` (optional string): `automatic`, `en`, `fr`, `nl`, `de` or `es`. `automatic`
  asks each AI to reply in the language of the message that it answers, and to write what is for
  the person in the language of the app. The other values ask for one language in everything.
- `language` in the `config` of an AI step: the same values, for this step only
  (`answer-language-misplaced` on other steps, `answer-language-invalid` for other values).
- Absent: nothing is said about the language, and the texts that Orchevia writes into results stay
  English. Workflows from before stay like this. New ones get `automatic`.
- What an AI step was asked is in its result as `language` (`wanted`, `app`, `found`, `unclear`).
- No schema bump: older versions ignore both fields.

See [language of the results](./languages.md#language-of-the-results).

## Rules for every AI step (v1.3.0)

- `defaults.aiRules` (optional string, at most 8,000 characters): what every AI of this workflow
  keeps to. It goes before the task of each AI step. It may use `{{input.<name>}}` of a declared
  input, `{{run.date}}`, `{{run.time}}`, `{{run.weekday}}`, `{{run.id}}`, `{{workflow.name}}` and `{{workflow.id}}`. The result of a
  step is refused, because the first step has none (`ai-rules-invalid`, also when it is too long).
- `skipAiRules` in the `config` of an AI step (optional boolean): `true` leaves the rules out there
  (`step-settings-misplaced` on other steps).
- A workflow that a step runs has rules of its own, and does not get the ones of the workflow above.
- No schema bump: older versions ignore both fields.

See [the rules of a workflow](./agents.md#the-rules-of-a-workflow-v130).

## Memory (v0.5.0)

- `defaults.memory` (optional string): the memory runs continue unless the start
  form picks another or none. It may use `{{input.<name>}}` and
  `{{workflow.name}}`/`{{workflow.id}}`; a name that needs a blank input
  resolves to no memory.
- `includeMemory` (AI steps, optional boolean): `false` leaves the run's memory
  out of that step's prompt.
- Validation warns (`memory-name-invalid`) when `defaults.memory` uses a
  variable other than a declared input, `workflow.name` or `workflow.id`, spans
  lines, or (without variables) exceeds 80 characters.
- Run option `memory` (string): the memory for one run, by name; blank means
  none, absent uses `defaults.memory`. The run records what it read in
  `execution.memory` (`id`, `name`, `text`).

Neither needs a schema bump: older workflows have no memory. See
[run memory](./run-memory.md).

## Steps that are not finished (1.2.0)

- `unfinished` (every step but `start`, `end` and `approval`, optional text of at most 2,000
  characters): what is missing in this step. Every kind of run stops there and says it: also a
  rehearsal, a start by itself, a run that goes on after a failure and a run that another workflow
  starts. The step does nothing, the failure way is not used, and nothing after it runs.
- Its other settings may be incomplete. Validation warns with `step-unfinished`, and refuses a text
  that is empty or too long, or one on a step that cannot have it, with `step-unfinished-invalid`.
- A `command` step that is not finished has no `executable` and no `scriptFile`. A command that came
  from a file waits in `args`, program first, until the person takes it over. So a version that does
  not know this setting has nothing to run.

The [import from n8n](./integrations.md#steps-that-are-not-finished) uses it. No schema bump: a
workflow without it works as before.

## Questions before a step starts (v0.5.3)

- `askQuestions` (AI steps, optional boolean): `true` lets the step ask the
  person running it before it works. Its prompt then ends with the
  `orchevia-questions` protocol; a reply ending with that block is recorded as
  an `asking` row and the run waits for an `answered` row. See
  [questions from an AI step](./execution.md#questions-from-an-ai-step-v053).
- `maxQuestionRounds` (AI steps, optional integer 1–10, default 3): how many
  rounds of questions one visit of the step may ask. Validation refuses
  (`agent-question-rounds-invalid`) a value outside 1–10 or one set without
  `askQuestions`.
- Question rows never feed `{{node.<id>.output}}`, context references, memory
  or reports; the step's next result does.

No schema bump: older workflows never ask.

## Checks from corrections (v1.2.0)

- `checks` (AI steps, optional list, at most 20): rules that every answer of the step has to keep.
  Each has `says` (the rule in words, at most 300 characters, which the AI reads) and `test`:
  `{"kind": "told"}`, `{"kind": "without" | "with" | "starts" | "ends", "words": ["…"]}`,
  `{"kind": "atMost", "count": 120}`, or
  `{"kind": "promise", "never": "discount", "confirmedBy": ["{{input.booking}}"]}`. `never` is
  `discount`, `free`, `refund`, `guarantee`, `availability`, `price`, `date` or `time`. A text in
  `confirmedBy` that comes from the mail of a run confirms nothing. This includes all that a step without
  AI makes from the mail or finds with it, also in a workflow below.
- `unless` (optional list of words): the check does not count when a text that the step gets has one.
- `off: true` keeps the check without using it.
- Validation refuses a wrong check with `step-checks-invalid`. See
  [Turn a correction into a check](./execution.md#turn-a-correction-into-a-check-v120).

No schema bump: a workflow without checks works as before.

## A second opinion (v1.2.0)

- `secondOpinion` (AI steps, optional): other AIs check the answer before the next step gets it.
  - `by` (required list): the ids of one to three AIs, each once.
  - `rounds` (optional integer 1 or 2, default 1): how often a disagreement goes back to the first AI.
  - `whenOpen` (optional): `ask` (default) waits for the person, `goOn` notes the disagreement, `fail`
    lets the step fail.
- Validation refuses a wrong setting with `step-second-opinion-invalid`. A run does not start when one of
  these AIs is gone or cannot be held to only reading.
- In a run, the first answer, each opinion and each reply are `checked` rows with
  `structured.secondOpinion.part` (`answer`, `opinion`, `reply`). They count as AI attempts and never feed
  `{{node.<id>.output}}`. The question to the person is an `asking` row (`asks`), and the row that counts
  has the part `result` with all opinions and what Orchevia found.
- Files of the portable format name these AIs by their names instead of their ids. When a computer has no AI
  with such a name, the step says so.

No schema bump: a workflow without it works as before. See
[Let another AI check the answer](./second-opinion.md).

## Agent prompt variables

Templates support `{{dotted.path}}` placeholders (no expressions, no eval):

- `{{workflow.name}}`, `{{workflow.id}}`
- `{{run.date}}` — the day the run started, as `2026-12-24` (1.2.0)
- `{{run.time}}` — the time it started on this computer, as `08:30` (1.5.0)
- `{{run.weekday}}` — the day of the week in English, as `Monday` (1.5.0)
- `{{run.id}}` — the current run's unique ID, also available in Command arguments
- `{{input.<name>}}` — declared workflow inputs (merged defaults + run values)
- `{{node.<id>}}` / `{{node.<id>.output}}` — stdout of a completed upstream node
- `{{node.<id>.output.<field>}}` — one field of a result that is a JSON object ([details](#picked-values-and-fields-v120))
- `{{node.<id>.status}}`, `{{node.<id>.exitCode}}`, `{{node.<id>.severity}}`,
  `{{node.<id>.visits}}` (completed visit count, useful for loop exits)

- `{{node.<id>.report}}`, `{{node.<id>.claims}}`: what a step that checks facts found, in words and
  as JSON (1.2.0)

Missing variables fail the node with a clear message listing the names.
`\{{` renders a literal `{{`. See [agents.md](./agents.md).

## Validation

Errors block execution; warnings don't. Current rules:

- exactly one `start`, at least one `end`
- edges reference existing nodes; no self-loops
- command nodes require a non-empty `executable` or a `scriptFile`; a
  `scriptFile` must not be blank or contain `{{`, a relative one needs a working
  folder (node `workingDir` or `defaults.repoDir`), and only Command nodes may
  set it; a shell (`bash`, `sh`, `zsh`…) whose `-c` script holds `{{node.…}}` or
  `{{ticket.…}}` warns (`command-shell-run-data`): pass the value after the
  script instead
- agent nodes require an `agentProfileId` (or a well-known `agentRole`; other
  roles warn) and a non-empty `prompt`; `timeoutSecs` must be 1–43200 when set;
  `inputRefs` must reference existing nodes
- condition nodes require a non-empty `condition` and one `true` + one `false`
  outgoing edge; `true`/`false` labels elsewhere are errors; unknown labels warn
- Git/GitHub nodes need an operation and a folder (node `workingDir` or
  `defaults.repoDir`); branch, path, message, title and body fields must be
  filled, and a blank branch or PR head uses `defaults.branch` when it is set
- a GitHub `runWorkflow` step needs a workflow (`github-workflow-required`), and its
  artifacts folder must be relative and inside the repository
  (`github-artifacts-dir-invalid`); a blank `ref` uses `defaults.branch`
- `retry.maxAttempts` 1–10, `retry.delayMs` ≤ 60000 (Command and Agent nodes);
  `timeoutSecs` 1–43200; `maxVisits` 1–100
- cycles need a `condition` on the loop and `maxVisits >= 2` on cycle nodes
- prompt/condition/session-group variable refs must resolve (`workflow.*`,
  declared `input.*`, `ticket.*`, existing `node.*`); inputs need valid unique
  names
- an approval's `message` takes the same variables. A name that is not there is only a
  warning (`approval-unknown-variable`) and stays in the text, because an approval never
  fails. The text is cut after 2,000 characters
- inputs may carry `description` (help text, ≤ 500 characters), `multiline: true`
  (a text area in the start form) and `options` (≤ 50 distinct, non-blank choices of
  ≤ 200 characters; a `default` must be one of them), otherwise
  `input-settings-invalid`; a run started with a value outside an input's `options`
  is refused (`input-choice-invalid`)
- inputs may carry `kind: "file"` or `kind: "folder"` (since 0.5.2): the start form
  adds a Browse button, and the input takes neither `options` nor `multiline`
  (`input-settings-invalid`). When a run starts, its value loses surrounding quotes,
  a `file://` URI becomes its path and `~/` the home folder; a full path that names
  nothing, or a folder where a file is asked for, refuses the run
  (`input-path-missing`). So does a path with a space at its end, which would be the path
  of another file without it. Only a `default` may have one too many, as long as no file has
  that name. For a relative one, the folders in which the steps work are looked at. Other relative
  paths are left to the steps.
- `kind: "files"` (since 1.2.0) asks for up to 200 files. A run keeps them as a JSON list,
  such as `["/home/me/a.pdf","/home/me/b.pdf"]`; a value with one path in each line works
  too. A `file` step whose `path` is exactly `{{input.NAME}}` reads the texts of all of
  them, each below its name, and a `workflow` step can go through them with `forEach`.
- runs additionally require the referenced profile to exist and its CLI to be on
  `PATH` (checked at start; missing tools fail with `agent-cli-unavailable`)
- a `workflow` node needs a `workflowId` (`nested-workflow-required`) that is not its
  own workflow (`nested-workflow-loop`); `forEach` must not be blank when it is set
  (`nested-list-required`); `{{item}}` and `{{itemIndex}}` exist only in the values of
  a step with a list (`nested-variable-unknown`); these fields belong to no other
  node (`nested-settings-misplaced`)
- with the other workflows at hand, `nested-workflow-missing`, `nested-workflow-loop`,
  `nested-workflow-depth`, `nested-workflow-invalid`, `nested-input-missing` and
  `nested-input-unknown` are errors as well; `src/test/nested-parity.json` pins both
  sides
- unreachable-from-start nodes → warning; dead-end non-`end` nodes → warning
- unknown future `schemaVersion` → hard error (“please update Orchevia”)

The editor's instant checks (`validateWorkflowLocal`) and the backend's
authoritative ones (`validate_workflow`) report the same codes: each issue has
a `code`, `severity`, and the `nodeId` and/or `edgeId` it is about. The shared
fixture `src/test/validation-parity.json` lists every code and runs on both
sides. Checks that need the database or `PATH` (profiles, CLIs, MCP servers,
required run inputs) only happen when a run starts; the fixture lists them as
exemptions.

## Execution semantics

- Deterministic DAG scheduling: independent ready nodes run in definition order,
  with up to four concurrent nodes. Joins wait for active incoming paths. Cycles
  require a Condition guard and bounded visits.
- Non-zero exit codes fail the run at that node; later nodes are skipped.
- Approval nodes pause durably; resume continues with remaining nodes.
- Agent nodes (v2): render the `prompt` template against workflow vars + completed
  upstream outputs, build adapter argv (`claude -p …` / `codex exec … -`, prompt on
  stdin), validate the working directory, then run like a command with the
  node/profile timeout.
- v3 engine: DAG scheduling with fan-out/fan-in joins, condition branches
  (`true`/`false` edges), `failure` recovery edges, bounded retries with backoff,
  guarded loops (`maxVisits`), typed workflow inputs, and structured results
  (`attempt`, `durationMs`, `structuredJson` with severity/branch extras).
  Full contract: [execution.md](./execution.md).
- v4 integrations: `git`/`github`/`ticket`/`mcp` nodes execute through local
  adapters (`git`, `gh`, MCP stdio) with provenance in `structuredJson` and
  `ticket.*` aliases from the latest ticket result. Guide:
  [integrations.md](./integrations.md).
- Cancellation sets a flag checked between nodes and kills an in-flight child.

The `workflow` node (1.1.0) keeps schema version 6: versions before 1.1.0 refuse a
file with a step type they do not know, and never run a part of it. In a data folder
that such a version opens, the workflow is left out of the list and is not changed.

## Migrations

`migrate_workflow` in `crates/core/src/workflow.rs` upgrades older documents
(`0 → 1 → 2 → 3 → 4`; version-only bumps since new fields are
optional with defaults). Rules: never silently drop unknown executable
semantics; reject unknown node types at validation; keep migrations covered by
serialization round-trip tests.

## Simple workflow documents

The JSON editor defaults to a developer document with `version: 1`, `name`,
`nodes` (`key`, `type`, `label`, `config`), `edges` (`from`, `to`, optional
`label`), and optional `inputs`/`defaults`. Canvas positions and machine IDs
stay in the runtime definition. Unchanged keys preserve existing IDs and
positions; update edges and `node.<key>` references when renaming a key.
Agent selections use `role` and optional exact `profileName`. Duplicate
profile names require setup. A `profileName` this computer does not have falls
back to the step's `role`, or to the role the name ends with ("Claude Code —
Analyst" → analyst, "Claude — Fast review" → fastReview); only a missing name
with no role to fall back to is an error. Saving or importing such a workflow
in the app first offers to create the missing helpers (v0.6.1). Advanced JSON retains the complete schema-v6
definition; legacy workflow and template files remain importable. Template
exports use the simple document while preserving template metadata.

Files in a [project folder](./project-workflows.md) use this document too, with one
addition: `.` and `./folder` in `defaults.repoDir` and `workingDir` mean the project
folder and a folder in it.

### A workflow with examples (v1.2.0)

[Share with examples](./share-a-routine.md) writes `<name>.orchevia.json`: an Advanced JSON workflow with
the id `routine` and one more part, `routine`. The workflow schema stays v6. A version before 1.2.0 does
not know the part and opens the plain workflow.

| Field in `routine`                 | Content                                                                                                                                                          |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `version`                          | `1`. A higher number is refused with the advice to update                                                                                                        |
| `description`, `author`, `license` | Words of the author, all optional                                                                                                                                |
| `reach`                            | What it can touch: `touches` (`group`, `what`, `where`, `asks`) and the names of `keys`. The computer that opens it works this out again                         |
| `needs`                            | What to choose there: `kind` (`ai`, `app`, `key`, `service`, `mailbox`, `website`, `folder`, `file`, `program`, `gitHub`, `unfinished`), `name`, `steps`, `node` |
| `fits`                             | `app` (the smallest version), `systems` (`windows`, `macos`, `linux`) and the kinds of its `steps`                                                               |
| `examples`                         | Up to 50: `name`, `day`, `inputs`, `answers` (`step`, `text`, `failed`, `exitCode`, `fresh`, `more`) and `expected` (`text`, `actions`)                          |
| `tests`                            | `day`, `app`, `system`, the counts `examples`, `same`, `different`, `broken`, `untested`, and `steps` with `how` each one was tested                             |

In the workflow, `agentRole` stands in place of `agentProfileId`, and `mcpServerId` and `sendTo` hold the name
of the app or the service. A person can write or change such a file. Nothing in it is believed: see
[security](./security.md#boundaries).

Arrange defaults to top-to-bottom dependency ranks. Use its direction control
for left-to-right graphs. Bounded cycles stay grouped, parallel branches get
separate lanes, and measured node sizes determine spacing. Arrangement changes
positions only, and existing manual positions stay until you click Arrange.

Built-in templates use a required `testCommand` input for project validation.
Supply the repository's real test command at run time. Each Command argument
uses the same variable renderer as prompts; interpolation preserves the argument
as one value, and missing variables fail before launching the process. Executables
remain literal. Use the renderer's escape syntax for literal template tokens.

For graphs over twelve nodes, Arrange opens the first dependency steps at a
readable zoom instead of shrinking the complete chain into tiny labels. Pan or
use the minimap to follow later steps; Fit View remains available for an overview.

Simple and Advanced imports reject malformed typed values before saving. Legacy
`gitHub` imports normalize to `github` in both backends. Reference conversion
preserves placeholder whitespace and escaped tokens; only declared `inputRefs`
and condition left-hand variables receive bare-reference remapping. Condition
right-hand operands and ordinary MCP argument values stay as they are.

## Editor persistence and layout (v0.1.8)

Workflow names, defaults, inputs, node configuration and graph changes autosave
through one per-workflow queue after a short debounce. The header shows Saving,
Saved, or a save error with Retry. Failed drafts remain in memory through
navigation and refresh. Save controls remain on JSON import/edit and other
explicit forms. Close/reload only after Saved; failed drafts are not durable
until a retry succeeds. Deletion waits for queued saves so a late save cannot
recreate a deleted workflow.

Arrange supports vertical and horizontal dependency layers. It centers forks
and joins, orders guarded loops from their entry, uses measured node bounds and
packs disconnected islands separately. It changes positions only. The initial
view and Arrange reserve room beneath the translucent toolbar; long graphs
open their leading steps at a readable zoom, with Fit View and the minimap
available for the whole graph.

## Optional Agent context fields

`sessionGroup?: string`, `sessionMaxTurns?: number` (1–20, default 4),
`contextRefs?: string[]` (up to 16 completed other nodes), and
`contextMaxChars?: number` (256–64000, default 12000) are mirrored in the core,
inspector and Simple JSON. They require no schema migration. Session variables
and handoff IDs are validated/remapped with existing workflow references.
See [workflow cost controls](workflow-costs.md) for execution semantics.

## Declared Agent tools

`requiredTools?: string[]` on an Agent node lists the Claude Code allow rules the
step needs (`mcp__jira`, `Bash(git status *)`, `Edit`). It is optional and grants
nothing by itself. Rules use the same syntax and validation as a profile's
[allowed tools](agents.md#tool-permissions) (`agent-required-tools-invalid`), and
the field is rejected on other node kinds (`agent-required-tools-misplaced`).

Simple JSON and template exports carry the field inside the node `config`. The
template wrapper `version` and the inner document `version` stay 1, so earlier
exports import unchanged. When a template is imported, a workflow is opened, or a
run starts, Orchevia lists the declared tools that the chosen Claude Code profile
does not grant and offers to add them to that profile's allowed tools. A node
that names only a role is checked against the profile the role maps to. Codex and
custom profiles have no tool list and are not checked. No schema migration is
needed.

## Run controls

Workflow schema remains v6. Controls belong to run history rather than exported
workflow definitions. `runWorkflow(workflowId, inputs, options)` accepts optional:

- `dryRun`: boolean, default false.
- `fixtures`: node-id map of ordered fixture results; allowed only for dry-runs.
- `spendLimitUsd`: positive finite number; ordinary execution only, default absent.
- `maxAgentAttempts` / `maxToolCalls` / `maxSubagents`: per-run overrides of the
  saved workflow limits (whole numbers ≥ 1 within hard bounds); absent inherits.
- `ignoreSavedLimits`: when true, saved workflow limits are ignored for this run
  while explicit overrides still apply.

Saved workflows may carry optional `limits` (`maxAgentAttempts`,
`maxToolCalls`, `maxSubagents`, `spendLimitUsd`, and since v0.2.0
`maxCorrectionRounds`, 1–5, default 2) and per-Agent-node
`maxToolCalls` / `maxSubagents` allowances; all are mirrored in validation,
Simple JSON (document v1) and generation assistance, and require no schema
migration. `limits.privacy` (1.2.0) is [what may leave this computer](./security.md#what-may-leave-this-computer-v120):
`{"mayLeave": "everything" | "hide" | "local", "shown": [...], "openFiles": true}`. `shown` names the
kinds that are not hidden (`ownWord`, `person`, `mail`, `phone`, `address`, `iban`, `card`,
`nationalNumber`, `vatNumber`, `birthDate`, `secret`, `ipAddress`), and `openFiles` allows AI programs
that open files by themselves; both only count with `hide`. Absent means the choice for all workflows. It
stands in `limits` because every earlier version refuses a limit that it does not know, so none of them
runs the workflow with less protection. An import keeps only what makes the workflow stricter, and drops
`shown` and `openFiles` that the saved workflow does not have. A run keeps what counted for it in
`execution.privacy`. Stored runs include `execution.options`, optional
`execution.recoveredFrom`, per-node `execution.recoveryChoices`, snapshotted
`execution.resolvedLimits`, a persisted `execution.consumedAgentAttempts` counter, and optional `execution.spendPause` / `execution.usagePause` guards,
each with its unique `id`. Since v0.2.0 `execution.feedback` holds the feedback
cutoff (`publicationStarted: {nodeId, label, at}`), the correction `rounds` made,
an optional `pause: {id, reason}` and `closed` once the run claimed its finish.
Dry-run `fixtures` also accept `feedback:<AI step id>` keys for feedback checks. Existing SQLite databases migrate additively with
ordinary execution defaults. Fixtures cannot set reserved execution metadata.
New commands remain thin Backend → Tauri → core calls: `previewRecovery`,
`recoverRun`, `goOnWithRun`, `continueSpendRun`, `continueUsageRun`, `usageSummary`,
`adapterCapabilities`, and since v0.2.0 `submitStepFeedback`, `listRunFeedback` and
`continueFeedbackRun` (see [Feedback during a run](execution.md#feedback-during-a-run-v020)).

## Publishing steps (v0.2.0)

`config.exact` (optional boolean, only on `approval`) shows the finished words and places of the
steps after it, and sends only those. See [execution.md](./execution.md#approve-the-exact-words).

`config.onlyReads` (optional boolean, schema stays 6) is the person's word that a Command, Web
page, Ticket or MCP step changes nothing, so a rehearsal really does it. A file cannot say so about
itself: an import, a template, a project file, Advanced JSON and an AI draft keep it only for a step
that is still exactly the same as in the saved workflow.

`config.staysLocal` (optional boolean, schema stays 6) is the same kind of word that a Command, Ticket or
MCP step uses nothing on the internet, so it may run with `limits.privacy.mayLeave` = `local`. The same
rule holds for files.

`config.publishes` (optional boolean, schema stays 6) says a step publishes outside
the machine: a push, a pull request, a comment, a release. GitHub steps that change something
there (such as `createPr`, `postComment`, `pushBranch`, `askReview`, `answerConversations`)
publish unless it is `false`; any other working step only when it is
`true`. Start, End, Condition and Approval steps cannot set it
(`publish-misplaced`). Feedback sent during a run is handled before the first
publishing step starts. A Command step whose program and arguments plainly publish
(`git push`, `gh pr create|comment|merge|review`, `gh release create`, `gh issue
comment`, `glab mr create`, `npm|pnpm|yarn publish`, `cargo publish`, `twine
upload`, `docker push`, also behind `env` or `bash -c`) without the flag gets the
`publish-unmarked` warning; a script file's contents are not read. The built-in
templates mark their push steps, and compiled drafts mark matching Command steps
themselves. Simple JSON carries the flag. A Command or Agent step with the flag is
not retried once it was at work, whatever its `retry` says. Only a plain `git push` is, while it would
push the same commits to the same place.

Recovery previews include a source fingerprint and per-node allowed choices.
Submission requires those decisions and a request id for idempotence. Retained
result rows carry `reusedFrom: {runId, resultId}` when consumed by the scheduler;
source session/usage metadata is stripped. Spend pauses have distinct
`guardPaused`/`guardContinued` history rows and do not fabricate workflow node success.
