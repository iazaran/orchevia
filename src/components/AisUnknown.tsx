import { useState } from 'react';
import { useAppStore } from '../store';
import { Notice } from './Notice';

/** In place of a yes to ask an AI, while the page cannot say with which settings it
 * would be asked. */
export function AisUnknown(): React.JSX.Element {
  const refreshProfiles = useAppStore((s) => s.refreshProfiles);
  const [busy, setBusy] = useState(false);
  return (
    <Notice inline variant="warn">
      Orchevia could not read the settings of your AIs, so it cannot show you who would
      get your texts. No AI is asked now.{' '}
      <button
        type="button"
        className="btn btn-ghost btn-inline"
        disabled={busy}
        onClick={() => {
          setBusy(true);
          void refreshProfiles().finally(() => setBusy(false));
        }}
      >
        Try again
      </button>
    </Notice>
  );
}
