/**
 * Several AIs on the same past work: who gives results that the person accepts,
 * and what that takes. Only what was tested counts, and an unknown cost is
 * never taken for a low one.
 */
import type { AgentProfile } from './agents';
import { isElsewhere, staysHere } from './ai-services';
import type { Allowed, Outcome, Trial, TrialCase } from './examples';
import { aisOf, opinionOn } from './second-opinion';
import { formatUsd } from './usage';
import type { Workflow, WorkflowNode } from './workflow';

/** The most AIs beside the one of today. */
export const MAX_OTHERS = 3;
/** Fewer examples than this say too little for a suggestion. */
export const MIN_EXAMPLES = 3;

/** The same workflow with another AI in these steps. */
export const withAi = (
  workflow: Workflow,
  steps: readonly string[],
  profileId: string,
): Workflow => ({
  ...workflow,
  nodes: workflow.nodes.map((node) => {
    if (node.type !== 'agent' || !steps.includes(node.id)) return node;
    const { agentRole: _role, ...config } = node.config;
    return { ...node, config: { ...config, agentProfileId: profileId } };
  }),
});

/** Whether the texts stay on this computer with this AI. */
export const isLocalAi = (profile: AgentProfile | undefined): boolean =>
  profile?.adapter === 'direct' &&
  profile.connection !== undefined &&
  staysHere(profile.connection) &&
  !isElsewhere(profile.connection);

/** The other AIs that can get the texts, when these steps get another one: those
 * of the other steps, and those that check an answer. */
export const alsoAsked = (workflow: Workflow, steps: readonly string[]): string[] => [
  ...new Set(
    workflow.nodes.flatMap((node) =>
      steps.includes(node.id) ? (opinionOn(node)?.by ?? []) : aisOf(node),
    ),
  ),
];

/** Whether the page can say with which settings each AI of these steps is asked
 * (`Allowed::check_seen`). One that is gone is not asked. */
export const knowsAis = (
  marks: Readonly<Record<string, string>> | null,
  profiles: readonly AgentProfile[],
  steps: readonly WorkflowNode[],
): boolean =>
  marks !== null &&
  steps
    .flatMap(aisOf)
    .every((id) => Object.hasOwn(marks, id) || !profiles.some((one) => one.id === id));

/** The yes for the AI steps whose AIs may all get the texts. */
export function mayAsk(
  workflow: Workflow,
  examples: readonly string[],
  mayGet: (profileId: string) => boolean,
): Allowed {
  const steps = workflow.nodes
    .filter((node) => node.type === 'agent' && aisOf(node).every(mayGet))
    .map(({ id }) => id);
  return {
    ask: true,
    read: false,
    steps: Object.fromEntries(examples.map((id) => [id, steps])),
  };
}

// -- What the person would still change ------------------------------------------

/** Longer texts are compared up to here. */
const MAX_WORDS = 1200;
const wordsOf = (text: string): string[] =>
  text
    .split(/\s+/u)
    .filter((word) => word !== '')
    .slice(0, MAX_WORDS);

/** How many words change to turn the one text into the other. */
export function wordsToChange(from: string, to: string): number {
  let [a, b] = [wordsOf(from), wordsOf(to)];
  let same = 0;
  while (same < a.length && same < b.length && a[same] === b[same]) same++;
  [a, b] = [a.slice(same), b.slice(same)];
  while (a.length > 0 && b.length > 0 && a.at(-1) === b.at(-1)) {
    a.pop();
    b.pop();
  }
  let row = Array.from({ length: b.length + 1 }, (_, at) => at);
  a.forEach((word, i) => {
    const next = [i + 1];
    b.forEach((other, j) => {
      const swap = (row[j] ?? 0) + (word === other ? 0 : 1);
      next.push(Math.min(swap, (row[j + 1] ?? 0) + 1, (next[j] ?? 0) + 1));
    });
    row = next;
  });
  return row.at(-1) ?? 0;
}

/** Whether the result says more than the actions do. */
export const saysMore = ({ text, actions }: Outcome): boolean =>
  text.trim() !== '' && !actions.some((one) => one.text.trim() === text.trim());

