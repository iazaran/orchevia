/**
 * Teaching by example: two or more texts with the answer that belongs to each,
 * and at least one that gets no answer, become fixed rules. No AI is asked.
 *
 * The answers are laid over each other. What is the same in all of them is
 * fixed text; every other part has to be found in the text it came from by one
 * rule that works for all lessons (`pick.ts`). A part that no rule finds is
 * named, never guessed.
 */
import { locale } from './language';
import { fitsShape, pickValues, plainForm, wordsOf } from './pick';
import type { FieldOf, Found, Pick, Picks, Place, Shape, Writing } from './pick';
import { alike, dayOrderOf, decimalsOf, quoted, type ValueStyle } from './values';

/** One text and its answer. `null`: nothing is to do. */
export interface Lesson {
  input: string;
  output: string | null;
}

/** Fixed text, or the name of a value. */
export type Piece = string | { value: string };

/** When there is nothing to do. */
export type Reason =
  /** The value is one of these words. */
  | { why: 'is'; value: string; words: string[] }
  | { why: 'missing'; value: string }
  /** None of the values is in the text. */
  | { why: 'empty' }
  /** The text has this word. */
  | { why: 'says'; words: string }
  /** The number is smaller or larger than this one. */
  | { why: 'below' | 'above'; value: string; than: string };

export interface Learned {
  picks: Picks;
  pieces: Piece[];
  nothing: Reason | null;
}

/** Something that the lessons leave open. It has an answer already. */
export type Question =
  | { ask: 'nothing'; options: Reason[]; chosen: number }
  /**
   * The lessons show what happens at `nothing` and at `answer`, and nothing in
   * between. `chosen` is the limit.
   */
  | {
      ask: 'limit';
      value: string;
      nothing: string;
      answer: string;
      chosen: string;
      /** The person wrote what the lessons contradict, or no number. It does not count. */
      wrong?: true;
    }
  /** Whether a person looks at a text that says more than the lessons. */
  | { ask: 'more'; stop: boolean }
  /** A text that is the same in all lessons, and stands in each of them. */
  | { ask: 'same'; value: string; text: string; taken: boolean };

export interface Answers {
  nothing?: number;
  limit?: string;
  more?: boolean;
  /** For each value that was the same: whether it is taken from the text. */
  taken?: Record<string, boolean>;
  /** Names that the person gave: the one found and the one wanted. */
  names?: Record<string, string>;
}

export type Learning =
  | { learned: Learned; questions: Question[] }
  /** What nobody can find in the texts: the part of each answer. */
  | { stuck: string[] }
  | { missing: string };

export const MAX_LESSON = 6_000;
const MAX_WINDOW = 14;
const NO_RULE = 50;
/** Signs that hold a word or a number together, next to a value. */
const GLUE = /^(?:[-_/]|[\p{L}\p{M}\p{N}]+)$/u;

// -- Texts ---------------------------------------------------------------------

