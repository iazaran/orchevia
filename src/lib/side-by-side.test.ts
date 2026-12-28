import { expect, it } from 'vitest';
import { sideBySide } from './side-by-side';

/** `start>a a>b:yes`: from the start to `a`, and with a yes from there to `b`. */
const together = (map: string): ((pair: string) => boolean) => {
  const can = sideBySide(
    map.split(' ').map((way) => {
      const [, from = '', to = '', when = 'on'] =
        /^(\w+)>(\w+)(?::(\w+))?$/.exec(way) ?? [];
      return { from, to, when };
    }),
  );
  return (pair) => {
    const [a = '', b = ''] = pair.split(' ');
    expect(can(b, a)).toBe(can(a, b));
    return can(a, b);
  };
};

it('knows steps that start side by side, and those after each other', () => {
  const can = together('start>a start>b a>c b>d c>end d>end');
  expect(['a b', 'a d', 'c b', 'c d'].filter(can)).toHaveLength(4);
  expect(['a c', 'b d', 'start a', 'start end', 'a a'].filter(can)).toEqual([]);
  // The run also comes to the end without `c`, on the way through `d`.
  expect(can('c end')).toBe(true);
});

it('knows that only one way of a condition is taken', () => {
  const can = together('start>q q>a:yes q>b:no a>c b>d');
  expect(['a b', 'a d', 'c b', 'c d'].filter(can)).toEqual([]);
  // Two ways for a yes are both taken.
  expect(together('start>q q>a:yes q>b:yes')('a b')).toBe(true);
});

it('looks through conditions in conditions, and ways that join again', () => {
  const inner = together('start>q q>r:yes q>a:no r>b:yes r>c:no b>x c>x a>y x>y y>m y>n');
  expect(['a b', 'a c', 'b c', 'a x', 'b x'].filter(inner)).toEqual([]);
  expect(inner('m n')).toBe(true);
  // Side by side first, and one condition after both.
  const joined = together('start>a start>b a>q b>q q>c:yes q>d:no');
  expect(joined('a b')).toBe(true);
  expect(joined('c d')).toBe(false);
  // Two conditions that know nothing of each other.
  const two = together('start>q start>r q>a:yes q>b:no r>c:yes r>d:no');
  expect(['a c', 'a d', 'b c', 'b d'].filter(two)).toHaveLength(4);
  expect(['a b', 'c d'].filter(two)).toEqual([]);
  // One of the ways starts something beside the condition.
  const beside = together('start>q start>s q>a:yes q>b:no a>c b>c s>c');
  expect(['a s', 'b s'].filter(beside)).toHaveLength(2);
  expect(beside('a b')).toBe(false);
});

it('stays quick with many conditions, and ends in a circle', () => {
  const ways: string[] = ['start>q0'];
  for (let n = 0; n < 60; n += 1)
    ways.push(
      `q${String(n)}>a${String(n)}:yes`,
      `q${String(n)}>b${String(n)}:no`,
      `a${String(n)}>q${String(n + 1)}`,
      `b${String(n)}>q${String(n + 1)}`,
    );
  const can = together(ways.join(' '));
  expect(can('a59 b59')).toBe(false);
  expect(can('a0 b59')).toBe(false);
  expect(together('a>b b>a')('a b')).toBe(false);
});
