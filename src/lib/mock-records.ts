/**
 * Records in a table for the preview without the desktop app. Twin of
 * `crates/core/src/engine/recording.rs` and `record_review.rs`, with a disk that
 * only exists in the browser.
 */

import { localDay } from './dashboard';
import { keepsRecords } from './file-step';
import {
  headOf,
  leaveOut,
  openTable,
  rowText,
  tableName,
  tableWith,
} from './record-table';
import {
  CURRENCY_LOST,
  cameFor,
  countsText,
  entriesOf,
  fieldNames,
  losesCurrency,
  openSheet,
  plainVat,
  readEntry,
  titleOf,
  whyItWaits,
  type Entry,
  type Judged,
  type RecordCounts,
  type RecordOutcome,
  type RecordWork,
  type Sheet,
  type Typed,
} from './records';
import type {
  RecordCheck,
  RecordDecided,
  RecordDecision,
  RecordDo,
  RecordEntry,
  RecordReview,
  RecordState,
  RecordsWaiting,
} from './record-review';
import { ofSupplier } from './supplier-columns';
import { columnKey } from './table-file';
import { textHash } from './text-hash';
import { alike, decimalText, readAmount, unmistaken, valueText } from './values';
import type { WorkflowNode } from './workflow';

/** The step that keeps the records. */
export interface MockKeeper {
  runId: string;
  workflowId: string;
  workflowName: string;
  nodeId: string;
  step: string;
}

export interface StoredRecord extends MockKeeper {
  id: number;
  place: string;
  settings: RecordWork;
  entry: Entry;
  digest: string;
  typed: Typed;
  state: RecordState;
  revision: number;
  createdAt: string;
  decidedAt: string;
}

/** What the preview needs from the computer. */
export interface MockTables {
  /** The text of a file, or `null` when there is none. */
  read: (place: string) => string | null;
  /** Write the table, and tell which rows are new in it. */
  write: (
    place: string,
    content: string,
    rows: { keeper: MockKeeper; title: string; line: string }[],
  ) => void;
}

/** What a table did not have at the time of an example (`Since`). */
export interface TableSince {
  at: string;
  /** The day that such a test takes for today. */
  day: string;
  /** The rows that came from this app since then. */
  rows: readonly string[];
}

type Fate = 'write' | 'there' | 'wait' | 'left';

const GONE = 'This entry is not there any more. Load the list again.';
const ALREADY: Record<RecordState, string> = {
  waiting: 'This entry changed since you opened it. Look at it again, then decide.',
  added: 'Somebody decided about this entry already: it is in the table.',
  same: 'Somebody decided about this entry already: it is in the table.',
  replaced: 'Somebody decided about this entry already: it replaced the old row.',
  kept: 'Somebody decided about this entry already: the old row stays.',
  skipped: 'Somebody decided about this entry already: it was left out.',
};

const today = (): string => localDay(Date.now());

/** The same for an entry that comes again (`digest_of`). */
function digestOf(work: RecordWork, entry: Entry): string {
  const parts = work.fields.flatMap((field) => {
    const key = columnKey(field.name);
    const isVat = field.type === 'text' && ofSupplier(field.name) === 'vat';
    return entry
      .filter((part) => columnKey(part.name) === key && part.text.trim() !== '')
      .map((part) => {
        // `1.250` is another question as a number than as a text.
        const isOpen = part.number === true && 'unclear' in readAmount(part.text);
        const vat = isVat ? plainVat(part.text) : '';
        return [key, vat === '' ? alike(part.text) : vat, ...(isOpen ? ['number'] : [])];
      });
  });
  return textHash(
    JSON.stringify(parts.length > 0 ? parts : entry.map((part) => part.text)),
  );
}

interface Looked {
  sheet: Sheet;
  judged: Judged[];
  typed: Typed[];
  fates: Fate[];
  entries: Entry[];
  work: RecordWork;
}

const rowsOf = ({ sheet, judged, fates }: Looked): string[] =>
  judged.flatMap((one, at) => (fates[at] === 'write' ? [sheet.newLine(one.values)] : []));

function countsOf({ fates }: Looked): RecordCounts {
  const count = (fate: Fate): number => fates.filter((one) => one === fate).length;
  return {
    added: count('write'),
    alreadyThere: count('there'),
    toReview: count('wait'),
    decidedBefore: count('left'),
  };
}

