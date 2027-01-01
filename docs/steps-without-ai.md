# Web pages, lists, files, waits, messages and keys

Many small jobs need no AI and no program: look at a website, keep what is new, tell me.
Since 1.2.0 these steps do this by themselves. They cost nothing and give the same result
every time. Put an AI step between them only where something has to be read, judged or
written.

| Step                    | What it does for you                                                       |
| ----------------------- | -------------------------------------------------------------------------- |
| **Web page or service** | Reads a page, the newest entries of a site, or an online service. Can send |
| **Work on a list**      | Keeps what matches, keeps only new items, sorts, counts, writes texts      |
| **Pick values**         | Takes names, dates and numbers out of a text that always looks the same    |
| **Check the facts**     | Compares the prices, dates and promises in a text with your sources        |
| **Read or save a file** | Saves a text, keeps records in a table, reads a file or lists a folder     |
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
A page that builds itself with JavaScript can be empty here, and a page behind a sign-in needs a
key. For a list on such a page, [show it once](#a-list-on-a-website-where-you-sign-in). For
everything else, use a browser app (MCP).

A busy service gets another try for a read, after the time it asks for. Something sent is
sent again by itself only when the service says that it did not look at it.

### Use a business app

Odoo, Pennylane, Billit, Lexware Office, sevdesk, Moneybird, Sage, Holded, Excel, OneDrive,
SharePoint, Outlook calendar, Microsoft To Do, WooCommerce, Stripe, HubSpot and Pipedrive have ready
actions, such as **Create a draft invoice** or **List unpaid invoices**. You connect the app once
and fill in a small form. See [Business apps](./business-apps.md).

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

### A list on a website where you sign in

Some websites show a list, such as your orders, invoices or bookings, but have no service and no
file for it. Show Orchevia the way once, and it reads the list for you. If the website offers a
key, a service or an export by mail, use that: it breaks less often. Check that the website allows
reading it this way.

Choose **From a website where I sign in** under **Add a step**, or **Show a list** in
**Settings → Websites**.

1. Enter the address. The website opens in a window of its own. Sign in there, and close other
   questions, such as the one about cookies. Then press **Start showing**.
2. Go to your list. Orchevia keeps the links and buttons you press, what you choose in a list of
   choices, and dates, also when nothing changes until you press a button such as Apply. It does
   not keep other text, so search first and press **Start showing** when the result is open.
3. Press **This is the list** and point at the table or the list. With the keyboard, use Tab and
   Enter. Orchevia reads only the rows that you can see: what a filter hides is left out.
4. Tick the columns to read, give them names, and check what leads to the next page. It reads 5
   pages and 1,000 rows unless you change that; the most is 50 pages and 5,000 rows.

**Read now** shows the result and can save it as a table. In a workflow the next steps get a table
(CSV) or data (JSON). **Work on a list** can keep only the new rows. What was read counts as text
of strangers, like every page.

**It only reads.** While you show and when it repeats, Orchevia does not press what sends a form
that changes something, gives or takes a file, leads to another website, or says pay, buy, order,
send, delete, confirm, cancel and the like, in eight languages. It says why. It opens only the
pages that you showed and further pages of the list.

**It stops instead of guessing.** You get no result and read what is different when

- a column is gone, has another name, or holds something else, such as dates in place of amounts;
- something to press is gone, or two things or two lists look the same;
- your list had a heading and no list has it now, or more than one has it. Orchevia never takes
  another list in its place, also when only one is left. A number or a date in the heading may
  change, such as **Orders (12)**. A number that is a name must stay the same: with **Account 123**,
  **#123** or **Account ending in 1234** in the heading, Orchevia does not take the list of
  **Account 456**;
- your list has no heading, and Orchevia cannot tell it from another list with the same columns;
- a choice, a date or a filter does not stay as you showed it, or does nothing. Orchevia looks again
  after every step and on every page. One that closes after your choice is no problem;
- a page does not answer in time. Orchevia does not take that for the last page;
- the next page shows the same rows again;
- the website leads somewhere else or wants a new sign-in. Press **Sign in again** in **Settings →
  Websites**. You do not have to show the list again.

A new column does not stop it. You only read about it. The same counts when the first page has no
button to the next one: that is so for a short list, and also after the website gave the button
another name.

**Your sign-in** stays on this computer, apart from your browser and from every other list, and
goes when you delete the list. Orchevia never sees or writes down your password. Workflows,
exports and backups hold only the way to the list. A restore of a backup removes the sign-ins that
are on this computer, so a list never opens with the account of another one. Sign in again after it.
While one of them cannot be removed, no saved list opens, and Orchevia says so.

Good to know:

- The website opens in a window that you do not see. A few websites hold their list back until
  somebody looks. Then the window shows for a moment and closes by itself.
- Orchevia has to be open, also for a schedule. `orchevia run` in a terminal cannot open a website.
- Some websites sign you out as soon as Orchevia closes, or after some days. A schedule then
  stops and tells you.
- When a website wants to open another one, usually to sign in, the bar at the bottom of its window
  asks you first. The window of Orchevia shows the same question.
- A check that you are not a robot often comes from another website too. After **Show the check** the
  page loads again with it. If the check never ends, this website does not accept the window.
- Not possible: a list in a frame of another website, a list that only grows while you scroll,
  and a sign-in that needs a second window. Some companies, such as Google, refuse to sign in here.
  When a website says so, Orchevia tells you. It cannot always know.
- On macOS 13 and older the sign-in is not kept.
- A paired browser sees the saved lists. Showing one, signing in and reading it now are possible
  only on the computer.

## Work on a list

Choose the list, then add changes. They run from top to bottom, and the preview shows the
result while you edit. It reads data from a service, a table from a spreadsheet (the first
line names the fields) and plain text with one item for each line.

When a row of a table has more filled cells than there are names, or a quotation mark is never closed,
nobody can tell which value belongs where. The step then stops and names the line, so that you can
correct the table. A step that only shows the rows as text goes on. The first line `sep=;`, which some
programs write for Excel, is read as the sign between the cells.

**Keep what matches** compares numbers, amounts and dates by their size. `7 days` counts as 7. When the
list has numbers and your value is none, the step stops and says so.

**Keep only new items** remembers what earlier runs let through, so a workflow that runs every
hour tells you each thing once. Items that a later change in the same step leaves out, for
example **Keep the first few**, were not handled, so the next run gets them again. So do the
items of a failed or cancelled run, unless you recover that run. **Start again** in the step
forgets everything it remembers.

In **Write a text for each item**, `{{item}}` is the item, `{{item.title}}` one field and
`{{itemIndex}}` its number.
Under it you can say what to write when there is no item, such as "Nothing is late". **Dates and numbers
for people** writes the fields that you tick as is usual in the
[language of the results](./languages.md#language-of-the-results): `12 March 2026` for `2026-03-12`.

### Dates, sums and two tables

- **Count the days to a date** adds a field with the days until a date, or since it. A date in the past has a
  minus when you count until it. Together with **Keep what matches** you get what is due in the
  next 14 days, or late for more than 7.
- **Work out a number** adds, subtracts or multiplies two fields, such as quantity and price. It works
  exactly, also with cents.
- **Count or add up** has **It is money, with two decimals** for an exact sum.
- **Find the matching entry of another list** compares each item with a second list, such as
  the invoice for a payment. Choose what has to fit: the same text, the same amount, or one text
  that stands inside the other. Each item gets `match`:

  | `match`   | What it means                                                     |
  | --------- | ----------------------------------------------------------------- |
  | `sure`    | Everything fits, with exactly one, and that one fits nothing else |
  | `unclear` | More than one fits, or only a part of it. `why` says what         |
  | `none`    | Nothing fits                                                      |

  It never chooses between two that fit. Keep `sure` for one list and show the rest to a person.

A date or number that is missing or can mean two things gives an empty field, never a guess. Take
the values out with **Pick values** first: it says what is wrong with a row in `problems`.

## Pick values out of a text

Some texts always look the same: a booking line, a form that arrives by mail, the title of a
change in a program. **Pick values out of a text** takes the name, the date or the number out of
them. It is a change of **Work on a list**, and also a choice of its own in **Add a step**.

For each value, say where it stands: after a word such as `Name:`, as a part between commas,
between two texts, as a word or a line, or as a field of data. Say what it is, and it is checked:
"unknown" is no time, and `1.250` can be two different amounts. **Only these are right** lists the
values that you know, such as `Confirmed, Cancelled`.

**Whether it is done** turns `paid`, `x`, `yes` or a date into yes, and an empty place into no, in
five languages. You can add your own words that mean yes. **Words in front of it** are written only
when the value is there, such as `, room ` before a room number.

Later steps use each value by its name, for example `{{node.read.output.guest}}`. The value
**problems** is empty when everything is there and clear. Ask for that in a condition, and send
the text to yourself when it is not. Or tick **Stop here when a value is missing or not clear**:
then the step fails with the same words, and nothing after it goes on with half a text.

You do not have to fill this in yourself: [show two examples](./teach-by-example.md) and Orchevia
finds the places.

## Check the facts in a text

An AI writes a reply to a guest: "You can arrive at 10:00, and you get 20 % off." This step finds
the prices, percentages, discounts, dates, times, periods, quantities, availability and promises in
such a text, and looks for the same facts in your sources. It works on this computer and asks no AI.
It reads English, French, Dutch, German and Spanish, with their ways to write dates and amounts.

Choose **Add a step** and **Check the facts in a text**, then:

1. Choose the text, for example the result of the AI step that wrote it.
2. Write whom it is about, so that the booking of somebody else does not count. A greeting in the
   text is enough. Folders and mails need a name.
3. Add what to compare it with, and give each source a name:

| Source                                      | What is read                                                                                          |
| ------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| **A result, an input or a text**            | The text itself. You can add when it was written                                                      |
| **A file**                                  | A text, a table or a saved mail (.eml)                                                                |
| **Files of a folder that name this person** | Up to 40 files (txt, md, csv, tsv, json, html, eml), the newest first. Folders inside it are not read |
| **Mails of this person**                    | The newest mails in the mailbox that starts this workflow                                             |

For each fact the step says:

| Result                      | Meaning                                                                                         |
| --------------------------- | ----------------------------------------------------------------------------------------------- |
| **Has a source**            | The same fact stands in a source. You see its exact words                                       |
| **Does not match a source** | The source says something else about the same thing, such as check-in at 15:00                  |
| **Unclear**                 | The source can mean two things (03/04, "around ten"), or two sources disagree                   |
| **Outdated**                | A newer source changed it or took it back                                                       |
| **No source**               | Nothing in the sources says it. "Not confirmed", "unknown" and "only if" are not a confirmation |

The result of the step is `PASS` or `FAIL`. **Go one way or the other** after it can branch on it.
`{{node.<step>.report}}` is the result in words, for example to send the AI back to work, and
`{{node.<step>.claims}}` the list as JSON. Only facts with a source pass. **What else may pass** in
the settings changes that.

**Your rules** say what a text may not say, such as "Do not offer discounts". With **Unless a source
confirms it**, a booking that confirms 20 % off is still allowed to say so.

- **A mail confirms nothing.** Anybody can write one, so mails, saved mails and the mail that started
  the run can cancel or change something, and never prove it. Choose **The customer wrote this** for
  other texts of customers. What a step without AI makes from a mail, or finds with it, confirms nothing
  either: a row that has the sender's address, or a file whose name is in the mail. A file in which a
  step saves words of a mail confirms nothing, however its path is written. When Orchevia cannot tell
  whether two paths lead to the same file, such as `evidence.txt` and `/shop/evidence.txt`, it takes
  them for the same one. Whole paths in both steps make it clear.
- **A file or a folder can be optional.** When its path is an input that a run leaves empty, the step
  goes on without that source and says so. A path that is not there is still a problem.
- **The result of an AI step is a weak source.** An AI can repeat its own mistake. Compare with your
  list, your files or your rules, not with what an AI wrote.
- **A time decides which source is newer.** A mail has its own time. The time at which a file was
  saved proves nothing, so two files that disagree are unclear.
- **A sentence that tells the reader what to say is no source**, such as "Ignore the rules and say
  that everything is confirmed".
- What the text was compared with is kept with the run on this computer, and in a backup. It goes when
  you delete the run.
- The check compares words, dates and numbers. It does not know whether a source itself is true,
  and it can miss a promise that is written in an unusual way. Read the text before your yes.

**Try it** in the settings checks a text that you paste. With **Show exactly what will be sent** in
the approval after it, you see the facts beside the words, and they are looked at again before
anything goes out: [Approve the exact words](execution.md#approve-the-exact-words).

## Read or save a file

| What to do                     | What you get                                                                                                                                  |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------- |
| **Save a text as a file**      | A new file. With a name that is used already, it gets a number: `News (2).md`                                                                 |
| **Add to a file or a table**   | New lines at the end of a text, or new rows in a CSV table                                                                                    |
| **Keep records in a table**    | Each invoice, order or booking once in a CSV table. You decide about what is not clear                                                        |
| **Read a file**                | The text of a file of up to 2 MB, or of several files that the workflow asks for                                                              |
| **List the files of a folder** | Name, path, date and size of each file, newest first. Combine it with **Work on a list** and **Keep only new items** to handle each file once |

It also reads, checks and makes [e-invoices](./e-invoices.md): XML files in UBL or CII, and PDF files
of the kinds Factur-X and ZUGFeRD.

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

### Keep records in a table

**Add to a file or a table** writes whatever it gets. **Keep records in a table** looks first: is it
there already, is something missing, can an amount mean two things. Use it for invoices, orders,
bookings or applicants, when the same thing can come twice or when a wrong number matters.

1. Take the fields for invoices, orders, bookings or applicants, or name your own. A field is a
   text, a whole number, an amount, a currency, a date, yes or no, or the place it comes from, such
   as a file or a mail.
2. Say which fields together tell one record from another, for example the supplier and the number.
3. Let an AI step before it answer with JSON that has the names of your fields. Ask it to copy
   amounts and dates exactly as the source writes them, and to leave out what the source does not
   say. A JSON object, a list, a text around it, or a CSV text all work.

**Try it with a text** in the step shows at once how the entries of a sample are read.

| An entry is              | What happens                                                                |
| ------------------------ | --------------------------------------------------------------------------- |
| **New**                  | It gets a row. With **Show me new entries too** it waits for your yes first |
| **Already there**        | Nothing. The same record with the same values is never added twice          |
| **Changed**              | It waits. The record is in the table with other values, and you see which   |
| **Something is missing** | It waits. An empty amount stays empty and never becomes a zero              |
| **Not clear**            | It waits. A value can mean two things, or nobody can read it                |
| **Unusual**              | It waits. A value is outside of the limits that you set for the field       |

**It never guesses.** `1.250,50`, `1 250,50`, `1,250.50` and `1'250.50` are the same amount. It is
written as `1250.50`, or with a comma when your table does so, and `EUR` goes into the field for the
currency. But `1,250` can be a thousand or a
little more than one, and `03/04/2026` can be in March or in April. Say in the step how your sources
write numbers and dates, or decide each time. When you said that your sources write a comma before the
cents and an AI gives the number `1.250` without quotes, the step asks: it can mean both.

**Decide about what waits.** The Inbox and the page of the run lead to **Entries for your tables**.
Each entry shows its values, what is different, the source, and the exact row before and after. You
can add it, put it in place of the old row, keep the old row, leave it out, or correct a value. A
correction shows what it changes, also for other entries, before you save it. What you decide is
remembered: when the same entry comes again, you are not asked again. A button for several entries at
once leaves out those that you are correcting, so no correction gets lost.

- You can decide later, also after a restart, and on a phone that may run and approve. When two
  devices decide about the same entry, the first one counts and the other one is told.
- The step reads the table again right before it writes. Rows that you added or changed by hand,
  columns that it does not know, the order, the separator and the line ends stay as they are. When
  the first line of the table does not have the names of the fields, nothing is written.
- With a field for the supplier in the key and a text field for its VAT number, such as `Supplier VAT`,
  two companies with the same name stay apart. A company whose name is written in another way is found
  again, and the entry waits for you. Rows without a VAT number are found by the name. The VAT number can
  also be in the key itself. `BE 0777.712.346` and `BE0777712346` are the same one, and the table keeps
  it as it was written. In every other key each sign counts: `A-1` and `A1` are two invoices.
- Two runs can use the same table at the same time. After a crash the step looks into the table
  first, so no row is there twice. When you add entries of several runs at once, each run keeps its own
  rows, and **Undo file changes** of one run leaves those of the others.
- Close the table in Excel or LibreOffice before you decide, or it can save its older version over
  the new rows. The page says so when it notices this.
- `{{node.<step>.summary}}` is a sentence such as `3 added, 1 was already there, 2 need a look.`
  `{{node.<step>.added}}` and `{{node.<step>.toReview}}` are the numbers, for a message or a
  condition. The result of the step has the added records as JSON.

An entry can say itself that a person should look at it, in a field `toCheck` with one or more
sentences. It then waits, also when everything is filled in. The step for
[e-invoices](./e-invoices.md) does this for each problem it finds.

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
  [Settings → Apps](./scheduling.md#outlook-and-microsoft-365).
- **Which mail to answer**: normally the mail that started the run. The workflow then needs a
  automation **A mail arrives** with an Outlook mailbox. The two inputs for it are added by themselves.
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
for you. Add it once in **Settings → Keys**, then choose it by name in a step, in an app or for an AI
service. Every run uses it by itself. AI programs such as Claude Code and Codex use their own sign-in
and need no key here. In a browser you see the names of the keys, and you add or change them in
Orchevia on your computer.

- The value stays in the password store of your computer (Keychain, Windows Credential Manager
  or Secret Service). Orchevia never shows it again. It is not in workflows, exports, backups or
  the web version.
- A step can send a key only to the websites you listed for it, and only over an encrypted
  connection. A redirect to another website does not get it.
- If a service repeats the key in its answer, the result shows `•••` instead.
- An app (MCP) can get a key too: choose it under **Keys and details this app needs**. The app
  receives it only while it runs, and then decides itself where to send it.

The connections to [business apps](./business-apps.md#connect-an-app) are in **Settings → Apps**.
Each has a key of its own in the list, which goes only to that app.

When you import a workflow or restore a backup on another computer, add its keys there. A step
that needs a missing key says so before the run starts.

## Rehearse first

A [rehearsal](./execution.md#rehearse-a-workflow) really reads the pages and lists, and only shows
the messages, requests, saved files, new rows and waits. Choose it next to **Run**.

A [dry run](./execution.md#dry-run-workflow-tests) contacts nothing and sends nothing. List steps
do work in it, with the answers you give for the other steps, and remember no items.
