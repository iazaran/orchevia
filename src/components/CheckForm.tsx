import { useId, useState } from 'react';
import { getBackend } from '../lib/backend';
import {
  brokenChecks,
  checksProblems,
  MAX_SAYS,
  wordsOf,
  type Check,
  type CheckTest,
} from '../lib/checks';
import {
  howTested,
  isFromMail,
  LEFT_OUT,
  MAY_BE_THEIRS,
  NEVER_WORDS,
  possibleWitnesses,
  PROMISE_KINDS,
  valueNames,
  witnesses,
  type Values,
} from '../lib/corrections';
import { errorMessage } from '../lib/errors';
import { MAX_CASES, type Example } from '../lib/examples';
import { doubtsOf } from '../lib/theirs';
import { useSampleValues } from '../lib/useSampleValues';
import { useTrial } from '../lib/useTrial';
import type { Workflow, WorkflowNode } from '../lib/workflow';
import { LinesTextarea } from './DraftText';
import { Modal } from './Modal';
import { Notice } from './Notice';
import './Checks.css';

const HOW: { kind: CheckTest['kind']; label: string }[] = [
  { kind: 'told', label: 'Only tell the AI' },
  { kind: 'without', label: 'These words must not be in the answer' },
  { kind: 'with', label: 'These words must be in the answer' },
  { kind: 'promise', label: 'It must not promise something' },
  { kind: 'atMost', label: 'The answer must be short' },
  { kind: 'starts', label: 'It must start with these words' },
  { kind: 'ends', label: 'It must end with these words' },
];

function another(kind: CheckTest['kind'], confirmedBy: string[]): CheckTest {
  switch (kind) {
    case 'told':
      return { kind };
    case 'atMost':
      return { kind, count: 100 };
    case 'promise':
      return {
        kind,
        never: 'discount',
        ...(confirmedBy.length > 0 && { confirmedBy }),
      };
    default:
      return { kind, words: [] };
  }
}

/** The workflow with these checks on one step. */
export const withChecks = (
  workflow: Workflow,
  nodeId: string,
  checks: readonly Check[],
): Workflow => ({
  ...workflow,
  nodes: workflow.nodes.map((node) => {
    if (node.id !== nodeId) return node;
    const { checks: _old, ...config } = node.config;
    return {
      ...node,
      config: checks.length === 0 ? config : { ...config, checks: [...checks] },
    };
  }),
});

