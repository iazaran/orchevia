import { describe, expect, it } from 'vitest';
import { withCodes, withNames } from './named-text';

const values = [
  { value: '{{input.topic}}', label: 'Input: Topic' },
  { value: '{{node.a.output}}', label: 'Result: Outline' },
  { value: '{{node.b.output}}', label: 'Result: Draft' },
  { value: '{{node.c.output}}', label: 'Result: Draft' },
];

describe('names in a text', () => {
  it('shows names and keeps the codes', () => {
    const text = 'Write about {{input.topic}} with {{ node.a.output }}.';
    const shown = withNames(text, values);
    expect(shown).toBe('Write about [Input: Topic] with [Result: Outline].');
    expect(withCodes(`${shown} Now.`, values)).toBe(
      'Write about {{input.topic}} with {{node.a.output}}. Now.',
    );
  });

  it('leaves what is not clear as it is', () => {
    // Two steps have this name, this one is gone, and this one is only a text.
    const text = '{{node.b.output}} {{node.gone.output}} \\{{input.topic}}';
    expect(withNames(text, values)).toBe(text);
    expect(withCodes('[Result: Draft] [1] [source needed]', values)).toBe(
      '[Result: Draft] [1] [source needed]',
    );
  });

  it('does not touch a text that has such a name already', () => {
    const text = '[Input: Topic] is {{input.topic}}';
    expect(withNames(text, values)).toBe(text);
  });
});
