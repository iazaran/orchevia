import { beforeAll, describe, expect, it } from 'vitest';
import fixture from '../test/data-change.json';
import { loadWordsOf, type Language } from './language';
import {
  looksLikeTable,
  dataChangeProblems,
  dataChangeReferences,
  dataFields,
  runDataChange,
  type DataChange,
} from './data-change';

interface Case {
  name: string;
  input: string;
  change: Omit<DataChange, 'source'>;
  seen?: string[];
  output?: string;
  error?: string;
  fresh?: string[];
  items?: [number | null, number | null];
  /** Of the results. */
  language?: Language;
  /** JSON.parse itself moves number-like names, so the preview differs there. */
  rustOnly?: boolean;
}

describe('Change data', () => {
  // The app speaks English here, and the results are in another language.
  beforeAll(() => loadWordsOf('nl'));

  for (const test of fixture.cases as unknown as Case[]) {
    it(test.name, () => {
      const change = { ...test.change, source: '{{node.a.output}}' };
      const vars = {
        'node.a.output': test.input,
        'input.limit': '10',
        'input.nothing': '',
        'run.date': '2026-12-14',
        'input.payments':
          'day,sum,text\n2026-12-10,1250.50,Invoice INV-204\n2026-12-11,80,Thank you',
        'input.mailText': 'Booking confirmed, Noor, 20 % off',
      };
      const run = (): ReturnType<typeof runDataChange> =>
        runDataChange(
          change,
          vars,
          (key) => (test.seen ?? []).includes(key),
          test.language,
        );
      expect(dataChangeProblems(change)).toEqual([]);
      if (test.error !== undefined) {
        expect(run).toThrow(new Error(test.error));
        return;
      }
      const got = run();
      if (test.rustOnly !== true) expect(got.text).toBe(test.output);
      if (test.fresh) expect(got.fresh).toEqual(test.fresh);
      if (test.items) expect([got.itemsIn, got.itemsOut]).toEqual(test.items);
    });
  }

  it('reports the same problems as the engine', () => {
    for (const [change, expected] of fixture.problems as unknown as [
      DataChange,
      string[],
    ][])
      expect(dataChangeProblems(change)).toEqual(expected);
  });

  it('knows which run variables it reads', () => {
    expect(
      dataChangeReferences({
        source: '{{node.a.output}}',
        changes: [
          { op: 'keep', field: 'price', test: 'less', value: '{{input.max}}' },
          { op: 'text', template: '{{item.title}} for {{input.who}} {{item}}' },
        ],
      }),
    ).toEqual(['input.max', 'input.who', 'node.a.output']);
  });

  it('suggests the fields of the data at that point', () => {
    const vars = { a: '{"items":[{"title":"x"},{"title":"y","url":"z"}]}' };
    expect(dataFields({ source: '{{a}}', changes: [] }, vars)).toEqual(['items']);
    expect(
      dataFields({ source: '{{a}}', changes: [{ op: 'take', path: 'items' }] }, vars),
    ).toEqual(['title', 'url']);
    expect(dataFields({ source: '{{gone}}', changes: [] }, {})).toEqual([]);
  });
});

it('knows a table from a spreadsheet, and leaves lists and sentences alone', () => {
  for (const table of [
    'title,price\nTea,3',
    'Name\tCity\nAnn\tRome',
    'a;b;c\n1;2;3',
    'title,note\nTea,"hot, sweet"',
  ])
    expect(looksLikeTable(table), table).toBe(true);
  for (const other of [
    'Tea\nCake',
    'title,price',
    'Tea, milk\nCake, jam',
    '[{"a":1}]',
    'I like tea, a lot.\nAnd cake, too.',
    'a,b\n1,2,3',
  ])
    expect(looksLikeTable(other), other).toBe(false);
});
