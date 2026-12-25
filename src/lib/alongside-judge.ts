/**
 * What was suggested beside what the person did. Twin of
 * `crates/core/src/alongside/compare.rs`; `src/test/alongside.json` holds both
 * to it.
 *
 * Two things are the same only when that can be seen: the same words in the
 * same kind of place. Whatever cannot be compared is called unclear, with the
 * reason, and never the same.
 */
import type {
  ActKind,
  AlongsideItem,
  Compare,
  Deed,
  DeedKind,
  Did,
  Judged,
  Observation,
  Suggested,
  Verdict,
} from './alongside';
import { cellSign, cellsOf, hasContent } from './data-change';
import type { Act, Change, Outcome } from './examples';
import { columnKey, csvLine } from './table-file';
import { textChanges } from './text-changes';
import { alike, compareDecimals, readAmount, readDate } from './values';

const HOUR = 3_600_000;

export const NOTHING_BOTH = 'Nothing was suggested, and you did nothing.';
const BY_TIME = 'Nothing of yours was found in the time that you set.';
const LOOSE = 'Something new is there that belongs to no item yet. Was it for this one?';
const SEVERAL = 'More than one thing that you did could belong to this item.';
const ONE_MAY = 'This could be what you did for this item, but it is not certain.';
const UNSEEN = 'Nobody can see here whether you did this too:';
const SAID_OTHER = 'You said that you did it differently.';

export const seesNothing = (compare: Compare): boolean =>
  compare.sent === undefined &&
  compare.folder === undefined &&
  compare.table === undefined;

/** Whether what the person does instead of such a step can be seen. */
export function sees(compare: Compare, kind: ActKind): boolean {
  if (kind === 'mail') return compare.sent !== undefined;
  if (kind === 'file') return compare.folder !== undefined;
  return kind === 'row' && compare.table !== undefined;
}

const judged = (
  verdict: Verdict,
  why = '',
  changes: Change[] = [],
  until?: number,
): Judged => ({
  verdict,
  ...(why !== '' && { why }),
  ...(changes.length > 0 && { changes }),
  ...(until !== undefined && { until: new Date(until).toISOString() }),
});

const until = (item: AlongsideItem, seen: Observation): number =>
  Date.parse(item.at) + seen.plan.waitHours * HOUR;

const lookedAfter = (seen: Observation, at: number): boolean =>
  seen.comparedAt !== undefined && Date.parse(seen.comparedAt) >= at;

/** What becomes of an item at this moment. */
export function judge(item: AlongsideItem, seen: Observation, now: number): Judged {
  if (item.state === 'failed') return judged('unclear', item.problem);
  const { suggestion, did } = item;
  if (item.state !== 'ready' || suggestion === undefined) return judged('preparing');
  const nothing =
    suggestion.acts.length === 0 && (suggestion.untested ?? []).length === 0;
  if (did === undefined) return undone(item, seen, nothing, now);
  if (did.same === true) return judged('same');
  if (nothing)
    return did.deeds.length === 0
      ? judged('same', NOTHING_BOTH)
      : judged('omission', '', did.deeds.map(onlyDone));
  return did.deeds.length === 0 ? judged('falseAlarm') : both(item, did, seen, now);
}

/** Nobody knows yet what the person did. */
function undone(
  item: AlongsideItem,
  seen: Observation,
  nothing: boolean,
  now: number,
): Judged {
  const may = item.may ?? [];
  if (may.length > 0) return judged('asks', may.length === 1 ? ONE_MAY : SEVERAL);
  const { compare } = seen.plan;
  const end = until(item, seen);
  const waits = judged('waiting', '', [], end);
  // What the person does elsewhere, nobody sees. It must not count as nothing.
  const { acts = [], untested = [] } = item.suggestion ?? {};
  const allSeen = nothing
    ? seen.acts.every((kind) => sees(compare, kind))
    : acts.every(({ kind }) => sees(compare, kind)) && untested.length === 0;
  if (seesNothing(compare) || !allSeen)
    return now < end && !seesNothing(compare) ? waits : judged('open');
  // A look after that time has to say so.
  if (now < end || !lookedAfter(seen, end)) return waits;
  const loose = (seen.loose ?? []).some(
    (deed) =>
      Date.parse(deed.at) >= Date.parse(item.at) && !(item.not ?? []).includes(deed.id),
  );
  if (loose) return judged('asks', LOOSE);
  return nothing ? judged('same', NOTHING_BOTH) : judged('falseAlarm', BY_TIME);
}

