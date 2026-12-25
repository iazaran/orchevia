import { describe, expect, it } from 'vitest';
import shared from '../test/drafts.json';
import { brokenChecks, type Check } from './checks';
import { checkClaims } from './claims';
import { findPrivate } from './private-text';

// The same drafts in the five languages. `crates/core/src/drafts_tests.rs` reads
// the same file.
const [english] = shared.drafts;
if (english === undefined) throw new Error('There are no drafts.');

/** What the fact check says about a draft, without the words of the draft. */
const facts = (text: string, source: string): string[] =>
  checkClaims({ text, sources: [{ name: 'Booking', text: source }] }).claims.map(
    ({ verdict, kind, value }) => `${verdict} ${kind} ${value}`,
  );
const promises = Object.keys(english.promises) as (keyof typeof english.promises)[];
const broken = (never: string, answer: string, booking = ''): number => {
  const check = {
    says: 'My rule',
    test: { kind: 'promise', never, confirmedBy: ['{{input.booking}}'] },
  } as Check;
  return brokenChecks([check], answer, {
    vars: { 'input.booking': booking },
    used: ['input.booking'],
  }).length;
};

describe.each(shared.drafts.map((draft) => [draft.language, draft] as const))(
  'a draft in %s',
  (_, draft) => {
    it('has the same facts, whatever language the booking has', () => {
      for (const { language, source } of shared.drafts) {
        expect([language, ...facts(draft.right, source)]).toEqual([
          language,
          ...shared.right,
        ]);
        expect([language, ...facts(draft.wrong, source)]).toEqual([
          language,
          ...shared.wrong,
        ]);
        expect([language, ...facts(draft.today, source)]).toEqual([
          language,
          ...shared.today,
        ]);
      }
    });

    it('breaks a rule about a promise until something confirms it', () => {
      for (const never of promises) {
        const text = draft.promises[never];
        expect([never, broken(never, text)]).toEqual([never, 1]);
        expect([never, broken(never, draft.harmless)]).toEqual([never, 0]);
        // The other languages confirm what does not depend on their other words.
        for (const { language, promises: confirmed } of shared.drafts)
          if (language === draft.language || shared.confirmedByAll.includes(never))
            expect([never, broken(never, text, confirmed[never])]).toEqual([never, 0]);
      }
    });

    it('shows whom it is about', () => {
      const found = findPrivate(draft.personal);
      expect(
        found.map(({ kind, start, end }) => [kind, draft.personal.slice(start, end)]),
      ).toEqual(shared.personal);
      expect(findPrivate(draft.harmless)).toEqual([]);
    });
  },
);

describe.each(Object.entries(shared.refunds))('money in %s', (_, { told, none }) => {
  it.each(told)('goes back: %s', (text) => {
    expect(broken('refund', text)).toBe(1);
  });

  it.each(none)('does not go back: %s', (text) => {
    expect(broken('refund', text)).toBe(0);
  });
});
