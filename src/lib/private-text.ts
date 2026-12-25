import listed from './private-words.json';

/**
 * Texts that a person may not want to give away, found by rules on this
 * computer and without an AI. Rules cannot find everything: nothing found does
 * not mean that a text holds nothing private. Mirrors
 * `crates/core/src/private_text.rs`, which decides in the app; this one is for
 * the preview without the app. `src/test/private-text.json` pins both.
 */
export type PrivateKind =
  | 'ownWord'
  | 'person'
  | 'mail'
  | 'phone'
  | 'address'
  | 'iban'
  | 'card'
  | 'nationalNumber'
  | 'vatNumber'
  | 'birthDate'
  | 'secret'
  | 'ipAddress';

/** In the order of the settings. */
export const PRIVATE_KINDS: readonly PrivateKind[] = [
  'ownWord',
  'person',
  'mail',
  'phone',
  'address',
  'iban',
  'card',
  'nationalNumber',
  'vatNumber',
  'birthDate',
  'secret',
  'ipAddress',
];

/** Of two that are as long, the first one wins. */
const RANK: readonly PrivateKind[] = [
  'ownWord',
  'secret',
  'iban',
  'card',
  'nationalNumber',
  'vatNumber',
  'birthDate',
  'mail',
  'phone',
  'ipAddress',
  'address',
  'person',
];

export interface Found {
  kind: PrivateKind;
  start: number;
  end: number;
}

const named = (kind: PrivateKind): (typeof listed.kinds)[number] | undefined =>
  listed.kinds.find((one) => one.id === kind);

/** "Mail addresses", for the settings. */
export const kindName = (kind: PrivateKind): string => named(kind)?.name ?? '';

/** "Bank accounts (IBAN) and names of people" */
export function kindNames(kinds: readonly PrivateKind[]): string {
  const names = kinds.map((kind, index) => {
    const name = kindName(kind);
    // "IP addresses" and "VAT numbers" keep their capitals.
    const isShortForm = /^\p{Lu}{2}/u.test(name);
    return index === 0 || isShortForm
      ? name
      : name.charAt(0).toLowerCase() + name.slice(1);
  });
  const last = names.pop() ?? '';
  return names.length === 0 ? last : `${names.join(', ')} and ${last}`;
}

/** "Mail address", for one stand-in. */
export const kindOne = (kind: PrivateKind): string => named(kind)?.one ?? 'Hidden';

const list = (words: string): string[] => words.split(', ').filter((word) => word !== '');
const parts = listed.parts as Record<string, string>;
const lists = listed.lists as Record<string, string>;
const SPACE = parts.s ?? ' ';

const escaped = (text: string): string =>
  text
    .replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&')
    .replaceAll("'", "['’]")
    .replaceAll(' ', `${SPACE}+`);

/** A word as a pattern: each part with a small or a large first letter, or all
 * of it in capitals. One with a capital in the list is only found so. */
function ways(word: string, small: boolean): string {
  if (/\p{Lu}/u.test(word)) return escaped(word);
  const written = word.split(' ').map((part) => {
    const first = Array.from(part)[0] ?? '';
    if (!/^\p{L}$/u.test(first)) return escaped(part);
    const rest = escaped(part.slice(first.length));
    const large = first.toUpperCase();
    return small ? `[${first}${large}]${rest}` : large + rest;
  });
  return `${written.join(`${SPACE}+`)}|${escaped(word.toUpperCase())}`;
}

const lengthOf = (word: string): number => Array.from(word).length;

const choice = (name: string, words: string, small: boolean): string =>
  list(words)
    .sort((a, b) => lengthOf(b) - lengthOf(a) || (a < b ? -1 : 1))
    .map((word) =>
      list(listed.asWritten).includes(name)
        ? word.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&')
        : ways(word, small),
    )
    .join('|');

function pattern(find: string): string {
  let text = find;
  // Parts hold other parts, and never themselves.
  for (let depth = 0; depth < 8 && text.includes('<<'); depth += 1)
    text = text.replace(/<<(\^?)(\w+)>>/g, (_whole, large: string, name: string) =>
      name in parts ? (parts[name] ?? '') : choice(name, lists[name] ?? '', large === ''),
    );
  return text;
}

