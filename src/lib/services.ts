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
  place: 'server' | 'path' | 'query' | 'header' | 'body' | 'form';
  path: string[];
  label: string;
  kind: 'text' | 'number' | 'yesNo' | 'list' | 'numbers' | 'json';
  required: boolean;
  help?: string;
  choices?: string[];
  example?: string;
  preset?: string;
}

export interface ServiceAction {
  id: string;
  name: string;
  group: string;
  method: WebMethod;
  path: string;
  about?: string;
  fields: ServiceField[];
  note?: string | null;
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
  if (!base.startsWith(`{${name}}`) || text === '' || text.startsWith('{{')) return text;
  return /^https?:\/\//i.test(text) ? text : `https://${text}`;
}

/** Stands for a result or input that belongs outside the quotes of JSON. */
const OUTSIDE = '\u0001';
const isReference = (text: string): boolean => /^\{\{[^{}]*\}\}$/.test(text.trim());

/** The value of a body field as JSON, or undefined when it cannot be one. */
function jsonValue(field: ServiceField, text: string): unknown {
  if (field.kind !== 'text' && isReference(text)) return OUTSIDE + text.trim();
  switch (field.kind) {
    case 'number': {
      const number = Number(text.trim());
      return Number.isFinite(number) ? number : undefined;
    }
    case 'yesNo':
      return text === 'true';
    case 'list':
    case 'numbers':
      return text
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line !== '')
        .map((line) => {
          if (field.kind === 'list') return line;
          return isReference(line) ? OUTSIDE + line : Number(line);
        });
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
    const rest = text.slice(at);
    const reference = quoted ? null : /^\{\{[^{}]*\}\}/.exec(rest);
    if (reference) {
      out += JSON.stringify(OUTSIDE + reference[0]);
      at += reference[0].length - 1;
      continue;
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
    (_, reference: string) => JSON.parse(`"${reference}"`) as string,
  );
}

/** What a field still needs, or why its value does not fit. */
export function fieldProblem(field: ServiceField, value: string): string | null {
  const text = value.trim();
  if (text === '') return field.required ? 'This is needed.' : null;
  if (isReference(text)) return null;
  if (field.kind === 'number' && !Number.isFinite(Number(text)))
    return 'Write a number, or insert a result.';
  if (
    field.kind === 'numbers' &&
    text.split('\n').some((line) => !isReference(line) && !Number.isFinite(Number(line)))
  )
    return 'Write one number for each line.';
  if (field.kind === 'json' && readJson(text) === undefined)
    return 'This is not valid JSON yet.';
  return null;
}

/** The request behind a filled form. What is still missing is kept in it. */
export function requestOf(
  form: ActionForm,
  values: FormValues,
  before: WebRequest,
): WebRequest {
  const { service, action } = form;
  const fields = formFields(form);
  const valueOf = (field: ServiceField): string => values[fieldKey(field)] ?? '';
  const filled = fields.filter((field) => valueOf(field).trim() !== '');
  let url = service.base + action.path;
  const query: Pair[] = [];
  const headers: Pair[] = [];
  const formPairs: Pair[] = [];
  const body: Record<string, unknown> = {};
  let whole: unknown;
  for (const field of filled) {
    const text = valueOf(field);
    const name = field.path.at(-1) ?? '';
    if (field.place === 'server')
      url = url.replaceAll(`{${name}}`, () => serverPart(service.base, name, text));
    else if (field.place === 'path')
      url = url.replaceAll(`{${name}}`, () => encoded(text.trim()));
    else if (field.place === 'body') {
      const value = jsonValue(field, text);
      if (value === undefined) continue;
      if (field.path.length === 0) {
        whole = value;
        continue;
      }
      let at = body;
      for (const part of field.path.slice(0, -1)) {
        at[part] ??= {};
        at = at[part] as Record<string, unknown>;
      }
      at[name] = value;
    } else {
      const lines =
        (field.kind === 'list' || field.kind === 'numbers') && !isReference(text)
          ? text.split('\n').filter((line) => line.trim() !== '')
          : [text];
      const pairs = { query, header: headers, form: formPairs }[field.place];
      pairs.push(
        ...lines.map((line) => ({
          name,
          value: field.kind === 'text' ? line : line.trim(),
        })),
      );
    }
  }
  const missing = fields
    .filter((field) => fieldProblem(field, valueOf(field)) !== null)
    .map((field) => field.label);
  const { auth } = before;
  const sends = action.method !== 'get';
  const has = (place: ServiceField['place']): boolean =>
    action.fields.some((field) => field.place === place);
  return {
    ...(sends ? { method: action.method } : {}),
    url,
    ...(query.length > 0 ? { query } : {}),
    ...(headers.length > 0 ? { headers } : {}),
    ...(sends && has('body')
      ? { body: { type: 'json', text: writeJson(whole ?? body) } }
      : sends && formPairs.length > 0
        ? { body: { type: 'form', fields: formPairs } }
        : {}),
    ...(auth === undefined ? {} : { auth }),
    keep: before.keep ?? 'raw',
    from: {
      source: service.source,
      action: action.id,
      service: service.name,
      name: action.name,
      ...(missing.length > 0 ? { missing } : {}),
    },
  };
}

