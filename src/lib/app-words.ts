/**
 * What a person means when they look for an app or for something that it does:
 * the names of apps, other products that people ask for, and everyday questions
 * in the five languages, whatever the language of the app is. The words are in
 * `app-words.json`, so they are not translated (v1.3.0).
 */
import type { McpCategory } from './integrations';
import list from './app-words.json';

/** A product without a ready action, and the setup for an AI step if there is one. */
export interface OtherApp {
  name: string;
  /** The id of a ready MCP setup. */
  setup: string | null;
  /** Business apps of the same kind. They are not offered in its place. */
  like: readonly string[];
}

/** One thing that was asked for: every word that the catalog can have for it. */
export interface AskedWord {
  any: readonly string[];
  /** It says how, not what, such as “list”, “new” or “unpaid”. */
  beside: boolean;
  /** It changes something. In “add the visitor to my contacts” it `puts` a thing
   * into another one, and the other one is what counts. */
  verb?: 'puts' | 'makes';
  /** The business app that this word names. */
  app?: string;
}

export interface Asked {
  words: AskedWord[];
  /** The business apps that are named. */
  named: string[];
  others: OtherApp[];
  /** Values for the fields of an action, such as `overdue`. */
  fill: Readonly<Record<string, string>>;
  /** Business apps from where this language is spoken. */
  near: readonly string[];
  /** Dutch and German: “eine Rechnung für Anna schreiben”. */
  verbLast: boolean;
}

const SPOKEN = ['en', 'fr', 'nl', 'de', 'es'] as const;
type Spoken = (typeof SPOKEN)[number];
/** A word that is not finished counts from this many letters on. */
const TYPING = 5;

export const plainWords = (text: string): string[] =>
  text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replaceAll('ß', 'ss')
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word !== '');
const parts = (text: string): string[] =>
  text
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part !== '');

interface Entry {
  words: string[];
  app?: string;
  other?: OtherApp;
  means?: string[][];
  fill?: Record<string, string>;
  verb?: 'puts' | 'makes';
  language?: Spoken;
}
type WordRow = {
  for: string;
  beside?: boolean;
  verb?: 'puts' | 'makes';
  fill?: Record<string, string>;
} & Partial<Record<Spoken, string>>;
const KINDS: Record<string, { under: string; apps: string }> = list.kinds;
const ROWS = list.words as WordRow[];
const inKind = (kind: string): string[] => parts(KINDS[kind]?.apps ?? '');
const groups = (text: string): string[][] =>
  text.split(' ').map((group) => group.split('|'));

export const OTHER_APPS: readonly OtherApp[] = list.others.map(
  (other: { name: string; words: string; kinds: string; setup?: string }) => ({
    name: other.name,
    setup: other.setup ?? null,
    like: [...new Set(parts(other.kinds).flatMap(inKind))],
  }),
);

/** The other names of a business app, for a search over names. */
export const appNames = (app: string): string[] => [
  ...parts((list.names as Record<string, string>)[app] ?? ''),
  ...parts((list.searchOnly as Record<string, string>)[app] ?? ''),
];

/** The kinds of app under which a business app is listed. */
export const appCategories = (app: string): McpCategory[] => [
  ...new Set(
    Object.values(KINDS)
      .filter(({ apps }) => parts(apps).includes(app))
      .map(({ under }) => under as McpCategory),
  ),
];

/** Words that say how: the actions of every app have them. */
const BESIDE = new Set(
  ROWS.filter((row) => row.beside === true).flatMap((row) => groups(row.for).flat()),
);
const SMALL = new Set(
  SPOKEN.flatMap((one) => parts(list.small[one]).flatMap(plainWords)),
);

/** Words that turn the next ones around, as in “not overdue”. */
const WITHOUT = new Set(
  SPOKEN.flatMap((one) => parts(list.without[one]).map((words) => plainWords(words)[0])),
);
/** How many words can stand between: “not more than 30 days overdue” has too
 * many, and says something else. */
const NEAR = 3;

/** By their first word, the longest first. */
function byFirstWord(entries: Entry[]): Map<string, Entry[]> {
  const found = new Map<string, Entry[]>();
  for (const entry of entries) {
    const [first = ''] = entry.words;
    found.set(first, [...(found.get(first) ?? []), entry]);
  }
  for (const same of found.values()) same.sort((a, b) => b.words.length - a.words.length);
  return found;
}
const NAMES = byFirstWord([
  ...Object.entries(list.names).flatMap(([app, names]) =>
    parts(names).map((name) => ({ words: plainWords(name), app })),
  ),
  ...list.others.flatMap(({ words }, at) => {
    const other = OTHER_APPS[at];
    return other === undefined
      ? []
      : parts(words).map((name) => ({ words: plainWords(name), other }));
  }),
]);
const MEANT: Entry[] = ROWS.flatMap((row) =>
  SPOKEN.flatMap((language) =>
    parts(row[language] ?? '').map((words) => ({
      words: plainWords(words),
      means: groups(row.for),
      language,
      ...(row.fill !== undefined && { fill: row.fill }),
      ...(row.verb !== undefined && { verb: row.verb }),
    })),
  ),
);
const MEANINGS = byFirstWord(MEANT);

