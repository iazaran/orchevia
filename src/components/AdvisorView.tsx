// "What could Orchevia do for you?": places that the person allows, a few
// questions, and an honest list with every sum shown.
import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  AdvisorChange,
  AdvisorLooked,
  AdvisorSource,
  AdvisorState,
  AdvisorTask,
  Evidence,
  Next,
  Place,
  Verdict,
} from '../lib/advisor';
import { titleOf, totalText, VERDICTS, worthText } from '../lib/advisor-text';
import { getBackend, mayEdit } from '../lib/backend';
import { computerMessage } from '../lib/lookout';
import { useAppStore } from '../store';
import './Advisor.css';
import { HelpMark } from './HelpMark';
import { AdvisorAssumptions } from './AdvisorNumbers';
import { AdvisorPlaces } from './AdvisorPlaces';
import { AdvisorAnswers, AdvisorQuestions } from './AdvisorQuestions';
import { AdvisorReport } from './AdvisorReport';
import {
  AdvisorEvidenceWindow,
  AdvisorFollow,
  AdvisorWork,
  openable,
  openNext,
} from './AdvisorWork';
import { confirmDialog } from './ConfirmDialog';
import { Notice, useNoticeMessage } from './Notice';
import { WorkspaceLoader } from './WorkspaceLoader';
import { Said } from './Said';

const ORDER: Verdict[] = ['try', 'maybe', 'leave'];

/** A look that goes on while the person is on another page. */
let going: { source: AdvisorSource; look: Promise<AdvisorLooked> } | null = null;

type Open =
  | { what: 'answers' | 'follow'; id: string }
  | { what: 'evidence'; task: AdvisorTask; lines: Evidence[]; kept: boolean }
  | { what: 'report' };

