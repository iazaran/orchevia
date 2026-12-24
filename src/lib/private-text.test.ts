import { describe, expect, it } from 'vitest';
import shared from '../test/private-text.json';
import { findPrivate, kindName, kindNames, kindOne, PRIVATE_KINDS } from './private-text';

describe('private texts', () => {
  it('names several kinds inside a sentence', () => {
    const kinds = ['Bank accounts (IBAN)', 'Names of people', 'IP addresses'].map(
      (name) => PRIVATE_KINDS.find((kind) => kindName(kind) === name) ?? 'word',
    );
    expect(kindNames(kinds)).toBe(
      'Bank accounts (IBAN), names of people and IP addresses',
    );
  });

  it.each(shared.cases)('finds what the app finds in “$text”', (one) => {
    const found = findPrivate(one.text, 'own' in one ? one.own : []);
    expect(
      found.map(({ kind, start, end }) => [kind, one.text.slice(start, end)]),
    ).toEqual(one.found);
  });

  it('leaves out the kinds that an AI may see', () => {
    const text = 'BE71 0961 2345 6769, jan@example.com';
    expect(findPrivate(text, [], ['iban', 'phone']).map((one) => one.kind)).toEqual([
      'mail',
    ]);
  });

  it('has words for every kind', () => {
    for (const kind of PRIVATE_KINDS) {
      expect(kindName(kind)).not.toBe('');
      expect(kindOne(kind)).not.toBe('Hidden');
    }
  });
});
