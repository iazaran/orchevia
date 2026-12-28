import type { WorkflowTemplate } from './generation';

/**
 * Passwords and keys in a template, which others may get as a file. Only what
 * looks like one counts: a text about passwords, a reference such as
 * `{{input.token}}` and the name of a saved key are fine. The core decides in
 * the app (`crates/core/src/templates/secrets.rs`), this is for the preview
 * without it, and `src/test/template-secrets.json` pins both.
 */

/** Names whose value is a password, which can have several words. */
const PASSWORD =
  'pass(?:word|wd|phrase|code)|pwd|passwort|kennwort|wachtwoord|mot de passe|contraseña';
/** Names whose value is a password or a key. */
const NAMED = `${PASSWORD}|secret|token|(?:api|access|secret|private)[ _-]?key`;
const SPACE = '[ \\t]';
const VALUE = '[^\\s"\'”,;<>&]';
const START = '(?:^|[^A-Za-z0-9_])';

const PRIVATE_KEY = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY/;
/** How the keys of well-known services begin. */
const KNOWN = new RegExp(
  `${START}((?:gh[opusr]_|github_pat_|glpat-|sk-|[prs]k_(?:live|test)_|xox[abeoprs]-|xapp-|AKIA|ASIA|AIza|hf_|npm_|gsk_|dop_v1_|shpat_|whsec_|SG\\.|ya29\\.)[A-Za-z0-9_.-]{12,})`,
  'g',
);
const SIGNED = new RegExp(`${START}(eyJ[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{8,})`, 'g');
/** `https://ana:secret@shop.example.com` */
const SIGN_IN = /:\/\/[^\s/:@]{1,100}:([^\s/@]{1,200})@/g;
const BEARER = new RegExp(`${START}bearer${SPACE}+([A-Za-z0-9._~+/=-]{12,})`, 'gi');
const BASIC = new RegExp(`${START}basic${SPACE}+([A-Za-z0-9+/=]{12,})`, 'gi');
/** `password: …`, `"apiKey": "…"`, `TOKEN=…` */
const FIELD = new RegExp(
  `(?:${NAMED})["'*]{0,3}${SPACE}*[:=](${SPACE}*["'“*]{0,3})(${VALUE}{4,})`,
  'giu',
);
const SAID = new RegExp(
  `(?:${NAMED})${SPACE}+(?:is|est|ist|es)${SPACE}+["'“]?(${VALUE}{6,})`,
  'giu',
);
const IN_ADDRESS = /[?&](?:key|auth|sig|signature)=([^\s"'<>&#]{16,})/gi;
/** An address that lets in everybody who knows it. */
const HOOK =
  /:\/\/(?:[^\s"'<>]*[/.])?(?:web)?hooks?[^\s/"'<>]*\/(?:[^\s/"'<>]+\/)*([^\s/"'<>?#]{6,})/gi;
const LONG = /[A-Za-z0-9_-]{32,}/g;

const digit = (text: string): boolean => /[0-9]/.test(text);
const letter = (text: string): boolean => /[A-Za-z]/.test(text);
/** Letters of both cases and digits, as no word has. */
const mixed = (text: string): boolean =>
  digit(text) && /[a-z]/.test(text) && /[A-Z]/.test(text);
const parts = (text: string): string[] => text.split(/[._-]/);
/** One word of a sentence, such as `Never` or `sign-in`. */
const isWord = (text: string): boolean => /^\p{L}[\p{Ll}/-]*$/u.test(text);
/** What stands there when nothing was filled in. */
const isEmpty = (text: string): boolean =>
  /^(?:null|none|true|false|string|required|optional|undefined|hidden|unknown|empty|password|secret|token)$/i.test(
    text,
  );
/** The value comes from another place: `$TOKEN`, `os.environ[`, `a.token`. */
const isReference = (text: string): boolean =>
  /^(?:[{$%@<]|[~.]?\/|(?:file|env):|id=)|\{\{/i.test(text);
const isElsewhere = (text: string): boolean =>
  isReference(text) ||
  /[([]/.test(text) ||
  /^[A-Z_]+$/.test(text) ||
  /^[A-Za-z_]+(?:\.[A-Za-z_]+)+$/.test(text);
const filled = (text: string): boolean => !isEmpty(text) && !isElsewhere(text);

/** The first password or key in a text. */
function inText(whole: string): string | undefined {
  // What a run fills in is not in the template.
  const text = whole.replace(/\{\{[^{}]*\}\}/g, '{{}}');
  if (PRIVATE_KEY.test(text)) return '-----BEGIN PRIVATE KEY-----';
  const first = (
    rule: RegExp,
    sure: (value: string, before: string) => boolean = () => true,
  ): string | undefined => {
    for (const hit of text.matchAll(rule)) {
      const value = (hit.at(-1) ?? '').replace(/[.)*`]+$/, '');
      if (sure(value, hit.length > 2 ? (hit[1] ?? '') : '')) return value;
    }
    return undefined;
  };
  const code = (value: string): boolean =>
    filled(value) &&
    parts(value).some((one) => one.length >= 4 && digit(one) && letter(one));
  const inLink = (value: string): boolean =>
    /:\/\/[^\s"'<>]*$/.test(text.slice(0, text.indexOf(value)));
  return (
    first(KNOWN) ??
    first(SIGNED) ??
    first(SIGN_IN, filled) ??
    first(BEARER, digit) ??
    first(BASIC, (value) => mixed(value) || value.endsWith('=')) ??
    first(
      FIELD,
      // “Password: never write it down” is a sentence.
      (value, before) =>
        value.length >= 4 && filled(value) && !(/^[ \t]+$/.test(before) && isWord(value)),
    ) ??
    first(SAID, code) ??
    first(IN_ADDRESS, code) ??
    first(HOOK, code) ??
    // The id of a document looks the same, but there it is part of an address.
    first(
      LONG,
      (value) =>
        parts(value).some((one) => one.length >= 24 && mixed(one)) && !inLink(value),
    )
  );
}

const IS_SECRET = new RegExp(`(?:^| )(?:${NAMED}|pass|authorization|cookie)$`, 'iu');
const IS_PASSWORD = new RegExp(`(?:^| )(?:${PASSWORD}|pass)$`, 'iu');

/** The value of a header, a field of an app or an option that is named so. */
function inPair(name: string, whole: string): string | undefined {
  const named = name
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
  if (!IS_SECRET.test(named)) return undefined;
  const value = whole.trim().replace(/^(?:bearer|basic|token)[ \t]+/i, '');
  if (value.length < 4) return undefined;
  // A key has no spaces, so a text with some says what belongs there. A password can.
  if (/\s/.test(value) && IS_PASSWORD.test(named))
    return isReference(value) ? undefined : value;
  if (!filled(value)) return undefined;
  // A cookie can hold several values, also harmless ones.
  const sure = /cookie$/i.test(named) ? digit(value) && letter(value) : !/\s/.test(value);
  return sure ? value : undefined;
}

type Found = string | undefined;
const isText = (value: unknown): value is string => typeof value === 'string';

function inArguments(all: readonly unknown[]): Found {
  let option = '';
  for (const one of all) {
    if (!isText(one)) continue;
    const [, name = '', value = ''] = /^-{0,2}([A-Za-z0-9_-]+)=([^]*)$/.exec(one) ?? [];
    const isOption = /^--?[A-Za-z0-9_-]+$/.test(one);
    const found = inPair(name, value) ?? (isOption ? undefined : inPair(option, one));
    if (found !== undefined) return found;
    option = isOption ? one : '';
  }
  return undefined;
}

/** The first password or key below a value. */
export function secretIn(value: unknown, name = ''): Found {
  if (isText(value)) return inText(value);
  if (typeof value !== 'object' || value === null) return undefined;
  if (Array.isArray(value)) {
    const found = name === 'args' ? inArguments(value) : undefined;
    return found ?? firstOf(value, (one) => secretIn(one));
  }
  const all = value as Record<string, unknown>;
  // A header, a value of an address or a question at the start.
  const given = all.value ?? all.default;
  if (isText(all.name) && isText(given)) {
    const found = inPair(all.name, given);
    if (found !== undefined) return found;
  }
  return firstOf(Object.entries(all), ([key, one]) => {
    // Only the name of a key that is saved on a computer.
    if (name === 'auth' && key === 'key') return undefined;
    const named = /^(?:mcpArgs|workflowInputs|fields)$/.test(name) && isText(one);
    return (named ? inPair(key, one) : undefined) ?? secretIn(one, key);
  });
}

function firstOf<T>(all: readonly T[], look: (one: T) => Found): Found {
  for (const one of all) {
    const found = look(one);
    if (found !== undefined) return found;
  }
  return undefined;
}

/** Why this template cannot be kept or sent, when it has a password in it. */
export function secretProblem(template: WorkflowTemplate): string | null {
  const shown = (secret: string): string => {
    const letters = Array.from(secret);
    return letters.slice(0, letters.length >= 12 ? 4 : 1).join('');
  };
  const { nodes, ...rest } = template.workflow;
  for (const node of nodes) {
    const found = secretIn(node);
    if (found !== undefined)
      return `The step “${node.label ?? node.id}” has something in it that looks like a password or a key: “${shown(found)}…”. Take it out. A step can use a saved key instead.`;
  }
  const { name, description, start, sources } = template;
  const found = secretIn([name, description, rest, start, sources]);
  return found === undefined
    ? null
    : `The template has something in it that looks like a password or a key: “${shown(found)}…”. Take it out. A step can use a saved key instead.`;
}
