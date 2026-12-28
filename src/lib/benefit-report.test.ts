import { createHash } from 'node:crypto';
import { expect, test } from 'vitest';
import shared from '../test/pilot.json';
import { benefitOf, type Piece, type WorkValue } from './benefit';
import {
  benefitReport,
  benefitTable,
  checksum,
  pilotReport,
  pilotTable,
} from './benefit-report';
import { headline, money, piecesText, roughMinutes, roughMoney } from './benefit-text';
import { plainNumber, setLanguage } from './language';
import type { Judged, Pilot, PilotResult } from './pilot';
import { conclusionText, dayText, gapText, savedText } from './pilot-text';

const judged = shared.judged as unknown as {
  name: string;
  pilot: Pilot;
  pieces: Piece[];
  value: WorkValue;
  versions: number;
  result: Judged;
}[];
const caseOf = (name: string): PilotResult => {
  const found = judged.find((one) => one.name === name);
  if (found === undefined) throw new Error(`no case ${name}`);
  const { pilot, pieces, value, versions, result } = found;
  return { pilot, pieces, value, versions, judged: result };
};
const FILE = { name: 'pilot.csv', checksum: 'abc' };
/** The lines of a table without quotes, as a table program reads them. */
const rowsOf = (table: string): Record<string, string>[] => {
  const [head = '', ...lines] = table.trimEnd().split('\n');
  const names = head.split(',');
  return lines.map((line) =>
    Object.fromEntries(line.split(',').map((cell, index) => [names[index] ?? '', cell])),
  );
};

test('the checksum is the one that other programs find', async () => {
  const text = 'line,workflow\npiece of work,Grüße\n';
  expect(await checksum(text)).toBe(createHash('sha256').update(text).digest('hex'));
});

test('a name cannot become a formula or another column in the table', () => {
  const [piece] = caseOf('it helped').pieces;
  if (piece === undefined) throw new Error('no piece');
  const name = '=HYPERLINK("http://x.example","open")\nnext, "one"';
  const found = benefitOf(
    { from: '2026-12-01T00:00:00Z', to: '2027-01-01T00:00:00Z', workflowIds: [] },
    [piece],
    () => name,
    {},
    {},
  );
  const table = benefitTable(found, () => name);
  expect(table).toContain(
    `piece of work,"'=HYPERLINK(""http://x.example"",""open"")\nnext, ""one""",`,
  );
  const report = benefitReport(found, ['**Bold**\n# [Name](http://x.example)'], FILE);
  expect(report).toContain('Workflow: * *Bold* * # [Name] (http://x.example).');
});

test('a reader can calculate the result of a pilot from its table', () => {
  const result = caseOf('it helped');
  const rows = rowsOf(pilotTable(result, 'The workflow'));
  const mean = (line: string): number => {
    const all = rows
      .filter((row) => row['line'] === line)
      .map((row) => Number(row['minutes_of_a_person']));
    return all.reduce((sum, one) => sum + one, 0) / all.length;
  };
  expect(mean('by hand')).toBeCloseTo(result.judged.byHand?.mid ?? NaN, 6);
  expect(mean('own part')).toBeCloseTo(result.judged.with?.mid ?? NaN, 6);
  const finished = rows.filter((row) => row['ended'] === 'finished');
  expect(finished).toHaveLength(result.judged.sums.finished);
  const costs = rows.reduce((sum, row) => sum + Number(row['cost_usd'] ?? 0), 0);
  expect(costs).toBeCloseTo(result.judged.sums.costUsd, 6);
});

test('a pilot that did not help says so first', () => {
  const running = caseOf('it did not help');
  const endedAt = '2027-01-02T08:00:00Z';
  const result = { ...running, pilot: { ...running.pilot, endedAt } };
  expect(pilotReport(running, 'The workflow', FILE)).toContain(
    'is not over. This is not the result.',
  );
  const report = pilotReport(result, 'The workflow', FILE);
  expect(report.split('\n\n').slice(0, 3)).toEqual([
    '# Pilot: The workflow',
    expect.stringMatching(/^From December \d+, 2026 to January 2, 2027\. Planned were /),
    '**It did not help. On average people needed no less time for a piece of work than before.**',
  ]);
  expect(report).toContain('**Not reached.**');
  expect(report).toContain('It is no scientific study.');
});

