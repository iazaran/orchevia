import { useCallback, useEffect, useMemo, useState } from 'react';
import { getBackend, mayEdit } from '../lib/backend';
import { knowsAis } from '../lib/compare-ais';
import { isOnce } from '../lib/do-once';
import { errorMessage } from '../lib/errors';
import {
  exampleName,
  askedAnother,
  openSteps,
  sameWork,
  stillOpen,
  verdictCounts,
  withText,
  type Change,
  type Example,
  type Trial,
  type TrialCase,
  type Verdict,
} from '../lib/examples';
import { isPractice } from '../lib/run-controls';
import { stepName } from '../lib/run-report';
import { formatRelative, formatTime } from '../lib/time';
import { formatUsd } from '../lib/usage';
import { useTrial } from '../lib/useTrial';
import type { StoredRun, StoredWorkflow, Workflow } from '../lib/workflow';
import { useAppStore } from '../store';
import { AisUnknown } from './AisUnknown';
import { AttemptEstimate } from './AttemptEstimate';
import { BesideN8n } from './BesideN8n';
import { CloseButton } from './CloseButton';
import { CompareAis } from './CompareAis';
import { confirmDialog } from './ConfirmDialog';
import { Icon, type IconName } from './Icon';
import { Modal } from './Modal';
import { Notice } from './Notice';
import { Switch } from './Switch';
import { useTouchLabel } from './TouchLabel';
import './Examples.css';

const FREE = { ask: false, read: false };
const ASK = { ask: true, read: false };
const READ = { ask: false, read: true };
/** Runs to choose from, when a workflow has few examples. */
const PAST_RUNS = 8;

const VERDICTS: Record<Verdict, { text: string; icon: IconName }> = {
  same: { text: 'Same', icon: 'checkCircle' },
  different: { text: 'Different', icon: 'eye' },
  broken: { text: 'Went wrong', icon: 'alert' },
  untested: { text: 'Not tested', icon: 'clock' },
};

const many = (count: number, one: string, more = `${one}s`): string =>
  `${String(count)} ${count === 1 ? one : more}`;

// -- What came out -------------------------------------------------------------

function VerdictBadge({
  verdict,
  count,
}: {
  verdict: Verdict;
  count?: number;
}): React.JSX.Element {
  const { text, icon } = VERDICTS[verdict];
  return (
    <span className="trial-verdict" data-verdict={verdict}>
      <Icon name={icon} size={13} />
      {count === undefined ? text : `${String(count)} ${text.toLowerCase()}`}
    </span>
  );
}

function ChangeLine({ change }: { change: Change }): React.JSX.Element {
  const { part, name, then, now } = change;
  const side = (which: 'then' | 'now', text: string | undefined): React.JSX.Element => (
    <div data-side={which}>
      <small>{which === 'then' ? 'Then' : 'Now'}</small>
      {text === undefined ? <em>Nothing</em> : <pre>{text}</pre>}
    </div>
  );
  return (
    <li>
      <strong>{name === '' ? 'The result' : name}</strong>
      {part === 'action' && then === undefined && ' (new)'}
      {part === 'action' && now === undefined && ' (does not happen any more)'}
      <div className="trial-pair">
        {side('then', then)}
        {side('now', now)}
      </div>
    </li>
  );
}

