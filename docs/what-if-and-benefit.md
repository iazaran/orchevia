# What if, and what it brought

Two questions about a workflow: what would happen if you changed it, and did it help at all.
Both are answered from the runs on this computer. No AI is asked, and nothing is sent anywhere.

## What if

Open a workflow and choose **More → What if**. You see the workflow as a process:

- how long a piece of work takes from start to end, usually and in the slowest case out of ten
- where work waits: for an approval, an answer, a paused AI plan or its turn
- how often it fails, and at which step
- what the AI programs report as costs
- which steps send or change something outside, and where everything waits for one person

All of it comes from the newest 300 real runs of the last 180 days. Rehearsals, dry runs and
tests do not count. Under **Every step, and where its numbers come from** you see how many runs
each number rests on, and you can open the newest of them.

Where nothing is known, it says so. You can type what you think instead. Such a number stays
marked as an assumption, and it is gone when you close Orchevia.

### Try a change

| Change                         | What it uses                                                                |
| ------------------------------ | --------------------------------------------------------------------------- |
| More or less work comes in     | The number that you type. It shows where work would pile up                 |
| Another AI for a step          | Times and costs of that AI from your runs and comparisons, or what you type |
| A step without an AI           | No costs and nearly no time. Whether a rule can do it is another question   |
| One more approval, or one less | How fast people answered so far                                             |
| People answer faster or slower | The time that you type                                                      |
| Try a step again when it fails | How often the second try helped so far                                      |
| Two steps at the same time     | Only offered when neither needs the result of the other                     |

Two steps go on at the same time only when the second one just reads or works something out. One that can
send or change something waits until the first one went well, and so does one of which nobody knows
what it does: a program, a tool of an app, or another workflow. For a program or a tool, you can say in the
step that it only reads. An AI step counts as one that publishes nothing, unless you turned on **This step
publishes**.

You can put several changes together, and take each one back. The model follows the same rules as a
real run: conditions with the shares that were seen, loops with their limits, steps that wait for
two others, tries, lists, and workflows inside workflows. When the workflow in the editor has
changes that are not saved, it uses those.

Nothing is started, sent or saved. **Use this change** puts the change into your workflow, and the
version before stays in its history.

### How to read the numbers

Each number is a range. In 8 of 10 cases that fit what was seen, the real one lies in it. Few runs
give a wide range, and with fewer than 5 finished runs a warning stands above the numbers. **Can go
either way** means that the change can make it better or worse, as far as your runs tell.

When an AI did not report what a step costs, or not every time, the costs come only **from the prices
that are known**. The missing ones can be higher or lower, so no saving stands there. For an AI whose
price nobody knows, type what you expect. 0 is a price too.

It does not know:

- whether another AI or a rule gives answers that are as good. Compare them on your examples first
- what a mistake would cost you
- what changes when people behave in another way because of the change

The same question always gives the same numbers, because the chance in it is fixed.

## What it brought

**Settings → Usage & costs → Results** shows **What it brought**. It follows the days and the workflow that
you chose at the top of the page. Under **All numbers, and the runs behind them** there are two groups
that are never mixed:

- **Counted from the runs**: finished work, failures, entries that were there already, facts without
  a source, checks that failed first and passed later, approvals where a person said no, texts that
  a person changed, corrections, and the costs that the AI programs reported. Open a number to see
  its runs, and a run to see what happened.
- **Estimates from your numbers**: saved time and money. They rest on what you type under **Your
  numbers**, and they stay empty until you do.

**What counts as one piece of work**

- A run that you started, or that started by itself. Workflows inside it belong to it.
- A run that failed and went on later is one piece, and its costs are added up.
- Rehearsals, dry runs, tests and comparisons never count.
- Work that failed, that a person turned down or that you stopped saved no time.
- A run that only looked and found nothing new saved no time.

**Saved time** is the minutes by hand for each finished piece, without the time that people spent
on looking, answering and correcting. That time is only taken off when you type how long one look
takes. Until then the page says that the number is too high.

**Money** needs an hourly rate and your currency. Costs of AI come in US dollars. They are only taken
off when you type what a dollar costs in your currency, because Orchevia does not look up rates.

**Do your workflows last?** looks at all runs that are still kept here, whatever days you chose and
however many there are:

- after how many tries a workflow gave its first result
- whether it did the same work again on day 8 to 14 after that, and whether a person had to correct it
- your own answer to one question: would you use it for the next one?

**Copy the numbers** gives a short text without names, days and contents. Orchevia sends it nowhere.
Paste it somewhere only if you want to tell somebody how it goes.

## Find out with a pilot

An estimate is only an estimate. A pilot measures.

1. **Set up a pilot** under **What it brought**. Write down how the work is done today, for how long
   the pilot goes on, and what counts as success: how many pieces of work, how much less time, and if
   you want how many may fail or need a correction.
2. **Time 3 to 10 pieces of work by hand**, with the stopwatch or by typing the minutes.
3. **Begin the pilot.** From now on the times by hand stay as they are. You can still change the plan,
   but you have to say why, and the report shows the plan before.
4. **Time your own part** of some pieces of work during the pilot: what you still do, such as
   checking and approving. At least 3 times, and not only the easy ones. A time that you take out
   again stays in the table.
5. **End the pilot.** The result is written down and does not change any more.

The answer is one of these:

| Answer                            | When                                                         |
| --------------------------------- | ------------------------------------------------------------ |
| It helped                         | Every goal was reached, also at the bad end of the range     |
| It did not help                   | On average people needed no less time than before            |
| It did not succeed                | A goal was clearly not reached                               |
| It is not clear                   | The range goes over a goal, so the numbers allow both        |
| It does not say whether it helped | Too little work was finished, or nobody timed their own part |

Below it stands what was not measured, such as how often work by hand went wrong.

A pilot is not a scientific study. It is about one workflow, on one computer, with the pieces of
work that you chose.

## Let somebody else check it

**Report for others…** makes two files. You see both before you save them.

- **The report**, as Markdown or as a web page: the answer, the numbers, what was not measured, and
  how to calculate each number again.
- **The table** (CSV), with one line for each piece of work: the day, how long it took, how it ended,
  the costs and the counts. A pilot also has a line for each timed piece, also for those that were
  taken out.

There are no words of the work in them, no names of people and no accounts. The name of the
workflow is only there when you want it. In your own words, private details that the rules find get
neutral words. Rules miss things, so read the report before you give it away.

The report has the SHA-256 checksum of the table. With it a reader can see that both belong
together and that nobody changed the table later. It does not prove that the work was done. For
that, a reader can ask to see runs: the table has the beginning of each run's id.

### How the ranges of a pilot are calculated

- **Average time**: the mean, plus and minus Student's t (5 percent on each side) times the standard
  deviation, divided by the square root of the number of times. It is at least a tenth of the mean
  and at least half a minute, because nobody works like a clock.
- **Saved time for one piece**: from the low end by hand without the high end with Orchevia, to the
  high end by hand without the low end with Orchevia. This is wider than it has to be, on purpose.
- **Failed or corrected out of 100**: the range of Wilson with z = 1.645.

## Who can see and change it

A paired browser that may only look sees the model and the results. Setting up, timing and ending
a pilot, your numbers and **Use this change** need full access. Your numbers and pilots stay on the
computer, and they are part of its backup.
