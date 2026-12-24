import { describe, expect, it, vi } from 'vitest';
import fixture from '../test/fact-check.json';
import {
  compareText,
  evidenceOf,
  markProblems,
  notGiven,
  openProblems,
  outgoingParts,
  outgoingText,
  whyNot,
  type Evidence,
  type FactCheck,
  type OutgoingWords,
  type TextCheck,
} from './fact-check';
import { plainStepShape } from './plain-step-shape';

const evidence: Evidence = {
  about: '',
  sources: [{ name: 'Booking', text: 'Confirmed, Noor, 11 May, check-in 15:00' }],
  rules: [],
  pass: [],
};
const checkOf = (words: OutgoingWords): TextCheck => ({
  nodeId: 'check',
  step: 'Check the facts',
  report: compareText(evidence, outgoingText(words)),
});

describe('The words that go out', () => {
  for (const { name, action, text } of fixture.outgoing)
    it(`${name}, like in the engine`, () => {
      expect(outgoingText(action)).toBe(text);
      // Every part stands where it says.
      for (const part of outgoingParts(action))
        expect(text.slice(part.at, part.at + part.text.length)).toBe(part.text);
    });

  it('marks a problem in the part that says it', () => {
    const words = {
      title: '20 % off for Noor',
      content: 'Welcome, Noor. 🌷 Check-in starts at 14:00, and you get 20 % off.',
    };
    const check = checkOf(words);
    const marked = outgoingParts(words).map((part) =>
      markProblems(part, [check])
        .filter((piece) => piece.problem !== undefined)
        .map((piece) => piece.text),
    );
    expect(marked).toEqual([['20 %'], ['14:00', '20 %']]);
    // What the person allowed is not marked.
    const allowed = openProblems(check).map((one) => ({ ...one, note: 'I know' }));
    const [title] = outgoingParts(words);
    expect(markProblems(title!, [{ ...check, allowed }])).toEqual([
      { text: '20 % off for Noor' },
    ]);
  });

  it('says in one sentence why a text is not ready', () => {
    const why = (content: string): string | undefined => {
      const check = checkOf({ content });
      return whyNot(check.report, openProblems(check))?.why;
    };
    expect(why('Welcome, Noor. Check-in starts at 15:00.')).toBeUndefined();
    expect(why('Welcome, Noor. Check-in starts at 14:00.')).toBe(
      '“14:00”: A source says something else.',
    );
    expect(why('Welcome, Noor. Check-in starts at 14:00. You get 20 % off.')).toMatch(
      / One more is open\.$/,
    );
  });
});

describe('An optional folder', () => {
  const check: FactCheck = {
    sources: [
      { name: 'Rules', text: 'Parking is free.' },
      { name: 'Bookings', from: 'folder', text: '{{input.files}}' },
    ],
  };
  const read = vi.fn(() => []);
  it('is left out when the run was not given one', () => {
    const { sources } = evidenceOf(check, { 'input.files': ' ' }, read);
    expect(sources.map(({ name }) => name)).toEqual(['Rules']);
    expect(read).not.toHaveBeenCalled();
  });
  it('is read when there is one, and missing when its name is wrong', () => {
    evidenceOf(check, { 'input.files': '/bookings' }, read);
    expect(read).toHaveBeenCalledOnce();
    const folder = { name: 'Bookings', from: 'folder', text: '{{input.other}}' } as const;
    expect(notGiven(folder, {})).toBe(false);
    expect(notGiven({ name: 'Bookings', from: 'folder', text: '' }, {})).toBe(false);
  });
});

describe('A workflow file with a check', () => {
  const read = (check: unknown): unknown => {
    const config = { data: { source: 'x', changes: [structuredClone(check)] } };
    plainStepShape(config);
    return config.data.changes[0];
  };
  it('keeps every setting', () => {
    const check = {
      op: 'check',
      about: 'Noor',
      sources: [{ name: 'Notes', from: 'folder', text: '/notes', theirs: true }],
      rules: [{ says: 'No discounts', never: 'discount', exceptConfirmed: true }],
      pass: ['unclear'],
    };
    expect(read(check)).toEqual(check);
    expect(read({ op: 'check' })).toEqual({ op: 'check', sources: [] });
  });
  it.each([
    [{ op: 'check', sources: [{ name: 'A', from: 'web' }] }, /Invalid from/],
    [{ op: 'check', sources: [], rules: [{ says: 'x', never: 'all' }] }, /Invalid never/],
    [{ op: 'check', sources: [], pass: ['maybe'] }, /Invalid pass/],
    [{ op: 'check', sources: 'all' }, /Invalid sources/],
  ])('refuses %j', (check, message) => {
    expect(() => read(check)).toThrow(message);
  });
});
