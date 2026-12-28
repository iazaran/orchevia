// What reads like a text for people, and what is code.

const plain = (text) => text.replace(/\{\d+\}|<\/?\d+\/?>/g, ' ').trim();

/** No words to translate: addresses, names of files, options, code. */
export function technical(text) {
  // Names of values alone: `{{input.{0}}}`, `node.{0}.output`.
  const words = text.replace(/\{\{[^{}]*(?:\{\d+\}[^{}]*)*\}\}/g, ' ');
  if (!/\p{L}{2}/u.test(plain(words))) return true;
  if (/^\{\w+\}$/.test(text)) return true;
  if (/^(?:node|input)\.\{\d+\}(?:\.\w+)?$/.test(text)) return true;
  // An id made of parts: `task-when`, `approval:{0}`.
  if (/^\p{Ll}[\p{Ll}\d_]*(?:[-:][\p{Ll}\d_{}]+)+$/u.test(text))
    return text !== 'read-only';
  if (!/\s/.test(text))
    return (
      /[/@_=\\<>;$]|^--?\w|^\.|\w\.\w|\w\(|^#/.test(text) ||
      // camelCase
      /^[a-z]+[A-Z]/.test(text)
    );
  return (
    /^(?:https?:|www\.|\/|~\/|--?\w(?![^]* [^]*\.$)|\(prefers-|[.#][\w-]+[ {])/.test(
      text,
    ) ||
    /^(?:SELECT|INSERT|UPDATE|DELETE|CREATE|ALTER|PRAGMA|BEGIN|COMMIT|DROP|WITH|FROM|WHERE|ORDER BY|AND|ON CONFLICT)\b[^a-z]/.test(
      text,
    ) ||
    /^(?:\d+fr ?)+$|^xM\w+YM\w+ (?:meet|slice)$/.test(text) ||
    // A command inside a sentence is for people: `Run this: a && b.`
    (/&&/.test(text) && !/^\p{Lu}[^]*\.$/u.test(text)) ||
    /\[\] \| \{|=>|\|\||\d+px\b|^[\w-]+:\s*[\w#%.-]+;|^\w+\(/.test(text) ||
    /^(?:git|gh|npm|npx|pnpm|yarn|bun|cargo|go|node|curl|echo|brew|sudo|cd|winget|irm|btn|pip|uv|docker) [\w.-]|^<(?!\d+\/?>)/.test(
      text,
    )
  );
}

/** Words for people in a text of a step. The same as `hasWords` in `your-words.ts`. */
export const inAStep = (text) =>
  /\p{L}{2}/u.test(text.replace(/\{\{.*?(?:\}\}|$)/gsu, ' ')) &&
  !/^\p{Lu}+$/u.test(text.trim());

/** Two words and more, written like a text. */
export function isSentence(text) {
  if (!/\s/.test(text)) return false;
  const words = plain(text).match(/[\p{L}’'-]{2,}/gu) ?? [];
  return words.length >= (/^[\p{Lu}“"'({\d…]/u.test(text) ? 1 : 3);
}

/** One word with a capital, such as a label: Home. */
export const isWord = (text) => /^\p{Lu}\p{Ll}+[…:.?]?$/u.test(text);

/** A few small words, such as `yesterday {0}`. No list of classes or ids. */
export const isPhrase = (text) =>
  /^(?:\{\d+\}|[\p{L}\d’'.,()“”])+(?: (?:\{\d+\}|[\p{L}\d’'.,()“”])+)+$/u.test(text) &&
  !technical(text);

/** Names that hold ids, icons and states next to texts for people. */
const CODES =
  /^(?:name|tone|group|why|what|list|kind|label|CHOICES|[a-z]+State|start|entryText|entryTitle)$/;
/** One small word at such a place is an id: `tone: 'neutral'`. */
export const isCode = (text, where) =>
  /^\p{Ll}+$/u.test(text) && (CODES.test(where) || where === text);

const NAMES =
  /^(?:(?:own|user|file|folder|repo|branch|node|step|workflow|template|channel|model|server|profile|agent|key|project|host|company|service|run|entry)_?[nN]ames?|names?|title_?[oO]f|name_?[oO]f|step_?[lL]abel|label_?[oO]f|paths?|\w*[pP]ath|folder|dir|\w*Dir|\w*_dir|file|url|\w*Url|\w*_url|email|query|branch|subject|goal|item)$/;
/**
 * Whether the code that fills a number of a message gives a name: of a person,
 * a workflow, a step, a file. By the last word of it, in TypeScript and Rust.
 */
export function givesName(code) {
  if (/['"`]/.test(code.replace(/\.join\((['"]).*?\1\)$/, ''))) return false;
  return code.split(/ \?\? | \|\| /).every((one) => {
    const bare = one
      .replace(/\.join\(.*$/, '')
      .replace(/^[&*(\s]+|[)\s]+$/g, '')
      .replace(
        /(?:\??\.?(?:trim|clone|as_str|as_deref|to_string|to_owned|as_ref|display|unwrap_or_default)\(?\)?|\(\)|\?)+$/,
        '',
      );
    const mapped = /\.map\(\(?(\w+)\)? => \1\.(\w+)$/.exec(bare);
    if (mapped) return NAMES.test(mapped[2]);
    const called = /^(\w+)\(/.exec(bare);
    if (called) return NAMES.test(called[1]);
    // `name` alone can be anything, also a day or a kind of tax.
    if (!/^[\w.?![\]:]+$/.test(bare) || /^(?:names?|value|title)$/.test(bare))
      return false;
    // `KINDS[kind].name`, `deed.name` are words of the app.
    if (
      /\b(?:deed|preset|language|kind|choice|group)\??\.\w+$|\b[A-Z][A-Z\d_]+\[/.test(
        bare,
      )
    )
      return false;
    if (/\.label$/.test(bare))
      return /\b(?:node|step|prev|next|n)[?!]?\.label$/.test(bare);
    return NAMES.test(/\w+$/.exec(bare)?.[0] ?? '') || /\b(?:node|step)\.id$/.test(bare);
  });
}