const words = (text: string, otherwise: string): string =>
  text.trim() === '' ? otherwise : text;

const onlyDone = (deed: Deed): Change => ({
  part: 'action',
  name: deed.what,
  then: words(deed.text, deed.what),
});

const onlySuggested = (act: Suggested): Change => ({
  part: 'action',
  name: act.what,
  now: words(act.text, act.what),
});

/** The last one with the most: `max_by_key` of Rust. */
function most<T>(all: readonly T[], count: (one: T) => number): T | undefined {
  let best: { one: T; many: number } | undefined;
  for (const one of all) {
    const many = count(one);
    if (best === undefined || many >= best.many) best = { one, many };
  }
  return best?.one;
}

function both(item: AlongsideItem, did: Did, seen: Observation, now: number): Judged {
  const { acts = [], untested = [] } = item.suggestion ?? {};
  const told = did.deeds.find(({ kind }) => kind === 'told');
  if (told !== undefined) {
    // They said that it is another one, whatever the words are.
    const near = most(
      acts.filter(({ text }) => text.trim() !== ''),
      ({ text }) => shared(text, told.text),
    );
    const changes =
      told.text.trim() === ''
        ? []
        : near === undefined
          ? [onlyDone(told)]
          : textChanges('action', '', told.text, near.text);
    return judged('different', SAID_OTHER, changes);
  }
  const changes: Change[] = [];
  const unclear: string[] = [];
  const left = joined(did.deeds);
  const end = until(item, seen);
  const over = now >= end && lookedAfter(seen, end);
  let [waits, elsewhere] = [false, false];
  for (const act of acts) {
    // A file is first of all the one with the same name.
    const named = left.findIndex(
      (deed) =>
        fits(act.kind, deed.kind) && nameIn(deed.place ?? '') === nameIn(act.place ?? ''),
    );
    const at = named >= 0 ? named : left.findIndex((deed) => fits(act.kind, deed.kind));
    const deed = at < 0 ? undefined : left.splice(at, 1)[0];
    if (deed === undefined) {
      if (!sees(seen.plan.compare, act.kind)) {
        unclear.push(`${UNSEEN} ${act.what}`);
        elsewhere ||= act.kind === 'other';
      } else if (over) changes.push(onlySuggested(act));
      else waits = true;
    } else if (deed.kind === 'row') changes.push(...rows(act, deed));
    else if (deed.kind === 'file') changes.push(...file(act, deed, unclear));
    else changes.push(...mail(act, deed, unclear));
  }
  // A program or a web request can be the way in which it does this.
  if (elsewhere) unclear.push(...left.map(({ what }) => what));
  else changes.push(...left.map(onlyDone));
  unclear.push(...untested.map(({ step, why }) => `“${step}”: ${why}`));
  // The rest may still come.
  if (waits && changes.length === 0) return judged('waiting', '', [], end);
  const verdict =
    changes.length > 0 ? 'different' : unclear.length > 0 ? 'unclear' : 'same';
  return judged(verdict, unclear.join('\n'), changes);
}

/** Rows of one table are one thing, however many there are. */
function joined(deeds: readonly Deed[]): Deed[] {
  const all: Deed[] = [];
  const split = (deed: Deed): [string, string] | null => {
    const at = deed.kind === 'row' ? deed.text.indexOf('\n') : -1;
    return at < 0 ? null : [deed.text.slice(0, at), deed.text.slice(at + 1)];
  };
  for (const deed of deeds) {
    const parts = split(deed);
    const same =
      parts === null ? undefined : all.find((one) => split(one)?.[0] === parts[0]);
    if (parts === null || same === undefined) all.push({ ...deed });
    else same.text = `${same.text}\n${parts[1]}`;
  }
  return all;
}

function fits(act: ActKind, deed: DeedKind): boolean {
  if (deed === 'mail') return !['file', 'row', 'other'].includes(act);
  if (deed === 'file') return act === 'file' || act === 'result';
  return deed === 'told' || act === 'row';
}

