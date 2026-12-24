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

/** One value of a JSON text. The number 1 is not the text "1". */
interface Field {
  text: string;
  isText: boolean;
}

/** Every value of a JSON text with its place, such as `2 › amount`. */
function fieldsOf(
  value: unknown,
  place = '',
  into = new Map<string, Field>(),
): Map<string, Field> {
  const below = (name: string): string => (place === '' ? name : `${place} › ${name}`);
  if (Array.isArray(value) && value.length > 0)
    value.forEach((one, at) => fieldsOf(one, below(String(at + 1)), into));
  else if (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    Object.keys(value).length > 0
  )
    for (const [name, one] of Object.entries(value)) fieldsOf(one, below(name), into);
  else if (typeof value === 'string')
    into.set(place, { text: value.trim(), isText: true });
  else into.set(place, { text: JSON.stringify(value), isText: false });
  return into;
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
    const names = [...new Set([...a.keys(), ...b.keys()])];
    names.sort((x, y) => (x < y ? -1 : x > y ? 1 : 0));
    return names.flatMap((field) => {
      const [was, is] = [a.get(field), b.get(field)];
      const alike = was?.text === is?.text;
      if (alike && was?.isText === is?.isText) return [];
      // With quotes, or nobody sees what differs.
      const shown = ({ text, isText }: Field): string =>
        alike && isText ? JSON.stringify(text) : text;
      return [
        {
          part,
          name: [name, field].filter((one) => one !== '').join(' › '),
          ...(was !== undefined && { then: shown(was) }),
          ...(is !== undefined && { now: shown(is) }),
        },
      ];
    });
  }
  return [{ part, name, ...(then !== '' && { then }), ...(now !== '' && { now }) }];
}
