# Review findings

## Finding model

| Field                            | Meaning                                                  |
| -------------------------------- | -------------------------------------------------------- |
| `severity`                       | `P0`/`P1`/`P2`/`P3`/`info` — from the agent's own report |
| `category`                       | free-form bucket (correctness, security, …)              |
| `title` / `explanation`          | human-readable                                           |
| `file`, `line_start`, `line_end` | only when the agent provided them — never fabricated     |
| `confidence`                     | only when the agent stated it                            |
| `source`                         | `nodeId (profile)` provenance                            |
| `suggested_fix`                  | when provided                                            |
| `fingerprint`                    | stable FNV-1a hash for cross-agent dedup                 |

`P0`/`P1` are **actionable** (fix-loop trigger, notification trigger).

## Agent convention

Ask review agents to emit fenced blocks:

````text
```finding
severity: P1
category: correctness
file: src/cart.ts
line: 42
title: Unchecked empty cart
explanation: Checkout proceeds with zero items.
fix: Guard on cart.length.
```
````

The parser is tolerant (multi-line values join, unknown keys ignored, blocks
without titles dropped). Ordinary Agent output stays in the Runs transcript
and formatted report; only valid fenced blocks appear as findings. Locations
are never invented.

## Deduplication

An identical fingerprint from two reviewers groups into one finding with both
sources listed, sorted P0 → info. The Runs view shows findings per run;
completion with actionable findings raises a notification (opt-out capable).

## Review rounds

When a reviewer step succeeds more than once, expand **Review rounds** in Runs.
Open a finding to see the successful visits that reported it, including the
original wording, locations and severities. The visit links jump to their
step cards.

| Status       | Meaning for this reviewer                                              |
| ------------ | ---------------------------------------------------------------------- |
| Fixed        | Reported before, absent from the latest completed visit.               |
| Still open   | Reported in both of the two latest completed visits.                   |
| New          | First reported in the latest visit.                                    |
| Reintroduced | Reported earlier, absent in an intervening visit, then reported again. |

Orchevia matches the same reviewer step, file and normalized title, using nearby
line ranges to distinguish duplicate titles. A matching finding can change
severity. The comparison uses what the reviewers reported. It cannot verify a
fix that a later reviewer omitted or identify a finding whose title was
completely rewritten. Failed attempts, reused results, dry runs and feedback
decision rows do not form review visits. The existing severity gate continues to
route on the latest step output.

For a focused fixer handoff, reference both reviewers' current outputs in the
fixer's context and ask it to verify each P0/P1 against the diff, fix confirmed
issues and explain any it skips. To reconcile disagreements, add an Agent step
after both reviews with both outputs as context. Pass its verified list to the
fixer. Keep subsequent reviewer prompts independent of the earlier findings.

## When reviewers disagree

**What is certain** on the page of a run (v1.2.0) shows it when AI steps do not say the
same: one says that the change is fine and another that it is not, or two report the
same place with another severity. For each disagreement you see

- what each side says, in its own words;
- which answer the run went on with, when a condition step chose the way, and what a
  person approved or rejected after it. When nothing in the run decided between them, it
  says so;
- the values that a test really used. One reviewer says that free shipping works, and
  another sees that the code has `> 100` and the ticket says "100 or more". The value 100
  is listed as tested only when the command or the output of a test step has it;
- the tests that a reviewer proposes. They are marked as not run.

A disagreement is **settled** when the reviewers say the same in a later round, or when
the work was changed and the ones who looked after that are content.

The verdict of a step comes from its `PASS` or `FAIL`, its finding blocks, or a sentence
that says clearly whether the work is fine. When it is not clear, the step has
no verdict and takes no side. A step that changed files itself is no reviewer.

When the pull request or the files changed after the review, its lines say **Changed
since**. [More about this part](execution.md#what-is-certain-v120)

## Severity honesty

Orchevia does not grade prose. If agents disagree on severity, both findings
stand (different fingerprints) unless textually identical. Tune the review
prompts, not the parser.

For conditions, `node.<id>.severity` takes the highest severity among a step's
finding blocks. Without blocks it falls back to `P0`–`P3` tags in the text,
ignoring the scale (`P0–P3`) and negations such as "No P0/P1 issues found", so a
clean review does not route as a blocking one. See
[conditions](execution.md#conditions).

The built-in **Review Pull Request** template fetches the PR's details and diff,
runs Claude and Codex in parallel, and asks for your approval before posting one
comment with both reviews. A clean review ends without posting.

## Reviews by people and bots on GitHub

Four GitHub steps cover the end of the work on a branch. [Integrations](integrations.md)
describes each of them. A usual order is:

1. **Push the branch**, then **Open a pull request** and **Wait until the checks are done**.
2. **Ask for a review**, for example from `{{input.reviewers}}`.
3. **Wait for a review** of a person or a bot, with **Go on when no review comes in time**.
4. A Condition: `node.<id>.open` is greater than `0`.
5. An AI step reads `{{node.<id>.conversations}}`, fixes the files and answers with a JSON
   list of `id`, `answer` and `solved`. Another step commits the files.
6. **Push the branch** again, then **Answer the conversations of a review**, and go back
   to step 3. **How often it may run in one run** sets the end of the loop.

Put an Approval before each step that sends something when you want to see it first.

## Formatted reports

Runs renders Markdown tables (including alignment), headings, nested numbered
and bullet lists, inline code, fenced code blocks, emphasis and links. Ordered
items stay in one list across blank lines, so repeated `1.` source markers count
up normally. Tables scroll horizontally and long reports remain in bounded
scroll regions. Raw output, Copy, Save as .md and full report controls remain
available. Raw HTML is escaped; links permit only HTTP, HTTPS, mailto and anchors,
with external links isolated from the app window.

Entering Runs refreshes current run data every time, including returning after
another page. Selection is kept, and selected results refresh too. Active work
uses one polling loop with no overlapping requests; older list responses cannot
replace newer data. An entry-refresh failure shows an error and retains cached
history for retry.