/** The settings of one check. */
function CheckFields({
  check,
  workflow,
  node,
  given,
  onChange,
}: {
  check: Check;
  workflow: Workflow;
  node: WorkflowNode;
  given: Values;
  onChange: (check: Check) => void;
}): React.JSX.Element {
  const id = useId();
  const { test } = check;
  const words = wordsOf(test);
  const set = (next: CheckTest): void => onChange({ ...check, test: next });
  const values =
    test.kind === 'promise' ? possibleWitnesses(workflow, node.id, given) : [];
  // One that was chosen earlier can be taken away, wherever it is now.
  const chosen = test.kind === 'promise' ? (test.confirmedBy ?? []) : [];
  const doubts = doubtsOf(workflow, node, given);
  for (const [at, value] of chosen.entries())
    if (!values.some((one) => one.value === value)) {
      const label = valueNames(workflow, node.id, chosen)[at] ?? value;
      const doubt = doubts(value);
      values.push({ value, label, ...(doubt !== null && { doubt }) });
    }
  return (
    <>
      <div className="field">
        <label className="field-label" htmlFor={`${id}-says`}>
          The rule, in your words
        </label>
        <textarea
          id={`${id}-says`}
          className="textarea prose"
          rows={2}
          dir="auto"
          maxLength={MAX_SAYS}
          placeholder="For example: Do not offer a discount that is not confirmed."
          value={check.says}
          onChange={(event) => onChange({ ...check, says: event.target.value })}
        />
        <span className="field-hint">The AI reads it each time.</span>
      </div>
      <div className="field">
        <label className="field-label" htmlFor={`${id}-how`}>
          How Orchevia tests it
        </label>
        <select
          id={`${id}-how`}
          className="input"
          value={test.kind}
          onChange={(event) =>
            set(
              another(
                event.target.value as CheckTest['kind'],
                witnesses(workflow, node, given),
              ),
            )
          }
        >
          {HOW.map(({ kind, label }) => (
            <option key={kind} value={kind}>
              {label}
            </option>
          ))}
        </select>
        <span className="field-hint">
          {test.kind === 'told'
            ? 'Orchevia cannot test this by itself. The AI only reads it.'
            : 'When an answer breaks it, the AI writes the answer once more, if it can do that without repeating its other work. If that does not help, the run stops and you decide.'}
        </span>
      </div>
      {words !== undefined && (
        <div className="field">
          <label className="field-label" htmlFor={`${id}-words`}>
            {test.kind === 'with' || test.kind === 'without'
              ? 'The words, one in each line'
              : 'The words, one possibility in each line'}
          </label>
          <LinesTextarea
            id={`${id}-words`}
            rows={3}
            dir="auto"
            value={words}
            onChange={(lines) => set({ ...test, words: lines } as CheckTest)}
          />
          <span className="field-hint">
            Capital letters do not matter. Only whole words count.
          </span>
        </div>
      )}
      {test.kind === 'atMost' && (
        <div className="field">
          <label className="field-label" htmlFor={`${id}-count`}>
            The most words that it can have
          </label>
          <input
            id={`${id}-count`}
            className="input"
            type="number"
            min={1}
            inputMode="numeric"
            value={test.count === 0 ? '' : test.count}
            onChange={(event) => {
              const count = Math.floor(Number(event.target.value));
              if (count >= 0 && count <= 1_000_000) set({ ...test, count });
            }}
          />
        </div>
      )}
      {test.kind === 'promise' && (
        <>
          <div className="field">
            <label className="field-label" htmlFor={`${id}-never`}>
              What it must not promise
            </label>
            <select
              id={`${id}-never`}
              className="input"
              value={test.never}
              onChange={(event) =>
                set({ ...test, never: event.target.value as typeof test.never })
              }
            >
              {PROMISE_KINDS.map((never) => (
                <option key={never} value={never}>
                  {NEVER_WORDS[never]}
                </option>
              ))}
            </select>
          </div>
          <fieldset className="check-sources">
            <legend className="field-label">Except when one of these confirms it</legend>
            {values.map(({ value, label, doubt }) => {
              const all = test.confirmedBy ?? [];
              return (
                <label key={value} className="check-row">
                  <input
                    type="checkbox"
                    checked={all.includes(value)}
                    disabled={isFromMail(doubt) && !all.includes(value)}
                    onChange={(event) => {
                      const { confirmedBy: _old, ...rest } = test;
                      const next = event.target.checked
                        ? [...all, value]
                        : all.filter((one) => one !== value);
                      set({ ...rest, ...(next.length > 0 && { confirmedBy: next }) });
                    }}
                  />
                  <span>
                    <span dir="auto">{label}</span>
                    {doubt !== undefined && (
                      <span className="field-hint">
                        {isFromMail(doubt) || !all.includes(value)
                          ? LEFT_OUT[doubt]
                          : MAY_BE_THEIRS}
                      </span>
                    )}
                  </span>
                </label>
              );
            })}
            <span className="field-hint">
              {values.length === 0
                ? 'This step has nothing that could confirm it, so it is never let through.'
                : 'A mail confirms nothing: anybody can write one. With nothing chosen, it is never let through.'}
            </span>
          </fieldset>
        </>
      )}
      <div className="field">
        <label className="field-label" htmlFor={`${id}-unless`}>
          Exceptions (optional)
        </label>
        <LinesTextarea
          id={`${id}-unless`}
          rows={2}
          dir="auto"
          placeholder="VIP"
          value={check.unless ?? []}
          onChange={(lines) => {
            const { unless: _old, ...rest } = check;
            onChange({ ...rest, ...(lines.length > 0 && { unless: lines }) });
          }}
        />
        <span className="field-hint">
          The rule does not count when a text that the step gets has one of these words.
          One in each line.
        </span>
      </div>
    </>
  );
}

