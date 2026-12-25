import { describe, expect, it } from 'vitest';
import shared from '../test/values.json';
import {
  dayOrderOf,
  decimalsOf,
  decimalText,
  plainDecimal,
  readAmount,
  readValue,
  sameValue,
  sumOf,
  valueKey,
  valueText,
  withComma,
  type Decimal,
  type Value,
  type ValueKind,
  type ValueStyle,
} from './values';

type Case = [ValueKind, string, ValueStyle, string | null, string?, string[]?];
const reads = shared.reads as unknown as Case[];

const read = (kind: ValueKind, text: string): Value => {
  const found = readValue(kind, text);
  if ('unclear' in found || found.value === null) throw new Error(text);
  return found.value;
};

describe('reading values', () => {
  it.each(reads)('%s %j %j', (kind, text, style, says, why, may) => {
    const found = readValue(kind, text, style);
    if (why === undefined) {
      expect(found).toHaveProperty('value');
      const value = 'value' in found ? found.value : undefined;
      expect(value && valueText(value)).toBe(says);
    } else expect(found).toEqual({ unclear: { why, may: may ?? [] } });
  });

  it('is clear when somebody chooses what a value can mean', () => {
    for (const [kind, , , , , may = []] of reads)
      for (const text of may) expect(valueText(read(kind, text))).not.toBe('');
  });

  it('keeps the currency apart', () => {
    for (const [text, currencies] of shared.money as [string, string[]][])
      expect(readAmount(text)).toMatchObject({ value: { currencies } });
  });

  it('knows the same value in other words', () => {
    for (const [kind, a, b, same] of shared.same as [
      ValueKind,
      string,
      string,
      boolean,
    ][]) {
      expect(sameValue(read(kind, a), read(kind, b))).toBe(same);
      expect(valueKey(read(kind, a)) === valueKey(read(kind, b))).toBe(same);
    }
  });

  it('learns from values beside it how a source writes', () => {
    for (const [text = '', decimals, dates] of shared.hints)
      expect([decimalsOf(text), dayOrderOf(text)]).toEqual([decimals, dates]);
  });

  it('adds exactly', () => {
    for (const [numbers, sum] of shared.sums as [string[], string][]) {
      const all = numbers.map((one) => plainDecimal(one) as Decimal);
      expect(decimalText(all.reduce(sumOf))).toBe(sum);
    }
    expect(plainDecimal('1,5')).toBeNull();
    expect(plainDecimal('1.')).toBeNull();
    expect(plainDecimal('1234567890123456789012345')).toBeNull();
    expect(withComma(plainDecimal('1250.50') as Decimal)).toBe('1250,50');
  });
});