/** Everything that a person would have to correct, as one text: each action as
 * often as it happens, with where it goes. */
const wholeOf = (outcome: Outcome): string =>
  [
    ...outcome.actions.flatMap(({ what, to, text }) => [what, to ?? '', text]),
    saysMore(outcome) ? outcome.text : '',
  ]
    .map((one) => one.trim())
    .filter((one) => one !== '')
    .join('\n\n');

/** Two answers with the same one do the same, in the same order. */
const keyOf = ({ text, actions }: Outcome): string =>
  JSON.stringify([
    ...actions.map((one) => [one.nodeId, one.what, one.to ?? '', one.text.trim()]),
    text.trim(),
  ]);

// -- Scores ----------------------------------------------------------------------

export interface Score {
  trialId: string;
  name: string;
  profileId?: string | undefined;
  /** A fixed rule in the place of an AI. */
  rule: boolean;
  /** The ids of the examples it was for. */
  examples: readonly string[];
  total: number;
  /** The same as what the person accepted, or as good. */
  right: number;
  wrong: number;
  /** Another result that nobody has judged yet. */
  toJudge: number;
  untested: number;
  /** Words of a run that the person would have to change, on average. What they
   * accepted needs none. */
  edits: number;
  /** For each example, as far as the AI says it. */
  costUsd: number;
  answers: number;
  unknownCosts: number;
  durationMs: number;
}

const isRight = (one: TrialCase): boolean =>
  one.verdict === 'same' ||
  (one.verdict === 'different' && (one.judged === 'better' || one.judged === 'asGood'));

export function scoreOf(trial: Trial): Score {
  const { cases } = trial;
  const count = (test: (one: TrialCase) => boolean): number => cases.filter(test).length;
  const done = cases.filter((one) => one.work !== undefined);
  const sum = (of: (one: TrialCase) => number): number =>
    done.reduce((total, one) => total + of(one), 0);
  const each = (total: number): number => total / Math.max(1, done.length);
  const others = cases.filter((one) => one.verdict === 'different' && !isRight(one));
  return {
    trialId: trial.id,
    name: trial.contender?.name ?? '',
    profileId: trial.contender?.profileId,
    rule: trial.contender?.rule === true,
    examples: cases.map(({ exampleId }) => exampleId),
    total: cases.length,
    right: count(isRight),
    wrong: count(
      (one) =>
        one.verdict === 'broken' ||
        (one.verdict === 'different' && one.judged === 'worse'),
    ),
    toJudge: count((one) => one.verdict === 'different' && one.judged === undefined),
    untested: count((one) => one.verdict === undefined || one.verdict === 'untested'),
    edits:
      others.reduce(
        (total, one) =>
          total +
          (one.now === undefined
            ? 0
            : wordsToChange(wholeOf(one.now), wholeOf(one.then))),
        0,
      ) / Math.max(1, cases.length),
    costUsd: each(sum((one) => one.work?.costUsd ?? 0)),
    answers: sum((one) => one.work?.answers ?? 0),
    unknownCosts: sum((one) => one.work?.unknownCosts ?? 0),
    durationMs: each(sum((one) => one.work?.durationMs ?? 0)),
  };
}

export interface Suggestion {
  /** The AI to change to, when that is worth it. */
  take?: Score;
  /** Nobody can say yet which one is better. */
  unsure?: true;
  text: string;
}

const sameExamples = (a: Score, b: Score): boolean =>
  a.examples.length === b.examples.length &&
  a.examples.every((id) => b.examples.includes(id));

const share = (less: number, more: number): string =>
  `${String(Math.round((1 - less / more) * 100))} %`;

/** What the numbers say. It never goes below what the workflow does today, and
 * below no wish of the person. */
