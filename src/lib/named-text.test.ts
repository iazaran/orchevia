import { describe, expect, it } from 'vitest';
import { copyNames, withEdit, withNames, type Earlier } from './named-text';

const values = [
  { value: '{{input.topic}}', label: 'Input: Topic' },
  { value: '{{node.a.output}}', label: 'Result: Outline' },
  { value: '{{node.b.output}}', label: 'Result: Draft' },
  { value: '{{node.c.output}}', label: 'Result: Draft' },
];

const edit = (before: string, edited: string): string =>
  withEdit(before, edited, values, new Map());

describe('names in a text', () => {
  it('shows names and keeps the codes', () => {
    const text = 'Write about {{input.topic}} with {{ node.a.output }}.';
    const shown = withNames(text, values);
    expect(shown).toBe('Write about [Input: Topic] with [Result: Outline].');
    expect(edit(text, `${shown} Now.`)).toBe(
      'Write about {{input.topic}} with {{ node.a.output }}. Now.',
    );
  });

  it('leaves what is not clear as it is', () => {
    // Two steps have this name, this one is gone, and this one is only a text.
    const text = '{{node.b.output}} {{node.gone.output}} \\{{input.topic}}';
    expect(withNames(text, values)).toBe(text);
    expect(edit('', '[Result: Draft] [1] [source needed]')).toBe(
      '[Result: Draft] [1] [source needed]',
    );
  });

  it('does not touch a text that has such a name already', () => {
    const text = '[Input: Topic] is {{input.topic}}';
    expect(withNames(text, values)).toBe(text);
    expect(edit(text, `${text}.`)).toBe(`${text}.`);
  });

  it('keeps what somebody writes or pastes, also when it is such a name', () => {
    expect(edit('', '[Input: Topic]')).toBe('[Input: Topic]');
    expect(edit('Say {{input.topic}}', 'Say [Input: Topic] or [Result: Outline]')).toBe(
      'Say {{input.topic}} or [Result: Outline]',
    );
    expect(edit('Say {{input.topic}}', 'Say [Result: Outline]')).toBe(
      'Say [Result: Outline]',
    );
    // Letter by letter, too.
    let text = '';
    for (const letter of '[Input: Topic]') text = edit(text, text + letter);
    expect(text).toBe('[Input: Topic]');
  });

  it('keeps each value where the text around it changes', () => {
    const text = '{{input.topic}}, {{node.a.output}}, {{input.topic}}';
    const shown = withNames(text, values);
    expect(edit(text, `New: ${shown}`)).toBe(`New: ${text}`);
    expect(edit(text, shown.replace(', [Result: Outline],', ' and'))).toBe(
      '{{input.topic}} and {{input.topic}}',
    );
    expect(edit(text, shown.slice(0, -1))).toBe(
      '{{input.topic}}, {{node.a.output}}, [Input: Topic',
    );
    expect(edit(text, '')).toBe('');
  });

  it('takes a value back with Undo, and when it was cut or copied', () => {
    const earlier: Earlier = new Map();
    const text = 'About {{input.topic}} now';
    const shorter = withEdit(text, 'About [Input: Topic now', values, earlier);
    expect(shorter).toBe('About [Input: Topic now');
    expect(withEdit(shorter, 'About [Input: Topic] now', values, earlier)).toBe(text);
    const empty = withEdit(text, '', values, earlier);
    // Another text with the same name was written by somebody else.
    expect(withEdit(empty, 'Read [Input: Topic]', values, earlier)).toBe(
      'Read [Input: Topic]',
    );
    expect(withEdit(empty, 'About [Input: Topic] now', values, earlier)).toBe(text);
    // Cut in one field, and pasted into another one.
    const shown = withNames(text, values);
    copyNames(text, values, 0, shown.length);
    expect(edit('First. ', `First. ${shown}`)).toBe(`First. ${text}`);
    copyNames('plain', values, 0, 5);
    expect(edit('First. ', `First. ${shown}`)).toBe(`First. ${shown}`);
  });
});
