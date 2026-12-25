import { useId, useState } from 'react';
import type { AgentProfile } from '../lib/agents';
import { roughTime, usdRange } from '../lib/roughly';
import { stepName } from '../lib/run-report';
import type { ProcessView } from '../lib/what-if';
import { applyChange, canRetry, type Between, type Change } from '../lib/what-if-change';
import type { Workflow } from '../lib/workflow';
import { useAppStore } from '../store';
import { DurationField } from './DurationField';

const DAY = 86_400;

/** A time, or two when it varies. */
export function TimeBetween({
  label,
  hint,
  value,
  onChange,
}: {
  label: string;
  hint?: string;
  value: Between | undefined;
  onChange: (value: Between | undefined) => void;
}): React.JSX.Element {
  const secs = (ms: number | undefined): number | undefined =>
    ms === undefined ? undefined : ms / 1000;
  return (
    <div className="what-if-between">
      <DurationField
        label={label}
        secs={secs(value?.low)}
        max={365 * DAY}
        hint={hint}
        onChange={(low) =>
          onChange(
            low === undefined
              ? undefined
              : { low: low * 1000, high: Math.max(low * 1000, value?.high ?? 0) },
          )
        }
      />
      {value !== undefined && (
        <DurationField
          label="Up to, when it varies"
          secs={value.high > value.low ? secs(value.high) : undefined}
          max={365 * DAY}
          onChange={(high) =>
            onChange({ low: value.low, high: Math.max(value.low, (high ?? 0) * 1000) })
          }
        />
      )}
    </div>
  );
}

/** A number, or two when it varies. */
export function NumberBetween({
  label,
  hint,
  most,
  per = 1,
  value,
  onChange,
}: {
  label: string;
  hint?: string;
  most: number;
  /** What a typed 1 stands for, such as 0.01 for one of 100. */
  per?: number;
  value: Between | undefined;
  onChange: (value: Between | undefined) => void;
}): React.JSX.Element {
  const id = useId();
  const read = (text: string): number | null => {
    const typed = Number(text);
    return text.trim() !== '' && typed >= 0 && typed <= most ? typed * per : null;
  };
  const [low, setLow] = useState(
    value === undefined ? '' : String(Number((value.low / per).toPrecision(6))),
  );
  const [high, setHigh] = useState(
    value === undefined || value.high <= value.low
      ? ''
      : String(Number((value.high / per).toPrecision(6))),
  );
  const take = (from: string, to: string): void => {
    setLow(from);
    setHigh(to);
    const [a, b] = [read(from), read(to)];
    onChange(a === null ? undefined : { low: a, high: Math.max(a, b ?? a) });
  };
  return (
    <div className="what-if-between">
      <div className="field">
        <label className="field-label" htmlFor={id}>
          {label}
        </label>
        <input
          id={id}
          className="input"
          type="number"
          inputMode="decimal"
          min={0}
          max={most}
          step="any"
          value={low}
          aria-describedby={hint === undefined ? undefined : `${id}-hint`}
          onChange={(event) => take(event.target.value, high)}
        />
        {hint !== undefined && (
          <span className="field-hint" id={`${id}-hint`}>
            {hint}
          </span>
        )}
      </div>
      <div className="field">
        <label className="field-label" htmlFor={`${id}-to`}>
          Up to, when it varies
        </label>
        <input
          id={`${id}-to`}
          className="input"
          type="number"
          inputMode="decimal"
          min={0}
          max={most}
          step="any"
          value={high}
          onChange={(event) => take(low, event.target.value)}
        />
      </div>
    </div>
  );
}

function Choice({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: string;
  options: readonly { value: string; label: string }[];
  onChange: (value: string) => void;
}): React.JSX.Element {
  const id = useId();
  return (
    <div className="field">
      <label className="field-label" htmlFor={id}>
        {label}
      </label>
      <select
        id={id}
        className="input"
        value={value}
        onChange={(event) => onChange(event.target.value)}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </div>
  );
}

const fits = (
  workflow: Workflow,
  change: Change,
  ais: readonly AgentProfile[],
): boolean => {
  try {
    applyChange(workflow, change, ais);
    return true;
  } catch {
    return false;
  }
};

