/**
 * Online services by name: the types of `crates/core/src/services.rs`, and
 * the way from the form of an action to a request and back.
 */

import type { Pair, WebAuth, WebMethod, WebRequest } from './web-request';

export interface ServiceInfo {
  name: string;
  about: string;
  /** Address of the description. */
  source: string;
  origin: 'everyday' | 'service' | 'directory';
  updated: string;
}

export interface SignIn {
  type: string;
  name?: string;
  prefix?: string;
}

export interface ServiceField {
  place: 'server' | 'path' | 'query' | 'header' | 'body' | 'form' | 'text';
  path: string[];
  label: string;
  kind: 'text' | 'number' | 'yesNo' | 'list' | 'numbers' | 'json';
  required: boolean;
  help?: string;
  choices?: string[];
  example?: string;
  preset?: string;
  /** The values of a list go into one text, with commas between them. */
  joined?: boolean;
}

export interface ServiceAction {
  id: string;
  name: string;
  group: string;
  method: WebMethod;
  path: string;
  about?: string;
  fields: ServiceField[];
  /** The type of the content it takes, when it is not the usual one. */
  content?: string;
}

export interface Service {
  name: string;
  about: string;
  source: string;
  base: string;
  signIn: SignIn | null;
  keyHelp?: string;
  server?: ServiceField[];
}

export interface ActionInfo {
  id: string;
  name: string;
  group: string;
  about: string;
  sends: boolean;
  /** Why a step cannot do this. */
  note?: string;
}

export interface FoundActions {
  service: Service;
  actions: ActionInfo[];
  total: number;
}

export interface ActionForm {
  service: Service;
  action: ServiceAction;
}

/** What a person filled in, by `fieldKey`. */
export type FormValues = Record<string, string>;

export const fieldKey = (field: ServiceField): string =>
  [field.place, ...field.path].join('\n');

export const formFields = ({ service, action }: ActionForm): ServiceField[] => [
  ...(service.server ?? []),
  ...action.fields,
];

const REFERENCE = /\{\{[^{}]*\}\}/g;

/** Percent-encoded, except for results and inputs: a run encodes those. */
function encoded(text: string): string {
  let out = '';
  let from = 0;
  for (const match of text.matchAll(REFERENCE)) {
    out += encodeURIComponent(text.slice(from, match.index)) + match[0];
    from = match.index + match[0].length;
  }
  return out + encodeURIComponent(text.slice(from));
}

function decoded(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/** A part of the address of the service, such as a website. */
function serverPart(base: string, name: string, value: string): string {
  const text = value.trim().replace(/\/+$/, '');
  const first = `{${name}}`;
  // `{scheme}://…` starts with a part that is no address by itself.
  const starts = base.startsWith(first) && !base.startsWith('://', first.length);
  if (!starts || text === '' || text.startsWith('{{')) return text;
  return /^https?:\/\//i.test(text) ? text : `https://${text}`;
}

/** Marks what goes into JSON as it is: a result or input, or a number. */
const OUTSIDE = '\u0001';
const NUMBER = /^-?(0|[1-9]\d*)(\.\d+)?([eE][+-]?\d+)?$/;
const isReference = (text: string): boolean => /^\{\{[^{}]*\}\}$/.test(text.trim());

const linesOf = (text: string): string[] =>
  text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '');

/** The value of a body field as JSON, or undefined when it cannot be one. */
function jsonValue(field: ServiceField, text: string): unknown {
  const plain = text.trim();
  // As it is written: a long number would lose its last digits.
  const number = (one: string): unknown =>
    isReference(one) || NUMBER.test(one) ? OUTSIDE + one : undefined;
  switch (field.kind) {
    case 'number':
      return number(plain);
    case 'yesNo':
      if (isReference(plain)) return OUTSIDE + plain;
      return plain === 'true' ? true : plain === 'false' ? false : undefined;
    case 'list':
      return linesOf(text);
    case 'numbers': {
      const numbers = linesOf(text).map(number);
      return numbers.includes(undefined) ? undefined : numbers;
    }
    case 'json':
      return readJson(text);
    case 'text':
      return text;
  }
}

