import { beforeAll, describe, expect, it } from 'vitest';
import messages from '../languages/messages.json';
import shared from '../test/reasons.json';
import { evalCondition, parseCondition } from './conditions';
import { loadWordsOf, type Language } from './language';
import listed from './reasons.json';

interface Case {
  name: string;
  text: string;
  condition: string;
  language?: Language;
  /** The words of a third language are not here. */
  rustOnly?: boolean;
  is: boolean;
}

describe('a reason of a list step in a later step', () => {
  beforeAll(() => loadWordsOf('nl'));

  it.each(shared.cases as Case[])('$name', (one) => {
    if (one.rustOnly === true) return;
    const condition = parseCondition(`node.list.output ${one.condition}`);
    const vars = { 'node.list.output': one.text };
    expect(evalCondition(condition, vars, one.language)).toBe(one.is);
  });

  it('knows the beginning in every language that is here', async () => {
    const condition = parseCondition(
      'node.list.output contains "Seule une partie correspond"',
    );
    const vars = { 'node.list.output': 'Slechts een deel past: “INV-1” (customer).' };
    expect(evalCondition(condition, vars, 'nl')).toBe(false);
    await loadWordsOf('fr');
    expect(evalCondition(condition, vars, 'nl')).toBe(true);
  });

  // Somebody who writes another text in a list step changes it here too.
  it.each(listed.reasons)('knows a text that the app has: %s', (reason) => {
    expect(Object.hasOwn(messages, reason)).toBe(true);
  });
});
