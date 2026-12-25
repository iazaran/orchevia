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
export const saysName = (text: string, values: readonly NamedValue[]): boolean =>
  clear(values).some((one) => text.includes(inBrackets(one)));

/** The text with names, or as it is when it could not be read back. */
export function withNames(text: string, values: readonly NamedValue[]): string {
  if (!text.includes('{{') || saysName(text, values)) return text;
  const known = clear(values);
  return text.replace(CODE, (whole, escaped: string, name: string) => {
    const found = known.find(({ value }) => value === `{{${name}}}`);
    return found === undefined || escaped !== '' ? whole : inBrackets(found);
  });
}

/** What the workflow keeps of a text with names. */
export function withCodes(text: string, values: readonly NamedValue[]): string {
  let out = text;
  for (const one of clear(values)) out = out.split(inBrackets(one)).join(one.value);
  return out;
}