/** JSON in which results and inputs may stand outside the quotes. */
function readJson(text: string): unknown {
  let out = '';
  let quoted = false;
  for (let at = 0; at < text.length; at += 1) {
    if (!quoted) {
      // Long numbers stay as they are written too.
      const kept = /^(\{\{[^{}]*\}\}|-?\d[\d.eE+-]{14,})/.exec(text.slice(at, at + 400));
      if (kept && (isReference(kept[0]) || NUMBER.test(kept[0]))) {
        out += JSON.stringify(OUTSIDE + kept[0]);
        at += kept[0].length - 1;
        continue;
      }
    }
    const c = text.charAt(at);
    if (c === '\\' && quoted) {
      out += c + text.charAt(at + 1);
      at += 1;
      continue;
    }
    if (c === '"') quoted = !quoted;
    out += c;
  }
  try {
    return JSON.parse(out) as unknown;
  } catch {
    return undefined;
  }
}

function writeJson(value: unknown): string {
  return JSON.stringify(value, null, 2).replace(
    /"\\u0001((?:[^"\\]|\\.)*)"/g,
    (_, kept: string) => JSON.parse(`"${kept}"`) as string,
  );
}

/** What a field still needs, or why its value does not fit. */
export function fieldProblem(field: ServiceField, value: string): string | null {
  const text = value.trim();
  if (text === '') return field.required ? 'This is needed.' : null;
  if (field.kind === 'text' || field.kind === 'list') return null;
  if (jsonValue(field, text) !== undefined) return null;
  switch (field.kind) {
    case 'number':
      return 'Write a number such as 12.5, or insert a result.';
    case 'numbers':
      return 'Write one number for each line.';
    case 'yesNo':
      return 'Choose yes or no.';
    case 'json':
      return 'This is not valid JSON yet.';
  }
}

type Fields = Record<string, unknown>;
// Without a prototype, a name such as `toString` is only a name.
const emptyObject = (): Fields => Object.create(null) as Fields;
const isObject = (value: unknown): value is Fields =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** A copy of an object that a form can change, without `gone` fields. */
function without(value: unknown, gone: readonly string[][]): Fields {
  const out = emptyObject();
  if (!isObject(value)) return out;
  for (const [name, inner] of Object.entries(value)) {
    const below = gone.filter(([first]) => first === name).map((path) => path.slice(1));
    if (below.some((path) => path.length === 0)) continue;
    if (below.length === 0) out[name] = inner;
    else {
      const rest = without(inner, below);
      if (Object.keys(rest).length > 0) out[name] = rest;
    }
  }
  return out;
}

const pairsOf = (request: WebRequest, place: ServiceField['place']): Pair[] =>
  (place === 'query'
    ? request.query
    : place === 'header'
      ? request.headers
      : place === 'form' && request.body?.type === 'form'
        ? request.body.fields
        : undefined) ?? [];

/**
 * The request behind a filled form. What `before` has and the form does not
 * know stays, and what does not fit yet is kept beside the request.
 */
