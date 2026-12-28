import { useEffect, useMemo, useRef, useState } from 'react';
import { getBackend, mayEdit } from '../lib/backend';
import {
  parseWorkValue,
  WORK_VALUE_SETTING,
  type Benefit,
  type Piece,
  type WorkValue,
} from '../lib/benefit';
import { benefitReport, benefitTable, type TableFile } from '../lib/benefit-report';
import {
  COUNTED,
  countedIn,
  headline,
  limitsOf,
  money,
  roughMinutes,
  roughMoney,
  shownIn,
  type Counted,
} from '../lib/benefit-text';
import { errorMessage } from '../lib/errors';
import { plainNumber } from '../lib/language';
import { formatDate } from '../lib/time';
import { BY_HAND_SETTING, readByHand } from '../lib/time-back';
import { formatUsd } from '../lib/usage';
import { useAppStore } from '../store';
import './Benefit.css';
import { BenefitCopy } from './BenefitCopy';
import { FirstUse } from './FirstUse';
import { Icon } from './Icon';
import { Modal } from './Modal';
import { Notice } from './Notice';
import { Pilots } from './Pilots';

const DAY = 86_400_000;
const FIRST = 8;

const ENDED: Record<Piece['ended'], string> = {
  finished: 'finished',
  nothing: 'nothing new',
  declined: 'turned down',
  failed: 'failed',
  stopped: 'stopped',
  open: 'not over yet',
};

/** The runs behind a number, so that somebody can look at each of them. */
export function RunsBehind({
  pieces,
  of,
  nameOf,
  leftOut = 0,
}: {
  pieces: readonly Piece[];
  of: (piece: Piece) => number;
  nameOf: (workflowId: string) => string;
  leftOut?: number;
}): React.JSX.Element {
  const [all, setAll] = useState(false);
  const openRun = useAppStore((s) => s.openRunInRuns);
  const behind = pieces.filter((piece) => of(piece) > 0);
  const shown = all ? behind : behind.slice(0, FIRST);
  return (
    <div className="benefit-behind">
      <ul>
        {shown.map((piece) => (
          <li key={piece.runId}>
            <button
              type="button"
              className="benefit-run"
              onClick={() => void openRun(piece.runId)}
            >
              <span dir="auto">{nameOf(piece.workflowId)}</span>,{' '}
              {formatDate(piece.startedAt)}
            </button>{' '}
            <span className="field-hint">
              {ENDED[piece.ended]}
              {of(piece) === 1 ? '' : ` · ${plainNumber(of(piece))}`}
            </span>
          </li>
        ))}
      </ul>
      {behind.length > shown.length && (
        <button type="button" className="btn" onClick={() => setAll(true)}>
          Show all {behind.length} runs
        </button>
      )}
      {leftOut > 0 && (
        <p className="field-hint">
          Only the newest {pieces.length} runs are in this list. Choose fewer days to see
          the older ones.
        </p>
      )}
    </div>
  );
}

/** Numbers that open to the runs behind them. */
export function CountedList({
  title,
  lines,
  count,
  ...behind
}: {
  title: string;
  lines: readonly Counted[];
  count: (key: string) => number;
  pieces: readonly Piece[];
  nameOf: (workflowId: string) => string;
  leftOut?: number;
}): React.JSX.Element | null {
  if (lines.length === 0) return null;
  return (
    <>
      <h4>{title}</h4>
      <ul className="benefit-lines">
        {lines.map(({ key, label, of }) => {
          const value = count(key);
          return (
            <li key={key}>
              {value === 0 ? (
                <p className="benefit-line">
                  <span>{label}</span> <strong>0</strong>
                </p>
              ) : (
                <details>
                  <summary className="benefit-line">
                    <span>{label}</span> <strong>{plainNumber(value)}</strong>
                  </summary>
                  <RunsBehind of={of} {...behind} />
                </details>
              )}
            </li>
          );
        })}
      </ul>
    </>
  );
}

