# Work alongside me

You have a workflow that could answer mails, file documents or fill a table. Would it do that the
way you do? Let it work alongside you for a week. For each new item it prepares in private what it
would do. You go on working as always. Then you see both next to each other, and you decide.

While it works alongside you, it sends nothing, saves nothing and changes nothing. A good week gives
it no permission either: turning it on is a step of its own.

## Begin

Open the workflow and choose **More → Work alongside me**. The form of a new automation offers it too,
and so does the last page of [Teach by example](./teach-by-example.md).

1. Say where new things come from: files in a folder, mails in one folder of a mailbox, entries of a
   site, or texts that you paste.
2. If you want, say where your own work can be seen: your sent mails in the same mailbox, a folder
   with your results, or a table (`.csv` or `.tsv`). Nothing is chosen for you. Without a place, you
   say what you did with one click.
3. Press **See what you agree to**. You read which places it reads, which AI gets the text and where
   that AI runs, how many questions it may ask, which steps it holds back, and when it ends.
4. **Yes, work alongside me** begins it. Nothing is read before that, and no table is opened. The yes
   counts for exactly what you read. When something changed meanwhile, also on another device, you
   read it again first.

It begins with what comes from then on, and it always has an end: a week, or up to a month. You can
also set how many questions it may ask an AI in all, and the highest cost in USD. When one of them
is used up, it asks no AI any more and says so. The cost is what the AI reports. Some report none,
and the comparison says how often. One suggestion that is being prepared at that moment is finished.
Items that still wait for a suggestion when the time is over get none, and the comparison says so.

A workflow that already starts by itself cannot work alongside you. Pause its automation
first. When you switch one on later, the comparison ends.

## What it reads

- Only the places that you read in the consent. Never your screen, your keyboard, your clipboard or
  other apps.
- In a mailbox, mails stay unread and where they are. Of your sent mails it first looks only at whom
  each new one answers. It reads the text when that mail answers one of the items. A text of more
  than 100 KB is not compared.
- A workflow that only gets the names of new files opens none of them, and neither does the
  comparison.
- Of a results folder it reads new and changed files, up to 200 KB of plain text each. For other
  files it knows the name, and says that the content cannot be compared. When the workflow opens the
  new files itself, it also sees whether a result is the very same file.
- Texts from others go to an AI only as marked texts, as in every
  [workflow](./scheduling.md#texts-from-strangers).

## What it holds back

It works like a [rehearsal](./execution.md#rehearse-a-workflow): steps that read and AI steps really
run, and every step that would send, post, save or change something is only shown to you, word for
word. This also counts for workflows that the workflow runs, after a restart, and from a connected
browser. Such a run cannot be continued as a real one.

A step that asks for your approval does not ask. The suggestion goes on as if you had said yes. An
AI step that stops to ask you a question gives no suggestion, and the item says so.

## The comparison

The page of the workflow shows one line: "Working alongside you until Friday. 12 suggestions, 9
compared." **Compare** opens the items.

| It says          | What it means                                                                  |
| ---------------- | ------------------------------------------------------------------------------ |
| The same         | The same words in the same kind of place, or you said so                       |
| Different        | You both did something, and it is not the same. The differences are shown      |
| Missed           | You did something, and it would have done nothing                              |
| False alarm      | It would have done something, and you did nothing                              |
| Waiting          | You did nothing with it so far. It still counts when you do it later           |
| Which one?       | Something that you did could belong to this item or to another one. You say it |
| What did you do? | Your own work cannot be seen for this item. You say it                         |
| Not comparable   | It cannot be said, with the reason, such as a PDF or a web request             |

- After two days without anything from you, an item counts as "you did nothing". You can set 12
  hours up to a week. It counts only when Orchevia looked in your places after that time.
- Orchevia calls something the same only when it sees that. Spaces, line breaks, the mail that you
  answered and your signature do not count. A number, date or amount in a table may be written in
  another way. When the words are others and mean the same, choose **For me it is the same**.
- A mail belongs to the item that it answers. A file belongs to the item when it has the name that
  was suggested, the name of the item in it, or the same content. A row belongs to the item when it
  has a value that only this item has. When two items fit, Orchevia asks and does not guess.
- **I did it differently** takes the text that you wrote yourself, if you want to add it.

You get one line in the Inbox when it is over. You can also choose one line a day at most, or none.

## Then you decide

- **Keep as an example** keeps an item under **More → Examples and tests**, with what you did as the
  right result. Later changes of the workflow are
  [tested](./execution.md#test-a-change-on-past-work) on it.
- **Go on for longer** asks for your yes again. You choose whether the comparison goes on or a new one
  begins in its place, which deletes the items of before.
- **Stop** ends it. The comparison stays.
- **Delete all of it** deletes the suggestions, the texts that were read, what was seen of your own
  work, and the comparison itself. Examples that you kept stay.
- **Turn it on** first says what the comparison showed, such as "In 3 of 20 cases it would have done
  something else". Then the normal form of an automation opens, with its own questions. For a folder or
  a site it asks whether the items of the week are done. The automation is off until you answer. If you
  say nothing else, they are done, and it works with what comes from now on.

## When something changes

- **You change the workflow**, or what its AI or apps may do. New items wait, and you are asked
  whether the comparison goes on. Suggestions of the workflow before the change stay in the list,
  are marked, and count in none of the numbers. When the changed workflow would open files of which
  it only got the names, or the attached files of mails, nothing new is read before you say yes.
- **The computer sleeps or Orchevia is closed.** It goes on afterwards, and the comparison names the
  time in which nobody looked. Files, mails and entries that came meanwhile are still found. A
  suggestion that was ready is kept, and every question that was asked counts for your limit.
- **A mailbox, site or folder cannot be reached.** The line says it, and it tries again by itself.
- **It ends while a suggestion is being finished.** What is ready by then stays in the comparison.
- **You delete the workflow.** The comparison ends and is deleted with it. When the workflow cannot be
  deleted, the comparison goes on as before.

## Where it stays

Everything is on your computer. It is in no backup, no export and no shared copy, so a restored
backup has no comparison. At most 500 items are kept in one comparison.

A [connected browser](./connected-workspace.md) that may only view sees the comparison. One that may
also run workflows can say what you did, and stop it. Beginning, pasting, keeping examples, deleting
and turning on need full access.