export function requestOf(
  form: ActionForm,
  values: FormValues,
  before: WebRequest,
): WebRequest {
  const { service, action } = form;
  const fields = formFields(form);
  const valueOf = (field: ServiceField): string => values[fieldKey(field)] ?? '';
  const others = (place: ServiceField['place']): Pair[] => {
    const own = new Set(
      action.fields.filter((f) => f.place === place).map((f) => f.path.at(-1)),
    );
    return pairsOf(before, place).filter((pair) => !own.has(pair.name));
  };
  let base = service.base;
  let path = action.path;
  const query: Pair[] = [];
  const headers: Pair[] = [];
  const formPairs: Pair[] = [];
  const bodyFields = action.fields.filter((field) => field.place === 'body');
  const saved = before.body?.type === 'json' ? readJson(before.body.text) : undefined;
  const body = without(
    saved,
    bodyFields.map((field) => field.path),
  );
  let whole: unknown;
  let plainText = '';
  const missing: string[] = [];
  const unfinished: Record<string, string> = {};
  for (const field of fields) {
    const text = valueOf(field);
    if (fieldProblem(field, text) !== null) {
      missing.push(field.label);
      if (text.trim() !== '') unfinished[fieldKey(field)] = text;
      continue;
    }
    if (text.trim() === '') continue;
    const name = field.path.at(-1) ?? '';
    const listed = field.kind === 'list' || field.kind === 'numbers';
    const one = listed ? linesOf(text).join(',') : text;
    switch (field.place) {
      case 'server':
        base = base.replaceAll(`{${name}}`, () => serverPart(service.base, name, text));
        break;
      case 'path':
        path = path.replaceAll(`{${name}}`, () => encoded(one.trim()));
        break;
      case 'text':
        plainText = text;
        break;
      case 'body': {
        const value = jsonValue(field, text);
        if (field.path.length === 0) {
          whole = value;
          break;
        }
        let at = body;
        for (const part of field.path.slice(0, -1)) {
          const inner = isObject(at[part]) ? at[part] : emptyObject();
          at[part] = inner;
          at = inner;
        }
        at[name] = value;
        break;
      }
      default: {
        const pairs = { query, header: headers, form: formPairs }[field.place];
        const texts = listed && field.joined !== true ? linesOf(text) : [one];
        for (const value of texts)
          pairs.push({ name, value: field.kind === 'text' ? value : value.trim() });
      }
    }
  }
  query.push(...others('query'));
  const isType = (pair: Pair): boolean => pair.name.toLowerCase() === 'content-type';
  headers.push(...others('header').filter((p) => !(action.content && isType(p))));
  formPairs.push(...others('form'));
  const { auth } = before;
  const sends = action.method !== 'get';
  const content = (): WebRequest['body'] => {
    if (!sends) return undefined;
    if (plainText !== '') return { type: 'text', text: plainText };
    if (formPairs.length > 0) return { type: 'form', fields: formPairs };
    if (whole !== undefined) return { type: 'json', text: writeJson(whole) };
    if (!bodyFields.some((field) => field.path.length > 0)) return undefined;
    // A saved request that sends nothing keeps doing so.
    const silent = before.url !== '' && before.body === undefined && isEmpty(body);
    return silent ? undefined : { type: 'json', text: writeJson(body) };
  };
  const sent = content();
  if (action.content && sent !== undefined)
    headers.push({ name: 'Content-Type', value: action.content });
  return {
    ...(sends ? { method: action.method } : {}),
    url: base + path,
    ...(query.length > 0 ? { query } : {}),
    ...(headers.length > 0 ? { headers } : {}),
    ...(sent === undefined ? {} : { body: sent }),
    ...(auth === undefined ? {} : { auth }),
    ...(before.keep === undefined ? {} : { keep: before.keep }),
    ...(before.invoice === undefined ? {} : { invoice: before.invoice }),
    from: {
      source: service.source,
      action: action.id,
      service: service.name,
      name: action.name,
      ...(missing.length > 0 ? { missing } : {}),
      ...(Object.keys(unfinished).length > 0 ? { unfinished } : {}),
    },
  };
}

/** Whether the e-invoice of the step fills in this field. */
export const isOfInvoice = (field: ServiceField): boolean =>
  /^\{\{invoice\.\w+\}\}$/.test(field.preset ?? '');