/** The request of an action that was just chosen. */
export function newRequest(form: ActionForm, before: WebRequest): WebRequest {
  // The key of the same service is still the right one.
  const same = before.from?.service === form.service.name ? before.auth : undefined;
  const auth = same ?? signInOf(form.service);
  return requestOf(form, presetValues(form), {
    url: '',
    ...(auth === undefined ? {} : { auth }),
  });
}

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

/** What a saved request says in the fields of its form. */
export function valuesOf(form: ActionForm, request: WebRequest): FormValues {
  const { service, action } = form;
  const values: FormValues = {};
  const names: ServiceField[] = [];
  const pattern = (service.base + action.path)
    .split(/(\{[^{}]+\})/)
    .map((piece) => {
      const name = /^\{([^{}]+)\}$/.exec(piece)?.[1];
      if (name === undefined) return piece.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const field = formFields(form).find(
        (f) => (f.place === 'server' || f.place === 'path') && f.path[0] === name,
      );
      if (field === undefined) return '.*?';
      names.push(field);
      return '((?:\\{\\{[^{}]*\\}\\}|.)*?)';
    })
    .join('');
  const found = new RegExp(`^${pattern}$`).exec(request.url);
  names.forEach((field, at) => {
    const text = found?.[at + 1] ?? '';
    if (text === `{${field.path[0] ?? ''}}`) return;
    values[fieldKey(field)] = field.place === 'path' ? decoded(text) : text;
  });
  let body: unknown;
  if (request.body?.type === 'json') body = readJson(request.body.text);
  for (const field of action.fields) {
    const name = field.path.at(-1) ?? '';
    if (field.place === 'body') {
      let value = body;
      for (const part of field.path)
        value =
          typeof value === 'object' && value !== null
            ? (value as Record<string, unknown>)[part]
            : undefined;
      const text = textOf(field, value);
      // A body of any shape starts as `{}`, which nobody wrote.
      if (text !== '' && !(field.path.length === 0 && text === '{}'))
        values[fieldKey(field)] = text;
      continue;
    }
    const pairs =
      field.place === 'query'
        ? request.query
        : field.place === 'header'
          ? request.headers
          : field.place === 'form' && request.body?.type === 'form'
            ? request.body.fields
            : undefined;
    const own = (pairs ?? []).filter((pair) => pair.name === name);
    if (own.length > 0)
      values[fieldKey(field)] = own.map((pair) => pair.value ?? '').join('\n');
  }
  return values;
}

function textOf(field: ServiceField, value: unknown): string {
  if (value === undefined || value === null) return '';
  if (typeof value === 'string') return value.replace(OUTSIDE, '');
  if (field.kind !== 'json' && Array.isArray(value))
    return value.map((item) => String(item).replace(OUTSIDE, '')).join('\n');
  return typeof value === 'object' ? writeJson(value) : JSON.stringify(value);
}