interface Rule {
  kind: PrivateKind;
  find: RegExp;
  check: string;
  /** Its value may end in the middle of a word. */
  open: boolean;
  /** The group is only for the check: the whole match is the value. */
  whole: boolean;
}

let compiled: Rule[] | undefined;

/** Read when they are first needed: most visits never need them. */
const rules = (): Rule[] =>
  (compiled ??= listed.rules.map((rule) => ({
    kind: rule.kind as PrivateKind,
    find: new RegExp(pattern(rule.find), 'dgmu'),
    check: 'check' in rule ? (rule.check ?? '') : '',
    open: 'open' in rule && rule.open,
    whole: 'whole' in rule && rule.whole,
  })));

const partsOf = (name: string): string[] =>
  list(lists[name] ?? '').flatMap((word) => word.split(' ').map(plain));

const isWord = (letter: string): boolean => /^[\p{L}\p{N}]/u.test(letter);

const before = (text: string, at: number): string => {
  const last = text.charAt(at - 1);
  return /[\uDC00-\uDFFF]/.test(last) ? text.slice(at - 2, at) : last;
};
const after = (text: string, at: number): string =>
  at < text.length ? String.fromCodePoint(text.codePointAt(at) ?? 0) : '';

/** Whether no word goes on over this place. */
const begins = (text: string, at: number): boolean =>
  !(isWord(before(text, at)) && isWord(after(text, at)));

/** `Peeters-Jansen` in small letters, without what stands around it. */
const plain = (word: string): string =>
  word.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '').toLowerCase();

const titles = new Set(partsOf('salutation'));
const notNames = new Set([...list(listed.notNames), ...titles, ...partsOf('particle')]);
const nameFields = new Set(list(lists.nameField ?? ''));
const noSecrets = new Set(list(listed.noSecrets));
const ibans = new Map(
  listed.ibanLengths.split(' ').map((one) => [one.slice(0, 2), Number(one.slice(2))]),
);

const digits = (text: string): number[] => (text.match(/[0-9]/g) ?? []).map(Number);
/** The rest of a long number, digit by digit: it can be too long for one. */
const rest = (all: readonly number[], by: number): number =>
  all.reduce((sum, digit) => (sum * 10 + digit) % by, 0);
const amount = (all: readonly number[]): number =>
  all.reduce((sum, digit) => sum * 10 + digit, 0);

/** Whether a number starts like a date: 24-12-2026 14:30. */
function looksLikeADate(text: string): boolean {
  const [day = '', month = '', year = ''] = text
    .split(/[^0-9]+/)
    .filter((part) => part !== '');
  const is = (part: string, most: number): boolean =>
    /^\d{1,2}$/.test(part) && Number(part) <= most;
  return is(day, 31) && is(month, 12) && /^(?:19|20)\d\d$/.test(year);
}

type Place = [start: number, end: number];

