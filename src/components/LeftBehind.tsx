// Settings › Tools & folders: copies of projects that runs left behind.
import { useEffect, useState } from 'react';
import { getBackend } from '../lib/backend';
import { errorMessage } from '../lib/errors';
import { shown } from '../lib/language';
import { formatBytes } from '../lib/outputs';
import type { LeftBehind, LookedAt } from '../lib/run-controls';
import { formatRelative, formatTime } from '../lib/time';
import { useAppStore } from '../store';
import { confirmDialog } from './ConfirmDialog';
import { Notice, useNoticeMessage } from './Notice';
import './LeftBehind.css';

const lastPart = (path: string): string => path.split(/[\\/]/).pop() ?? path;
const sizeText = (bytes: number, whole: boolean): string =>
  whole ? formatBytes(bytes) : `more than ${formatBytes(bytes)}`;

export function LeftBehindSection(): React.JSX.Element {
  const openRun = useAppStore((s) => s.openRunInRuns);
  const [copies, setCopies] = useState<LeftBehind[] | null>(null);
  /** What a look at the files of each told, by its folder. */
  const [looked, setLooked] = useState<ReadonlyMap<string, LookedAt>>(new Map());
  const [chosen, setChosen] = useState<readonly string[]>([]);
  const [busy, setBusy] = useState(false);
  const [round, setRound] = useState(0);
  const [message, setMessage, variant, event] = useNoticeMessage();

  useEffect(() => {
    let left = false;
    const over = (): boolean => left;
    const look = async (): Promise<void> => {
      const found = await getBackend().leftBehind();
      if (over()) return;
      setCopies(found);
      setLooked(new Map());
      // One after another: a large folder keeps the disk busy.
      for (const { path } of found) {
        const seen = await getBackend()
          .lookAtLeftBehind(path)
          .catch((error: unknown) => errorMessage(error));
        if (over()) return;
        if (typeof seen === 'string') {
          // It went since the list was made.
          setCopies((all) => (all ?? []).filter((one) => one.path !== path));
          setMessage(seen, 'warn');
        } else setLooked((known) => new Map(known).set(path, seen));
      }
    };
    look().catch((error: unknown) => {
      if (!over()) setMessage(errorMessage(error), 'error');
    });
    return () => {
      left = true;
    };
  }, [round, setMessage]);

  const mayGo = (path: string): boolean => {
    const seen = looked.get(path);
    return seen !== undefined && seen.stays === undefined;
  };
  const going = chosen.filter(mayGo);
  const sizes = going.flatMap((path) => looked.get(path) ?? []);
  const bytes = sizes.reduce((sum, one) => sum + one.bytes, 0);
  const whole = sizes.every((one) => one.whole);

  const remove = async (): Promise<void> => {
    const sure = await confirmDialog({
      title:
        going.length === 1
          ? 'Remove this copy?'
          : `Remove ${String(going.length)} copies?`,
      message:
        going.length === 1
          ? 'Git has all of the work in it, and that stays in your project. The folder goes with everything else in it, such as installed packages. You cannot bring it back.'
          : 'Git has all of the work in them, and that stays in your projects. The folders go with everything else in them, such as installed packages. You cannot bring them back.',
      names: going,
      confirmLabel: 'Remove',
      danger: true,
    });
    if (!sure) return;
    setBusy(true);
    setMessage(null);
    const stayed: string[] = [];
    for (const path of going) {
      try {
        const answer = await getBackend().removeLeftBehind(path);
        if (!answer.removed) stayed.push(answer.reason ?? '');
      } catch (error) {
        stayed.push(errorMessage(error));
      }
    }
    const gone = going.length - stayed.length;
    const why = [...new Set(stayed.map((one) => shown(one)))].join(' ');
    if (gone === 0) setMessage(`Not removed. ${why}`, 'warn');
    else if (stayed.length > 0)
      setMessage(
        `Copies removed: ${String(gone)}. Copies that stay: ${String(stayed.length)}. ${why}`,
        'warn',
      );
    else
      setMessage(
        gone === 1 ? 'Copy removed.' : `${String(gone)} copies removed.`,
        'info',
      );
    setChosen([]);
    setBusy(false);
    setRound((last) => last + 1);
  };

  const row = (one: LeftBehind): React.JSX.Element => {
    const seen = looked.get(one.path);
    const stays = seen === undefined ? one.stays : seen.stays;
    return (
      <li key={one.path}>
        <label className="check-row left-behind-copy">
          <input
            type="checkbox"
            checked={going.includes(one.path)}
            disabled={busy || !mayGo(one.path)}
            onChange={(e) =>
              setChosen(
                e.target.checked
                  ? [...chosen, one.path]
                  : chosen.filter((path) => path !== one.path),
              )
            }
          />
          <span>
            <strong>{one.workflow ?? 'A run that is not in the history any more'}</strong>
            <span className="field-hint">
              Copy of {lastPart(one.repo)}
              {one.madeAt !== undefined && (
                <span title={formatTime(one.madeAt)}>
                  {' · '}
                  {formatRelative(one.madeAt)}
                </span>
              )}
              {seen !== undefined && seen.bytes > 0 && (
                <> · {sizeText(seen.bytes, seen.whole)}</>
              )}
            </span>
            <code>{one.path}</code>
            <span className="field-hint">
              {stays !== undefined
                ? `It stays. ${stays}`
                : seen === undefined
                  ? 'Looking at its files…'
                  : 'Git has all of the work in it, so it can go.'}
            </span>
          </span>
        </label>
        <div className="alert-channel-actions">
          <button
            type="button"
            className="btn btn-ghost btn-inline"
            onClick={() => {
              getBackend()
                .openLeftBehind(one.path)
                .catch((error: unknown) => setMessage(errorMessage(error), 'error'));
            }}
          >
            Open folder
          </button>
          {one.runId !== undefined && (
            <button
              type="button"
              className="btn btn-ghost btn-inline"
              onClick={() => void openRun(one.runId ?? '')}
            >
              Open run
            </button>
          )}
        </div>
      </li>
    );
  };

  return (
    <section id="left-behind" aria-labelledby="left-behind-title" tabIndex={-1}>
      <h2 id="left-behind-title" className="section-title">
        What runs left behind
      </h2>
      <p className="field-hint section-hint">
        A workflow can let each run work in its own copy of a project. Orchevia removes
        that copy after the run, but not while something in it is saved nowhere else.
        {copies !== null && copies.length > 0 && <> These copies are still there.</>}
      </p>
      {message !== null && (
        <Notice variant={variant} eventId={event} onDismiss={() => setMessage(null)}>
          {message}
        </Notice>
      )}
      {copies === null ? (
        message === null && <p className="field-hint">Looking…</p>
      ) : copies.length === 0 ? (
        <p className="field-hint">There is nothing to clean up.</p>
      ) : (
        <>
          <ul className="alert-channels left-behind" aria-labelledby="left-behind-title">
            {copies.map(row)}
          </ul>
          <div className="section-actions">
            <button
              type="button"
              className="btn btn-danger"
              disabled={busy || going.length === 0}
              onClick={() => void remove()}
            >
              {busy
                ? 'Removing…'
                : going.length === 0
                  ? 'Remove…'
                  : going.length === 1
                    ? 'Remove 1 copy…'
                    : `Remove ${String(going.length)} copies…`}
            </button>
            <button
              type="button"
              className="btn btn-ghost"
              disabled={busy}
              onClick={() => setRound((last) => last + 1)}
            >
              Check again
            </button>
            {bytes > 0 && (
              <span className="field-hint">
                That makes room: {sizeText(bytes, whole)}
              </span>
            )}
          </div>
        </>
      )}
    </section>
  );
}
