import { useState } from 'react';
import { computerMessage } from '../lib/lookout';
import { useAppStore } from '../store';
import { HelpMark } from './HelpMark';
import { Notice } from './Notice';
import { Segmented } from './Segmented';
import { SentLine, useSentActions } from './SentActions';

/** Everything that the workflows sent or changed outside, over all runs. */
export function SentView(): React.JSX.Element {
  const [uncertain, setUncertain] = useState(false);
  const [version, setVersion] = useState(0);
  const [message, setMessage] = useState<string | null>(null);
  const openRunInRuns = useAppStore((s) => s.openRunInRuns);
  const setView = useAppStore((s) => s.setView);
  const { actions, more, busy, problem, loadMore, put } = useSentActions(
    { uncertain },
    String(version),
  );
  const wrong = message ?? problem;
  return (
    <>
      <div className="topbar">
        <h1>Sent and changed</h1>
        <HelpMark />
        <span className="topbar-sub">
          Every message, comment and file that your workflows sent or wrote, and whether
          it arrived.
        </span>
        <div className="topbar-actions">
          <button
            className="btn"
            disabled={busy}
            onClick={() => setVersion((now) => now + 1)}
          >
            {busy ? 'Loading…' : 'Refresh'}
          </button>
          <button className="btn btn-ghost" onClick={() => setView('runs')}>
            Runs <span aria-hidden="true">→</span>
          </button>
        </div>
      </div>
      <div className="view">
        {wrong !== null && (
          <Notice inline variant="error">
            {wrong}
          </Notice>
        )}
        <div className="sent-filter" data-help="sent-filter">
          <Segmented
            label="Which ones"
            value={uncertain ? 'uncertain' : 'all'}
            options={[
              { value: 'all', label: 'Everything' },
              { value: 'uncertain', label: 'Please look' },
            ]}
            onChange={(value) => setUncertain(value === 'uncertain')}
          />
        </div>
        {actions !== null && actions.length === 0 && (
          <div className="empty-state">
            <h2>{uncertain ? 'Nothing to look at' : 'Nothing was sent yet'}</h2>
            <p>
              {uncertain
                ? 'Orchevia knows what became of everything that went out.'
                : 'When a workflow sends a message, posts a comment or writes a file, you see it here. Rehearsals send nothing, so they are not in this list.'}
            </p>
          </div>
        )}
        {actions !== null && actions.length > 0 && (
          <ul className="sent-list" aria-label="Sent and changed">
            {actions.map((action) => (
              <SentLine
                key={action.id}
                action={action}
                onSettled={put}
                onOpenRun={() => {
                  setMessage(null);
                  openRunInRuns(action.runId).catch((err: unknown) =>
                    setMessage(computerMessage(err)),
                  );
                }}
              />
            ))}
          </ul>
        )}
        {more && (
          <button className="btn sent-more" disabled={busy} onClick={loadMore}>
            {busy ? 'Loading…' : 'Show more'}
          </button>
        )}
      </div>
    </>
  );
}
