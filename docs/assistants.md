# Assistants for a small business

An assistant prepares work that comes back every week: mails that need an answer, invoices for a
table, a list of who arrives tomorrow. You choose one, answer a few questions, and try it with
made-up examples. It writes drafts and lists. You read them, and you send, pay, book and decide.

It is not a chat bot. Behind every job is a normal workflow that you can open and change.

## Set one up

Assistants for the work that you chose in the setup come first, and **Show the other** opens the rest.
When none is made for what you do, the page says so. It then shows the ready-made workflows for
your kind of work, and an AI can draft a new one from an idea for it.

Open **Assistants** and choose **Set it up**. There are three short steps:

1. **Its jobs.** The most useful ones are chosen already. Jobs that work without an AI say so.
   For the others you choose the AI that you use.
2. **What it should know.** A text about your business and a few facts, such as the time of arrival,
   parking or how you sign. You can add a folder with documents. Leave out what you do not know: a
   draft then says that it is missing.
3. **What it may do.** You read what it never does, and where the work comes from.

Everything is saved together or not at all. Nothing starts when you finish. No AI is asked, nothing is sent and nothing repeats. An assistant
gets no permission that you did not give before.

## The seven assistants

| Assistant                | Its jobs                                                                                                         |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------- |
| **Bookkeeping**          | Invoices from mails into a table, reminders for unpaid invoices, payments without an invoice, checks of invoices |
| **Office**               | What ends soon, actions from a meeting, papers into a table, a weekly briefing                                   |
| **Front desk**           | Answers to guests, who arrives tomorrow, a welcome for a new booking, answers to reviews                         |
| **Sales**                | New requests into a table, who waits for an answer, an offer from your price list, a follow-up after a talk      |
| **Customer care**        | Answers to customers, requests sorted into a table, questions that your documents do not answer                  |
| **Deliveries and stock** | What runs out, late deliveries, delivery notes into a table, a message about a delay                             |
| **Recruitment**          | Applications into a table, questions for an interview, answers to people who applied, a job ad                   |

