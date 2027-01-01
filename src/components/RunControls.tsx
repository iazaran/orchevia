import { useEffect, useMemo, useRef, useState } from 'react';
import { decimals, shown, t } from '../lib/language';
import { Modal } from './Modal';
import { MoreSettings } from './MoreSettings';
import { Notice } from './Notice';
import { AttemptEstimate } from './AttemptEstimate';
import { ToolGrantNotice } from './ToolGrantNotice';
import { errorMessage } from '../lib/errors';
import { getBackend } from '../lib/backend';
import { nestedBelow, nestedSteps } from '../lib/nested';
import { canRehearse, rehearsalPlan } from '../lib/rehearsal';
import { RehearsalPlan } from './Rehearsal';
import './Rehearsal.css';
import {
  isEffectful,
  resolveLimits,
  validateRunOptions,
  type FixtureResult,
  type RunOptions,
  type RecoveryChoice,
  type RecoveryPlan,
  type SpendPause,
  type UsagePause,
} from '../lib/run-controls';
import {
  cleanPathInputs,
  pathInputProblem,
  inputChoiceProblem,
  isMotif,
  issueNodeLabel,
  validateWorkflowLimits,
  type ValidationIssue,
  type Workflow,
  type WorkflowLimits,
  shownName,
} from '../lib/workflow';
import { leftOut } from '../lib/older-computer';
import { CHANGED_MEANWHILE } from '../lib/save-step';
import { useSimple } from '../lib/ui-mode';
import { Icon, type IconName } from './Icon';
import { useAppStore } from '../store';
import { JsonEditor } from './JsonEditor';
import { WorkflowInputFields } from './WorkflowInputFields';
import { FormError, goToMissing } from './FormValidation';
import { StartCheck } from './Preflight';
import { TouchDetails } from './TouchLabel';
import { memoryNameKey, resolveRunMemoryName, type Memory } from '../lib/run-memory';

/** What the memory field means for this run, in one sentence. */
function memoryHint(
  workflow: Workflow,
  value: string,
  inputs: Record<string, string>,
  memories: Memory[],
  rehearsing: boolean,
): string {
  let name: string | null;
  try {
    name = resolveRunMemoryName(workflow, value, inputs);
  } catch (error) {
    return errorMessage(error);
  }
  if (name === null)
    return value.trim() === ''
      ? 'No memory: this run starts fresh. Pick or type one to carry what earlier runs did into its AI steps.'
      : 'No memory for these inputs: the name needs a value that is still blank.';
  const key = memoryNameKey(name);
  const found = memories.find((m) => memoryNameKey(m.name) === key);
  if (rehearsing)
    return found === undefined
      ? `A rehearsal starts no memory, so “${name}” is not made yet.`
      : `The AI steps read “${found.name}”. A rehearsal adds nothing to it.`;
  if (found === undefined)
    return `Starts the memory “${name}”: later runs that continue it read what this one did.`;
  return `Continues “${found.name}” (${String(found.entryCount)} run${found.entryCount === 1 ? '' : 's'} so far): its AI steps read what they did, and this run’s notes are added when it ends.`;
}

export type StartMode = 'live' | 'rehearse' | 'dry';

const MODES: readonly {
  id: StartMode;
  icon: IconName;
  label: string;
  hint: string;
  title: string;
  start: string;
}[] = [
  {
    id: 'live',
    icon: 'play',
    label: 'Run for real',
    hint: 'Every step does its work.',
    title: 'Start run',
    start: 'Start run',
  },
  {
    id: 'rehearse',
    icon: 'eye',
    label: 'Rehearse',
    hint: 'Real data and real AI. Messages and changes are held back.',
    title: 'Rehearse',
    start: 'Start rehearsal',
  },
  {
    id: 'dry',
    icon: 'flask',
    label: 'Dry run',
    hint: 'For developers: you write the results, and nothing runs.',
    title: 'Dry run',
    start: 'Start dry run',
  },
];

/**
 * One start form for a real run, a rehearsal and a dry run. A real run without
 * inputs can also start directly with the saved defaults. The limits here
 * count for this run only; the saved ones change in the Usage limits dialog.
 */