/** The values of the new rows, and then of the entries that wait (`stores`). */
function storesOf({ sheet, judged, fates, entries }: Looked): string {
  const words = (fate: Fate): string[] =>
    judged.flatMap((one, at) =>
      fates[at] === fate ? [sheet.inWords(entries[at] ?? [], one.values)] : [],
    );
  return [...words('write'), ...words('wait')].join('\n');
}

/** What the app and later steps know about the entries of a step (`about`). `stores`:
 * the values, to compare them with those of a test on past work. */
export const keptAbout = (
  counts: RecordCounts,
  place: string,
  stores = '',
): RecordCounts & { summary: string; place: string; stores?: string } => ({
  ...counts,
  summary: countsText(counts),
  place,
  ...(stores !== '' && { stores }),
});

/** What became of the entries, in words and with their values (`did`). */
export const recordsDid = (kept: Record<string, unknown>): string =>
  [kept.summary, kept.stores]
    .filter((part): part is string => typeof part === 'string' && part !== '')
    .join('\n\n');

/** The same for a sample result in a dry run (`note_sample`). */
export function sampleKept(
  node: WorkflowNode,
  stdout: string,
): { recordsKept?: ReturnType<typeof keptAbout> } {
  if (!keepsRecords(node)) return {};
  let sample: unknown = null;
  try {
    sample = JSON.parse(stdout);
  } catch {
    // Another sample has no numbers.
  }
  const number = (name: string): number => {
    const value: unknown =
      typeof sample === 'object' && sample !== null
        ? (sample as Record<string, unknown>)[name]
        : undefined;
    return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : 0;
  };
  const counts = {
    added: number('added'),
    alreadyThere: number('alreadyThere'),
    toReview: number('toReview'),
    decidedBefore: number('decidedBefore'),
  };
  return { recordsKept: keptAbout(counts, '') };
}

/** What a rehearsal and an exact approval show (`Preview`). */
export interface RecordPreview {
  does: string;
  content: string;
  notes: string[];
  revision: string;
  counts: RecordCounts;
  stores: string;
}

function whyChanged(now: RecordEntry): string {
  const what: Record<RecordOutcome, string> = {
    ready: 'The table does not have this record any more.',
    unusual: 'The table does not have this record any more.',
    duplicate: 'The table has this record with the same values now.',
    revised: 'The table has this record with other values now.',
    incomplete: 'A value is still missing or unclear.',
    unclear: 'A value is still missing or unclear.',
  };
  return `${what[now.outcome]} Nothing was written for it. Look at it again, then decide.`;
}

/** An entry beside the table (`entered`). */
function entered(
  work: RecordWork,
  sheet: Sheet,
  one: StoredRecord,
  typed: Typed,
  judged: Judged,
): RecordEntry {
  const { outcome, rows, values } = judged;
  const isWhole = outcome !== 'unclear' && outcome !== 'incomplete';
  const [oneRow] = rows.length === 1 ? rows : [];
  const last = rows.at(-1);
  const oldRow = last === undefined ? undefined : rowText(sheet.table, last);
  let newRow: string | undefined;
  if (outcome === 'ready' || outcome === 'unusual') newRow = sheet.newLine(values);
  else if (outcome === 'revised' && oneRow !== undefined)
    newRow = sheet.changedLine(oneRow, values);
  const can: RecordDo[] = [];
  if (isWhole && judged.twin === null) {
    if (outcome === 'ready' || outcome === 'unusual') can.push('add');
    if (outcome === 'revised' && oneRow !== undefined) can.push('replace');
    if (outcome === 'revised' || outcome === 'duplicate') can.push('keep');
  }
  if (!can.includes('keep')) can.push('skip');
  const problems = [...judged.problems];
  if (outcome === 'revised' && rows.length > 1)
    problems.push({
      field: '',
      what: 'revised',
      why: `The table has this record in ${String(rows.length)} rows, so nobody can tell which one is replaced. Correct the table by hand.`,
    });
  const words = one.entry.map((part) => part.text.trim()).filter((text) => text !== '');
  const title =
    titleOf(work, values) ||
    Array.from(words.slice(0, 2).join(' · ')).slice(0, 80).join('');
  return {
    ...about(one),
    title,
    outcome,
    values: work.fields.map((field, at) => {
      const name = field.name.trim();
      const value = values[at] ?? null;
      const isTyped = Object.hasOwn(typed, name);
      const raw = isTyped ? (typed[name] ?? '') : cameFor(one.entry, name);
      return {
        field: name,
        type: field.type,
        text: value === null ? raw : valueText(value),
        clear: value !== null,
        ...(isTyped && { typed: true }),
      };
    }),
    problems,
    differences: judged.differences,
    ...(oldRow !== undefined && { oldRow }),
    ...(newRow !== undefined && { newRow }),
    can,
    seen: textHash(JSON.stringify([outcome, oldRow ?? '', newRow ?? ''])),
  };
}

