import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getBackend, mayEdit } from '../lib/backend';
import { pilotReport, pilotTable, type TableFile } from '../lib/benefit-report';
import { COUNTED, countedIn, roughMoney, shownIn } from '../lib/benefit-text';
import { errorMessage } from '../lib/errors';
import { plainNumber } from '../lib/language';
import {
  LEAST_BY_HAND,
  MOST_BY_HAND,
  MOST_WITH,
  timesOf,
  type Pilot,
  type PilotChange,
  type PilotResult,
  type Way,
} from '../lib/pilot';
import {
  conclusionText,
  dayText,
  foundText,
  gapText,
  goalsOf,
  goalText,
  MET_LABELS,
  savedText,
} from '../lib/pilot-text';
import { formatDate, formatTime } from '../lib/time';
import { useAppStore } from '../store';
import { BenefitCopy } from './BenefitCopy';
import { confirmDialog } from './ConfirmDialog';
import { Icon } from './Icon';
import { Notice } from './Notice';
import { PilotPlanForm } from './PilotPlan';
import { CountedList } from './WhatItBrought';

type Act = (change: PilotChange) => Promise<void>;

/** “2:05” or “1:02:05”. */
function clockText(ms: number): string {
  const all = Math.max(0, Math.floor(ms / 1000));
  const two = (count: number): string => String(count).padStart(2, '0');
  const [hours, minutes, seconds] = [
    Math.floor(all / 3600),
    Math.floor(all / 60) % 60,
    all % 60,
  ];
  return hours > 0
    ? `${String(hours)}:${two(minutes)}:${two(seconds)}`
    : `${String(minutes)}:${two(seconds)}`;
}

/** The time that passes, for the eye only. The computer measures it. */
function Running({ since }: { since: string }): React.JSX.Element {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  return (
    <span className="pilot-clock" role="timer" aria-live="off">
      {clockText(now - Date.parse(since))}
    </span>
  );
}