/** The request of an action that was just chosen. */
export function newRequest(form: ActionForm, before: WebRequest): WebRequest {
  const auth = signInOf(form.service);
  // At the same address of the same service, the account and the key stay.
  const account =
    before.from?.source === form.service.source ? accountOf(form.service, before) : null;
  const saved = before.auth;
  const same =
    account !== null &&
    saved !== undefined &&
    auth !== undefined &&
    saved.type === auth.type &&
    nameOf(saved) === nameOf(auth);
  return requestOf(
    form,
    { ...presetValues(form), ...account },
    {
      url: '',
      keep: 'raw',
      ...(auth === undefined ? {} : { auth: same ? withKeyOf(saved, auth) : auth }),
      // The step then asks which e-invoice, and it is checked first.
      ...(formFields(form).some(isOfInvoice) ? { invoice: before.invoice ?? '' } : {}),
    },
  );
}

const nameOf = (auth: WebAuth): string => ('name' in auth ? auth.name : '');

const withKeyOf = (saved: WebAuth, auth: WebAuth): WebAuth =>
  saved.type === 'basic' && auth.type === 'basic'
    ? { ...auth, key: saved.key, user: saved.user }
    : { ...auth, key: saved.key };

/** The parts of the address that a request filled in; null for another address. */
function accountOf(service: Service, request: WebRequest): FormValues | null {
  const fields = formFields({ service, action: NO_ACTION });
  const names: ServiceField[] = [];
  const pattern = addressPattern(service.base, 'server', fields, names);
  const found = new RegExp(`^${pattern}(?:[/?].*)?$`).exec(request.url);
  if (found === null || service.base === '') return null;
  const values: FormValues = {};
  for (const [at, field] of names.entries()) {
    const text = found[at + 1] ?? '';
    if (text === '' || text === `{${field.path[0] ?? ''}}`) return null;
    // The same part twice, with two values, is another address.
    if ((values[fieldKey(field)] ?? text) !== text) return null;
    values[fieldKey(field)] = text;
  }
  return values;
}

const NO_ACTION: ServiceAction = {
  id: '',
  name: '',
  group: '',
  method: 'get',
  path: '',
  fields: [],
};

/** The way to sign in that the service describes, without a key yet. */
export function signInOf(service: Service): WebAuth | undefined {
  const sign = service.signIn;
  switch (sign?.type) {
    case 'bearer':
      return { type: 'bearer', key: '' };
    case 'header':
      return {
        type: 'header',
        key: '',
        name: sign.name ?? '',
        ...(sign.prefix ? { prefix: sign.prefix } : {}),
      };
    case 'query':
      return { type: 'query', key: '', name: sign.name ?? '' };
    case 'basic':
      return { type: 'basic', key: '', user: '' };
    default:
      return undefined;
  }
}

/** What a new form starts with. */
function presetValues(form: ActionForm): FormValues {
  return Object.fromEntries(
    formFields(form)
      .filter((field) => (field.preset ?? '') !== '')
      .map((field) => [fieldKey(field), field.preset ?? '']),
  );
}

/**
 * What a saved request says in the fields of its form. Null when the service
 * describes the action in another way now, so the form would change it.
 */
export function valuesOf(form: ActionForm, request: WebRequest): FormValues | null {
  const values = readValues(form, request);
  if (values === null) return null;
  // The form must be able to write what it read, or the first edit of another
  // field would change the rest of the request.
  const again = requestOf(form, values, request);
  // Only the order of values with the same name means something.
  const sorted = (pairs: readonly Pair[] | undefined): string[][] =>
    (pairs ?? [])
      .map((pair) => [pair.name.toLowerCase(), pair.name, pair.value ?? ''])
      .sort(([a = ''], [b = '']) => (a < b ? -1 : a > b ? 1 : 0));
  const content = (body: WebRequest['body']): unknown =>
    body?.type === 'json'
      ? readJson(body.text)
      : body?.type === 'form'
        ? sorted(body.fields)
        : body?.text;
  const same =
    again.url === request.url &&
    sameJson(sorted(again.query), sorted(request.query)) &&
    sameJson(sorted(again.headers), sorted(request.headers)) &&
    (again.body?.type === request.body?.type
      ? sameJson(content(again.body), content(request.body))
      : again.body === undefined &&
        request.body?.type !== 'json' &&
        isEmpty(content(request.body)));
  return same ? values : null;
}

