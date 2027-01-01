import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { getBackend, mayRun } from '../lib/backend';
import { answerFacts, useCheckedWords } from '../lib/checked-words';
import { withNote } from '../lib/fact-check';
import { draftOf, keepDraft, shouldLook } from '../lib/decision-drafts';
import { errorMessage } from '../lib/errors';
import {
  draftProblem,
  editsOf,
  exactIn,
  holds,
  VALID_HOURS,
  type ExactApproval,
} from '../lib/exact';
import type { StoredNodeResult, StoredRun } from '../lib/workflow';
import { useAppStore } from '../store';
import { AfterYes, ApprovalOffer } from './ApprovalOffer';
import { ExactActions } from './ExactActions';
import { Fold } from './Fold';
import { Notice } from './Notice';

/**
 * One question of a run, with everything that belongs to the answer. The run
 * page and the Inbox show the same, on every device.
 */
export function ApprovalDecision({
  run,
  row,
  question,
  busy,
  decide,
  onChecked,
}: {
  run: StoredRun;
  /** The row that waits. */
  row: StoredNodeResult;
  /** The name of the step, where nothing else on the page says it. */
  question?: string;
  /** A decision about this run is on its way. */
  busy: boolean;
  /** Does the work, shows what went wrong, and loads the run again. */
  decide: (work: () => Promise<void>) => void;
  /** The run goes on, to look at the new version first. */
  onChecked: () => void;
}): React.JSX.Element {
  const id = useId();
  const paired = useAppStore((s) => s.pairedConnection);
  const offline = paired?.online === false;
  const [kept, setKept] = useState(() => draftOf(run.id, row.id));
  const [goOn, setGoOn] = useState(false);
  const [looking, setLooking] = useState(false);
  const [checking, setChecking] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  // A look replaces what the row says, until the row itself is newer.
  const [looks, setLooks] = useState(0);
  const [looked, setLooked] = useState<{ exact: ExactApproval; of?: string } | null>(
    null,
  );
  const said = row.structuredJson;
  const exact = looked !== null && looked.of === said ? looked.exact : exactIn(row);
  const { note, words, allow: notes = {} } = kept;
  const keep = (next: Partial<typeof kept>): void => {
    const draft = { ...kept, ...next };
    setKept(draft);
    keepDraft(run.id, row.id, draft);
  };

  const checked = useCheckedWords(run.id, row.id, exact, words, looks);
  const facts = exact === null ? null : answerFacts(exact, checked, notes);
  const setNote = (nodeId: string, key: string, text: string | undefined): void => {
    const next = withNote(notes[nodeId] ?? {}, key, text);
    const { [nodeId]: _node, ...rest } = notes;
    keep({ allow: Object.keys(next).length === 0 ? rest : { ...rest, [nodeId]: next } });
  };

  const notReady = run.notReady?.why;
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const look = useCallback((): void => {
    setLooking(true);
    setProblem(null);
    getBackend()
      .lookAgain(run.id, row.id)
      .then((now) => {
        if (alive.current) {
          setLooked({ exact: now, ...(said !== undefined && { of: said }) });
          setLooks((n) => n + 1);
        }
        // The lists say whether a text is ready.
        if (now.notReady?.why !== notReady)
          void Promise.all([
            useAppStore.getState().refreshRuns(),
            useAppStore.getState().refreshActiveRuns(),
          ]).catch(() => undefined);
      })
      .catch((err: unknown) => {
        if (alive.current) setProblem(errorMessage(err));
      })
      .finally(() => {
        if (alive.current) setLooking(false);
      });
  }, [run.id, row.id, said, notReady]);
  const isExact = exact !== null;
  useEffect(() => {
    if (!isExact || offline || !mayRun()) return;
    if (!shouldLook(run.id, row.id, Date.now())) return;
    // After the paint: this one shows that it looks.
    const timer = setTimeout(look, 0);
    return () => clearTimeout(timer);
  }, [isExact, offline, run.id, row.id, look]);

  const checkNew = (): void => {
    setChecking(true);
    setProblem(null);
    getBackend()
      .checkNewVersion(run.id, row.id)
      .then(onChecked)
      .catch((err: unknown) => {
        if (alive.current) setProblem(errorMessage(err));
      })
      .finally(() => {
        if (alive.current) setChecking(false);
      });
  };

  const answer = (approved: boolean): void => {
    decide(async () => {
      const edits = exact === null ? [] : editsOf(exact, words);
      try {
        await getBackend().approveRun(
          run.id,
          approved,
          note === '' ? undefined : note,
          row.id,
          ...(exact !== null && approved
            ? [
                {
                  seen: exact.seen,
                  edits,
                  ...(facts !== null && facts.allow.length > 0 && { allow: facts.allow }),
                },
              ]
            : []),
        );
      } catch (err) {
        // Something may be new, so show how it is now.
        if (exact !== null && approved && alive.current) look();
        throw err;
      }
      keepDraft(run.id, row.id, { note: '', words: {} });
      if (approved && goOn && note === '')
        await getBackend()
          .letApprovalPass(run.id, row.nodeId)
          .catch((err: unknown) =>
            useAppStore.getState().pushUiNotice({
              content: `Approved. The next run asks again, as this could not be saved: ${errorMessage(err)}`,
              variant: 'warn',
            }),
          );
    });
  };

  const locked = busy || offline || checking;
  const wrong = exact?.actions.some((action) => draftProblem(action, words) !== null);
  const changed = exact !== null && editsOf(exact, words).length > 0;
  const blocked = exact?.blocked !== undefined;
  const tries = (exact?.actions ?? []).flatMap(({ earlier = [] }) => earlier);
  const doubts = tries.filter((one) => one.found === 'nobodyKnows').length;
  const held = tries.some(holds);
  const isDone =
    exact !== null &&
    exact.actions.length > 0 &&
    exact.actions.every((action) => action.done === true);
  return (
    <div className="approval-decision">
      {question !== undefined && (
        <h3 className="approval-title" dir="auto">
          {question}
        </h3>
      )}
      {/* The question belongs next to its answer, not only in the step below. */}
      {row.error !== undefined && row.error !== '' && (
        <p className="approval-question" dir="auto">
          {row.error}
        </p>
      )}
      {exact === null ? (
        <>
          <AfterYes run={run} nodeId={row.nodeId} />
          <ApprovalOffer
            runId={run.id}
            noted={note !== ''}
            checked={goOn}
            onChange={setGoOn}
          />
        </>
      ) : (
        <>
          {exact.notice !== undefined && (
            <Notice inline variant="warn" className="exact-notice">
              <strong>Your earlier yes does not count any more.</strong> {exact.notice}{' '}
              Nothing was sent. Please decide again.
            </Notice>
          )}
          {exact.blocked !== undefined && (
            <Notice inline variant="error" className="exact-notice">
              {exact.blocked}
              {exact.again !== undefined && mayRun() && (
                <div className="exact-again">
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={locked || looking}
                    onClick={checkNew}
                  >
                    {checking ? 'Starting…' : 'Check the new version'}
                  </button>
                  <span>
                    This runs again: {exact.again.steps.join(', ')}.
                    {exact.again.aiSteps > 0 &&
                      (exact.again.aiSteps === 1
                        ? ' One of them asks an AI.'
                        : ` ${String(exact.again.aiSteps)} of them ask an AI.`)}{' '}
                    Then you are asked again.
                  </span>
                </div>
              )}
            </Notice>
          )}
          <ExactActions
            exact={exact}
            draft={words}
            locked={locked}
            factsOf={(action) => ({
              ...checked(action),
              notes: notes[action.nodeId] ?? {},
              ...(mayRun() &&
                !blocked && {
                  onNote: (key, text) => setNote(action.nodeId, key, text),
                }),
            })}
            {...(mayRun() && !blocked && { onDraft: (words) => keep({ words }) })}
            {...(mayRun() && { onSettled: look })}
          />
          {mayRun() && (
            <div className="approval-looks">
              <button
                type="button"
                className="btn btn-ghost"
                disabled={locked || looking}
                onClick={look}
              >
                {looking ? 'Looking…' : 'Look again'}
              </button>
              <span className="field-hint" role="status">
                {looking
                  ? 'Orchevia checks that everything is still as you see it.'
                  : `Orchevia checks once more right before it sends. Your yes counts for ${String(VALID_HOURS)} hours.`}
              </span>
            </div>
          )}
        </>
      )}
      {problem !== null && (
        <Notice inline variant="error" className="exact-notice">
          {problem}
        </Notice>
      )}
      {mayRun() ? (
        <>
          <Fold open={note !== ''} className="approval-note">
            <summary>Add a note</summary>
            <div className="field">
              <label className="field-label" htmlFor={`${id}-note`}>
                Note (optional, kept with your answer)
              </label>
              <textarea
                id={`${id}-note`}
                className="textarea"
                rows={2}
                dir="auto"
                placeholder="Looks good, but change the title first."
                value={note}
                onChange={(event) => keep({ note: event.target.value })}
              />
            </div>
          </Fold>
          {facts !== null && facts.open > 0 && !blocked && (
            <p className="exact-problem" role="status">
              {facts.open === 1
                ? 'One thing in the text still needs you: change the words, or allow it and write why.'
                : `${String(facts.open)} things in the text still need you: change the words, or allow them and write why.`}
            </p>
          )}
          {doubts > 0 && (
            <p className="exact-problem" role="status">
              {doubts === 1
                ? 'Nobody can tell whether an earlier try did one thing already. Say above whether it is there, then decide.'
                : `Nobody can tell whether earlier tries did ${String(doubts)} things already. Say above whether they are there, then decide.`}
            </p>
          )}
          <div className="approval-buttons">
            <button
              type="button"
              className="btn btn-primary"
              disabled={
                locked ||
                blocked ||
                held ||
                wrong === true ||
                looking ||
                (facts !== null && (facts.open > 0 || facts.waiting))
              }
              onClick={() => answer(true)}
            >
              {exact === null
                ? 'Approve & continue'
                : isDone
                  ? 'Go on'
                  : changed
                    ? 'Approve with my changes'
                    : 'Approve exactly this'}
            </button>
            <button
              type="button"
              className="btn btn-danger"
              disabled={locked}
              onClick={() => answer(false)}
            >
              Reject
            </button>
          </div>
          {paired !== null && (busy || offline) && (
            <p className="field-hint" role="status">
              {offline
                ? 'Your computer is offline. You can decide when it is back.'
                : 'Waiting for your computer to confirm…'}
            </p>
          )}
        </>
      ) : (
        <p className="field-hint">
          You can look at this here. To decide, this browser needs more access: change it
          on the computer, in Connected devices.
        </p>
      )}
    </div>
  );
}