type NamedExample = Pick<Example, 'id' | 'name'>;

/** What the examples say about a check, without an AI and without costs. */
function OnExamples({
  workflow,
  node,
  check,
  examples,
}: {
  workflow: Workflow;
  node: WorkflowNode;
  check: Check;
  examples: readonly NamedExample[];
}): React.JSX.Element {
  const count = examples.length;
  const { trial, follow } = useTrial();
  const [problem, setProblem] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const mine = trial?.workflow.nodes
    .find(({ id }) => id === node.id)
    ?.config.checks?.some((one) => JSON.stringify(one) === JSON.stringify(check));
  const shown = mine === true ? trial : null;
  const running = starting || shown?.state === 'running';
  const start = (): void => {
    setStarting(true);
    setProblem(null);
    const others = (node.config.checks ?? []).filter(({ says }) => says !== check.says);
    void (async () => {
      const backend = getBackend();
      const now = (await backend.listExamples(workflow.id)).filter(
        ({ enabled }) => enabled,
      );
      follow(
        await backend.startTrial(
          withChecks(workflow, node.id, [...others, check]),
          null,
          now.slice(-MAX_CASES).map(({ id }) => id),
          { ask: false, read: false },
        ),
      );
    })()
      .catch((err: unknown) => setProblem(errorMessage(err)))
      .finally(() => setStarting(false));
  };
  // An example says nothing about a check that did not look at its answer.
  const tried = (shown?.cases ?? []).filter(({ checked = [] }) =>
    checked.includes(node.id),
  );
  const broke = tried.filter(({ brokenIn = [] }) =>
    brokenIn.some(({ nodeId, says }) => nodeId === node.id && says === check.says.trim()),
  );
  const total = tried.length;
  // Those that the test left out, and those that it could not say anything about.
  const all = new Map([
    ...examples.map(({ id, name }) => [id, name] as const),
    ...(shown?.cases ?? []).map(({ exampleId, name }) => [exampleId, name] as const),
  ]);
  for (const { exampleId } of tried) all.delete(exampleId);
  const left = all.size;
  return (
    <div className="check-tried">
      <button type="button" className="btn" disabled={running} onClick={start}>
        {running
          ? 'Trying it…'
          : count === 1
            ? 'Try it on your example'
            : count > MAX_CASES
              ? `Try it on the newest ${String(MAX_CASES)} of your ${String(count)} examples`
              : `Try it on your ${String(count)} examples`}
      </button>
      <div role="status">
        {problem !== null && <p className="exact-problem">{problem}</p>}
        {!running && shown !== null && (
          <>
            <p>
              {broke.length > 0
                ? `${String(broke.length)} of ${String(total)} results that you called right would break it:`
                : total === 0
                  ? 'It was tried on no example, because none has an answer that this step wrote.'
                  : left === 0
                    ? 'No right result breaks it.'
                    : total === 1
                      ? 'The right result that it was tried on does not break it.'
                      : `None of the ${String(total)} right results that it was tried on breaks it.`}
            </p>
            {broke.length > 0 && (
              <ul>
                {broke.map(({ exampleId, name }) => (
                  <li key={exampleId} dir="auto">
                    {name}
                  </li>
                ))}
              </ul>
            )}
            {total > 0 && left > 0 && (
              <>
                <p className="field-hint">
                  {left === 1
                    ? '1 example was not tried, so look at it yourself.'
                    : `${String(left)} examples were not tried, so look at them yourself.`}
                </p>
                <ul>
                  {[...all].map(([id, name]) => (
                    <li key={id} dir="auto">
                      {name}
                    </li>
                  ))}
                </ul>
              </>
            )}
          </>
        )}
      </div>
    </div>
  );
}