const wordsOf = (text: string): string[] =>
  text.split(/\s+/).filter((word) => word !== '');

/** How many words both have, to find the text that is meant. */
function shared(one: string, other: string): number {
  const known = new Set(wordsOf(other).map((word) => word.toLowerCase()));
  return wordsOf(one).filter((word) => known.has(word.toLowerCase())).length;
}

export const nameIn = (path: string): string => path.split(/[/\\]/).at(-1) ?? path;

// -- Mails ---------------------------------------------------------------------

/** The lines with which mail programs begin what was written before. */
const EARLIER = [
  '-----original message-----',
  '-----ursprüngliche nachricht-----',
  "-----message d'origine-----",
  '-----oorspronkelijk bericht-----',
  '-----mensaje original-----',
  '________________________________',
];
/** `From: Ada`, and what follows it in such a block. */
const FROM = ['from:', 'von:', 'de:', 'de :', 'van:'];
const SENT = [
  'sent:',
  'date:',
  'gesendet:',
  'datum:',
  'envoyé:',
  'envoyé :',
  'date :',
  'verzonden:',
  'enviado:',
  'enviado el:',
  'fecha:',
];
/** `On 3 March at 10:00, Ada wrote:`. Dutch puts the name after the word. */
const WROTE = [' wrote', ' schrieb', ' a écrit', ' schreef', ' escribió', ' geschreven'];
const WROTE_AT = ['on ', 'am ', 'le ', 'op ', 'el '];

/** What the person wrote themselves, without the mail that they answer and
 * without their signature. */
export function ownWords(text: string): string {
  const lines = text.split(/\r?\n/);
  const low = lines.map((line) => line.trim().toLowerCase().replaceAll('’', "'"));
  const begins = (line: string, all: string[]): boolean =>
    all.some((one) => line.startsWith(one));
  const wrote = (line: string): boolean =>
    begins(line, WROTE_AT) &&
    line.endsWith(':') &&
    /[0-9]/.test(line) &&
    WROTE.some((one) => line.includes(one));
  const cut = low.findIndex((line, at) => {
    // Mail programs break a long line.
    const head =
      begins(line, FROM) && low.slice(at + 1, at + 4).some((one) => begins(one, SENT));
    return (
      lines[at]?.trimEnd() === '--' ||
      EARLIER.includes(line) ||
      head ||
      wrote(line) ||
      wrote(`${line} ${low[at + 1] ?? ''}`)
    );
  });
  return lines
    .slice(0, cut < 0 ? lines.length : cut)
    .filter((line) => !line.trimStart().startsWith('>'))
    .join('\n')
    .trim();
}

/** Without line breaks and spaces, which mail programs set as they like. */
const flat = (text: string): string => wordsOf(text).join(' ');
export const sameWords = (one: string, other: string): boolean =>
  flat(one) === flat(other);

/** The values of a call, such as `body: Dear Ada, …`. */
function valuesOf(text: string): string[] {
  const values: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    const [, value] = /^[\p{Alphabetic}\p{N}_-]+: (.*)$/u.exec(line) ?? [];
    if (value !== undefined || values.length === 0) values.push(value ?? line);
    else values.push(`${values.pop() ?? ''}\n${line}`);
  }
  return values;
}