const about = (
  one: StoredRecord,
): Pick<
  RecordEntry,
  | 'id'
  | 'revision'
  | 'runId'
  | 'workflowId'
  | 'workflowName'
  | 'nodeId'
  | 'step'
  | 'createdAt'
  | 'came'
> => ({
  id: one.id,
  revision: one.revision,
  runId: one.runId,
  workflowId: one.workflowId,
  workflowName: one.workflowName,
  nodeId: one.nodeId,
  step: one.step,
  createdAt: one.createdAt,
  came: one.entry,
});

/** An entry whose table cannot be read now: it can only be left out. */
function unread(one: StoredRecord): RecordEntry {
  const said = readEntry(one.settings, one.entry, one.typed, today());
  return {
    ...about(one),
    title: titleOf(one.settings, said.values),
    outcome: said.problems[0]?.what ?? 'unclear',
    values: one.settings.fields.map((field, at) => {
      const value = said.values[at] ?? null;
      const name = field.name.trim();
      return {
        field: name,
        type: field.type,
        text: value === null ? '' : valueText(value),
        clear: value !== null,
        ...(Object.hasOwn(one.typed, name) && { typed: true }),
      };
    }),
    problems: said.problems,
    differences: [],
    can: ['skip'],
    seen: '',
  };
}

const errorText = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/** The entries with the same settings are judged together. Each step of a run writes its
 * own rows (`apart`), so that taking back one run leaves those of the others. */
function groupsOf(rows: readonly StoredRecord[], apart = false): StoredRecord[][] {
  const groups = new Map<string, StoredRecord[]>();
  for (const one of rows) {
    const { settings, runId, nodeId } = one;
    const key = JSON.stringify(apart ? [settings, runId, nodeId] : settings);
    groups.set(key, [...(groups.get(key) ?? []), one]);
  }
  return [...groups.values()];
}

interface Rows {
  head: string;
  add: string[];
  /** Those that the table has already. */
  there: string[];
}

export class MockRecords {
  rows: StoredRecord[] = [];

  constructor(private readonly tables: MockTables) {}

  /** The table as it was then, or `null` when nobody can tell any more. */
  private tableOf(place: string, work: RecordWork, since: TableSince): string | null {
    const replaced = this.rows.some(
      (one) =>
        one.place === place && one.state === 'replaced' && one.decidedAt >= since.at,
    );
    if (replaced) return null;
    const table = openTable(place, this.tables.read(place), fieldNames(work));
    return leaveOut(table, since.rows);
  }

  /** Whether a test on past work can tell what the table held then (`knows_table`). */
  knows(place: string, work: RecordWork, since: TableSince): boolean {
    try {
      return this.tableOf(place, work, since) !== null;
    } catch {
      // What is wrong with the table itself is said when it is read.
      return true;
    }
  }

  private look(
    place: string,
    work: RecordWork,
    text: string,
    since?: TableSince,
  ): Looked {
    const entries = entriesOf(work, text);
    const now = this.tables.read(place);
    const content =
      since === undefined || now === null ? now : this.tableOf(place, work, since);
    const sheet = openSheet(place, content, work);
    const before = entries.map((entry) => {
      const digest = digestOf(work, entry);
      const found = this.rows
        .filter((one) => one.place === place && one.digest === digest)
        .filter((one) => since === undefined || one.createdAt < since.at)
        .at(-1);
      const isLater = found !== undefined && since !== undefined;
      return isLater && found.decidedAt >= since.at
        ? { ...found, state: 'waiting' as const }
        : found;
    });
    const typed = before.map((one) =>
      one !== undefined && ['added', 'same', 'replaced'].includes(one.state)
        ? one.typed
        : {},
    );
    const judged = sheet.judge(
      entries.map((entry, at) => ({ entry, typed: typed[at] ?? {} })),
      since?.day ?? today(),
    );
    const waits = new Set<string>();
    const fates: Fate[] = [];
    judged.forEach((one, at) => {
      const state = before[at]?.state;
      const isTyped = Object.keys(typed[at] ?? {}).length > 0;
      const digest = digestOf(work, entries[at] ?? []);
      if (
        one.outcome === 'duplicate' &&
        (one.twin === null || fates[one.twin] === 'write')
      )
        fates.push('there');
      else if (state === 'skipped' || (one.outcome === 'revised' && state === 'kept'))
        fates.push('left');
      else if (one.outcome === 'ready' && work.ask !== true && !isTyped)
        fates.push('write');
      else if (waits.has(digest)) fates.push('there');
      else {
        waits.add(digest);
        fates.push('wait');
      }
    });
    return { sheet, judged, typed, fates, entries, work };
  }

