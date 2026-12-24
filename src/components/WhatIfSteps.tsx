import { useState } from 'react';
import { countRange, roughTime, usdRange } from '../lib/roughly';
import type {
  Assumed,
  Between,
  ProcessView,
  StepView,
  Usual,
  What,
} from '../lib/what-if';
import { assumedText, canType, WHAT_LABELS } from '../lib/what-if-text';
import { useAppStore } from '../store';
import { NumberBetween, TimeBetween } from './WhatIfChange';

export const isSame = (
  one: Pick<Assumed, 'workflowId' | 'stepId' | 'what'>,
  other: Pick<Assumed, 'workflowId' | 'stepId' | 'what'>,
): boolean =>
  one.workflowId === other.workflowId &&
  one.stepId === other.stepId &&
  one.what === other.what;

const LABELS: Record<What, string> = {
  took: 'How long does its work take?',
  wait: 'How long does it wait for a person?',
  fails: 'How often does it fail, out of 100?',
  yes: 'How often is the answer yes, out of 100?',
  cost: 'What does the AI cost each time, in USD?',
  items: 'How many items does the list have?',
};
const MOST: Record<What, number> = {
  took: 0,
  wait: 0,
  fails: 100,
  yes: 100,
  cost: 100_000,
  items: 50,
};

/** Where the person types what nobody measured. */
export function AssumeForm({
  what,
  value,
  busy,
  onUse,
  onCancel,
}: {
  what: What;
  value?: Between | undefined;
  busy: boolean;
  onUse: (value: Between) => void;
  onCancel: () => void;
}): React.JSX.Element {
  const [typed, setTyped] = useState(value);
  const field = { label: LABELS[what], value: typed, onChange: setTyped };
  return (
    <form
      className="what-if-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (typed !== undefined && !busy) onUse(typed);
      }}
    >
      {what === 'took' || what === 'wait' ? (
        <TimeBetween {...field} />
      ) : (
        <NumberBetween
          {...field}
          most={MOST[what]}
          per={what === 'fails' || what === 'yes' ? 0.01 : 1}
        />
      )}
      <div className="what-if-buttons">
        <button
          type="submit"
          className="btn btn-primary"
          disabled={typed === undefined || busy}
        >
          Use my number
        </button>
        <button type="button" className="btn" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

const runs = (count: number): string =>
  `${String(count)} real ${count === 1 ? 'run' : 'runs'}`;
const slower = ({ typical, slow, count }: Usual): string =>
  count < 3 || slow <= typical * 1.05
    ? ''
    : ` One in ten takes longer than ${roughTime(slow)}.`;

/** What was seen of a step, each with how many times it was seen. */
function facts(step: StepView): string[] {
  const { took, wait, fails, failsAgain, yes, cost, unknownCosts, asked } = step;
  const { rejected, items } = step;
  const all: string[] = [];
  if (took)
    all.push(
      `It usually takes ${roughTime(took.typical)} (${String(took.count)} times seen).${slower(took)}`,
    );
  if (wait)
    all.push(
      `A person usually answers after ${roughTime(wait.typical)} (${String(wait.count)} times seen).${slower(wait)}`,
    );
  if (step.kind === 'approval' && asked && asked.yes < asked.of)
    all.push(
      `It asked a person ${String(asked.yes)} of ${String(asked.of)} times, and went on by itself otherwise.`,
    );
  if (step.kind === 'agent' && asked)
    all.push(`It asked a question ${String(asked.yes)} of ${String(asked.of)} times.`);
  if (rejected)
    all.push(
      `The person said no ${String(rejected.yes)} of ${String(rejected.of)} times.`,
    );
  if (yes) all.push(`The answer was yes ${String(yes.yes)} of ${String(yes.of)} times.`);
  if (fails && step.kind !== 'approval')
    all.push(`It failed ${String(fails.yes)} of ${String(fails.of)} times.`);
  if (failsAgain)
    all.push(
      `Tried again after a failure, it failed ${String(failsAgain.yes)} of ${String(failsAgain.of)} times.`,
    );
  if (cost)
    all.push(
      `The AI usually costs ${usdRange({ low: cost.typical, high: cost.typical })} (${String(cost.count)} times seen).`,
    );
  if (unknownCosts > 0)
    all.push(`${String(unknownCosts)} times the AI did not say what it cost.`);
  if (items)
    all.push(
      `Its list usually has ${countRange({ low: items.typical, high: items.typical })} items (${String(items.count)} lists seen).`,
    );
  if (step.older > 0)
    all.push(`In ${String(step.older)} of these runs it had other settings than now.`);
  return all;
}

