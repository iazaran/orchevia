import { useState } from 'react';
import type { OutsideAction } from '../lib/actions';
import { getBackend } from '../lib/backend';
import { errorMessage } from '../lib/errors';
import { useAppStore } from '../store';
import { Notice } from './Notice';
import './SentActions.css';

/** The word of the person about something of which nobody can tell. */
export function SettleButtons({
  id,
  locked = false,
  onSettled,
}: {
  /** Its line in the record. */
  id: number;
  locked?: boolean;
  onSettled: (action: OutsideAction) => void;
}): React.JSX.Element {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const offline = useAppStore((s) => s.pairedConnection?.online === false);
  const settle = (happened: boolean): void => {
    setBusy(true);
    setProblem(null);
    getBackend()
      .settleOutsideAction(id, happened)
      .then(onSettled)
      .catch((err: unknown) => setProblem(errorMessage(err)))
      .finally(() => setBusy(false));
  };
  return (
    <>
      <div className="sent-buttons">
        <button
          type="button"
          className="btn"
          disabled={busy || offline || locked}
          onClick={() => settle(true)}
        >
          It is there
        </button>
        <button
          type="button"
          className="btn"
          disabled={busy || offline || locked}
          onClick={() => settle(false)}
        >
          It is not there
        </button>
      </div>
      {problem !== null && (
        <Notice inline variant="error">
          {problem}
        </Notice>
      )}
    </>
  );
}