  /** The rows that a step is for, for a comparison with those of the person
   * (`recording::wanted`). */
  rowsFor(place: string, work: RecordWork, text: string): Rows {
    const { sheet, judged, fates } = this.look(place, work, text);
    const lines = (all: readonly Fate[]): string[] =>
      judged.flatMap((one, at) => {
        const fate = fates[at];
        const its = one.twin === null && fate !== undefined && all.includes(fate);
        return its ? [sheet.newLine(one.values)] : [];
      });
    return {
      head: headOf(sheet.table),
      add: lines(['write', 'wait']),
      there: lines(['there']),
    };
  }

  preview(
    place: string,
    work: RecordWork,
    text: string,
    since?: TableSince,
  ): RecordPreview {
    const looked = this.look(place, work, text, since);
    const rows = rowsOf(looked);
    const counts = countsOf(looked);
    const { table } = looked.sheet;
    const others = { ...counts, added: 0 };
    return {
      does:
        rows.length === 0
          ? 'Add no row to'
          : rows.length === 1
            ? 'Add 1 row to'
            : `Add ${String(rows.length)} rows to`,
      content: rows.length === 0 ? '' : [headOf(table), ...rows].join('\n'),
      notes: [
        ...(table.exists
          ? []
          : ['The table is not there yet. The step makes it with these columns.']),
        ...(Object.values(others).some((count) => count > 0)
          ? [`Not added: ${countsText(others)}`]
          : []),
      ],
      revision: textHash(JSON.stringify(rows)),
      counts,
      stores: storesOf(looked),
    };
  }

  /** Write the new entries, and let a person look at the others (`keep`). */
  keep(
    keeper: MockKeeper,
    place: string,
    work: RecordWork,
    text: string,
    approved?: string,
  ): {
    text: string;
    note: string;
    counts: RecordCounts;
    stores: string;
    /** The title of the notice, when somebody has to look. */
    notice: string | null;
  } {
    const looked = this.look(place, work, text);
    const { sheet, judged, fates, entries, typed } = looked;
    const name = tableName(place);
    const rows = rowsOf(looked);
    if (approved !== undefined && approved !== textHash(JSON.stringify(rows)))
      throw new Error(
        `“${name}” was changed since your yes, so nothing was written. Go on with the run to look at the rows again.`,
      );
    if (rows.length > 0)
      this.tables.write(
        place,
        tableWith(sheet.table, rows),
        judged.flatMap(({ values }, at) =>
          fates[at] === 'write'
            ? [{ keeper, title: titleOf(work, values), line: sheet.newLine(values) }]
            : [],
        ),
      );
    let fresh = 0;
    fates.forEach((fate, at) => {
      const entry = entries[at];
      if (fate !== 'wait' || entry === undefined) return;
      const digest = digestOf(work, entry);
      const waits = this.rows.some(
        (one) => one.place === place && one.digest === digest && one.state === 'waiting',
      );
      if (waits) return;
      fresh++;
      this.rows.push({
        ...keeper,
        id: Math.max(0, ...this.rows.map((one) => one.id)) + 1,
        place,
        settings: structuredClone(work),
        entry,
        digest,
        typed: typed[at] ?? {},
        state: 'waiting',
        revision: 1,
        createdAt: new Date().toISOString(),
        decidedAt: '',
      });
    });
    const counts = countsOf(looked);
    return {
      text: this.result(looked, name, counts),
      note: losesCurrency(work, entries) ? CURRENCY_LOST : '',
      counts,
      stores: storesOf(looked),
      notice:
        fresh === 0
          ? null
          : fresh === 1
            ? `1 entry for “${name}” needs a look`
            : `${String(fresh)} entries for “${name}” need a look`,
    };
  }

