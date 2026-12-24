import {
  SHOWN_WHY,
  heldBelow,
  rehearsed,
  type PlannedStep,
  type Rehearsed,
} from '../lib/rehearsal';
import { nestedProgress } from '../lib/nested';
import { stepLabel } from '../lib/run-report';
import type { StoredNodeResult, Workflow } from '../lib/workflow';

const names = (steps: readonly PlannedStep[]): React.JSX.Element => (
  <ul>
    {steps.map((step) => (
      <li key={step.key}>
        <strong>{step.label}</strong>
        {step.shown !== undefined && <> — {SHOWN_WHY[step.shown]}</>}
        {step.marked === true && <> — marked as “only reads”</>}
      </li>
    ))}
  </ul>
);

/** What a rehearsal of this workflow does, before it starts. */
export function RehearsalPlan({
  steps,
}: {
  steps: readonly PlannedStep[];
}): React.JSX.Element {
  const done = steps.filter((step) => step.shown === undefined);
  const shown = steps.filter((step) => step.shown !== undefined);
  return (
    <section className="rehearsal-plan" aria-label="What a rehearsal does">
      <div>
        <h3>Really done</h3>
        {done.length > 0 ? names(done) : <p className="field-hint">No step.</p>}
      </div>
      <div>
        <h3>Only shown to you</h3>
        {shown.length > 0 ? (
          names(shown)
        ) : (
          <p className="field-hint">No step: this workflow only reads.</p>
        )}
      </div>
      <p className="field-hint">
        AI steps are really asked, so they use your plan or credit. They can read, and
        cannot change anything.
        {shown.some((step) => step.shown === 'changes' || step.shown === 'app') &&
          ' If a step above only reads, open it and tick “This step only reads”: then a rehearsal really does it.'}
      </p>
    </section>
  );
}

/** What one step would have done. */
export function RehearsedStep({ about }: { about: Rehearsed }): React.JSX.Element {
  return (
    <div className="rehearsed-step">
      <p>
        <span className="field-hint">Would have:</span> <strong>{about.what}</strong>
      </p>
      {about.text !== '' && <pre className="rehearsed-text">{about.text}</pre>}
    </div>
  );
}

/** Everything a rehearsal held back, and the way to do it for real. */
export function RehearsalSummary({
  workflow,
  results,
  finished,
  starting,
  changed = false,
  onStart,
}: {
  workflow: Workflow | null;
  results: readonly StoredNodeResult[];
  finished: boolean;
  starting: boolean;
  /** The workflow is not the one that was rehearsed any more. */
  changed?: boolean;
  onStart?: (forReal: boolean) => void;
}): React.JSX.Element | null {
  const held = results.flatMap((row) => {
    const about = rehearsed(row);
    const count = heldBelow(row);
    const name = nestedProgress(row)?.workflowName ?? '';
    if (about === null && count === 0) return [];
    const { what, text } = about ?? {
      what: `${String(count)} ${count === 1 ? 'step' : 'steps'} of “${name}” only shown. Open its run to see what.`,
      text: '',
    };
    return [{ row, what, text }];
  });
  if (!finished) return null;
  return (
    <section className="rehearsal-summary" aria-label="What it would have done">
      <h3>What it would have done</h3>
      {held.length === 0 ? (
        <p className="field-hint">
          Nothing was held back: every step that ran only reads.
        </p>
      ) : (
        <ol>
          {held.map(({ row, what, text }) => {
            const step = workflow?.nodes.find((node) => node.id === row.nodeId);
            const line = (
              <>
                <strong>{stepLabel(row.nodeId, step?.label)}</strong> {what}
              </>
            );
            return (
              <li key={row.id}>
                {text === '' ? (
                  line
                ) : (
                  <details>
                    <summary>{line}</summary>
                    <pre className="rehearsed-text">{text}</pre>
                  </details>
                )}
              </li>
            );
          })}
        </ol>
      )}
      {onStart !== undefined && (
        <p>
          <button
            className="btn btn-primary"
            disabled={starting}
            onClick={() => onStart(!changed)}
          >
            {starting ? 'Starting…' : changed ? 'Rehearse it again' : 'Run it for real'}
          </button>{' '}
          <span className="field-hint">
            {changed
              ? 'The workflow changed after this rehearsal, so it could do something else now.'
              : 'With the same answers. The AI is asked again, so its words can differ.'}
          </span>
        </p>
      )}
    </section>
  );
}
