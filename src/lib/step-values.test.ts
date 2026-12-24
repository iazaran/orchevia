import { expect, it } from 'vitest';
import { usedValues } from './step-values';

it('names what a text uses, once each and in its order', () => {
  const values = [
    { value: '{{input.guest}}', label: 'Input: Guest' },
    { value: '{{node.a.output}}', label: 'Result: Read it' },
  ];
  expect(
    usedValues(
      'Dear {{ input.guest }}, {{node.a.output}} {{input.guest}} {{input.gone}}',
      values,
    ).map(({ label }) => label),
  ).toEqual(['Input: Guest', 'Result: Read it']);
});