test('every case has a report without gaps in its words', () => {
  for (const { name } of judged) {
    const report = pilotReport(caseOf(name), 'The workflow', FILE);
    expect(report, name).not.toMatch(/undefined|NaN|\[object|Infinity|null/);
    expect(report, name).toContain(conclusionText(caseOf(name).judged));
    for (const gap of caseOf(name).judged.gaps)
      expect(report, name).toContain(gapText(gap));
  }
});

test('words for time that was saved, and for time that was lost', () => {
  expect(savedText({ low: 5, high: 9 })).toBe('5 to 9 minutes saved');
  expect(savedText({ low: -9, high: -5 })).toBe('5 to 9 minutes more than by hand');
  expect(savedText({ low: -4, high: 6 })).toBe(
    'between 4 minutes more than by hand and 6 minutes saved',
  );
  expect(roughMinutes(0.4)).toBe('less than a minute');
  expect(roughMinutes(1)).toBe('1 minute');
  expect(roughMinutes(137)).toBe('2.3 hours');
});

test('the first sentence never claims more than what is known', () => {
  const none = benefitOf(
    { from: '2026-12-01T00:00:00Z', to: '2027-01-01T00:00:00Z', workflowIds: [] },
    [],
    (id) => id,
    {},
    {},
  );
  expect(headline(none)).toBe('No real work ran on these days.');
  const { pieces } = caseOf('it helped');
  const lost = benefitOf(
    { from: '2026-12-01T00:00:00Z', to: '2027-01-01T00:00:00Z', workflowIds: [] },
    pieces.map((piece) => ({ ...piece, looks: 3 })),
    (id) => id,
    { [pieces[0]?.workflowId ?? '']: 1 },
    { lookMinutes: 5 },
  );
  expect(headline(lost)).toMatch(/By your estimates that took .* more than by hand\.$/);
});

test('counts the days of a pilot from the first one', () => {
  const { pilot } = caseOf('it helped');
  const began = Date.parse(pilot.beganAt ?? '');
  // The clock of the browser can be a little behind.
  expect(dayText(pilot, began - 500)).toMatch(/^Day 1 of /);
  expect(dayText(pilot, began + pilot.plan.days * 86_400_000)).toMatch(/are over/);
});

test('the numbers of a page are written as its language does, those of a table never', async () => {
  const table = pilotTable(caseOf('it helped'), 'Invoices');
  const report = pilotReport(caseOf('it helped'), 'Invoices', FILE);
  // Nothing changes in English.
  expect([piecesText(1234), money(9.5, 'EUR'), roughMoney(1300, 'EUR')]).toEqual([
    '1,234 pieces of work',
    'EUR 9.50',
    'EUR 1,300',
  ]);
  await setLanguage('de');
  try {
    expect([piecesText(1234), money(9.5, 'EUR'), roughMoney(1300, 'EUR')]).toEqual([
      '1.234 pieces of work',
      'EUR 9,50',
      'EUR 1.300',
    ]);
    expect(roughMoney(2.28, 'EUR')).toBe('EUR 2,28');
    expect(plainNumber(12.345)).toBe('12,35');
    expect(pilotTable(caseOf('it helped'), 'Invoices')).toBe(table);
    const own = pilotReport(caseOf('it helped'), 'Invoices', FILE);
    expect(report).toContain('At EUR 42.5 for an hour');
    expect(own).toContain('At EUR 42,5 for an hour');
    expect(own).toContain('USD 4,00, as the AI programs reported it.');
  } finally {
    await setLanguage('en');
  }
});
