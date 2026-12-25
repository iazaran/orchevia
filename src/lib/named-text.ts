/**
 * A text with `{{node.a1.output}}` in it, as a person reads it: with
 * `[Result: Outline the post]` in that place. Only the field shows the names;
 * the workflow keeps its codes.
 */

export interface NamedValue {
  /** `{{…}}` */
  value: string;
  label: string;
}

const CODE = /(\\?)\{\{\s*([^{}]+?)\s*\}\}/g;
const inBrackets = ({ label }: NamedValue): string => `[${label}]`;

/** Those that one name stands for. Two steps with one name keep their codes. */
function clear(values: readonly NamedValue[]): NamedValue[] {
  const often = new Map<string, number>();
  for (const { label } of values) often.set(label, (often.get(label) ?? 0) + 1);
  return values.filter(({ label }) => often.get(label) === 1);
}

/** Whether somebody wrote such a name as a plain text. It has to stay one. */
const saysName = (text: string, values: readonly NamedValue[]): boolean =>
  clear(values).some((one) => text.includes(inBrackets(one)));

/** A value in a text with names: its place there, and its code. */
interface Mark {
  start: number;
  name: string;
  code: string;
}

/** The text as it is shown, and the values in it. A text that says such a name
 * itself shows the codes. */
function read(
  text: string,
  values: readonly NamedValue[],
): { shown: string; marks: Mark[] } {
  if (!text.includes('{{') || saysName(text, values)) return { shown: text, marks: [] };
  const known = clear(values);
  const marks: Mark[] = [];
  let shown = '';
  let from = 0;
  for (const found of text.matchAll(CODE)) {
    const [code, escaped, name = ''] = found;
    const value = known.find((one) => one.value === `{{${name}}}`);
    if (value === undefined || escaped !== '') continue;
    shown += text.slice(from, found.index);
    marks.push({ start: shown.length, name: inBrackets(value), code });
    shown += inBrackets(value);
    from = found.index + code.length;
  }
  return { shown: shown + text.slice(from), marks };
}

const endOf = ({ start, name }: Mark): number => start + name.length;

/** The text with names, or as it is when it could not be read back. */
export const withNames = (text: string, values: readonly NamedValue[]): string =>
  read(text, values).shown;

/** What a field showed before, and what the workflow kept of it. Undo brings a
 * whole text back, with its values. */
export type Earlier = Map<string, string>;
const MOST_EARLIER = 100;

/** What was copied or cut in one of these fields. Put in again as it was, its
 * values are values again. */
let copied: { shown: string; marks: Mark[] } | null = null;

/** The person copies or cuts this part of the text. */
export function copyNames(
  text: string,
  values: readonly NamedValue[],
  from: number,
  to: number,
): void {
  const { shown, marks } = read(text, values);
  copied = {
    shown: shown.slice(from, to),
    marks: marks
      .filter((mark) => mark.start >= from && endOf(mark) <= to)
      .map((mark) => ({ ...mark, start: mark.start - from })),
  };
}

/**
 * What the workflow keeps when a person changed the shown text to `edited`. The
 * values that stood there stay values. A name that somebody writes or pastes is
 * a text like any other: somebody else may have written it.
 */
export function withEdit(
  before: string,
  edited: string,
  values: readonly NamedValue[],
  earlier: Earlier,
): string {
  const { shown, marks } = read(before, values);
  const again = earlier.get(edited);
  earlier.delete(shown);
  earlier.set(shown, before);
  const [oldest] = earlier.keys();
  if (earlier.size > MOST_EARLIER && oldest !== undefined) earlier.delete(oldest);
  if (again !== undefined) return again;
  const most = Math.min(shown.length, edited.length);
  let first = 0;
  while (first < most && shown[first] === edited[first]) first += 1;
  let last = 0;
  while (last < most - first && shown.at(-1 - last) === edited.at(-1 - last)) last += 1;
  const moved = edited.length - shown.length;
  const kept: Mark[] = [];
  for (const mark of marks)
    if (endOf(mark) <= first) kept.push(mark);
    else if (mark.start >= shown.length - last)
      kept.push({ ...mark, start: mark.start + moved });
  if (copied !== null && edited.slice(first, edited.length - last) === copied.shown)
    for (const mark of copied.marks) kept.push({ ...mark, start: mark.start + first });
  let out = '';
  let from = 0;
  for (const mark of kept.sort((a, b) => a.start - b.start)) {
    out += edited.slice(from, mark.start) + mark.code;
    from = endOf(mark);
  }
  return out + edited.slice(from);
}
