import { useEffect, useState } from 'react';
import { version } from '../../package.json';
import { getBackend, mayEdit } from '../lib/backend';
import type { Benefit } from '../lib/benefit';
import { errorMessage } from '../lib/errors';
import {
  AGAIN_SETTING,
  beginnings,
  feedbackText,
  lasting,
  readAgain,
  type Beginning,
} from '../lib/first-use';
import { formatDate } from '../lib/time';
import { CopyButton } from './CopyButton';
import { Notice } from './Notice';

const FIRST = 8;

function told({ first, tries, secondWeek }: Beginning): string {
  if (first === undefined)
    return tries === 1
      ? 'One try, and no result yet.'
      : `${String(tries)} tries, and no result yet.`;
  const start = `First result on ${formatDate(first)}, ${
    tries === 1 ? 'at the first try' : `at try ${String(tries)}`
  }.`;
  const then = {
    used: 'Used again in its second week, without a correction.',
    corrected: 'Used again in its second week, but each result was corrected.',
    unused: 'Not used in its second week.',
    early: 'Its second week is not over yet.',
  };
  return secondWeek === undefined ? start : `${start} ${then[secondWeek]}`;
}

/** Whether workflows last: first result, second week, and a yes for the next one. */
export function FirstUse({ workflowId }: { workflowId: string }): React.JSX.Element {
  const [open, setOpen] = useState(false);
  const [found, setFound] = useState<{ all: Benefit; now: number } | null>(null);
  const [again, setAgain] = useState<Record<string, boolean>>({});
  const [error, setError] = useState<string | null>(null);
  const [full, setFull] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!open) return;
    let here = true;
    const now = Date.now();
    const backend = getBackend();
    Promise.all([
      backend.whatItBrought({
        from: new Date(0).toISOString(),
        to: new Date(now + 1000).toISOString(),
        workflowIds: workflowId === '' ? [] : [workflowId],
      }),
      backend.getSetting(AGAIN_SETTING),
    ])
      .then(([all, stored]) => {
        if (!here) return;
        setFound({ all, now });
        setAgain(stored === null ? {} : readAgain(stored));
        setError(null);
      })
      .catch((err: unknown) => {
        if (here) setError(errorMessage(err));
      });
    return () => {
      here = false;
    };
  }, [open, workflowId]);
  const answer = async (id: string, yes: boolean): Promise<void> => {
    setBusy(true);
    try {
      const backend = getBackend();
      // Another window or device may have answered for another workflow.
      const stored = await backend.getSetting(AGAIN_SETTING);
      const all = stored === null ? {} : readAgain(stored);
      if (all[id] === yes) Reflect.deleteProperty(all, id);
      else all[id] = yes;
      await backend.setSetting(AGAIN_SETTING, JSON.stringify(all));
      setAgain(all);
      setError(null);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  const all = found === null ? [] : beginnings(found.all, found.now);
  const sums = lasting(all, again);
  const shown = full ? all : all.slice(0, FIRST);
  return (
    <details onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>Do your workflows last?</summary>
      {error !== null && (
        <Notice inline variant="error">
          {error}
        </Notice>
      )}
      {found === null ? (
        error === null && <p role="status">Looking at the first weeks…</p>
      ) : all.length === 0 ? (
        <p>No workflow has done real work yet.</p>
      ) : (
        <div className="first-use">
          <p>
            <strong>
              {sums.atOnce} of {sums.workflows}
            </strong>{' '}
            gave a result at the first try.{' '}
            {sums.known > 0 && (
              <>
                <strong>
                  {sums.used} of {sums.known}
                </strong>{' '}
                did the same work again in the second week, without a correction.
              </>
            )}
          </p>
          <ul className="first-use-list">
            {shown.map((one) => (
              <li key={one.workflowId}>
                <strong dir="auto">{one.workflow}</strong>
                <span>{told(one)}</span>
                <span className="first-use-ask">
                  <span id={`again-${one.workflowId}`}>
                    Would you use it for the next one?
                  </span>
                  <span
                    role="group"
                    aria-labelledby={`again-${one.workflowId}`}
                    className="benefit-buttons"
                  >
                    {[true, false].map((yes) => (
                      <button
                        key={String(yes)}
                        type="button"
                        className="chip-toggle"
                        aria-pressed={again[one.workflowId] === yes}
                        disabled={busy || !mayEdit()}
                        onClick={() => void answer(one.workflowId, yes)}
                      >
                        {yes ? 'Yes' : 'No'}
                      </button>
                    ))}
                  </span>
                </span>
              </li>
            ))}
          </ul>
          {all.length > shown.length && (
            <button type="button" className="btn" onClick={() => setFull(true)}>
              Show all {all.length} workflows
            </button>
          )}
          {found.all.workflows.length > all.length && (
            <p className="field-hint">
              Workflows whose first runs are not kept any more, or that only looked, are
              left out.
            </p>
          )}
          <p className="field-hint">
            This stays on your computer. If you want to tell us how it goes, copy only the
            numbers: they have no names, no days and no texts.
          </p>
          <CopyButton
            text={feedbackText(sums, found.all, version)}
            label="Copy the numbers"
          />
        </div>
      )}
    </details>
  );
}