export function suggestion(
  scores: readonly Score[],
  now: Score,
  /** The person wants the texts to stay on this computer. */
  mustStay: (score: Score) => boolean = () => true,
): Suggestion {
  const others = scores.filter((one) => one !== now);
  if (scores.some((one) => one.toJudge > 0))
    return { text: 'Decide about the different answers first.' };
  if (now.total < MIN_EXAMPLES)
    return {
      text: `${String(MIN_EXAMPLES)} examples are the least for a suggestion. Add more past runs.`,
    };
  if (now.untested > 0)
    return {
      unsure: true,
      text: 'The AI of today was not tested on every example, so nobody can say which AI is better. Compare them again.',
    };
  // What an AI did not do, or did on other examples, says nothing about it.
  const tested = others.filter((one) => one.untested === 0 && sameExamples(one, now));
  if (others.length > 0 && tested.length === 0)
    return {
      unsure: true,
      text: 'No other AI was tested on every example, so nobody can say which AI is better. Compare them again.',
    };
  const good = tested.filter((one) => one.right >= now.right && mustStay(one));
  if (good.length === 0)
    return {
      text: tested.some((one) => one.right >= now.right)
        ? 'An AI that does it as well sends your texts away, and you want to keep them here.'
        : 'No other AI did as well on your examples. Keep the one you have.',
    };
  // A rule asks no AI, so nothing about it is unknown.
  const known = (one: Score): boolean =>
    (one.rule || one.answers > 0) && one.unknownCosts === 0;
  const better = good
    .filter((one) => one.right > now.right)
    .sort((a, b) => b.right - a.right || a.costUsd - b.costUsd)[0];
  if (better !== undefined)
    return {
      take: better,
      text: `${better.name} is right ${String(better.right)} times out of ${String(better.total)}, the AI of today ${String(now.right)} times.`,
    };
  const rule = good.find((one) => one.rule);
  if (rule !== undefined)
    return {
      take: rule,
      text: `A fixed rule is right as often as the AI of today, on ${String(rule.total)} examples. It needs no AI in this step.`,
    };
  const cheaper = good
    .filter((one) => known(one) && known(now) && one.costUsd <= now.costUsd * 0.8)
    .sort((a, b) => a.costUsd - b.costUsd)[0];
  if (cheaper !== undefined)
    return {
      take: cheaper,
      text: `${cheaper.name} is right as often and uses ${share(cheaper.costUsd, now.costUsd)} less API value: ${formatUsd(cheaper.costUsd * 100)} in place of ${formatUsd(now.costUsd * 100)} for 100 runs.`,
    };
  const faster = good
    .filter(
      (one) =>
        now.durationMs > 0 &&
        one.durationMs <= now.durationMs * 0.7 &&
        known(one) &&
        known(now) &&
        one.costUsd <= now.costUsd,
    )
    .sort((a, b) => a.durationMs - b.durationMs)[0];
  if (faster !== undefined)
    return {
      take: faster,
      text: `${faster.name} is right as often and needs ${share(faster.durationMs, now.durationMs)} less time.`,
    };
  return {
    text:
      known(now) && good.every(known)
        ? 'Another AI does it as well, but it saves little. Keep the one you have, or choose the one you like.'
        : 'Another AI does it as well. Not every AI says what it costs, so nobody can say whether that saves money.',
  };
}

// -- Judging without the names -----------------------------------------------------

/** One answer that differs from the accepted one, and who gave it. */
export interface Unknown {
  exampleId: string;
  example: string;
  accepted: Outcome;
  answer: Outcome;
  /** Equal answers are judged once. */
  from: { trialId: string; name: string }[];
}

/** An order that says nothing about who gave an answer. */
function mixed(text: string): number {
  let hash = 2166136261;
  for (const letter of text)
    hash = Math.imul(hash ^ (letter.codePointAt(0) ?? 0), 16777619);
  return hash >>> 0;
}

export function unknownAnswers(trials: readonly Trial[]): Unknown[] {
  const found = new Map<string, Unknown>();
  for (const trial of trials)
    for (const one of trial.cases) {
      if (one.verdict !== 'different' || one.judged !== undefined || !one.now) continue;
      const key = `${one.exampleId}\n${keyOf(one.now)}`;
      const known = found.get(key) ?? {
        exampleId: one.exampleId,
        example: one.name,
        accepted: one.then,
        answer: one.now,
        from: [],
      };
      known.from.push({ trialId: trial.id, name: trial.contender?.name ?? '' });
      found.set(key, known);
    }
  return [...found.entries()]
    .sort(([a], [b]) => mixed(a) - mixed(b))
    .map(([, one]) => one);
}
