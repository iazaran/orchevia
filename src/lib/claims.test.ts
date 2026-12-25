import { describe, expect, it } from 'vitest';
import shared from '../test/claims.json';
import {
  checkClaims,
  claimProblems,
  describeReport,
  findClaims,
  isNewer,
  spokenTime,
  type Claim,
  type ClaimQuestion,
  type ClaimReport,
} from './claims';

interface Case extends Partial<Omit<ClaimQuestion, 'pass'>> {
  name: string;
  text: string;
}

const line = (claim: Claim): string =>
  [
    claim.verdict,
    claim.kind,
    claim.value,
    claim.words,
    claim.why ?? '',
    (claim.passages ?? []).map(({ source, words }) => `${source}: ${words}`).join(' + '),
  ].join(' | ');

/** A report the way the shared file writes it. */
const written = (
  report: ClaimReport,
): {
  pass: boolean;
  summary: string;
  claims: string[];
  broken: string[];
  takenBack: string | null;
} => ({
  pass: report.pass,
  summary: report.summary,
  claims: report.claims.map(line),
  broken: (report.broken ?? []).map((broken) => `${broken.words} | ${broken.rule}`),
  takenBack: report.takenBack
    ? `${report.takenBack.why} | ${report.takenBack.passage.source}: ${report.takenBack.passage.words}`
    : null,
});

describe('checkClaims', () => {
  it('gives the same results as the core on the shared cases', () => {
    for (const found of shared.cases) {
      const { name, text, about, sources, rules } = found as unknown as Case;
      const wanted = found as unknown as Partial<ReturnType<typeof written>>;
      const report = checkClaims({
        text,
        sources: sources ?? [],
        ...(about === undefined ? {} : { about }),
        ...(rules === undefined ? {} : { rules }),
      });
      expect({ name, ...written(report) }).toEqual({
        name,
        pass: wanted.pass,
        summary: wanted.summary,
        claims: wanted.claims,
        broken: wanted.broken ?? [],
        takenBack: wanted.takenBack ?? null,
      });
      for (const claim of report.claims) {
        expect(text.slice(claim.start, claim.end)).toBe(claim.words);
      }
    }
  });

  it('explains a report to people and keeps the names of its problems', () => {
    const booking = {
      name: 'Booking',
      text: 'Confirmed, Iman, 12 May, check-in unknown',
    };
    const mail = {
      name: 'Mail',
      text: 'I have to cancel.',
      at: '2027-05-10T14:12:00+02:00',
      by: 'Iman',
      theirs: true,
    };
    const text = 'Dear Iman, you can arrive at 10:00.';
    const report = checkClaims({ text, sources: [booking] });
    expect(describeReport(report)).toBe(
      '1 fact checked, 1 has no source.\n' +
        '- “you can arrive at 10:00”: has no source. A source says that this is not confirmed.\n' +
        '  Booking: “Confirmed, Iman, 12 May, check-in unknown”',
    );
    const other = checkClaims({
      text: 'Dear Iman, thank you. As you wish, you can arrive at 10:00. Until then.',
      sources: [booking],
    });
    expect(claimProblems(other)[0]?.key).toBe(claimProblems(report)[0]?.key);
    expect(checkClaims({ text, sources: [booking], pass: ['notSupported'] }).pass).toBe(
      true,
    );
    const back = checkClaims({ text, sources: [booking, mail], pass: ['notSupported'] });
    expect(back.pass).toBe(false);
    expect(back.takenBack?.why).toBe('Iman cancelled on 10 May at 14:12.');
    expect(findClaims('The price is 100 EUR.')[0]).toEqual({
      kind: 'price',
      words: '100 EUR',
      start: 13,
      end: 20,
      value: '100 EUR',
      verdict: 'notSupported',
      why: 'No source says this.',
      key: '100 EUR ()',
    });
  });

  it('calls a time newer only when that is certain', () => {
    expect(isNewer('2027-05-10T14:12:00+02:00', '2027-05-10T12:11:00Z')).toBe(true);
    expect(isNewer('2027-05-10T14:12:00+02:00', '2027-05-10T12:12:00Z')).toBe(false);
    expect(isNewer('2027-05-11', '2027-05-10')).toBe(true);
    expect(isNewer('2027-05-10', '2027-05-10T09:00:00Z')).toBe(false);
    expect(isNewer('2027-05-10T14:12:00', '2027-05-10T09:00:00')).toBe(false);
    expect(isNewer('2028-03-01T00:00:00Z', '2028-02-29T23:59:00Z')).toBe(true);
    expect(isNewer('2027-05-10', undefined)).toBe(false);
    expect(spokenTime('2027-05-10T14:12:00+02:00')).toBe('10 May at 14:12');
    expect(spokenTime('soon')).toBeNull();
  });

  it('stays fast on very long texts', () => {
    const row =
      'Guest: arrival on 11 May 2027, check-in from 15:00, 2 adults, 90 EUR per night.\n';
    const text = row.repeat(2500);
    const begin = performance.now();
    const report = checkClaims({ text, sources: [{ name: 'House', text }] });
    expect(report.leftOut).toBeGreaterThan(1000);
    expect(performance.now() - begin).toBeLessThan(20_000);
  }, 30_000);
});
