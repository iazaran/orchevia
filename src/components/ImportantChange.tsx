import { useEffect, useState } from 'react';
import { getBackend } from '../lib/backend';
import {
  bothSeen,
  changeToShow,
  IMPORTANT_CHANGES,
  IMPORTANT_CHANGES_LOCAL,
  IMPORTANT_CHANGES_SETTING,
  readSeenChanges,
  writeSeenChanges,
  type ImportantChange,
  type SeenChanges,
} from '../lib/important-changes';
import { onboardingCompleted } from '../lib/onboarding';
import { readLocal, writeLocal } from '../lib/storage';
import { version } from '../../package.json';
import { Notice } from './Notice';
import { OutsideLink } from './OutsideLink';

/** What the computer and this browser remember. An older computer does not know the
 * setting, and a browser that may only look cannot save it there. */
const remembered = async (): Promise<SeenChanges | null> =>
  bothSeen(
    readSeenChanges(
      await getBackend()
        .getSetting(IMPORTANT_CHANGES_SETTING)
        .catch(() => null),
    ),
    readSeenChanges(readLocal(IMPORTANT_CHANGES_LOCAL)),
  );

const remember = (seen: SeenChanges): Promise<void> =>
  getBackend()
    .setSetting(IMPORTANT_CHANGES_SETTING, writeSeenChanges(seen))
    .catch(() => writeLocal(IMPORTANT_CHANGES_LOCAL, writeSeenChanges(seen)));

/** What this person knows. Somebody who starts today has nothing that changed. */
async function seenSoFar(): Promise<SeenChanges> {
  const known = await remembered();
  if (known !== null) return known;
  const earlier =
    (await onboardingCompleted()) || (await getBackend().listRuns(1)).length > 0;
  const first = { since: earlier ? '' : version, closed: [] };
  // Tomorrow there are runs, and nobody knows any more that today was the first day.
  if (!earlier) await remember(first);
  return first;
}

/** One line at the top while something changed for people who use Orchevia already. */
export function ImportantChangeBar({
  changes = IMPORTANT_CHANGES,
}: {
  changes?: readonly ImportantChange[];
}): React.JSX.Element | null {
  const [seen, setSeen] = useState<SeenChanges | null>(null);
  useEffect(() => {
    let alive = true;
    seenSoFar()
      .then((found) => {
        if (alive) setSeen(found);
      })
      // Without an answer of the computer nothing is shown, and nothing is saved.
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);
  const change = seen === null ? undefined : changeToShow(seen, changes);
  if (seen === null || change === undefined) return null;
  const close = (): void => {
    const next = { ...seen, closed: [...seen.closed, change.id] };
    setSeen(next);
    // Another window or device can have closed another one meanwhile.
    void remembered().then((now) => remember(bothSeen(next, now) ?? next));
  };
  return (
    <Notice
      inline
      variant="info"
      className="important-change"
      dismissLabel="Close this message"
      onDismiss={close}
    >
      <span>{change.text}</span>
      {change.link !== undefined && (
        <>
          {' '}
          <OutsideLink url={change.link}>Read the guide</OutsideLink>
        </>
      )}
    </Notice>
  );
}