  private result(looked: Looked, name: string, counts: RecordCounts): string {
    const names = fieldNames(looked.work);
    const values = (one: Judged, at: number): Record<string, string | null> =>
      Object.fromEntries(
        names.map((field, column) => {
          const value = one.values[column] ?? null;
          const came = cameFor(looked.entries[at] ?? [], field);
          if (value === null) return [field, came || null];
          return [
            field,
            value.kind === 'amount'
              ? decimalText(unmistaken(value.number))
              : valueText(value),
          ];
        }),
      );
    const all = looked.judged.map((one, at) => ({ one, at, fate: looked.fates[at] }));
    return JSON.stringify(
      {
        summary: countsText(counts),
        table: name,
        added: counts.added,
        alreadyThere: counts.alreadyThere,
        toReview: counts.toReview,
        decidedBefore: counts.decidedBefore,
        records: all
          .filter(({ fate }) => fate === 'write')
          .map(({ one, at }) => values(one, at)),
        review: all
          .filter(({ fate }) => fate === 'wait')
          .map(({ one, at }) => ({ values: values(one, at), why: whyItWaits(one) })),
      },
      null,
      2,
    );
  }

  waiting(): RecordsWaiting[] {
    const found = new Map<string, StoredRecord[]>();
    for (const one of this.rows)
      if (one.state === 'waiting')
        found.set(one.place, [...(found.get(one.place) ?? []), one]);
    return [...found.entries()]
      .sort(([, a], [, b]) => (b.at(-1)?.id ?? 0) - (a.at(-1)?.id ?? 0))
      .map(([place, rows]) => ({
        place,
        name: tableName(place),
        workflowName: rows.at(-1)?.workflowName ?? '',
        count: rows.length,
        since: rows[0]?.createdAt ?? '',
      }));
  }

  /** The tables with entries of one workflow that wait, and how many. */
  unclearOf(workflowId: string): [string, number][] {
    const found = new Map<string, number>();
    for (const one of this.rows)
      if (one.state === 'waiting' && one.workflowId === workflowId)
        found.set(one.place, (found.get(one.place) ?? 0) + 1);
    return [...found].sort(([a], [b]) => (a < b ? -1 : 1));
  }

  review(place: string): RecordReview {
    const here = this.rows.filter((one) => one.place === place);
    const rows = here.filter((one) => one.state === 'waiting');
    const settled = here
      .filter((one) => one.state !== 'waiting')
      .sort((a, b) => b.decidedAt.localeCompare(a.decidedAt) || b.id - a.id);
    const newest = rows.at(-1) ?? settled[0];
    if (newest === undefined) throw new Error('No step kept records in this table yet.');
    const all: RecordReview = {
      place,
      name: tableName(place),
      fields: newest.settings.fields,
      head: '',
      rows: 0,
      openElsewhere: false,
      waiting: rows.length,
      entries: [],
      settled: settled.slice(0, 50).map((one) => ({
        id: one.id,
        revision: one.revision,
        title: titleOf(
          one.settings,
          readEntry(one.settings, one.entry, one.typed, today()).values,
        ),
        state: one.state,
        decidedAt: one.decidedAt,
        runId: one.runId,
      })),
    };
    for (const group of groupsOf(rows)) {
      const [{ settings } = newest] = group;
      try {
        const sheet = openSheet(place, this.tables.read(place), settings);
        all.head = headOf(sheet.table);
        all.rows = sheet.table.rows.length;
        const judged = sheet.judge(group, today());
        group.forEach((one, at) => {
          const found = judged[at];
          if (found === undefined) return;
          const twin = found.twin === null ? undefined : group[found.twin]?.id;
          all.entries.push({
            ...entered(settings, sheet, one, one.typed, found),
            ...(twin !== undefined && { twin }),
          });
        });
      } catch (error) {
        all.problem ??= errorText(error);
        all.entries.push(...group.map(unread));
      }
    }
    all.entries.sort((a, b) => a.id - b.id);
    all.entries = all.entries.slice(0, 500);
    return all;
  }

  check(id: number, values: Typed): RecordCheck {
    const one = this.rows.find((row) => row.id === id);
    if (one === undefined) throw new Error(GONE);
    if (one.state !== 'waiting') throw new Error(ALREADY[one.state]);
    const { settings, place } = one;
    const sheet = openSheet(place, this.tables.read(place), settings);
    const same = this.rows.filter(
      (row) =>
        row.place === place &&
        row.state === 'waiting' &&
        JSON.stringify(row.settings) === JSON.stringify(settings),
    );
    const before = sheet.judge(same, today());
    const others = same.filter((row) => row.id !== id);
    const typed = { ...one.typed, ...values };
    const [judged, ...after] = sheet.judge(
      [{ entry: one.entry, typed, accepted: true }, ...others],
      today(),
    );
    if (judged === undefined) throw new Error(GONE);
    const entry = entered(settings, sheet, one, typed, judged);
    if (!entry.can.includes('add') && !entry.can.includes('replace'))
      entry.can.push('save');
    return {
      entry,
      others: others.flatMap((other, at) => {
        const now = after[at];
        const was = before[same.indexOf(other)]?.outcome;
        if (now === undefined || was === undefined || was === now.outcome) return [];
        const { title } = entered(settings, sheet, other, other.typed, now);
        return [{ id: other.id, title, before: was, after: now.outcome }];
      }),
    };
  }

