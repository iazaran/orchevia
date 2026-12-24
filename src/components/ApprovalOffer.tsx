import { useEffect, useState } from 'react';
import { getBackend, mayEdit, mayRun } from '../lib/backend';
import { errorMessage } from '../lib/errors';
import {
  ENDED_TEXT,
  timesText,
  type ApprovalHabit,
  type Standing,
} from '../lib/standing';
import { touchSentence } from '../lib/touch';
import type { Workflow } from '../lib/workflow';
import { Notice } from './Notice';
import { useTouchLabel } from './TouchLabel';

/** What a yes sets in motion, with the names of services and programs. */
export function AfterYes({
  workflow,
  nodeId,
}: {
  workflow: Workflow | null;
  nodeId: string;
}): React.JSX.Element | null {
  const label = useTouchLabel(workflow, nodeId);
  if (label === null) return null;
  return (
    <p className="approval-after">
      <strong>After your yes:</strong> {touchSentence(label)}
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
