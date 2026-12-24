import { useCallback, useEffect, useRef, useState } from 'react';
import {
  actionUrl,
  ACTIONS_PER_PAGE,
  kindWords,
  proofWords,
  STATE_PILL,
  STATE_WORDS,
  type OutsideAction,
  type WhichActions,
} from '../lib/actions';
import { getBackend, mayRun } from '../lib/backend';
import { errorMessage } from '../lib/errors';
import { formatRelative, formatTime } from '../lib/time';
import { useAppStore } from '../store';
import { OutsideLink } from './ExactActions';
import { Notice } from './Notice';
import './SentActions.css';

/** One thing that went out, with what became of it. */
export function SentLine({
  action,
  onSettled,
  onOpenRun,
}: {
  action: OutsideAction;
  onSettled: (action: OutsideAction) => void;
  /** Shows the workflow, and leads to its run. */
  onOpenRun?: () => void;
}): React.JSX.Element {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const offline = useAppStore((s) => s.pairedConnection?.online === false);
  const url = actionUrl(action);
  const proof = proofWords(action);
  const settle = (happened: boolean): void => {
    setBusy(true);
    setProblem(null);
    getBackend()
      .settleOutsideAction(action.id, happened)
      .then(onSettled)
      .catch((err: unknown) => setProblem(errorMessage(err)))
      .finally(() => setBusy(false));
  };
  const text = action.content.trim();
  return (
    <li className={`sent-line${action.state === 'uncertain' ? ' is-uncertain' : ''}`}>
      <div className="sent-head">
        <span className={`status-pill ${STATE_PILL[action.state]}`}>
          {STATE_WORDS[action.state]}
        </span>
        <span className="sent-kind">{kindWords(action.kind)}</span>
        <strong dir="auto">
          {url === null ? (
            action.target
          ) : (
            <OutsideLink url={url}>{action.target}</OutsideLink>
          )}
        </strong>
      </div>
      <p className="sent-about">
        {onOpenRun !== undefined && (
          <>
            <button type="button" className="sent-run" onClick={onOpenRun}>
              {action.workflowName === '' ? 'Open the run' : action.workflowName}
            </button>
            {' · '}
          </>
        )}
        <span dir="auto">{action.step}</span>
        {' · '}
        <time dateTime={action.createdAt} title={formatTime(action.createdAt)}>
          {formatRelative(action.createdAt)}
        </time>
        {action.account !== '' && (
          <>
            {' · as '}
            <span dir="auto">{action.account}</span>
          </>
        )}
      </p>
      {proof !== '' && <p className="sent-proof">{proof}</p>}
      {action.problem !== '' && action.proof !== 'person' && (
        <p className="sent-proof" dir="auto">
          {action.problem}
        </p>
      )}
      {(action.title !== '' || text !== '') && (
        <details className="sent-text">
          <summary>{action.kind === 'file' ? 'What it wrote' : 'What it said'}</summary>
          {action.title !== '' && (
            <p className="exact-title" dir="auto">
              {action.title}
            </p>
          )}
          {text !== '' && (
            <pre className="exact-text" dir="auto">
              {text}
            </pre>
          )}
        </details>
      )}
      {action.state === 'uncertain' && (
        <div className="sent-ask">
          <p>
            The answer got lost, so Orchevia cannot tell whether this happened. Look
            there, then say what you see. It is not done again before that.
          </p>
          {mayRun() && (
            <div className="sent-buttons">
              <button
                type="button"
                className="btn"
                disabled={busy || offline}
                onClick={() => settle(true)}
              >
                It is there
              </button>
              <button
                type="button"
                className="btn"
                disabled={busy || offline}
                onClick={() => settle(false)}
              >
                It is not there
              </button>
            </div>
          )}
        </div>
      )}
      {problem !== null && (
        <Notice inline variant="error">
          {problem}
        </Notice>
      )}
    </li>
  );
}

/** The lines of a list, and more of them when asked. */
export function useSentActions(
  { runId, uncertain }: Pick<WhichActions, 'runId' | 'uncertain'>,
  /** Load again when this changes. */
  version: string,
): {
  actions: OutsideAction[] | null;
  more: boolean;
  busy: boolean;
  problem: string | null;
  loadMore: () => void;
  put: (action: OutsideAction) => void;
} {
  const [actions, setActions] = useState<OutsideAction[] | null>(null);
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const request = useRef(0);
  const load = useCallback(
    (before?: number): void => {
      const mine = ++request.current;
      setBusy(true);
      getBackend()
        .listOutsideActions({
          ...(runId !== undefined && { runId }),
          ...(uncertain === true && { uncertain }),
          ...(before !== undefined && { before }),
          limit: ACTIONS_PER_PAGE,
        })
        .then((found) => {
          if (request.current !== mine) return;
          setProblem(null);
          setMore(found.length === ACTIONS_PER_PAGE);
          setActions((now) =>
            before === undefined ? found : [...(now ?? []), ...found],
          );
        })
        .catch((err: unknown) => {
          if (request.current === mine) setProblem(errorMessage(err));
        })
        .finally(() => {
          if (request.current === mine) setBusy(false);
        });
    },
    [runId, uncertain],
  );
  useEffect(() => {
    const timer = setTimeout(load, 0);
    const requests = request;
    return () => {
      clearTimeout(timer);
      // What is still on its way belongs to another list.
      requests.current++;
    };
  }, [load, version]);
  return {
    actions,
    more,
    busy,
    problem,
    loadMore: () => load(actions?.at(-1)?.id),
    put: (action) =>
      setActions(
        (now) => now?.map((one) => (one.id === action.id ? action : one)) ?? null,
      ),
  };
}

/** What this run sent or changed outside, on its page and beside a question. */
export function RunSent({
  runId,
  version,
}: {
  runId: string;
  version: string;
}): React.JSX.Element | null {
  const { actions, more, busy, loadMore, put } = useSentActions({ runId }, version);
  if (actions === null || actions.length === 0) return null;
  const open = actions.filter((one) => one.state === 'uncertain').length;
  const done = actions.filter((one) => one.state === 'confirmed').length;
  return (
    <details className="run-sent" open={open > 0}>
      <summary>
        Sent and changed by this run
        <span className="field-hint">
          {open > 0
            ? `${String(open)} to look at`
            : `${String(done)}${more ? ' or more' : ''} done`}
        </span>
      </summary>
      <ul className="sent-list">
        {actions.map((action) => (
          <SentLine key={action.id} action={action} onSettled={put} />
        ))}
      </ul>
      {more && (
        <button type="button" className="btn" disabled={busy} onClick={loadMore}>
          {busy ? 'Loading…' : 'Show more'}
        </button>
      )}
    </details>
  );
}