export function CaseView({
  one,
  workflow,
  busy = false,
  onAccept,
}: {
  one: TrialCase;
  workflow: Workflow;
  busy?: boolean;
  onAccept?: (() => void) | undefined;
}): React.JSX.Element {
  const { verdict, now } = one;
  // The comparison with n8n tells it for its own steps.
  const ofN8n = new Set(one.n8n?.steps.map(({ nodeId }) => nodeId));
  const untested = (now?.untested ?? []).filter(({ nodeId }) => !ofN8n.has(nodeId));
  const labels = (ids: string[]): string =>
    [...new Set(ids)]
      .map(
        (id) =>
          `“${stepName(
            id,
            workflow.nodes.find((n) => n.id === id),
          )}”`,
      )
      .join(', ');
  if (verdict === undefined)
    return (
      <li className="example-card">
        <div className="example-body" style={{ paddingTop: 10 }}>
          {one.name}: waiting…
        </div>
      </li>
    );
  return (
    <li>
      <details className="example-card trial-case" open={verdict === 'broken'}>
        <summary>
          <span className="example-name">{one.name}</span>
          <VerdictBadge verdict={verdict} />
        </summary>
        <div className="example-body">
          {(now?.problem ?? '') !== '' && (
            <Notice inline variant="error">
              {now?.problem}
            </Notice>
          )}
          {(one.broken ?? []).map((check) => (
            <Notice key={check} inline variant="error">
              It breaks your check “{check}”.
            </Notice>
          ))}
          {one.n8n !== undefined && <BesideN8n beside={one.n8n} />}
          {one.n8n === undefined && one.changes.length > 0 && (
            <ul className="trial-changes">
              {one.changes.map((change, at) => (
                <ChangeLine key={String(at)} change={change} />
              ))}
            </ul>
          )}
          {verdict === 'same' && one.n8n === undefined && (
            <p>It comes to the same result and does the same things.</p>
          )}
          {untested.length > 0 && (
            <ul className="preview-checklist">
              {untested.map((step, at) => (
                <li key={String(at)}>
                  <strong dir="auto">{step.step}</strong> was not tested. {step.why}
                </li>
              ))}
            </ul>
          )}
          {verdict !== 'same' && one.was !== undefined && one.was !== 'same' && (
            <p className="field-hint">
              {one.was === 'untested'
                ? 'The version before could not be tested either.'
                : 'It was not the same before this change either.'}
            </p>
          )}
          <p className="field-hint">
            {one.n8n === undefined && one.stored.length > 0 && (
              <>Answers of then: {labels(one.stored)}. </>
            )}
            {one.asked.length > 0 && <>Done anew: {labels(one.asked)}. </>}
            {one.costUsd > 0 && <>API value {formatUsd(one.costUsd)}. </>}
            {one.unknownCosts > 0 &&
              `The cost of ${many(one.unknownCosts, 'AI attempt')} is not known.`}
          </p>
          {verdict === 'different' && onAccept !== undefined && (
            <div className="example-actions">
              <button type="button" className="btn" disabled={busy} onClick={onAccept}>
                The new one is right
              </button>
            </div>
          )}
        </div>
      </details>
    </li>
  );
}

/** Who gets the texts when the AI is asked anew. */
function AskAnew({
  trial,
  count,
  busy,
  onAsk,
}: {
  trial: Trial;
  count: number;
  busy: boolean;
  onAsk: () => void;
}): React.JSX.Element {
  const aiMarks = useAppStore((s) => s.aiMarks);
  const profiles = useAppStore((s) => s.profiles);
  const asked = useMemo(() => {
    const { workflow } = trial;
    const ids = new Set(Object.values(openSteps(trial, ASK)).flat());
    return { ...workflow, nodes: workflow.nodes.filter(({ id }) => ids.has(id)) };
  }, [trial]);
  const label = useTouchLabel(asked);
  const who = (label?.touches ?? [])
    .filter(({ group }) => group === 'thinks')
    .flatMap(({ where }) => where);
  return (
    <div className="trial-more">
      <strong>
        {many(count, 'example')} {count === 1 ? 'needs' : 'need'} a new answer of an AI
      </strong>
      <p>
        {askedAnother(trial)
          ? 'The settings of the AI changed after your yes, so it needs a new one.'
          : 'The change asks the AI something else, so its answer of then does not count.'}{' '}
        The texts of {count === 1 ? 'this example go' : 'these examples go'} to{' '}
        <strong dir="auto">
          {who.length > 0 ? who.join(', ') : 'the AI of the step'}
        </strong>
        . It can read, and cannot send or change anything.
      </p>
      <p className="field-hint">For each example:</p>
      <AttemptEstimate workflow={asked} test />
      {knowsAis(aiMarks, profiles, asked.nodes) ? (
        <div>
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy}
            onClick={onAsk}
          >
            Ask the AI for {count === 1 ? 'it' : `these ${String(count)}`}
          </button>
        </div>
      ) : (
        <AisUnknown />
      )}
    </div>
  );
}

