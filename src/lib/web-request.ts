/**
 * The **Web page or service** step: the TypeScript twin of the checks in
 * `crates/core/src/web_request.rs`. Only the app sends a request.
 * `src/test/web-request.json` pins both.
 */

import { referencedVariables, renderPromptStrict } from './agents';
import { SEND_VALUES } from './invoice-step';

export type WebMethod = 'get' | 'post' | 'put' | 'patch' | 'delete';

export interface Pair {
  name: string;
  value?: string;
}

export type WebBody =
  | { type: 'json'; text: string }
  | { type: 'form'; fields: Pair[] }
  | { type: 'text'; text: string };

/** How the request signs in with a saved key. */
export type WebAuth =
  | { type: 'bearer'; key: string }
  /** Some services want a word before the key: `Authorization: Bot <key>`. */
  | { type: 'header'; key: string; name: string; prefix?: string }
  | { type: 'query'; key: string; name: string }
  | { type: 'basic'; key: string; user: string };

/** What a step keeps of the answer. */
export type WebKeep = 'text' | 'links' | 'entries' | 'raw';

export interface WebRequest {
  method?: WebMethod;
  url: string;
  query?: Pair[];
  headers?: Pair[];
  body?: WebBody;
  auth?: WebAuth;
  keep?: WebKeep;
  /** The file of an e-invoice. It is checked before anything is sent, and the
   * request says `{{invoice.xml}}` or another of `SEND_VALUES`. */
  invoice?: string;
  /** The action of a service that filled this in, so its form opens again. */
  from?: ServiceRef;
}

/** Names one action of `services.ts`. A run does not need it. */
export interface ServiceRef {
  source: string;
  action: string;
  service: string;
  name: string;
  /** Labels of the fields that still need a value. */
  missing?: string[];
  /** What was typed in a field and does not fit yet, by field. */
  unfinished?: Record<string, string>;
}

/** What came back from one try in the editor. */
export interface WebAnswer {
  status: number;
  contentType: string;
  text: string;
  cut: boolean;
  note: string | null;
  tries: number;
}

/** Header names that are for keys. Mirrors Rust `KEY_HEADERS`. */
const KEY_HEADERS = new Set([
  'authorization',
  'proxy-authorization',
  'x-api-key',
  'api-key',
  'apikey',
  'x-auth-token',
]);

