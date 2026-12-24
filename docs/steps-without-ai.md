# Web pages, lists, files, waits, messages and keys

Many small jobs need no AI and no program: look at a website, keep what is new, tell me.
Since 1.2.0 five steps do this by themselves. They cost nothing and give the same result
every time. Put an AI step between them only where something has to be read, judged or
written.

| Step                    | What it does for you                                                       |
| ----------------------- | -------------------------------------------------------------------------- |
| **Web page or service** | Reads a page, the newest entries of a site, or an online service. Can send |
| **Work on a list**      | Keeps what matches, keeps only new items, sorts, counts, writes texts      |
| **Read or save a file** | Saves a text, adds a row to a table, reads a file or lists a folder        |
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

## Read or save a file

| What to do                     | What you get                                                                                                                                  |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------- |
| **Save a text as a file**      | A new file. With a name that is used already, it gets a number: `News (2).md`                                                                 |
| **Add to a file or a table**   | New lines at the end of a text, or new rows in a CSV table                                                                                    |
| **Read a file**                | The text of a file of up to 2 MB                                                                                                              |
| **List the files of a folder** | Name, path, date and size of each file, newest first. Combine it with **Work on a list** and **Keep only new items** to handle each file once |

Without a folder, the file goes into the folder of the workflow, which the run page shows.
`{{run.date}}` in the name is the day of the run, for example `2026-12-24`.

**A table that grows by itself.** Ask an AI step for JSON with the names of your columns, such as
`{"Date": "…", "Shop": "…", "Total": 0}`, and add it to `Invoices.csv`. Each field goes into its
column, also when the name is written a little differently. If there is no table yet, it is made.
Excel, Numbers, LibreOffice and Google Sheets open it.

- **You choose the folder.** What an AI, a page or a mail says can only become a part of the name of
  the file. It never leads to another folder, also not through a link in your folder.
- When a run works in its own copy of a project, a file of that project goes into this copy, also
  when you write the whole path and when another workflow started the run. A link in the copy that
  leads somewhere else is never followed to save a file.
- A cell that a stranger wrote cannot be a formula. It gets a `'` in front.
- A text can have up to 200,000 characters. A longer one fails instead of being cut.
- **Undo file changes** on the run page takes back what this step wrote.
- PDF, Word, Excel and picture files are more than a text. Let an AI step read or make them: write
  the path of the file in its task.

## Send a message

Without a choice, the message goes to your Inbox and to every service that is turned on in
**Automations → Alerts on your phone and in chat**. You can also choose one service or only the
Inbox. A service that fails does not stop the others, and the step says which one missed the
message. If you chose one service and it fails, the step fails. A message that may have
arrived is not sent a second time.

These services belong to you. To write to a customer or a public channel, use an app (MCP) or a
web step, with an approval before it.

### Prepare a reply draft in Outlook

Choose **Prepare a reply draft in Outlook** under **What it does**, or **Prepare a reply to a mail**
when you add a step. The text becomes a draft in the same conversation. You read it in Outlook,
change what you like and send it yourself. Orchevia never sends it.

- **Mailbox**: the one that the mail came to, or a certain one. Connect it in
  [Settings → Keys](./scheduling.md#outlook-and-microsoft-365).
- **Which mail to answer**: normally the mail that started the run. The workflow then needs a
  watcher **A mail arrives** with an Outlook mailbox. The two inputs for it are added by themselves.
- The draft goes to the sender. Tick the box to address everyone who got the mail.
- The text stays plain text. Signs such as `<b>` arrive as you see them.
- The run shows the draft with **Open the draft in Outlook** and **Is it still there?**, which says
  whether it waits, was changed, was sent or is gone.
- When the answer of Microsoft gets lost, Orchevia looks for the draft in the conversation instead of
  writing it again. If it cannot tell, the step fails and asks you to look into your drafts.
- A rehearsal only shows the reply.

Whether Outlook quotes the first mail below the draft is not known yet: this step was tested against
a stand-in for Microsoft only.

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
the messages, requests, saved files and waits. Choose it next to **Run**.

A [dry run](./execution.md#dry-run-workflow-tests) contacts nothing and sends nothing. List steps
do work in it, with the answers you give for the other steps, and remember no items.