/** A test, while it runs and after. */
export function TrialView({
  trial,
  follow,
  onChanged,
}: {
  trial: Trial;
  follow: (trial: Trial) => void;
  /** An example is another one now. */
  onChanged?: () => void;
}): React.JSX.Element {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [accepted, setAccepted] = useState<ReadonlySet<string>>(new Set());
  const aiMarks = useAppStore((s) => s.aiMarks);
  const refreshProfiles = useAppStore((s) => s.refreshProfiles);
  const running = trial.state === 'running';
  const done = trial.cases.filter((one) => one.verdict !== undefined).length;
  const open = stillOpen(trial);
  const doing = (work: () => Promise<void>): void => {
    setBusy(true);
    setError(null);
    void work()
      .catch((err: unknown) => setError(errorMessage(err)))
      .finally(() => setBusy(false));
  };
  // The yes is about the steps that the person sees here. One that comes up only
  // after them is asked about on its own. It is also about the AIs with the
  // settings that are shown.
  const allow = (more: typeof ASK): void =>
    doing(async () =>
      follow(
        await getBackend().allowTrial(trial.id, {
          ...more,
          steps: openSteps(trial, more),
          ...(more.ask && aiMarks !== null && { ais: aiMarks }),
        }),
      ),
    );
  const isAnother = askedAnother(trial);
  useEffect(() => {
    // Now the window shows the AI as it is.
    if (isAnother) void refreshProfiles();
  }, [isAnother, refreshProfiles]);
  const readAnew = new Set(Object.values(openSteps(trial, READ)).flat());
  const toRead = trial.workflow.nodes
    .filter(({ id }) => readAnew.has(id))
    .map((node) => `“${stepName(node.id, node)}”`)
    .join(', ');
  const counts = verdictCounts(trial);
  return (
    <section className="trial" aria-label="Result of the test">
      <div role="status">
        {running ? (
          <p>
            Testing… {String(done)} of {String(trial.cases.length)}
          </p>
        ) : (
          <ul className="trial-counts">
            {counts.map(({ verdict, count }) => (
              <li key={verdict}>
                <VerdictBadge verdict={verdict} count={count} />
              </li>
            ))}
            {trial.state === 'stopped' && <li className="field-hint">Stopped early</li>}
          </ul>
        )}
      </div>
      {running && (
        <div>
          <button
            type="button"
            className="btn"
            disabled={busy}
            onClick={() =>
              doing(async () => {
                const stopped = await getBackend().stopTrial(trial.id);
                if (stopped !== null) follow(stopped);
              })
            }
          >
            Stop
          </button>
        </div>
      )}
      {error !== null && (
        <Notice inline variant="error" onDismiss={() => setError(null)}>
          {error}
        </Notice>
      )}
      <ul className="examples-list">
        {trial.cases.map((one) => (
          <CaseView
            key={one.exampleId}
            one={one}
            workflow={trial.workflow}
            busy={busy}
            onAccept={
              !running && mayEdit() && !accepted.has(one.exampleId)
                ? () =>
                    doing(async () => {
                      await getBackend().acceptCase(trial.id, one.exampleId);
                      setAccepted((old) => new Set([...old, one.exampleId]));
                      onChanged?.();
                    })
                : undefined
            }
          />
        ))}
      </ul>
      {!running && mayEdit() && open.ask > 0 && (
        <AskAnew trial={trial} count={open.ask} busy={busy} onAsk={() => allow(ASK)} />
      )}
      {!running && mayEdit() && open.read > 0 && (
        <div className="trial-more">
          <strong>
            {open.read === 1
              ? '1 example reads something else now'
              : `${String(open.read)} examples read something else now`}
          </strong>
          <p>
            Orchevia can open the pages, files and apps of these steps anew:{' '}
            <strong dir="auto">{toRead}</strong>. It only reads there.
          </p>
          <div>
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={() => allow(READ)}
            >
              Read them now
            </button>
          </div>
        </div>
      )}
    </section>
  );
}

// -- Testing -------------------------------------------------------------------

/** The newest kept version that does something else. */
async function versionBefore(workflow: Workflow): Promise<Workflow | null> {
  const backend = getBackend();
  const versions = await backend.listWorkflowVersions(workflow.id).catch(() => []);
  for (const { id } of versions.slice(0, 5)) {
    const found = await backend.getWorkflowVersion(workflow.id, id).catch(() => null);
    if (found !== null && !sameWork(found.definition, workflow)) return found.definition;
  }
  return null;
}

/** Test a proposed change before the person takes it. Shows nothing for a
 * workflow without examples. */
