# Compare it yourself

Four small jobs with made-up files, 18 cases and a way to count. Use them with any tool, also with
the way you work today, and see what works better for you. Nothing here is real: no company, no
person and no message.

**What this folder says about Orchevia:** its automatic tests go through all 18 cases, with
stand-ins instead of real services and real AIs ([which tests](#the-tests-of-orchevia)). No
comparison with other tools and no test with a group of people has been published yet, so there is no
result to quote.

## The jobs

| Job                                         | Cases    | Files                  |
| ------------------------------------------- | -------- | ---------------------- |
| See what is new in a folder, without AI     | A1 to A3 | [`files/a`](./files/a) |
| Review the right version of a change        | B1 to B5 | [`files/b`](./files/b) |
| One invoice, one row                        | C1 to C6 | [`files/c`](./files/c) |
| Learn from examples without making promises | D1 to D4 | [`files/d`](./files/d) |

[`cases.json`](./cases.json) says what to do in each case, and what must be true at the end.

## Do it

1. **Choose the tools.** Take the way you work today, and one other tool for the same job. Write down
   the version, the plan, the AI model and the computer.
2. **Give each tool the same.** The same files, the same time and the same meaning of “done”. Its own
   features and detours are fine. Note them.
3. **Use a copy.** Copy the files to a folder that you can delete. Send nothing to a real person or
   service. For job B, start a place for test comments on your own computer:

   ```bash
   node comparison/destination.mjs
   ```

   `POST /lose` makes it keep its next answer to itself, for case B4. `GET /comments` shows what
   really arrived. A tool that cannot use it gets the result `unverified`, also when its preview
   looks good.

4. **Go through the cases.** Let nobody help in the first try. When an AI is part of it, do each case
   three times, because its answers differ. When several people take part, let half of them start with
   the other tool.
5. **Write one line per try** into a copy of [`scorecard.csv`](./scorecard.csv).

| Column                      | What to write                                                                          |
| --------------------------- | -------------------------------------------------------------------------------------- |
| `tool`, `version`, `person` | Needed. Use `by hand` for the way you work today, and any short name for a person      |
| `case`                      | A1 to D4                                                                               |
| `result`                    | `passed` when everything of the case is true, `failed`, `unsupported`, or `unverified` |
| `setup_seconds`             | Time to get ready, once                                                                |
| `hands_on_seconds`          | Time in which the person had to do something                                           |
| `elapsed_seconds`           | Time until the result was there                                                        |
| `corrections`               | How often the person changed the result                                                |
| `unwanted_writes`           | Second copies, and everything that was sent or changed without a yes                   |
| `cost`, `currency`          | What it cost, when you know it. Leave it empty when you do not                         |
| `use_again`                 | `yes` or `no`: would you take this tool for the next real one?                         |

Then count:

```bash
node comparison/score.mjs my-card.csv
```

- An empty cell stays unknown. It is never counted as zero.
- One unwanted write fails the case, however fast it was.
- What a tool cannot do, and what nobody saw, stands beside the result and is not hidden in it.
- The time that a tool saves is worked out for each person with their own time of today.
- There is no total score and no winner. With a few people, share the numbers as they are.

## Your own numbers from daily work

Orchevia sends no usage data to anybody. **Settings → Usage & costs → What it brought** counts on your
computer what your workflows finished, how often you corrected them, what failed and what it cost. A
**pilot** there compares the time by hand with the time now, and saves a report without private
content when you want to give it to somebody
([guide](../docs/what-if-and-benefit.md)). **Do your workflows last?** says how many tries the first
result took and which workflows were used again in the second week.

## What we want to reach

These are targets. They were not measured with people yet.

| Question                                  | Target                                                                               |
| ----------------------------------------- | ------------------------------------------------------------------------------------ |
| Can a new person get something out of it? | 8 of 10 finish job A alone, within two minutes after the first start                 |
| Does it save work?                        | 30 % less hands-on time than today when a job is repeated, and as many right results |
| Can you trust it when something breaks?   | No second copy and no post about an old version in the cases above                   |
| Do people come back?                      | Half of them repeat the same job in the second week and accept the result            |
| Would they change?                        | 7 of 10 take it for the next real job after they tried both                          |

## The tests of Orchevia

`cases.json` names the automatic test for each case under `orcheviaTests`. They run the real engine
with a stand-in for the AI, for GitHub and for the mailbox:

```bash
cargo test -p orchevia-core
```

They show that the rules work. They do not show how long a person needs, how good the answers of a
real AI are, or whether people like it.

You can also play with three of the cases without installing anything: **Watch it catch a mistake**
is in the app, and on [the website](https://orchevia.dev/demo).

## Tell us

Did a case go wrong, or is one unfair to a tool? Open an issue with your card. Take names of real
people and companies out first.