export function AdvisorView(): React.JSX.Element {
  const workflows = useAppStore((s) => s.workflows.length);
  const setView = useAppStore((s) => s.setView);
  const [state, setState] = useState<AdvisorState | null>(null);
  const [lines, setLines] = useState<Record<string, Evidence[]>>({});
  const [looking, setLooking] = useState<AdvisorSource | null>(going?.source ?? null);
  const [open, setOpen] = useState<Open | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [message, setMessage, variant, event] = useNoticeMessage();
  const here = useRef(true);
  const result = useRef<HTMLHeadingElement>(null);
  const may = mayEdit();

  const wait = useCallback(async (): Promise<boolean> => {
    const mine = going;
    if (!mine) return false;
    setLooking(mine.source);
    let error: string | null = null;
    try {
      const { state: next, evidence } = await mine.look;
      if (here.current) {
        setState(next);
        setLines((now) => ({ ...now, ...evidence }));
      }
    } catch (err) {
      error = computerMessage(err);
    }
    if (going === mine) going = null;
    if (!here.current) return error === null;
    setLooking(null);
    setMessage(error, 'warn');
    return error === null;
  }, [setMessage]);

  useEffect(() => {
    here.current = true;
    const timer = setTimeout(() => {
      void wait();
      getBackend()
        .getAdvice()
        .then((next) => {
          if (!here.current) return;
          setProblem(null);
          setState(next);
        })
        .catch((err: unknown) => {
          if (here.current) setProblem(computerMessage(err));
        });
    }, 0);
    return () => {
      clearTimeout(timer);
      here.current = false;
    };
    // A workflow that was made or deleted changes what can be compared.
  }, [wait, workflows]);

  const look = async (place: Place, keep: boolean): Promise<boolean> => {
    if (going) return false;
    setMessage(null);
    going = {
      source: place.source,
      look: getBackend().lookWithAdvisor(place, keep),
    };
    const done = await wait();
    if (done && here.current) result.current?.focus();
    return done;
  };

  /** What is wrong, or null when it is done. */
  const change = async (what: AdvisorChange): Promise<string | null> => {
    setBusy(true);
    try {
      const next = await getBackend().changeAdvice(what);
      if (here.current) setState(next);
      return null;
    } catch (err) {
      return computerMessage(err);
    } finally {
      if (here.current) setBusy(false);
    }
  };
  const tell = (wrong: string | null): boolean => {
    if (wrong !== null) setMessage(wrong, 'error');
    return wrong === null;
  };

  const next = async (task: AdvisorTask, step: Next): Promise<void> => {
    setMessage(null);
    // Only so that a workflow which is made now can be compared later.
    if (!tell(await change({ kind: 'tried', task: task.id }))) return;
    try {
      await openNext(task, step);
    } catch (err) {
      setMessage(computerMessage(err), 'error');
    }
  };

  const onChange = async (
    task: AdvisorTask,
    kind: 'leave' | 'take' | 'unfollow' | 'remove',
  ): Promise<void> => {
    setMessage(null);
    const { id: work, answers } = task;
    if (
      kind === 'remove' &&
      !(await confirmDialog({
        title: `Remove “${titleOf(task)}” from the list?`,
        message:
          'Orchevia deletes your answers about it and what it kept of it. A later look can find it again. Your files, mails and workflows stay as they are.',
        confirmLabel: 'Remove from the list',
        danger: true,
      }))
    )
      return;
    if (kind === 'leave' || kind === 'take') {
      const { leave: _before, ...rest } = answers;
      const wanted = kind === 'leave' ? { ...rest, leave: true } : rest;
      tell(await change({ kind: 'answers', task: work, answers: wanted }));
      return;
    }
    const done = tell(await change({ kind, task: work }));
    if (done && kind === 'remove') {
      setLines(({ [work]: _gone, ...others }) => others);
      setMessage(`“${titleOf(task)}” is not in the list any more.`, 'info');
    }
  };

  const seen = async (task: AdvisorTask): Promise<void> => {
    const now = lines[task.id];
    try {
      const kept = task.hasEvidence;
      const shown = kept ? await getBackend().advisorEvidence(task.id) : (now ?? []);
      setOpen({ what: 'evidence', task, lines: shown, kept });
    } catch (err) {
      setMessage(computerMessage(err), 'error');
    }
  };

  const forget = async (): Promise<void> => {
    const sure = await confirmDialog({
      title: 'Forget all of it?',
      message:
        'Orchevia deletes everything on this page: where it looked, what it counted, the lists it kept, your answers and your assumptions. Your files, mails and workflows stay as they are.',
      confirmLabel: 'Forget all of it',
      danger: true,
    });
    if (!sure) return;
    setMessage(null);
    try {
      const empty = await getBackend().forgetAdvice();
      setState(empty);
      setLines({});
      setMessage('Everything on this page was deleted.', 'info');
    } catch (err) {
      setMessage(computerMessage(err), 'error');
    }
  };

  const tasks = state?.tasks ?? [];
  const taskOf = (id: string): AdvisorTask | undefined =>
    tasks.find((task) => task.id === id);
  const currency = state?.value.hourly === undefined ? undefined : state.value.currency;
  const best = tasks.find(
    (task) =>
      task.opportunity.verdict === 'try' && !task.followed && openable(task).length > 0,
  );
  const [bestNext] = best ? openable(best) : [];
  const worth =
    state?.worth && state.total.count > 0 ? worthText(state.worth, currency) : null;
  const task = open && 'id' in open ? taskOf(open.id) : undefined;
  return (
    <>
      <div className="topbar">
        <h1>What could Orchevia do for you?</h1>
        <HelpMark />
        <span className="topbar-sub">
          Work that repeats, what could be prepared for you, and what is better left as it
          is
        </span>
        {tasks.length > 0 && (
          <div className="topbar-actions">
            <button
              type="button"
              className="btn"
              onClick={() => setOpen({ what: 'report' })}
            >
              Report for others
            </button>
          </div>
        )}
      </div>
      <div className="view advisor-view">
        {message !== null && (
          <Notice variant={variant} eventId={event} onDismiss={() => setMessage(null)}>
            {message}
          </Notice>
        )}
        {problem !== null && (
          <Notice inline variant="error">
            {problem}
          </Notice>
        )}
        {state === null ? (
          problem === null && <WorkspaceLoader>Reading what is known…</WorkspaceLoader>
        ) : (
          <>
            {may ? (
              <AdvisorPlaces looks={state.looks} looking={looking} onLook={look} />
            ) : (
              <p>
                This browser can see the results. Only somebody with full access can say
                where Orchevia may look.
              </p>
            )}
            {may && (
              <AdvisorQuestions
                questions={state.questions}
                tasks={tasks}
                busy={busy}
                onAnswer={async (id, answers) =>
                  tell(await change({ kind: 'answers', task: id, answers }))
                }
              />
            )}
            <section
              className="advisor-part"
              aria-labelledby="advisor-result"
              data-help="advisor-result"
            >
              <h2 id="advisor-result" ref={result} tabIndex={-1}>
                What could be prepared for you
              </h2>
              {tasks.length === 0 ? (
                <p>
                  {state.looks.length === 0
                    ? 'Nothing was looked at yet. Choose a place above, or describe a process in your own words.'
                    : 'Nothing repeats often enough there. That is a result too: this work is best left as it is.'}
                </p>
              ) : (
                <>
                  <div className="settings-card advisor-total">
                    <strong>{totalText(state.total.month, state.total.count)}</strong>
                    {worth !== null && <p>{worth}</p>}
                    <p className="field-hint">
                      These are estimates and no promise. Orchevia prepares the work, and
                      you decide what is sent, paid or changed.
                      {state.total.twice > 0 &&
                        ' Work about the same thing that was seen in two places counts only once here.'}
                    </p>
                    {may && (
                      <div className="advisor-buttons">
                        {best && bestNext && (
                          <button
                            type="button"
                            className="btn btn-primary"
                            disabled={busy}
                            onClick={() => void next(best, bestNext)}
                          >
                            Try the first one safely
                          </button>
                        )}
                        {currency === undefined && (
                          <button
                            type="button"
                            className="btn"
                            onClick={() => setView('usage')}
                          >
                            Say what an hour is worth to you
                          </button>
                        )}
                      </div>
                    )}
                    {may && best && (
                      <p className="field-hint">
                        <Said>
                          {`The first one is “${titleOf(best)}”. This only opens the next step. Nothing runs before you start it.`}
                        </Said>
                      </p>
                    )}
                  </div>
                  {ORDER.map((verdict) => {
                    const own = tasks.filter(
                      (one) => one.opportunity.verdict === verdict,
                    );
                    if (own.length === 0) return null;
                    return (
                      <section
                        key={verdict}
                        className="advisor-group"
                        aria-labelledby={`advisor-${verdict}`}
                      >
                        <h3 id={`advisor-${verdict}`}>
                          {VERDICTS[verdict].title}{' '}
                          <span className="field-hint">{own.length}</span>
                        </h3>
                        <p>{VERDICTS[verdict].text}</p>
                        {own.map((one) => (
                          <AdvisorWork
                            key={one.id}
                            task={one}
                            currency={currency}
                            seeable={
                              (may && one.hasEvidence) || (lines[one.id]?.length ?? 0) > 0
                            }
                            busy={busy}
                            onSeen={() => void seen(one)}
                            onNext={(step) => void next(one, step)}
                            onNumbers={() => setOpen({ what: 'answers', id: one.id })}
                            onFollow={() => setOpen({ what: 'follow', id: one.id })}
                            onChange={(kind) => void onChange(one, kind)}
                          />
                        ))}
                      </section>
                    );
                  })}
                </>
              )}
            </section>
            {tasks.length > 0 && (
              <AdvisorAssumptions
                key={JSON.stringify(state.numbers)}
                numbers={state.numbers}
                own={state.ownNumbers}
                measured={state.measured}
                may={may}
                onSave={(numbers) => change({ kind: 'numbers', numbers })}
              />
            )}
            {may && (state.looks.length > 0 || state.ownNumbers) && (
              <div className="advisor-forget">
                <p className="field-hint">
                  Orchevia keeps what it counted and your answers on this computer. They
                  are in no backup.
                </p>
                <button
                  type="button"
                  className="btn btn-danger"
                  onClick={() => void forget()}
                >
                  Forget all of it
                </button>
              </div>
            )}
          </>
        )}
      </div>
      {open?.what === 'answers' && task && (
        <AdvisorAnswers
          task={task}
          onSave={(answers) => change({ kind: 'answers', task: task.id, answers })}
          onClose={() => setOpen(null)}
        />
      )}
      {open?.what === 'follow' && task && (
        <AdvisorFollow
          task={task}
          onFollow={(workflowId) => change({ kind: 'follow', task: task.id, workflowId })}
          onClose={() => setOpen(null)}
        />
      )}
      {open?.what === 'evidence' && (
        <AdvisorEvidenceWindow
          task={open.task}
          lines={open.lines}
          kept={open.kept}
          onClose={() => setOpen(null)}
        />
      )}
      {open?.what === 'report' && state && (
        <AdvisorReport state={state} onClose={() => setOpen(null)} />
      )}
    </>
  );
}
