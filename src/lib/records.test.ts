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
import { leaveOut, lineOf, openTable, tableWith } from './record-table';
import { ofSupplier } from './supplier-columns';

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

it('knows today in each language of the app', () => {
  for (const word of shared.todayWords) {
    const work: RecordWork = {
      ...(shared.work as RecordWork),
      fields: [
        { name: 'Number', type: 'text', key: true },
        { name: 'Date', type: 'date', max: word },
      ],
    };
    expect(recordProblems(work)).toEqual([]);
    const entries = entriesOf(
      work,
      '[{"number": "1", "date": "2026-12-24"}, {"number": "2", "date": "2026-12-25"}]',
    );
    const cases = entries.map((entry) => ({ entry, typed: {} }));
    const judged = openSheet('/data/table.csv', null, work).judge(cases, shared.today);
    expect(judged.map(({ outcome }) => outcome)).toEqual(['ready', 'unusual']);
  }
});

it('names what is wrong with the settings as the core does', () => {
  for (const [work, problems] of shared.problems)
    expect(recordProblems(work as RecordWork)).toEqual(problems);
});

it('knows the columns of a supplier as the core does', () => {
  const { name, vat, others } = shared.supplierColumns;
  expect(name.map(ofSupplier)).toEqual(name.map(() => 'name'));
  expect(vat.map(ofSupplier)).toEqual(vat.map(() => 'vat'));
  expect(others.map(ofSupplier)).toEqual(others.map(() => null));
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

const ONE: RecordWork = { fields: [{ name: 'ID', type: 'text', key: true }] };

it('takes every entry of a long list of JSON lines', () => {
  const lines = (count: number): string =>
    Array.from({ length: count }, (_, at) => `{"ID":"n${String(at)}"}`).join('\n');
  expect(entriesOf(ONE, lines(201))).toHaveLength(201);
  expect(entriesOf(ONE, lines(1000))).toHaveLength(1000);
  expect(() => entriesOf(ONE, lines(1001))).toThrow('There are 1001.');
});

it('says so when it cannot look at every bracket of a text', () => {
  const odd = '[1] '.repeat(400);
  const entry = '{"ID":"A"}';
  expect(() => entriesOf(ONE, `${entry} ${odd} {"ID":"B"}`)).toThrow(
    'The text has so many other brackets that entries could be missed.',
  );
  // Nothing more can come there.
  expect(entriesOf(ONE, `${entry} ${odd}`)).toHaveLength(1);
  expect(entriesOf(ONE, `ID,Note\n${`A,${odd}\n`.repeat(3)}`)).toHaveLength(3);
});

it('leaves out the rows that came later, once each', () => {
  const text = 'A,B\r\n1,2\r\n"1",3\r\n"x, y",\'=1\r\n1,2';
  const table = openTable('t.csv', text, ['A', 'B']);
  const lines = [lineOf(table, ['x, y', '=1']), lineOf(table, ['1', '2'])];
  const left = leaveOut(table, lines);
  expect(left).toBe('A,B\r\n1,2\r\n"1",3\r\n');
  expect(leaveOut(table, [])).toBe(text);
  // One of them is not there any more, so nobody can tell.
  expect(leaveOut(openTable('t.csv', left, ['A', 'B']), lines)).toBeNull();
});