  private settle(one: StoredRecord, state: RecordState, typed: Typed): void {
    one.state = state;
    one.typed = typed;
    one.revision++;
    one.decidedAt = state === 'waiting' ? '' : new Date().toISOString();
  }

  decide(decisions: readonly RecordDecision[]): RecordDecided[] {
    const problems = new Map<number, string>();
    const open: { one: StoredRecord; decision: RecordDecision }[] = [];
    for (const decision of decisions) {
      const one = this.rows.find((row) => row.id === decision.id);
      if (one === undefined) {
        problems.set(decision.id, GONE);
        continue;
      }
      if (open.some((other) => other.one === one)) continue;
      const again = decision.do === 'reopen' && ['skipped', 'kept'].includes(one.state);
      if (one.revision !== decision.revision || (one.state !== 'waiting' && !again))
        problems.set(one.id, ALREADY[one.state]);
      else if (decision.do === 'skip') this.settle(one, 'skipped', one.typed);
      else if (decision.do === 'reopen') this.settle(one, 'waiting', one.typed);
      else open.push({ one, decision });
    }
    for (const group of groupsOf(
      open.map(({ one }) => one),
      true,
    ))
      for (const place of new Set(group.map((one) => one.place))) {
        const here = open.filter(({ one }) => one.place === place && group.includes(one));
        try {
          this.writeGroup(place, here, problems);
        } catch (error) {
          for (const { one } of here) problems.set(one.id, errorText(error));
        }
      }
    return decisions.map(({ id }) => {
      const problem = problems.get(id);
      return { id, ...(problem !== undefined && { problem }) };
    });
  }

  private writeGroup(
    place: string,
    group: readonly { one: StoredRecord; decision: RecordDecision }[],
    problems: Map<number, string>,
  ): void {
    const [first] = group;
    if (first === undefined) return;
    const work = first.one.settings;
    const sheet = openSheet(place, this.tables.read(place), work);
    const writes: {
      one: StoredRecord;
      typed: Typed;
      state: RecordState;
      row: number | undefined;
      line: string;
      title: string;
    }[] = [];
    const settles: [StoredRecord, RecordState, Typed][] = [];
    for (const { one, decision } of group) {
      const typed = { ...one.typed, ...decision.values };
      const judged = sheet
        .judge(
          [
            ...writes.map((write) => ({
              entry: write.one.entry,
              typed: write.typed,
              accepted: true,
            })),
            { entry: one.entry, typed, accepted: true },
          ],
          today(),
        )
        .at(-1);
      if (judged === undefined) continue;
      const now = entered(work, sheet, one, typed, judged);
      if (decision.do === 'save') settles.push([one, 'waiting', typed]);
      else if (decision.do === 'keep' && now.can.includes('keep'))
        settles.push([one, 'kept', typed]);
      else if (
        (decision.do === 'add' || decision.do === 'replace') &&
        now.can.includes(decision.do) &&
        now.seen === decision.seen
      )
        writes.push({
          one,
          typed,
          state: decision.do === 'add' ? 'added' : 'replaced',
          row: decision.do === 'add' ? undefined : judged.rows[0],
          line: now.newRow ?? '',
          title: now.title,
        });
      else problems.set(one.id, whyChanged(now));
    }
    if (writes.length > 0) {
      const added = writes.flatMap(({ row, line }) => (row === undefined ? [line] : []));
      const changed = new Map<number, string>();
      for (const { row, line } of writes) if (row !== undefined) changed.set(row, line);
      this.tables.write(
        place,
        tableWith(sheet.table, added, changed),
        writes.map(({ one, title, line }) => ({ keeper: one, title, line })),
      );
    }
    for (const { one, state, typed } of writes) this.settle(one, state, typed);
    for (const [one, state, typed] of settles) this.settle(one, state, typed);
  }
}
