import { describe, expect, it } from 'vitest';
import {
  fieldKey,
  fieldProblem,
  newRequest,
  requestOf,
  valuesOf,
  type ActionForm,
  type ServiceField,
} from './services';

const field = (
  place: ServiceField['place'],
  path: string,
  kind: ServiceField['kind'] = 'text',
  more: Partial<ServiceField> = {},
): ServiceField => ({
  place,
  path: path === '' ? [] : path.split('.'),
  label: path,
  kind,
  required: false,
  ...more,
});
const form = (
  fields: ServiceField[],
  more: Partial<ActionForm['action']> = {},
  service: Partial<ActionForm['service']> = {},
): ActionForm => ({
  service: {
    name: 'Shop',
    about: '',
    source: 'orchevia:shop',
    base: 'https://api.shop.example/v1',
    signIn: null,
    ...service,
  },
  action: {
    id: 'post /items',
    name: 'Add an item',
    group: '',
    method: 'post',
    path: '/items',
    fields,
    ...more,
  },
});
const fill = (at: ActionForm, texts: string[]): Record<string, string> =>
  Object.fromEntries(
    [...(at.service.server ?? []), ...at.action.fields].map((one, i) => [
      fieldKey(one),
      texts[i] ?? '',
    ]),
  );

describe('the form of a service', () => {
  it('writes a request that opens as the same form again', () => {
    const at = form(
      [
        field('path', 'id'),
        field('query', 'tags', 'list'),
        field('header', 'X-Version', 'list', { joined: true }),
        field('body', 'title'),
        field('body', 'price', 'number'),
        field('body', 'shown', 'yesNo'),
        field('body', 'size.width', 'numbers'),
        field('body', 'more', 'json'),
      ],
      { path: '/items/{id}/copy' },
      { base: '{site}/api', server: [field('server', 'site')] },
    );
    const values = fill(at, [
      'https://shop.example',
      'a/b {{input.id}}',
      'red\nblue & green',
      '2\n3',
      'A "new" {{node.write.output}}',
      '{{node.price.output}}',
      'false',
      '1\n{{input.width}}',
      '{\n  "a": {{node.list.output}},\n  "b": "{{input.id}}"\n}',
    ]);
    const request = requestOf(at, values, { url: '', keep: 'raw' });
    expect(request).toEqual({
      method: 'post',
      url: 'https://shop.example/api/items/a%2Fb%20{{input.id}}/copy',
      query: [
        { name: 'tags', value: 'red' },
        { name: 'tags', value: 'blue & green' },
      ],
      headers: [{ name: 'X-Version', value: '2,3' }],
      body: {
        type: 'json',
        text: `{
  "title": "A \\"new\\" {{node.write.output}}",
  "price": {{node.price.output}},
  "shown": false,
  "size": {
    "width": [
      1,
      {{input.width}}
    ]
  },
  "more": {
    "a": {{node.list.output}},
    "b": "{{input.id}}"
  }
}`,
      },
      keep: 'raw',
      from: {
        source: 'orchevia:shop',
        action: 'post /items',
        service: 'Shop',
        name: 'Add an item',
      },
    });
    expect(valuesOf(at, request)).toEqual(values);
  });

  it('says what is missing and leaves empty fields out', () => {
    const at = form([
      field('body', 'title', 'text', { required: true }),
      field('body', 'count', 'number'),
      field('body', 'data', 'json'),
    ]);
    const request = requestOf(at, fill(at, ['', 'many', '{']), { url: '' });
    expect(request.from?.missing).toEqual(['title', 'count', 'data']);
    expect(request.body).toEqual({ type: 'json', text: '{}' });
    // What was typed so far is there when the form opens again.
    expect(Object.values(valuesOf(at, request) ?? {})).toEqual(['many', '{']);
  });

  it('sends a whole list or text as the content', () => {
    const at = form([field('body', '', 'json')]);
    const request = requestOf(at, fill(at, ['[1, {{input.n}}]']), { url: '' });
    expect(request.body).toEqual({ type: 'json', text: '[\n  1,\n  {{input.n}}\n]' });
  });

  it('keeps long numbers, texts in lists and what the form does not know', () => {
    const at = form([
      field('body', 'id', 'number'),
      field('body', 'texts', 'list'),
      field('body', 'data', 'json'),
      field('body', '__proto__.x'),
    ]);
    const values = fill(at, [
      '9007199254740993',
      '{{node.a.output}}',
      '{\n  "id": 9007199254740993\n}',
    ]);
    const before = {
      url: 'https://api.shop.example/v1/items',
      method: 'post' as const,
      query: [{ name: 'mine', value: '1' }],
      body: { type: 'json' as const, text: '{"email": "a@b.example", "id": 1}' },
    };
    const request = requestOf(at, values, before);
    expect(request.query).toEqual(before.query);
    expect(request.body).toEqual({
      type: 'json',
      text: `{
  "email": "a@b.example",
  "id": 9007199254740993,
  "texts": [
    "{{node.a.output}}"
  ],
  "data": {
    "id": 9007199254740993
  }
}`,
    });
    expect(valuesOf(at, request)).toEqual(
      Object.fromEntries(Object.entries(values).filter(([, text]) => text !== '')),
    );
    expect(({} as Record<string, unknown>).x).toBeUndefined();
  });

  it('shows whole JSON values as they are', () => {
    const at = form([field('body', '', 'json')]);
    for (const text of ['"hello"', 'null', '{}', '[]']) {
      const request = requestOf(at, fill(at, [text]), { url: '' });
      expect(request.body).toEqual({ type: 'json', text });
      expect(valuesOf(at, request)).toEqual(fill(at, [text]));
    }
    expect(requestOf(at, fill(at, ['']), { url: '' }).body).toBeUndefined();
  });

  it('does not mix a part of the site with a part of the path', () => {
    const at = form(
      [field('path', 'team')],
      { path: '/teams/{team}', method: 'get' },
      { base: 'https://{team}.example.org', server: [field('server', 'team')] },
    );
    const values = fill(at, ['east', 'other']);
    const request = requestOf(at, values, { url: '' });
    expect(request.url).toBe('https://east.example.org/teams/other');
    expect(valuesOf(at, request)).toEqual(values);
    // The service moved, so its form would change where this goes.
    expect(valuesOf(at, { ...request, url: 'https://old.example.org/x' })).toBeNull();
  });

  it('completes the address of a website', () => {
    const at = form(
      [],
      { method: 'get', path: '/posts' },
      { base: '{site}/api', server: [field('server', 'site')] },
    );
    const url = (site: string): string =>
      requestOf(at, fill(at, [site]), { url: '' }).url;
    expect(url('www.example.com/')).toBe('https://www.example.com/api/posts');
    expect(url('http://127.0.0.1:80')).toBe('http://127.0.0.1:80/api/posts');
    expect(url('{{input.site}}')).toBe('{{input.site}}/api/posts');
  });

  it('starts with presets and keeps the key of the same service', () => {
    const at = form(
      [field('body', 'status', 'text', { required: true, preset: 'draft' })],
      {},
      { signIn: { type: 'header', name: 'Authorization', prefix: 'Bot' } },
    );
    const first = newRequest(at, { url: 'https://old.example' });
    expect(first.body).toEqual({ type: 'json', text: '{\n  "status": "draft"\n}' });
    expect(first.auth).toEqual({
      type: 'header',
      key: '',
      name: 'Authorization',
      prefix: 'Bot',
    });
    const mine = { type: 'header', key: 'shop', name: 'Authorization' } as const;
    expect(newRequest(at, { ...first, auth: mine }).auth).toEqual({
      ...mine,
      prefix: 'Bot',
    });
    // The same name from somewhere else does not get the key.
    const other = { ...at, service: { ...at.service, source: 'https://other.example' } };
    expect(newRequest(other, { ...first, auth: mine }).auth?.key).toBe('');
    const moved = { ...at, service: { ...at.service, base: 'https://bad.example' } };
    expect(newRequest(moved, { ...first, auth: mine }).auth?.key).toBe('');
  });

  it('does not open a request that it would change', () => {
    const at = form([field('query', 'color'), field('body', 'size')]);
    const saved = {
      method: 'post' as const,
      url: 'https://api.shop.example/v1/items',
      body: { type: 'json' as const, text: '{"size":"L","more":[1,2]}' },
    };
    expect(valuesOf(at, saved)).toMatchObject({ 'body\nsize': 'L' });
    // The service no longer describes the content, or describes it as text.
    expect(valuesOf(form([field('query', 'color')]), saved)).toBeNull();
    const list = { ...saved, body: { ...saved.body, text: '{"size":[1,2]}' } };
    expect(valuesOf(at, list)).toBeNull();
  });

  it('opens a form whose parts are still empty', () => {
    const at = form([field('path', 'start-date'), field('path', 'end-date')], {
      path: '/reports/{start-date}-{end-date}',
    });
    expect(valuesOf(at, newRequest(at, { url: '' }))).toEqual({});
  });

  it('adds no content to a request that has none', () => {
    const at = form([field('query', 'color'), field('body', 'size')]);
    const saved = { method: 'post' as const, url: 'https://api.shop.example/v1/items' };
    expect(valuesOf(at, saved)).toEqual({});
    const next = requestOf(at, { 'query\ncolor': 'red' }, saved);
    expect(next).not.toHaveProperty('body');
    expect(requestOf(at, { 'body\nsize': 'L' }, saved).body?.type).toBe('json');
  });

  it('does not turn round two headers of the same name', () => {
    const at = form([field('header', 'X-Mode')]);
    const mode = (name: string, value: string): { name: string; value: string } => ({
      name,
      value,
    });
    const saved = {
      method: 'post' as const,
      url: 'https://api.shop.example/v1/items',
      headers: [mode('x-mode', 'old'), mode('X-Mode', 'new')],
    };
    expect(valuesOf(at, saved)).toBeNull();
    const other = { ...saved, headers: [mode('X-Other', 'a'), mode('X-Mode', 'new')] };
    expect(valuesOf(at, other)).toEqual({ 'header\nX-Mode': 'new' });
  });

  it('keeps the commas of a plain text', () => {
    const at = form([field('header', 'X-Colors', 'text', { joined: true })]);
    const saved = requestOf(at, fill(at, ['red,blue']), { url: '' });
    expect(saved.headers).toEqual([{ name: 'X-Colors', value: 'red,blue' }]);
    expect(valuesOf(at, saved)).toEqual({ 'header\nX-Colors': 'red,blue' });
  });

  it('sends the type of content that the service asks for', () => {
    const at = form([field('text', '')], { content: 'text/csv' });
    const saved = requestOf(at, { [fieldKey(field('text', ''))]: 'a,b' }, { url: '' });
    expect(saved.headers).toEqual([{ name: 'Content-Type', value: 'text/csv' }]);
    const values = valuesOf(at, saved);
    expect(values).not.toBeNull();
    // Another edit does not add it a second time.
    expect(requestOf(at, values ?? {}, saved).headers).toEqual(saved.headers);
  });

  it('keeps what a person chose to keep of the answer', () => {
    const at = form([field('query', 'color')]);
    expect(newRequest(at, { url: '' }).keep).toBe('raw');
    expect(requestOf(at, {}, { url: '' })).not.toHaveProperty('keep');
  });

  it('gives a key only to the same account of the same service', () => {
    const signed = (name: string): ActionForm =>
      form(
        [],
        {},
        {
          base: 'https://{account}.shop.example/v1',
          server: [field('server', 'account')],
          signIn: { type: 'header', name },
        },
      );
    const at = signed('X-Key');
    const first = requestOf(
      at,
      { 'server\naccount': 'mine' },
      { url: '', auth: { type: 'header', name: 'X-Key', key: 'Shop' } },
    );
    const next = newRequest(at, first);
    expect(next.url).toBe('https://mine.shop.example/v1/items');
    expect(next.auth).toEqual({ type: 'header', name: 'X-Key', key: 'Shop' });
    expect(newRequest(signed('X-Other'), first).auth).toMatchObject({ key: '' });
    const open = { ...first, url: 'https://{account}.shop.example/v1/items' };
    expect(newRequest(at, open).auth).toMatchObject({ key: '' });
    const other = signed('X-Key');
    other.service.base = 'https://{account}.other.example/v1';
    expect(newRequest(other, first).auth).toMatchObject({ key: '' });
    // The same part twice has to say the same.
    const twice = signed('X-Key');
    twice.service.base = 'https://{account}.shop.example/{account}';
    expect(newRequest(twice, first).auth).toMatchObject({ key: '' });
  });

  it('completes an address only where the address starts', () => {
    const at = (base: string): string => {
      const host = field('server', 'host');
      const scheme = field('server', 'scheme');
      const parts = form([host, scheme], {}, { base });
      const values = { [fieldKey(host)]: 'a.example/', [fieldKey(scheme)]: 'https' };
      return requestOf(parts, values, { url: '' }).url;
    };
    expect(at('{host}/v1')).toMatch(/^https:\/\/a\.example\/v1/);
    expect(at('{scheme}://{host}/v1')).toMatch(/^https:\/\/a\.example\/v1/);
  });

  it('checks numbers, and accepts a result in their place', () => {
    const number = field('query', 'n', 'number');
    expect(fieldProblem(number, 'ten')).toContain('number');
    expect(fieldProblem(number, '{{input.n}}')).toBeNull();
    expect(fieldProblem(field('query', 'n', 'numbers'), '1\nx')).toContain('number');
    expect(fieldProblem({ ...number, required: true }, ' ')).toBe('This is needed.');
  });
});
