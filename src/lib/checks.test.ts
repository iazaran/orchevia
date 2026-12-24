import { describe, expect, it } from 'vitest';
import shared from '../test/checks.json';
import {
  areChecks,
  askedAgain,
  brokenChecks,
  checksOn,
  checksProblems,
  checksSection,
  countWords,
  givenTo,
  stoppedByCheck,
  type Check,
} from './checks';
import type { WorkflowNode } from './workflow';

const agent = (config: WorkflowNode['config']): WorkflowNode => ({
  id: 'write',
  type: 'agent',
  position: { x: 0, y: 0 },
  config,
});
interface Case {
  name: string;
  check: Check;
  given?: Record<string, string>;
  answer: string;
  why?: string;
}
const cases = shared.cases as unknown as Case[];

describe('checks from corrections', () => {
  it.each(cases)('$name', ({ check, given = {}, answer, why }) => {
    const found = brokenChecks([check], answer, {
      vars: given,
      used: Object.keys(given),
    });
    expect(found[0]?.why).toBe(why);
  });

  it('tells the AI the same words as the core', () => {
    expect(checksSection(cases.slice(0, 2).map(({ check }) => check))).toBe(
      shared.section,
    );
    expect(checksSection([])).toBe('');
    const three = ['No discounts.', 'Short.', 'Kind.'].map((says) => ({
      says,
      why: 'It says “20% off”.',
    }));
    expect(askedAgain(three.slice(0, 1), ' Dear Lina \n')).toBe(shared.again);
    expect([1, 2, 3].map((many) => stoppedByCheck(three.slice(0, many)))).toEqual(
      shared.stopped,
    );
    expect(stoppedByCheck([])).toBe('');
  });

  it('explains wrong settings like the core', () => {
    for (const [checks, expected] of shared.settings)
      expect(checksProblems(agent({ checks: checks as Check[] }))).toEqual(expected);
    const told: Check[] = [{ says: 'Short.', test: { kind: 'told' } }];
    const command = { ...agent({ checks: told }), type: 'command' as const };
    expect(checksProblems(command)).toEqual(['Only a step with an AI can have checks.']);
    expect(checksOn(command)).toEqual([]);
  });

  it('reads what the task names, and leaves out what is off', () => {
    const node = agent({
      prompt: 'Answer {{input.mail}}.',
      contextRefs: ['booking'],
      checks: [
        { says: 'Short.', test: { kind: 'atMost', count: 5 }, off: true },
        { says: 'Kind.', test: { kind: 'told' } },
      ],
    });
    expect(givenTo(node, {}).used).toEqual(['input.mail', 'node.booking.output']);
    expect(checksOn(node).map(({ says }) => says)).toEqual(['Kind.']);
  });

  it('refuses a file with something else in it', () => {
    for (const { check } of cases) expect(areChecks([check])).toBe(true);
    for (const bad of [
      {},
      ['x'],
      [{ says: 'x' }],
      [{ says: 'x', test: { kind: 'guess' } }],
      [{ says: 'x', test: { kind: 'with', words: [1] } }],
      [{ says: 'x', test: { kind: 'atMost', count: -1 } }],
      [{ says: 'x', test: { kind: 'promise', never: 'all' } }],
      [{ says: 'x', test: { kind: 'told' }, unless: 'no' }],
    ])
      expect(areChecks(bad)).toBe(false);
  });

  it('counts words, not signs', () => {
    expect(countWords(' – One, two!\n* three')).toBe(3);
  });
});
