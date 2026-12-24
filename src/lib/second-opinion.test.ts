import { describe, expect, it } from 'vitest';
import cases from '../test/second-opinion.json';
import type { AgentProfile } from './agents';
import type { Answer } from './questions';
import {
  decidedBy,
  noteLooks,
  noteReplies,
  opinionAttempts,
  opinionChoices,
  opinionProblems,
  opinionQuestion,
  placesOf,
  sameOf,
  stateOf,
  stoppedByOpinion,
  testPoints,
  validDecision,
  type Opinions,
  type RawPoint,
  type RawReply,
} from './second-opinion';
import type { WorkflowNode } from './workflow';

const plain = (value: unknown): unknown => JSON.parse(JSON.stringify(value));

/** `crates/core/src/second_opinion_tests.rs` reads the same cases. */
describe('a second opinion', () => {
  it.each(cases.places)('finds a quote: $name', ({ text, words, found }) => {
    expect(placesOf(text, words).map(([from, to]) => text.slice(from, to))).toEqual(
      found,
    );
  });

  it.each(cases.answers)('tests the points: $name', (one) => {
    const points = testPoints('x', one.says as RawPoint[], one.answer, one.texts);
    expect(stateOf(points, one.cut === true)).toBe(one.state);
    expect(
      points.map(({ from, inAnswer = false, end }) => plain({ from, inAnswer, end })),
    ).toEqual(one.points);
    const open = points.flatMap((point, at) => (point.end === 'open' ? [at] : []));
    if (one.reply !== undefined) {
      const looks = noteReplies(points, open, one.reply as RawReply[], one.texts);
      expect(looks).toEqual(one.looksAt);
      if (one.again !== undefined)
        noteLooks(
          points,
          looks,
          one.again as RawPoint[],
          one.now ?? one.answer,
          one.texts,
        );
    }
    expect(points.map(({ end }) => end ?? null)).toEqual(one.ends);
  });

  it.each(cases.decisions)('gives the person answers: $name', (one) => {
    const opinions = one.opinions as Opinions;
    const choices = opinionChoices(opinions, one.answer);
    expect(choices).toEqual(one.choices);
    const { items } = opinionQuestion(opinions, choices);
    expect(items[0]?.question).toBe(one.question);
    expect(stoppedByOpinion(opinions)).toBe(one.stopped);
    for (const said of one.said as {
      answers: Answer[];
      error?: string;
      decided?: unknown;
      goesOn?: string;
    }[]) {
      if (said.error !== undefined) {
        expect(() => validDecision(items, said.answers)).toThrow(said.error);
        continue;
      }
      expect(plain(decidedBy(choices, validDecision(items, said.answers)))).toEqual(
        plain({ decided: said.decided, answer: said.goesOn }),
      );
    }
  });

  it.each(cases.same)('knows what two AIs have in common: %j', (one) => {
    const profile = (value: object): AgentProfile =>
      ({ name: 'AI', extraArgs: [], ...value }) as unknown as AgentProfile;
    expect(sameOf(profile(one.one), profile(one.other))).toBe(one.same);
    expect(sameOf(profile(one.other), profile(one.one))).toBe(one.same);
  });

  it.each(cases.attempts)(
    'counts the most questions: %j',
    ({ by, rounds, most, acts }) => {
      const node = step({
        by: Array.from({ length: by }, (_, at) => `ai${String(at)}`),
        ...(rounds !== undefined && { rounds }),
      });
      expect(opinionAttempts(node, false).all).toBe(most);
      expect(opinionAttempts(node, true).all).toBe(acts);
    },
  );

  it('says what is wrong with the setting', () => {
    expect(opinionProblems(step({ by: ['a', 'b'], rounds: 2 }))).toEqual([]);
    expect(opinionProblems({ ...step({ by: ['a'] }), type: 'command' })).toEqual([
      'Only the answer of an AI step can be checked by another AI.',
    ]);
    expect(opinionProblems(step({ by: ['a', 'a', '', 'b'], rounds: 3 }))).toEqual([
      'Choose the AI that checks the answer, or turn this check off.',
      'At most 3 AIs can check one answer.',
      'The same AI is there twice to check the answer.',
      'A disagreement can go back to the AI 1 to 2 times.',
    ]);
  });
});

function step(secondOpinion: { by: string[]; rounds?: number }): WorkflowNode {
  return {
    id: 'think',
    type: 'agent',
    position: { x: 0, y: 0 },
    config: { secondOpinion },
  };
}
