import { expect, it } from 'vitest';
import main from '../main.tsx?raw';
import { complete } from './older-webkit';

/** The globals of a WebKit from before Safari 15.4. */
function older(): typeof globalThis {
  const type = (): object => ({ prototype: {} });
  const place = {
    Array: type(),
    String: type(),
    Uint8Array: type(),
    Object: {},
    crypto: {},
  };
  complete(place as never);
  return place as never;
}

it('copies like structuredClone', () => {
  const from = {
    list: [{ a: 1 }],
    when: new Date(5),
    map: new Map([['a', new Set([1])]]),
  };
  const to = older().structuredClone(from);
  expect(to).toEqual(from);
  expect(to.list[0]).not.toBe(from.list[0]);
  expect(to.when).not.toBe(from.when);
  expect(to.map.get('a')).not.toBe(from.map.get('a'));
});

it('finds places from the end, own properties and new ids', () => {
  const { Array, String, Object: Item, crypto } = older();
  expect(Array.prototype.at.call([1, 2], -1)).toBe(2);
  expect(Array.prototype.at.call([], -1)).toBeUndefined();
  expect(String.prototype.at.call('abc', 0)).toBe('a');
  expect([Item.hasOwn({ a: 1 }, 'a'), Item.hasOwn({}, 'toString')]).toEqual([
    true,
    false,
  ]);
  const id = crypto.randomUUID();
  expect(id).toMatch(
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
  );
  expect(crypto.randomUUID()).not.toBe(id);
});

it('leaves a newer WebKit alone and comes before everything that needs it', () => {
  const native = structuredClone;
  complete(globalThis);
  expect(structuredClone).toBe(native);
  expect(main.split('\n')[0]).toBe("import './lib/older-webkit';");
});
