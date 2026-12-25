/** What differs between two texts (`text_changes` in `crates/core/src/examples.rs`). */
import type { Change } from './examples';

/** The JSON of a text, also inside a fenced block. */
export function jsonIn(text: string): unknown {
  const whole = text.trim();
  const fenced = /^```[^\n]*\n([\s\S]*)```$/.exec(whole);
  const inner = (fenced?.[1] ?? whole).trim();
  if (!/^[[{]/.test(inner)) return undefined;
  try {
    return JSON.parse(inner) as unknown;
  } catch {
    return undefined;
  }
}

interface Field {
  /** `2 › amount` */
  name: string;
  value: unknown;
}

/** Every value of a JSON text by its place, as it is. The place says whether a
 * number counts the items of a list or is the name of a field. */
function fieldsOf(
  value: unknown,
  place: readonly (string | number)[] = [],
  into = new Map<string, Field>(),
): Map<string, Field> {
  if (Array.isArray(value) && value.length > 0)
    value.forEach((one, at) => fieldsOf(one, [...place, at + 1], into));
  else if (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    Object.keys(value).length > 0
  )
    for (const [name, one] of Object.entries(value))
      fieldsOf(one, [...place, name], into);
  else into.set(JSON.stringify(place), { name: place.join(' › '), value });
  return into;
}

const words = (value: unknown): string =>
  typeof value === 'string' ? value.trim() : JSON.stringify(value);

/** The yes and no of a program is something else than the word for it. */
const sameValue = (then: Field, now: Field): boolean =>
  (typeof then.value === 'string') === (typeof now.value === 'string') &&
  words(then.value) === words(now.value);

/** Two values in words. Texts have quotes when nobody could tell them apart
 * without. */
function told(then?: Field, now?: Field): { then?: string; now?: string } {
  const [was, is] = [then && words(then.value), now && words(now.value)];
  const say = was === is ? JSON.stringify : words;
  return {
    ...(then !== undefined && { then: say(then.value) }),
    ...(now !== undefined && { now: say(now.value) }),
  };
}

/** Without what nobody sees: line ends, spaces at the end, empty lines around. */
export const plain = (text: string): string =>
  text
    .trim()
    .split(/\r?\n/)
    .map((line) => line.trimEnd())
    .join('\n');

/** The differences of two texts; for two JSON texts, those of their fields. */
export function textChanges(
  part: Change['part'],
  name: string,
  before: string,
  after: string,
): Change[] {
  const [then, now] = [plain(before), plain(after)];
  if (then === now) return [];
  const [old, fresh] = [jsonIn(then), jsonIn(now)];
  if (old !== undefined && fresh !== undefined) {
    const [a, b] = [fieldsOf(old), fieldsOf(fresh)];
    // The names of fields come before the numbers of items here, too.
    const places = [...new Set([...a.keys(), ...b.keys()])].sort().map((place) => {
      const [was, is] = [a.get(place), b.get(place)];
      return { field: (was ?? is)?.name ?? '', was, is };
    });
    places.sort((x, y) => (x.field < y.field ? -1 : x.field > y.field ? 1 : 0));
    return places
      .filter(
        ({ was, is }) => !(was !== undefined && is !== undefined && sameValue(was, is)),
      )
      .map(({ field, was, is }) => ({
        part,
        name: [name, field].filter((one) => one !== '').join(' › '),
        ...told(was, is),
      }));
  }
  return [{ part, name, ...(then !== '' && { then }), ...(now !== '' && { now }) }];
}
