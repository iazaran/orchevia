/**
 * Keeps the language of the app where the core reads it: alerts, desktop
 * notifications and the tray come from there. A paired browser has a choice of
 * its own and never changes the one of the computer.
 */
import { getBackend, pairedBrowser } from './backend';
import {
  currentLanguage,
  LANGUAGE_SETTING,
  parseLanguageSetting,
  setLanguage,
  systemLanguage,
  type LanguageChoice,
} from './language';

const settingFor = (choice: LanguageChoice): string =>
  choice === 'system' ? `system:${systemLanguage()}` : choice;

/** Which choice of the person is the last one. Its list can load faster than the
 * list of the one before. */
let chosen = 0;
let saving: Promise<unknown> = Promise.resolve();

/** One after the other, and only what still counts: the last choice stays saved. */
function save(choice: LanguageChoice, mine: number): Promise<void> {
  const next = saving.then(async () => {
    if (mine === chosen)
      await getBackend().setSetting(LANGUAGE_SETTING, settingFor(choice));
  });
  saving = next.catch(() => undefined);
  return next;
}

/** On start: the choice of the computer counts, also after a backup came back. */
export async function syncLanguage(): Promise<void> {
  if (pairedBrowser() !== null) return;
  const mine = chosen;
  const before = currentLanguage().choice;
  const saved = await getBackend().getSetting(LANGUAGE_SETTING);
  // The person chose while the answer was on its way.
  if (mine !== chosen || currentLanguage().choice !== before) return;
  const choice = parseLanguageSetting(saved) ?? before;
  if (choice !== before) await setLanguage(choice);
  if (saved !== settingFor(choice)) await save(choice, mine);
}

/** Changes the language at once, here and for what the computer sends. */
export async function chooseLanguage(choice: LanguageChoice): Promise<void> {
  const mine = ++chosen;
  await setLanguage(choice);
  if (pairedBrowser() === null) await save(choice, mine);
}
