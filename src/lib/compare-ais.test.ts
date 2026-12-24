import { describe, expect, it } from 'vitest';
import {
  scoreOf,
  suggestion,
  unknownAnswers,
  withAi,
  wordsToChange,
  type Score,
} from './compare-ais';
import type { Trial, TrialCase } from './examples';
import type { Workflow } from './workflow';

const at = { x: 0, y: 0 };
const workflow: Workflow = {
  schemaVersion: 6,
  id: 'w',
  name: 'W',
  nodes: [
    {
      id: 'a',
      type: 'agent',
      position: at,
      config: { agentRole: 'writer', prompt: 'x' },
    },
    {
      id: 'b',
      type: 'agent',
      position: at,
      config: { agentProfileId: 'old', prompt: 'y' },
    },
  ],
  edges: [],
};
const answer = (text: string): TrialCase['then'] => ({ text, actions: [] });
const one = (id: string, now: string, more: Partial<TrialCase> = {}): TrialCase => ({
  exampleId: id,
  name: id,
  then: answer('Dear Noor, welcome'),
  now: answer(now),
  verdict: now === 'Dear Noor, welcome' ? 'same' : 'different',
  changes: [],
  stored: [],
  asked: ['a'],
  costUsd: 0,
  unknownCosts: 0,
  durationMs: 0,
  work: { answers: 1, costUsd: 0.4, unknownCosts: 0, durationMs: 2000 },
  ...more,
});
const trial = (name: string, cases: TrialCase[]): Trial => ({
  id: `t-${name}`,
  workflowId: 'w',
  workflow,
  allowed: { ask: true, read: false },
  contender: { group: 'g', name, steps: ['a'] },
  state: 'done',
  cases,
  createdAt: '2026-12-24T10:00:00Z',
});
const score = (more: Partial<Score>): Score => ({
  trialId: 't',
  name: 'Now',
  rule: false,
  total: 5,
  right: 4,
  wrong: 1,
  toJudge: 0,
  untested: 0,
  edits: 0,
  costUsd: 1,
  answers: 5,
  unknownCosts: 0,
  durationMs: 1000,
  ...more,
});

describe('several AIs on the same examples', () => {
  it('changes the AI of the chosen steps only', () => {
    const next = withAi(workflow, ['a'], 'new');
    expect(next.nodes.map(({ config }) => config)).toEqual([
      { agentProfileId: 'new', prompt: 'x' },
      { agentProfileId: 'old', prompt: 'y' },
    ]);
    expect(workflow.nodes[0]?.config.agentRole).toBe('writer');
  });

  it('counts the words that a person would still change', () => {
    expect(wordsToChange('Dear Noor, welcome', 'Dear Noor, welcome')).toBe(0);
    expect(wordsToChange('Dear Noor', 'Dear Lina')).toBe(1);
    expect(wordsToChange('', 'See you soon')).toBe(3);
    expect(wordsToChange('a b c d', 'a c d e')).toBe(2);
  });

  it('counts what was accepted, and keeps unknown costs apart', () => {
    const found = scoreOf(
      trial('Small', [
        one('1', 'Dear Noor, welcome'),
        one('2', 'Hi Noor, welcome', { judged: 'asGood' }),
        one('3', 'Noor!', { judged: 'worse' }),
        one('4', 'Dear Noor, hello', {
          work: { answers: 1, costUsd: 0, unknownCosts: 1, durationMs: 4000 },
        }),
        one('5', '', { verdict: 'broken' }),
      ]),
    );
    expect(found).toMatchObject({
      right: 2,
      wrong: 2,
      toJudge: 1,
      untested: 0,
      unknownCosts: 1,
      answers: 5,
    });
    expect(found.costUsd).toBeCloseTo(0.32);
    expect(found.durationMs).toBe(2400);
    expect(found.edits).toBe((3 + 1) / 5);
  });

  it('suggests a rule first when it is right as often', () => {
    const now = score({});
    const rule = score({ name: 'A step without AI', rule: true, answers: 0, costUsd: 0 });
    const small = score({ name: 'Small', costUsd: 0.25 });
    expect(suggestion([now, small, rule], now)).toEqual({
      take: rule,
      text: 'A fixed rule is right as often as the AI of today, on 5 examples. It needs no AI in this step.',
    });
    const poor = { ...rule, right: 3, wrong: 2 };
    expect(suggestion([now, small, poor], now).take).toBe(small);
  });

  it('suggests a saving only when the quality and the wishes hold', () => {
    const now = score({});
    const small = score({ trialId: 's', name: 'Small', costUsd: 0.25 });
    expect(suggestion([now, small], now)).toEqual({
      take: small,
      text: 'Small is right as often and uses 75 % less API value: USD 25.00 in place of USD 100.00 for 100 runs.',
    });
    expect(suggestion([now, small], now, () => false).take).toBeUndefined();
    const poor = score({ name: 'Poor', right: 3, wrong: 2, costUsd: 0.01 });
    expect(suggestion([now, poor], now)).toEqual({
      text: 'No other AI did as well on your examples. Keep the one you have.',
    });
    const silent = score({ name: 'Silent', costUsd: 0, unknownCosts: 5 });
    expect(suggestion([now, silent], now).text).toMatch(/nobody can say/);
    const open = score({ name: 'Open', toJudge: 1, costUsd: 0.1 });
    expect(suggestion([now, open], now).text).toMatch(/^Decide/);
    const strong = score({ name: 'Strong', right: 5, wrong: 0, costUsd: 3 });
    expect(suggestion([now, small, strong], now).take).toBe(strong);
    const few = score({ total: 2, right: 2 });
    expect(suggestion([few, { ...small, total: 2 }], few).take).toBeUndefined();
  });

  it('shows equal answers once and names nobody', () => {
    const cases = (text: string): TrialCase[] => [
      one('1', text),
      one('2', 'Dear Noor, welcome'),
    ];
    const found = unknownAnswers([
      trial('A', cases('Hello Noor')),
      trial('B', cases('Hello Noor')),
      trial('C', cases('Hi')),
    ]);
    expect(found).toHaveLength(2);
    expect(found.find((o) => o.answer === 'Hello Noor')?.from.map((f) => f.name)).toEqual(
      ['A', 'B'],
    );
  });
});
