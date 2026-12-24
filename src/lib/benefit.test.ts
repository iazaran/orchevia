import { expect, test } from 'vitest';
import shared from '../test/benefit.json';
import {
  parseWorkValue,
  sumPieces,
  type Piece,
  type Sums,
  type WorkValue,
} from './benefit';
import { sameNumbers } from '../test/same-numbers';

test.each(shared.values)('reads “$text” as the desktop app', (one) => {
  const error = 'error' in one ? one.error : undefined;
  if (error === undefined) expect(() => parseWorkValue(one.text)).not.toThrow();
  else expect(() => parseWorkValue(one.text)).toThrow(error);
});

const { pieces, sums } = shared as unknown as {
  pieces: Piece[];
  sums: {
    name: string;
    byHand: Record<string, number>;
    value: WorkValue;
    result: Sums;
  }[];
};
test.each(sums)('adds up the same as the desktop app: $name', (one) => {
  sameNumbers(sumPieces(pieces, one.byHand, one.value), one.result);
});
