import { describe, expect, it } from 'vitest';
import {
  alsoAsked,
  mayAsk,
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
  examples: ['1', '2', '3', '4', '5'],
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
    const few = score({ examples: ['1', '2'], total: 2, right: 2 });
    const two = { ...small, examples: ['1', '2'], total: 2 };
    expect(suggestion([few, two], few).take).toBeUndefined();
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
    const same = found.find((o) => o.answer.text === 'Hello Noor');
    expect(same?.from.map((f) => f.name)).toEqual(['A', 'B']);
  });

  it('never judges two different things at once', () => {
    const send = (what: string, to = ''): TrialCase['then']['actions'][number] => ({
      nodeId: 'tell',
      step: 'Tell',
      what,
      text: 'Ready',
      to,
    });
    const did = (...actions: TrialCase['then']['actions']): TrialCase[] => [
      one('1', 'Ready', { now: { text: 'Ready', actions } }),
    ];
    const [mail, chat] = [send('Send “Order” to Ada'), send('Send “Bill” to Ada')];
    const found = unknownAnswers([
      trial('Once', did(mail)),
      trial('Twice', did(mail, mail)),
      trial('Another subject', did(chat)),
      trial('Both', did(mail, chat)),
      trial('The other way round', did(chat, mail)),
      trial('Another key', did(send('Send “Order” to Ada', 'With the key “Work”'))),
      trial('Once more', did(mail)),
    ]);
    expect(found).toHaveLength(6);
    expect(found.map(({ from }) => from.length).sort()).toEqual([1, 1, 1, 1, 1, 2]);
    // What the person has to correct is more than the words of a message.
    expect(scoreOf(trial('Twice', did(mail, mail))).edits).toBeGreaterThan(
      scoreOf(trial('Once', did(mail))).edits,
    );
  });

  it('compares only what both did to the end', () => {
    const good = (id: string): TrialCase => one(id, 'Dear Noor, welcome');
    const poor = (id: string): TrialCase => one(id, 'No', { judged: 'worse' });
    const open = (id: string): TrialCase => {
      const { now: _now, verdict: _verdict, ...rest } = good(id);
      return rest;
    };
    // The person stopped the test of the AI of today after its first example.
    const now = scoreOf(trial('Now', [good('1'), ...['2', '3', '4', '5'].map(open)]));
    const other = scoreOf(
      trial('Other', [good('1'), good('2'), ...['3', '4', '5'].map(poor)]),
    );
    expect(suggestion([now, other], now)).toEqual({
      unsure: true,
      text: 'The AI of today was not tested on every example, so nobody can say which AI is better. Compare them again.',
    });
    // The same number of examples, and other ones.
    const all = scoreOf(trial('Now', ['1', '2', '3'].map(poor)));
    const elsewhere = scoreOf(trial('Other', ['4', '5', '6'].map(good)));
    expect(suggestion([all, elsewhere], all).take).toBeUndefined();
    const here = scoreOf(trial('Other', ['3', '2', '1'].map(good)));
    expect(suggestion([all, here], all).take).toBe(here);
  });

  it('asks no AI elsewhere when the texts must stay here', () => {
    const [first, second] = workflow.nodes;
    if (first === undefined || second === undefined) throw new Error('no steps');
    const checked: Workflow = {
      ...workflow,
      nodes: [
        { ...first, config: { agentProfileId: 'here', prompt: 'x' } },
        second,
        {
          ...first,
          id: 'c',
          config: {
            agentProfileId: 'here',
            prompt: 'z',
            secondOpinion: { by: ['old'] },
          },
        },
      ],
    };
    const here = (id: string): boolean => id === 'here';
    expect(mayAsk(checked, ['1', '2'], here)).toEqual({
      ask: true,
      read: false,
      steps: { 1: ['a'], 2: ['a'] },
    });
    expect(mayAsk(checked, ['1'], () => true).steps).toEqual({ 1: ['a', 'b', 'c'] });
    expect(alsoAsked(checked, ['a'])).toEqual(['old', 'here']);
    expect(alsoAsked(checked, ['a', 'b', 'c'])).toEqual(['old']);
  });
});