const KINDS: Record<Change['kind'], string> = {
  volume: 'More or less work comes in',
  ai: 'Another AI for a step',
  noAi: 'A step without an AI',
  addApproval: 'One more approval',
  removeApproval: 'One approval less',
  answer: 'People answer faster or slower',
  retries: 'Try a step again when it fails',
  atOnce: 'Two steps at the same time',
};
const isKind = (value: string): value is Change['kind'] => value in KINDS;

/** Everything that can be tried on this workflow, as it is after the changes. */
function choicesOf(
  workflow: Workflow,
  ais: readonly AgentProfile[],
): Record<Change['kind'], { value: string; label: string }[]> {
  const name = (id: string): string =>
    stepName(
      id,
      workflow.nodes.find((node) => node.id === id),
    );
  const steps = workflow.nodes.map(({ id, type }) => ({
    value: id,
    label: name(id),
    type,
  }));
  const ofType = (...types: string[]): typeof steps =>
    steps.filter(({ type }) => types.includes(type));
  const people = steps.filter(
    ({ value, type }) =>
      type === 'approval' ||
      workflow.nodes.find((node) => node.id === value)?.config.askQuestions === true,
  );
  return {
    volume: [{ value: '', label: '' }],
    ai: ofType('agent'),
    noAi: ofType('agent'),
    addApproval: steps.filter(({ value }) =>
      fits(workflow, { kind: 'addApproval', before: value }, ais),
    ),
    removeApproval: steps.filter(({ value }) =>
      fits(workflow, { kind: 'removeApproval', stepId: value }, ais),
    ),
    answer:
      people.length > 1
        ? [{ value: '', label: 'Everything that waits for a person' }, ...people]
        : people,
    retries: steps.filter(({ type }) => canRetry(type)),
    atOnce: workflow.edges
      .filter(({ source, target }) =>
        fits(workflow, { kind: 'atOnce', first: source, second: target }, ais),
      )
      .map(({ source, target }) => ({
        value: JSON.stringify([source, target]),
        label: `${name(source)} + ${name(target)}`,
      })),
  };
}

/** What is known of an AI for a step. */
function KnownAi({
  view,
  stepId,
  profileId,
}: {
  view: ProcessView;
  stepId: string;
  profileId: string;
}): React.JSX.Element {
  const step = view.steps.find(
    (one) => one.workflowId === view.workflowId && one.stepId === stepId,
  );
  const other = step?.others?.find((one) => one.profileId === profileId);
  if (!other?.took)
    return (
      <p className="field-hint">
        This AI has not done this step on this computer. Type what you think, or compare
        AIs on your examples first.
      </p>
    );
  const { took, cost, runs, tests } = other;
  return (
    <p className="field-hint">
      {howOften(runs, tests)}{' '}
      {cost === null
        ? `It usually took ${roughTime(took.typical)}.`
        : `It usually took ${roughTime(took.typical)} and cost ${usdRange({ low: cost.typical, high: cost.typical })}.`}{' '}
      What you type here counts instead.
    </p>
  );
}

/** A test is no real work, so nobody takes one for the other. */
function howOften(runs: number, tests: number): string {
  const times = runs + tests;
  if (times === 1)
    return tests === 1
      ? 'This AI did this step once, in a test.'
      : 'This AI did this step once.';
  if (tests === 0) return `This AI did this step ${String(times)} times.`;
  if (runs === 0) return `This AI did this step ${String(times)} times, only in tests.`;
  return tests === 1
    ? `This AI did this step ${String(times)} times. One of them was a test.`
    : `This AI did this step ${String(times)} times. ${String(tests)} of them were tests.`;
}

