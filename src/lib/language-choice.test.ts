import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as backendModule from './backend';
import { currentLanguage, setLanguage, shown } from './language';
import { chooseLanguage, syncLanguage } from './language-choice';

const speaks = (...languages: string[]): void => {
  vi.spyOn(navigator, 'languages', 'get').mockReturnValue(languages);
};
const asBrowser = (): void => {
  vi.spyOn(backendModule, 'pairedBrowser').mockReturnValue({
    computerName: 'Test computer',
  } as unknown as ReturnType<typeof backendModule.pairedBrowser>);
};

beforeEach(async () => {
  localStorage.clear();
  backendModule.__setMockBackendForTests();
  await setLanguage('system');
});
afterEach(async () => {
  vi.restoreAllMocks();
  localStorage.clear();
  await setLanguage('system');
});

describe('the language of the app', () => {
  it('is the one of the computer at the first start, and the core learns it', async () => {
    speaks('de-AT', 'en');
    await setLanguage('system');
    await syncLanguage();
    expect(currentLanguage()).toMatchObject({ choice: 'system', language: 'de' });
    expect(document.documentElement.lang).toBe('de');
    expect(shown('Settings')).toBe('Einstellungen');
    expect(await backendModule.getBackend().getSetting('ui.language')).toBe('system:de');
  });

  it('is English on a computer that speaks none of the five', async () => {
    speaks('ja-JP', 'ko');
    await setLanguage('system');
    await syncLanguage();
    expect(currentLanguage().language).toBe('en');
    expect(await backendModule.getBackend().getSetting('ui.language')).toBe('system:en');
  });

  it('changes at once and is kept for the core', async () => {
    await chooseLanguage('fr');
    expect(document.documentElement.lang).toBe('fr');
    expect(shown('Settings')).toBe('Paramètres');
    expect(await backendModule.getBackend().getSetting('ui.language')).toBe('fr');
    await chooseLanguage('en');
    expect(shown('Settings')).toBe('Settings');
  });

  it('follows the saved choice, for example after a backup came back', async () => {
    await backendModule.getBackend().setSetting('ui.language', 'es');
    await syncLanguage();
    expect(currentLanguage()).toMatchObject({ choice: 'es', language: 'es' });
  });

  it('keeps a choice that the person makes while the saved one is read', async () => {
    const backend = backendModule.getBackend();
    let answer = (_value: string | null): void => undefined;
    vi.spyOn(backend, 'getSetting').mockReturnValue(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    const reading = syncLanguage();
    await setLanguage('nl');
    answer('es');
    await reading;
    expect(currentLanguage().choice).toBe('nl');
  });

  it('is its own in a paired browser, which never changes the one of the computer', async () => {
    const backend = backendModule.getBackend();
    await backend.setSetting('ui.language', 'es');
    asBrowser();
    const saving = vi.spyOn(backend, 'setSetting');
    await syncLanguage();
    expect(currentLanguage().language).toBe('en');
    await chooseLanguage('de');
    expect(currentLanguage().language).toBe('de');
    expect(saving).not.toHaveBeenCalled();
    expect(await backend.getSetting('ui.language')).toBe('es');
  });

  it('refuses a language that the app does not have', async () => {
    const backend = backendModule.getBackend();
    for (const value of ['it', 'system', 'system:it', 'system:de:de', ''])
      await expect(backend.setSetting('ui.language', value)).rejects.toThrow();
  });
});
