# Web pages, lists, waits, messages and keys

Many small jobs need no AI and no program: look at a website, keep what is new, tell me.
Since 1.2.0 four steps do this by themselves. They cost nothing and give the same result
every time. Put an AI step between them only where something has to be read, judged or
written.

| Step                    | What it does for you                                                       |
| ----------------------- | -------------------------------------------------------------------------- |
| **Web page or service** | Reads a page, the newest entries of a site, or an online service. Can send |
| **Work on a list**      | Keeps what matches, keeps only new items, sorts, counts, writes texts      |
| **Wait**                | Pauses for up to 12 hours                                                  |
| **Send a message**      | Writes to your Inbox, phone, Slack, Discord, Teams or email                |

## Web page or service

Paste a web address and press **Try it now** to see what later steps get.

**What to keep** decides the result:

- **The text to read**: the page without menus, ads and code. A feed becomes a list.
- **The text and its links**: every link keeps its address.
- **The newest entries, as a list**: paste the normal address of a news site, blog, podcast
  or YouTube channel. Orchevia finds its feed. Each entry has `title`, `link`, `date`,
  `author`, `summary` and `id`.
- **Everything exactly as it comes**: for services that answer with data.

Choose **Send** to add, change or delete something in a service. Results of earlier steps go
between quotes in JSON, such as `"text": "{{node.write.output}}"`; quotes and line breaks in
them cannot break the JSON or add a field.

Limits: an answer of up to 5 MB, five redirects, and 60 seconds unless you change the time limit.
A page that builds itself with JavaScript can be empty here; use a browser app (MCP) for it. A
page behind a sign-in needs a key or an app too.

A busy service gets another try for a read, after the time it asks for. Something sent is
sent again by itself only when the service says that it did not look at it.

### Find a service by name

Press **Find a service by name** in the step and type what you look for: `weather`,
`holidays`, `WordPress`, `Notion`. Choose the service, then what it should do. The step then
shows a form with the fields of that action, each with its own help, and Orchevia writes the
request. **Show the technical request** turns the form into the request behind it.

- **Free, without a key**: weather, public holidays, exchange rates, books, food and more.
  They work at once.
- **Well-known services** need a key of your account. The step says where to find it. Your
  key goes only to the website of that service.
- **From a public directory**: about 2,500 more, from [APIs.guru](https://apis.guru). Some of
  its descriptions are old, so try the step first.
- **Your own**: paste the address of a service that publishes a description for programs
  (OpenAPI or Swagger). Many tools for companies and for your home do.

What you search for stays on this computer. Orchevia downloads the directory and the
description of a service that you open, and keeps both for later.

## Work on a list

Choose the list, then add changes. They run from top to bottom, and the preview shows the
result while you edit. It reads data from a service, a table from a spreadsheet (the first
line names the fields) and plain text with one item for each line.

**Keep only new items** remembers what earlier runs let through, so a workflow that runs every
hour tells you each thing once. Items that a later change in the same step leaves out, for
example **Keep the first few**, were not handled, so the next run gets them again. So do the
items of a failed or cancelled run, unless you recover that run. **Start again** in the step
forgets everything it remembers.

In **Write a text for each item**, `{{item}}` is the item, `{{item.title}}` one field and
`{{itemIndex}}` its number.

## Send a message

Without a choice, the message goes to your Inbox and to every service that is turned on in
**Automations → Alerts on your phone and in chat**. You can also choose one service or only the
Inbox. A service that fails does not stop the others, and the step says which one missed the
message. If you chose one service and it fails, the step fails. A message that may have
arrived is not sent a second time.

These services belong to you. To write to a customer or a public channel, use an app (MCP) or a
web step, with an approval before it.

## Keys

A key is like a password that an online service gives you, so that a program can use the service
for you. Add it once in **Settings → Keys**, then choose it by name.

- The value stays in the password store of your computer (Keychain, Windows Credential Manager
  or Secret Service). Orchevia never shows it again. It is not in workflows, exports, backups or
  the web version.
- A step can send a key only to the websites you listed for it, and only over an encrypted
  connection. A redirect to another website does not get it.
- If a service repeats the key in its answer, the result shows `•••` instead.
- An app (MCP) can get a key too: choose it under **Keys and details this app needs**. The app
  receives it only while it runs, and then decides itself where to send it.

When you import a workflow or restore a backup on another computer, add its keys there. A step
that needs a missing key says so before the run starts.

## Rehearse first

A [rehearsal](./execution.md#rehearse-a-workflow) really reads the pages and lists, and only shows
the messages, requests and waits. Choose it next to **Run**.

A [dry run](./execution.md#dry-run-workflow-tests) contacts nothing and sends nothing. List steps
do work in it, with the answers you give for the other steps, and remember no items.