export function ProposalTest({
  proposed,
  current,
}: {
  proposed: Workflow;
  current: Workflow;
}): React.JSX.Element | null {
  const [count, setCount] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const { trial, follow } = useTrial();
  useEffect(() => {
    let alive = true;
    void getBackend()
      .listExamples(current.id)
      .then((list) => {
        if (alive) setCount(list.filter((one) => one.enabled).length);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [current.id]);
  if (count === 0 || !mayEdit()) return null;
  const stale = trial !== null && !sameWork(trial.workflow, proposed);
  return (
    <section className="preview-section trial" aria-label="Test it on your examples">
      <strong>Try it on past work first</strong>
      <p>
        Orchevia goes through your {many(count, 'example')} with the changed workflow and
        shows what comes out differently. Nothing is sent or changed.
      </p>
      {error !== null && (
        <Notice inline variant="error">
          {error}
        </Notice>
      )}
      {trial !== null && !stale && <TrialView trial={trial} follow={follow} />}
      {stale && <p className="field-hint">The draft changed after this test.</p>}
      {trial?.state !== 'running' && (
        <div>
          <button
            type="button"
            className="btn"
            onClick={() => {
              setError(null);
              // The draft can have an id of its own.
              void getBackend()
                .startTrial({ ...proposed, id: current.id }, current, [], FREE)
                .then(follow)
                .catch((err: unknown) => setError(errorMessage(err)));
            }}
          >
            {trial === null ? `Test it on ${many(count, 'example')}` : 'Test it again'}
          </button>
        </div>
      )}
    </section>
  );
}

// -- The examples ----------------------------------------------------------------

function ExampleCard({
  example,
  onSaved,
  onError,
}: {
  example: Example;
  onSaved: () => void;
  onError: (error: unknown) => void;
}): React.JSX.Element {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(example);
  const [seen, setSeen] = useState(example);
  if (seen !== example) {
    setSeen(example);
    setDraft(example);
  }
  const [busy, setBusy] = useState(false);
  const { id, name, inputs, enabled } = example;
  const edited = JSON.stringify(draft) !== JSON.stringify(example);
  const save = (next: Example): void => {
    setBusy(true);
    void getBackend()
      .saveExample(next)
      .then(onSaved)
      .catch(onError)
      .finally(() => setBusy(false));
  };
  const right = (change: Partial<Example['expected']>): void =>
    setDraft({ ...draft, expected: { ...draft.expected, ...change } });
  const values = Object.entries(inputs).filter(([, value]) => value !== '');
  return (
    <li className="example-card" data-off={!enabled}>
      <div className="example-row">
        <button
          type="button"
          className="example-open"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          <span className="example-name">{name}</span>
          <small className="field-hint" title={formatTime(example.at)}>
            From {formatRelative(example.at)}
            {!enabled && ' · not used'}
          </small>
        </button>
        {mayEdit() && (
          <Switch
            checked={enabled}
            busy={busy}
            label={`Test on “${name}”`}
            onChange={(next) => save({ ...example, enabled: next })}
          />
        )}
      </div>
      {open && (
        <fieldset
          className="example-body"
          disabled={!mayEdit() || busy}
          style={{ border: 0, margin: 0, minWidth: 0 }}
        >
          <label>
            Name
            <input
              value={draft.name}
              onChange={(e) => setDraft({ ...draft, name: e.target.value })}
            />
          </label>
          {values.length > 0 && (
            <div>
              <strong>It started with</strong>
              <dl className="example-values">
                {values.map(([key, value]) => (
                  <div key={key}>
                    <dt dir="auto">{key}</dt>
                    <dd dir="auto">{value}</dd>
                  </div>
                ))}
              </dl>
            </div>
          )}
          <label>
            The right result
            <textarea
              rows={4}
              value={draft.expected.text}
              onChange={(e) => right({ text: e.target.value })}
            />
          </label>
          {draft.expected.actions.map((act, at) => (
            <label key={String(at)}>
              {act.what}
              <textarea
                rows={3}
                value={act.text}
                onChange={(e) =>
                  right({
                    // A run often ends with the words that it sent.
                    ...(draft.expected.text === act.text && { text: e.target.value }),
                    actions: draft.expected.actions.map((one, i) =>
                      i === at ? withText(one, e.target.value) : one,
                    ),
                  })
                }
              />
            </label>
          ))}
          <label>
            Your note
            <input
              value={draft.note ?? ''}
              placeholder="Why this one matters"
              onChange={(e) => setDraft({ ...draft, note: e.target.value })}
            />
          </label>
          <label className="example-check">
            <input
              type="checkbox"
              checked={draft.invented === true}
              onChange={(e) => setDraft({ ...draft, invented: e.target.checked })}
            />
            <span>All values are made up, so I may share it</span>
          </label>
          {mayEdit() && (
            <div className="example-actions">
              <button
                type="button"
                className="btn btn-primary"
                disabled={!edited || busy}
                onClick={() => save(draft)}
              >
                Save
              </button>
              <button
                type="button"
                className="btn btn-ghost danger-hover"
                onClick={() => {
                  void confirmDialog({
                    title: 'Delete this example?',
                    message: `Changes are not tested on “${name}” any more. Its run stays.`,
                    confirmLabel: 'Delete',
                    danger: true,
                  }).then(async (yes) => {
                    if (!yes) return;
                    try {
                      await getBackend().deleteExample(id);
                      onSaved();
                    } catch (err) {
                      onError(err);
                    }
                  });
                }}
              >
                Delete
              </button>
            </div>
          )}
        </fieldset>
      )}
    </li>
  );
}

const runName = (workflow: Workflow, run: StoredRun): string =>
  exampleName(workflow, run.inputs ?? {}) ?? formatTime(run.startedAt);

/** Finished runs that can become examples. */
function PastRuns({
  workflow,
  examples,
  onKept,
  onError,
}: {
  workflow: Workflow;
  examples: readonly Example[];
  onKept: () => void;
  onError: (error: unknown) => void;
}): React.JSX.Element | null {
  const workflowId = workflow.id;
  const [runs, setRuns] = useState<StoredRun[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    void getBackend()
      .searchRuns({ text: '', status: 'succeeded', workflowId, limit: 40 })
      .then((found) => {
        if (alive) setRuns(found.filter((run) => !isPractice(run)));
      })
      .catch(() => {
        if (alive) setRuns([]);
      });
    return () => {
      alive = false;
    };
  }, [workflowId]);
  const kept = new Set(examples.map((one) => one.runId));
  const left = (runs ?? []).filter((run) => !kept.has(run.id)).slice(0, PAST_RUNS);
  if (runs === null) return null;
  if (left.length === 0)
    return examples.length > 0 ? null : (
      <p className="field-hint">
        This workflow has no finished run yet. Run it once, and its run appears here.
      </p>
    );
  return (
    <details className="examples-section" open={examples.length === 0}>
      <summary>Add past runs</summary>
      <p className="field-hint">
        Choose runs that went well. Three to ten different ones are a good start.
      </p>
      <ul className="examples-list">
        {left.map((run) => (
          <li key={run.id} className="example-card">
            <div className="example-row" style={{ paddingInlineStart: 10 }}>
              <span className="example-open" style={{ cursor: 'auto' }}>
                <span dir="auto" className="example-name">
                  {runName(workflow, run)}
                </span>
                <small className="field-hint">{formatRelative(run.startedAt)}</small>
              </span>
              <button
                type="button"
                className="btn btn-inline"
                disabled={busy !== null}
                aria-label={`Keep “${runName(workflow, run)}” as an example`}
                onClick={() => {
                  setBusy(run.id);
                  void getBackend()
                    .keepExample(run.id)
                    .then(onKept)
                    .catch(onError)
                    .finally(() => setBusy(null));
                }}
              >
                {busy === run.id ? 'Keeping…' : 'Keep'}
              </button>
            </div>
          </li>
        ))}
      </ul>
    </details>
  );
}

/** The examples of the open workflow, in place of the step settings or in a
 * window over another page. */
export function ExamplesPanel({
  workflow,
  asWindow = false,
  warning,
  onSettled,
  onUse,
  onShare,
  onClose,
}: {
  workflow: StoredWorkflow;
  asWindow?: boolean;
  /** The quiet test that found something after the last change. */
  warning: Trial | null;
  /** The person looked at the warning. */
  onSettled: () => void;
  /** Put a changed workflow into the editor. Says whether it is saved. */
  onUse: (workflow: Workflow) => Promise<boolean>;
  /** Make a file of the workflow and its examples for somebody else. */
  onShare?: () => void;
  onClose: () => void;
}): React.JSX.Element {
  const { id, definition } = workflow;
  const [comparing, setComparing] = useState(false);
  const [examples, setExamples] = useState<Example[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const { trial, follow } = useTrial();
  const shown = trial ?? warning;
  const fail = useCallback((err: unknown) => setError(errorMessage(err)), []);
  const load = useCallback(() => {
    void getBackend()
      .listExamples(id)
      .then((list) => {
        setExamples(list);
        setError(null);
      })
      .catch(fail);
  }, [id, fail]);
  useEffect(load, [load]);
  const on = (examples ?? []).filter((one) => one.enabled).map(({ id }) => id);
  const used = on.length;
  const test = async (): Promise<void> => {
    setStarting(true);
    setError(null);
    try {
      const before = await versionBefore(definition);
      follow(await getBackend().startTrial(definition, before, [], FREE));
    } catch (err) {
      fail(err);
    }
    setStarting(false);
  };
  const stale = shown !== null && !sameWork(shown.workflow, definition);
  const content = (
    <>
      <p className="field-hint">
        Keep past work as examples. After each change, Orchevia tries the workflow on them
        and shows what comes out differently. Nothing is sent or changed.
      </p>
      {error !== null && (
        <Notice inline variant="error" onDismiss={() => setError(null)}>
          {error}
        </Notice>
      )}
      {mayEdit() && used > 0 && (
        <div className="example-actions">
          <button
            type="button"
            className="btn btn-primary"
            disabled={starting || shown?.state === 'running'}
            onClick={() => void test()}
          >
            {starting ? 'Starting…' : `Test on ${many(used, 'example')}`}
          </button>
          {definition.nodes.some((node) => node.type === 'agent') && (
            <button type="button" className="btn" onClick={() => setComparing(true)}>
              Compare AIs
            </button>
          )}
        </div>
      )}
      {shown !== null && (
        <div className="examples-section">
          <h3>{trial === null ? 'After your last change' : 'This test'}</h3>
          {stale && (
            <p className="field-hint">You changed the workflow after this test.</p>
          )}
          <TrialView
            trial={shown}
            follow={follow}
            onChanged={() => {
              load();
              onSettled();
            }}
          />
        </div>
      )}
      {examples === null ? (
        error === null && (
          <p className="field-hint" role="status">
            Loading the examples…
          </p>
        )
      ) : (
        <>
          {examples.length > 0 && (
            <div className="examples-section">
              <h3>Your examples ({examples.length})</h3>
              <ul className="examples-list">
                {examples.map((one) => (
                  <ExampleCard key={one.id} example={one} onSaved={load} onError={fail} />
                ))}
              </ul>
            </div>
          )}
          {mayEdit() && (
            <PastRuns
              workflow={definition}
              examples={examples}
              onKept={load}
              onError={fail}
            />
          )}
          {mayEdit() && onShare !== undefined && (
            <div className="examples-section">
              <h3>For somebody else</h3>
              <p className="field-hint">
                One file with made-up examples shows what the workflow does and that it
                works.
              </p>
              <button type="button" className="btn" onClick={onShare}>
                Share with examples
              </button>
            </div>
          )}
        </>
      )}
      {comparing && (
        <CompareAis
          workflow={definition}
          examples={on}
          onUse={onUse}
          onClose={() => setComparing(false)}
        />
      )}
    </>
  );
  if (asWindow)
    return (
      <Modal
        label={`Examples and tests · ${definition.name}`}
        maxWidth={720}
        className="examples-window"
        onClose={onClose}
        onBackdrop={onClose}
      >
        <h2 className="modal-title">
          Examples and tests · <bdi>{definition.name}</bdi>
        </h2>
        <div className="modal-body examples-panel">{content}</div>
      </Modal>
    );
  return (
    <aside className="inspector examples-panel" aria-label="Examples and tests">
      <div className="history-head">
        <h2>Examples and tests</h2>
        <CloseButton variant="ghost" label="Close examples and tests" onClose={onClose} />
      </div>
      {content}
    </aside>
  );
}

/** Keep a finished run, so that later changes are tested on it. */
export function KeepExampleButton({
  run,
  onMessage,
}: {
  run: StoredRun;
  onMessage: (text: string, variant?: 'info' | 'error') => void;
}): React.JSX.Element | null {
  const [busy, setBusy] = useState(false);
  const known = useAppStore((s) => s.workflows.some((w) => w.id === run.workflowId));
  if (
    !known ||
    (run.status !== 'succeeded' && run.status !== 'failed') ||
    isPractice(run) ||
    isOnce(run)
  )
    return null;
  return (
    <button
      className="btn btn-ghost"
      disabled={busy}
      title="Later changes of this workflow are tested on it"
      onClick={() => {
        setBusy(true);
        void getBackend()
          .keepExample(run.id)
          .then(({ name }) =>
            onMessage(
              `“${name}” is an example now. Orchevia tries later changes of this workflow on it.`,
            ),
          )
          .catch((err: unknown) => onMessage(errorMessage(err), 'error'))
          .finally(() => setBusy(false));
      }}
    >
      Keep as an example
    </button>
  );
}