/** The fields of a JSON object, by their paths; `null` for any other text. */
export function jsonFields(text: string): Map<string, Found> | null {
  if (!/^\s*\{/.test(text)) return null;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  const fields = new Map<string, Found>();
  const add = (at: string, one: unknown, depth: number): void => {
    if (one === null || typeof one !== 'object') {
      if (at !== '')
        fields.set(
          at,
          typeof one === 'string' || typeof one === 'number'
            ? one
            : one === null
              ? ''
              : JSON.stringify(one),
        );
    } else if (depth < 4 && !Array.isArray(one))
      for (const [name, inner] of Object.entries(one))
        add(at === '' ? name : `${at}.${name}`, inner, depth + 1);
  };
  add('', value, 0);
  return fields;
}

const fieldReader = (text: string): FieldOf | undefined => {
  const fields = jsonFields(text);
  return fields === null ? undefined : (path) => ({ own: fields.get(path) });
};

const capital = (text: string): string => {
  const [first = '', ...rest] = Array.from(text);
  return first.toUpperCase() + rest.join('');
};

const same = (all: string[]): boolean => all.every((one) => one === all[0]);
const unique = (all: string[]): string[] => [...new Set(all)];

// -- Rules that could find something ---------------------------------------------

/** A rule that finds one value in every text. */
interface Rule {
  from: Place;
  /** What it finds in each text, as it is written there. */
  found: string[];
  /** The same, with the numbers in JSON as numbers. */
  read: Found[];
  cost: number;
  /** Strong enough to say that a text belongs to the message. */
  strong: boolean;
}

const readOne = (text: string, from: Place): Found => {
  const pick: Pick = { name: 'x', from };
  const fieldOf = fieldReader(text);
  const { values, problems } = pickValues(text, { values: [pick] }, fieldOf);
  if (problems.length > 0) return '';
  const own = from.place === 'field' ? fieldOf?.(from.path).own : undefined;
  return typeof own === 'number' ? own : (values[0]?.[1] ?? '');
};
const findOne = (text: string, from: Place): string => String(readOne(text, from));

const SEPARATORS = [',', ';', '|', '\t', ' - ', ' – ', ' — ', ': ', ' / '];

/** Every rule that finds something in all of these texts. */
function rulesFor(texts: string[]): Rule[] {
  const rules: Rule[] = [];
  const add = (from: Place, cost: number, strong: boolean): void => {
    const read = texts.map((text) => readOne(text, from));
    const found = read.map(String);
    if (found.every((one) => one !== '')) rules.push({ from, found, read, cost, strong });
  };
  const [first = ''] = texts;
  const fields = texts.map(jsonFields);
  if (fields.every((one) => one !== null)) {
    for (const path of fields[0]?.keys() ?? []) add({ place: 'field', path }, 1, true);
    return rules;
  }
  const lines = texts.map((text) =>
    text.split(/\r?\n/).filter((line) => line.trim() !== ''),
  );
  const fewest = Math.min(...lines.map((all) => all.length));
  const lowered = texts.map((text) => text.toLowerCase());
  const seen = new Set<string>();
  for (const line of lines[0] ?? []) {
    const words = [...line.matchAll(/[\p{L}\p{M}][\p{L}\p{M}\p{N}'’-]*/gu)];
    words.forEach((word, at) => {
      for (const more of [0, 1, 2]) {
        const last = words[at + more];
        if (last === undefined) return;
        const text = line.slice(word.index, last.index + last[0].length);
        const label = text.toLowerCase();
        if (seen.has(label) || /[,;.|]/.test(text)) continue;
        seen.add(label);
        if (!lowered.every((one) => one.includes(label))) continue;
        const signed = lowered.every((one) => {
          const rest = one.slice(one.indexOf(label) + label.length);
          return /^[\s*]*[:=：]/.test(rest);
        });
        add({ place: 'after', text }, signed ? 1 : 1.15 - more * 0.01, true);
      }
    });
  }
  const numbered = (all: number, most: number): number[] => [
    ...Array.from({ length: Math.min(all, most) }, (_, at) => at + 1),
    ...(new Set(lines.map((one) => one.length)).size > 1 ? [-1] : []),
  ];
  for (const line of numbered(fewest, 8)) {
    const own = lines.map((all) => (line > 0 ? all[line - 1] : all.at(-1)) ?? '');
    const where = line === 1 ? {} : { line };
    if (fewest > 1) add({ place: 'line', number: line }, 1.5, true);
    for (const by of SEPARATORS) {
      if (!own.every((one) => one.includes(by))) continue;
      const counts = own.map((one) => one.split(by).length);
      const steady = new Set(counts).size === 1;
      const cost = steady ? 1.2 : 1.6;
      const sign = by === ',' ? {} : { by };
      for (let number = 1; number <= Math.min(12, ...counts); number++)
        add({ place: 'part', number, ...sign, ...where }, cost, true);
      if (!steady) add({ place: 'part', number: -1, ...sign, ...where }, 1.7, true);
    }
    const words = Math.min(...own.map((one) => wordsOf(one).length));
    for (let number = 1; number <= Math.min(10, words); number++)
      add({ place: 'word', number, ...where }, 2.6, false);
    add({ place: 'word', number: -1, ...where }, 2.8, false);
  }
  if (first.length < 400) add({ place: 'all' }, 1.4, false);
  return rules.sort((a, b) => a.cost - b.cost);
}

/** The signs around a text, as far as they are the same in all lessons. */
function betweenRule(texts: string[], wanted: string[]): Rule | null {
  const sides = texts.map((text, at) => {
    const target = wanted[at] ?? '';
    for (const raw of text.split(/\r?\n/)) {
      const line = raw.trim();
      const from = line.toLowerCase().indexOf(target.toLowerCase());
      if (from >= 0)
        return { before: line.slice(0, from), after: line.slice(from + target.length) };
    }
    return null;
  });
  const known = sides.filter((one) => one !== null);
  if (known.length < texts.length) return null;
  const shared = (all: string[]): string => {
    const [head = ''] = all;
    let end = 0;
    while (end < head.length && all.every((one) => one[end] === head[end])) end++;
    return head.slice(0, Math.min(end, 24));
  };
  const back = (text: string): string => Array.from(text).reverse().join('');
  const left = back(shared(known.map(({ before }) => back(before))));
  const right = shared(known.map(({ after }) => after));
  const signsLeft = /[^\p{L}\p{M}\p{N}]*$/u.exec(left)?.[0] ?? '';
  const signsRight = /^[^\p{L}\p{M}\p{N}]*/u.exec(right)?.[0] ?? '';
  // Signs alone also fit a text with other words around them.
  for (const [after, before] of [
    [signsLeft, signsRight],
    [left, right],
  ] as const) {
    if (after.trim() === '' && before.trim() === '') continue;
    const from: Place = {
      place: 'between',
      ...(after === '' ? {} : { after }),
      ...(before === '' ? {} : { before }),
    };
    const found = texts.map((text) => findOne(text, from));
    if (found.every((one, at) => alike(one) === alike(wanted[at] ?? '')))
      return { from, found, read: found, cost: 1.8, strong: false };
  }
  return null;
}

// -- Shapes and names --------------------------------------------------------------

/** How the texts write their amounts and dates, when one of them shows it. A
 * number in JSON says nothing about them. */
function styleOf(rules: Rule[]): ValueStyle {
  const all = rules
    .flatMap(({ read }) => read)
    .filter((one) => typeof one === 'string')
    .filter((one) => /\d/.test(one));
  const only = <T extends string>(read: (text: string) => T): T | undefined => {
    const known = unique(all.map(read).filter((one) => one !== 'unknown')) as T[];
    return known.length === 1 ? known[0] : undefined;
  };
  const decimals = only(decimalsOf);
  const dates = only(dayOrderOf);
  return { ...(decimals ? { decimals } : {}), ...(dates ? { dates } : {}) };
}

function shapeOf(found: Found[], style: ValueStyle): Shape {
  if (!found.every((one) => /\p{N}/u.test(String(one)))) return 'text';
  for (const shape of ['time', 'date', 'number'] as const)
    if (found.every((one) => fitsShape(shape, one, style))) return shape;
  return 'text';
}

/** How the answers write what the texts have, or `null`. */
function writingOf(
  found: Found[],
  wanted: string[],
  shape: Shape,
  style: ValueStyle,
): Writing | null {
  const fits = (write: (text: string) => string | null): boolean =>
    found.every((one, at) => write(String(one)) === wanted[at]);
  if (fits((one) => one)) return 'asIs';
  if (fits(capital)) return 'capital';
  if (fits((one) => one.toLowerCase())) return 'small';
  if (fits((one) => one.toUpperCase())) return 'large';
  const plain = (one: Found): string | null => {
    const form = plainForm(shape, one, style);
    return 'form' in form ? form.form : null;
  };
  return shape !== 'text' && found.every((one, at) => plain(one) === wanted[at])
    ? 'plain'
    : null;
}

const cleanName = (text: string): string =>
  text
    .replace(/[.{}[\]\n]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 40);

/** A name that says what a value is, as far as somebody can tell. */
function nameOf(rule: Rule, shape: Shape, kind: 'value' | 'kind'): string {
  const { from, found } = rule;
  if (from.place === 'field') return cleanName(from.path.split('.').at(-1) ?? 'value');
  if (from.place === 'after')
    return cleanName(from.text.toLowerCase().replace(/ (?:eur|usd|gbp|chf)$/, ''));
  if (kind === 'kind')
    return found.every((one) => /^[a-z]/.test(one)) ? 'kind' : 'status';
  if (shape !== 'text') return shape;
  if (from.place === 'all') return 'message';
  if (found.every((one) => /^\S*\d\S*$/.test(one))) return 'number';
  if (found.every((one) => /^\p{Lu}[^\n]{0,40}$/u.test(one))) return 'name';
  return found.every((one) => !/\s/.test(one)) ? 'word' : 'words';
}

// -- Laying the answers over each other ----------------------------------------------

/** Text that is the same in all answers, or what stands in each at this place. */
interface Part {
  texts: string[];
  fixed: boolean;
}

const tokensOf = (text: string): string[] =>
  text.match(/\n|[^\S\n]+|[\p{L}\p{M}\p{N}]+|[^\s\p{L}\p{M}\p{N}]/gu) ?? [];

/** Words tell more than signs, and signs more than spaces. */
const weight = (token: string): number =>
  /[\p{L}\p{N}]/u.test(token)
    ? 3 + Math.min(token.length, 10) / 10
    : token.trim()
      ? 1
      : 0.1;

function overlay(parts: Part[], answer: string, known: number): Part[] {
  const tokens = tokensOf(answer);
  const fixed = parts.flatMap(({ fixed: is }, at) => (is ? [at] : []));
  const wide = tokens.length + 1;
  const best = new Float64Array((fixed.length + 1) * wide);
  const at = (a: number, b: number): number => best[a * wide + b] ?? 0;
  const textOf = (a: number): string => parts[fixed[a] ?? -1]?.texts[0] ?? '';
  for (let a = fixed.length - 1; a >= 0; a--)
    for (let b = tokens.length - 1; b >= 0; b--) {
      const token = tokens[b] ?? '';
      const meet = textOf(a) === token ? at(a + 1, b + 1) + weight(token) : 0;
      best[a * wide + b] = Math.max(meet, at(a + 1, b), at(a, b + 1));
    }
  const joined: Part[] = [];
  let [a, b, from, start] = [0, 0, 0, 0];
  const gap = (until: number, end: number): void => {
    const open = parts.slice(from, until);
    const texts = Array.from({ length: known }, (_, lesson) =>
      open.map((part) => part.texts[lesson] ?? part.texts[0] ?? '').join(''),
    );
    texts.push(tokens.slice(start, end).join(''));
    if (texts.some((text) => text !== '')) joined.push({ texts, fixed: false });
  };
  while (a < fixed.length && b < tokens.length) {
    const token = tokens[b] ?? '';
    if (textOf(a) === token && at(a, b) === at(a + 1, b + 1) + weight(token)) {
      gap(fixed[a] ?? 0, b);
      joined.push({ texts: Array<string>(known + 1).fill(token), fixed: true });
      from = (fixed[a] ?? 0) + 1;
      start = b + 1;
      a++;
      b++;
    } else if (at(a + 1, b) >= at(a, b + 1)) a++;
    else b++;
  }
  gap(parts.length, tokens.length);
  return joined;
}

// -- Learning ------------------------------------------------------------------------

interface Slot {
  rule: Rule;
  shape: Shape;
  write: Writing;
  texts: string[];
  /** The answers alone do not show that it comes from the text. */
  fixed: boolean;
}

/** Fixed text or slots for all parts, with the simplest rules. */
function explain(
  parts: Part[],
  texts: string[],
  rules: Rule[],
  style: ValueStyle,
): (Slot | Part)[] {
  const byText = new Map<string, Rule[]>();
  const keep = (values: string[], rule: Rule): void => {
    const key = values.map(alike).join('\u0000');
    byText.set(key, [...(byText.get(key) ?? []), rule]);
  };
  for (const rule of rules) {
    keep(rule.found, rule);
    const shape = shapeOf(rule.read, style);
    if (shape === 'text') continue;
    const forms = rule.read.map((one) => plainForm(shape, one, style));
    if (forms.every((one) => 'form' in one))
      keep(
        forms.map((one) => ('form' in one ? (one.form ?? '') : '')),
        rule,
      );
  }
  const slotFor = (from: number, to: number): Slot | null => {
    const window = parts.slice(from, to);
    const wanted = texts.map((_, at) =>
      window.map((part) => part.texts[at] ?? '').join(''),
    );
    if (wanted.some((one) => one === '' || one.trim() !== one)) return null;
    const fixed = window.every((part) => part.fixed);
    const found = byText.get(wanted.map(alike).join('\u0000')) ?? [];
    const more = fixed ? null : betweenRule(texts, wanted);
    const all = [...found, ...(more ? [more] : [])].sort((a, b) => a.cost - b.cost);
    for (const rule of all) {
      if (fixed && !rule.strong) continue;
      const shape = shapeOf(rule.read, style);
      // One sign or a short word can be the same by chance.
      if (fixed && shape === 'text' && (wanted[0] ?? '').length < 4) continue;
      const write = writingOf(rule.read, wanted, shape, style);
      if (write !== null) return { rule, shape, write, texts: wanted, fixed };
    }
    return null;
  };
  const lowered = texts.map((text) => text.toLowerCase());
  /** `7` of `INV-7` is only a part of a value: `BH-8` has another front. */
  const isPiece = (slot: Slot, from: number, to: number): boolean => {
    if (slot.fixed) return false;
    const stands = (joined: (own: string) => string): boolean =>
      slot.texts.every((own, at) => lowered[at]?.includes(joined(own).toLowerCase()));
    const [left, right] = [parts[from - 1], parts[to]];
    const [before = '', behind = ''] = [left?.texts[0], right?.texts[0]];
    return (
      (left?.fixed === true && GLUE.test(before) && stands((own) => before + own)) ||
      (right?.fixed === true && GLUE.test(behind) && stands((own) => own + behind))
    );
  };
  type Best = { cost: number; from: number; slot: Slot | null };
  const best: Best[] = [{ cost: 0, from: 0, slot: null }];
  for (let end = 1; end <= parts.length; end++) {
    const part = parts[end - 1];
    const before = best[end - 1]?.cost ?? 0;
    let one: Best = {
      cost: before + (part?.fixed === true ? 0 : NO_RULE),
      from: end - 1,
      slot: null,
    };
    for (let from = end - 1; from >= Math.max(0, end - MAX_WINDOW); from--) {
      const slot = slotFor(from, end);
      if (slot === null) continue;
      // A text that is always the same is offered, and costs nothing.
      const own = slot.fixed
        ? -0.01 * (end - from)
        : slot.rule.cost + (isPiece(slot, from, end) ? 6 : 0.2);
      const cost = (best[from]?.cost ?? 0) + own;
      if (cost < one.cost) one = { cost, from, slot };
    }
    best.push(one);
  }
  const found: (Slot | Part)[] = [];
  let end = parts.length;
  while (end > 0) {
    const one = best[end];
    const part = parts[end - 1];
    if (one?.slot) found.unshift(one.slot);
    else if (part) found.unshift(part);
    end = one?.from ?? end - 1;
  }
  return found;
}

interface Because {
  reason: Reason;
  /** The value that it looks at. */
  pick: Pick | null;
  /** For a limit: the number on the other side of it. */
  other?: string;
}

/** What sets the texts that get no answer apart. The best one comes first. */
function reasonsFor(
  texts: string[],
  silent: string[],
  rules: Rule[],
  picks: Pick[],
  style: ValueStyle,
): Because[] {
  if (silent.length === 0) return [];
  const found: Because[] = [];
  const word = (text: string): boolean =>
    /^[\p{L}\p{M}][\p{L}\p{M}\s'’-]{0,30}$/u.test(text);
  const used = (rule: Rule): Pick | undefined =>
    picks.find((pick) => JSON.stringify(pick.from) === JSON.stringify(rule.from));
  const labels = picks.flatMap(({ from }) =>
    from.place === 'after' ? [alike(from.text)] : [],
  );
  const seen = new Set<string>();
  for (const rule of rules) {
    const own = unique(rule.found.map(alike));
    // "Name:" stands in front of a value. It is no kind of text.
    if (own.length === 1 && labels.includes(own[0] ?? '')) continue;
    const theirs = silent.map((text) => findOne(text, rule.from));
    const apart = theirs.every((one) => word(one) && !own.includes(alike(one)));
    if (!apart || !rule.found.every(word)) continue;
    // Each guest has another name: only what repeats is a kind.
    if (own.length > 1 && (used(rule) !== undefined || rule.from.place === 'word'))
      continue;
    if (own.length > 1 && own.length === texts.length) continue;
    if (own.length === 1 && texts.length === 1) continue;
    const key = [...own, '', ...unique(theirs.map(alike))].join('\u0000');
    if (seen.has(key)) continue;
    seen.add(key);
    const pick: Pick = used(rule) ?? {
      name: nameOf(rule, 'text', 'kind'),
      from: rule.from,
    };
    const words = unique(theirs);
    found.push({
      reason: { why: 'is', value: pick.name, words },
      pick: { ...pick, known: unique([...rule.found, ...words]) },
    });
    if (found.length === 2) break;
  }
  const gone = picks.filter((pick) =>
    silent.every((text) => findOne(text, pick.from) === ''),
  );
  if (gone.length === picks.length && picks.length > 1)
    found.push({ reason: { why: 'empty' }, pick: null });
  else
    for (const pick of gone)
      found.push({ reason: { why: 'missing', value: pick.name }, pick });
  if (found.length === 0) {
    const own = new Set(texts.flatMap((text) => wordsOf(text.toLowerCase())));
    const values = new Set(
      silent.flatMap((text) =>
        pickValues(text, { values: picks }, fieldReader(text)).values.flatMap(([, one]) =>
          wordsOf(one.toLowerCase()),
        ),
      ),
    );
    const [head = '', ...rest] = silent;
    const others = rest.map((text) => new Set(wordsOf(text.toLowerCase())));
    const telling = unique(wordsOf(head)).filter(
      (one) =>
        word(one) &&
        one.length > 2 &&
        !own.has(one.toLowerCase()) &&
        !values.has(one.toLowerCase()) &&
        others.every((words) => words.has(one.toLowerCase())),
    );
    for (const one of telling.slice(0, 3))
      found.push({ reason: { why: 'says', words: one }, pick: null });
  }
  if (found.length === 0) {
    const numbers = new Map<
      string,
      { reason: Reason; pick: Pick; other: string; cost: number }
    >();
    for (const rule of rules) {
      if (!rule.strong || shapeOf(rule.read, style) !== 'number') continue;
      const number = (one: Found): number => {
        const form = plainForm('number', one, style);
        return 'form' in form ? Number(form.form) : Number.NaN;
      };
      const own = rule.read.map(number);
      const theirs = silent.map((text) => number(readOne(text, rule.from)));
      if ([...own, ...theirs].some(Number.isNaN)) continue;
      const pick: Pick = {
        ...(used(rule) ?? { name: nameOf(rule, 'number', 'value'), from: rule.from }),
        shape: 'number',
        write: 'plain',
      };
      const key = [...own, '', ...theirs].join(' ');
      if (numbers.has(key)) continue;
      const [low, high] = [Math.min(...own), Math.max(...own)];
      const [least, most] = [Math.min(...theirs), Math.max(...theirs)];
      const below = most < low;
      if (!below && least <= high) continue;
      // An amount decides more often than the number of an order.
      const amount = rule.found.some((one) =>
        /\p{Sc}|[.,]\d{1,2}(?!\d)|\p{Lu}{3}/u.test(one),
      );
      const cost = (amount ? 0 : 2) + (used(rule) ? 1 : 0);
      const reason: Reason = below
        ? { why: 'below', value: pick.name, than: String(low) }
        : { why: 'above', value: pick.name, than: String(high) };
      numbers.set(key, { reason, pick, other: String(below ? most : least), cost });
    }
    const best = [...numbers.values()].sort((a, b) => a.cost - b.cost).slice(0, 3);
    for (const { reason, pick, other } of best) found.push({ reason, pick, other });
  }
  return found;
}

/** A number that the person typed, or none when it is not clear which one. */
function typed(text: string, style: ValueStyle): number {
  const plain = text.trim();
  if (/^\d+(?:\.\d{1,2})?$/.test(plain)) return Number(plain);
  const read = plainForm('number', plain, style);
  return 'form' in read && read.form !== null ? Number(read.form) : Number.NaN;
}

/** Rules that explain every lesson, or the part that no rule explains. */
export function learn(lessons: readonly Lesson[], answers: Answers = {}): Learning {
  const own = lessons.filter(({ input }) => input.trim() !== '');
  const told = own.flatMap(({ input, output }) =>
    output === null || output.trim() === '' ? [] : [{ input, output: output.trim() }],
  );
  const silent = own.filter(({ output }) => output === null).map(({ input }) => input);
  if (told.length < 2)
    return {
      missing: 'Give at least two texts, each with the answer that belongs to it.',
    };
  const long = own.some(({ input, output }) =>
    [input, output ?? ''].some((text) => text.length > MAX_LESSON),
  );
  if (long)
    return {
      missing: `Use texts of at most ${MAX_LESSON.toLocaleString(locale())} characters.`,
    };
  const texts = told.map(({ input }) => input);
  if (same(texts.map(alike)))
    return { missing: 'The texts are all the same. Give two that differ.' };
  const rules = rulesFor(texts);
  const style = styleOf(rules);
  let parts: Part[] = tokensOf(told[0]?.output ?? '').map((text) => ({
    texts: [text],
    fixed: true,
  }));
  told.slice(1).forEach(({ output }, at) => {
    parts = overlay(parts, output, at + 1);
  });
  const explained = explain(parts, texts, rules, style);
  const stuck = explained.flatMap((one) =>
    'rule' in one || one.fixed ? [] : [one.texts],
  );
  if (stuck.length > 0) return { stuck: stuck.map((all) => all.find(Boolean) ?? '') };

  const picks: Pick[] = [];
  const named = (wanted: string): string => {
    const taken = (name: string): boolean =>
      picks.some((pick) => pick.name === name) || name === 'text' || name === 'problems';
    if (!taken(wanted) && wanted !== '') return wanted;
    const base = wanted || 'value';
    let number = 2;
    while (taken(`${base} ${String(number)}`)) number++;
    return `${base} ${String(number)}`;
  };
  const labels = explained.flatMap((one) =>
    'rule' in one && !one.fixed && one.rule.from.place === 'after'
      ? [one.rule.from.text.toLowerCase()]
      : [],
  );
  /** `Date` in `Date: 4 May` names a value and is none itself. */
  const isLabel = (text: string): boolean => {
    const wanted = text.toLowerCase();
    return (
      labels.some((label) => label.includes(wanted)) ||
      texts.every((one) => one.toLowerCase().includes(`${wanted}:`))
    );
  };
  const questions: Question[] = [];
  const pieces: Piece[] = [];
  const say = (text: string): void => {
    const last = pieces.at(-1);
    if (typeof last === 'string') pieces[pieces.length - 1] = last + text;
    else pieces.push(text);
  };
  for (const one of explained) {
    if (!('rule' in one)) {
      say(one.texts[0] ?? '');
      continue;
    }
    const from = one.rule.from;
    const again = picks.find(
      (pick) =>
        JSON.stringify(pick.from) === JSON.stringify(from) &&
        (pick.write ?? 'asIs') === one.write,
    );
    const name = again?.name ?? named(nameOf(one.rule, one.shape, 'value'));
    if (one.fixed && !again && one.shape === 'text' && isLabel(one.texts[0] ?? '')) {
      say(one.texts[0] ?? '');
      continue;
    }
    if (one.fixed && !again) {
      // A date is seldom the same for everybody; a word often is.
      const taken = answers.taken?.[name] ?? one.shape !== 'text';
      questions.push({ ask: 'same', value: name, text: one.texts[0] ?? '', taken });
      if (!taken) {
        say(one.texts[0] ?? '');
        continue;
      }
    }
    if (!again)
      picks.push({
        name,
        from,
        ...(one.shape === 'text' ? {} : { shape: one.shape }),
        ...(one.write === 'asIs' ? {} : { write: one.write }),
      });
    pieces.push({ value: name });
  }

  const reasons = reasonsFor(texts, silent, rules, picks, style);
  if (silent.length > 0 && reasons.length === 0)
    return {
      missing:
        'Nothing in the texts shows why the last one gets no answer. Add another one that gets none.',
    };
  const chosen = Math.min(
    Math.max(answers.nothing ?? 0, 0),
    Math.max(reasons.length - 1, 0),
  );
  if (reasons.length > 1)
    questions.unshift({
      ask: 'nothing',
      options: reasons.map(({ reason }) => reason),
      chosen,
    });
  const because = reasons[chosen];
  let nothing = because?.reason ?? null;
  if (because?.pick) {
    const { pick } = because;
    const at = picks.findIndex(({ name }) => name === pick.name);
    const own = at >= 0 && JSON.stringify(picks[at]?.from) === JSON.stringify(pick.from);
    const optional = nothing?.why === 'missing' ? { optional: true } : {};
    if (own) picks[at] = { ...pick, ...optional };
    else {
      const name = named(pick.name);
      picks.unshift({ ...pick, ...optional, name });
      if (nothing && 'value' in nothing) nothing = { ...nothing, value: name };
    }
  }
  if (because?.other !== undefined && nothing && 'than' in nothing) {
    const { than, value } = nothing;
    const wanted =
      answers.limit === undefined ? Number(than) : typed(answers.limit, style);
    const [low, high] = [Number(because.other), Number(than)].sort((a, b) => a - b);
    const between =
      nothing.why === 'below'
        ? wanted > (low ?? 0) && wanted <= (high ?? 0)
        : wanted >= (low ?? 0) && wanted < (high ?? 0);
    const chosen = between ? String(wanted) : than;
    questions.push({
      ask: 'limit',
      value,
      nothing: because.other,
      answer: than,
      chosen,
      ...(!between && { wrong: true }),
    });
    nothing = { ...nothing, than: chosen };
  }
  const usual = usualWords(texts, { values: picks, ...style });
  if (usual !== null) questions.push({ ask: 'more', stop: answers.more ?? true });
  const learned = renamed(
    {
      picks: {
        values: picks,
        ...style,
        ...(usual !== null && answers.more !== false && { usual }),
      },
      pieces,
      nothing,
    },
    answers.names ?? {},
  );
  // The rules have to give exactly what the person wrote.
  const wrong = own.find(({ input, output }) => {
    const result = tryOut(learned, input);
    return output === null
      ? result.then !== 'nothing'
      : result.then !== 'text' || result.text !== output.trim();
  });
  if (wrong) return { stuck: [wrong.output ?? wrong.input] };
  return { learned, questions };
}

/** What all texts have besides their values, or `null` when each has its own. */
function usualWords(texts: string[], picks: Picks): string[] | null {
  if (texts.some((text) => jsonFields(text) !== null)) return null;
  const left = texts.map((text) => {
    const known = new Set(
      picks.values.flatMap(({ from }) => wordsOf(findOne(text, from)).map(alike)),
    );
    return unique(
      wordsOf(text)
        .filter((word) => !known.has(alike(word)))
        .map(alike),
    );
  });
  const [first = []] = left;
  const fits = left.every(
    (own) => own.length === first.length && own.every((word) => first.includes(word)),
  );
  return fits ? first : null;
}

function renamed(learned: Learned, names: Record<string, string>): Learned {
  const taken = new Set<string>(['text', 'problems']);
  const now = new Map<string, string>();
  for (const { name } of learned.picks.values) {
    const wanted = cleanName(Object.hasOwn(names, name) ? (names[name] ?? '') : name);
    const own = wanted === '' || taken.has(wanted) ? name : wanted;
    taken.add(own);
    now.set(name, own);
  }
  const to = (name: string): string => now.get(name) ?? name;
  const { nothing } = learned;
  return {
    picks: {
      ...learned.picks,
      values: learned.picks.values.map((pick) => ({ ...pick, name: to(pick.name) })),
    },
    pieces: learned.pieces.map((one) =>
      typeof one === 'string' ? one : { value: to(one.value) },
    ),
    nothing:
      nothing && 'value' in nothing ? { ...nothing, value: to(nothing.value) } : nothing,
  };
}

// -- Trying it ---------------------------------------------------------------------

export type Result =
  | { then: 'text'; text: string }
  | { then: 'nothing'; why: string }
  /** Something is missing or new, so a person looks at it. */
  | { then: 'look'; problems: string[] };

/** What the workflow does with a text. */
export function tryOut({ picks, pieces, nothing }: Learned, text: string): Result {
  const { values, problems } = pickValues(text, picks, fieldReader(text));
  const own = new Map(values);
  const isNumber = nothing?.why === 'below' || nothing?.why === 'above';
  // A number that nobody can read says nothing about its size.
  if (isNumber && problems.length > 0) return { then: 'look', problems };
  if (nothing && applies(nothing, own, text))
    return { then: 'nothing', why: reasonText(nothing) };
  if (problems.length > 0) return { then: 'look', problems };
  const written = pieces.map((one) =>
    typeof one === 'string' ? one : (own.get(one.value) ?? ''),
  );
  return { then: 'text', text: written.join('') };
}

/** Whether the workflow still does what the person called right for a text. */
export function stillFits(learned: Learned, { input, output }: Lesson): boolean {
  const now = tryOut(learned, input);
  return output === null
    ? now.then === 'nothing'
    : now.then === 'text' && now.text === output;
}

/** A condition compares every sign, also capital letters. */
export const wordForms = (words: string): string[] =>
  unique([words, words.toLowerCase(), capital(words.toLowerCase()), words.toUpperCase()]);

function applies(reason: Reason, values: Map<string, string>, text: string): boolean {
  const value = 'value' in reason ? (values.get(reason.value) ?? '') : '';
  switch (reason.why) {
    case 'is':
      return reason.words.includes(value);
    case 'missing':
      return value === '';
    case 'empty':
      return [...values.values()].every((one) => one === '');
    case 'says':
      return wordForms(reason.words).some((word) => text.includes(word));
    case 'below':
      return Number(value) < Number(reason.than);
    case 'above':
      return Number(value) > Number(reason.than);
  }
}

// -- Words -------------------------------------------------------------------------

const listed = (words: string[]): string =>
  words
    .map(quoted)
    .join(', ')
    .replace(/, ([^,]*)$/, ' or $1');

/** “status” is “Cancelled” */
export function reasonText(reason: Reason): string {
  switch (reason.why) {
    case 'is':
      return `${quoted(reason.value)} is ${listed(reason.words)}`;
    case 'missing':
      return `${quoted(reason.value)} is missing`;
    case 'empty':
      return 'none of these values is in the text';
    case 'says':
      return `the text says ${quoted(reason.words)}`;
    case 'below':
      return `${quoted(reason.value)} is below ${reason.than}`;
    case 'above':
      return `${quoted(reason.value)} is above ${reason.than}`;
  }
}

/** “word 3”, “word 2 from the end” or “the last word” */
export function nthText(number: number, what: 'line' | 'part' | 'word'): string {
  const n = String(Math.abs(number));
  switch (what) {
    case 'line':
      return number === -1
        ? 'the last line'
        : number < 0
          ? `line ${n} from the end`
          : `line ${n}`;
    case 'part':
      return number === -1
        ? 'the last part'
        : number < 0
          ? `part ${n} from the end`
          : `part ${n}`;
    case 'word':
      return number === -1
        ? 'the last word'
        : number < 0
          ? `word ${n} from the end`
          : `word ${n}`;
  }
}

/** Where a value comes from, for a person. */
export function placeText(from: Place): string {
  const line = ('line' in from ? from.line : undefined) ?? 1;
  const inLine = line === 1 ? '' : `${nthText(line, 'line')}, `;
  switch (from.place) {
    case 'after':
      return `what stands after ${quoted(from.text)}`;
    case 'part':
      return `${inLine}${nthText(from.number, 'part')}, between ${signName(from.by ?? ',')}`;
    case 'between':
      if (!from.after) return `what stands before ${quoted(from.before ?? '')}`;
      if (!from.before) return `what stands after ${quoted(from.after)}`;
      return `what stands between ${quoted(from.after)} and ${quoted(from.before)}`;
    case 'word':
      return `${inLine}${nthText(from.number, 'word')}`;
    case 'line':
      return nthText(from.number, 'line');
    case 'field':
      return `the field ${quoted(from.path)}`;
    case 'all':
      return 'the whole text';
  }
}

function signName(by: string): string {
  const names: Record<string, string> = {
    ',': 'commas',
    ';': 'semicolons',
    '|': 'bars',
    '\t': 'tabs',
    ': ': 'colons',
  };
  return names[by] ?? `the signs ${quoted(by.trim())}`;
}
