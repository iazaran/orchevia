// The entries of a table that wait for a person, in groups (v1.2.0).
import { useCallback, useEffect, useRef, useState } from 'react';
import { getBackend, mayEdit, mayRun } from '../lib/backend';
import {
  correctedEntry,
  valuesOfRun,
  type Correction,
  type Values,
} from '../lib/corrections';
import { computerMessage } from '../lib/lookout';
import { OUTCOME_NAMES } from '../lib/record-presets';
import type { RecordDo, RecordEntry, RecordReview } from '../lib/record-review';
import {
  addAllWords,
  doneWords,
  OUTCOME_HELP,
  OUTCOME_ORDER,
  STATE_NAMES,
  tableWords,
  waitingWords,
} from '../lib/record-words';
import type { RecordOutcome, Typed } from '../lib/records';
import { formatRelative, formatTime } from '../lib/time';
import type { StoredRun } from '../lib/workflow';
import { useAppStore } from '../store';
import { HelpMark } from './HelpMark';
import { CorrectionOffer } from './CorrectionOffer';
import { Notice } from './Notice';
import { forgetCorrection, hasCorrection, RecordCard, type Decide } from './RecordCard';
import './RecordsView.css';
import './RecordValues.css';
import { useWaitingRecords } from './WaitingRecords';

const PER_GROUP = 25;

/** What a person corrected in the entries of one run. */
interface Corrected {
  run: StoredRun;
  corrections: Correction[];
  values: Values;
}

function Group({
  outcome,
  entries,
  review,
  looks,
  busy,
  may,
  onDecide,
  onDecideAll,
  onOpenRun,
}: {
  outcome: RecordOutcome;
  entries: RecordEntry[];
  review: RecordReview;
  looks: number;
  busy: boolean;
  may: boolean;
  onDecide: Decide;
  onDecideAll: (entries: RecordEntry[], act: RecordDo) => void;
  onOpenRun: (runId: string) => void;
}): React.JSX.Element {
  const [shown, setShown] = useState(PER_GROUP);
  // The person is correcting these, so only their own buttons decide about them.
  const [, setOpened] = useState(0);
  const open = entries.filter((one) => hasCorrection(one.id));
  const together = (act: RecordDo): RecordEntry[] =>
    entries.filter((one) => one.can.includes(act) && !open.includes(one));
  const ready = outcome === 'ready' ? together('add') : [];
  const same = outcome === 'duplicate' ? together('keep') : [];
  const { label } = OUTCOME_NAMES[outcome];
  return (
    <section className="record-group" aria-labelledby={`records-${outcome}`}>
      <h2 id={`records-${outcome}`}>
        {label} <span className="records-count">{entries.length}</span>
      </h2>
      <p className="field-hint">{OUTCOME_HELP[outcome]}</p>
      {may && ready.length > 0 && (
        <div className="record-buttons">
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy}
            onClick={() => onDecideAll(ready, 'add')}
          >
            {addAllWords(ready.length, review.name)}
          </button>
        </div>
      )}
      {may && open.length > 0 && (ready.length > 0 || same.length > 1) && (
        <p className="field-hint">
          {open.length === 1
            ? 'Without 1 entry that you are correcting. Decide about it below.'
            : `Without ${String(open.length)} entries that you are correcting. Decide about them below.`}
        </p>
      )}
      {may && same.length > 1 && (
        <div className="record-buttons">
          <button
            type="button"
            className="btn"
            disabled={busy}
            onClick={() => onDecideAll(same, 'keep')}
          >
            {`Leave out all ${String(same.length)}`}
          </button>
        </div>
      )}
      <ul className="record-list">
        {entries.slice(0, shown).map((one) => (
          <RecordCard
            // What was looked at is another thing once it changed.
            key={`${String(one.id)}/${String(one.revision)}`}
            entry={one}
            head={review.head}
            looks={looks}
            twin={
              one.twin === undefined
                ? undefined
                : review.entries.find((other) => other.id === one.twin)
            }
            busy={busy}
            may={may}
            onDecide={onDecide}
            onCorrecting={() => setOpened((now) => now + 1)}
            onOpenRun={() => onOpenRun(one.runId)}
          />
        ))}
      </ul>
      {entries.length > shown && (
        <button
          type="button"
          className="btn"
          onClick={() => setShown((now) => now + PER_GROUP)}
        >
          Show more
        </button>
      )}
    </section>
  );
}

