import { SHOWN_WHY, rehearsed, type PlannedStep, type Rehearsed } from '../lib/rehearsal';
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
  onRunForReal,
}: {
  workflow: Workflow | null;
  results: readonly StoredNodeResult[];
  finished: boolean;
  starting: boolean;
  onRunForReal?: () => void;
}): React.JSX.Element | null {
  const held = results.flatMap((row) => {
    const about = rehearsed(row);
    return about === null ? [] : [{ row, about }];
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
          {held.map(({ row, about }) => {
            const step = workflow?.nodes.find((node) => node.id === row.nodeId);
            const line = (
              <>
                <strong>{stepLabel(row.nodeId, step?.label)}</strong> {about.what}
              </>
            );
            return (
              <li key={row.id}>
                {about.text === '' ? (
                  line
                ) : (
                  <details>
                    <summary>{line}</summary>
                    <pre className="rehearsed-text">{about.text}</pre>
                  </details>
                )}
              </li>
            );
          })}
        </ol>
      )}
      {onRunForReal !== undefined && (
        <p>
          <button className="btn btn-primary" disabled={starting} onClick={onRunForReal}>
            {starting ? 'Starting…' : 'Run it for real'}
          </button>{' '}
          <span className="field-hint">
            With the same answers. The AI is asked again, so its words can differ.
          </span>
        </p>
      )}
    </section>
  );
}
