/**
 * Finds AI steps that always do what a fixed rule can do: keep some entries of
 * a list, sort them, count, write each one the same way, or put values of a
 * text into a sentence. It learns from some past answers and is tried on
 * others that it has not seen. Nothing is sent, and no AI is asked.
 */
import { quoted } from './values';
import { referencedVariables } from './agents';
import {
  looksLikeTable,
  lookUp,
  numberOf,
  passes,
  readData,
  Row,
  runDataChange,
  textOf,
  type DataChange,
  type DataOp,
  type DataTest,
  type Total,
  type Value,
  type WriteAs,
} from './data-change';
import { jsonFields, learn, MAX_LESSON, placeText, type Learned } from './learn';
import { shown, t } from './language';
import { jsonIn, textChanges } from './text-changes';
import { sameContent, type Workflow, type WorkflowNode } from './workflow';

/** What came into an AI step once, and what the AI answered. */
export interface PastAnswer {
  runId: string;
  at: string;
  /** The values in its task, by name. */
  vars: Record<string, string>;
  answer: string;
  durationMs: number;
  /** The API value, when the AI says it. */
  costUsd?: number;
  /** The person keeps it away from everything that learns. */
  apart?: boolean;
}

export interface Tried {
  past: PastAnswer;
  /** What the rule writes. */
  now?: string;
  /** Why it writes nothing. The step stops then. */
  stops?: string;
  same: boolean;
}

export interface Proposal {
  change: DataChange;
  learnedFrom: number;
  tried: Tried[];
}
export type LessAi =
  | { proposal: Proposal }
  | { none: 'few' | 'noRule'; answers: number }
  /** Only an AI step can have what this one has. */
  | { none: 'checked'; checks: number };

/** Fewer past answers than this prove nothing. */
export const MIN_ANSWERS = 5;
const MIN_TRIED = 2;
const MAX_TAUGHT = 8;
const MAX_ROUNDS = 3;
/** The part of the unseen answers that has to be the same. */
const GOOD = 0.8;
const MAX_TRIES = 400;
const MAX_ENTRIES = 2_000;

/** The next step gets the result, so in data every sign and every type counts. */
const same = (then: string, now: string): boolean => {
  const [old, fresh] = [jsonIn(then), jsonIn(now)];
  return old !== undefined && fresh !== undefined
    ? sameContent(old, fresh)
    : textChanges('result', '', then, now).length === 0;
};

function tryOn(change: DataChange, past: PastAnswer): Tried {
  try {
    const now = runDataChange(change, past.vars).text;
    return { past, now, same: same(past.answer, now) };
  } catch (error) {
    return { past, stops: (error as Error).message, same: false };
  }
}

// -- Lists ----------------------------------------------------------------------

interface Listed {
  past: PastAnswer;
  items: Value[];
  /** The entries of the answer, as places in the list. */
  order: number[];
  /** Entries that look alike in the answer, and not all of them are in it. */
  unsure: Set<number>;
}
/** How the answer writes its entries. */
interface Form {
  ops: DataOp[];
  write?: WriteAs;
}

/** The single values of an entry, by their paths. A plain entry has only ''. */
function pathsOf(item: Value): string[] {
  if (!(item instanceof Row)) return [''];
  const paths: string[] = [];
  for (const [name, value] of item.fields) {
    if (value instanceof Row)
      for (const [inner, below] of value.fields) {
        if (below === null || typeof below !== 'object') paths.push(`${name}.${inner}`);
      }
    else if (!Array.isArray(value)) paths.push(name);
  }
  // A name that is no path cannot be used in a step.
  return paths.filter((path) => {
    try {
      return !/[{}\n]/.test(path) && lookUp(item, path) !== undefined;
    } catch {
      return false;
    }
  });
}
const at = (item: Value, path: string): Value => lookUp(item, path) ?? null;

/** Where the first list stands in some data. */
function listPath(value: Value, above = '', depth = 0): string | null {
  if (Array.isArray(value)) return above;
  if (!(value instanceof Row) || depth > 2) return null;
  for (const [name, inner] of value.fields) {
    const found = listPath(inner, above === '' ? name : `${above}.${name}`, depth + 1);
    if (found !== null) return found;
  }
  return null;
}

// Older browsers cannot read an expression that looks behind a place, so these
// look at the letter before it on their own.

/** Where `value` stands in `text` as whole words, or -1. */
function placeOf(text: string, value: string): number {
  const found = new RegExp(
    `(^|[^\\p{L}\\p{N}])${escaped(value)}(?![\\p{L}\\p{N}])`,
    'u',
  ).exec(text);
  return found === null ? -1 : found.index + (found[1] ?? '').length;
}

