# Teach by example

You do not have to describe a job. Show what you would do, and Orchevia finds the rule.

Open it with **Teach by example** on Home, in the menu of **Workflows** or with the search
(Ctrl or ⌘ + K).

1. Give two texts, each with the answer that you would write. Add one text that gets **no
   answer**, such as a cancelled booking.
2. Press **Find the rule**. Orchevia shows which values it takes out of a text, where each one
   stands, what it writes, and when it does nothing. You can give the values other names.
3. Where your examples leave something open, it asks. Each question has an answer already, so
   you only change what is wrong. A limit that is no number, or that your examples contradict, is
   named, and you cannot save with it.
4. Try a text that it has not seen. **This is right** keeps it as a test. **It should be
   different** teaches it one more example. When you change a limit or another answer later,
   Orchevia looks at these texts again and names each one that the workflow would treat
   differently now. You decide about them before you can save.
5. Say where new texts come from: you paste them in, or they come from new mails, a site or a page
   that changes.
6. **Make the workflow** makes normal steps that you can open and change. For mails and sites, the
   next page asks which ones. Nothing starts before you switch it on.
7. Not sure yet? **Let it work alongside me first** compares it with your own work for a while,
   before it does anything by itself. [How that works](./work-alongside-me.md).

No AI reads your examples, and nothing leaves your computer.

## What it does with a new text

| The text                                                       | What happens                            |
| -------------------------------------------------------------- | --------------------------------------- |
| Has every value, like your examples                            | The answer comes into your Inbox        |
| Is like the one that gets no answer                            | Nothing. The run says why               |
| Misses a value, has a new one, or one that can mean two things | No answer. It asks you to look, and why |
| Says more than your examples did, such as a wish or a question | No answer. It asks you to look, and why |

So a booking with "check-in unknown" never becomes a promise. The workflow sends nothing to
anyone else. To send the answer, replace the last step, and put **Ask me before it goes on** in
front of it.

A text can also be data (JSON), for example from another program. Then the values are fields.

## Your examples stay as tests

They are under **More → Examples and tests** of the new workflow. After each later change you see
whether they still come out the same. A text that you tried and called right stays apart: nothing
was learned from it, so it shows whether the rule holds.

When you [share the workflow](./share-a-routine.md), only examples that you called made up go along.

## When there is no rule

Some answers have parts that are not in the text. Orchevia names those parts. You can take them
out of the answers, or let an AI that you choose write them. It gets your examples and each new
text. A step without AI then compares every price, date and time in its answer with the text, and
you get the answer only when all of them stand there.

## Limits

- It reads places and signs, not meaning: "after `Name:`", "the 2nd part between commas", "the
  1st line". For texts that everybody writes in another way, use an AI.
- Up to 6,000 characters for each text.
- The answers come from one text. It cannot look something up on the way. Add a step for that.
