import { useEffect, useMemo, useState } from 'react';
import { Modal } from './Modal';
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
  adapterCapabilities,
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
  inputChoiceProblem,
  isMotif,
  issueNodeLabel,
  validateWorkflowLimits,
  type ValidationIssue,
  type Workflow,
  type WorkflowLimits,
} from '../lib/workflow';
import { Icon, type IconName } from './Icon';
import { useAppStore } from '../store';
import { JsonEditor } from './JsonEditor';
import { WorkflowInputFields } from './WorkflowInputFields';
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
    hint: 'Real data and real AI. Nothing is sent or changed.',
    title: 'Rehearse',
    start: 'Start rehearsal',
  },
  {
    id: 'dry',
    icon: 'flask',
    label: 'Dry run',
    hint: 'Results you write yourself, to test the route.',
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
  onInputsChange,
  onStart,
  onClose,
  onShowNode,
}: {
  workflow: Workflow;
  initialMode?: StartMode;
  limited?: boolean;
  initialInputs?: Record<string, string>;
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
  // Paths the system picker returned, sent exactly as picked.
  const [picked, setPicked] = useState<Record<string, string>>({});
  const modes = MODES.filter(
    (item) => item.id !== 'rehearse' || (!limited && canRehearse(workflow)),
  );
  const [picksMode, setMode] = useState(initialMode);
  // Never a real run for somebody who asked for a rehearsal.
  const mode =
    modes.find((item) => item.id === picksMode) ??
    modes.find((item) => item.id === (picksMode === 'rehearse' ? 'dry' : 'real'));
  const dryRun = mode?.id === 'dry';
  const rehearsing = mode?.id === 'rehearse';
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
  const title = `${mode?.title ?? 'Start run'} · ${workflowName}`;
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
    setInputs((current) => {
      const next = { ...current, [name]: value };
      onInputsChange?.(next);
      return next;
    });
  };
  const submit = (): void => {
    if (busy) return;
    setBusy(true);
    setError(null);
    setSetupIssues([]);
    void (async () => {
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
      const values = cleanPathInputs(workflow, inputs, picked);
      for (const input of workflow.inputs ?? []) {
        if (input.required && !values[input.name]?.trim())
          throw new Error(`Input '${input.name}' is required.`);
        const choice = inputChoiceProblem(input, values[input.name] ?? '');
        if (choice !== null) throw new Error(choice);
      }
      let options: RunOptions;
      if (dryRun) {
        const value: unknown = JSON.parse(fixtures);
        if (typeof value !== 'object' || value === null || Array.isArray(value))
          throw new Error('Fixture document must be an object keyed by node id.');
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
      .catch((e: unknown) => setError(errorMessage(e)))
      .finally(() => setBusy(false));
  };
  const limitHint = (label: string, value: number | undefined): string =>
    value === undefined ? `${label}: no saved limit` : `${label}: saved ${String(value)}`;
  const fields = (
    <div className="modal-body">
      <div className="start-mode" role="group" aria-label="How to run it">
        {modes.map((item) => (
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
        ))}
      </div>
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
          Test conditions, loops, joins and retries with supplied results. No developer
          CLI or integration runs. Every reached effectful attempt needs its own fixture;
          missing fixtures fail. This tests your scenario, not the real tools.
          {nestedSteps(workflow).length > 0 &&
            ' A step that runs a workflow goes through that workflow as a dry run, where each step succeeds and each approval is given. Add a result for the step here to use that instead.'}
        </p>
      )}
      {(workflow.inputs ?? []).length > 0 && (
        <p className="field-hint start-run-intro">
          {dryRun ? 'Dry run inputs' : 'Run inputs'}
        </p>
      )}
      <WorkflowInputFields
        historyFor={motif ? workflow.id : undefined}
        fields={workflow.inputs ?? []}
        inputs={inputs}
        setInput={setInput}
        busy={busy}
        picked={picked}
        setPicked={setPicked}
      />
      {!dryRun && !motif && (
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
              cleanPathInputs(workflow, inputs, picked),
              memories,
              rehearsing,
            )}
          </span>
        </div>
      )}
      {dryRun ? (
        <div className="field">
          <label className="field-label" htmlFor="run-fixtures">
            Fixture results JSON
          </label>
          <JsonEditor
            id="run-fixtures"
            rows={10}
            value={fixtures}
            readOnly={busy}
            onChange={setFixtures}
          />
          <p className="field-hint">
            Each node has an ordered array for successive visits/attempts. Tool statuses:
            succeeded or failed. Approval statuses: approved, rejected or paused. Optional
            fields: stdout, stderr, exitCode, structured (for example severity or ticket
            fields).
          </p>
        </div>
      ) : (
        <details className="field start-run-limits">
          <summary className="field-label">
            Limits for this run (optional override)
          </summary>
          <p className="field-hint">
            Effective values come from the workflow's saved Usage limits. An override
            below replaces the saved value for this run only; blank inherits it. Only the
            Agent-attempt budget is enforced — tool and subagent allowances are advisory
            guidance for the CLI. Dry-run fixtures never measure real usage.
          </p>
          <div className="field">
            <label className="field-label" htmlFor="run-override-attempts">
              Agent attempts (enforced)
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
                  ? 'Inherit: none'
                  : `Inherit: ${String(saved.maxAgentAttempts)}`
              }
              title={limitHint('Saved attempt budget', saved.maxAgentAttempts)}
            />
          </div>
          <div className="field">
            <label className="field-label" htmlFor="run-override-tools">
              Tool calls (advisory)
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
                  ? 'Inherit: none'
                  : `Inherit: ${String(saved.maxToolCalls)}`
              }
              title={limitHint('Saved tool-call allowance', saved.maxToolCalls)}
            />
          </div>
          <div className="field">
            <label className="field-label" htmlFor="run-override-subagents">
              Nested subagents (advisory)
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
                  ? 'Inherit: none'
                  : `Inherit: ${String(saved.maxSubagents)}`
              }
              title={limitHint('Saved subagent allowance', saved.maxSubagents)}
            />
          </div>
          <div className="field">
            <label className="field-label" htmlFor="run-override-spend">
              Spend limit USD (CLI-estimated API value)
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
                  ? 'Inherit: none'
                  : `Inherit: ${String(saved.spendLimitUsd)}`
              }
              title={limitHint('Saved spend target', saved.spendLimitUsd)}
            />
            <p className="field-hint">
              Pauses future tool dispatch at the CLI-estimated API value. Missing cost
              reports cannot stop work; in-flight calls can overshoot. This is not a
              subscription charge, billing cap or quota meter.
            </p>
          </div>
          <label className="field-hint" style={{ display: 'block' }}>
            <input
              type="checkbox"
              checked={ignoreSaved}
              disabled={busy}
              onChange={(e) => setIgnoreSaved(e.target.checked)}
            />{' '}
            Run without saved limits (explicitly clears them for this run; overrides above
            still apply)
          </label>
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
                  {label !== null && <strong>{label}: </strong>}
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
      {!dryRun && !rehearsing && <TouchDetails workflow={workflow} />}
      {error && (
        <Notice inline variant="error" onDismiss={() => setError(null)}>
          {error}
        </Notice>
      )}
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
      <div className="modal-footer">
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
  const capabilities = [
    adapterCapabilities('claude'),
    adapterCapabilities('codex'),
    adapterCapabilities('direct'),
    adapterCapabilities('custom'),
  ];
  const fields = (
    <div className="modal-body">
      <p className="field-hint">
        Saved defaults for future runs of this workflow. Empty clears a limit back to
        ordinary execution. Every run snapshots the effective values at start, so later
        edits never change an existing run.
      </p>
      <div className="field">
        <label className="field-label" htmlFor="limits-attempts">
          Agent attempts per run (enforced)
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
          Total dispatched Agent attempts, counting retries and loop visits. Parallel
          siblings reserve capacity before dispatch. Exhaustion pauses the run durably;
          extend or cancel explicitly. Reused and simulated results are never charged.
        </p>
        <AttemptEstimate
          workflow={workflow}
          limit={attempts.trim() === '' ? undefined : Number(attempts)}
        />
      </div>
      <div className="field">
        <label className="field-label" htmlFor="limits-tools">
          Tool calls per run (advisory)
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
          Nested subagents per run (advisory)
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
          Tool and subagent allowances travel as guidance inside each Agent prompt and are
          observed where the CLI reports them. The CLI owns its tool loop, so these never
          hard-stop work the way the attempt budget does.
        </p>
      </div>
      <div className="field">
        <label className="field-label" htmlFor="limits-spend">
          Spend target USD (API-equivalent, not a subscription cap)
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
          CLI-estimated API value that pauses future dispatch. Missing reports cannot stop
          work and in-flight calls can overshoot. Never a subscription charge, billing cap
          or quota meter.
        </p>
      </div>
      <div className="field">
        <label className="field-label" htmlFor="limits-rounds">
          Feedback correction rounds per run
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
          How many times feedback you send during a run may correct its work and rerun the
          steps after it (1–5, 2 when empty). Past that, the run pauses before publishing
          so you decide.
        </p>
      </div>
      <details className="field">
        <summary className="field-label">Control coverage by provider</summary>
        <ul className="field-hint" style={{ margin: '8px 0', paddingLeft: 18 }}>
          {capabilities.map((caps) => (
            <li key={caps.adapter}>
              <strong>{caps.adapter}</strong>: attempts {caps.agentAttempts}; turns{' '}
              {caps.agentTurns}; tools {caps.toolCalls}; subagents {caps.subagents}; spend{' '}
              {caps.spendEstimate}. {caps.note}
            </li>
          ))}
        </ul>
      </details>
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
      label="Continue after usage pause"
      onClose={onClose}
      closeDisabled={busy}
      onBackdrop={() => {
        if (!busy) onClose();
      }}
    >
      <h2 className="modal-title">Continue after usage pause</h2>
      <div className="modal-body">
        <p className="field-hint">
          Agent attempt budget exhausted: {String(pause.consumedAttempts)} of{' '}
          {String(pause.limitAttempts)} attempts dispatched. Partial output is preserved;
          unfinished scope stays unfinished until the required work actually runs. This is
          an Orchevia attempt count, not a subscription balance.
          {nested && ABOVE_GETS_MORE}
        </p>
        <div className="field">
          <label className="field-label" htmlFor="usage-extension">
            New attempt budget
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
          Continue without the attempt guard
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
      label="Continue after spend pause"
      onClose={onClose}
      onBackdrop={() => {
        if (!busy) onClose();
      }}
    >
      <h2 className="modal-title">Continue after spend pause</h2>
      <div className="modal-body">
        <p className="field-hint">
          CLI-estimated API value: USD {pause.reportedUsd.toFixed(4)}. This is not your
          subscription bill or remaining quota. Estimates may be incomplete and concurrent
          calls can overshoot the threshold.
          {nested && ABOVE_GETS_MORE}
        </p>
        <div className="field">
          <label className="field-label" htmlFor="replacement-limit">
            New spend limit USD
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
          Continue without the spend guard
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