function Estimates({ found }: { found: Benefit }): React.JSX.Element {
  const { all, value } = found;
  if (all.savedMinutes === undefined)
    return (
      <p>
        Nobody typed how long this work takes by hand, so there is no estimate. Type it in
        “Your numbers”.
      </p>
    );
  const currency = value.currency ?? '';
  return (
    <ul className="benefit-lines">
      <li className="benefit-line">
        <span>
          By hand{' '}
          {all.estimated === 1
            ? 'this work'
            : `these ${plainNumber(all.estimated)} pieces of work`}{' '}
          would have taken
        </span>{' '}
        <strong>{roughMinutes(all.byHandMinutes ?? 0)}</strong>
      </li>
      {all.lookMinutes !== undefined && (
        <li className="benefit-line">
          <span>Taken off for looking, answering and correcting</span>{' '}
          <strong>{roughMinutes(all.lookMinutes)}</strong>
        </li>
      )}
      <li className="benefit-line">
        <span>{all.savedMinutes < 0 ? 'More time than by hand' : 'Saved time'}</span>{' '}
        <strong>{roughMinutes(all.savedMinutes)}</strong>
      </li>
      {all.worth !== undefined && (
        <li className="benefit-line">
          <span>
            Worth at {currency} {plainNumber(value.hourly ?? 0)} for an hour
          </span>{' '}
          <strong>{roughMoney(all.worth, currency)}</strong>
        </li>
      )}
      {all.worth !== undefined && all.cost !== undefined && (
        <>
          <li className="benefit-line">
            <span>Costs of AI</span> <strong>{money(all.cost, currency)}</strong>
          </li>
          <li className="benefit-line">
            <span>What is left</span>{' '}
            <strong>{roughMoney(all.worth - all.cost, currency)}</strong>
          </li>
        </>
      )}
    </ul>
  );
}

const numberOf = (text: string): number | undefined =>
  text.trim() === '' ? undefined : Number(text.replace(',', '.'));

/** What only the person knows: minutes by hand, minutes for a look, an hour. */
function YourNumbers({
  found,
  onSaved,
  onClose,
}: {
  found: Benefit;
  onSaved: () => void;
  onClose: () => void;
}): React.JSX.Element {
  const { value } = found;
  const text = (one: number | undefined): string =>
    one === undefined ? '' : String(one);
  const [byHand, setByHand] = useState<Record<string, string>>({});
  const [look, setLook] = useState(text(value.lookMinutes));
  const [hourly, setHourly] = useState(text(value.hourly));
  const [currency, setCurrency] = useState(value.currency ?? '');
  const [perUsd, setPerUsd] = useState(text(value.perUsd));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const save = async (): Promise<void> => {
    const code = currency.trim().toUpperCase();
    const numbers = {
      hourly: numberOf(hourly),
      perUsd: code === 'USD' ? undefined : numberOf(perUsd),
      lookMinutes: numberOf(look),
    };
    const next: WorkValue = {
      ...Object.fromEntries(
        Object.entries(numbers).filter(([, one]) => one !== undefined),
      ),
      ...(code !== '' && { currency: code }),
    };
    // Says what to correct before anything is saved.
    parseWorkValue(JSON.stringify(next));
    const backend = getBackend();
    const typed = Object.entries(byHand);
    if (typed.length > 0) {
      const stored = await backend.getSetting(BY_HAND_SETTING);
      const all = stored === null ? {} : readByHand(stored);
      for (const [id, minutes] of typed) {
        const count = numberOf(minutes);
        if (count === undefined) Reflect.deleteProperty(all, id);
        else all[id] = count;
      }
      const together = JSON.stringify(all);
      readByHand(together);
      await backend.setSetting(BY_HAND_SETTING, together);
    }
    await backend.setSetting(WORK_VALUE_SETTING, JSON.stringify(next));
  };
  return (
    <Modal label="Your numbers" maxWidth={620} onClose={onClose} closeDisabled={busy}>
      <h2 className="modal-title">Your numbers</h2>
      <form
        className="benefit-form"
        onSubmit={(event) => {
          event.preventDefault();
          setBusy(true);
          setError(null);
          save()
            .then(() => {
              onSaved();
              onClose();
            })
            .catch((err: unknown) => {
              setError(errorMessage(err));
              setBusy(false);
            });
        }}
      >
        <div className="modal-body">
          <p>
            Orchevia cannot measure these. They stay on this computer, and every number
            that rests on them is marked as an estimate. Leave a field empty when you do
            not know it.
          </p>
          {error !== null && (
            <Notice inline variant="error">
              {error}
            </Notice>
          )}
          {found.workflows.length > 0 && (
            <fieldset>
              <legend>Minutes that one piece of work takes by hand</legend>
              {found.workflows.map((one) => (
                <label key={one.workflowId} className="benefit-number">
                  <span dir="auto">{one.workflow}</span>
                  <input
                    className="input"
                    type="number"
                    inputMode="numeric"
                    min={1}
                    max={1440}
                    step={1}
                    value={byHand[one.workflowId] ?? text(one.byHand)}
                    onChange={(event) =>
                      setByHand({ ...byHand, [one.workflowId]: event.target.value })
                    }
                  />
                </label>
              ))}
            </fieldset>
          )}
          <fieldset>
            <legend>Your part of the work</legend>
            <label className="benefit-number">
              <span>
                Minutes for one look
                <span className="field-hint">
                  To approve, to answer, to correct or to decide about an entry
                </span>
              </span>
              <input
                className="input"
                type="number"
                inputMode="decimal"
                min={0}
                max={480}
                step="any"
                value={look}
                onChange={(event) => setLook(event.target.value)}
              />
            </label>
          </fieldset>
          <fieldset>
            <legend>Money</legend>
            <label className="benefit-number">
              <span>
                Your currency
                <span className="field-hint">Three letters, such as EUR</span>
              </span>
              <input
                className="input"
                maxLength={3}
                autoCapitalize="characters"
                spellCheck={false}
                value={currency}
                onChange={(event) => setCurrency(event.target.value)}
              />
            </label>
            <label className="benefit-number">
              <span>What an hour of this work costs</span>
              <input
                className="input"
                type="number"
                inputMode="decimal"
                min={0.01}
                step="any"
                value={hourly}
                onChange={(event) => setHourly(event.target.value)}
              />
            </label>
            {currency.trim().toUpperCase() !== 'USD' && (
              <label className="benefit-number">
                <span>
                  What one US dollar costs in your currency
                  <span className="field-hint">
                    AI programs tell their costs in dollars
                  </span>
                </span>
                <input
                  className="input"
                  type="number"
                  inputMode="decimal"
                  min={0}
                  step="any"
                  value={perUsd}
                  onChange={(event) => setPerUsd(event.target.value)}
                />
              </label>
            )}
          </fieldset>
        </div>
        <div className="modal-footer">
          <button type="button" className="btn" disabled={busy} onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" disabled={busy}>
            {busy ? 'Saving…' : 'Save'}
          </button>
        </div>
      </form>
    </Modal>
  );
}

