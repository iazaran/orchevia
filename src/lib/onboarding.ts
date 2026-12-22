import { getBackend } from './backend';
import { WHATS_NEW, WHATS_NEW_SETTING } from './whats-new';

const COMPLETED = 'onboarding.completed';
/** The first start is over, but the setup questions were left for later. */
const LATER = 'later';

export async function onboardingCompleted(): Promise<boolean> {
  return ['1', LATER].includes((await getBackend().getSetting(COMPLETED)) ?? '');
}

/** Whether Home still offers the setup questions. Versions before 0.6.0 saved
 * no answers, so the answers alone cannot tell who went through setup. */
export async function setupQuestionsLeft(): Promise<boolean> {
  return (await getBackend().getSetting(COMPLETED)) !== '1';
}

/** The first start is over: later starts open Home. Setup can still be opened. */
export async function completeOnboarding(
  setup: 'answered' | 'later' = 'answered',
): Promise<void> {
  const before = await onboardingCompleted();
  // First setup: everything is new, so there is no "What's new" to show.
  if (!before) await getBackend().setSetting(WHATS_NEW_SETTING, WHATS_NEW.version);
  if (setup === 'answered') await getBackend().setSetting(COMPLETED, '1');
  else if (!before) await getBackend().setSetting(COMPLETED, LATER);
}