export function StartRunDialog({
  workflow,
  initialMode = 'live',
  limited = false,
  initialInputs,
  note,
  onInputsChange,
  onStart,
  onClose,
  onShowNode,
}: {
  workflow: Workflow;
  initialMode?: StartMode;
  limited?: boolean;
  initialInputs?: Record<string, string>;
  /** What is different this time. */
  note?: string | undefined;
  onInputsChange?: (values: Record<string, string>) => void;
  onStart: (inputs: Record<string, string>, options: RunOptions) => Promise<void>;
  onClose: () => void;
  /** Close the dialog and select a step that still needs setup. */
  onShowNode?: (nodeId: string) => void;
}): React.JSX.Element {
  const [inputs, setInputs] = useState<Record<string, string>>(() => {
    // Declared defaults first, then previously entered values for this
    // workflow on top — switching workflows never leaks values across.
    const seeded = Object.fromEntries(
      (workflow.inputs ?? []).map((i) => [i.name, i.default ?? '']),
    );
    // An undo or an earlier version may have removed an input since.
    const entered = Object.entries(initialInputs ?? {}).filter(([name]) =>
      Object.hasOwn(seeded, name),
    );
    return { ...seeded, ...Object.fromEntries(entered) };
  });
  const simple = useSimple();
  const rehearses = !limited && canRehearse(workflow);
  const [picksMode, setMode] = useState(initialMode);
  const modes = MODES.filter(({ id }) => id !== 'rehearse' || rehearses);
  // Never a real run for somebody who asked for a rehearsal.
  const mode =
    modes.find((item) => item.id === picksMode) ??
    modes.find((item) => item.id === (picksMode === 'rehearse' ? 'dry' : 'live'));
  const dryRun = mode?.id === 'dry';
  const rehearsing = mode?.id === 'rehearse';
  const offered = simple && !dryRun ? modes.filter(({ id }) => id !== 'dry') : modes;
  const otherModes = modes.filter((item) => !offered.includes(item));
  const profiles = useAppStore((s) => s.profiles);
  // The AI steps of the workflows it runs need their tools as well.
  const workflows = useAppStore((s) => s.workflows);
  const everyStep = useMemo(() => {
    const below = nestedBelow(
      workflow,
      (id) => workflows.find((w) => w.id === id)?.definition,
    );
    if (below.size === 0) return workflow;
    const nodes = [workflow, ...below.values()].flatMap((w) => w.nodes);
    return { ...workflow, nodes };
  }, [workflow, workflows]);
  const workflowName = workflow.name.trim() || 'Untitled workflow';
  const plan = useMemo(
    () =>
      rehearsing
        ? rehearsalPlan(
            workflow,
            (id) => workflows.find((w) => w.id === id)?.definition,
            profiles,
          )
        : [],
    [rehearsing, workflow, workflows, profiles],
  );
  const title = t('{0} · {1}', [shown(mode?.title ?? 'Start run'), workflowName]);
  const [fixtures, setFixtures] = useState(() =>
    JSON.stringify(
      Object.fromEntries(
        workflow.nodes
          // A step that runs a workflow goes through it as a dry run too.
          .filter(
            (n) =>
              (isEffectful(n.type) && n.type !== 'workflow') || n.type === 'approval',
          )
          .map((n) => [
            n.id,
            [{ status: n.type === 'approval' ? 'paused' : 'succeeded', stdout: '' }],
          ]),
      ),
      null,
      2,
    ),
  );
  const [attempts, setAttempts] = useState('');
  const [tools, setTools] = useState('');
  const [subagents, setSubagents] = useState('');
  const [spend, setSpend] = useState('');
  const [ignoreSaved, setIgnoreSaved] = useState(false);
  const motif = isMotif(workflow);
  const [memory, setMemory] = useState(workflow.defaults?.memory ?? '');
  const [memories, setMemories] = useState<Memory[]>([]);
  useEffect(() => {
    if (limited) return;
    let alive = true;
    getBackend()
      .listMemories()
      .then((list) => {
        if (alive) setMemories(list);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [limited]);
  const [error, setError] = useState<string | null>(null);
  const [setupIssues, setSetupIssues] = useState<ValidationIssue[]>([]);
  const [busy, setBusy] = useState(false);
  const saved = resolveLimits(workflow.limits, {});
  const setInput = (name: string, value: string): void => {
    setError(null);
    setInputs((current) => {
      const next = { ...current, [name]: value };
      onInputsChange?.(next);
      return next;
    });
  };
  const footer = useRef<HTMLDivElement>(null);
  // An older computer can drop a setting while this window is open. Whoever was told
  // of a change takes the workflow as it is now.
  const [seen, setSeen] = useState<Workflow | null>(workflow);
  const submit = (): void => {
    if (busy) return;
    setBusy(true);
    setError(null);
    setSetupIssues([]);
    let isMissing = false;
    void (async () => {
      if (seen !== null && leftOut(seen, workflow)) throw new Error(CHANGED_MEANWHILE);
      setSeen(workflow);
      // Pressing Start is when unfinished steps are named, each with a way to it.
      const blocking = limited
        ? []
        : (await getBackend().validateWorkflow(workflow)).filter(
            (issue) => issue.severity === 'error',
          );
      if (blocking.length > 0) {
        setSetupIssues(blocking);
        return;
      }
      // Paths are sent as paths: no quotes, no file:// (the run does the same).
      const values = cleanPathInputs(workflow, inputs);
      for (const input of workflow.inputs ?? []) {
        isMissing = input.required === true && !values[input.name]?.trim();
        if (isMissing) throw new Error(`“${shownName(input)}” needs an answer.`);
        const choice = inputChoiceProblem(input, values[input.name] ?? '');
        if (choice !== null) throw new Error(choice);
      }
      const wrong = dryRun ? null : pathInputProblem(workflow, values);
      if (wrong !== null) throw new Error(wrong);
      let options: RunOptions;
      if (dryRun) {
        const value: unknown = JSON.parse(fixtures);
        if (typeof value !== 'object' || value === null || Array.isArray(value))
          throw new Error(
            'The results must be one JSON object, with the ID of each step as its name.',
          );
        options = { dryRun: true, fixtures: value as Record<string, FixtureResult[]> };
      } else {
        const overrides: RunOptions = rehearsing ? { rehearsal: true } : {};
        if (attempts.trim() !== '') overrides.maxAgentAttempts = Number(attempts);
        if (tools.trim() !== '') overrides.maxToolCalls = Number(tools);
        if (subagents.trim() !== '') overrides.maxSubagents = Number(subagents);
        if (spend.trim() !== '') overrides.spendLimitUsd = Number(spend);
        if (ignoreSaved) overrides.ignoreSavedLimits = true;
        // Throws on a name that cannot be one. Sent only when it differs from
        // the workflow's own, so a blank choice means "no memory" for this run.
        if (!motif) resolveRunMemoryName(workflow, memory, values);
        if (memory.trim() !== (workflow.defaults?.memory ?? '').trim())
          overrides.memory = memory.trim();
        options = overrides;
      }
      validateRunOptions(workflow, options);
      await onStart(values, options);
      onClose();
    })()
      .catch((e: unknown) => {
        const message = errorMessage(e);
        if (message === CHANGED_MEANWHILE) setSeen(null);
        setError(message);
      })
      .finally(() => {
        setBusy(false);
        // The fields can be used again after the next drawing.
        if (isMissing)
          setTimeout(() => goToMissing(footer.current?.closest('.modal-card')));
      });
  };
  const needed = cleanPathInputs(workflow, inputs);
  const missing = (workflow.inputs ?? []).filter(
    (input) => input.required === true && !needed[input.name]?.trim(),
  ).length;
  const modeCard = (item: (typeof MODES)[number]): React.JSX.Element => (
    <button
      key={item.id}
      type="button"
      className="choice-card"
      aria-pressed={item === mode}
      disabled={busy}
      onClick={() => setMode(item.id)}
    >
      <span className="choice-card-icon">
        <Icon name={item.icon} />
      </span>
      <span className="choice-card-text">
        <strong>{item.label}</strong>
        <span>{item.hint}</span>
      </span>
    </button>
  );
  const limitHint = (label: string, value: number | undefined): string =>
    value === undefined
      ? `${label}: none is saved`
      : `${label}: ${String(value)} is saved`;
  const memoryField = !dryRun && !motif && (
    <div className="field">
      <label className="field-label" htmlFor="start-run-memory">
        Memory (optional)
      </label>
      <input
        id="start-run-memory"
        className="input"
        list="start-run-memories"
        value={memory}
        placeholder="None"
        disabled={busy}
        aria-describedby="start-run-memory-hint"
        onChange={(e) => {
          setMemory(e.target.value);
        }}
      />
      <datalist id="start-run-memories">
        {memories.map((m) => (
          <option key={m.id} value={m.name} />
        ))}
      </datalist>
      <span className="field-hint" id="start-run-memory-hint">
        {memoryHint(
          workflow,
          memory,
          cleanPathInputs(workflow, inputs),
          memories,
          rehearsing,
        )}
      </span>
    </div>
  );
  const fields = (
    <div className="modal-body">
      {offered.length > 1 && (
        <div className="start-mode" role="group" aria-label="How to run it">
          {offered.map(modeCard)}
        </div>
      )}
      {note !== undefined && <p className="field-hint">{note}</p>}
      {rehearsing && <RehearsalPlan steps={plan} />}
      {!limited && !dryRun && (
        <>
          {!rehearsing && (
            <ToolGrantNotice workflow={everyStep} style={{ marginBottom: 12 }} />
          )}
          <AttemptEstimate
            workflow={workflow}
            inputs={inputs}
            limit={
              attempts.trim() !== ''
                ? Number(attempts)
                : ignoreSaved
                  ? undefined
                  : saved.maxAgentAttempts
            }
          />
        </>
      )}
      {dryRun && (
        <p className="field-hint">
          Checks which way the workflow goes, with results that you write. No AI, command
          or app is used. Every step that would do something needs a result below, and
          fails without one.
          {nestedSteps(workflow).length > 0 &&
            ' A step that runs a workflow goes through that workflow as a dry run, where each step succeeds and each approval is given. Add a result for the step here to use that instead.'}
        </p>
      )}
      {(workflow.inputs ?? []).length > 0 && (
        <p className="field-hint start-run-intro">What this run needs from you</p>
      )}
      <WorkflowInputFields
        workflow={workflow}
        historyFor={motif ? workflow.id : undefined}
        fields={workflow.inputs ?? []}
        inputs={inputs}
        setInput={setInput}
        busy={busy}
      />
      {!simple && memoryField}
      {dryRun ? (
        <div className="field">
          <label className="field-label" htmlFor="run-fixtures">
            Results of the steps (JSON)
          </label>
          <JsonEditor
            id="run-fixtures"
            rows={10}
            value={fixtures}
            readOnly={busy}
            onChange={setFixtures}
          />
          <p className="field-hint">
            Each step has a list, with one result for every time it runs. Its status is
            succeeded or failed, and for an approval approved, rejected or paused. You can
            add stdout, stderr, exitCode and structured (such as the severity).
          </p>
        </div>
      ) : (
        // What is in use is in view in both views.
        <details
          className="field start-run-limits"
          open={simple && workflow.defaults?.memory !== undefined ? true : undefined}
        >
          <summary className="field-label">
            {simple && !motif ? 'Memory and limits (optional)' : 'Limits for this run'}
          </summary>
          {simple && memoryField}
          <p className="field-hint">
            These limits count for this run only. What you leave empty stays as it is
            saved in the workflow.
          </p>
          <div className="field">
            <label className="field-label" htmlFor="run-override-attempts">
              AI attempts, at most
            </label>
            <input
              id="run-override-attempts"
              className="input"
              type="number"
              min={1}
              max={10000}
              step={1}
              value={attempts}
              disabled={busy}
              onChange={(e) => setAttempts(e.target.value)}
              placeholder={
                saved.maxAgentAttempts === undefined
                  ? 'As saved: none'
                  : `As saved: ${String(saved.maxAgentAttempts)}`
              }
              title={limitHint('AI attempts', saved.maxAgentAttempts)}
            />
          </div>
          <div className="field">
            <label className="field-label" htmlFor="run-override-tools">
              Tool uses (advice to the AI)
            </label>
            <input
              id="run-override-tools"
              className="input"
              type="number"
              min={1}
              max={100000}
              step={1}
              value={tools}
              disabled={busy}
              onChange={(e) => setTools(e.target.value)}
              placeholder={
                saved.maxToolCalls === undefined
                  ? 'As saved: none'
                  : `As saved: ${String(saved.maxToolCalls)}`
              }
              title={limitHint('Tool uses', saved.maxToolCalls)}
            />
          </div>
          <div className="field">
            <label className="field-label" htmlFor="run-override-subagents">
              Helpers of the AI (advice to the AI)
            </label>
            <input
              id="run-override-subagents"
              className="input"
              type="number"
              min={1}
              max={1000}
              step={1}
              value={subagents}
              disabled={busy}
              onChange={(e) => setSubagents(e.target.value)}
              placeholder={
                saved.maxSubagents === undefined
                  ? 'As saved: none'
                  : `As saved: ${String(saved.maxSubagents)}`
              }
              title={limitHint('Helpers', saved.maxSubagents)}
            />
          </div>
          <div className="field">
            <label className="field-label" htmlFor="run-override-spend">
              API value in USD, at most
            </label>
            <input
              id="run-override-spend"
              className="input"
              type="number"
              min={0.000001}
              step="any"
              value={spend}
              disabled={busy}
              onChange={(e) => setSpend(e.target.value)}
              placeholder={
                saved.spendLimitUsd === undefined
                  ? 'As saved: none'
                  : `As saved: ${String(saved.spendLimitUsd)}`
              }
              title={limitHint('API value', saved.spendLimitUsd)}
            />
            <p className="field-hint">
              The run waits for you when the AI steps reach this value. It counts only
              what the AI tells: Codex and many others tell no value, so limit their AI
              attempts. A step that is running can go over it. It is not what your plan
              costs.
            </p>
          </div>
          <label className="field-hint" style={{ display: 'block' }}>
            <input
              type="checkbox"
              checked={ignoreSaved}
              disabled={busy}
              onChange={(e) => setIgnoreSaved(e.target.checked)}
            />{' '}
            Leave out the saved limits in this run
          </label>
        </details>
      )}
      {otherModes.length > 0 && (
        <details className="field start-run-limits">
          <summary className="field-label">More ways to run</summary>
          <div className="start-mode">{otherModes.map(modeCard)}</div>
        </details>
      )}
      {setupIssues.length > 0 && (
        <Notice inline variant="error" role="alert" className="node-setup">
          <strong>
            Finish{' '}
            {setupIssues.length === 1 ? 'this' : `these ${String(setupIssues.length)}`}{' '}
            before running:
          </strong>
          <ul>
            {setupIssues.map((issue, index) => {
              const label = issueNodeLabel(workflow, issue);
              return (
                <li key={`${issue.code}-${issue.nodeId ?? ''}-${String(index)}`}>
                  {label !== null && <strong dir="auto">{label}: </strong>}
                  {issue.message}
                  {label !== null && issue.nodeId !== undefined && onShowNode && (
                    <>
                      {' '}
                      <button
                        className="btn btn-ghost btn-inline"
                        onClick={() => onShowNode(issue.nodeId ?? '')}
                      >
                        Show step
                      </button>
                    </>
                  )}
                </li>
              );
            })}
          </ul>
        </Notice>
      )}
      {!dryRun && !rehearsing && (
        <StartCheck
          workflow={workflow}
          by={{ kind: 'person', inputs: needed }}
          inForm
          missing={missing}
          onShowMissing={() => goToMissing(footer.current?.closest('.modal-card'))}
          onLeave={onClose}
          {...(onShowNode && { onShowNode })}
        />
      )}
      {!dryRun && !rehearsing && <TouchDetails workflow={workflow} />}
    </div>
  );
  return (
    <Modal
      label={title}
      onClose={onClose}
      closeDisabled={busy}
      onBackdrop={() => {
        if (!busy) onClose();
      }}
    >
      <h2 className="modal-title">
        <span title={workflowName}>{title}</span>
      </h2>
      {fields}
      <div className="modal-footer" ref={footer}>
        <FormError error={error} />
        <button className="btn" onClick={onClose} disabled={busy}>
          Cancel
        </button>
        <button className="btn btn-primary" onClick={submit} disabled={busy}>
          {busy ? 'Starting…' : (mode?.start ?? 'Start run')}
        </button>
      </div>
    </Modal>
  );
}

/**
 * Edits the selected workflow's saved usage limits. Saved values become the
 * effective defaults for future runs (snapshotted per run, so later edits
 * never change an existing run). Empty clears a limit to ordinary execution.
 */
export function UsageLimitsDialog({
  workflow,
  onClose,
  onSave,
}: {
  workflow: Workflow;
  onClose: () => void;
  onSave: (limits: WorkflowLimits | undefined) => Promise<void>;
}): React.JSX.Element {
  const text = (value: number | undefined): string =>
    value === undefined ? '' : String(value);
  const [attempts, setAttempts] = useState(text(workflow.limits?.maxAgentAttempts));
  const [tools, setTools] = useState(text(workflow.limits?.maxToolCalls));
  const [subagents, setSubagents] = useState(text(workflow.limits?.maxSubagents));
  const [spend, setSpend] = useState(text(workflow.limits?.spendLimitUsd));
  const [rounds, setRounds] = useState(text(workflow.limits?.maxCorrectionRounds));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = (): void => {
    if (busy) return;
    setBusy(true);
    setError(null);
    void (async () => {
      const limits: WorkflowLimits = {};
      // It is set in its own place, “What may leave this computer”.
      if (workflow.limits?.privacy !== undefined)
        limits.privacy = workflow.limits.privacy;
      if (attempts.trim() !== '') limits.maxAgentAttempts = Number(attempts);
      if (tools.trim() !== '') limits.maxToolCalls = Number(tools);
      if (subagents.trim() !== '') limits.maxSubagents = Number(subagents);
      if (spend.trim() !== '') limits.spendLimitUsd = Number(spend);
      if (rounds.trim() !== '') limits.maxCorrectionRounds = Number(rounds);
      const invalid = validateWorkflowLimits(limits);
      if (invalid !== null) throw new Error(invalid);
      const backend = getBackend();
      const issues = await backend.validateWorkflow({ ...workflow, limits });
      const blocking = issues.filter(
        (issue) => issue.severity === 'error' && issue.code.includes('limit'),
      );
      if (blocking.length > 0) throw new Error(blocking[0]?.message ?? 'Invalid limits.');
      await onSave(Object.keys(limits).length === 0 ? undefined : limits);
      onClose();
    })()
      .catch((e: unknown) => setError(errorMessage(e)))
      .finally(() => setBusy(false));
  };
  const fields = (
    <div className="modal-body">
      <p className="field-hint">
        They count for every new run of this workflow. Empty means no limit. A run that
        started already keeps the limits it started with.
      </p>
      <div className="field">
        <label className="field-label" htmlFor="limits-attempts">
          AI attempts in one run, at most
        </label>
        <input
          id="limits-attempts"
          className="input"
          type="number"
          min={1}
          max={10000}
          step={1}
          value={attempts}
          disabled={busy}
          onChange={(e) => setAttempts(e.target.value)}
          placeholder="Optional"
        />
        <p className="field-hint">
          How often an AI may start, with every retry and every round of a loop. After
          that the run waits, and you decide if it goes on.
        </p>
        <AttemptEstimate
          workflow={workflow}
          limit={attempts.trim() === '' ? undefined : Number(attempts)}
        />
      </div>
      <div className="field">
        <label className="field-label" htmlFor="limits-spend">
          API value of one run in USD, at most
        </label>
        <input
          id="limits-spend"
          className="input"
          type="number"
          min={0.000001}
          step="any"
          value={spend}
          disabled={busy}
          onChange={(e) => setSpend(e.target.value)}
          placeholder="Optional"
        />
        <p className="field-hint">
          What the same work would cost at the prices of the API. Only what Orchevia knows
          counts: most Claude models, and services that report it, such as OpenRouter.
          Codex and many others do not, so limit the AI attempts too. The run waits for
          you when it is reached; a step that is running can go over it. It is not what
          your plan costs.
        </p>
      </div>
      <MoreSettings
        changed={[
          ...(tools.trim() === '' ? [] : ['tool uses']),
          ...(subagents.trim() === '' ? [] : ['helpers']),
          ...(rounds.trim() === '' ? [] : ['corrections']),
        ]}
      >
        <div className="field">
          <label className="field-label" htmlFor="limits-tools">
            Tool uses in one run (advice to the AI)
          </label>
          <input
            id="limits-tools"
            className="input"
            type="number"
            min={1}
            max={100000}
            step={1}
            value={tools}
            disabled={busy}
            onChange={(e) => setTools(e.target.value)}
            placeholder="Optional"
          />
        </div>
        <div className="field">
          <label className="field-label" htmlFor="limits-subagents">
            Helpers of the AI in one run (advice to the AI)
          </label>
          <input
            id="limits-subagents"
            className="input"
            type="number"
            min={1}
            max={1000}
            step={1}
            value={subagents}
            disabled={busy}
            onChange={(e) => setSubagents(e.target.value)}
            placeholder="Optional"
          />
          <p className="field-hint">
            The AI reads both numbers with its task, but nothing stops it when it uses
            more.
          </p>
        </div>
        <div className="field">
          <label className="field-label" htmlFor="limits-rounds">
            Rounds of corrections in one run
          </label>
          <input
            id="limits-rounds"
            className="input"
            type="number"
            min={1}
            max={5}
            step={1}
            value={rounds}
            disabled={busy}
            onChange={(e) => setRounds(e.target.value)}
            placeholder="2"
          />
          <p className="field-hint">
            How often your feedback may correct the work during a run, 1 to 5. Empty means
            2. After that the run waits before it publishes something, so that you decide.
          </p>
        </div>
      </MoreSettings>
      {error && (
        <Notice variant="error" onDismiss={() => setError(null)}>
          {error}
        </Notice>
      )}
    </div>
  );
  return (
    <Modal
      label="Usage limits"
      onClose={onClose}
      closeDisabled={busy}
      onBackdrop={() => {
        if (!busy) onClose();
      }}
    >
      <h2 className="modal-title">Usage limits</h2>
      {fields}
      <div className="modal-footer">
        <button className="btn" onClick={onClose} disabled={busy}>
          Cancel
        </button>
        <button className="btn btn-primary" onClick={submit} disabled={busy}>
          {busy ? 'Saving…' : 'Save limits'}
        </button>
      </div>
    </Modal>
  );
}

/** A step of another run started this one, and that run counts what it uses. */
const ABOVE_GETS_MORE =
  ' The run that started this one may then use as much more too, when it has a limit.';

export function UsageContinueDialog({
  waiting = false,
  nested = false,
  runId,
  pause,
  onContinued,
  onClose,
}: {
  waiting?: boolean;
  /** A step of another run started this one. */
  nested?: boolean;
  runId: string;
  pause: UsagePause;
  onContinued: () => Promise<void>;
  onClose: () => void;
}): React.JSX.Element {
  const [extension, setExtension] = useState(
    String(Math.max(pause.consumedAttempts + 1, pause.limitAttempts * 2)),
  );
  const [withoutGuard, setWithoutGuard] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = (): void => {
    if (busy || waiting) return;
    setBusy(true);
    setError(null);
    void getBackend()
      .continueUsageRun(runId, pause.id, withoutGuard ? undefined : Number(extension))
      .then(async () => {
        await onContinued();
        onClose();
      })
      .catch((e: unknown) => setError(errorMessage(e)))
      .finally(() => setBusy(false));
  };
  return (
    <Modal
      label="Go on after the limit"
      onClose={onClose}
      closeDisabled={busy}
      onBackdrop={() => {
        if (!busy) onClose();
      }}
    >
      <h2 className="modal-title">Go on after the limit</h2>
      <div className="modal-body">
        <p className="field-hint">
          An AI started {String(pause.consumedAttempts)} times in this run, and the limit
          is {String(pause.limitAttempts)}. What is done stays, and the next steps wait.
          This is a limit of the workflow, not of your plan.
          {nested && ABOVE_GETS_MORE}
        </p>
        <div className="field">
          <label className="field-label" htmlFor="usage-extension">
            New limit of AI attempts
          </label>
          <input
            id="usage-extension"
            type="number"
            step={1}
            min={pause.consumedAttempts + 1}
            disabled={withoutGuard}
            value={extension}
            onChange={(e) => setExtension(e.target.value)}
          />
        </div>
        <label className="field-hint">
          <input
            type="checkbox"
            checked={withoutGuard}
            onChange={(e) => setWithoutGuard(e.target.checked)}
          />{' '}
          Go on without this limit
        </label>
        {error && (
          <Notice variant="error" onDismiss={() => setError(null)}>
            {error}
          </Notice>
        )}
      </div>
      <div className="modal-footer">
        <button className="btn" onClick={onClose} disabled={busy}>
          Back
        </button>
        <button className="btn btn-primary" onClick={submit} disabled={busy || waiting}>
          {waiting ? 'Checking run…' : busy ? 'Continuing…' : 'Continue run'}
        </button>
      </div>
    </Modal>
  );
}

/** What happened to a step so far. */
function recoveryState({
  previousStatus,
  affected,
}: RecoveryPlan['nodes'][number]): string {
  switch (previousStatus) {
    case null:
      return 'not started yet';
    case 'succeeded':
    case 'approved':
      return affected ? 'done, but it uses a step that failed' : 'done';
    case 'failed':
      return 'failed';
    case 'rejected':
      return 'declined';
    case 'cancelled':
      return 'stopped';
    default:
      return previousStatus;
  }
}

export function RecoveryDialog({
  runId,
  onRecovered,
  onClose,
}: {
  runId: string;
  onRecovered: (runId: string) => Promise<void>;
  onClose: () => void;
}): React.JSX.Element {
  const [plan, setPlan] = useState<RecoveryPlan | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [choices, setChoices] = useState<Record<string, RecoveryChoice>>({});
  const [requestId] = useState(() => crypto.randomUUID());
  useEffect(() => {
    let active = true;
    void getBackend()
      .previewRecovery(runId)
      .then((p) => {
        if (!active) return;
        setPlan(p);
        // What the button beside this dialog does, to change from there.
        setChoices(
          Object.fromEntries(
            p.nodes.map((node) => [
              node.nodeId,
              node.choices.includes('reuse') && !node.affected ? 'reuse' : 'replay',
            ]),
          ),
        );
      })
      .catch((e: unknown) => {
        if (active) setError(errorMessage(e));
      });
    return () => {
      active = false;
    };
  }, [runId]);
  const submit = (): void => {
    if (!plan || busy) return;
    setBusy(true);
    setError(null);
    void getBackend()
      .recoverRun(runId, choices, plan.fingerprint, requestId)
      .then(async (result) => {
        await onRecovered(result.runId);
        onClose();
      })
      .catch((e: unknown) => setError(errorMessage(e)))
      .finally(() => setBusy(false));
  };
  return (
    <Modal
      label="Go on with this run"
      onClose={onClose}
      onBackdrop={() => {
        if (!busy) onClose();
      }}
    >
      <h2 className="modal-title">Go on with this run</h2>
      <div className="modal-body">
        <p className="field-hint">
          A new run goes on with the same workflow and the same answers. Choose what each
          step does. A step that is done again repeats all it does, also what it sends or
          changes. A skipped step gives nothing to the steps after it.
        </p>
        {!plan && !error && <p>Loading the steps…</p>}
        {plan && (
          <div className="recovery-steps">
            {plan.nodes.map((node) => (
              <div className="field recovery-step" key={node.nodeId}>
                <label className="field-label" htmlFor={`recovery-${node.nodeId}`}>
                  {node.label}
                  <span className="field-hint"> {recoveryState(node)}</span>
                </label>
                <select
                  id={`recovery-${node.nodeId}`}
                  value={choices[node.nodeId] ?? ''}
                  onChange={(e) =>
                    setChoices({
                      ...choices,
                      [node.nodeId]: e.target.value as RecoveryChoice,
                    })
                  }
                >
                  {node.choices.map((choice) => (
                    <option key={choice} value={choice}>
                      {choice === 'reuse'
                        ? 'Keep its result'
                        : choice === 'replay'
                          ? node.previousStatus === null
                            ? 'Do it'
                            : 'Do it again'
                          : 'Skip it'}
                    </option>
                  ))}
                </select>
              </div>
            ))}
          </div>
        )}
        {error && (
          <Notice variant="error" onDismiss={() => setError(null)}>
            {error}
          </Notice>
        )}
      </div>
      <div className="modal-footer">
        <button className="btn" onClick={onClose} disabled={busy}>
          Cancel
        </button>
        <button
          className="btn btn-primary"
          disabled={
            busy || !plan || plan.nodes.some((n) => choices[n.nodeId] === undefined)
          }
          onClick={submit}
        >
          {busy ? 'Starting…' : 'Go on'}
        </button>
      </div>
    </Modal>
  );
}

export function SpendContinueDialog({
  waiting = false,
  nested = false,
  runId,
  pause,
  onContinued,
  onClose,
}: {
  waiting?: boolean;
  /** A step of another run started this one. */
  nested?: boolean;
  runId: string;
  pause: SpendPause;
  onContinued: () => Promise<void>;
  onClose: () => void;
}): React.JSX.Element {
  const [limit, setLimit] = useState(String(Math.max(0.01, pause.reportedUsd * 2)));
  const [withoutGuard, setWithoutGuard] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = (): void => {
    if (busy || waiting) return;
    setBusy(true);
    setError(null);
    void getBackend()
      .continueSpendRun(runId, pause.id, withoutGuard ? undefined : Number(limit))
      .then(async () => {
        await onContinued();
        onClose();
      })
      .catch((e: unknown) => setError(errorMessage(e)))
      .finally(() => setBusy(false));
  };
  return (
    <Modal
      label="Go on after the limit"
      onClose={onClose}
      onBackdrop={() => {
        if (!busy) onClose();
      }}
    >
      <h2 className="modal-title">Go on after the limit</h2>
      <div className="modal-body">
        <p className="field-hint">
          The AI steps reached an API value of USD {decimals(pause.reportedUsd, 4)}. This
          is an estimate of the AI and not the bill of your plan.
          {nested && ABOVE_GETS_MORE}
        </p>
        <div className="field">
          <label className="field-label" htmlFor="replacement-limit">
            New limit of the API value in USD
          </label>
          <input
            id="replacement-limit"
            type="number"
            step="any"
            disabled={withoutGuard}
            value={limit}
            onChange={(e) => setLimit(e.target.value)}
          />
        </div>
        <label className="field-hint">
          <input
            type="checkbox"
            checked={withoutGuard}
            onChange={(e) => setWithoutGuard(e.target.checked)}
          />{' '}
          Go on without this limit
        </label>
        {error && (
          <Notice variant="error" onDismiss={() => setError(null)}>
            {error}
          </Notice>
        )}
      </div>
      <div className="modal-footer">
        <button className="btn" onClick={onClose} disabled={busy}>
          Back
        </button>
        <button className="btn btn-primary" onClick={submit} disabled={busy || waiting}>
          {waiting ? 'Checking run…' : busy ? 'Continuing…' : 'Continue run'}
        </button>
      </div>
    </Modal>
  );
}