/** The cells between the lines of a table. `\\|` is a sign in a cell. */
function cellsOf(line: string): string[] {
  const cells: string[] = [];
  let cell = '';
  let before = '';
  for (const letter of line) {
    if (letter === '|' && before !== '\\') {
      cells.push(cell);
      cell = '';
    } else cell += letter;
    before = letter;
  }
  return [...cells, cell];
}

/** The entries of a Markdown table, or null. */
function markdownRows(text: string): Value[] | null {
  const lines = text
    .trim()
    .split(/\r?\n/)
    .map((line) => line.trim());
  if (lines.length < 2 || !lines.every((line) => /^\|.*\|$/.test(line))) return null;
  if (!/^\|[\s:|-]+\|$/.test(lines[1] ?? '')) return null;
  const cells = (line: string): string[] =>
    cellsOf(line.slice(1, -1)).map((cell) => cell.trim().replaceAll('\\|', '|'));
  const names = cells(lines[0] ?? '');
  return lines.slice(2).map((line) => {
    const row = new Row();
    cells(line).forEach((cell, index) => row.fields.set(names[index] ?? '', cell));
    return row;
  });
}

function answerRows(answer: string): { rows: Value[]; write?: WriteAs } | null {
  const table = markdownRows(answer);
  if (table !== null) return { rows: table, write: 'table' };
  if (looksLikeTable(answer)) {
    const rows = readData(answer, 'csv');
    return Array.isArray(rows) ? { rows, write: 'csv' } : null;
  }
  if (!/^\s*(?:\[|```)/.test(answer)) return null;
  try {
    const rows = readData(answer, 'json');
    return Array.isArray(rows) ? { rows } : null;
  } catch {
    return null;
  }
}

/** The places of the entries whose key is the wanted one, each once. */
function placesOf(
  items: readonly Value[],
  keys: readonly string[],
  wanted: readonly string[],
): Pick<Listed, 'order' | 'unsure'> | null {
  const free = new Map<string, number[]>();
  keys.forEach((key, index) => {
    const places = free.get(key);
    if (places) places.push(index);
    else free.set(key, [index]);
  });
  const all = new Map([...free].map(([key, places]) => [key, [...places]]));
  const order: number[] = [];
  for (const key of wanted) {
    const place = free.get(key)?.shift();
    if (place === undefined) return null;
    order.push(place);
  }
  // Two orders of 118 for one customer, and one of them was kept: which one?
  // It does not matter when they are the same in everything.
  const unsure = new Set(
    [...new Set(wanted)].flatMap((key) => {
      const alike = all.get(key) ?? [];
      const differ = new Set(alike.map((place) => textOf(items[place] ?? null))).size > 1;
      return differ && (free.get(key)?.length ?? 0) > 0 ? alike : [];
    }),
  );
  return { order, unsure };
}

type Source = { past: PastAnswer; items: Value[] };

/** Answers that are data: each entry has some fields of an entry of the list. */
function dataForm(sources: readonly Source[]): { form: Form; listed: Listed[] } | null {
  const answers = sources.map(({ past }) => answerRows(past.answer));
  const first = answers.find((one) => (one?.rows.length ?? 0) > 0);
  if (first == null || answers.some((one) => one === null || one.write !== first.write))
    return null;
  const rows = answers.map((one) => one?.rows ?? []);
  const sample = first.rows[0] ?? null;
  const from = sources.find(({ items }) => items.length > 0)?.items[0] ?? null;
  const names = sample instanceof Row ? [...sample.fields.keys()] : [''];
  const paths = pathsOf(from);
  const known = from instanceof Row ? [...from.fields.keys()] : [''];
  const source = (name: string): string | undefined => {
    if (known.includes(name)) return name;
    return paths.find((path) =>
      rows.every((own, index) => {
        const values = new Set(
          sources[index]?.items.map((item) => textOf(at(item, path))),
        );
        return own.every((row) => values.has(textOf(at(row, name))));
      }),
    );
  };
  const fields: { from: string; to?: string }[] = [];
  for (const name of names) {
    const path = source(name);
    if (path === undefined) return null;
    fields.push({ from: path, ...(path !== name && { to: name }) });
  }
  const key = (item: Value, places: readonly string[]): string =>
    JSON.stringify(places.map((path) => textOf(at(item, path))));
  const listed: Listed[] = [];
  for (const [index, { past, items }] of sources.entries()) {
    const own = rows[index] ?? [];
    if (own.some((row) => row instanceof Row !== from instanceof Row)) return null;
    const found = placesOf(
      items,
      items.map((item) =>
        key(
          item,
          fields.map((field) => field.from),
        ),
      ),
      own.map((row) => key(row, names)),
    );
    if (found === null) return null;
    listed.push({ past, items, ...found });
  }
  const whole =
    fields.length === known.length &&
    fields.every((field, index) => field.from === known[index] && !field.to);
  return {
    form: {
      ops: whole ? [] : [{ op: 'fields', fields }],
      ...(first.write && { write: first.write }),
    },
    listed,
  };
}

const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const literal = (text: string): string => text.replaceAll('{{', '\\{{');

/** A line with the values of an entry in it, as a text for all entries. */
function templateOf(line: string, item: Value): string | null {
  const paths = pathsOf(item)
    .map((path) => ({ path, value: textOf(at(item, path)).trim() }))
    .filter(({ value }) => value !== '' && !value.includes('\n'))
    .sort((a, b) => b.value.length - a.value.length);
  let parts: (string | { path: string })[] = [line];
  for (const { path, value } of paths) {
    parts = parts.flatMap((part) => {
      if (typeof part !== 'string') return [part];
      const found = placeOf(part, value);
      if (found < 0) return [part];
      return [part.slice(0, found), { path }, part.slice(found + value.length)];
    });
  }
  if (!parts.some((part) => typeof part !== 'string')) return null;
  return parts
    .map((part) => {
      if (typeof part === 'string') return literal(part);
      return part.path === '' ? '{{item}}' : `{{item.${part.path}}}`;
    })
    .join('');
}

const NUMBERED = /^(\d+)([.)] )/;
/** Lines that count themselves, without their numbers. */
function unnumbered(lines: readonly string[]): { sign: string; lines: string[] } | null {
  const found = lines.map((line) => NUMBERED.exec(line));
  const sign = found[0]?.[2];
  if (
    sign === undefined ||
    !found.every((one, index) => one?.[1] === String(index + 1) && one[2] === sign)
  )
    return null;
  return { sign, lines: lines.map((line) => line.replace(NUMBERED, '')) };
}

/** Answers with one line for each entry, all written the same way. */
function lineForm(sources: readonly Source[]): { form: Form; listed: Listed[] } | null {
  let answers = sources.map(({ past }) =>
    past.answer
      .trim()
      .split(/\r?\n/)
      .map((line) => line.trimEnd())
      .filter((line) => line !== ''),
  );
  const counted = answers.map(unnumbered);
  const sign = counted.find((one) => one !== null)?.sign;
  let start = '';
  if (sign !== undefined && counted.every((one) => one?.sign === sign)) {
    answers = counted.map((one) => one?.lines ?? []);
    start = `{{itemIndex}}${sign}`;
  }
  const tried = new Set<string>();
  for (const [index, { items }] of sources.entries())
    for (const line of (answers[index] ?? []).slice(0, 3))
      for (const item of items.slice(0, 200)) {
        const template = templateOf(line, item);
        if (template === null || tried.has(template)) continue;
        if (tried.size >= MAX_TRIES) return null;
        tried.add(template);
        const listed: Listed[] = [];
        for (const [own, { past, items: all }] of sources.entries()) {
          const keys = all.map((one) => written(template, one));
          const found = placesOf(all, keys, answers[own] ?? []);
          if (found === null) break;
          listed.push({ past, items: all, ...found });
        }
        if (listed.length < sources.length) continue;
        const whole = `${start}${template}`;
        const plain = whole === '{{item}}' && !(item instanceof Row);
        return {
          form: plain
            ? { ops: [], write: 'lines' }
            : { ops: [{ op: 'text', template: whole }] },
          listed,
        };
      }
  return null;
}

function written(template: string, item: Value): string {
  return template
    .replace(
      /(\\?)\{\{item(?:\.([^{}]+))?\}\}/g,
      (all, sign: string, path: string | undefined) =>
        sign === '' ? textOf(at(item, path ?? '')).trim() : all,
    )
    .replaceAll('\\{{', '{{')
    .trimEnd();
}

type Keep = Extract<DataOp, { op: 'keep' }>;
type Sort = Extract<DataOp, { op: 'sort' }>;

/** The roundest number above `low`, up to `high`. */
export function roundest(low: number, high: number): number {
  for (let step = 1e9; step > 1e-6; step /= 10)
    for (const part of [1, 0.5]) {
      const found = Math.floor(high / (step * part) + 1e-9) * step * part;
      if (found > low) return Number(found.toPrecision(12));
    }
  return high;
}

/** Tests that all wanted entries pass, with the unwanted ones that they stop. */
function testsFor(
  wanted: readonly Value[],
  unwanted: readonly Value[],
  paths: readonly string[],
  task: string,
): { op: Keep; stops: Set<number>; told: boolean }[] {
  const found: { op: Keep; stops: Set<number>; told: boolean }[] = [];
  const told = (value: string): boolean =>
    value !== '' && placeOf(task, value.toLowerCase()) >= 0;
  const add = (path: string, test: DataTest, value?: string): void => {
    if (!wanted.every((item) => passes(at(item, path), test, value ?? ''))) return;
    const stops = new Set<number>();
    unwanted.forEach((item, index) => {
      if (!passes(at(item, path), test, value ?? '')) stops.add(index);
    });
    if (stops.size === 0) return;
    found.push({
      op: {
        op: 'keep',
        ...(path !== '' && { field: path }),
        test,
        ...(value !== undefined && { value: literal(value) }),
      },
      stops,
      told: told(value ?? ''),
    });
  };
  for (const path of paths) {
    const [good, bad] = [wanted, unwanted].map((items) =>
      items.map((item) => at(item, path)),
    ) as [Value[], Value[]];
    const texts = (values: Value[]): string[] => [...new Set(values.map(textOf))];
    const [goodTexts, badTexts] = [texts(good), texts(bad)];
    if (goodTexts.length === 1 && goodTexts[0] !== '') add(path, 'is', goodTexts[0]);
    // What was left out only once, such as an order number, is no rule.
    const often = (test: (text: string) => boolean): boolean =>
      bad.filter((value) => test(textOf(value))).length > 1;
    for (const value of badTexts.slice(0, 12))
      if (value !== '' && (told(value) || often((text) => text === value)))
        add(path, 'isNot', value);
    add(path, 'notEmpty');
    add(path, 'empty');
    const numbers = (values: Value[]): number[] | null => {
      const all = values.map(numberOf);
      return all.length > 0 && all.every((one) => one !== null) ? all : null;
    };
    const [goodNumbers, badNumbers] = [numbers(good), numbers(bad)];
    if (goodNumbers !== null && badNumbers !== null) {
      const inTask = [...task.matchAll(/\d+(?:\.\d+)?/g)].map(([number]) => number);
      for (const number of new Set(inTask))
        for (const test of ['atLeast', 'greater', 'atMost', 'less'] as const)
          add(path, test, number);
      const [low, high] = [Math.min(...goodNumbers), Math.max(...goodNumbers)];
      const [below, above] = [
        badNumbers.filter((one) => one < low),
        badNumbers.filter((one) => one > high),
      ];
      if (below.length > 0)
        add(path, 'atLeast', String(roundest(Math.max(...below), low)));
      if (above.length > 0)
        add(path, 'atMost', String(-roundest(-Math.min(...above), -high)));
    } else {
      const words = (texts: string[]): string[] => [
        ...new Set(
          texts.flatMap((text) => text.match(/[\p{L}\p{N}][\p{L}\p{N}-]+/gu) ?? []),
        ),
      ];
      const inAll = words(goodTexts.slice(0, 1)).filter((word) =>
        goodTexts.every((text) => text.includes(word)),
      );
      for (const word of inAll.slice(0, 12)) add(path, 'contains', word);
      const outside = words(badTexts).filter(
        (word) => !goodTexts.some((text) => text.includes(word)),
      );
      for (const word of outside.slice(0, 40))
        if (told(word) || often((text) => text.includes(word)))
          add(path, 'notContains', word);
    }
  }
  const order: DataTest[] = ['is', 'atLeast', 'atMost', 'greater', 'less'];
  const rank = ({ op }: { op: Keep }): number => {
    const place = order.indexOf(op.test);
    return place < 0 ? order.length : place;
  };
  return found.sort(
    (a, b) =>
      Number(b.told) - Number(a.told) || b.stops.size - a.stops.size || rank(a) - rank(b),
  );
}

/** Tests that keep what is wanted and nothing else, the simplest ones first. */
function filters(
  wanted: readonly Value[],
  unwanted: readonly Value[],
  paths: readonly string[],
  task: string,
): Keep[][] {
  if (unwanted.length === 0) return [[]];
  // Nothing says what an entry needs when none was kept.
  if (wanted.length === 0) return [];
  const tests = testsFor(wanted, unwanted, paths, task);
  const alone = tests
    .filter(({ stops }) => stops.size === unwanted.length)
    .slice(0, 8)
    .map(({ op }) => [op]);
  const left = new Set(unwanted.keys());
  const together: Keep[] = [];
  while (left.size > 0 && together.length < 3) {
    const more = ({ stops }: { stops: Set<number> }): number =>
      [...stops].filter((index) => left.has(index)).length;
    const best = tests
      .filter((one) => more(one) > 0)
      .sort((a, b) => Number(b.told) - Number(a.told) || more(b) - more(a))[0];
    if (best === undefined) break;
    together.push(best.op);
    for (const index of best.stops) left.delete(index);
  }
  return left.size === 0 && together.length > 1 ? [...alone, together] : alone;
}

const rises = (places: readonly number[]): boolean =>
  places.every((place, index) => index === 0 || place > (places[index - 1] ?? 0));

/** The places of the entries after a sort, as the step does it. */
function sortedPlaces(items: readonly Value[], op: Sort): number[] {
  const rows = items.map((item, index) => {
    const row = new Row();
    row.fields.set('key', at(item, op.field ?? ''));
    row.fields.set('place', index);
    return row;
  });
  const text = runDataChange(
    {
      source: '{{list}}',
      read: 'json',
      changes: [
        { ...op, field: 'key' },
        { op: 'text', template: '{{item.place}}' },
      ],
    },
    { list: textOf(rows) },
  ).text;
  const places: number[] = [];
  text.split('\n').forEach((line, index) => {
    if (line !== '') places[Number(line)] = index;
  });
  return places;
}

function* listRules(
  listed: readonly Listed[],
  form: Form,
  task: string,
): Generator<DataOp[]> {
  const from = listed.find(({ items }) => items.length > 0)?.items[0];
  if (from === undefined) return;
  const paths = pathsOf(from);
  const most = Math.max(...listed.map(({ order }) => order.length));
  const drops = listed.some(({ items, order }) => order.length < items.length);
  const sorts: (Sort | null)[] = [
    null,
    ...paths.flatMap((path): Sort[] => {
      const field = path === '' ? {} : { field: path };
      return [
        { op: 'sort', ...field },
        { op: 'sort', ...field, descending: true },
      ];
    }),
  ];
  const once: (string | null)[] = drops ? [null, '', ...paths.filter(Boolean)] : [null];
  const places = sorts.map((sort) =>
    listed.map(({ items }) =>
      sort === null ? items.map((_, index) => index) : sortedPlaces(items, sort),
    ),
  );
  // "The first three" is the reason when the task says three. Otherwise it is
  // the last thing to think of: few entries can come out for many reasons.
  const limits = !drops || most === 0 ? [false] : [false, true];
  if (placeOf(task, String(most)) >= 0) limits.reverse();
  for (const first of limits)
    for (const unique of once)
      for (const [which, sort] of sorts.entries()) {
        const placed = (index: number, place: number): number =>
          places[which]?.[index]?.[place] ?? 0;
        const fits = listed.every(({ order, unsure }, index) =>
          rises(
            order
              .filter((place) => !unsure.has(place))
              .map((place) => placed(index, place)),
          ),
        );
        if (!fits) continue;
        const wanted: Value[] = [];
        const unwanted: Value[] = [];
        listed.forEach(({ items, order, unsure }, index) => {
          const kept = new Set(order);
          const keys = new Set(
            unique === null
              ? []
              : order.map((place) => textOf(at(items[place] ?? null, unique))),
          );
          const last = Math.max(-1, ...order.map((place) => placed(index, place)));
          items.forEach((item, place) => {
            // The past answers decide about it, when the rule is tried on them.
            if (unsure.has(place)) return;
            if (kept.has(place)) wanted.push(item);
            // Another one like it was kept.
            else if (unique !== null && keys.has(textOf(at(item, unique)))) return;
            // It may only have come too late.
            else if (first && order.length === most && placed(index, place) > last)
              return;
            else unwanted.push(item);
          });
        });
        for (const keep of filters(wanted, unwanted, paths, task))
          yield [
            ...keep,
            ...(unique === null
              ? []
              : [{ op: 'unique' as const, ...(unique !== '' && { field: unique }) }]),
            ...(sort === null ? [] : [sort]),
            ...(first ? [{ op: 'first' as const, count: most }] : []),
            ...form.ops,
          ];
      }
}

/** Answers that are one number: how many, or the sum of a field. */
function* totalRules(sources: readonly Source[], task: string): Generator<DataOp[]> {
  if (!sources.every(({ past }) => /^\s*-?\d+(?:\.\d+)?\s*$/.test(past.answer))) return;
  const all = sources.flatMap(({ items }) => items);
  const paths = pathsOf(all[0] ?? null);
  const totals: { what: Total; field?: string }[] = [
    { what: 'count' },
    ...paths
      .filter((path) => all.some((item) => numberOf(at(item, path)) !== null))
      .flatMap((path) =>
        (['sum', 'largest', 'smallest', 'average'] as const).map((what) => ({
          what,
          ...(path !== '' && { field: path }),
        })),
      ),
  ];
  const tests: (Keep | null)[] = [null];
  for (const path of paths) {
    const field = path === '' ? {} : { field: path };
    const values = [...new Set(all.map((item) => textOf(at(item, path))))];
    if (values.length <= 12)
      for (const value of values)
        if (value !== '')
          tests.push(
            { op: 'keep', ...field, test: 'is', value: literal(value) },
            { op: 'keep', ...field, test: 'isNot', value: literal(value) },
          );
    if (all.some((item) => numberOf(at(item, path)) !== null))
      for (const [number] of task.matchAll(/\d+(?:\.\d+)?/g))
        for (const test of ['greater', 'atLeast', 'less', 'atMost'] as const)
          tests.push({ op: 'keep', ...field, test, value: number });
  }
  for (const keep of tests)
    for (const total of totals)
      yield [...(keep === null ? [] : [keep]), { op: 'total', ...total }];
}

function* listChanges(
  name: string,
  past: readonly PastAnswer[],
  task: string,
): Generator<DataChange> {
  let take: string | null = null;
  const sources: Source[] = [];
  for (const one of past) {
    let value: Value;
    try {
      value = readData(one.vars[name] ?? '');
    } catch {
      return;
    }
    const path = listPath(value);
    if (path === null || (take !== null && path !== take)) return;
    take = path;
    const items = lookUp(value, path);
    if (!Array.isArray(items) || items.length > MAX_ENTRIES) return;
    sources.push({ past: one, items });
  }
  // One line is a text and no list.
  if (sources.every(({ items }) => items.length < 2)) return;
  const source = `{{${name}}}`;
  const start: DataOp[] =
    take === null || take === '' ? [] : [{ op: 'take', path: take }];
  for (const ops of totalRules(sources, task))
    yield { source, changes: [...start, ...ops] };
  for (const found of [dataForm(sources), lineForm(sources)]) {
    if (found === null) continue;
    const { form, listed } = found;
    for (const ops of listRules(listed, form, task))
      yield {
        source,
        changes: [...start, ...ops],
        ...(form.write && { write: form.write }),
      };
  }
}

// -- Texts ----------------------------------------------------------------------

/** The values that a rule picks out of a text, and the text around them. */
export function changeOf(name: string, learned: Learned, isData: boolean): DataChange {
  return {
    source: `{{${name}}}`,
    read: isData ? 'json' : 'text',
    changes: [
      // Without this it would write a text with holes.
      { op: 'pick', ...learned.picks, strict: true },
      {
        op: 'text',
        template: learned.pieces
          .map((piece) =>
            typeof piece === 'string' ? literal(piece) : `{{item.${piece.value}}}`,
          )
          .join(''),
      },
    ],
  };
}

function* textChange(name: string, past: readonly PastAnswer[]): Generator<DataChange> {
  const lessons = past.map(({ vars, answer }) => ({
    input: vars[name] ?? '',
    output: answer.trim(),
  }));
  if (
    lessons.some(({ input, output }) =>
      [input, output].some((one) => one.length > MAX_LESSON),
    )
  )
    return;
  const isData = lessons.every(({ input }) => jsonFields(input) !== null);
  // What a text says besides is a reason to look, or it is not: both are tried.
  for (const more of [true, false]) {
    const found = learn(lessons, { more });
    if ('learned' in found && found.learned.nothing === null)
      yield changeOf(name, found.learned, isData);
  }
}

// -- The search -----------------------------------------------------------------

/** What came in, each once, with the newest answer to it. */
function each(past: readonly PastAnswer[]): PastAnswer[] {
  const found = new Map<string, PastAnswer>();
  for (const one of [...past].sort((a, b) => a.at.localeCompare(b.at)))
    if (one.answer.trim() !== '') found.set(JSON.stringify(one.vars), one);
  return [...found.values()];
}

function ruleFor(
  name: string,
  taught: readonly PastAnswer[],
  task: string,
): DataChange | null {
  let tries = 0;
  for (const changes of [listChanges(name, taught, task), textChange(name, taught)])
    for (const change of changes) {
      if (++tries > MAX_TRIES) return null;
      if (taught.every((one) => tryOn(change, one).same)) return change;
    }
  return null;
}

/** An AI does something else now and then. One such answer hides no rule, and
 * it is shown among those that the rule does not give. */
function ruleWithoutOdd(
  name: string,
  taught: readonly PastAnswer[],
  task: string,
): { change: DataChange | null; odd: PastAnswer[] } {
  const change = ruleFor(name, taught, task);
  if (change !== null || taught.length < 4) return { change, odd: [] };
  for (const odd of taught) {
    const found = ruleFor(
      name,
      taught.filter((one) => one !== odd),
      task,
    );
    if (found !== null) return { change: found, odd: [odd] };
  }
  return { change: null, odd: [] };
}

/**
 * The rule that gives the answers of the AI, if there is one. It learns from
 * the older answers. The newer ones only test it, and one that it gets wrong
 * is learned from too and tests nothing any more.
 */
export function findRule(prompt: string, answers: readonly PastAnswer[]): LessAi {
  const past = each(answers);
  if (past.length < MIN_ANSWERS) return { none: 'few', answers: past.length };
  const none: LessAi = { none: 'noRule', answers: past.length };
  // The same answer to everything says nothing about how it comes.
  if (new Set(past.map(({ answer }) => answer.trim())).size < 2) return none;
  const task = prompt.toLowerCase();
  const share = ({ tried }: Proposal): number =>
    tried.filter((one) => one.same).length / tried.length;
  let best: Proposal | null = null;
  for (const name of referencedVariables(prompt)) {
    const count = Math.min(MAX_TAUGHT, Math.max(3, Math.floor(past.length / 2)));
    const taught = past.filter((one) => one.apart !== true).slice(0, count);
    let unseen = past.filter((one) => !taught.includes(one));
    for (let round = 0; round < MAX_ROUNDS && unseen.length >= MIN_TRIED; round++) {
      const { change, odd } = ruleWithoutOdd(name, taught, task);
      if (change === null) break;
      const tried = [...odd, ...unseen].map((one) => tryOn(change, one));
      const learnedFrom = taught.length - odd.length;
      const found: Proposal = { change, learnedFrom, tried };
      // A longer rule that only makes up for one odd answer is no better one.
      const longer = change.changes.length > (best?.change.changes.length ?? 0);
      if (
        best === null ||
        (share(found) > share(best) && !(share(best) >= GOOD && longer))
      )
        best = found;
      const wrong = unseen.find(
        (one, index) => one.apart !== true && tried[odd.length + index]?.same === false,
      );
      if (wrong === undefined) break;
      taught.push(wrong);
      unseen = unseen.filter((one) => one !== wrong);
    }
    if (best !== null && share(best) === 1) break;
  }
  return best === null || share(best) < GOOD ? none : { proposal: best };
}

// -- For the person ---------------------------------------------------------------

const TEST_WORDS: Record<DataTest, string> = {
  is: 'is',
  isNot: 'is not',
  contains: 'contains',
  notContains: 'does not contain',
  greater: 'is more than',
  less: 'is less than',
  atLeast: 'is at least',
  atMost: 'is at most',
  empty: 'is empty',
  notEmpty: 'is filled in',
};
function totalWords(what: Total, field: string | undefined): string {
  const of = field === undefined ? '' : quoted(field);
  switch (what) {
    case 'count':
      return 'Counts them.';
    case 'sum':
      return of === '' ? 'Takes the sum of the entries.' : `Takes the sum of ${of}.`;
    case 'average':
      return of === ''
        ? 'Takes the average of the entries.'
        : `Takes the average of ${of}.`;
    case 'smallest':
      return of === '' ? 'Takes the smallest entry.' : `Takes the smallest ${of}.`;
    case 'largest':
      return of === '' ? 'Takes the largest entry.' : `Takes the largest ${of}.`;
  }
}
const WRITE_WORDS: Record<WriteAs, string | null> = {
  auto: null,
  csv: 'Writes a table for Excel or Google Sheets.',
  table: 'Writes a table.',
  lines: 'Writes one line for each.',
};
const plainText = (text: string): string => text.replaceAll('\\{{', '{{');
/** A text for each entry, with the names of its values. */
const readableTemplate = (template: string): string =>
  plainText(
    template.replace(
      /(\\?)\{\{item(Index|\.([^{}]+))?\}\}/g,
      (all, sign: string, more: string | undefined, path: string | undefined) => {
        if (sign !== '') return all;
        if (more === 'Index') return '1';
        return path === undefined ? '[the entry]' : `[${path}]`;
      },
    ),
  );

/** Which one comes first, in the words for its kind of value. */
function direction(change: DataChange, place: number, sample?: PastAnswer): string {
  const op = change.changes[place];
  if (op?.op !== 'sort') return '';
  let values: string[] = [];
  try {
    const { text } = runDataChange(
      {
        ...change,
        changes: [
          ...change.changes.slice(0, place),
          { op: 'text', template: op.field ? `{{item.${op.field}}}` : '{{item}}' },
        ],
        write: 'auto',
      },
      sample?.vars ?? {},
    );
    values = text.split('\n').filter((value) => value !== '');
  } catch {
    // Then the words that fit every kind.
  }
  const down = op.descending === true;
  if (values.length > 0 && values.every((value) => numberOf(value) !== null))
    return down ? 'the largest first' : 'the smallest first';
  if (values.length > 0 && values.every((value) => /^\d{4}-\d\d-\d\d/.test(value)))
    return down ? 'the newest first' : 'the oldest first';
  return down ? 'from Z to A' : 'from A to Z';
}

/** What the rule does, one sentence for each part. With a past answer it says
 * more exactly what comes first. */
export function ruleSentences(change: DataChange, sample?: PastAnswer): string[] {
  // The three parts keep their order in every language.
  const fits = (name: string | undefined, test: string, value: string): string =>
    [
      name === undefined || name === '' ? t('the entry', []) : quoted(name),
      shown(test),
      value,
    ]
      .filter((part) => part !== '')
      .join(' ');
  const picks = change.changes.some(({ op }) => op === 'pick');
  const said = change.changes.flatMap((op, at): string[] => {
    switch (op.op) {
      case 'take':
        return [`Takes the list ${quoted(op.path)}.`];
      case 'keep':
        return [
          t('Keeps only the entries that fit: {0}.', [
            fits(
              op.field,
              TEST_WORDS[op.test],
              op.value === undefined ? '' : quoted(plainText(op.value)),
            ),
          ]),
        ];
      case 'unique':
        return [
          op.field === undefined
            ? 'Keeps each entry once.'
            : `Keeps one entry for each ${quoted(op.field)}.`,
        ];
      case 'sort':
        return [
          `Sorts them${op.field === undefined ? '' : ` by ${quoted(op.field)}`}, ${direction(change, at, sample)}.`,
        ];
      case 'first':
        return [
          op.count === 1
            ? 'Takes the first one.'
            : `Takes the first ${String(op.count)}.`,
        ];
      case 'fields':
        return [
          `Keeps the fields ${op.fields.map((one) => quoted(one.to ?? one.from)).join(', ')}.`,
        ];
      case 'total':
        return [totalWords(op.what, op.field)];
      case 'days':
        return [
          `Counts the days ${op.since === true ? 'since' : 'until'} ${quoted(op.field)}.`,
        ];
      case 'calc':
        return [`Works out ${quoted(op.to)}: ${op.left} ${op.how} ${op.right}.`];
      case 'match':
        return ['Finds the entry of another list that belongs to each one.'];
      case 'pick':
        return op.values.map(
          (one) => `Takes ${quoted(one.name)}: ${placeText(one.from)}.`,
        );
      case 'text':
        return [
          `Writes ${picks ? '' : 'for each one '}${quoted(readableTemplate(op.template))}`,
        ];
      case 'new':
      case 'check':
        return [];
    }
  });
  const writes = WRITE_WORDS[change.write ?? 'auto'];
  return writes === null ? said : [...said, writes];
}

/** What tests the answers of a step and would be gone without its AI. */
export function testedBy(node: WorkflowNode | undefined): LessAi | null {
  const { checks = [], secondOpinion } = node?.config ?? {};
  return checks.length > 0 || secondOpinion !== undefined
    ? { none: 'checked', checks: checks.length }
    : null;
}

/** The workflow with a step without AI in the place of this one. Its lines and
 * its name stay, so later steps use its result as before. */
export const withoutAi = (
  workflow: Workflow,
  stepId: string,
  change: DataChange,
): Workflow => ({
  ...workflow,
  nodes: workflow.nodes.map((node) => {
    if (node.id !== stepId || node.type !== 'agent') return node;
    const { maxVisits, unfinished } = node.config;
    return {
      ...node,
      type: 'data',
      config: {
        data: change,
        ...(maxVisits !== undefined && { maxVisits }),
        ...(unfinished !== undefined && { unfinished }),
      },
    };
  }),
});

export interface Saving {
  /** Answers in the last 30 days. */
  answers: number;
  /** The usual time of one answer. */
  eachMs: number;
  /** What those that say it are worth. */
  costUsd: number;
  unknownCosts: number;
}

export function savingOf(past: readonly PastAnswer[], now = Date.now()): Saving {
  const recent = past.filter((one) => now - Date.parse(one.at) <= 30 * 86_400_000);
  const used = recent.length > 0 ? recent : past;
  const times = used.map((one) => one.durationMs).sort((a, b) => a - b);
  return {
    answers: recent.length,
    eachMs: times[Math.floor(times.length / 2)] ?? 0,
    costUsd: recent.reduce((sum, one) => sum + (one.costUsd ?? 0), 0),
    unknownCosts: recent.filter((one) => one.costUsd === undefined).length,
  };
}