const addressesIn = (text: string): string[] =>
  text
    .split(/[\s,;:<>()[\]"']/)
    .map((one) => one.replace(/^\.+|\.+$/g, ''))
    .filter((one) => /^[^@]+@./.test(one));

function mail(act: Suggested, deed: Deed, unclear: string[]): Change[] {
  const theirs = ownWords(deed.text);
  let [suggested, to] = [act.text, act.place ?? ''];
  if (act.kind === 'app') {
    // Which of the values is the text, only the words can say.
    const values = valuesOf(act.text);
    const size = (value: string): number => new TextEncoder().encode(value).length;
    const at = most([...values.keys()], (one) => {
      const value = values[one] ?? '';
      return shared(value, theirs) * 1e7 + size(value);
    });
    suggested = values.splice(at ?? 0, 1)[0] ?? '';
    to = values.flatMap(addressesIn).join(', ');
  }
  const unread = deed.unread ?? '';
  if (unread !== '') unclear.push(unread);
  const changes =
    unread !== '' || sameWords(theirs, suggested)
      ? []
      : textChanges('action', '', theirs, suggested);
  // Where it is known, a mail to somebody else is another act.
  const wanted = addressesIn(to).map((one) => one.toLowerCase());
  const reached = addressesIn(deed.place ?? '').map((one) => one.toLowerCase());
  const same = wanted.some((one) => reached.includes(one));
  if (wanted.length > 0 && reached.length > 0 && !same)
    changes.push({ part: 'action', name: 'To', then: deed.place ?? '', now: to });
  return changes;
}

// -- Files ---------------------------------------------------------------------

function file(act: Suggested, deed: Deed, unclear: string[]): Change[] {
  const changes: Change[] = [];
  const [theirs, suggested] = [nameIn(deed.place ?? ''), nameIn(act.place ?? '')];
  if (act.adds !== true && suggested !== '' && theirs !== suggested)
    changes.push({ part: 'action', name: 'File name', then: theirs, now: suggested });
  if ((deed.unread ?? '') !== '') {
    unclear.push(deed.unread ?? '');
    return changes;
  }
  // A step that adds to a file suggests only its own part.
  const there =
    act.adds === true &&
    act.text.trim() !== '' &&
    flat(deed.text).includes(flat(act.text));
  return there
    ? changes
    : [...changes, ...textChanges('action', '', deed.text, act.text)];
}

// -- Tables --------------------------------------------------------------------

/** The rows of a small table, each with the names of its columns. */
export function tableRows(text: string): { names: string[]; rows: string[][] } {
  const [names = [], ...all] = cellsOf(text, cellSign(text)).filter(hasContent);
  return { names, rows: all };
}

/** Whether two cells say the same. `1.250,00 €` and `1250 EUR` do; a value that
 * can mean two things is only the same as itself. */
export function sameCell(one: string, other: string): boolean {
  if (alike(one) === alike(other)) return true;
  const [day, otherDay] = [readDate(one), readDate(other)];
  if (
    'value' in day &&
    'value' in otherDay &&
    day.value !== null &&
    otherDay.value !== null
  )
    return day.value === otherDay.value;
  const [sum, otherSum] = [readAmount(one), readAmount(other)];
  if (!('value' in sum && 'value' in otherSum)) return false;
  const [a, b] = [sum.value, otherSum.value];
  if (a === null || b === null) return false;
  // The same number of another currency is another amount.
  const agree =
    a.currencies.length === 0 ||
    b.currencies.length === 0 ||
    (a.currencies.length === 1 &&
      b.currencies.length === 1 &&
      a.currencies[0] === b.currencies[0]);
  return compareDecimals(a.amount, b.amount) === 0 && agree;
}

const isFilled = (cell: string): boolean => cell.trim() !== '';

/** The cell under this name, or nothing without such a column. */
function cellOf(
  names: readonly string[],
  row: readonly string[],
  name: string,
): string | undefined {
  const at = names.findIndex((one) => columnKey(one) === columnKey(name));
  return at < 0 ? undefined : row[at]?.trim();
}

/** The number of cells that say the same, in columns with the same name. */
const common = (
  names: readonly string[],
  row: readonly string[],
  others: readonly string[],
  other: readonly string[],
): number =>
  names.filter((name, at) => {
    const cell = row[at] ?? '';
    const there = cellOf(others, other, name);
    return isFilled(cell) && there !== undefined && sameCell(cell, there);
  }).length;

/** Which of the others belongs to each one: those with the most in common
 * first, and none with less than `least`. */
function pairs(
  many: number,
  others: number,
  least: number,
  count: (one: number, other: number) => number,
): (number | undefined)[] {
  const all = Array.from({ length: many * others }, (_, at) => {
    const [one, other] = [Math.floor(at / others), at % others];
    return { one, other, count: count(one, other) };
  })
    .filter((pair) => pair.count >= least)
    .sort((a, b) => b.count - a.count || a.one - b.one || a.other - b.other);
  const found: (number | undefined)[] = Array.from({ length: many }, () => undefined);
  for (const { one, other } of all)
    if (found[one] === undefined && !found.includes(other)) found[one] = other;
  return found;
}

/** The suggested rows beside those of the person. */
interface Rows {
  names: string[];
  suggested: string[][];
  ownNames: string[];
  own: string[][];
  /** The row of the person for each suggested one. */
  pairs: (number | undefined)[];
  /** The rows of the person that nobody suggested. */
  more: string[][];
}

function rowsOf(act: Suggested, deed: Deed): Rows {
  const { names: ownNames, rows: own } = tableRows(deed.text);
  const { names, rows: suggested } = tableRows(act.text);
  const found = pairs(suggested.length, own.length, 0, (one, other) =>
    common(names, suggested[one] ?? [], ownNames, own[other] ?? []),
  );
  return {
    names,
    suggested,
    ownNames,
    own,
    pairs: found,
    more: own.filter((_, at) => !found.includes(at)),
  };
}

function rows(act: Suggested, deed: Deed): Change[] {
  const { names, suggested, ownNames, own, pairs: found, more } = rowsOf(act, deed);
  const changes: Change[] = [];
  const change = (name: string, then: string, now: string): void => {
    changes.push({
      part: 'action',
      name,
      ...(then !== '' && { then }),
      ...(now !== '' && { now }),
    });
  };
  suggested.forEach((row, number) => {
    const theirs = own[found[number] ?? -1];
    if (theirs === undefined) {
      const name = `Add 1 row to ${act.place ?? ''}`;
      changes.push({ part: 'action', name, now: row.join(' · ') });
      return;
    }
    names.forEach((name, at) => {
      const now = (row[at] ?? '').trim();
      const then = cellOf(ownNames, theirs, name) ?? '';
      if (!sameCell(then, now)) change(name, then, now);
    });
    ownNames.forEach((name, at) => {
      const then = (theirs[at] ?? '').trim();
      if (cellOf(names, names, name) === undefined && then !== '') change(name, then, '');
    });
  });
  for (const row of more)
    changes.push({ part: 'action', name: deed.what, then: row.join(' · ') });
  return changes;
}

// -- Their version ----------------------------------------------------------------

const asSuggested = (act: Suggested): Act => ({
  ...(act.example ?? {
    nodeId: act.nodeId,
    step: act.step,
    what: act.what,
    text: act.text,
  }),
});

/** What the person did, as what is expected of the workflow from now on. */
export function expected(item: AlongsideItem): Outcome {
  const { acts = [], told = [], text = '' } = item.suggestion ?? {};
  // The end of a workflow without outside steps is its only act.
  if (item.did?.same === true)
    return {
      text,
      actions: [...acts.filter(({ kind }) => kind !== 'result'), ...told].map(
        asSuggested,
      ),
    };
  const left = joined(item.did?.deeds ?? []);
  // The news about an item stays only when it was right that something, or that
  // nothing, was done.
  const right = (acts.length === 0) === (left.length === 0);
  const news = right ? told.map(asSuggested) : [];
  const actions: Act[] = [];
  let end = text;
  for (const act of acts) {
    const at = left.findIndex((deed) => fits(act.kind, deed.kind));
    const deed = at < 0 ? undefined : left.splice(at, 1)[0];
    if (deed === undefined) continue;
    const kept =
      (deed.unread ?? '') !== '' || (deed.kind === 'file' && act.adds === true);
    const theirs = kept
      ? act.text
      : deed.kind === 'mail'
        ? ownWords(deed.text)
        : deed.kind === 'row'
          ? theirRows(act, deed)
          : deed.text;
    // A run ends with the words that it sent.
    if (act.kind === 'result' || sameWords(end, act.text)) end = theirs;
    for (const one of news) if (sameWords(one.text, act.text)) one.text = theirs;
    if (act.kind === 'result') continue;
    const one = asSuggested(act);
    const [old, fresh] = [nameIn(act.place ?? ''), nameIn(deed.place ?? '')];
    if (deed.kind === 'file' && old !== '' && act.adds !== true)
      one.what = one.what.replaceAll(old, () => fresh);
    // Those are the values of the text before.
    if (one.text !== theirs) delete one.stored;
    actions.push({ ...one, text: theirs });
  }
  actions.push(...news);
  for (const deed of left)
    actions.push({
      nodeId: '',
      step: '',
      what: deed.what,
      // The part of a long text that is kept is not what they wrote.
      text:
        (deed.unread ?? '') !== ''
          ? ''
          : deed.kind === 'mail'
            ? ownWords(deed.text)
            : deed.text,
    });
  return { text: end, actions };
}

type Entry = Record<string, unknown>;
const isEntry = (value: unknown): value is Entry =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** The entries of an answer: one, a list, or a list with a name. */
function entriesIn(whole: unknown): Entry[] {
  if (Array.isArray(whole)) return whole.filter(isEntry);
  if (!isEntry(whole)) return [];
  const lists = sorted(whole).filter((one): one is unknown[] => Array.isArray(one));
  return lists.length === 0 ? [whole] : lists.flat().filter(isEntry);
}

/** The values in the order of their names, as the engine keeps them. */
const sorted = (one: Entry): unknown[] => names(one).map((name) => one[name]);
const names = (one: Entry): string[] =>
  Object.keys(one).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

const jsonText = (value: unknown): string =>
  JSON.stringify(value, (_, one: unknown) =>
    isEntry(one) ? Object.fromEntries(names(one).map((name) => [name, one[name]])) : one,
  );

function parsed(text: string): unknown {
  try {
    return JSON.parse(text.trim()) as unknown;
  } catch {
    return undefined;
  }
}

/** The entries as the step got them, as the person would have wanted them: with
 * their values, without what they did not add, and with what they added. */
function theirRows(act: Suggested, deed: Deed): string {
  const all = rowsOf(act, deed);
  const whole = parsed(act.example?.text ?? '');
  if (whole === undefined) return theirLines(act, all);
  const entries = entriesIn(whole);
  const cells = entries.map((entry) => {
    const heads = names(entry);
    return { names: heads, row: heads.map((name) => valueText(entry[name])) };
  });
  // An entry that is no suggested row was in the table already.
  const which = pairs(entries.length, all.suggested.length, 1, (one, other) =>
    common(
      cells[one]?.names ?? [],
      cells[one]?.row ?? [],
      all.names,
      all.suggested[other] ?? [],
    ),
  );
  const gone = new Set<unknown>();
  entries.forEach((entry, at) => {
    const row = which[at];
    if (row === undefined) return;
    const theirs = all.own[all.pairs[row] ?? -1];
    if (theirs === undefined) {
      gone.add(entry);
      return;
    }
    for (const name of names(entry)) {
      const then = cellOf(all.ownNames, theirs, name);
      if (then !== undefined && !sameCell(then, valueText(entry[name])))
        entry[name] = then;
    }
  });
  const more = all.more.map((row) =>
    Object.fromEntries(
      all.ownNames
        .map((name, at): [string, string] => [name, (row[at] ?? '').trim()])
        .filter(([, cell]) => cell !== ''),
    ),
  );
  return jsonText(withMore(whole, gone, more));
}

const valueText = (value: unknown): string =>
  typeof value === 'string' ? value : value === null ? '' : jsonText(value);

/** Without the entries that nobody wanted, and with these ones. */
function withMore(whole: unknown, gone: ReadonlySet<unknown>, more: Entry[]): unknown {
  const kept = (list: unknown[]): unknown[] => list.filter((one) => !gone.has(one));
  if (Array.isArray(whole)) return [...kept(whole), ...more];
  if (!isEntry(whole)) return whole;
  const first = names(whole).find((name) => Array.isArray(whole[name]));
  if (first === undefined) return more.length === 0 ? whole : [whole, ...more];
  for (const name of names(whole)) {
    const list = whole[name];
    if (Array.isArray(list))
      whole[name] = name === first ? [...kept(list), ...more] : kept(list);
  }
  return whole;
}

function theirLines(act: Suggested, all: Rows): string {
  const sign = cellSign(act.text);
  const line = (theirs: string[], mine: string[] = []): string =>
    csvLine(
      all.names.map((name, at) => {
        const cell = mine[at] ?? '';
        const then = cellOf(all.ownNames, theirs, name) ?? '';
        return sameCell(then, cell) ? cell : then;
      }),
      sign,
    );
  const paired = all.suggested.flatMap((row, at) => {
    const theirs = all.own[all.pairs[at] ?? -1];
    return theirs === undefined ? [] : [line(theirs, row)];
  });
  const more = all.more.map((row) => line(row));
  return [csvLine(all.names, sign), ...paired, ...more].join('\n');
}