function StepCard({
  step,
  assumed,
  busy,
  onAssume,
  onForget,
}: {
  step: StepView;
  assumed: readonly Assumed[];
  busy: boolean;
  onAssume: (one: Assumed) => void;
  onForget: (one: Assumed) => void;
}): React.JSX.Element {
  const openRunInRuns = useAppStore((s) => s.openRunInRuns);
  const [typing, setTyping] = useState<What | null>(null);
  const place = { workflowId: step.workflowId, stepId: step.stepId };
  const typed = assumed.filter((one) => isSame({ ...one, ...place }, one));
  const seen = facts(step);
  const open = canType(step);
  return (
    <li className="what-if-step">
      <strong dir="auto">{step.label}</strong>
      {step.within !== undefined && (
        <span className="field-hint">
          {' '}
          in <span dir="auto">“{step.within}”</span>
        </span>
      )}
      <p className="field-hint">
        {step.runs === 0
          ? 'No real run came to this step yet.'
          : `From ${runs(step.runs)}.`}
      </p>
      {seen.length > 0 && (
        <ul>
          {seen.map((text) => (
            <li key={text}>{text}</li>
          ))}
        </ul>
      )}
      {typed.map((one) => (
        <p className="what-if-assumed" key={one.what}>
          <span>
            <strong>Your assumption.</strong> {WHAT_LABELS[one.what]}:{' '}
            {assumedText(one.what, one)}
          </span>
          <button
            type="button"
            className="btn"
            disabled={busy}
            aria-label={`Take back your assumption: ${WHAT_LABELS[one.what]}, ${step.label}`}
            onClick={() => onForget(one)}
          >
            Take back
          </button>
        </p>
      ))}
      {typing !== null ? (
        <AssumeForm
          what={typing}
          value={typed.find((one) => one.what === typing)}
          busy={busy}
          onUse={(value) => {
            onAssume({ ...place, what: typing, low: value.low, high: value.high });
            setTyping(null);
          }}
          onCancel={() => setTyping(null)}
        />
      ) : (
        <div className="what-if-buttons">
          {open.map((what) => (
            <button
              key={what}
              type="button"
              className="btn btn-ghost"
              aria-label={`Type your own number: ${WHAT_LABELS[what]}, ${step.label}`}
              onClick={() => setTyping(what)}
            >
              {WHAT_LABELS[what]}…
            </button>
          ))}
          {step.runIds[0] !== undefined && (
            <button
              type="button"
              className="btn btn-ghost"
              aria-label={`Open the newest run that came to ${step.label}`}
              onClick={() => void openRunInRuns(step.runIds[0] ?? '')}
            >
              Open the newest run
            </button>
          )}
        </div>
      )}
    </li>
  );
}

/** Every step with what was seen of it, and what the person typed instead. */
export function ProcessSteps({
  view,
  ...rest
}: {
  view: ProcessView;
  assumed: readonly Assumed[];
  busy: boolean;
  onAssume: (one: Assumed) => void;
  onForget: (one: Assumed) => void;
}): React.JSX.Element {
  return (
    <ul className="what-if-steps">
      {view.steps.map((step) => (
        <StepCard key={`${step.workflowId} ${step.stepId}`} step={step} {...rest} />
      ))}
    </ul>
  );
}
