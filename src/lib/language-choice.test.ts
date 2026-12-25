import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as backendModule from './backend';
import * as languageModule from './language';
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

  /** Loads a list only when the test says so. */
  const slowly = (language: 'fr' | 'system'): (() => void) => {
    let go = (): void => undefined;
    const waits = new Promise<void>((resolve) => {
      go = resolve;
    });
    vi.spyOn(languageModule, 'setLanguage').mockImplementationOnce(async (choice) => {
      expect(choice).toBe(language);
      await waits;
    });
    return () => {
      go();
    };
  };

  it('keeps the last of two quick choices, also when the first one is slower', async () => {
    const backend = backendModule.getBackend();
    const saving = vi.spyOn(backend, 'setSetting');
    const loaded = slowly('fr');
    const first = chooseLanguage('fr');
    await chooseLanguage('de');
    loaded();
    await first;
    expect(currentLanguage().choice).toBe('de');
    expect(saving.mock.calls).toEqual([['ui.language', 'de']]);
  });

  it('saves the last choice last, also when the computer is slow', async () => {
    const backend = backendModule.getBackend();
    const save = backend.setSetting.bind(backend);
    let go = (): void => undefined;
    const waits = new Promise<void>((resolve) => {
      go = resolve;
    });
    const saving = vi
      .spyOn(backend, 'setSetting')
      .mockImplementationOnce(async (...it) => {
        await waits;
        await save(...it);
      });
    const first = chooseLanguage('fr');
    await vi.waitFor(() => {
      expect(saving).toHaveBeenCalled();
    });
    const second = chooseLanguage('de');
    await setLanguage('de');
    go();
    await Promise.all([first, second]);
    expect(await backend.getSetting('ui.language')).toBe('de');
  });

  it('does not save the choice of before over one that is made at the start', async () => {
    const backend = backendModule.getBackend();
    await setLanguage('nl');
    // This computer speaks another language than when that was saved.
    await backend.setSetting('ui.language', 'system:fr');
    const loaded = slowly('system');
    const reading = syncLanguage();
    await vi.waitFor(() => {
      expect(languageModule.setLanguage).toHaveBeenCalled();
    });
    await chooseLanguage('de');
    const saving = vi.spyOn(backend, 'setSetting');
    loaded();
    await reading;
    expect(saving).not.toHaveBeenCalled();
    expect(await backend.getSetting('ui.language')).toBe('de');
  });

  it('does not go back to the saved choice while a new one is loading', async () => {
    const backend = backendModule.getBackend();
    await backend.setSetting('ui.language', 'es');
    const reading = syncLanguage();
    const choosing = chooseLanguage('fr');
    await Promise.all([reading, choosing]);
    expect(currentLanguage().choice).toBe('fr');
    expect(await backend.getSetting('ui.language')).toBe('fr');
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