const isEmpty = (value: unknown): boolean =>
  value === undefined ||
  value === '' ||
  (typeof value === 'object' && value !== null && Object.keys(value).length === 0);

/** Whether two JSON values are the same, whatever the order of their fields. */
function sameJson(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) && Array.isArray(b))
    return a.length === b.length && a.every((one, at) => sameJson(one, b[at]));
  if (isObject(a) && isObject(b)) {
    const names = Object.keys(a);
    return (
      names.length === Object.keys(b).length &&
      names.every((name) => Object.hasOwn(b, name) && sameJson(a[name], b[name]))
    );
  }
  return Object.is(a, b);
}

/** A pattern for an address with `{name}` parts, and the fields of its groups. */
function addressPattern(
  text: string,
  place: 'server' | 'path',
  fields: readonly ServiceField[],
  names: ServiceField[],
): string {
  return text
    .split(/(\{[^{}]+\})/)
    .map((piece) => {
      const name = /^\{([^{}]+)\}$/.exec(piece)?.[1];
      if (name === undefined) return piece.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const field = fields.find((f) => f.place === place && f.path[0] === name);
      if (field === undefined) return '.*?';
      names.push(field);
      // A part that is still open, `{start-date}`, is one piece.
      return '((?:\\{\\{[^{}]*\\}\\}|\\{[^{}]*\\}|.)*?)';
    })
    .join('');
}

function readValues(form: ActionForm, request: WebRequest): FormValues | null {
  const { service, action } = form;
  const values: FormValues = {};
  const names: ServiceField[] = [];
  const pattern = (text: string, place: 'server' | 'path'): string =>
    addressPattern(text, place, formFields(form), names);
  const found = new RegExp(
    `^${pattern(service.base, 'server')}${pattern(action.path, 'path')}$`,
  ).exec(request.url);
  if (found === null) return null;
  if ((request.method ?? 'get') !== action.method) return null;
  names.forEach((field, at) => {
    const text = found[at + 1] ?? '';
    if (text === `{${field.path[0] ?? ''}}`) return;
    const value = field.place === 'path' ? decoded(text) : text;
    values[fieldKey(field)] =
      field.kind === 'list' || field.kind === 'numbers'
        ? value.split(',').join('\n')
        : value;
  });
  const body = request.body?.type === 'json' ? readJson(request.body.text) : undefined;
  if (request.body?.type === 'json' && body === undefined) return null;
  for (const field of action.fields) {
    const name = field.path.at(-1) ?? '';
    if (field.place === 'text') {
      if (request.body?.type === 'text') values[fieldKey(field)] = request.body.text;
    } else if (field.place === 'body') {
      let value = body;
      for (const part of field.path)
        value = isObject(value) && Object.hasOwn(value, part) ? value[part] : undefined;
      if (value !== undefined) values[fieldKey(field)] = textOf(field, value);
    } else {
      const own = pairsOf(request, field.place).filter((pair) => pair.name === name);
      if (own.length === 0) continue;
      const texts = own.map((pair) => pair.value ?? '');
      const listed = field.kind === 'list' || field.kind === 'numbers';
      if (!listed && own.length > 1) return null;
      values[fieldKey(field)] = (
        listed && field.joined === true ? texts.flatMap((text) => text.split(',')) : texts
      ).join('\n');
    }
  }
  return { ...values, ...request.from?.unfinished };
}

function textOf(field: ServiceField, value: unknown): string {
  const plain = (one: unknown): string =>
    typeof one === 'string' ? one.replace(OUTSIDE, '') : writeJson(one);
  if (field.kind === 'json') return writeJson(value);
  if (value === null) return '';
  if (Array.isArray(value)) return value.map(plain).join('\n');
  return plain(value);
}