/** Where the words of `entry` stand from `at` on, with at most `between` others. */
function placesOf(
  words: readonly (string | null)[],
  at: number,
  entry: Entry,
  between: number,
): number[] | null {
  const places: number[] = [];
  let from = at;
  for (const word of entry.words) {
    const most = places.length === 0 ? from : from + between;
    let place = from;
    while (place <= most && words[place] !== word) place += 1;
    if (place > most) return null;
    places.push(place);
    from = place + 1;
  }
  return places;
}

/** Reads a few words or a whole sentence. */
export function askedFor(query: string): Asked {
  const typed = plainWords(query);
  // “To Do” alone is the Microsoft product. In a sentence it can be any task.
  if (typed.join(' ') === 'to do') typed.unshift('microsoft');
  // Short directory aliases like “bill it” or “xlsx” can mean other things in prose.
  for (const [app, names] of Object.entries(list.searchOnly)) {
    if (parts(names).includes(typed.join(' ')))
      return askedFor(
        parts((list.names as Record<string, string>)[app] ?? app)[0] ?? app,
      );
  }
  const left: (string | null)[] = [...typed];
  const found = new Map<number, Entry[]>();
  const take = (index: Map<string, Entry[]>, between: number, least: number): void => {
    for (let at = 0; at < left.length; at += 1) {
      const word = left[at] ?? null;
      if (word === null) continue;
      const hits = (index.get(word) ?? [])
        .filter((entry) => entry.words.length >= least)
        .map((entry) => ({ entry, places: placesOf(left, at, entry, between) }));
      const best = hits.find((hit) => hit.places !== null);
      if (best?.places == null) continue;
      // “facture” is French and nothing else. “contact” is a word of three languages.
      const same = hits.filter(
        (hit) =>
          hit.places !== null && hit.entry.words.length === best.entry.words.length,
      );
      found.set(
        at,
        same.map((hit) => hit.entry),
      );
      for (const place of best.places) left[place] = null;
    }
  };
  take(NAMES, 0, 1);
  take(MEANINGS, 1, 2);
  take(MEANINGS, 0, 1);

  const words: AskedWord[] = [];
  const named: string[] = [];
  const others: OtherApp[] = [];
  let fill: Record<string, string> = {};
  const spoken = new Map<Spoken, number>();
  const add = (word: AskedWord): void => {
    const key = word.any.join('|');
    if (!words.some((one) => one.any.join('|') === key)) words.push(word);
  };
  const last = typed.length - 1;
  typed.forEach((word, at) => {
    let entries = found.get(at);
    if (entries === undefined && left[at] === null) return;
    // Somebody is still typing the last word. In a sentence it is finished.
    const typing = at === last && last < 3 && word.length >= TYPING;
    if (entries === undefined && typing && !SMALL.has(word)) {
      const begun = MEANT.find(
        (entry) => entry.words.length === 1 && entry.words[0]?.startsWith(word) === true,
      );
      if (begun !== undefined) entries = [begun];
    }
    const [entry] = entries ?? [];
    for (const language of new Set((entries ?? []).map((one) => one.language)))
      if (language !== undefined) spoken.set(language, (spoken.get(language) ?? 0) + 1);
    if (entry?.app !== undefined) {
      if (!named.includes(entry.app)) named.push(entry.app);
      add({ any: [entry.app], beside: false, app: entry.app });
    } else if (entry?.other !== undefined) {
      if (!others.includes(entry.other)) others.push(entry.other);
    } else if (entry?.means !== undefined) {
      // No action can leave out what it is asked for, and the opposite would be
      // wrong. So the field stays empty, and the person sees all of them.
      const turned = left
        .slice(Math.max(0, at - NEAR), at)
        .some((before) => before !== null && WITHOUT.has(before));
      if (!turned) fill = { ...fill, ...entry.fill };
      for (const any of entry.means)
        add({
          any,
          beside: any.every((one) => BESIDE.has(one)),
          ...(entry.verb !== undefined && { verb: entry.verb }),
        });
    } else if (!SMALL.has(word) && !/^\d{1,2}$|^\d{4}$/.test(word))
      add({ any: [word], beside: BESIDE.has(word) });
  });
  // Only small words, such as “the”: they are all there is.
  if (words.length === 0 && others.length === 0)
    for (const word of typed) add({ any: [word], beside: false });

  const most = Math.max(0, ...spoken.values());
  const languages = SPOKEN.filter((one) => spoken.get(one) === most && most > 0);
  const language = languages.length === 1 ? (languages[0] ?? 'en') : 'en';
  return {
    words,
    named,
    others,
    fill,
    near: language === 'en' ? [] : parts(list.near[language]),
    verbLast: language === 'nl' || language === 'de',
  };
}