/** Time pieces of work with the stopwatch, or type the minutes. */
function Times({
  pilot,
  way,
  busy,
  act,
}: {
  pilot: Pilot;
  way: Way;
  busy: boolean;
  act: Act;
}): React.JSX.Element {
  const [minutes, setMinutes] = useState('');
  const times = timesOf(pilot, way);
  const full = times.length >= (way === 'byHand' ? MOST_BY_HAND : MOST_WITH);
  const clock = pilot.clock?.way === way ? pilot.clock : undefined;
  const { id } = pilot;
  const edits = mayEdit();
  return (
    <div className="pilot-times">
      {times.length > 0 && (
        <ul>
          {times.map((timed, index) => (
            <li key={timed.at}>
              <span>
                {timed.minutes === 1
                  ? '1 minute'
                  : `${plainNumber(timed.minutes)} minutes`}{' '}
                <span className="field-hint">
                  {timed.typed === true ? 'typed' : 'stopwatch'}, {formatDate(timed.at)}
                </span>
              </span>
              {edits && (way === 'with' || pilot.beganAt === undefined) && (
                <button
                  type="button"
                  className="btn"
                  disabled={busy}
                  aria-label={`Take out time ${String(index + 1)}`}
                  title="The report shows how many times were taken out"
                  onClick={() => void act({ kind: 'takeOut', id, at: timed.at })}
                >
                  Take out
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {clock !== undefined && (
        <div className="pilot-stopwatch">
          <Running since={clock.since} />
          {edits && (
            <>
              <button
                type="button"
                className="btn btn-primary"
                disabled={busy}
                onClick={() => void act({ kind: 'stop', id, keep: true })}
              >
                Done with this piece
              </button>
              <button
                type="button"
                className="btn"
                disabled={busy}
                onClick={() => void act({ kind: 'stop', id, keep: false })}
              >
                Do not count it
              </button>
            </>
          )}
        </div>
      )}
      {edits && clock === undefined && !full && (
        <div className="pilot-stopwatch">
          <button
            type="button"
            className="btn"
            disabled={busy || pilot.clock !== undefined}
            onClick={() => void act({ kind: 'start', id, way })}
          >
            <Icon name="clock" /> Start the stopwatch
          </button>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              if (minutes.trim() === '') return;
              void act({ kind: 'add', id, way, minutes: Number(minutes) }).then(() =>
                setMinutes(''),
              );
            }}
          >
            <label>
              <span>or type the minutes</span>
              <input
                className="input"
                type="number"
                inputMode="decimal"
                min={way === 'byHand' ? 0.1 : 0}
                max={1440}
                step="any"
                value={minutes}
                onChange={(event) => setMinutes(event.target.value)}
              />
            </label>
            <button
              type="submit"
              className="btn"
              disabled={busy || minutes.trim() === ''}
            >
              Note it down
            </button>
          </form>
        </div>
      )}
    </div>
  );
}

/** What the pilot shows, now or at its end. */
function Result({ result }: { result: PilotResult }): React.JSX.Element {
  const { judged, pilot, pieces, value } = result;
  const changes = pilot.changes ?? [];
  const nameOf = (): string => pilot.workflow;
  return (
    <div className="pilot-result">
      <h4>What was written down, and what came out</h4>
      <ul className="pilot-goals">
        {judged.goals.map((goal) => (
          <li key={goal.kind} data-met={goal.met}>
            <span>{goalText(goal)}</span>
            <span>
              <strong>{MET_LABELS[goal.met]}.</strong> {foundText(goal, judged)}
            </span>
          </li>
        ))}
      </ul>
      {judged.savedEach !== undefined && judged.savedAll !== undefined && (
        <>
          <h4>Time of people</h4>
          <ul>
            <li>For one piece of work: {savedText(judged.savedEach)}.</li>
            <li>
              For all {judged.sums.finished} that were finished:{' '}
              {savedText(judged.savedAll)}.
            </li>
            {judged.worth !== undefined && value.currency !== undefined && (
              <li>
                With the hour that you typed, that is worth{' '}
                {roughMoney(judged.worth.low, value.currency)} to{' '}
                {roughMoney(judged.worth.high, value.currency)}.
              </li>
            )}
          </ul>
        </>
      )}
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
          lines={shownIn(judged.sums, lines)}
          count={(key) => countedIn(judged.sums, key)}
          pieces={pieces}
          nameOf={nameOf}
        />
      ))}
      {changes.length > 0 && (
        <>
          <h4>The plan was changed after the beginning</h4>
          <ul>
            {changes.map(({ at, before, why }) => (
              <li key={at}>
                {formatTime(at)}: <span dir="auto">{why}</span>
                <span className="field-hint">
                  Before that: {goalsOf(before).join(' ')}{' '}
                  {before.days === 1
                    ? 'It was for 1 day.'
                    : `It was for ${String(before.days)} days.`}
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
      <h4>What was not measured</h4>
      <ul>
        {judged.gaps.map((gap) => (
          <li key={gap.kind}>{gapText(gap)}</li>
        ))}
      </ul>
    </div>
  );
}

function PilotCard({
  pilot,
  onChanged,
}: {
  pilot: Pilot;
  onChanged: () => Promise<void>;
}): React.JSX.Element {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<PilotResult | null>(null);
  const [open, setOpen] = useState<'plan' | 'copy' | null>(null);
  const { id, plan, beganAt, endedAt } = pilot;
  const [now, setNow] = useState(() => Date.now());
  const begun = beganAt !== undefined;
  const over = endedAt !== undefined;
  useEffect(() => {
    if (!begun) return;
    let alive = true;
    getBackend()
      .pilotResult(id)
      .then((found) => {
        if (!alive) return;
        setResult(found);
        setNow(Date.now());
      })
      .catch((err: unknown) => {
        if (alive) setError(errorMessage(err));
      });
    return () => {
      alive = false;
    };
    // Every change of the pilot changes its result.
  }, [id, begun, pilot]);
  const act: Act = async (change) => {
    setBusy(true);
    setError(null);
    try {
      await getBackend().changePilot(change);
      await onChanged();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  const end = async (): Promise<void> => {
    const yes = await confirmDialog({
      title: 'End this pilot?',
      message:
        'The result is written down now and does not change any more. Work that starts later does not count.',
      confirmLabel: 'End the pilot',
    });
    if (yes) await act({ kind: 'end', id });
  };
  const remove = async (): Promise<void> => {
    const yes = await confirmDialog({
      title: 'Delete this pilot?',
      message: 'Its plan, its times and its result are gone then. The runs stay.',
      confirmLabel: 'Delete',
      danger: true,
    });
    if (yes) await act({ kind: 'delete', id });
  };
  const copy = useMemo(() => {
    if (result === null) return null;
    const { changes = [] } = result.pilot;
    return {
      names: [result.pilot.workflow],
      own: [result.pilot.plan, ...changes.map((one) => one.before)]
        .map((one) => one.howBefore)
        .concat(changes.map((one) => one.why)),
      table: ([name = '']: readonly string[]): string => pilotTable(result, name),
      report: (
        [name = '']: readonly string[],
        file: TableFile,
        hide: (text: string) => string,
      ): string =>
        pilotReport(
          {
            ...result,
            pilot: {
              ...result.pilot,
              plan: {
                ...result.pilot.plan,
                howBefore: hide(result.pilot.plan.howBefore),
              },
              changes: changes.map((one) => ({ ...one, why: hide(one.why) })),
            },
          },
          name,
          file,
        ),
    };
  }, [result]);
  const byHand = timesOf(pilot, 'byHand').length;
  const edits = mayEdit();
  const title = `pilot-${id}`;
  return (
    <article className="pilot" aria-labelledby={title}>
      <h4 id={title} dir="auto">
        {pilot.workflow}
      </h4>
      {error !== null && (
        <Notice inline variant="error" onDismiss={() => setError(null)}>
          {error}
        </Notice>
      )}
      {!begun && (
        <>
          <p>
            <strong>Not begun.</strong>{' '}
            {byHand < LEAST_BY_HAND
              ? `First do ${String(LEAST_BY_HAND)} to ${String(MOST_BY_HAND)} pieces of this work by hand, as before, and time each of them. You have ${String(byHand)}.`
              : `You timed ${String(byHand)} pieces of work by hand. More of them make the result clearer, up to ${String(MOST_BY_HAND)}.`}
          </p>
          <Times pilot={pilot} way="byHand" busy={busy} act={act} />
        </>
      )}
      {begun && !over && (
        <>
          <p>
            <strong>{dayText(pilot, now)}</strong>
            {result !== null &&
              ` · Finished pieces of work: ${String(result.judged.sums.finished)}. Planned are at least ${String(plan.leastPieces)}.`}
          </p>
          <p>
            Time your own part now and then: what you still do for one piece of work, such
            as checking and approving it. At least 3 times, and not only the easy ones.
          </p>
          <Times pilot={pilot} way="with" busy={busy} act={act} />
        </>
      )}
      {over && result !== null && (
        <p className="pilot-conclusion">
          <strong>{conclusionText(result.judged)}</strong>
        </p>
      )}
      <details>
        <summary>{begun ? 'The plan' : 'The plan, which you can still change'}</summary>
        <p dir="auto" className="pilot-words">
          {plan.howBefore}
        </p>
        <p>It takes {plan.days} days. It succeeds when all of this is true:</p>
        <ul>
          {goalsOf(plan).map((one) => (
            <li key={one}>{one}</li>
          ))}
        </ul>
      </details>
      {begun && result !== null && (
        <details>
          <summary>
            {over
              ? 'The result in numbers'
              : 'How it stands now, which is not the result'}
          </summary>
          <Result result={result} />
        </details>
      )}
      <div className="benefit-buttons">
        {edits && !begun && (
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy || byHand < LEAST_BY_HAND || pilot.clock !== undefined}
            onClick={() => void act({ kind: 'begin', id })}
          >
            Begin the pilot
          </button>
        )}
        {edits && begun && !over && (
          <button
            type="button"
            className="btn"
            disabled={busy}
            onClick={() => void end()}
          >
            End the pilot
          </button>
        )}
        {edits && !over && (
          <button
            type="button"
            className="btn"
            disabled={busy}
            onClick={() => setOpen('plan')}
          >
            Change the plan
          </button>
        )}
        {over && copy !== null && (
          <button type="button" className="btn" onClick={() => setOpen('copy')}>
            <Icon name="file" /> Report for others…
          </button>
        )}
        {edits && (
          <button
            type="button"
            className="btn btn-ghost"
            disabled={busy}
            onClick={() => void remove()}
          >
            Delete
          </button>
        )}
      </div>
      {open === 'plan' && (
        <PilotPlanForm
          workflows={[]}
          pilot={pilot}
          onSave={async (next, _workflowId, why) => {
            await getBackend().changePilot({ kind: 'plan', id, plan: next, why });
            await onChanged();
          }}
          onClose={() => setOpen(null)}
        />
      )}
      {open === 'copy' && copy !== null && (
        <BenefitCopy
          title="Report of the pilot"
          fileName="pilot"
          {...copy}
          onClose={() => setOpen(null)}
        />
      )}
    </article>
  );
}

/** Pilots of all workflows, or of the one that the page is about. */
export function Pilots({
  workflowId,
  asked,
}: {
  workflowId: string;
  /** Counts how often the person asked for new numbers. */
  asked: number;
}): React.JSX.Element | null {
  const workflows = useAppStore((s) => s.workflows);
  const [pilots, setPilots] = useState<Pilot[] | null>(null);
  const [setUp, setSetUp] = useState(false);
  const latest = useRef(0);
  const load = useCallback(async (): Promise<void> => {
    const number = ++latest.current;
    const found = await getBackend().listPilots();
    if (number === latest.current) setPilots(found);
  }, []);
  useEffect(() => {
    // A desktop before 1.2 has no pilots: the part stays away.
    load().catch(() => {});
  }, [load, asked]);
  if (pilots === null) return null;
  const shown = pilots.filter(
    (pilot) => workflowId === '' || pilot.workflowId === workflowId,
  );
  const taken = new Set(
    pilots.filter((one) => one.endedAt === undefined).map((one) => one.workflowId),
  );
  const free = workflows.filter(({ id }) => !taken.has(id));
  return (
    <section aria-labelledby="pilots-title" className="pilots">
      <h3 id="pilots-title">Find out with a pilot</h3>
      <p className="field-hint">
        Time a few pieces of work by hand, write down what counts as success, and then let
        the workflow do the work for some weeks. At the end you see whether it helped,
        also when it did not.
      </p>
      {shown.map((pilot) => (
        <PilotCard key={pilot.id} pilot={pilot} onChanged={load} />
      ))}
      {mayEdit() && free.length > 0 && (
        <div className="benefit-buttons">
          <button type="button" className="btn" onClick={() => setSetUp(true)}>
            Set up a pilot
          </button>
        </div>
      )}
      {setUp && (
        <PilotPlanForm
          workflows={free}
          {...(free.some(({ id }) => id === workflowId) && { workflowId })}
          onSave={async (plan, chosen) => {
            await getBackend().changePilot({ kind: 'create', workflowId: chosen, plan });
            await load();
          }}
          onClose={() => setSetUp(false)}
        />
      )}
    </section>
  );
}