/** The section on the Usage page. It follows the days and the workflow there. */
export function WhatItBrought({
  from,
  to,
  workflowId,
  asked,
}: {
  /** The first and the last day, in UTC. Empty: from the beginning, until now. */
  from: string;
  to: string;
  workflowId: string;
  /** Counts how often the person asked for new numbers. */
  asked: number;
}): React.JSX.Element {
  const [result, setResult] = useState<{ of: string; found: Benefit } | null>(null);
  const [failed, setFailed] = useState<{ of: string; why: string } | null>(null);
  const [saved, setSaved] = useState(0);
  const [open, setOpen] = useState<'numbers' | 'copy' | null>(null);
  const latest = useRef(0);
  const start = from === '' ? 0 : Date.parse(`${from}T00:00:00Z`);
  const [today] = useState(() => Math.floor(Date.now() / DAY) * DAY);
  const end = to === '' ? today : Date.parse(`${to}T00:00:00Z`);
  const fine = start <= end;
  // Numbers of other days or of another workflow never stand under this choice.
  const chosen = `${String(start)} ${String(end)} ${workflowId}`;
  const found = result?.of === chosen ? result.found : null;
  const error = failed?.of === chosen ? failed.why : null;
  useEffect(() => {
    if (!fine) return;
    const number = ++latest.current;
    getBackend()
      .whatItBrought({
        from: new Date(start).toISOString(),
        to: new Date(end + DAY).toISOString(),
        workflowIds: workflowId === '' ? [] : [workflowId],
      })
      .then((benefit) => {
        if (number !== latest.current) return;
        setResult({ of: chosen, found: benefit });
        setFailed(null);
      })
      .catch((err: unknown) => {
        if (number === latest.current) setFailed({ of: chosen, why: errorMessage(err) });
      });
  }, [start, end, fine, workflowId, chosen, asked, saved]);
  const names = useMemo(
    () => new Map(found?.workflows.map((one) => [one.workflowId, one.workflow])),
    [found],
  );
  const copy = useMemo(() => {
    if (found === null) return null;
    const ids = found.workflows.map((one) => one.workflowId);
    return {
      names: found.workflows.map((one) => one.workflow),
      table: (as: readonly string[]): string =>
        benefitTable(found, (id) => as[ids.indexOf(id)] ?? ''),
      report: (as: readonly string[], file: TableFile): string =>
        benefitReport(found, as, file),
    };
  }, [found]);
  const nameOf = (id: string): string => names.get(id) ?? id;
  const limits = found === null ? [] : limitsOf(found);
  return (
    <section aria-labelledby="benefit-title" className="benefit">
      <h2 id="benefit-title">What it brought</h2>
      {error !== null && (
        <Notice inline variant="error">
          {error}
        </Notice>
      )}
      {found === null
        ? error === null && fine && <p role="status">Counting the work of these days…</p>
        : copy !== null && (
            <>
              <p className="benefit-headline" role="status">
                {headline(found)}
              </p>
              <div className="benefit-buttons">
                {mayEdit() && (
                  <button
                    type="button"
                    className="btn"
                    onClick={() => setOpen('numbers')}
                  >
                    <Icon name="pen" /> Your numbers
                  </button>
                )}
                {found.pieces.length > 0 && (
                  <button type="button" className="btn" onClick={() => setOpen('copy')}>
                    <Icon name="file" /> Report for others…
                  </button>
                )}
              </div>
              {found.pieces.length > 0 && (
                <details>
                  <summary>All numbers, and the runs behind them</summary>
                  <div className="benefit-kinds">
                    <section
                      aria-labelledby="benefit-counted"
                      className="benefit-kind is-counted"
                    >
                      <h3 id="benefit-counted">Counted from the runs</h3>
                      <p className="field-hint">
                        Orchevia wrote these down while it worked. Dry runs, rehearsals
                        and tests do not count. Open a number to see its runs.
                      </p>
                      {(
                        [
                          ['Work', COUNTED.work],
                          ['Noticed before it went out', COUNTED.caught],
                          ['What people had to do', COUNTED.people],
                        ] as const
                      ).map(([title, lines]) => (
                        <CountedList
                          key={title}
                          title={title}
                          lines={shownIn(found.all, lines)}
                          count={(key) => countedIn(found.all, key)}
                          pieces={found.pieces}
                          leftOut={found.leftOut}
                          nameOf={nameOf}
                        />
                      ))}
                      <h4>Costs of AI</h4>
                      <ul className="benefit-lines">
                        <li className="benefit-line">
                          <span>As the AI programs reported it</span>{' '}
                          <strong>{formatUsd(found.all.costUsd)}</strong>
                        </li>
                      </ul>
                    </section>
                    <section
                      aria-labelledby="benefit-estimated"
                      className="benefit-kind is-estimated"
                    >
                      <h3 id="benefit-estimated">Estimates from your numbers</h3>
                      <p className="field-hint">
                        Nobody measured these. They are as good as what you typed.
                      </p>
                      <Estimates found={found} />
                    </section>
                  </div>
                  {limits.length > 0 && (
                    <>
                      <h3>What these numbers do not say</h3>
                      <ul>
                        {limits.map((one) => (
                          <li key={one}>{one}</li>
                        ))}
                      </ul>
                    </>
                  )}
                </details>
              )}
              <FirstUse key={workflowId} workflowId={workflowId} />
              {open === 'numbers' && (
                <YourNumbers
                  found={found}
                  onSaved={() => setSaved((n) => n + 1)}
                  onClose={() => setOpen(null)}
                />
              )}
              {open === 'copy' && (
                <BenefitCopy
                  title="Report for others"
                  fileName="what-it-brought"
                  own={NONE}
                  {...copy}
                  onClose={() => setOpen(null)}
                />
              )}
            </>
          )}
      <Pilots workflowId={workflowId} asked={asked} />
    </section>
  );
}

const NONE: readonly string[] = [];
