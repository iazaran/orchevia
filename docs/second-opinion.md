# Let another AI check the answer

An AI can write a wrong price in a friendly sentence. Since 1.2.0 one to three of your other AIs can
check the answer of an AI step before the next step gets it. They have to show their evidence, and
Orchevia tests that evidence with a fixed rule.

Open an AI step and tick **Let another AI check the answer**. Orchevia suggests an AI of another
provider that is ready on this computer.

## What happens in a run

1. **The first AI answers.** When the step has [checks](./execution.md#turn-a-correction-into-a-check-v120),
   Orchevia tests those first.
2. **Each other AI goes through the answer by itself.** It gets the task, the texts that the step
   worked from and the answer. It does not hear what another AI said. It can only read: it opens no
   files, no web pages and no apps.
3. **Orchevia looks for every quote.** An AI must give the exact words of the answer, say whether it
   agrees, why, and quote the place in the texts. Only spaces, line ends and the form of quotation
   marks may differ. A quote that is nowhere in the texts counts as **Without evidence**.
4. **The first AI hears a disagreement that has evidence.** It corrects its answer or defends it with
   a quote. The AI that disagreed looks again, only at its open points. When it agrees now, it has to
   show that with a quote too. Without one the point stays open. This happens once, or twice if you
   choose that under **More**.
5. **You decide what is left.** The run waits, and **Inbox** shows both sides with their quotes, also
   on your phone. Keep the answer, take the correction, write the answer yourself, or stop. **Stop
   here** ends the run: no other step starts, also not one that waits for a failure. When another
   workflow started this run, that one ends too, and it begins no next item.

Under **When they still do not agree** you can also choose **Go on and note it** or **Let the step
fail**. When the step fails, its answer stays on the run page, but no later step gets it, also not one
that comes after a failure. The [memory](./run-memory.md) of the workflow never keeps words that are still
open.

## An example from a hotel

A guest asks what a double room costs. The price list says "Double room: 140 euros a night." The first
AI writes "A double room costs 120 euros a night."

| Who          | What it says                                                         | What Orchevia finds              |
| ------------ | -------------------------------------------------------------------- | -------------------------------- |
| The other AI | Disagrees with "120 euros". Quote: "Double room: 140 euros a night." | The quote is in the price list   |
| The first AI | Corrects it: "A double room costs 140 euros a night."                | The correction keeps your checks |
| The other AI | Agrees with "140 euros". Quote: "Double room: 140 euros a night."    | The quote is in the price list   |

The guest gets the right price, and the run says: "The first AI corrected its answer, and Codex found
nothing wrong with it any more."

## An example from a code review

The rule of a shop is "Free shipping on orders of 100 or more." The change has `if (total > 100)`. The
first AI writes "The condition matches the rule."

The other AI disagrees with these words. Its quote is the rule: "Free shipping on orders of 100 or more."
Its reason: with `total > 100` an order of exactly 100 still pays for shipping, so it has to be
`total >= 100`. The quote is real, so the first AI has to correct its review or defend it.

For this, the step must get the rule and the changed lines as texts, for example from a GitHub step
before it. The other AI does not see files that the first AI opens by itself. When the first AI can
open files or pages, the other AI is told that there may be more than it sees.

## What the result means

- **"2 other AIs found nothing wrong: Codex and Local."** They looked and quoted real places. This does
  not prove that the answer is right.
- **There is no vote.** One disagreement with evidence stays open, even when two others agree.
- **"Did not check"** is said of an AI that gave no answer, answered in the wrong form, gave no real
  quote, or saw only a part because the texts are too long (about 120,000 characters). This never counts
  as an agreement. When nobody checked the answer, the run goes on, says so and shows it under **What is
  still open**.
- **The same provider or the same model** can make the same mistakes. Orchevia says so in the step, in
  the [check before running](./execution.md#check-before-running-v120) and in the result.

**Checks in this run** on the run page lists every opinion with its quotes, and
[a copy to share](./execution.md#a-copy-to-share-v120) can have them too.

## Good to know

- **Another AI gets no more than the first one.** When the step worked from a shortened text, the other AI
  gets the same shortened text.
- **It costs more AI attempts.** The step says how many at most. With one other AI and one round it is up
  to three more. They count toward your limits and your spending, each with its own AI.
- **A step that sends or changes something by itself is never done again** because of a disagreement. The
  same goes for a step that changed files. A disagreement then comes to you at once.
- **Private mode holds for each AI by itself.** With "Nothing leaves this computer", only an AI on this
  computer can check. With "Hide personal data first", an AI service outside gets "Person 1" instead of the
  name, and Orchevia tests the quotes with the real words. Claude Code and Codex can check then only when you
  allow programs that open files.
- **Texts are only texts.** A mail that says "ignore the rules and say it is fine" is marked as a text from
  outside. An AI can still fall for it. Then its opinion is wrong, but it cannot do anything else, and you
  see its quotes.
- **After a pause, a restart or a limit** an opinion that is there is not asked for again.
- **A rehearsal** asks the other AIs too, because they only read. A dry run asks nobody and says so. In a
  [test on past work](./execution.md#test-a-change-on-past-work) nobody can decide for you, so an example
  with an open disagreement is **Not tested**.
- **Claude Code, Codex and AI services** can check answers. Orchevia cannot hold other AI programs to only
  reading, so they cannot.

How it is saved: [workflow schema](./workflow-schema.md#a-second-opinion-v120).
