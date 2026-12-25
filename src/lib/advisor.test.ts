import { describe, expect, it } from 'vitest';
import shared from '../test/advisor.json';
import {
  assess,
  CAREFUL,
  checkAnswers,
  checkNumbers,
  compare,
  questionsOf,
  topicOf,
  totalOf,
  withoutKnown,
  type AdvisorNumbers,
  type Assessed,
  type Known,
  type Task,
} from './advisor';
import { splitProcess } from './advisor-steps';

const all = shared.assess.map(({ name, task, known }): Assessed => {
  const { numbers = CAREFUL, ...rest } = known as Partial<Known>;
  const typed = task as unknown as Task;
  return { id: name, task: typed, opportunity: assess(typed, { numbers, ...rest }) };
});

/** `crates/core/src/advisor/tests.rs` checks the same cases. */
describe('the calculation in the browser', () => {
  it('starts with the same careful numbers', () => {
    expect(CAREFUL).toEqual(shared.numbers);
  });
  it.each(shared.assess.map((one, index) => [one.name, index] as const))(
    'gives the same numbers for %s',
    (_, index) => {
      expect(all[index]?.opportunity).toEqual(shared.assess[index]?.gives);
    },
  );
  it('asks the same few questions', () => {
    expect(questionsOf(all)).toEqual(shared.questions);
  });
  it('adds up the same total', () => {
    expect(totalOf(all)).toEqual(shared.total);
  });
  it.each(shared.compare)('compares an estimate the same way', (one) => {
    const estimate = one.estimate ?? undefined;
    expect(compare(estimate, one.since)).toEqual(one.gives);
  });
  it.each(shared.split)('splits "$text" the same way', ({ text, gives }) => {
    expect(splitProcess(text)).toEqual(gives);
  });
  it.each(shared.topics)('knows what "$text" is about', ({ text, gives }) => {
    expect(topicOf(text) ?? null).toBe(gives);
  });
});

describe('what a person can type', () => {
  it('refuses numbers that make no sense', () => {
    const wrong: Partial<AdvisorNumbers>[] = [
      { byAi: { low: 30, high: 20 } },
      { byRules: { low: 0, high: 100 } },
      { review: { low: -1, high: 20 } },
      { setup: { low: 1.5, high: 20 } },
      { minutes: { low: 0, high: 20 } },
    ];
    for (const one of wrong)
      expect(() => checkNumbers({ ...CAREFUL, ...one })).toThrow('Enter');
    expect(() => checkNumbers(CAREFUL)).not.toThrow();
    expect(() => checkAnswers({ minutes: 0 })).toThrow('minutes');
    expect(() => checkAnswers({ times: { count: 1.5, per: 'day' } })).toThrow('often');
  });
  it('forgets "I do not know" when there is an answer', () => {
    expect(withoutKnown({ minutes: 3, unknown: ['minutes', 'who'] })).toEqual({
      minutes: 3,
      unknown: ['who'],
    });
    expect(withoutKnown({ minutes: 3, unknown: ['minutes'] })).toEqual({ minutes: 3 });
  });
});
