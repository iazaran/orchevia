import { describe, expect, it } from 'vitest';
import fixture from '../test/web-request.json';
import { cleanHost, fixedHost, keyEnding, keyMayGoTo, keyNameProblem } from './keys';
import {
  webRequestAddress,
  webRequestJson,
  webRequestProblems,
  webRequestReferences,
  type WebRequest,
} from './web-request';

const vars = fixture.vars as Record<string, string>;

describe('Web page or service', () => {
  it.each(fixture.addresses as [WebRequest, string][])(
    'puts values into %j',
    (request, address) => {
      expect(webRequestAddress(request, vars)).toBe(address);
    },
  );

  it.each(fixture.bodies as [string, string | null][])('fills %s', (template, body) => {
    if (body === null) expect(() => webRequestJson(template, vars)).toThrow();
    else expect(webRequestJson(template, vars)).toBe(body);
  });

  it.each(fixture.problems as [WebRequest, [boolean, string][]][])(
    'checks %j',
    (request, problems) => {
      expect(webRequestProblems(request)).toEqual(problems);
    },
  );

  it('names a missing value and every variable it reads', () => {
    const request: WebRequest = {
      url: 'https://a.example/{{input.gone}}',
      query: [{ name: 'q', value: '{{node.b.output}}' }],
      body: { type: 'form', fields: [{ name: 'f', value: '{{input.gone}}' }] },
      auth: { type: 'basic', key: 'k', user: '{{input.user}}' },
    };
    expect(webRequestReferences(request)).toEqual([
      'input.gone',
      'input.user',
      'node.b.output',
    ]);
    expect(() => webRequestAddress(request, vars)).toThrow('input.gone');
  });
});

describe('Keys', () => {
  it('cleans hosts as the core does', () => {
    expect(cleanHost(' https://API.Example.com:443/v1?x ')).toBe('api.example.com');
    expect(cleanHost('*.example.com')).toBe('*.example.com');
    for (const bad of ['', '*.com', 'a b', 'a..b', '-a.com', 'https://'])
      expect(cleanHost(bad), bad).toBeNull();
    expect(fixedHost('https://api.shop.example/items/{{input.id}}')).toBe(
      'api.shop.example',
    );
    expect(fixedHost('https://{{input.host}}/a')).toBeNull();
  });

  it('knows where a key may go and which names fit', () => {
    expect(keyMayGoTo(['*.example.com'], 'API.example.com')).toBe(true);
    expect(keyMayGoTo(['*.example.com'], 'example.com')).toBe(false);
    expect(keyMayGoTo(['example.com'], 'notexample.com')).toBe(false);
    expect(keyNameProblem('Shop_1')).toBeNull();
    expect(keyNameProblem('1Shop')).not.toBeNull();
    expect(keyEnding('sk-live-1234567890abcd')).toBe('abcd');
    expect(keyEnding('short')).toBe('');
  });
});
