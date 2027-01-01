# Workflow context and cost controls

These controls work for any workflow using Claude or Codex Agent Profiles. They
are optional; existing saved workflows continue to start fresh. Orchevia uses your
locally installed CLI and authentication. It does not call a model provider itself.

## Before enabling faster or scheduled work

- For Claude Code and Codex, [profile speed](./agents.md#profile-speed) and
  reasoning effort are independent. **Check if Fast works** checks support.
  It does not quote a price. Fast may consume more of your plan.
- [Motif](./scheduling.md#motif-change-reports) can compare snapshots without
  using an AI profile. The Claude briefing starts with zero attempts allowed.
  A positive allowance limits attempts per workflow over a rolling 24 hours.
  It does not cap the cost of an individual attempt.

## Reuse related work within a run

In the panel of an AI step, under **More settings**, give an implementer and its later fix nodes the same
name in **Keep one conversation**, such as `implementation-{{input.ticket}}`. They must use the
same complete profile configuration and effective working directory. The desktop
engine canonicalizes directories, serializes members of the group, and resumes
only the explicit successful session ID returned by the CLI. Unrelated groups
remain concurrent. A separate run always starts fresh.

Use a short follow-up instruction that identifies the new task. The earlier
conversation stays with the CLI; avoid pasting the initial instructions or full
implementation output again. Profile skills still apply each turn. Keep independent
reviewers fresh, or give each reviewer a separate group when continuity is explicitly
wanted. Include an item key when processing multiple tickets or PRs within one run.
A rendered group must be nonempty, at most 256 characters, with no line breaks.
Use documented namespaces (`workflow.*`, `input.*`, `ticket.*`, `node.<id>.output`
or other supported node fields). Bare `{{nodeId}}` group variables are rejected;
write `{{node.nodeId.output}}` so validation, rendering and reference remapping agree.

**Start fresh after** is 4 steps by default (range 1–20). The next node starts a
fresh session when this limit is reached. Editing any profile setting or changing
the directory also starts fresh. Successful metadata survives an approval pause.
Failed, timed out, cancelled, malformed or incomplete turns are not reusable.
A failed resumed turn is attempted once even if its node has a retry policy:
replaying it could repeat file changes or other side effects. A later group member
starts fresh; there is no hidden fresh fallback. Explicit retries of an initial
fresh turn start new sessions, subject to the existing retry bounds.

Custom CLI profiles cannot join a session group. Managed nodes own stream and
resume arguments: remove conflicting `--resume`, `--continue`, `--last`, output
format, session persistence, or CLI directory/worktree flags from the profile's
extra arguments, including alternative Claude selectors `--from-pr` and `--teleport`.
Validation explains conflicts before execution. Nodes without a group start a
fresh conversation each time; they still use structured output unless the profile's
extra arguments set the output format (then they use text output and report no usage).

## Pass only relevant outputs between agents

Open **Also give it the results of other steps** under **More settings**. `contextRefs` accepts
up to 16 unique other node IDs (readable keys in Simple JSON). Every selected node
must already have completed when this Agent starts; make that dependency explicit
with graph edges. The latest completed result supplies stdout and available stderr.
Failed/cancelled/skipped completed results can be passed to a recovery node.

**Context character budget** defaults to 12000 combined excerpt characters
(range 256–64000). The budget is divided across references, in selection order.
Long outputs retain their beginning and end with a visible truncation marker;
short outputs are included completely. Headers and markers add a small bounded
overhead. This does not summarize meaning or guarantee that every finding remains
in the excerpt. Inspect full source/diffs or increase the budget when exact detail
matters. Avoid also writing `{{node.review.output}}` into the prompt for the same
selected output; that would duplicate it and bypass the excerpt budget.

Full captured logs stay in Runs; context budgets only affect the next prompt.
Existing stdout/stderr capture limits still apply (200000 characters each).
Claude and Codex nodes store the final response and readable agent activity
separately; conditions and severity routing see clean final text instead of JSON
envelopes.
Command preview shows the fresh profile command; session IDs and handoff contents
are selected at runtime.

## Portable example

The Agent config in Simple JSON uses the same optional controls (document v1,
runtime schema v6). Profile names and node keys remain portable:

```json
{
  "profileName": "Claude Code — Implementation",
  "prompt": "Fix the current review findings, verify them against source, and run relevant tests.",
  "sessionGroup": "implementation-{{input.ticket}}",
  "sessionMaxTurns": 4,
  "contextRefs": ["review"],
  "contextMaxChars": 12000
}
```

Declare `ticket` as a workflow input and connect the completed review to this fix
node. The earlier implementer uses the same profile/group and directory. References
are remapped when importing, cloning workflows or instantiating templates. Arrange
preserves these settings; Optimize preserves omitted settings and shows proposed
behavior changes for review. An explicit empty `contextRefs` list clears handoffs.

## Samples, templates and generation

New built-in templates pass relevant plans, implementation/test results, PR file
lists and findings as bounded handoffs. Ticket to Draft PR shares implementation
context with fixes; Address Review Feedback retains fix context through bounded
cycles. Reviewers stay fresh. The Plan → Implement → Review, PR Review and Review
Loop samples use the same controls. Existing saved copies are never rewritten.

Workflow Generator and Workflow Assistance are instructed to choose short follow-up
prompts, scoped session groups, useful predecessor excerpts and independent reviews,
while preserving required work, dependencies, approvals, requested provider/model
and explicit developer instructions. Preview and validation remain required before
running. These controls can reduce duplicated input; their effectiveness depends
on the task and CLI. They do not substitute for necessary context or quality checks.

Check the [recommended profiles](./agents.md#recommended-setup) before
adding them. New helpers follow the CLI’s effort setting. Levels have different
meanings across models and providers. Choose a different model or effort in **Settings → AI agents**.
Adding profiles does not run their tools. Each setup check uses your account.

## Measure with reported facts

Runs display fresh/resumed context and turn count. Token/cache counts and dollar
estimates are available in the closed part **What the AI used** on each step; the timeline's
**What the AI used** includes estimate coverage after agent attempts finish. Before
any attempt has reported or finished without a report, the empty summary is hidden.
A missing USD report stays unknown; it is never converted to zero.

Claude's `total_cost_usd` is kept as `agentUsage.reported_cost_usd`. Since version
2.1.277 Claude Code adds what a conversation cost before to every turn that continues
it, and Codex does the same with its tokens. Orchevia keeps only what each turn added
(v1.3.1), so a shared conversation is not counted twice in the run, the spend limit or
the monthly budget. When the two numbers do not fit together, for example because the
program was updated in between, the reported number stays as it is. The dollars are the
**API value**: what pay-as-you-go API pricing would charge for the same tokens, not a
subscription charge. Claude documents that its session dollar figure is computed from
token pricing and is not relevant to billing for Pro, Max and Ultra plans. Codex
reports tokens but no dollar figure. API users should check their billing console for
authoritative charges. Orchevia cannot see subscription limits or the remaining
five-hour quota; check the provider's usage page or interactive CLI usage view for
those. What it can show is an **estimated cost** on the plans you enter (see Usage &
costs below). Longer histories can increase input
cost; caching and compaction depend on the CLI/provider. No savings percentage is
promised. Browser development uses simulated sessions and reports no token spend;
its directory normalization cannot resolve filesystem symlinks.

Provider references: [Codex non-interactive mode](https://learn.chatgpt.com/docs/non-interactive-mode),
[Claude CLI reference](https://code.claude.com/docs/en/cli-reference),
[Claude cost guidance](https://code.claude.com/docs/en/costs).

## Reported-spend guard

Open **Usage limits** (or override per run in the start form) and enter a positive
USD threshold, or leave it blank for
ordinary execution. The guard adds up finite, nonnegative structured
`agentUsage.reported_cost_usd` for newly executed Agent attempts. It does not
estimate dollars from tokens or text patterns. Reused and simulated results do
not contribute. Runs reports the number of attempts with estimates and attempts
missing USD reports inside collapsed usage details; unknown coverage means the
estimate is partial.

Claude Agent nodes report USD in their structured result, with or without a session
group. Codex reports tokens but no USD. Custom CLIs, profiles whose extra arguments
force text output (Runs shows a note) and legacy plain-text results report none. A
missing report cannot trigger a dollar guard; unsupported calls can therefore
continue. This is neither a provider quota meter
nor a universal hard billing cap. Provider-native budget flags are not configured
by this feature.

Once the reported estimate reaches the threshold, no further effectful work is dispatched.
Already running siblings finish and may increase the reported estimate further. The engine then
pauses if more tools are ready; pure graph completion may finish the run. Choose
**Decide about the limit**, then enter a threshold above the reported total or choose
**Go on without this limit**. Decisions are atomic, identify the exact
pause, persist across restart, and reject stale/duplicate continuation. Ordinary
workflow approvals cannot authorize a spend pause. Cancel keeps partial output.

## Workflow usage limits (v0.1.14)

Open **Usage limits** in the Workflows toolbar to save optional per-workflow
controls; the start form shows the effective values and accepts a clearly marked
override for one run. Empty clears a limit back to ordinary execution. Every run
snapshots its effective limits at start (manual, scheduled and watcher runs
alike), so later workflow edits never change an existing run.

- **AI attempts, at most (enforced).** Total dispatched AI attempts,
  counting retries and loop visits. Capacity is reserved before parallel
  siblings dispatch, so they cannot each spend the same remaining allowance.
  Consumption persists across approvals, restarts and continuations; recovery
  starts a new budget and reused or simulated results are never re-charged.
  Exhaustion preserves partial output and pauses the run durably: extend the
  budget explicitly or cancel. A stale or duplicate continuation is rejected,
  and ordinary approval cannot clear a usage pause.
- **Tool uses and helpers of the AI (advice to the AI).** Allowances per run or per Agent node
  travel as guidance inside each Agent prompt (one injected policy block per
  invocation, never recursively copied) and are observed where the CLI reports
  them. The CLI owns its tool loop, so these never hard-stop work. Per-node
  values are that step's share, never the whole workflow budget; stricter node
  instructions always win, and the policy never mentions subscription balances.
  Each dispatch uses the remaining observed run allowance and reserves a share for
  other possible attempts. Retries receive refreshed guidance, and a node's own
  allowance can only tighten the workflow allowance. Unsupported or incomplete
  observations remain visible coverage limits; these figures are not hard caps.
- **Runs started by a step (v1.1.0).** The attempts and spend of workflows that a **Run a
  workflow** step starts count here too, and a limit on the first workflow covers them
  all. If the limit is reached below, that run pauses and the runs above wait. Extending
  it there does not raise the limit above.
- **API value in USD, at most.** The existing reported-spend guard, saved
  per workflow and overridable per run as before.

An incomplete or budget-limited review is neither approval nor evidence of
cleanliness: guard-paused nodes record no success marker, contribute no
findings, and release no dependent approvals, publications or side effects
until the required work actually runs.
Reaching a limit set for one step (turns, budget or output length) and missing
terminal responses stop the
graph without taking ordinary failure routes. Prompt-only allowances still depend
on the agent following the guidance; Orchevia does not infer completion or reliable
dollar balances from arbitrary prose.
A limit of your account, such as a used-up Claude or Codex plan, ends the step as
failed. Its failure route still runs, for example with a step on another AI.
Explicit local process timeouts retain configured retries and failure recovery.

### Control coverage

| Control               | Claude                          | Codex                | Custom/text |
| --------------------- | ------------------------------- | -------------------- | ----------- |
| AI attempts per run   | enforced                        | enforced             | enforced    |
| Agentic turns         | advisory                        | advisory             | unsupported |
| Individual tool calls | advisory (+observed)            | observed             | unsupported |
| Nested subagents      | advisory (+observed Task/Agent) | advisory             | unsupported |
| Spend estimate pause  | enforced (can overshoot)        | unsupported (no USD) | unsupported |

Orchevia passes no `--max-turns`/`--max-budget-usd` flags itself. Claude's
`--max-turns` counts agentic turns, not individual tools, and its
`--max-budget-usd` is a client-side API estimate that can overshoot; users may
pass them via a profile's extra arguments as the CLI's own enforcement. Codex
has no verified equivalent flags. Killing a process after a streamed tool event
never un-runs that tool. No SDK, provider or gateway layer is introduced to
manufacture enforcement that does not exist.

### The most AI attempts of a run (v1.1.0)

The start form and the **Usage limits** dialog show how many AI attempts a run can make
at most. Each AI step counts its visits, times its attempts per visit, times one plus
its rounds of questions. All branches are added up, so most runs need far fewer.
Corrections after your feedback come on top.

A step that runs another workflow adds the AI steps of that workflow, for each of its
visits and each item of its list. The length of a list is known when it is written in the
step or comes from an input you filled in. Otherwise the line counts one item and says
so: each further item adds the same number again, for up to 50 items. The cost range then
is for one item in each list, too. The costs of a workflow below come from earlier
attempts of that workflow.

After three attempts with a reported cost on each model of the workflow, the form also
shows a cost range. It uses the middle half of the costs that the CLI reported for this
workflow and multiplies them by the attempts, or by the limit when that is lower. This
is an API value, not a bill: a subscription may not charge it. The range needs a named
model in every AI profile. CLIs that report no cost, such as Codex, give no range.

## Usage & costs page

This part is about tokens and costs. What the work brought, what a change would do, and how to
measure it with a pilot is in [What if, and what it brought](./what-if-and-benefit.md).

The page has three parts. **Costs** is what your AIs used, **Results** is
[what the work brought](./what-if-and-benefit.md), and **Plans** holds what you pay
and the monthly budget. The days and the workflow that you choose count for the
first two.

**Settings → Usage & costs** aggregates run history in the backend over
every stored run — never a capped recent list — with date presets and range,
workflow, AI provider and model filters, a daily chart, and a tabbed Workflow, AI
profile and Provider & model breakdown. Boundaries are inclusive start /
exclusive end, grouped by UTC day with the display timezone shown. The chart is
a bounded panel of agent attempts per UTC day with zero-filled gaps and an
expandable daily table; daily USD stays a reported subtotal, not proven
coverage. The filled chart span is capped at 366 days; longer ranges retain all
actual days with runs in the daily table. Unreported tool/subagent counters stay
unknown. Plan settings can retry loading and lock draft controls while loading
or saving. Workflow names and adapter/model identity are recorded
at execution time; legacy rows stay “unknown”, never zero. Fixtures and reused
outputs contribute no new consumption; duplicate terminal events and
parent/subagent wrapper rows are not double-counted. Workflow-run counts are
execution counts, not completed PR or ticket counts.

AI profile rows include distinct runs, dispatched attempts, execution time and
CLI-reported API estimates with missing-report coverage. Profile IDs come from
the run's saved workflow, so reassigning a node later does not change attribution.
Existing profiles display their current names; deleted profiles retain their IDs,
and history without a saved identity stays unknown. This replaces the usage panel
on Agents, which now focuses on configuring profiles.

**Monthly budget** (v1.1.0) adds up the dollars that the CLIs reported for AI steps of
this calendar month (UTC). Providers with a monthly plan or free use in **Your plans**
do not count, because their steps have no price of their own. Orchevia adds an Inbox
entry, and sends your alerts, at 80 and at 100 percent, once each month. With
**Hold schedules and watchers** on, automations with AI steps skip their starts from
100 percent until the next month or a higher budget. Runs that have started continue,
and you can still start workflows yourself. Steps without a reported amount are counted
and shown, so a budget is a guide and not a billing limit. Deleting runs does not
lower the amount of the month.

**Estimated cost** follows **Your plans**. In **Settings → AI agents**,
choose **Plan & usage** on an agent's card, or open **Usage & costs → Plans**.
Choose a monthly plan with the fee and optional name, pay per use, free/local,
or leave billing unset. The editor covers detected CLIs, configured profiles
and attributable history in the selected date range. Saved Claude Code and
Codex plans keep their existing keys.

Built-in CLIs and known presets each have their own plan. For a manually
configured Custom CLI, the plan covers that profile and its current executable.
Changing the executable leaves the old history with its original identity.
Older Custom CLI attempts without a recorded billing identity remain
unattributed. They still contribute to any reported API value.
A monthly plan costs its fee divided by the days in that month, for each UTC day
on which an Orchevia run that used its CLI started (a run is counted on the day it
started, even if it ends after midnight); on a day with no Orchevia work it costs
Orchevia nothing. With a workflow or model filter, each day's fee is split by
agent time against everything that provider ran that day, so filtered
views add up to the whole. An optional **Orchevia's share** (percent, blank = 100) lowers the figure for people who also use the CLIs heavily on their own.
Pay per use uses the CLI's reported API value. Attempts with a missing
dollar report stay unknown. The free/local setting allocates USD 0 and
CLI-reported API value remains visible separately. Unattributed attempts and
agents with unset billing leave the estimate partial.
The page begins with this month, the same days as on Home. The overview shows one amount: the
estimated cost, or the API value while no plan is entered. **How this is counted** has the API
value and, when both are complete, how many times the plan cost that value is, with the tools and
helpers that the AIs used; **Cost by service** lists each provider's plan,
days used, attempts, estimated cost and API value, and the daily table adds an
estimated cost column. Each finished run's header shows its own part of the
day's fee the same way (**Cost on your plans**). For example, a day with
USD 62.88 of API value on USD 120 + USD 24 monthly plans in a 31-day month
costs about USD 4.65 when Orchevia was the only user that day.

Claude steps run `claude -p`. Signed in with a Claude plan, they use that plan's limits,
like your own work in the CLI, so choose **Monthly plan**. With an API key from a Console
organization linked to a Max, Ultra or Team plan, they use the plan's monthly API credits
first. Orchevia cannot see those credits, so **Pay per use** shows the full API value,
which is more than you pay until the credits run out. See
[Use the Agent SDK with your Claude plan](https://support.claude.com/en/articles/15036540-use-the-agent-sdk-with-your-claude-plan).

These figures are an allocation of what you already pay, not a quota meter:
a plan's limits depend on the provider's own accounting. The API-equivalent
target offers estimate ranges with sample counts from comparable history, or
**Insufficient history** — never fabricated rates, and no reverse calculator
from tool counts to enforceable dollars.
