import { useEffect, useRef, useState } from 'react';
import { getBackend, mayEdit, mayRun } from '../lib/backend';
import { errorMessage } from '../lib/errors';
import {
  ENDED_TEXT,
  timesText,
  type ApprovalHabit,
  type Standing,
} from '../lib/standing';
import type { NestedOrigin } from '../lib/nested';
import { touchesAfter, touchSentence, type TouchNames, type Waiting } from '../lib/touch';
import type { StoredRun, Workflow } from '../lib/workflow';
import { Notice } from './Notice';
import { approvalsThatPass, useTouchNames } from './TouchLabel';

/** What waits for the answer: this run, and those above it. */
interface Known {
  waiting: Waiting[];
  /** The workflows that they run, as they were when the first run began. */
  below: Workflow[];
  passes: NonNullable<TouchNames['passes']>;
}

async function whatWaits(waits: StoredRun, nodeId: string): Promise<Known> {
  const backend = getBackend();
  const waiting: Waiting[] = [];
  let more = false;
  let after = nodeId;
  for (let run: StoredRun | null = waits; run !== null;) {
    const [workflow, rows] = await Promise.all([
      backend.getRunWorkflow(run.id),
      backend.getRunResults(run.id),
    ]);
    if (workflow === null) throw new Error('The run has no workflow any more.');
    waiting.push({ workflow, after, done: new Set(rows.map((row) => row.nodeId)), more });
    const origin: NestedOrigin | undefined = run.execution?.nested;
    if (origin === undefined) break;
    after = origin.nodeId;
    more = origin.index + 1 < origin.total;
    run = await backend.getRun(origin.parentRunId);
  }
  const below = await backend.runDefinitions(waits.id);
  const ids = [...waiting.map((one) => one.workflow.id), ...below.map((one) => one.id)];
  return { waiting, below, passes: await approvalsThatPass([...new Set(ids)]) };
}

/** What a yes sets in motion, with the names of services and programs. */
export function AfterYes({
  run,
  nodeId,
}: {
  run: StoredRun;
  nodeId: string;
}): React.JSX.Element | null {
  const names = useTouchNames();
  const [known, setKnown] = useState<Known | 'unknown' | null>(null);
  // The row of the run is another object after each refresh.
  const waits = useRef(run);
  useEffect(() => {
    waits.current = run;
  });
  const { id } = run;
  useEffect(() => {
    let alive = true;
    whatWaits(waits.current, nodeId)
      .then((found) => {
        if (alive) setKnown(found);
      })
      .catch(() => {
        if (alive) setKnown('unknown');
      });
    return () => {
      alive = false;
    };
  }, [id, nodeId]);
  if (known === null) return null;
  return (
    <p className="approval-after">
      <strong>After your yes:</strong>{' '}
      {known === 'unknown'
        ? 'the run goes on. Orchevia could not read what it does then, so look at its steps first.'
        : touchSentence(
            touchesAfter(known.waiting, {
              ...names,
              passes: known.passes,
              lookup: (id) => known.below.find((one) => one.id === id),
            }),
          )}
    </p>
  );
}

/** After some yeses in a row: let the same question answer itself for a while. */
export function ApprovalOffer({
  runId,
  noted,
  checked,
  onChange,
}: {
  runId: string;
  /** A note is an answer of its own, so nothing can repeat it. */
  noted: boolean;
  checked: boolean;
  onChange: (checked: boolean) => void;
}): React.JSX.Element | null {
  const [habit, setHabit] = useState<ApprovalHabit | null>(null);
  useEffect(() => {
    let alive = true;
    getBackend()
      .approvalHabit(runId)
      .then((found) => {
        if (alive) setHabit(found);
      })
      // The question can be answered without it.
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [runId]);
  if (habit === null) return null;
  const offered = habit.offered && !noted && mayEdit();
  if (!offered && habit.ended === undefined) return null;
  return (
    <div className="approval-offer">
      {habit.ended !== undefined && (
        <p className="field-hint">{ENDED_TEXT[habit.ended]}</p>
      )}
      {offered && (
        <label className="check-row">
          <input
            type="checkbox"
            checked={checked}
            onChange={(event) => onChange(event.target.checked)}
          />
          <span>
            With my yes, go on by itself the next {String(habit.times)} times
            <span className="field-hint">
              {habit.inARow > 0 &&
                `You said yes ${habit.inARow === 1 ? 'once' : `${String(habit.inARow)} times`} in a row. `}
              It asks again after that, and earlier when the workflow changes or a run
              goes wrong.
            </span>
          </span>
        </label>
      )}
    </div>
  );
}

/** The approvals of a workflow, or one of its steps, that go on by themselves. */
export function StandingNote({
  workflowId,
  nodeId,
}: {
  workflowId: string;
  nodeId: string;
}): React.JSX.Element | null {
  const [standing, setStanding] = useState<Standing | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    getBackend()
      .standingApprovals(workflowId)
      .then((list) => {
        if (alive) setStanding(list.find((one) => one.nodeId === nodeId) ?? null);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [workflowId, nodeId]);
  if (problem !== null)
    return (
      <Notice inline variant="error">
        {problem}
      </Notice>
    );
  if (standing === null) return null;
  return (
    <p className="standing-note">
      <span>Goes on by itself {timesText(standing.left)}, as you agreed.</span>
      {mayRun() && (
        <button
          type="button"
          className="btn"
          onClick={() => {
            getBackend()
              .askAgain(workflowId, nodeId)
              .then(() => setStanding(null))
              .catch((err: unknown) => setProblem(errorMessage(err)));
          }}
        >
          Ask me again
        </button>
      )}
    </p>
  );
}