/** The form for one more change. */
export function ChangeForm({
  workflow,
  view,
  busy,
  onAdd,
}: {
  /** With the changes that are made already. */
  workflow: Workflow;
  view: ProcessView;
  busy: boolean;
  onAdd: (change: Change) => void;
}): React.JSX.Element {
  const profiles = useAppStore((s) => s.profiles);
  const [kind, setKind] = useState<Change['kind'] | ''>('');
  const [chosen, setChosen] = useState('');
  const [chosenAi, setAi] = useState('');
  const [first, setFirst] = useState<Between>();
  const [second, setSecond] = useState<Between>();
  const [tries, setTries] = useState('3');
  const choices = choicesOf(workflow, profiles);
  const options = kind === '' ? [] : choices[kind];
  const step = options.some(({ value }) => value === chosen)
    ? chosen
    : (options[0]?.value ?? '');
  const now = workflow.nodes.find((node) => node.id === step)?.config.agentProfileId;
  const ais = profiles.filter(({ id }) => id !== now);
  const ai = ais.some(({ id }) => id === chosenAi) ? chosenAi : (ais[0]?.id ?? '');
  const changeOf = (): Change | null => {
    switch (kind) {
      case '':
        return null;
      case 'volume':
        return first === undefined ? null : { kind, perWeek: first };
      case 'ai':
        return ai === ''
          ? null
          : {
              kind,
              stepId: step,
              profileId: ai,
              ...(first && { tookMs: first }),
              ...(second && { costUsd: second }),
            };
      case 'noAi':
      case 'removeApproval':
        return { kind, stepId: step };
      case 'addApproval':
        return { kind, before: step, ...(first && { waitMs: first }) };
      case 'answer':
        return first === undefined
          ? null
          : { kind, waitMs: first, ...(step !== '' && { stepId: step }) };
      case 'retries':
        return { kind, stepId: step, maxAttempts: Number(tries) };
      case 'atOnce': {
        const [one, two] = JSON.parse(step) as [string, string];
        return { kind, first: one, second: two };
      }
    }
  };
  const change = changeOf();
  const clear = (): void => {
    setChosen('');
    setFirst(undefined);
    setSecond(undefined);
  };
  const STEP_LABELS: Record<Change['kind'], string> = {
    volume: '',
    ai: 'Which step?',
    noAi: 'Which step?',
    addApproval: 'Before which step?',
    removeApproval: 'Which approval?',
    answer: 'Where?',
    retries: 'Which step?',
    atOnce: 'Which two steps?',
  };
  return (
    <form
      className="what-if-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (change === null || busy) return;
        onAdd(change);
        clear();
        setKind('');
      }}
    >
      <Choice
        label="What do you want to try?"
        value={kind}
        options={[
          { value: '', label: 'Choose a change…' },
          ...Object.entries(KINDS)
            .filter(([value]) => isKind(value) && choices[value].length > 0)
            .map(([value, label]) => ({ value, label })),
        ]}
        onChange={(value) => {
          clear();
          setKind(isKind(value) ? value : '');
        }}
      />
      {kind !== '' && kind !== 'volume' && (
        <Choice
          label={STEP_LABELS[kind]}
          value={step}
          options={options}
          onChange={setChosen}
        />
      )}
      {kind === 'volume' && (
        <NumberBetween
          key={kind}
          label="How many pieces of work come in each week?"
          most={100_000}
          value={first}
          onChange={setFirst}
        />
      )}
      {kind === 'ai' &&
        (ais.length === 0 ? (
          <p className="field-hint">You have set up no other AI yet.</p>
        ) : (
          <>
            <Choice
              label="Which AI?"
              value={ai}
              options={ais.map(({ id, name }) => ({ value: id, label: name }))}
              onChange={setAi}
            />
            <KnownAi view={view} stepId={step} profileId={ai} />
            <TimeBetween
              key={`time ${ai}`}
              label="How long will it take? (optional)"
              value={first}
              onChange={setFirst}
            />
            <NumberBetween
              key={`cost ${ai}`}
              label="What will it cost each time, in USD? (optional)"
              most={100_000}
              value={second}
              onChange={setSecond}
            />
          </>
        ))}
      {kind === 'addApproval' && (
        <TimeBetween
          key={kind}
          label="How long will the answer take? (optional)"
          hint="Without a time it takes as long as your other approvals in this workflow."
          value={first}
          onChange={setFirst}
        />
      )}
      {kind === 'answer' && (
        <TimeBetween
          key={kind}
          label="How long will the answer take?"
          value={first}
          onChange={setFirst}
        />
      )}
      {kind === 'retries' && (
        <Choice
          label="How often is it tried in all?"
          value={tries}
          options={Array.from({ length: 10 }, (_, index) => ({
            value: String(index + 1),
            label: index === 0 ? 'Once, never again' : `Up to ${String(index + 1)} times`,
          }))}
          onChange={setTries}
        />
      )}
      {kind !== '' && (
        <button
          type="submit"
          className="btn btn-primary"
          disabled={change === null || busy}
        >
          Try it
        </button>
      )}
    </form>
  );
}
