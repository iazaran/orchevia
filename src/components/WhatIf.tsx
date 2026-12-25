import { useEffect, useRef, useState } from 'react';
import { getBackend, mayEdit } from '../lib/backend';
import { errorMessage } from '../lib/errors';
import { countRange, perHundred, shareRange, timeRange, usdRange } from '../lib/roughly';
import {
  changeText,
  headline,
  missingText,
  noteText,
  shiftText,
  waitingText,
} from '../lib/what-if-text';
import type {
  Assumed,
  Between,
  Change,
  Difference,
  ProcessView,
  Range,
  Side,
  WhatIf as Found,
  WhatIfRequest,
} from '../lib/what-if';
import { formatDate } from '../lib/time';
import type { Workflow } from '../lib/workflow';
import { useAppStore } from '../store';
import { Icon } from './Icon';
import { Modal } from './Modal';
import { Notice } from './Notice';
import { ChangeForm, NumberBetween } from './WhatIfChange';
import { AssumeForm, isSame, ProcessSteps } from './WhatIfSteps';
import './WhatIf.css';

type Typed = Pick<WhatIfRequest, 'changes' | 'assumed' | 'perWeek' | 'minutes'>;
const NOTHING: Typed = { changes: [], assumed: [] };

/** What the person typed for each workflow, until the app is closed. */
const typedBefore = new Map<string, Typed>();

function Bar({ range, most }: { range: Range; most: number }): React.JSX.Element {
  const part = (value: number): string =>
    `${String(most > 0 ? Math.min(100, (value / most) * 100) : 0)}%`;
  return (
    <span className="what-if-bar" aria-hidden="true">
      <span style={{ inlineSize: part(range.high) }} />
      <span style={{ inlineSize: part(range.low) }} />
    </span>
  );
}

type RowKey = keyof Difference & keyof Side;
interface Row {
  key: RowKey;
  label: string;
  unknown: string;
  format: (ends: Between) => string;
}

const ROWS: readonly Row[] = [
  {
    key: 'typicalMs',
    label: 'From start to end, usually',
    unknown: 'Not known',
    format: timeRange,
  },
  {
    key: 'slowMs',
    label: 'From start to end, the slowest one in ten',
    unknown: 'Not known',
    format: timeRange,
  },
  {
    key: 'waitMs',
    label: 'Time that a piece of work only waits',
    unknown: 'Not known',
    format: timeRange,
  },
  {
    key: 'decisions',
    label: 'Decisions and answers of people for each piece',
    unknown: 'Not known',
    format: countRange,
  },
  {
    key: 'personHours',
    label: 'Hours that people work on it each week',
    unknown: 'Not known. Type below how long a decision takes you.',
    format: countRange,
  },
  {
    key: 'costUsd',
    label: 'What the AIs report for each piece',
    unknown: 'Not known',
    format: usdRange,
  },
  {
    key: 'monthUsd',
    label: 'What the AIs report for a month',
    unknown: 'Not known',
    format: usdRange,
  },
  {
    key: 'fails',
    label: 'Pieces of work that fail',
    unknown: 'Not known',
    format: shareRange,
  },
];

