/**
 * The HTTP Request node of n8n as a Web page or service step. No key, password
 * or token of the file comes along, also not one that is written into an
 * address, a header or a body.
 */
import { field, inside, isRecord, listOf, textOf, tooBig } from './n8n-file';
import type { Pair, WebRequest } from './web-request';

// `author` and `max_tokens` are no secrets.
const SECRET_NAME =
  /auth(?!or(?!i))|token(?!s)|secret|passw|api[-_ ]?key|cookie|credential/i;

export function isSecret(name: string): boolean {
  let plain = name;
  try {
    plain = decodeURIComponent(name.replaceAll('+', ' '));
  } catch {
    // Not encoded. It is read as it is.
  }
  return SECRET_NAME.test(plain) || /^(key|sig|signature|pwd|pass)$/i.test(plain.trim());
}

/** Data without the values of fields such as `apiKey`. The fields stay. The
 * caller has checked how deep it is. */
export function emptied(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(emptied);
  if (!isRecord(value)) return value;
  return Object.fromEntries(
    Object.entries(value).map(([name, inner]) => [
      name,
      isSecret(name) && inner !== null && typeof inner !== 'boolean'
        ? ''
        : emptied(inner),
    ]),
  );
}

/** An address without a password or key written into it. */
export function withoutSecrets(address: string): string {
  const [page = '', ...rest] = address.split('?');
  const site = page.replace(/^(=?https?:\/\/)[^/@{}]*@/i, '$1');
  if (rest.length === 0) return site;
  const kept = rest
    .join('?')
    .split('&')
    .filter((part) => !isSecret(part.split('=', 1)[0] ?? ''));
  return kept.length === 0 ? site : `${site}?${kept.join('&')}`;
}

export interface WebStep {
  http: WebRequest;
  /** What the person has to add or check before the step can run. */
  left: string[];
  notes: string[];
  /** n8n signed in with a key or an account. */
  needsKey: boolean;
}

const METHODS = ['get', 'post', 'put', 'patch', 'delete'] as const;

/** `read` turns a parameter with expressions into text of a step. */
export function webStep(
  p: Record<string, unknown>,
  read: (text: string) => string,
): WebStep {
  const left: string[] = [];
  const notes: string[] = [];
  let secret = false;
  const pairsOf = (value: unknown): Pair[] =>
    listOf(field(value, 'parameters'))
      .filter(isRecord)
      .filter((item) => {
        const name = textOf(item.name);
        if (isSecret(name)) secret = true;
        return name !== '' && !isSecret(name);
      })
      // Only now: what it refers to becomes an input with its value.
      .map((item) => ({ name: textOf(item.name), value: read(textOf(item.value)) }));
  /** The text without secrets, or nothing when it cannot be told. */
  const safe = (text: string): string | null => {
    const body = text.startsWith('=') ? text.slice(1) : text;
    try {
      const data: unknown = JSON.parse(body);
      if (tooBig(data) !== null) return null;
      const clean = emptied(data);
      if (JSON.stringify(clean) === JSON.stringify(data)) return text;
      secret = true;
      const written = JSON.stringify(clean, null, 2);
      return text.startsWith('=') ? `=${written}` : written;
    } catch {
      if (!SECRET_NAME.test(body)) return text;
      secret = true;
      return null;
    }
  };
  const name = (textOf(p.method) || textOf(p.requestMethod) || 'GET').toLowerCase();
  const method = METHODS.find((one) => one === name);
  if (method === undefined)
    left.push(`n8n sends a ${name.toUpperCase()} request here. Choose another way.`);
  const address = withoutSecrets(textOf(p.url));
  if (address !== textOf(p.url)) secret = true;
  const http: WebRequest = { url: read(address), keep: 'raw' };
  if (method !== undefined && method !== 'get') http.method = method;

  const asJson = (kind: 'address' | 'headers', written: string): Pair[] => {
    try {
      const data: unknown = JSON.parse(written);
      if (!isRecord(data) || tooBig(data) !== null) throw new Error();
      return Object.entries(data).flatMap(([key, value]) => {
        if (isSecret(key)) secret = true;
        return isSecret(key)
          ? []
          : [
              {
                name: key,
                value: typeof value === 'object' ? JSON.stringify(value) : textOf(value),
              },
            ];
      });
    } catch {
      if (written !== '')
        left.push(
          kind === 'address'
            ? 'Add the values of the address yourself. n8n writes them as JSON with an expression.'
            : 'Add the headers yourself. n8n writes them as JSON with an expression.',
        );
      return [];
    }
  };
  const query =
    p.sendQuery !== true
      ? []
      : textOf(p.specifyQuery) === 'json'
        ? asJson('address', textOf(p.jsonQuery))
        : pairsOf(p.queryParameters);
  if (query.length > 0) http.query = query;
  const headers =
    p.sendHeaders !== true
      ? []
      : textOf(p.specifyHeaders) === 'json'
        ? asJson('headers', textOf(p.jsonHeaders))
        : pairsOf(p.headerParameters);
  if (headers.length > 0) http.headers = headers;

  if (p.sendBody === true) {
    const isJson = textOf(p.specifyBody) === 'json';
    const written = textOf(isJson ? p.jsonBody : p.body);
    const text = written === '' ? '' : safe(written);
    const fields = pairsOf(p.bodyParameters);
    const type = textOf(p.contentType);
    if (http.method === undefined || text === null || type === 'binaryData')
      left.push('Write the content that this step sends. It was not taken over.');
    else if (isJson && text !== '') http.body = { type: 'json', text: read(text) };
    else if (type === 'raw' && text !== '')
      http.body = { type: 'text', text: read(text) };
    else if (fields.length === 0)
      left.push('Write the content that this step sends. It was not taken over.');
    else if (/form/.test(type)) http.body = { type: 'form', fields };
    else
      http.body = {
        type: 'json',
        text: JSON.stringify(
          Object.fromEntries(fields.map((one) => [one.name, one.value ?? ''])),
          null,
          2,
        ),
      };
  }

  const options = field(p, 'options');
  const response = inside(options, 'response', 'response');
  if (inside(options, 'pagination') !== undefined)
    left.push(
      'n8n reads several pages of this answer. Orchevia reads one. Check that one is enough.',
    );
  if (field(response, 'responseFormat') === 'file')
    left.push('n8n saves the answer as a file. Orchevia reads only text.');
  if (field(options, 'batching') !== undefined)
    notes.push('n8n sends the requests in groups with a pause. Orchevia sends one.');
  if (field(response, 'neverError') === true)
    notes.push(
      'n8n goes on when the service answers with an error. Orchevia stops the run.',
    );
  const other = [
    'redirect',
    'timeout',
    'proxy',
    'allowUnauthorizedCerts',
    'sendCredentialsOnCrossOriginRedirect',
  ].filter((one) => field(options, one) !== undefined);
  if (other.length > 0)
    notes.push(`These options are not taken over: ${other.join(', ')}.`);
  const signs = textOf(p.authentication);
  return { http, left, notes, needsKey: secret || (signs !== '' && signs !== 'none') };
}
