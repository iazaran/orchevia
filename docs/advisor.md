# What could Orchevia do for you?

One page that looks for work that comes back, says which part of it could be prepared for you, and
calculates what that could save. It also says what is better left as it is.

Open it with **Find out** on Home, or type `advisor` in the search (Ctrl/⌘ + K).

## What may I look at?

Every place is off until you choose it. Orchevia opens it once, when you press **Read it only once,
now**, and changes nothing in it. Nobody watches it afterwards.

| Place                       | What it reads                                                                                                                                               | What it does not read                       |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| A folder                    | Names, types, sizes and dates of the files, also in the folders inside it                                                                                   | What is in the files. None is opened        |
| A mailbox                   | Sender, subject and day of the mails of the last 90 days, whether a file hangs on them and whether you answered                                             | The text of a mail. Every mail stays unread |
| A table (CSV or TSV)        | The names of the columns, how many rows were added in which week, and how many cells are empty                                                              | The values are only counted                 |
| Your workflows              | When you started them yourself (not an automation and not another AI), how often you corrected or refused a result, and how long a step waited for somebody | The text of a run                           |
| Your questions to an AI     | What you asked Claude Code, Codex and Gemini CLI on this computer, compared with each other                                                                 | Nothing is sent, and no AI reads them       |
| A process that you describe | The text that you write, or a document that you pick                                                                                                        | Anything else on the computer               |

A look goes back 90 days at most, and stops at 20,000 files or 2,000 mails. When it stops early, the page
says so, and the result counts as less sure. **Stop** ends a look at any time, and then nothing of it is
kept.

### A process that you describe

Write how you do it today, one step in each line if you can. Fixed rules split it into steps and say who
can do each one. They know words in English, French, Dutch, German and Spanish. A step that no rule knows
is marked as not known. Correct the words and who does it, remove or add steps, and press **Use these steps**.

**Let an AI split it** is optional. It names the AI and shows what it gets, and it needs your yes for
this text. When you change the text, it asks again.

## Your numbers

What was seen is filled in and marked **seen**. For the rest, the page asks five questions at most before
the first result: how often it happens, how long it takes by hand, and whether it is the same each time.
**I do not know** is an answer too. Then a careful assumption counts, and it is marked as one.

Who does the work today is only **You** or **Somebody else**. Orchevia compares no people and keeps no
numbers about one.

## The list

The work stands in three groups:

- **Worth trying.** A good part of it could be prepared, and nothing speaks against a first try.
- **Maybe.** Something is not clear yet, or speaks against it.
- **Leave this as it is.** Setting it up would bring little, or the work belongs to a person.

For each one you see how often it happens, which parts a fixed rule can do, which need an AI, and which a
person has to do and why. Sending, paying and deciding always stay with a person.

**What speaks against it** can be:

- it happens less than twice a month, or it did not happen for five weeks or more
- looking at the results takes as long as the work
- it would save less than a quarter of an hour in a month
- setting it up could take longer than it saves in three months
- it is different each time, or it needs special care, such as work about pay, applicants, contracts, tax or health
- somebody has to decide each time, or nobody answers it at all

### How it is calculated

Open **How this is calculated** to see every number with its source: seen, from you, measured or assumed.

> times in a month × (minutes by hand × share that can be prepared − minutes to look and correct)

The lower end takes the careful number each time, and the upper end the other one. So the lower end can be
below zero: then it would cost you time. The time to set it up is taken off in the first month.

An example: 4 to 5 invoices a month, 30 minutes each, 40 to 70 % prepared, 1 to 2 minutes to look. That is
4 × (30 × 40 % − 2) = 40 minutes at least, and 5 × (30 × 70 % − 1) = 100 minutes at most.

These are the assumptions that Orchevia starts with. Nobody measured them at your place. Change them under
**The assumptions**:

| Assumption                                        | From   | To     |
| ------------------------------------------------- | ------ | ------ |
| Share that can be prepared with fixed rules alone | 60 %   | 90 %   |
| Share with an AI that reads and writes            | 40 %   | 70 %   |
| Share when the work is different each time        | 20 %   | 40 %   |
| Looking at one result and correcting it           | 1 min  | 2 min  |
| Setting it up, once                               | 30 min | 90 min |
| By hand, when nobody said how long                | 3 min  | 6 min  |

When your workflows did at least ten pieces of work, the share comes from your own runs instead and is
marked **measured**. So is the time to look, once you typed how long one look takes under **Settings →
Usage & costs**.

Money only appears when you say what an hour is worth to you. The costs of an AI only appear when your own
runs show them. Otherwise it says that they are not known.

It is an estimate and no promise. It is also no advice about law, tax or staff.

## Try the first one

**Try the first one safely** opens the next step that fits. It starts nothing by itself:

- a ready-made workflow, with made-up examples to test it on
- an [assistant](./assistants.md) for this kind of work, with its jobs and what it knows
- [Teach by example](./teach-by-example.md)
- [Work alongside me](./work-alongside-me.md), for a workflow that is there
- [What if](./what-if-and-benefit.md), when a step of a workflow waits for long
- a schedule, for a workflow that you start yourself at the same time
- a draft in the generator, with the steps that you described

## Was the estimate right?

When you made a workflow after such a step, the page asks whether it is for this work. You can also choose
**More → A workflow does this already**. After 14 days and 5 finished pieces it compares the estimate with
what was measured, and says it too when the estimate was wrong. The time by hand is still the number that
you typed. How it is measured is in [What it brought](./what-if-and-benefit.md#what-it-brought).

## A report for others

**Report for others** makes a page to save as Markdown or as a web page. It says what was seen, what is
assumed and how each number is calculated. Names of files, subjects, steps and columns are left out until
you choose to write them into it. The list of evidence is never in it. Read it before you share it.

## What is kept

- Counts, dates, your answers, and the part of a name or subject that stays the same. What changes from one
  to the next, such as numbers and most names, is replaced by "…". So 40 invoices become one line, "Invoice …
  Mill.pdf". A name that is in all of them stays.
- The list of evidence only when you choose **Keep the list of evidence** before a look. Without it, you
  can open the list until you leave the page.
- Not the place itself. Orchevia only knows whether a later look is about the same one.

All of it stays on this computer and is in no backup. **Forget all of it** deletes everything of this page.

A [paired browser](./connected-workspace.md) that may only view sees the result. Only one with full control
may let Orchevia look somewhere, and it cannot open your questions to an AI.

## What it does not see

- Work that leaves no trace in these places, such as phone calls. Describe it as a process.
- How long you work on something. No clock and no screen is watched.
- Whether a mail was answered from another mailbox, or a file was only copied.
- Kinds of work with fewer than three pieces on two days. They count as not repeated.