function Numbers({ found }: { found: Found }): React.JSX.Element {
  const { before, after, difference } = found;
  const usesAi = before.usesAi || after?.usesAi === true;
  const rows = ROWS.filter(
    ({ key }) => usesAi || (key !== 'costUsd' && key !== 'monthUsd'),
  );
  const isPartly = (side: Side | undefined, { key }: Row): boolean =>
    side?.costsPartly === true && (key === 'costUsd' || key === 'monthUsd');
  const value = (side: Side, row: Row): string => {
    const range = side[row.key];
    if (range === undefined) return row.unknown;
    return isPartly(side, row)
      ? `${row.format(range)}, from the prices that are known`
      : row.format(range);
  };
  return (
    <ul className="what-if-numbers">
      {rows.map((row) => {
        const [was, is] = [before[row.key], after?.[row.key]];
        const shift = difference?.[row.key];
        const most = Math.max(was?.high ?? 0, is?.high ?? 0);
        return (
          <li key={row.key}>
            <strong>{row.label}</strong>
            <span className="what-if-side">
              <span>{after === undefined ? 'As it is' : 'Now'}</span>
              {was !== undefined && <Bar range={was} most={most} />}
              <span>{value(before, row)}</span>
            </span>
            {after !== undefined && (
              <span className="what-if-side" data-side="after">
                <span>Changed</span>
                {is !== undefined && <Bar range={is} most={most} />}
                <span>{value(after, row)}</span>
              </span>
            )}
            {after !== undefined && (isPartly(before, row) || isPartly(after, row)) && (
              <span className="what-if-shift">
                Not every price is known, so nobody can say which one costs less
              </span>
            )}
            {shift !== undefined && (
              <span className="what-if-shift" data-verdict={shift.verdict}>
                {shiftText(shift, row.format)}
              </span>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function WhereItWaits({ side }: { side: Side }): React.JSX.Element {
  const waiting = side.waiting.filter(({ ms }) => ms.high > 0);
  const always = side.waiting.filter(
    ({ kind, come }) => kind === 'approval' && come.mid >= 0.8,
  );
  return (
    <>
      {side.grows !== 'no' && (
        <Notice inline variant="warn">
          {side.grows === 'yes'
            ? 'More work comes in than can be done one after the other. It piles up and never catches up.'
            : 'In some of the cases that fit your runs, more work comes in than can be done. Then it piles up.'}
        </Notice>
      )}
      {waiting.length === 0 ? (
        <p>No waiting is known.</p>
      ) : (
        <ol className="what-if-waits">
          {waiting.map((place) => (
            <li key={`${place.kind} ${place.workflowId} ${place.stepId}`} dir="auto">
              {waitingText(place)}
            </li>
          ))}
        </ol>
      )}
      {always.length > 0 && (
        <p>
          Nearly every piece of work needs a person at{' '}
          <span dir="auto">{always.map(({ label }) => `“${label}”`).join(', ')}</span>.
          When nobody is there, all of it stands still.
        </p>
      )}
    </>
  );
}

function WhatCanGoWrong({ side }: { side: Side }): React.JSX.Element {
  const open = side.goesOut.filter(({ looked }) => !looked);
  return (
    <ul>
      <li>
        {side.fails.high <= 0
          ? 'No failure is expected from what is known.'
          : `Failures in 100 pieces of work: ${perHundred(side.fails)}.`}
        {side.failsAt.length > 0 && (
          <ul>
            {side.failsAt.map(({ workflowId, stepId, label, share }) => (
              <li key={`${workflowId} ${stepId}`}>
                <span dir="auto">“{label}”</span>: {shareRange(share)}
              </li>
            ))}
          </ul>
        )}
      </li>
      {side.rejected.high > 0 && (
        <li>A person says no to {shareRange(side.rejected)} pieces of work.</li>
      )}
      <li>
        {side.goesOut.length === 0
          ? 'No step sends or changes something outside this computer.'
          : open.length === 0
            ? 'A person looks at everything before it goes out.'
            : 'These steps send or change something outside, and nobody looks before:'}
        {open.length > 0 && (
          <ul>
            {open.map(({ workflowId, stepId, label }) => (
              <li key={`${workflowId} ${stepId}`} dir="auto">
                {label}
              </li>
            ))}
          </ul>
        )}
      </li>
      <li>What a mistake would cost you is not known to Orchevia.</li>
    </ul>
  );
}

function Missing({
  side,
  busy,
  onAssume,
}: {
  side: Side;
  busy: boolean;
  onAssume: (one: Assumed) => void;
}): React.JSX.Element | null {
  const [open, setOpen] = useState<string | null>(null);
  if (side.missing.length === 0) return null;
  return (
    <section aria-labelledby="what-if-missing">
      <h3 id="what-if-missing">What is not known</h3>
      <ul className="what-if-missing">
        {side.missing.map(({ workflowId, stepId, label, what }) => {
          const id = `${workflowId} ${stepId} ${what}`;
          return (
            <li key={id}>
              <span dir="auto">{missingText(what, label)}</span>
              {open === id ? (
                <AssumeForm
                  what={what}
                  busy={busy}
                  onUse={(value) => {
                    onAssume({
                      workflowId,
                      stepId,
                      what,
                      low: value.low,
                      high: value.high,
                    });
                    setOpen(null);
                  }}
                  onCancel={() => setOpen(null)}
                />
              ) : (
                <button
                  type="button"
                  className="btn"
                  aria-label={`Type what you think: ${missingText(what, label)}`}
                  onClick={() => setOpen(id)}
                >
                  Type what you think
                </button>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

const count = (value: number, one: string, many: string): string =>
  `${String(value)} ${value === 1 ? one : many}`;

function From({ view, typed }: { view: ProcessView; typed: number }): React.JSX.Element {
  const { runs, finished, failed, stopped, open, since, days, pieces, inTurn } = view;
  return (
    <>
      <p className="field-hint">
        {runs === 0
          ? 'There is no real run of this workflow yet.'
          : `From ${count(runs, 'real run', 'real runs')} since ${formatDate(since ?? '')}: ${String(finished)} finished, ${String(failed)} failed, ${String(stopped)} stopped, ${String(open)} still open.`}{' '}
        Rehearsals, dry runs and tests do not count.
        {pieces > 0 &&
          ` In ${count(days, 'day', 'days')} ${count(pieces, 'piece of work', 'pieces of work')} came in.`}
        {typed > 0 &&
          (typed === 1
            ? ' 1 number is your own assumption.'
            : ` ${String(typed)} numbers are your own assumptions.`)}
        {inTurn === 'folder' &&
          ' One run goes on at a time, because they share one folder.'}
        {inTurn === 'automation' &&
          ' One run goes on at a time, because a schedule or a trigger starts them.'}
      </p>
      {view.entries !== undefined && view.entries.waiting > 0 && (
        <p>
          {view.entries.waiting === 1
            ? 'Beside the runs, 1 entry for your tables waits for a person.'
            : `Beside the runs, ${String(view.entries.waiting)} entries for your tables wait for a person.`}
        </p>
      )}
    </>
  );
}

/** How much comes in, and how long a person works on one decision. */
function Amounts({
  typed,
  counted,
  busy,
  onUse,
}: {
  typed: Typed;
  counted: Range | undefined;
  busy: boolean;
  onUse: (next: Typed) => void;
}): React.JSX.Element {
  const [perWeek, setPerWeek] = useState(typed.perWeek);
  const [minutes, setMinutes] = useState(typed.minutes);
  return (
    <form
      className="what-if-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (busy) return;
        const { changes, assumed } = typed;
        onUse({
          changes,
          assumed,
          ...(perWeek && { perWeek }),
          ...(minutes && { minutes }),
        });
      }}
    >
      <NumberBetween
        label="How many pieces of work come in each week?"
        hint={
          counted === undefined
            ? 'Not known from the runs. Type what you think.'
            : `Counted with now: ${countRange(counted)}. Leave it empty to count the runs.`
        }
        most={100_000}
        value={perWeek}
        onChange={setPerWeek}
      />
      <NumberBetween
        label="How many minutes do you work on one decision?"
        hint="Orchevia sees how long an answer takes, not how long you work on it."
        most={1_440}
        value={minutes}
        onChange={setMinutes}
      />
      <div className="what-if-buttons">
        <button type="submit" className="btn" disabled={busy}>
          Use my numbers
        </button>
      </div>
    </form>
  );
}

/** A workflow as a process, and what a change would do to it. */
export function WhatIf({
  workflow,
  onUse,
  onLessAi,
  onClose,
}: {
  /** As it is in the editor, saved or not. */
  workflow: Workflow;
  /** Put a changed workflow into the editor. Resolves when it is saved. */
  onUse: (workflow: Workflow) => Promise<boolean>;
  /** Look at a step that could work without an AI. */
  onLessAi: (stepId: string) => void;
  onClose: () => void;
}): React.JSX.Element {
  const profiles = useAppStore((s) => s.profiles);
  // The workflow of the moment when the window opened.
  const [edited] = useState(workflow);
  const [typed, setTyped] = useState(() => typedBefore.get(workflow.id) ?? NOTHING);
  const [found, setFound] = useState<Found | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(true);
  const [used, setUsed] = useState(false);
  const latest = useRef(0);
  const look = (next: Typed): void => {
    const number = ++latest.current;
    setBusy(true);
    setError(null);
    getBackend()
      .whatIf({ workflowId: edited.id, edited, ...next })
      .then((result) => {
        if (number !== latest.current) return;
        setFound(result);
        setTyped(next);
        typedBefore.set(edited.id, next);
        setBusy(false);
      })
      .catch((err: unknown) => {
        if (number !== latest.current) return;
        setBusy(false);
        setError(errorMessage(err));
      });
  };
  const lookRef = useRef(look);
  useEffect(() => {
    // What was typed before may not fit the workflow any more.
    const before = typedBefore.get(edited.id) ?? NOTHING;
    const { current: ask } = lookRef;
    if (before.changes.length === 0) ask(before);
    else
      getBackend()
        .whatIf({ workflowId: edited.id, edited, ...before })
        .then(() => ask(before))
        .catch(() => ask({ ...before, changes: [] }));
    const { current } = latest;
    return () => {
      latest.current = current + 1_000_000;
    };
  }, [edited]);
  const assume = (one: Assumed): void =>
    look({
      ...typed,
      assumed: [...typed.assumed.filter((other) => !isSame(one, other)), one],
    });
  const ai = (id: string): string => profiles.find((one) => one.id === id)?.name ?? id;
  const side = found?.after ?? found?.before;
  const lessAi = typed.changes.find((change) => change.kind === 'noAi');
  const next = found?.workflow;
  const canUse =
    next !== undefined &&
    typed.changes.some(({ kind }) => !['volume', 'answer', 'noAi'].includes(kind));
  const use = async (): Promise<void> => {
    if (next === undefined) return;
    setBusy(true);
    setError(null);
    try {
      const issue = (await getBackend().validateWorkflow(next)).find(
        ({ severity }) => severity === 'error',
      );
      if (issue !== undefined) throw new Error(issue.message);
      if (await onUse(next)) {
        typedBefore.set(edited.id, { ...typed, changes: [] });
        setUsed(true);
      }
    } catch (err) {
      setError(errorMessage(err));
    }
    setBusy(false);
  };
  const numbers =
    typed.assumed.length + (typed.perWeek ? 1 : 0) + (typed.minutes ? 1 : 0);
  return (
    <Modal label="What if" onClose={onClose} maxWidth={820}>
      <h2 className="modal-title">
        What if “<span dir="auto">{edited.name}</span>” were different?
      </h2>
      <div className="modal-body what-if" aria-busy={busy}>
        {error !== null && (
          <Notice inline variant="error" onDismiss={() => setError(null)}>
            {error}
          </Notice>
        )}
        {used && (
          <Notice inline>
            The change is in your workflow now. The version before is in its history.
          </Notice>
        )}
        {found === null && error === null && (
          <p role="status">Looking at the runs of this workflow…</p>
        )}
        {found !== null && side !== undefined && (
          <>
            <p className="what-if-headline" role="status">
              {headline(found)}
            </p>
            <From view={found.view} typed={numbers} />
            {!found.view.enough && (
              <Notice inline variant="warn">
                {found.view.finished === 1
                  ? '1 finished run is too few to say much.'
                  : `${String(found.view.finished)} finished runs are too few to say much.`}{' '}
                The numbers go far apart, and they can still be wrong.
              </Notice>
            )}
            {!used && (
              <section aria-labelledby="what-if-try">
                <h3 id="what-if-try">Try a change</h3>
                <p className="field-hint">
                  This only calculates. Nothing is started, sent or saved.
                </p>
                {typed.changes.length > 0 && (
                  <ol className="what-if-changes">
                    {typed.changes.map((change, index) => (
                      <li key={`${String(index)} ${JSON.stringify(change)}`}>
                        <span dir="auto">{changeText(change, next ?? edited, ai)}</span>
                        <button
                          type="button"
                          className="btn"
                          disabled={busy}
                          aria-label={`Take back: ${changeText(change, next ?? edited, ai)}`}
                          onClick={() =>
                            look({
                              ...typed,
                              changes: typed.changes.filter(
                                (_, other) => other !== index,
                              ),
                            })
                          }
                        >
                          Take back
                        </button>
                      </li>
                    ))}
                  </ol>
                )}
                <ChangeForm
                  workflow={next ?? edited}
                  view={found.view}
                  busy={busy}
                  onAdd={(change: Change) =>
                    look({ ...typed, changes: [...typed.changes, change] })
                  }
                />
              </section>
            )}
            {found.notes.length > 0 && (
              <Notice inline variant="warn">
                <ul className="what-if-notes">
                  {found.notes.map(({ kind, stepId, label }) => (
                    <li key={`${kind} ${stepId}`} dir="auto">
                      {noteText(kind, label)}
                    </li>
                  ))}
                </ul>
              </Notice>
            )}
            <section aria-labelledby="what-if-numbers">
              <h3 id="what-if-numbers">
                {found.after === undefined ? 'As it is now' : 'Before and after'}
              </h3>
              <Numbers found={found} />
              <p className="field-hint">
                In 8 of 10 cases that fit what was seen, the number lies in this range.
                More runs make it narrower.
              </p>
            </section>
            <Missing side={side} busy={busy} onAssume={assume} />
            <section aria-labelledby="what-if-waits">
              <h3 id="what-if-waits">
                {found.after === undefined
                  ? 'Where work waits'
                  : 'Where work waits with the change'}
              </h3>
              <WhereItWaits side={side} />
            </section>
            <section aria-labelledby="what-if-wrong">
              <h3 id="what-if-wrong">
                {found.after === undefined
                  ? 'What can go wrong'
                  : 'What can go wrong with the change'}
              </h3>
              <WhatCanGoWrong side={side} />
            </section>
            <details>
              <summary>How much work there is</summary>
              <Amounts
                typed={typed}
                counted={found.before.perWeek}
                busy={busy}
                onUse={look}
              />
            </details>
            <details>
              <summary>Every step, and where its numbers come from</summary>
              <ProcessSteps
                view={found.view}
                assumed={typed.assumed}
                busy={busy}
                onAssume={assume}
                onForget={(one) =>
                  look({
                    ...typed,
                    assumed: typed.assumed.filter((other) => !isSame(one, other)),
                  })
                }
              />
            </details>
          </>
        )}
      </div>
      <div className="modal-footer">
        <button type="button" className="btn" onClick={onClose}>
          Close
        </button>
        {!used && lessAi !== undefined && mayEdit() && (
          <button
            type="button"
            className="btn"
            onClick={() => {
              onClose();
              onLessAi(lessAi.stepId);
            }}
          >
            <Icon name="flask" /> Find the rule for the step without an AI
          </button>
        )}
        {!used && canUse && mayEdit() && (
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy}
            onClick={() => void use()}
          >
            Use this change
          </button>
        )}
      </div>
    </Modal>
  );
}
