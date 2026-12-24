import { describe, expect, it } from 'vitest';
import type { AgentProfile } from './agents';
import {
  didInstead,
  goesOn,
  insteadLine,
  noAnswerOf,
  readNoAnswer,
  readPrinted,
  saysWhy,
  secondChoices,
  secondFor,
  secondForStep,
  secondOf,
  standsInOf,
  WHY,
  wouldGoOn,
  type Why,
} from './no-answer';
import signs from './no-answer.json';
import cases from '../test/no-answer.json';
import type { StoredNodeResult, WorkflowNode } from './workflow';

const ai = (id: string, more: Partial<AgentProfile> = {}): AgentProfile => ({
  id,
  name: id.toUpperCase(),
  adapter: 'claude',
  extraArgs: [],
  workingDirMode: 'node',
  defaultTimeoutSecs: 600,
  ...more,
});

const row = (
  status: StoredNodeResult['status'],
  about: Record<string, unknown>,
): StoredNodeResult => ({
  id: 1,
  runId: 'r',
  nodeId: 'think',
  status,
  stdout: '',
  stderr: '',
  startedAt: '2026-12-25T08:00:00Z',
  structuredJson: JSON.stringify(about),
});

const step = (config: WorkflowNode['config'] = {}): WorkflowNode => ({
  id: 'think',
  type: 'agent',
  position: { x: 0, y: 0 },
  config,
});

const outsideAgent = { service: 'a2a', address: 'https://agent.example.com/' };

describe('an AI that does not answer', () => {
  // `crates/core/src/no_answer.rs` reads the same cases.
  it.each(cases as { says: string; why: Why | null; printed?: string }[])(
    'reads $says',
    ({ says, why, printed }) => {
      expect(
        printed === undefined ? readNoAnswer(says) : readPrinted(printed, says),
      ).toBe(why);
    },
  );

  it('knows every reason of the list', () => {
    const named = signs.flatMap(({ why }) => (why === null ? [] : [why]));
    expect(named.every((why) => (WHY as readonly string[]).includes(why))).toBe(true);
  });

  it('says for each reason who goes on', () => {
    const [first, by] = [{ name: 'Claude' }, { name: 'Ollama' }];
    for (const why of WHY) {
      const half = saysWhy(why, first).replace(/\.$/, '');
      expect(half).toMatch(/^Claude /);
      expect(goesOn(why, first, by)).toBe(`${half}, so the step goes on with Ollama.`);
      expect(wouldGoOn(why, first, by)).toBe(`${half}, so Ollama does this step.`);
      expect(didInstead(why, first, by)).toMatch(
        /^Claude .+, so Ollama did this step\.$/,
      );
    }
  });

  it('reads the marks of a row', () => {
    const first = { id: 'a', name: 'Claude' };
    const by = { id: 'b', name: 'Ollama' };
    const gaveUp = row('retrying', {
      noAnswer: { why: 'planLimit', first, next: by },
    });
    expect(noAnswerOf(gaveUp)?.goesOn).toEqual({ first, next: by });
    expect(insteadLine(gaveUp)).toBe(
      'Claude reached its limit, so the step goes on with Ollama.',
    );
    const mark = { standsIn: { why: 'planLimit', first, by } };
    expect(standsInOf(row('running', mark))?.by.id).toBe('b');
    expect(insteadLine(row('succeeded', mark))).toBe(
      'Claude reached its limit, so Ollama did this step.',
    );
    expect(insteadLine(row('running', mark))).toBe(
      'Claude reached its limit, so Ollama does this step.',
    );
    const failed = row('failed', {
      noAnswer: { why: 'signedOut', notAsked: by, because: 'No.' },
    });
    expect(noAnswerOf(failed)).toEqual({ why: 'signedOut', notAsked: by });
    expect(insteadLine(failed)).toBeNull();
    expect(noAnswerOf(row('failed', { noAnswer: { why: 'asleep' } }))).toBeNull();
    expect(standsInOf(row('failed', { standsIn: { why: 'busy', first } }))).toBeNull();
  });

  it('has one second choice, which is another AI that only answers', () => {
    const first = ai('a', { secondChoice: 'b' });
    const all = [first, ai('b', { secondChoice: 'a' }), ai('c')];
    expect(secondOf(first, all)?.id).toBe('b');
    expect(secondOf(ai('a', { secondChoice: 'a' }), all)).toBeUndefined();
    expect(secondOf(ai('a', { secondChoice: 'gone' }), all)).toBeUndefined();
    expect(secondFor('b', all)).toEqual(['A']);
    const agent = ai('d', { adapter: 'direct', connection: outsideAgent });
    expect(secondOf({ ...agent, secondChoice: 'b' }, all)).toBeUndefined();
    expect(secondChoices(first, [...all, agent]).map(({ id }) => id)).toEqual(['b', 'c']);
  });

  it('is not asked where the step or the choice of the person forbids it', () => {
    const first = ai('a', { secondChoice: 'b' });
    const second = ai('b');
    const all = [first, second];
    const ready = (): null => null;
    const open = { mayLeave: 'everything' } as const;
    expect(secondForStep(step(), first, all, open, ready)).toEqual({
      is: 'ready',
      by: second,
    });
    expect(secondForStep(step(), ai('a'), all, open, ready).is).toBe('nobody');
    expect(
      secondForStep(step({ sessionGroup: 'g' }), first, all, open, ready),
    ).toMatchObject({
      is: 'refused',
      because: expect.stringContaining('conversation') as string,
    });
    expect(secondForStep(step(), first, all, { mayLeave: 'local' }, ready)).toMatchObject(
      {
        is: 'refused',
        because: expect.stringContaining('outside this computer') as string,
      },
    );
    expect(
      secondForStep(step(), first, all, open, () => 'The key is gone.'),
    ).toMatchObject({ is: 'refused', because: 'The key is gone.' });
    const agent = ai('b', { adapter: 'direct', connection: outsideAgent });
    expect(secondForStep(step(), first, [first, agent], open, ready)).toMatchObject({
      is: 'refused',
      because: 'It works in its own system and could change things there.',
    });
  });
});