/** Write or change one check of an AI step. */
export function CheckForm({
  workflow,
  node,
  proposals,
  title,
  examples,
  before,
  after,
  values,
  asks,
  onSave,
  onClose,
}: {
  workflow: Workflow;
  node: WorkflowNode;
  /** What to begin with, the likeliest first. */
  proposals: readonly Check[];
  title: string;
  /** The examples that it can be tried on. */
  examples: readonly NamedExample[];
  /** What the AI wrote, and what the person made of it. */
  before?: string;
  after?: string;
  /** The texts of the run that it is about. Without them, those of the last run. */
  values?: Values;
  /** More to decide before it is saved. */
  asks?: React.ReactNode;
  onSave: (check: Check) => Promise<void>;
  onClose: () => void;
}): React.JSX.Element {
  const id = useId();
  const [at, setAt] = useState(0);
  const [drafts, setDrafts] = useState<Check[]>(() => [...proposals]);
  const [open, setOpen] = useState(proposals.length < 2);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const sample = useSampleValues(workflow, values === undefined);
  const check = drafts[at] ?? { says: '', test: { kind: 'told' } };
  const change = (next: Check): void => {
    setProblem(null);
    setDrafts((all) => all.map((one, index) => (index === at ? next : one)));
  };
  const others = (node.config.checks ?? []).filter(
    ({ says }) => !proposals.some((one) => one.says === says),
  );
  const [wrong] = checksProblems({
    type: 'agent',
    config: { checks: [...others, check] },
  });
  // Without the texts of the run, a promise counts as not confirmed.
  const given = { vars: {}, used: [] };
  const own =
    after !== undefined && after.trim() !== '' && wrong === undefined
      ? brokenChecks([check], after, given)[0]
      : undefined;
  const then =
    before !== undefined && before.trim() !== '' && wrong === undefined
      ? brokenChecks([check], before, given)[0]
      : undefined;
  const save = (): void => {
    if (busy) return;
    if (wrong !== undefined) {
      setProblem(wrong);
      setOpen(true);
      return;
    }
    setBusy(true);
    setProblem(null);
    onSave({ ...check, says: check.says.trim() }).catch((err: unknown) => {
      setProblem(errorMessage(err));
      setOpen(true);
      setBusy(false);
    });
  };
  return (
    <Modal label={title} onClose={onClose} closeDisabled={busy} maxWidth={620}>
      <h2 className="modal-title">{title}</h2>
      <div className="modal-body check-form">
        {drafts.length > 1 && (
          <fieldset className="check-choices">
            <legend>What should count from now on?</legend>
            {drafts.map((one, index) => (
              <label key={String(index)} className="check-row">
                <input
                  type="radio"
                  name={`${id}-which`}
                  checked={index === at}
                  onChange={() => {
                    setAt(index);
                    setProblem(null);
                    if (one.says === '') setOpen(true);
                  }}
                />
                <span>
                  <span dir="auto">{one.says === '' ? 'Something else' : one.says}</span>
                  {one.says !== '' && (
                    <span className="field-hint">
                      {howTested(one, workflow, node.id)}
                    </span>
                  )}
                </span>
              </label>
            ))}
          </fieldset>
        )}
        {drafts.length > 1 && (
          <button
            type="button"
            className="btn btn-inline"
            aria-expanded={open}
            onClick={() => setOpen((now) => !now)}
          >
            {open ? 'Hide the details' : 'Change the details'}
          </button>
        )}
        {open && (
          <CheckFields
            key={String(at)}
            check={check}
            workflow={workflow}
            node={node}
            given={values ?? sample}
            onChange={change}
          />
        )}
        {then !== undefined && own === undefined && (
          <p className="check-fits" role="status">
            It would have stopped what the AI wrote. {then.why}
          </p>
        )}
        {own !== undefined && (
          <Notice inline variant="warn">
            Your own words break this rule too, unless something confirms them. {own.why}
          </Notice>
        )}
        {check.test.kind !== 'told' && examples.length > 0 && wrong === undefined && (
          <OnExamples workflow={workflow} node={node} check={check} examples={examples} />
        )}
        {asks}
        {problem !== null && (
          <Notice inline variant="error">
            {problem}
          </Notice>
        )}
      </div>
      <div className="modal-footer">
        <button type="button" className="btn btn-ghost" disabled={busy} onClick={onClose}>
          Cancel
        </button>
        <button type="button" className="btn btn-primary" disabled={busy} onClick={save}>
          {busy ? 'Saving…' : 'Save the check'}
        </button>
      </div>
    </Modal>
  );
}
