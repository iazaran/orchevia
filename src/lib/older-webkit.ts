/**
 * What Safari has only since 15.4. On a Mac the app shows in the WebKit of its
 * Safari, which can be older. `main.tsx` imports this before everything else.
 */
function copy(value: unknown): unknown {
  if (typeof value !== 'object' || value === null) return value;
  if (Array.isArray(value)) return value.map(copy);
  if (value instanceof Date) return new Date(value);
  if (value instanceof Set) return new Set([...value].map(copy));
  if (value instanceof Map)
    return new Map([...value].map(([key, item]) => [copy(key), copy(item)]));
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, copy(item)]),
  );
}

function at(this: ArrayLike<unknown>, index = 0): unknown {
  const place = Math.trunc(index);
  return this[place < 0 ? this.length + place : place];
}

function uuid(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  return hex.replace(/^(.{8})(.{4})(.{4})(.{4})/, '$1-$2-$3-$4-');
}

const hasOwn = (item: object, key: PropertyKey): boolean =>
  Object.prototype.hasOwnProperty.call(item, key);

type Globals = Pick<
  typeof globalThis,
  'Array' | 'String' | 'Uint8Array' | 'Object' | 'crypto'
>;

/** Add what is missing, and leave what is there. */
export function complete(place: Globals): void {
  const newer: [object, string, unknown][] = [
    [place, 'structuredClone', copy],
    [place.Array.prototype, 'at', at],
    [place.String.prototype, 'at', at],
    [place.Uint8Array.prototype, 'at', at],
    [place.Object, 'hasOwn', hasOwn],
    [place.crypto, 'randomUUID', uuid],
  ];
  for (const [target, name, value] of newer)
    if (!(name in target))
      Object.defineProperty(target, name, { value, configurable: true, writable: true });
}
complete(globalThis);