export function RecordsView(): React.JSX.Element {
  const place = useAppStore((s) => s.recordsPlace);
  const openRecords = useAppStore((s) => s.openRecords);
  const openRunInRuns = useAppStore((s) => s.openRunInRuns);
  const refreshNotifications = useAppStore((s) => s.refreshNotifications);
  const setView = useAppStore((s) => s.setView);
  const offline = useAppStore((s) => s.pairedConnection?.online === false);
  // A run that ended may have found more.
  const runs = useAppStore((s) => s.runs.map((run) => run.status).join());
  const [version, setVersion] = useState(0);
  const [loaded, setLoaded] = useState<RecordReview | null>(null);
  // A correction is checked again beside the table as it is now.
  const [looks, setLooks] = useState(0);
  const [problem, setProblem] = useState<string | null>(null);
  const [refused, setRefused] = useState<string[]>([]);
  const [said, setSaid] = useState('');
  // What the person corrected, by run. Nothing goes before it is answered.
  const [corrected, setCorrected] = useState<readonly Corrected[]>([]);
  const [busy, setBusy] = useState(false);
  const working = useRef(false);
  const top = useRef<HTMLHeadingElement>(null);
  const { tables } = useWaitingRecords(`${runs} ${String(version)}`);
  const chosen = place ?? tables?.[0]?.place ?? null;
  const review = loaded?.place === chosen ? loaded : null;
  const request = useRef(0);

  const load = useCallback(async (which: string): Promise<void> => {
    const mine = ++request.current;
    try {
      const found = await getBackend().reviewRecords(which);
      if (request.current !== mine) return;
      setProblem(null);
      setLoaded(found);
      setLooks((now) => now + 1);
    } catch (err) {
      if (request.current === mine) setProblem(computerMessage(err));
    }
  }, []);
  useEffect(() => {
    if (chosen === null) return;
    const timer = setTimeout(() => void load(chosen), 0);
    return () => clearTimeout(timer);
  }, [chosen, load, runs, version]);

  const decided = useRef(false);
  useEffect(() => {
    if (busy) decided.current = true;
    else if (decided.current) {
      decided.current = false;
      // The card with the button is gone.
      if (document.activeElement === document.body) top.current?.focus();
    }
  }, [busy]);

  const decide = (
    entries: readonly Pick<RecordEntry, 'id' | 'revision' | 'seen' | 'title'>[],
    act: RecordDo,
    values: Typed | undefined,
    words: string,
  ): void => {
    // Two taps at once are one decision.
    if (working.current || chosen === null) return;
    working.current = true;
    // The page stays at this table, also when nothing waits in it any more.
    openRecords(chosen);
    setBusy(true);
    setRefused([]);
    setSaid('');
    void getBackend()
      .decideRecords(
        entries.map((one) => ({
          id: one.id,
          revision: one.revision,
          do: act,
          seen: one.seen,
          ...(values !== undefined && { values }),
        })),
      )
      .then((done) => {
        const wrong = done.flatMap(({ id, problem: why }) => {
          if (why === undefined) {
            forgetCorrection(id);
            return [];
          }
          const title = entries.find((one) => one.id === id)?.title ?? '';
          return [`“${title}”: ${why}`];
        });
        setRefused(wrong);
        if (wrong.length === 0 && values !== undefined && mayEdit())
          entries.forEach(({ id }) => askAbout(id, values));
        if (wrong.length === 0) setSaid(words);
        else if (wrong.length < entries.length)
          setSaid(
            `${String(entries.length - wrong.length)} of ${String(entries.length)} are done.`,
          );
      })
      .catch((err: unknown) => setRefused([computerMessage(err)]))
      // Also after a failure: somebody else may have decided.
      .then(() => load(chosen))
      .then(() => {
        setVersion((now) => now + 1);
        return refreshNotifications();
      })
      .catch(() => undefined)
      .finally(() => {
        working.current = false;
        setBusy(false);
      });
  };

  /** The same mistake of an AI can become a check. */
  const askAbout = (id: number, values: Typed): void => {
    const entry = review?.entries.find((one) => one.id === id);
    if (entry === undefined) return;
    const backend = getBackend();
    void Promise.all([
      backend.getRun(entry.runId),
      backend.getRunWorkflow(entry.runId),
      backend.getRunResults(entry.runId),
    ])
      .then(([run, workflow, rows]) => {
        if (run === null || workflow === null) return;
        const correction = correctedEntry(workflow, rows, entry, values);
        if (correction !== null)
          setCorrected((all) => {
            const before = all.find((one) => one.run.id === run.id)?.corrections ?? [];
            const others = before.filter(({ key }) => key !== correction.key);
            const now = {
              run,
              corrections: [...others, correction],
              values: valuesOfRun(run.inputs, rows),
            };
            return before.length === 0
              ? [...all, now]
              : all.map((one) => (one.run.id === run.id ? now : one));
          });
      })
      // The decision stands. Only the question is missing.
      .catch(() => undefined);
  };

  const openRun = (runId: string): void => {
    openRunInRuns(runId).catch((err: unknown) => setRefused([computerMessage(err)]));
  };
  const may = mayRun();
  const nothing = tables !== null && chosen === null;
  return (
    <>
      <div className="topbar">
        <h1>Entries for your tables</h1>
        <HelpMark />
        <span className="topbar-sub">
          What a workflow did not add by itself, because it is changed, unusual, not clear
          or not complete.
        </span>
        <div className="topbar-actions">
          <button
            className="btn"
            disabled={busy}
            onClick={() => setVersion((now) => now + 1)}
          >
            Refresh
          </button>
          <button className="btn btn-ghost" onClick={() => setView('inbox')}>
            Inbox <span aria-hidden="true">→</span>
          </button>
        </div>
      </div>
      <div className="view records-view">
        {problem !== null && (
          <Notice inline variant="error">
            {problem}
          </Notice>
        )}
        {tables !== null && tables.some((one) => one.place !== chosen) && (
          <div className="field">
            <label className="field-label" htmlFor="records-table">
              Table
            </label>
            <select
              id="records-table"
              className="input"
              value={chosen ?? ''}
              onChange={(e) => {
                setSaid('');
                setRefused([]);
                openRecords(e.target.value);
              }}
            >
              {chosen !== null && !tables.some((one) => one.place === chosen) && (
                <option value={chosen}>{review?.name ?? chosen}</option>
              )}
              {tables.map((one) => (
                <option key={one.place} value={one.place}>
                  {`${one.name} (${String(one.count)}), ${one.workflowName}`}
                </option>
              ))}
            </select>
          </div>
        )}
        {nothing && (
          <div className="empty-state">
            <h2>Nothing to look at</h2>
            <p>
              When a step keeps records in a table and something is not clear, you decide
              about it here.
            </p>
          </div>
        )}
        {review !== null && (
          <>
            <div className="records-head">
              <h2 ref={top} tabIndex={-1} dir="auto">
                {review.name}
              </h2>
              <p className="field-hint" dir="auto">
                {review.place}
              </p>
              <p>
                {review.waiting === 0
                  ? 'Everything is decided.'
                  : `${waitingWords(review.waiting)}. ${tableWords(review.rows)}`}
              </p>
            </div>
            <p role="status" className="records-said" dir="auto">
              {said}
            </p>
            {corrected.map((one) => (
              <CorrectionOffer
                key={one.run.id}
                run={one.run}
                corrections={one.corrections}
                values={one.values}
              />
            ))}
            {refused.length > 0 && (
              <Notice inline variant="error" onDismiss={() => setRefused([])}>
                <ul className="record-problems">
                  {refused.map((why) => (
                    <li key={why}>
                      <bdi>{why}</bdi>
                    </li>
                  ))}
                </ul>
              </Notice>
            )}
            {review.problem !== undefined && (
              <Notice inline variant="error">
                {review.problem}
              </Notice>
            )}
            {review.openElsewhere && (
              <Notice inline variant="warn">
                Another program seems to have this table open. Close it there first, or it
                can save an older version over your decisions.
              </Notice>
            )}
            {!may && review.waiting > 0 && (
              <Notice inline variant="info">
                This browser can look at the entries, and not decide about them. Change
                its access on the computer, in Connected devices.
              </Notice>
            )}
            {review.waiting > review.entries.length && (
              <p className="field-hint">
                {`These are the first ${String(review.entries.length)}. The others come when these are decided.`}
              </p>
            )}
            {OUTCOME_ORDER.map((outcome) => {
              const entries = review.entries.filter((one) => one.outcome === outcome);
              return (
                entries.length > 0 && (
                  <Group
                    key={outcome}
                    outcome={outcome}
                    entries={entries}
                    review={review}
                    looks={looks}
                    busy={busy || offline}
                    may={may}
                    onDecide={(entry, act, values) =>
                      decide(
                        [entry],
                        act,
                        values,
                        doneWords(act, entry.title, review.name),
                      )
                    }
                    onDecideAll={(all, act) =>
                      decide(
                        all,
                        act,
                        undefined,
                        act === 'add'
                          ? all.length === 1
                            ? `1 row was added to “${review.name}”.`
                            : `${String(all.length)} rows were added to “${review.name}”.`
                          : `${String(all.length)} entries were left out.`,
                      )
                    }
                    onOpenRun={openRun}
                  />
                )
              );
            })}
            {review.settled.length > 0 && (
              <details className="records-settled" open={review.waiting === 0}>
                <summary>What was decided</summary>
                <ul>
                  {review.settled.map((one) => (
                    <li key={one.id}>
                      <span>
                        <strong dir="auto">{one.title}</strong>{' '}
                        <span className="field-hint">
                          {STATE_NAMES[one.state]}{' '}
                          <time
                            dateTime={one.decidedAt}
                            title={formatTime(one.decidedAt)}
                          >
                            {formatRelative(one.decidedAt)}
                          </time>
                        </span>
                      </span>
                      {may && (one.state === 'skipped' || one.state === 'kept') && (
                        <button
                          type="button"
                          className="btn btn-ghost"
                          aria-label={`Look at it again: ${one.title}`}
                          disabled={busy || offline}
                          onClick={() =>
                            decide(
                              [{ ...one, seen: '' }],
                              'reopen',
                              undefined,
                              doneWords('reopen', one.title, review.name),
                            )
                          }
                        >
                          Look at it again
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </>
        )}
      </div>
    </>
  );
}
