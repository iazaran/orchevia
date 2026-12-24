import { expect, it } from 'vitest';
import shared from '../test/records.json';
import {
  countsText,
  entriesOf,
  openSheet,
  recordProblems,
  type RecordWork,
  type Typed,
} from './records';
import { tableWith } from './record-table';

interface Case {
  about: string;
  file: string | null;
  text: string;
  work?: Partial<RecordWork>;
  typed?: Typed[];
  outcomes?: string[];
  problems?: unknown[][];
  differences?: unknown[][];
  changed?: [number, string][];
  after?: string | null;
  error?: string;
}

it.each((shared.cases as unknown as Case[]).map((one) => [one.about, one] as const))(
  'judges as the core does: %s',
  (_, one) => {
    const work = { ...(shared.work as RecordWork), ...one.work };
    expect(recordProblems(work)).toEqual([]);
    const look = (): void => {
      const entries = entriesOf(work, one.text);
      const sheet = openSheet('/data/table.csv', one.file, work);
      const cases = entries.map((entry, at) => ({ entry, typed: one.typed?.[at] ?? {} }));
      const judged = sheet.judge(cases, shared.today);
      expect(judged.map(({ outcome }) => outcome)).toEqual(one.outcomes);
      expect(
        judged.flatMap(({ problems }, at) =>
          problems.map(({ field, what, why }) => [at, field, what, why]),
        ),
      ).toEqual(one.problems ?? []);
      expect(
        judged.flatMap(({ differences }, at) =>
          differences.map((diff) => [at, diff.field, diff.old, diff.new]),
        ),
      ).toEqual(one.differences ?? []);
      const lines = judged
        .filter(({ outcome }) => outcome === 'ready')
        .map(({ values }) => sheet.newLine(values));
      expect(lines.length === 0 ? null : tableWith(sheet.table, lines)).toBe(one.after);
      for (const [at, line] of one.changed ?? []) {
        const { rows, values } = judged[at] ?? { rows: [], values: [] };
        expect(sheet.changedLine(rows[0] ?? -1, values)).toBe(line);
      }
    };
    if (one.error === undefined) look();
    else expect(look).toThrow(one.error);
  },
);

it('names what is wrong with the settings as the core does', () => {
  for (const [work, problems] of shared.problems)
    expect(recordProblems(work as RecordWork)).toEqual(problems);
});

it('says what came out in one sentence', () => {
  for (const [counts, text] of shared.sentences)
    expect(countsText(counts as Parameters<typeof countsText>[0])).toBe(text);
});

it('writes a new text into one row and leaves the others', () => {
  const work: RecordWork = {
    fields: [
      { name: 'A', type: 'text', key: true },
      { name: 'B', type: 'text' },
    ],
  };
  const sheet = openSheet('t.csv', 'A;B;C\r\n"x"; y ;"q;q"\r\nz;;\r\n', work);
  const [one] = sheet.judge(
    [
      {
        entry: [
          { name: 'a', text: 'X' },
          { name: 'b', text: 'n' },
        ],
      },
    ],
    '2026-12-24',
  );
  const line = sheet.changedLine(one?.rows[0] ?? -1, one?.values ?? []);
  expect(tableWith(sheet.table, ['n;;'], new Map([[0, line]]))).toBe(
    'A;B;C\r\n"x";n;"q;q"\r\nz;;\r\nn;;\r\n',
  );
});
