// What reads like a text for people, and what is code.

const plain = (text) => text.replace(/\{\d+\}|<\/?\d+\/?>/g, ' ').trim();

/** No words to translate: addresses, names of files, options, code. */
export function technical(text) {
  if (!/\p{L}{2}/u.test(plain(text))) return true;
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
    /^(?:https?:|www\.|\/|~\/|--?\w|\(prefers-|[.#][\w-]+[ {])/.test(text) ||
    /^(?:SELECT|INSERT|UPDATE|DELETE|CREATE|ALTER|PRAGMA|BEGIN|COMMIT|DROP|WITH|FROM|WHERE|ORDER BY|AND|ON CONFLICT)\b[^a-z]/.test(
      text,
    ) ||
    /=>|&&|\|\||\d+px\b|^[\w-]+:\s*[\w#%.-]+;|^\w+\(/.test(text) ||
    /^(?:git|gh|npm|npx|pnpm|yarn|bun|cargo|go|node|curl|echo|brew|sudo|cd|winget|irm|btn|pip|uv|docker) [\w.-]|^</.test(
      text,
    )
  );
}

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
  /^(?:\{\d+\}|[\p{L}\d’'.,()“”]+)(?: (?:\{\d+\}|[\p{L}\d’'.,()“”]+))+$/u.test(text) &&
  !technical(text);

/** Names that hold ids, icons and states next to texts for people. */
const CODES =
  /^(?:name|tone|group|why|what|list|kind|label|CHOICES|[a-z]+State|start|entryText|entryTitle)$/;
/** One small word at such a place is an id: `tone: 'neutral'`. */
export const isCode = (text, where) =>
  /^\p{Ll}+$/u.test(text) && (CODES.test(where) || where === text);
