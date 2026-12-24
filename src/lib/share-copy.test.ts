import { expect, it } from 'vitest';
import example from '../test/evidence.json';
import type { Evidence } from './evidence';
import {
  copyHtml,
  copyMarkdown,
  copyNote,
  knownIn,
  replaced,
  turned,
  withWords,
  type Replacement,
} from './share-copy';

const TEXT =
  'Noor asked. The file is in /home/noor/shop/notes. Write to noor@example.com. noor paid 120 EUR. Noora did not.';
const FOUND = [
  { kind: 'person', value: 'Noor' },
  { kind: 'folder', value: '/home/noor/shop' },
  { kind: 'mail', value: 'noor@example.com' },
  { kind: 'amount', value: '120 EUR' },
] as const;
const all = (): Replacement[] => withWords([], FOUND, TEXT);

it('puts the same word for the same value, and leaves longer words alone', () => {
  expect(replaced(TEXT, all())).toBe(
    'Person 1 asked. The file is in Folder 1/notes. Write to Mail address 1. Person 1 paid 120 EUR. Noora did not.',
  );
});

it('turns single replacements off and on again in a text that was changed', () => {
  const start = `${replaced(TEXT, all())} My own words.`;
  const off = turned(start, all(), '/home/noor/shop', false);
  // The name in the folder stays hidden.
  expect(off.text).toContain('The file is in /home/Person 1/shop/notes.');
  expect(turned(off.text, off.all, '/home/noor/shop', true).text).toBe(start);
  const amount = turned(start, all(), '120 EUR', true);
  expect(amount.text).toContain('Person 1 paid Amount 1.');
  expect(amount.text).toContain('My own words.');
});

it('never uses a word that the text has already', () => {
  const text = 'Person 1 is the guest. Lena and Sam work there.';
  const words = withWords(
    [],
    [
      { kind: 'person', value: 'Lena' },
      { kind: 'person', value: 'Sam' },
      { kind: 'person', value: 'Person 1' },
    ],
    text,
  );
  expect(replaced(text, words)).toBe(
    'Person 1 is the guest. Person 2 and Person 3 work there.',
  );
  // What was found again keeps its word.
  expect(withWords(words, [{ kind: 'person', value: 'sam' }], text)).toEqual(words);
});

it('does not replace its own words', () => {
  const words = withWords(all(), [{ kind: 'own', value: 'person' }], TEXT);
  const once = replaced(TEXT, words);
  expect(replaced(once, words)).toBe(once);
  expect(replaced('A person came.', words)).toBe('A Hidden 1 came.');
});

it('says on top what was replaced, and that somebody has to read it', () => {
  const text = replaced(TEXT, all());
  expect(copyNote(text, all())).toBe(
    'This is a copy to share, with private details replaced: names of people, mail addresses, folders. The same word always stands for the same detail. Rules did this, and rules miss things. Read all of it before you share it.',
  );
  expect(copyNote('Nothing here.', all())).toContain('No private detail was replaced');
  expect(copyMarkdown(text, all())).toMatch(/^> This is a copy to share, .*\n\nPerson 1/);
});

it('makes a page that loads nothing and runs nothing', () => {
  const page = copyHtml('# A <b>run</b>\n\n- `<script>x</script>`', []);
  expect(page).toContain('<title>A &lt;b&gt;run&lt;/b&gt;</title>');
  expect(page).toContain("default-src 'none'");
  expect(page).toContain('&lt;script&gt;');
  expect(page).not.toMatch(/<script|<b>|src=|href=/);
});

it('knows accounts and browsers that no rule would find', () => {
  expect(knownIn(example as unknown as Evidence)).toEqual([
    { kind: 'account', value: 'shop-mailbox' },
    { kind: 'account', value: '#shop' },
    { kind: 'host', value: 'Phone of Noor (a1b2c3)' },
  ]);
  const opinions = [{ nodeId: 'a', step: 'A', device: { browser: 'Tablet of Mia' } }];
  const checked = { ...example, opinions } as unknown as Evidence;
  expect(knownIn(checked)).toContainEqual({ kind: 'host', value: 'Tablet of Mia' });
});
