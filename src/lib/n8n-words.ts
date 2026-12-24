/**
 * The expressions of n8n that Orchevia can follow. Everything else is named to
 * the person and stops the step that uses it: nobody guesses what it meant.
 */

/** The value that an expression reads. */
export type Reads =
  /** A field of the item that comes in (`node` is not set), or of a node by its
   * name. An empty path is the whole item. */
  | { node?: string; path: string }
  /** A value of the run that has the same name here. */
  | { run: string };

/** Longer than any expression that this can follow. */
const MAX_EXPRESSION = 2_000;

/** `.a.b[0]['c d']` as `a.b[0].c d`. Null for anything that is more than that. */
function readPath(text: string): string | null {
  let path = '';
  let rest = text;
  while (rest !== '') {
    const step =
      /^\??\.([A-Za-z_$][\w$]*)|^\[\s*'([^'\\]{1,200})'\s*\]|^\[\s*"([^"\\]{1,200})"\s*\]|^\[\s*(\d{1,6})\s*\]/.exec(
        rest,
      );
    if (step === null) return null;
    const [whole, dotted, single, double, index] = step;
    const name = dotted ?? single ?? double;
    if (name !== undefined) {
      // A path here is written with dots and brackets.
      if (/[.[\]{}]/.test(name) || name.trim() !== name) return null;
      path += path === '' ? name : `.${name}`;
    } else path += `[${index ?? '0'}]`;
    rest = rest.slice(whole.length);
  }
  return path;
}

/** A JS string as written in the file. */
function nameOf(literal: string): string | null {
  const inner = literal.slice(1, -1);
  if (literal.startsWith("'")) return inner.includes('\\') ? null : inner;
  try {
    const parsed: unknown = JSON.parse(literal);
    return typeof parsed === 'string' ? parsed : null;
  } catch {
    return null;
  }
}

const NODE =
  /^\$(?:node\[\s*|\(\s*)("(?:[^"\\]|\\.)*"|'[^']*')\s*[\])]\s*(?:\.(?:item|first\(\)|last\(\)))?\.json(?![\w$])/;
const ITEM = /^\$(?:json|input\.(?:item|first\(\)|last\(\))\.json)(?![\w$])/;
const TODAY =
  /^\$(?:now|today)\.(?:toISODate\(\)|(?:format|toFormat)\(\s*(['"])yyyy-MM-dd\1\s*\))$/;

/**
 * The export of Orchevia writes values as `String(<path> ?? "")`, and this
 * behind it inside single quotes: every single quote becomes `'\''`, so the
 * value stays one word. No literal quote appears in the expression itself.
 */
export const ONE_WORD = '.replaceAll("\\u0027", "\\u0027\\\\\\u0027\\u0027")';

/** What the inside of `{{ }}` reads, or null when it does more than read. */
export function readExpression(inner: string): Reads | null {
  if (inner.length > MAX_EXPRESSION) return null;
  let text = inner.trim();
  // Anything else that is done to the text would be lost.
  const own = /^String\((.+?)\s*\?\?\s*""\)(.*)$/.exec(text);
  if (own?.[1] !== undefined && ['', ONE_WORD].includes(own[2] ?? ''))
    text = own[1].trim();
  if (TODAY.test(text)) return { run: 'run.date' };
  if (text === '$execution.id') return { run: 'run.id' };
  if (text === '$workflow.name') return { run: 'workflow.name' };
  const all = /^JSON\.stringify\(\s*([^,]*?)\s*(?:,[^()]*)?\)$/.exec(text)?.[1];
  const whole = all ?? /^([\s\S]*)\.toJsonString\(\)$/.exec(text)?.[1];
  if (whole !== undefined) text = whole;
  const node = NODE.exec(text);
  const found = node ?? ITEM.exec(text);
  if (found === null) return null;
  const path = readPath(text.slice(found[0].length));
  if (path === null || (path === '') !== (whole !== undefined)) return null;
  if (node === null) return { path };
  const name = nameOf(node[1] ?? '');
  return name === null ? null : { node: name, path };
}

/** The parts of a parameter: plain text, and what is between `{{` and `}}`. */
export function expressionParts(text: string): { text: string; inner?: string }[] {
  const parts: { text: string; inner?: string }[] = [];
  let at = 0;
  for (;;) {
    const open = text.indexOf('{{', at);
    const close = open < 0 ? -1 : text.indexOf('}}', open + 2);
    if (close < 0) break;
    if (open > at) parts.push({ text: text.slice(at, open) });
    parts.push({
      text: text.slice(open, close + 2),
      inner: text.slice(open + 2, close),
    });
    at = close + 2;
  }
  if (at < text.length) parts.push({ text: text.slice(at) });
  return parts;
}

/** Text that no variable of Orchevia can hide in. */
export const inert = (text: string): string =>
  text.replaceAll('{{', '[[').replaceAll('}}', ']]');

/** A quoted text that could be a key. */
const LONG_WORD = /(["'`])[\w\-./+=]{20,}\1/g;

/** An expression as the person can find it in n8n, without a key in it. */
export function shown(expression: string): string {
  const line = expression.replace(/\s+/g, ' ').trim().replace(LONG_WORD, '$1…$1');
  return line.length <= 160 ? line : `${line.slice(0, 159)}…`;
}

/** Whether a text holds the value of a key or password, as far as one can tell. */
export const holdsKey = (text: string): boolean =>
  /(?:authorization|bearer|api[-_]?key|token|secret|passw(?:or)?d|pwd)["']?\s*[:=\s]\s*["']?(?![\s$"'{])[^\s"']{6,}/i.test(
    text,
  ) || /:\/\/[^/\s:@{}$]{1,200}:[^/\s@{}$]{1,200}@/.test(text);
