import { describe, expect, it } from 'vitest';
import { appCategories, appNames, askedFor, OTHER_APPS, plainWords } from './app-words';
import { BUSINESS_APPS, isOwnApp } from './business-apps';
import { MCP_CATEGORIES, MCP_PRESETS } from './integrations';
import list from './app-words.json';

const apps = BUSINESS_APPS.map((app) => app.id);
const parts = (text: string): string[] =>
  text
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part !== '');

describe('the words that people use for apps', () => {
  it('knows every business app, by its own name too, and puts it under a kind', () => {
    expect(Object.keys(list.names).sort()).toEqual([...apps].sort());
    for (const app of BUSINESS_APPS) {
      expect(askedFor(app.name).named, app.name).toEqual([app.id]);
      for (const name of appNames(app.id))
        expect(askedFor(name).named, name).toEqual([app.id]);
      // The own app needs no connection, so no list of apps to connect has it.
      expect(appCategories(app.id).length > 0, app.name).toBe(!isOwnApp(app));
    }
    expect(appCategories('odoo')).toEqual(['Business & sales']);
    expect(appCategories('excel')).toEqual(['Work & docs']);
  });

  it('only treats ambiguous aliases as names on their own', () => {
    expect(askedFor('When ready, bill it to my customer').named).toEqual([]);
    expect(askedFor('Read orders.xlsx').named).toEqual([]);
  });

  it('names only things that exist', () => {
    for (const [name, kind] of Object.entries(list.kinds)) {
      expect(MCP_CATEGORIES, name).toContain(kind.under);
      for (const app of parts(kind.apps)) expect(apps, name).toContain(app);
    }
    for (const near of Object.values(list.near).flatMap(parts))
      expect(apps).toContain(near);
    for (const other of list.others)
      for (const kind of parts(other.kinds))
        expect(Object.keys(list.kinds), other.name).toContain(kind);
    for (const { name, setup } of OTHER_APPS)
      if (setup !== null)
        expect(
          MCP_PRESETS.map((preset) => preset.id),
          name,
        ).toContain(setup);
  });

  it('gives no product the name of a business app', () => {
    const own = new Set(apps.flatMap(appNames).map((name) => plainWords(name).join(' ')));
    for (const other of list.others)
      for (const words of parts(other.words))
        expect(own.has(plainWords(words).join(' ')), words).toBe(false);
  });

  it('keeps small words apart from those that mean something', () => {
    // “to do” may hold a small word. A word of its own may not be one.
    const small = new Set(
      Object.values(list.small).flatMap((words) => parts(words).flatMap(plainWords)),
    );
    for (const row of list.words as Record<string, unknown>[])
      for (const language of ['en', 'fr', 'nl', 'de', 'es'])
        for (const words of parts((row[language] as string | undefined) ?? '')) {
          const plain = plainWords(words);
          expect(plain.length, words).toBeGreaterThan(0);
          if (plain.length === 1) expect(small.has(plain[0] ?? ''), words).toBe(false);
        }
  });

  it('reads a sentence', () => {
    const asked = askedFor('Welche Rechnungen sind in Lexware überfällig?');
    expect(asked.named).toEqual(['lexware']);
    expect(asked.fill).toMatchObject({ overdue: 'yes' });
    expect(asked.near).toEqual(['lexware', 'sevdesk']);
    expect(asked.words.map((word) => word.any[0])).toEqual([
      'list',
      'invoice',
      'lexware',
      'unpaid',
    ]);
    // “not paid” is one meaning, also with a word between.
    expect(askedFor('not yet paid').words.map((word) => word.any)).toEqual([
      ['unpaid'],
      ['invoice'],
    ]);
  });
});