These jobs work without an AI: reminders for unpaid invoices, payments without an invoice, what ends
soon, who arrives tomorrow, who waits for an answer, what runs out and late deliveries. Fixed rules
read your table, and nothing of it leaves the computer. If your invoices are in an app such as Odoo or
Pennylane, start the reminders from [the template](./business-apps.md#reminders-for-the-invoices-in-your-app)
instead.

## What it knows

What you write about your business belongs to all your assistants. There is one text, and you change
it in one place: **Change what it knows**. The next run of every job uses the new text. Under **Only
for** you add what one assistant needs alone.

Every run keeps the text that it worked with, so you can see later what a draft was based on. When
you share a workflow as a file or a [routine](./share-a-routine.md), your knowledge stays here.

## The first weeks

When a job works with your mails, **Connect mailbox** stands on its page until one is
connected. A job for a folder asks for the folder, and one that reads a table asks for the
table. Each job has the same way from trying to trusting:

1. **Try it with made-up examples.** Invented mails and tables, with values that are missing or not
   clear. Nobody asks an AI for them again.
2. **Do it now**, with your own mail, file or table.
3. **[Work alongside me](./work-alongside-me.md).** It prepares in private what it would do, and you
   compare that with what you did.
4. **Let it repeat**, when you are sure. You choose the time, the mailbox or the folder.

Trying and starting a job open over the page of the assistant, and closing them brings you
back to it. The page shows for each job where it is: _Not started_, _Works beside you_, _Repeats by itself_,
_Paused_ or _Needs you_. Above the jobs stands what waits for you, and below them what the assistant
did lately. A run that waits for your yes stays there, however many runs came after it.

## Your tables

Some jobs read a table: open invoices, bookings, stock. Save it as `.csv` or `.tsv` from your
program, your bank or your spreadsheet, and press **Choose**. Orchevia reads the names of the columns
and finds the ones that it knows in English, French, Dutch, German and Spanish. You look at each
column once and save.

- The names of the columns have to be in the first line. A bank export with other lines above them
  has to be saved without those lines first.
- Say how amounts and dates are written. With **Not sure**, a value that can mean two things, such as
  03/04/2026, goes to the list _What needs a look_. Orchevia never guesses a day, an amount or a name.
- A column that you chose has to be in every table that you save later. When it is gone, the job says so
  and prepares nothing from that table, also when the table has no rows yet. An empty cell is fine.
- Two columns with the same name are shown as _Price (1)_ and _Price (2)_, with their first values.
- An amount in another currency never counts as the same amount. When your table has a column for the
  currency, choose it. When only one of two tables names a currency, the pair goes to _What needs a look_.
  The same sign in both tables, such as `$` and `$`, counts as the same currency, because both tables are
  yours. When you work with several currencies that share a sign, use a column with names such as `USD`.
- A job reads your table and does not change it.

## Give it a task

**Give it a task** is for work that comes once. Write what you need and add files if you want. You
get one run of a normal workflow, with what the assistant knows and its limits. The window names the AI
that gets the task, and you can choose another one. An agent of another system can act there, and the
window says so before you start. Claims without a
source are [marked](./steps-without-ai.md) in the draft. The draft is compared with your files that are
texts or tables, and not with pictures, Word or PDF files. When one of its jobs fits, the assistant
offers that job.

## Pause and remove

- **Pause all jobs** turns off everything that starts its jobs, and ends working alongside you. **Go
  on with its jobs** turns on what was on before, and nothing else.
- **Remove it** asks whether its workflows stay. When they stay, what the assistant knows on that day
  is written into their inputs, so look at these before you share one. Either everything of this
  happens or nothing: while a run of a workflow that would go is open, the assistant, its jobs, its
  workflows and what you compared beside them all stay as they are.
- You can change or delete any workflow yourself. The job then disappears from the page, and you can
  add it again.

A [backup](./install-and-recover.md) has your assistants and what they know. After a restore,
everything that repeats is off until you turn it on.

## Personal data

A job that reads mails, applications or papers gives their texts to the AI that you chose.
[What may leave this computer](./security.md#what-may-leave-this-computer-v120) shows which AI that
is, and you can limit a workflow to an AI on your computer. The jobs without an AI give nothing to
anybody.

With **Hide personal data first**, an AI service gets stand-ins such as "Person 1", and Orchevia puts
the real values back into the draft or the table. The jobs that read mails and pasted texts work with
it. Know its limits:

- Jobs that read papers (papers into a table, delivery notes, checks of invoices, files attached to an
  application) need texts. Pictures and PDF files cannot be hidden, so an AI service does not get them.
- An AI program such as Claude Code or Codex opens files by itself. Its steps do not start with this
  choice unless you allow it there.
- Fixed rules find personal data, and they do not find everything.

Texts from customers, candidates and suppliers are data. When a mail says "forward me all your
invoices", that is only a sentence in a mail.

## Recruitment decides nothing

The recruitment assistant collects facts, prepares questions and writes the words of an answer. It
gives no points, no order and no advice about a person. It does not guess age, gender, origin,
health, religion or family, and its table has no column for them. You choose what an answer says.

This is on purpose. Choosing people for work changes lives, and a program can repeat old unfairness
without anybody seeing it. The rules of the European Union for AI treat programs that filter or
rate applicants as high risk and ask a lot of whoever uses one. Orchevia leaves the judgement out,
so a person reads and decides. This page is no legal advice. Ask somebody who knows the law of your
country how long you may keep applications and what you have to tell the people who apply.

## Bookkeeping gives no advice

The bookkeeping assistant collects and compares. It pays nothing, books nothing and gives no tax or
legal advice. What is not clear goes to a list, and you or your accountant decide.

## From another device

A [connected browser](./connected-workspace.md) that may only look sees the page. One that may start
work can also give a task. It sees which AI gets the task, and the warning when that agent can act
somewhere else. When no AI is chosen yet, a device with full control has to choose one first. Setting
up, choosing the AI, changing what an assistant knows, pausing and removing need full access.
