/**
 * The reasons that a list step gives, such as “Nothing fits.”, are written in
 * the language of the results. A comparison with one of them knows it in the
 * other languages too. Twin of `language/reasons.rs`; `src/test/reasons.json`
 * pins both. A browser only has the words of the languages that it uses.
 */
import listed from './reasons.json';
import { LANGUAGES, sentencesOf, shownIn, wholeIn, type Language } from './language';

const MOST = 3000;
const DEEPEST = 3;
const NUMBER = /\{(\d+)\}/;

/** The fixed texts, with the numbers between them. */
function cut(message: string): { fixed: string[]; numbers: number[] } {
  const all = message.split(NUMBER);
  return {
    fixed: all.filter((_, at) => at % 2 === 0),
    numbers: all.filter((_, at) => at % 2 === 1).map(Number),
  };
}
const weight = (message: string): number =>
  cut(message).fixed.reduce((sum, one) => sum + Array.from(one).length, 0);
/** Those that say the most come first. */
const REASONS = [...listed.reasons].sort((a, b) => weight(b) - weight(a));

const told = (reason: string, language: Language): string =>
  wholeIn(language, reason) ?? reason;

/** `Only a part fits` of `Only a part fits: {0}.`. The names behind it are
 * others for each row. */
const beginning = (message: string): string | null =>
  /^([^{]*\S)\s*:\s*\{\d+\}\.?$/.exec(message)?.[1] ?? null;

/** What stands in the numbers of a message, or null when it does not fit. */
function fits(fixed: string[], text: string): string[] | null {
  const [first = '', ...rest] = fixed;
  const last = rest.pop();
  if (last === undefined || !text.startsWith(first)) return null;
  const inside = text.slice(first.length);
  if (!inside.endsWith(last)) return null;
  let left = inside.slice(0, inside.length - last.length);
  const out: string[] = [];
  for (const part of rest) {
    const at = left.indexOf(part);
    if (at < 0) return null;
    out.push(left.slice(0, at));
    left = left.slice(at + part.length);
  }
  return [...out, left];
}

/** The English of a text that is one of the reasons in this language, or
 * several of them. */
function inEnglish(text: string, language: Language, depth = 0): string | null {
  if (depth > DEEPEST) return null;
  const { pieces, between } = sentencesOf(text);
  if (pieces.length > 1) {
    const all = pieces.map((piece) => inEnglish(piece, language, depth + 1));
    if (!all.includes(null))
      return all.map((one, at) => (one ?? '') + (between[at] ?? '')).join('');
  }
  for (const reason of REASONS) {
    const own = told(reason, language);
    if (own === text) return reason;
    const { fixed, numbers } = cut(own);
    const found = fits(fixed, text);
    if (found === null) continue;
    const english = cut(reason);
    return english.fixed
      .map((one, at) => {
        const number = english.numbers[at];
        if (number === undefined) return one;
        const place = numbers.indexOf(number);
        const inner = found[place] ?? '';
        const known = inEnglish(inner, language, depth + 1);
        if (known !== null || !fixed[place + 1]?.startsWith('.'))
          return one + (known ?? inner);
        // The full stop at the end is also the one of the reason in it.
        const whole = inEnglish(`${inner}.`, language, depth + 1);
        return one + (whole?.endsWith('.') === true ? whole.slice(0, -1) : inner);
      })
      .join('');
  }
  return null;
}

/**
 * A text to compare with, and the same as a step says it in the `language` of
 * the results and in plain English, when it is one of its reasons
 * (`reasons::forms`). Without a language, every reason is English already.
 */
export function formsOfReason(wanted: string, language: Language | undefined): string[] {
  const text = wanted.trim();
  // No reason is a single word.
  if (language === undefined || !text.includes(' ') || text.length > MOST)
    return [wanted];
  const start = text.replace(/[:\s]+$/, '');
  const both: Language[] = ['en', language];
  for (const one of both) {
    const reason = REASONS.find((reason) => beginning(told(reason, one)) === start);
    if (reason !== undefined)
      return [wanted, ...both.flatMap((one) => beginning(told(reason, one)) ?? [])];
  }
  const others = text.endsWith('.') ? LANGUAGES.map(({ id }) => id) : [];
  for (const one of [...both, ...others]) {
    const english = inEnglish(text, one);
    if (english !== null) return [wanted, shownIn(language, english), english];
  }
  return [wanted];
}
