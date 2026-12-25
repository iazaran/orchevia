import { afterEach, describe, expect, it } from 'vitest';
import examples from '../test/language.json';
import { hasWordsOf, setLanguage, setWordsForTests, shown, shownIn, t } from './language';

afterEach(() => {
  setWordsForTests('en', null);
});

describe('texts that are looked up while the app runs', () => {
  // `language.rs` reads the same file.
  it.each(examples.cases)('shows %j', (english, wanted) => {
    setWordsForTests('de', examples.words, examples.names);
    expect(shown(english)).toBe(wanted);
  });

  it('leaves a sentence alone that has its names already', () => {
    setWordsForTests('de', { ...examples.words, 'Run {0}': '{0} ausführen' });
    const title = t('{0} · {1}', [shown('Saved'), 'Home']);
    expect(title).toBe('Gespeichert · Home');
    expect(shown(title)).toBe(title);
    expect(shown(t('Run {0}', ['Home']))).toBe('Home ausführen');
  });

  it('leaves English as it is', () => {
    for (const [english] of examples.cases) expect(shown(english)).toBe(english);
  });
});

describe('the words of results', () => {
  it('stay here when the app speaks another language', async () => {
    await setLanguage('fr');
    expect(shown('Nothing fits.')).toBe('Rien ne correspond.');
    await setLanguage('en');
    expect(shown('Nothing fits.')).toBe('Nothing fits.');
    expect(hasWordsOf('fr')).toBe(true);
    expect(shownIn('fr', 'Nothing fits.')).toBe('Rien ne correspond.');
    await setLanguage('nl');
    expect(shownIn('fr', 'Nothing fits.')).toBe('Rien ne correspond.');
    expect(shownIn('nl', 'Nothing fits.')).toBe('Niets past.');
    expect(shownIn('en', 'Nothing fits.')).toBe('Nothing fits.');
  });
});
