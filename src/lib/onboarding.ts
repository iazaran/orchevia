import { getBackend } from './backend';
import { WHATS_NEW, WHATS_NEW_SETTING } from './whats-new';

const COMPLETED = 'onboarding.completed';

export async function onboardingCompleted(): Promise<boolean> {
  return (await getBackend().getSetting(COMPLETED)) === '1';
}

/** The first start is over: later starts open Home. Setup can still be opened. */
export async function completeOnboarding(): Promise<void> {
  // First setup: everything is new, so there is no "What's new" to show.
  if (!(await onboardingCompleted()))
    await getBackend().setSetting(WHATS_NEW_SETTING, WHATS_NEW.version);
  await getBackend().setSetting(COMPLETED, '1');
}