const headerNameOk = (name: string): boolean =>
  /^[A-Za-z0-9!#$%&'*+\-.^_`|~]+$/.test(name);

/** Another `Host` could lead a key to another site behind the same address. */
const OWN_HEADERS = new Set([
  'host',
  'content-length',
  'transfer-encoding',
  'connection',
  'upgrade',
]);

/** What is wrong with the settings, as [warning, message]. */
export function webRequestProblems(request: WebRequest): [boolean, string][] {
  const found: [boolean, string][] = [];
  const say = (text: string): void => {
    found.push([false, text]);
  };
  const url = request.url.trim();
  const missing = request.from?.missing ?? [];
  for (const label of missing) say(`Fill in '${label}'.`);
  if (missing.length > 0) {
    // The address is not complete yet.
  } else if (url === '') say('Enter a web address.');
  else if (!url.startsWith('{{')) {
    if (!/^https?:\/\//i.test(url))
      say('The address must start with https:// or http://.');
    else if (/^https?:\/\/($|[/?#])/i.test(url))
      say('The address has no host. Write one such as https://api.example.com/items.');
  }
  const ofInvoice = ownReferences(request).filter((name) => name.startsWith(OF_INVOICE));
  if (
    (request.invoice !== undefined || ofInvoice.length > 0) &&
    (request.invoice ?? '').trim() === ''
  )
    say('Choose the e-invoice to send.');
  if (request.invoice !== undefined && ofInvoice.length === 0)
    say(
      'The request says nothing of the e-invoice. Put {{invoice.xml}} into its content, or leave the e-invoice out.',
    );
  for (const name of ofInvoice)
    if (!SEND_VALUES.includes(name.slice(OF_INVOICE.length)))
      say(`An e-invoice has no value '${name}'.`);
  if ((request.query ?? []).some((pair) => pair.name.trim() === ''))
    say('Name each value that is added to the address.');
  if ((request.headers ?? []).some((pair) => !headerNameOk(pair.name.trim())))
    say('A header name has letters, digits and dashes, such as Accept-Language.');
  const { body, auth } = request;
  const own = [
    ...(request.headers ?? []).map((pair) => pair.name),
    ...(auth?.type === 'header' ? [auth.name] : []),
  ].find((name) => OWN_HEADERS.has(name.trim().toLowerCase()));
  if (own !== undefined)
    say(
      `Leave out the header '${own.trim()}'. Orchevia sets it from the address and the content.`,
    );
  const method = request.method ?? 'get';
  if (
    body?.type === 'form' &&
    (body.fields.length === 0 || body.fields.some((field) => field.name.trim() === ''))
  )
    say('Name each field of the form.');
  if (method === 'get' && body !== undefined)
    say('A GET request sends no content. Choose POST, PUT or PATCH.');
  if (method !== 'get' && request.keep === 'entries')
    say('The newest entries of a site can only be read, not sent.');
  if (auth !== undefined) {
    if (auth.key.trim() === '') say('Choose the saved key to sign in with.');
    if (auth.type === 'header' && !headerNameOk(auth.name.trim()))
      say('Name the header for the key, such as X-Api-Key.');
    else if (auth.type === 'query' && auth.name.trim() === '')
      say('Name the part of the address for the key, such as api_key.');
    else if (auth.type === 'basic' && auth.user.trim() === '')
      say('Enter the user name to sign in with.');
  }
  for (const header of request.headers ?? []) {
    const name = header.name.trim();
    if (KEY_HEADERS.has(name.toLowerCase()) && (header.value ?? '').trim() !== '')
      found.push([
        true,
        `'${name}' usually holds a key. Save it as a key and choose it under Sign in, so it is not stored in the workflow.`,
      ]);
  }
  return found;
}

/** How the values of the e-invoice begin that a request sends. */
const OF_INVOICE = 'invoice.';

/** Why a request cannot be tried from the editor of its step (`no_try`). */
export const noTry = (request: WebRequest): string | null =>
  request.invoice === undefined
    ? null
    : 'An e-invoice is sent by a run only. Rehearse the workflow to see what would be sent.';

/** Every variable that a request reads. Those of its e-invoice are not of the
 * run: `webRequestProblems` looks at them. */
export const webRequestReferences = (request: WebRequest): string[] =>
  [...new Set([...ownReferences(request), ...referencedVariables(request.invoice ?? '')])]
    .filter((name) => !name.startsWith(OF_INVOICE))
    .sort();

/** The variables in everything that is sent. */
function ownReferences(request: WebRequest): string[] {
  const texts = [
    request.url,
    ...(request.query ?? []).map((pair) => pair.value ?? ''),
    ...(request.headers ?? []).map((pair) => pair.value ?? ''),
  ];
  const { body, auth } = request;
  if (body?.type === 'form') texts.push(...body.fields.map((field) => field.value ?? ''));
  else if (body !== undefined) texts.push(body.text);
  if (auth?.type === 'basic') texts.push(auth.user);
  return [...new Set(texts.flatMap((text) => referencedVariables(text)))].sort();
}

function strict(template: string, vars: Record<string, string>): string {
  const result = renderPromptStrict(template, vars);
  if ('error' in result) throw new Error(result.error);
  return result.rendered;
}

/** Everything but letters, digits and `-_.~`. */
const percent = (value: string): string =>
  encodeURIComponent(value.replace(/\p{Surrogate}/gu, '\uFFFD')).replace(
    /[!'()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );

/** The address with its values, each encoded. Mirrors Rust `address`. */
export function webRequestAddress(
  request: WebRequest,
  vars: Record<string, string>,
): string {
  const url = request.url.trim();
  const end = url.startsWith('{{') ? url.indexOf('}}') : -1;
  const [first, rest] = end < 0 ? ['', url] : [url.slice(0, end + 2), url.slice(end + 2)];
  const encoded = Object.fromEntries(
    referencedVariables(rest).flatMap((name) => {
      const value = vars[name];
      return value === undefined ? [] : [[name, percent(value)]];
    }),
  );
  const out = strict(first, vars).trim() + strict(rest, encoded);
  if (!/^https?:\/\//i.test(out))
    throw new Error('The address must start with https:// or http://.');
  const parts = (request.query ?? []).map(
    (pair) => `${percent(pair.name.trim())}=${percent(strict(pair.value ?? '', vars))}`,
  );
  if (parts.length === 0) return out;
  const hash = out.indexOf('#');
  const page = hash < 0 ? out : out.slice(0, hash);
  const anchor = hash < 0 || hash === out.length - 1 ? '' : out.slice(hash);
  const mark = page.indexOf('?');
  const join = mark < 0 ? '?' : mark === page.length - 1 ? '' : '&';
  return page + join + parts.join('&') + anchor;
}

function isJson(text: string): boolean {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

/** A JSON body with its values, escaped where needed. Mirrors Rust `json_body`. */
export function webRequestJson(template: string, vars: Record<string, string>): string {
  let out = '';
  let quoted = false;
  let at = 0;
  while (at < template.length) {
    if (template.startsWith('\\{{', at)) {
      out += '{{';
      at += 3;
      continue;
    }
    const end = template.startsWith('{{', at) ? template.indexOf('}}', at) : -1;
    if (end >= 0) {
      const token = template.slice(at, end + 2);
      if (referencedVariables(token).length > 0) {
        const value = strict(token, vars);
        if (quoted) out += JSON.stringify(value).slice(1, -1);
        else out += isJson(value) ? value.trim() : JSON.stringify(value);
        at = end + 2;
        continue;
      }
    }
    const c = template.charAt(at);
    // The character after a backslash never ends a text.
    const length = c === '\\' && quoted ? 2 : 1;
    if (c === '"') quoted = !quoted;
    out += template.slice(at, at + length);
    at += length;
  }
  if (!isJson(out)) throw new Error('The content is not valid JSON.');
  return out;
}