/** The place of the value, when it really is one. */
function checked(
  text: string,
  check: string,
  [start, end]: Place,
  group: string,
  found: readonly Found[],
): Place | undefined {
  const value = text.slice(start, end);
  const all: Place = [start, end];
  const when = (good: boolean): Place | undefined => (good ? all : undefined);
  const count = digits(value).length;
  const goesOn = /^[:.,][0-9]/.test(text.slice(end, end + 2));
  switch (check) {
    case '':
      return all;
    case 'secret':
    case 'code': {
      const good =
        new Set(value).size > 1 &&
        !/^[{<$]/.test(value) &&
        !noSecrets.has(value.toLowerCase()) &&
        (check === 'secret' || count > 0);
      return good ? [start, start + value.replace(/[.)*_`]+$/, '').length] : undefined;
    }
    case 'opaque':
      return when(
        value
          .split(/[-_]/)
          .some(
            (part) =>
              part.length >= 24 &&
              !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(part) &&
              /[0-9]/.test(part) &&
              /[A-Za-z]/.test(part),
          ),
      );
    case 'mail': {
      const last = value.split('.').at(-1)?.toLowerCase() ?? '';
      return when(
        /^\p{L}{2,}$/u.test(last) &&
          !['png', 'jpg', 'jpeg', 'gif', 'svg', 'webp'].includes(last) &&
          !value.startsWith('git@'),
      );
    }
    case 'phone':
      return when(count >= 8 && count <= 15 && !goesOn);
    case 'homePhone':
      // The middle of a longer number begins with 0 as well.
      return when(
        count >= 9 &&
          count <= 12 &&
          !/[0-9][.\-/]$/.test(text.slice(Math.max(0, start - 2), start)) &&
          !goesOn &&
          !looksLikeADate(value),
      );
    // Spain writes its numbers without a 0 in front.
    case 'phone9':
      return when(count === 9 && !goesOn);
    case 'phoneNamed':
      return when(count >= 6 && count <= 15 && !looksLikeADate(value));
    case 'nir': {
      // The two halves of Corsica have a letter.
      const number = digits(value.replace('2A', '19').replace('2B', '18'));
      const month = amount(number.slice(3, 5));
      return when(
        number.length === 15 &&
          ((month >= 1 && month <= 12) || (month >= 20 && month <= 42) || month >= 50) &&
          97 - rest(number.slice(0, 13), 97) === amount(number.slice(13)),
      );
    }
    // The number of an identity card in Spain, or of a foreigner there.
    case 'dni': {
      const first = value.startsWith('Y') ? '1' : value.startsWith('Z') ? '2' : '';
      const letter = 'TRWAGMYFPDXBNJZSQVHLCKE'[amount(digits(first + value)) % 23] ?? '';
      return when(value.endsWith(letter));
    }
    // The number of a company in Spain. Its last place is a digit or the
    // letter for that digit.
    case 'cif': {
      const plain = value.replaceAll('-', '');
      const sum = digits(plain.slice(1, 8)).reduce(
        (all, digit, place) =>
          all +
          (place % 2 === 0 ? Math.floor((digit * 2) / 10) + ((digit * 2) % 10) : digit),
        0,
      );
      const last = (10 - (sum % 10)) % 10;
      return when(plain[8] === String(last) || plain[8] === 'JABCDEFGHI'[last]);
    }
    case 'belgianCompany': {
      const number = digits(value);
      return when(
        (count === 9 || count === 10) &&
          (value.startsWith('BE') || (count === 10 && value.split('.').length === 3)) &&
          97 - rest(number.slice(0, -2), 97) === amount(number.slice(-2)),
      );
    }
    // Spring 2026 is not a street.
    case 'street':
      return when(!/^(?:19|20)\d\d$/.test(group.trim()));
    case 'townLine': {
      const line = text.slice(0, start).replace(/[ \t\u00a0]+$/, '');
      if (!line.endsWith('\n')) return undefined;
      const above = line.slice(0, -1).replace(/[\r ,\t]+$/, '').length;
      return when(found.some((one) => one.kind === 'address' && one.end === above));
    }
    case 'line': {
      const line = value.replace(/[ \t\r*_',\u00a0]+$/, '');
      const good =
        !line.includes('@') &&
        !line.includes('//') &&
        !/^[{[$]/.test(line) &&
        /\p{L}/u.test(line);
      return good ? [start, start + line.length] : undefined;
    }
    case 'ipv4': {
      const numbers = value.split('.').map(Number);
      return when(
        numbers.length === 4 &&
          numbers.every((part) => part <= 255) &&
          numbers[0] !== 0 &&
          numbers[0] !== 127 &&
          !goesOn,
      );
    }
    case 'ipv6': {
      const groups = value.split(':').filter((part) => part !== '').length;
      const gaps = value.split('::').length - 1;
      return when(
        count > 0 &&
          !value.includes(':::') &&
          (gaps === 0
            ? groups === 8 && !value.startsWith(':') && !value.endsWith(':')
            : gaps === 1 && groups >= 2 && groups <= 7),
      );
    }
    case 'person':
    case 'greeted': {
      const name = aName(text, start, end, check === 'greeted');
      const isBig = (value: string): boolean => {
        const words = value.split(/\s+/);
        const big = (word: string): boolean => /\p{Lu}/u.test(word);
        return big(words.at(-1) ?? '') && words.every((w) => big(w) || lengthOf(w) <= 3);
      };
      // `"name": "…"` in JSON is just as often the name of a thing.
      return name &&
        /"name"\s*:\s*"$/.test(text.slice(0, start)) &&
        !isBig(text.slice(...name))
        ? undefined
        : name;
    }
    default:
      return undefined;
  }
}

/** What of this place is a name: without "Mr" before it and "Team" after it. */
function aName(
  text: string,
  start: number,
  end: number,
  greeted = false,
): Place | undefined {
  const value = text.slice(start, end);
  let words = [...value.matchAll(/\S+/g)].map((hit) => ({ at: hit.index, word: hit[0] }));
  // "Name: Jan Peeters Phone: 0475 12 34 56", but not "Dear Mr Peeters:"
  if (!greeted && /^\s*[:=]/.test(text.slice(end))) words.pop();
  // "Guest: Anna Peeters. She arrives late."
  const ends = words.findIndex(
    ({ word }) =>
      word.endsWith('.') &&
      (word.match(/\p{L}/gu) ?? []).length >= 3 &&
      !titles.has(plain(word)),
  );
  if (ends >= 0) words = words.slice(0, ends + 1);
  const saysNothing = (word: string): boolean =>
    plain(word) === '' || notNames.has(plain(word));
  const nothing = words.every(({ word }) => saysNothing(word));
  // "van der Berg" keeps its small words.
  const first = words.findIndex(
    ({ word }) => !saysNothing(word) || (!/\p{Lu}/u.test(word) && !nothing),
  );
  const last = words.reduce(
    (at, { word }, index) => (saysNothing(word) ? at : index),
    -1,
  );
  if (first < 0 || last < first || last - first >= 5) return undefined;
  const name = words.slice(first, last + 1);
  if (!name.some(({ word }) => (word.match(/\p{L}/gu) ?? []).length >= 2))
    return undefined;
  const from = name[0]?.at ?? 0;
  const to = name.at(-1) ?? { at: 0, word: '' };
  let kept = value
    .slice(from, to.at + to.word.length)
    .replace(/^[^\p{L}\p{N}.]+|[^\p{L}\p{N}.]+$/gu, '');
  const begin = start + from + value.slice(from).indexOf(kept);
  // The dot of an initial stays, the one of a sentence does not.
  if (lengthOf(kept.split(/[ .]/).at(-2) ?? '') !== 1) kept = kept.replace(/\.+$/, '');
  return [begin, begin + kept.length];
}

function byRule(text: string, rule: Rule, found: Found[]): void {
  let at = 0;
  while (at <= text.length) {
    rule.find.lastIndex = at;
    const hit = rule.find.exec(text);
    const [whole, group = whole] = hit?.indices ?? [];
    if (whole === undefined || group === undefined) return;
    if (!begins(text, whole[0])) {
      // Every other start in the same word is one in its middle too.
      const word = /^[\p{L}\p{N}]+/u.exec(text.slice(whole[0]))?.[0] ?? '';
      at = whole[0] + Math.max(1, word.length);
      continue;
    }
    const place = checked(
      text,
      rule.check,
      rule.whole ? whole : group,
      text.slice(...group),
      found,
    );
    let good = place;
    // "London NW" of "London NW1 6XE"
    if (good !== undefined && rule.kind === 'address' && !rule.open) {
      const [start, end] = good;
      if (!begins(text, end)) {
        const value = text.slice(start, end);
        const kept = value.slice(0, Math.max(0, value.search(/\s\S*$/)));
        good = [start, start + kept.replace(/[^\p{L}\p{N}]+$/u, '').length];
      }
    }
    if (
      good !== undefined &&
      good[0] < good[1] &&
      (rule.open || (begins(text, good[0]) && begins(text, good[1])))
    ) {
      found.push({ kind: rule.kind, start: good[0], end: good[1] });
      at = Math.max(good[1], whole[0] + 1);
    }
    // "Frau Dr. Beispiel": what follows can begin in the value.
    else at = group[0] > whole[0] ? group[0] : Math.max(whole[1], whole[0] + 1);
  }
}

/** The cells below a heading such as "Guest" in a list of a spreadsheet. */
function columns(text: string, found: Found[]): void {
  const lines = [...text.matchAll(/[^\n]*\n|[^\n]+$/g)].map((hit) => ({
    at: hit.index,
    line: hit[0].replace(/[\r\n]+$/, ''),
  }));
  for (let index = 0; index < lines.length; index += 1) {
    const heading = lines[index]?.line ?? '';
    for (const sign of [';', '\t', '|', ',']) {
      const cells = heading.split(sign);
      if (cells.length === 1) continue;
      const fields = cells.flatMap((cell, field) =>
        nameFields.has(
          cell
            .trim()
            .replace(/^["*']+|["*']+$/g, '')
            .toLowerCase()
            .trim(),
        )
          ? [field]
          : [],
      );
      if (fields.length === 0) continue;
      for (index += 1; index < lines.length; index += 1) {
        const { at, line } = lines[index] ?? { at: 0, line: '' };
        const row = line.split(sign);
        // Only the same number of cells is a row of this list.
        if (row.length !== cells.length) {
          if (line.trim() === '') break;
          continue;
        }
        let start = at;
        for (const [field, cell] of row.entries()) {
          const name = cell.replace(/^[^\p{L}.]+|[^\p{L}.]+$/gu, '');
          if (
            fields.includes(field) &&
            (name.match(/\p{L}/gu) ?? []).length >= 2 &&
            !/[0-9]/.test(name)
          ) {
            const from = start + cell.indexOf(name);
            const place = aName(text, from, from + name.length);
            if (place) found.push({ kind: 'person', start: place[0], end: place[1] });
          }
          start += cell.length + 1;
        }
      }
      break;
    }
  }
}

/** A bank account whose country and check digits stand around this place. */
function iban(text: string, firstDigit: number): Place | undefined {
  const start = firstDigit - 2;
  const length = start < 0 ? 0 : ibans.get(text.slice(start, firstDigit).toUpperCase());
  if (length === undefined || length === 0 || isWord(before(text, start)))
    return undefined;
  let number = '';
  let end = start;
  let gap = false;
  for (let at = start; at < text.length && number.length < length; at += 1) {
    const letter = text.charAt(at);
    if (/[0-9A-Za-z]/.test(letter)) {
      number += letter.toUpperCase();
      end = at + 1;
      gap = false;
    } else if (gap || !/[ \-\u00a0\u202f]/.test(letter) || number.length < 4) break;
    else gap = true;
  }
  const next = text.slice(end);
  if (number.length < length) {
    // The end of an excerpt cut it off. What is left still says a lot.
    const cut = next === '' || next.startsWith('…') || next.startsWith('...');
    const mostly = digits(number).length + 4 >= number.length;
    return cut && number.length >= 10 && mostly ? [start, end] : undefined;
  }
  if (isWord(after(text, end))) return undefined;
  const value = Array.from(number.slice(4) + number.slice(0, 4)).reduce((sum, letter) => {
    const one = Number.parseInt(letter, 36);
    return (sum * (one > 9 ? 100 : 10) + one) % 97;
  }, 0);
  return value === 1 ? [start, end] : undefined;
}

function isCard(number: readonly number[]): boolean {
  const start = amount(number.slice(0, 2));
  const between = (from: number, to: number): boolean => start >= from && start <= to;
  const known =
    number.length === 14
      ? [30, 36, 38, 39].includes(start)
      : number.length === 15
        ? [34, 37].includes(start)
        : number.length === 16
          ? between(22, 27) || start === 35 || between(40, 65)
          : number.length === 19 && (between(40, 49) || between(60, 65));
  // Every second digit from the right counts double.
  const sum = number.reduce((all, digit, at) => {
    const twice = digit * 2;
    const even = (number.length - 1 - at) % 2 === 0;
    return all + (even ? digit : twice > 9 ? twice - 9 : twice);
  }, 0);
  return known && sum % 10 === 0;
}

/** Rijksregisternummer, also of somebody born after 1999. */
function isBelgian(number: readonly number[]): boolean {
  const base = amount(number.slice(0, 9));
  return (
    number.length === 11 &&
    amount(number.slice(2, 4)) % 20 <= 12 &&
    amount(number.slice(4, 6)) <= 31 &&
    base > 0 &&
    [base, 2_000_000_000 + base].some(
      (one) => 97 - (one % 97) === amount(number.slice(9)),
    )
  );
}

/** Burgerservicenummer. One in eleven numbers passes, so the text has to name it. */
const isDutch = (number: readonly number[]): boolean =>
  number.length === 9 &&
  amount(number) > 0 &&
  number.reduce((sum, digit, at) => sum + digit * (at === 8 ? -1 : 9 - at), 0) % 11 === 0;

/** Steuerliche Identifikationsnummer. */
function isGerman(number: readonly number[]): boolean {
  if (number.length !== 11 || number[0] === 0) return false;
  const first = number.slice(0, 10);
  const more = Array.from(
    { length: 10 },
    (_, digit) => first.filter((one) => one === digit).length,
  ).filter((count) => count > 1);
  if (more.length !== 1 || (more[0] ?? 0) > 3) return false;
  const product = first.reduce(
    (last, digit) => (((digit + last) % 10 || 10) * 2) % 11,
    10,
  );
  return number[10] === (11 - product) % 10;
}

/** Numbers that people write with spaces or dots. */
function numbers(text: string, wanted: (kind: PrivateKind) => boolean): Found[] {
  const found: Found[] = [];
  const groups = [...text.matchAll(/[0-9]+/g)].map((hit): Place => [
    hit.index,
    hit.index + hit[0].length,
  ]);
  const lower = text.toLowerCase();
  const saysBsn = list(listed.bsnWords).some((word) => lower.includes(word));
  let done = 0;
  for (const [index, [start]] of groups.entries()) {
    const account = wanted('iban') ? iban(text, start) : undefined;
    if (account) found.push({ kind: 'iban', start: account[0], end: account[1] });
    const earlier = before(text, start);
    if (start < done || isWord(earlier) || earlier === '+') continue;
    let length = 0;
    let longest: Found | undefined;
    for (const [step, [from, to]] of groups.slice(index, index + 10).entries()) {
      if (
        step > 0 &&
        !/^[ .\-/\u00a0\u202f]$/.test(text.slice(groups[index + step - 1]?.[1], from))
      )
        break;
      length += to - from;
      if (length > 19) break;
      if (isWord(after(text, to))) continue;
      const value = digits(text.slice(start, to));
      const spaced = !/[./]/.test(text.slice(start, to));
      const kind =
        wanted('card') && spaced && isCard(value)
          ? 'card'
          : wanted('nationalNumber') &&
              (isBelgian(value) ||
                (isGerman(value) && spaced) ||
                (saysBsn && isDutch(value)))
            ? 'nationalNumber'
            : undefined;
      if (kind !== undefined) longest = { kind, start, end: to };
    }
    if (longest) {
      found.push(longest);
      done = longest.end;
    }
  }
  return found;
}

interface KnownText {
  kind: PrivateKind;
  words: string[];
  /** As it is written, when only that counts: "Will" is not "will". */
  exact?: string;
}

const tokens = (text: string): Place[] =>
  [...text.matchAll(/[\p{L}\p{N}]+/gu)].map((hit) => [
    hit.index,
    hit.index + hit[0].length,
  ]);

/** Texts that are known already, found again wherever they stand. */
class Known {
  private readonly first = new Map<string, KnownText[]>();

  add(text: string, kind: PrivateKind, exact = false): void {
    const words = tokens(text).map((place) => text.slice(...place).toLowerCase());
    const first = words[0];
    // One letter would hide half of a text.
    if (first === undefined || lengthOf(words.join('')) < 2) return;
    const all = this.first.get(first) ?? [];
    all.push({ kind, words, ...(exact ? { exact: text } : {}) });
    // The longest first.
    all.sort((a, b) => b.words.length - a.words.length);
    this.first.set(first, all);
  }

  /** A whole name, and each part of it that is a name by itself. */
  addPerson(name: string): void {
    this.add(name, 'person');
    const all = name.split(/\s+/).filter((part) => part !== '');
    if (all.length < 2) return;
    for (const one of all) {
      const part = one.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
      if (
        lengthOf(part) >= 3 &&
        /^\p{Lu}/u.test(part) &&
        !notNames.has(part.toLowerCase())
      )
        this.add(part, 'person', true);
    }
  }

  spots(text: string, found: Found[]): void {
    if (this.first.size === 0) return;
    const places = tokens(text);
    for (let index = 0; index < places.length; index += 1) {
      const hit = this.at(text, places, index);
      if (hit === undefined) continue;
      found.push(hit.found);
      index += hit.count - 1;
    }
  }

  private at(
    text: string,
    places: readonly Place[],
    index: number,
  ): { found: Found; count: number } | undefined {
    const word = text.slice(...(places[index] ?? [0, 0])).toLowerCase();
    // "Peters Rechnung" is about Peter.
    const owner = word.endsWith('s') && lengthOf(word) >= 4 ? [word.slice(0, -1)] : [];
    for (const known of [word, ...owner].flatMap((one) => this.first.get(one) ?? [])) {
      const count = known.words.length;
      const run = places.slice(index, index + count);
      const same = run.every(([from, to], at) => {
        const own = text.slice(from, to).toLowerCase();
        const between = text.slice(run[at - 1]?.[1] ?? from, from);
        const wanted = known.words[at] ?? '';
        return (
          lengthOf(between) <= 3 &&
          // The own words can have a comma themselves.
          (known.kind === 'ownWord' || !/[\n,;]/.test(between)) &&
          (own === wanted || (at === count - 1 && own === `${wanted}s`))
        );
      });
      const [start] = run[0] ?? [0];
      const [from, to] = run.at(-1) ?? [0, 0];
      if (!same || run.length !== count) continue;
      const end = text.slice(from, to).toLowerCase() === known.words.at(-1) ? to : to - 1;
      const here = text.slice(start, end);
      if (
        known.exact === undefined ||
        here === known.exact ||
        here === known.exact.toUpperCase()
      )
        return { found: { kind: known.kind, start, end }, count };
    }
    return undefined;
  }
}

/** Overlapping places become one, of the kind that says most. */
export function merged(found: readonly Found[]): Found[] {
  const order = (kind: PrivateKind): number => RANK.indexOf(kind);
  const all: Array<{ one: Found; longest: number }> = [];
  for (const one of [...found].sort(
    (a, b) => a.start - b.start || b.end - a.end || order(a.kind) - order(b.kind),
  )) {
    const length = one.end - one.start;
    const last = all.at(-1);
    if (last === undefined || one.start >= last.one.end) {
      all.push({ one: { ...one }, longest: length });
      continue;
    }
    const more =
      length > last.longest ||
      (length === last.longest && order(one.kind) < order(last.one.kind));
    if ((more && last.one.kind !== 'secret') || one.kind === 'secret') {
      last.one.kind = one.kind;
      last.longest = length;
    }
    last.one.end = Math.max(last.one.end, one.end);
  }
  return all.map(({ one }) => one);
}

/** Every private text that the rules find, in the order of the text. */
export function findPrivate(
  text: string,
  ownWords: readonly string[] = [],
  shown: readonly PrivateKind[] = [],
): Found[] {
  const wanted = (kind: PrivateKind): boolean => !shown.includes(kind);
  if (text.trim() === '') return [];
  const found: Found[] = [];
  if (wanted('ownWord')) {
    const own = new Known();
    for (const word of ownWords) own.add(word.trim(), 'ownWord');
    own.spots(text, found);
  }
  found.push(...numbers(text, wanted));
  for (const rule of rules()) if (wanted(rule.kind)) byRule(text, rule, found);
  if (wanted('person')) {
    columns(text, found);
    // The same person further on, also with only a part of the name.
    const people = new Known();
    for (const one of found)
      if (one.kind === 'person') people.addPerson(text.slice(one.start, one.end));
    people.spots(text, found);
  }
  return merged(found);
}
