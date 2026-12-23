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
        field('header', 'X-Version'),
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
      '2',
      'A "new" {{node.write.output}}',
      '{{node.price.output}}',
      'false',
      '1\n{{input.width}}',
      '{\n  "a": {{node.list.output}},\n  "b": "{{input.id}}"\n}',
    ]);
    const request = requestOf(at, values, { url: '' });
    expect(request).toEqual({
      method: 'post',
      url: 'https://shop.example/api/items/a%2Fb%20{{input.id}}/copy',
      query: [
        { name: 'tags', value: 'red' },
        { name: 'tags', value: 'blue & green' },
      ],
      headers: [{ name: 'X-Version', value: '2' }],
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
    expect(valuesOf(at, request)).toEqual({});
  });

  it('sends a whole list or text as the content', () => {
    const at = form([field('body', '', 'json')]);
    const request = requestOf(at, fill(at, ['[1, {{input.n}}]']), { url: '' });
    expect(request.body).toEqual({ type: 'json', text: '[\n  1,\n  {{input.n}}\n]' });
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
    const bearer = { type: 'bearer', key: 'shop' } as const;
    expect(newRequest(at, { ...first, auth: bearer }).auth).toEqual(bearer);
    const other = { ...at, service: { ...at.service, name: 'Other', signIn: null } };
    expect(newRequest(other, { ...first, auth: bearer }).auth).toBeUndefined();
  });

  it('checks numbers, and accepts a result in their place', () => {
    const number = field('query', 'n', 'number');
    expect(fieldProblem(number, 'ten')).toContain('number');
    expect(fieldProblem(number, '{{input.n}}')).toBeNull();
    expect(fieldProblem(field('query', 'n', 'numbers'), '1\nx')).toContain('number');
    expect(fieldProblem({ ...number, required: true }, ' ')).toBe('This is needed.');
  });
});
