// The page of one assistant: its jobs, what waits, what it did and what it knows.
import { useState } from 'react';
import {
  JOB_STATES,
  jobSource,
  knowledgeText,
  SOURCE_WORDS,
  type AssistantJob,
  type AssistantKind,
  type Assistants,
  type AssistantView,
  type AssistantWaiting,
  type Business,
  type JobState,
  type JobTable,
  type JobView,
} from '../lib/assistants';
import { getBackend, mayEdit, mayRun } from '../lib/backend';
import { errorMessage } from '../lib/errors';
import { showStarted } from '../lib/go-on';
import { statusWords } from '../lib/run-status';
import { startAsSeen } from '../lib/start-run';
import { startIntent } from '../lib/template-start';
import { formatRelative, formatTime } from '../lib/time';
import { useAppStore } from '../store';
import { HelpMark } from './HelpMark';
import { KnowledgeWindow } from './AssistantKnowledge';
import { AssistantTableWindow } from './AssistantTable';
import { AssistantTaskWindow } from './AssistantTask';
import { ExamplesPanel } from './Examples';
import { MenuButton, type MenuItem } from './Menu';
import { Modal } from './Modal';
import { Notice } from './Notice';
import { StartRunDialog } from './RunControls';

const PILL: Record<JobState, string> = {
  needsYou: 'status-paused',
  repeats: 'status-succeeded',
  besideYou: 'status-running',
  paused: 'status-paused',
  notStarted: 'status-cancelled',
};

function waitingText({ kind, count, name }: AssistantWaiting): string {
  if (kind === 'run') return `“${name}” asks you something.`;
  if (kind === 'alongside')
    return `“${name}”: ${String(count)} suggestion${count === 1 ? '' : 's'} to compare with what you did.`;
  return count === 1
    ? `“${name}”: 1 entry is not clear.`
    : `“${name}”: ${String(count)} entries are not clear.`;
}

function JobCard({
  job,
  view,
  onTable,
  onOpen,
}: {
  job: AssistantJob;
  view: JobView;
  onTable: (table: JobTable) => void;
  /** Open a window of its workflow over this page. */
  onOpen: (window: 'run' | 'examples') => void;
}): React.JSX.Element {
  const template = useAppStore((s) =>
    s.builtinTemplates.find((one) => one.id === job.template),
  );
  const stored = useAppStore((s) =>
    s.workflows.find((one) => one.id === view.workflowId),
  );
  const observation = useAppStore((s) =>
    s.observations.find((one) => one.observation.workflowId === view.workflowId),
  );
  const app = useAppStore.getState();
  const id = `job-${job.id}`;
  const start = template?.start;
  const source = template === undefined ? 'person' : jobSource(template);
  const { state, automation, next, tables } = view;
  const examples: MenuItem = {
    id: 'examples',
    label: 'Try it with made-up examples',
    disabled: stored === undefined,
    onSelect: () => onOpen('examples'),
  };
  const repeat: MenuItem[] =
    mayEdit() && automation === undefined && start !== undefined
      ? [
          {
            id: 'repeat',
            label: 'Let it repeat',
            disabled: stored === undefined,
            onSelect: () => {
              if (stored === undefined) return;
              app.setPendingAutomation(startIntent(start, stored.definition, ''));
              app.setView('automations');
            },
          },
        ]
      : [];
  // What a job still needs is its next step, and looks like it. The form that
  // lets it repeat asks for the mailbox or the folder.
  const waitsFor =
    state === 'notStarted' && (source === 'mail' || source === 'folder')
      ? repeat[0]
      : undefined;
  const ready =
    state === 'notStarted' &&
    start?.by === 'time' &&
    tables.every(({ path }) => path !== '');
  // The two that come next for a job in this state stand in front.
  const actions: MenuItem[] = [
    ...(ready ? repeat : []),
    ...(mayEdit() && state === 'notStarted' ? [examples] : []),
    ...(state === 'besideYou' && observation !== undefined
      ? [
          {
            id: 'compare',
            label: 'Compare',
            onSelect: () =>
              app.setAlongside({ kind: 'see', id: observation.observation.id }),
          },
        ]
      : []),
    ...(mayRun()
      ? [
          {
            id: 'run',
            label: 'Do it now',
            disabled: stored === undefined,
            onSelect: () => onOpen('run'),
          },
        ]
      : []),
    ...(automation !== undefined
      ? [
          {
            id: 'automations',
            label: 'Open Automations',
            onSelect: () => app.setView('automations'),
          },
        ]
      : []),
    ...(mayEdit() && state !== 'notStarted' ? [examples] : []),
    ...(mayEdit() && view.asksAi && state !== 'besideYou' && state !== 'repeats'
      ? [
          {
            id: 'alongside',
            label: 'Work alongside me',
            onSelect: () =>
              app.setAlongside({
                kind: 'begin',
                workflowId: view.workflowId,
                ...(start?.by === 'event' && { watcher: { kind: start.kind } }),
              }),
          },
        ]
      : []),
    ...(ready || waitsFor !== undefined ? [] : repeat),
    {
      id: 'workflow',
      label: 'Open the workflow',
      onSelect: () => {
        app.selectWorkflow(view.workflowId);
        app.setView('workflows');
      },
    },
  ];
  const shownActions = actions.length > 3 ? (ready ? 3 : 2) : actions.length;
  return (
    <li className="assistant-job">
      <div className="assistant-card-head">
        <h3 id={id}>
          <bdi>{view.name}</bdi>
        </h3>
        <span className={`status-pill ${PILL[state]}`}>{JOB_STATES[state]}</span>
      </div>
      <p>
        {job.about} {SOURCE_WORDS[source]} {!view.asksAi && 'Works without an AI.'}
      </p>
      {automation !== undefined && (
        <p className="field-hint">
          Starts with “<bdi>{automation}</bdi>”
          {next !== undefined && (
            <>
              , next <time dateTime={next}>{formatTime(next)}</time>
            </>
          )}
          .
        </p>
      )}
      {view.knowsLess && (
        <p className="field-hint">
          This workflow was changed and no longer reads what the assistant knows.
        </p>
      )}
      {waitsFor !== undefined && (
        <div className="assistant-table">
          <span>
            {source === 'mail'
              ? 'Your mailbox: not connected yet'
              : 'The folder: not chosen yet'}
          </span>
          <button
            type="button"
            className="btn btn-primary"
            aria-label={`${source === 'mail' ? 'Connect mailbox' : 'Choose the folder'}: ${view.name}`}
            disabled={waitsFor.disabled}
            onClick={waitsFor.onSelect}
          >
            {source === 'mail' ? 'Connect mailbox' : 'Choose the folder'}
          </button>
        </div>
      )}
      {tables.map((table) => (
        <div key={table.input} className="assistant-table">
          <span>
            {table.label}:{' '}
            {table.path === '' ? 'not chosen yet' : <bdi>{table.path}</bdi>}
          </span>
          {mayEdit() && (
            <button
              type="button"
              className={`btn ${table.path === '' ? 'btn-primary' : ''}`.trim()}
              aria-label={`${table.path === '' ? 'Choose' : 'Change'} ${table.label}: ${view.name}`}
              onClick={() => onTable(table)}
            >
              {table.path === '' ? 'Choose' : 'Change'}
            </button>
          )}
        </div>
      ))}
      <div className="assistant-buttons" role="group" aria-labelledby={id}>
        {actions.slice(0, shownActions).map((action) => (
          <button
            key={action.id}
            type="button"
            className={`btn ${action.id === 'repeat' ? 'btn-primary' : ''}`.trim()}
            disabled={action.disabled}
            onClick={action.onSelect}
          >
            {action.label}
          </button>
        ))}
        {actions.length > shownActions && (
          <MenuButton
            label={`More for ${job.name}`}
            items={actions.slice(shownActions)}
            className="btn btn-ghost assistant-more"
          >
            More
          </MenuButton>
        )}
      </div>
    </li>
  );
}

/** Removing it leaves its workflows, or takes them along. */
function RemoveWindow({
  kind,
  jobs,
  onRemoved,
  onClose,
}: {
  kind: AssistantKind;
  jobs: readonly JobView[];
  onRemoved: (all: Assistants) => void;
  onClose: () => void;
}): React.JSX.Element {
  const [keep, setKeep] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const names = jobs.map(({ name }) => `“${name}”`).join(', ');
  return (
    <Modal
      label={`Remove ${kind.name}`}
      maxWidth={560}
      className="assistant-window"
      onClose={onClose}
    >
      <h2 className="modal-title">Remove {kind.name}</h2>
      <div className="modal-body assistant-form">
        <p>
          What it knows about your business stays for your other assistants. What only
          this one knows is removed.
        </p>
        <fieldset className="assistant-choices">
          <legend className="field-label">What happens to its workflows?</legend>
          <label className="check-row assistant-choice">
            <input
              type="radio"
              name="assistant-remove"
              checked={keep}
              onChange={() => setKeep(true)}
            />
            <span>
              <strong>Keep them</strong>
              <span className="field-hint">
                They go on with their automations. What the assistant knows today is
                written into them, so look at their inputs before you share one.
              </span>
            </span>
          </label>
          <label className="check-row assistant-choice">
            <input
              type="radio"
              name="assistant-remove"
              checked={!keep}
              onChange={() => setKeep(false)}
            />
            <span>
              <strong>Delete them too</strong>
              <span className="field-hint">
                {names === ''
                  ? 'It has none.'
                  : `${names}, with their runs and examples.`}{' '}
                Files that they wrote stay. This cannot be undone.
              </span>
            </span>
          </label>
        </fieldset>
      </div>
      <div className="modal-footer">
        {error !== null && (
          <Notice inline variant="error">
            {error}
          </Notice>
        )}
        <button type="button" className="btn" onClick={onClose}>
          Cancel
        </button>
        <button
          type="button"
          className={`btn ${keep ? 'btn-primary' : 'btn-danger'}`}
          disabled={busy}
          onClick={() => {
            setBusy(true);
            getBackend()
              .removeAssistant(kind.id, keep)
              .then(onRemoved)
              .catch((err: unknown) => {
                setError(errorMessage(err));
                setBusy(false);
              });
          }}
        >
          {keep ? 'Remove the assistant' : 'Remove it and delete its workflows'}
        </button>
      </div>
    </Modal>
  );
}

type Open =
  | { window: 'task' | 'knowledge' | 'remove' }
  | { window: 'run' | 'examples'; workflowId: string }
  | { window: 'table'; job: JobView; table: JobTable };

export function AssistantPage({
  kind,
  view,
  business,
  problem,
  onChanged,
  onReload,
  onAddJobs,
  onBack,
}: {
  kind: AssistantKind;
  view: AssistantView;
  business: Business;
  /** Why the page could not be read again. */
  problem: string | null;
  onChanged: (all: Assistants) => void;
  onReload: () => Promise<void>;
  onAddJobs: () => void;
  onBack: () => void;
}): React.JSX.Element {
  const [open, setOpen] = useState<Open | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const app = useAppStore.getState();
  const refreshWorkflows = useAppStore((s) => s.refreshWorkflows);
  const close = (): void => setOpen(null);
  const workflow = useAppStore((s) =>
    open?.window === 'run' || open?.window === 'examples'
      ? s.workflows.find(({ id }) => id === open.workflowId)
      : undefined,
  );
  const openJob = (window: 'run' | 'examples', workflowId: string): void => {
    // Its window saves and starts the workflow that is open.
    app.selectWorkflow(workflowId);
    setOpen({ window, workflowId });
  };
  const showRun = async (runId: string): Promise<void> => {
    close();
    await showStarted(runId);
    app.setView('runs');
  };
  const known = knowledgeText(business, view.extra);
  const starts = view.jobs.some(
    ({ automation, state }) => automation !== undefined || state === 'besideYou',
  );
  const fail = (err: unknown): void => setError(errorMessage(err));

  const pause = async (off: boolean): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      const { notes } = await getBackend().pauseAssistant(kind.id, off);
      app.pushUiNotice({
        content: [
          off
            ? `The jobs of ${kind.name} no longer start by themselves.`
            : `The jobs of ${kind.name} start by themselves again as before.`,
          ...notes,
        ].join(' '),
      });
      await Promise.all([
        onReload(),
        app.refreshAutomations(),
        app.refreshObservations(),
      ]);
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
    }
  };
  const show = ({ kind: what, id }: AssistantWaiting): void => {
    if (what === 'records') app.openRecords(id);
    else if (what === 'alongside') app.setAlongside({ kind: 'see', id });
    else app.openRunInRuns(id).catch(fail);
  };
  const showJob = (job: AssistantJob): void => {
    const there = view.jobs.find((one) => one.job === job.id);
    close();
    if (there === undefined) {
      onAddJobs();
      return;
    }
    openJob('run', there.workflowId);
  };
  const feedOf = (job: JobView): string | undefined => {
    const from = kind.jobs.find((one) => one.id === job.job)?.feeds?.job;
    return kind.jobs.find((one) => one.id === from)?.name;
  };

  return (
    <>
      <div className="topbar assistants-topbar">
        <button type="button" className="btn btn-ghost" onClick={onBack}>
          <span aria-hidden="true" className="assistant-back">
            ←
          </span>{' '}
          All assistants
        </button>
        <h1>{kind.name}</h1>
        <HelpMark />
        <div className="topbar-actions">
          {mayEdit() && (starts || view.paused) && (
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={() => void pause(!view.paused)}
            >
              {view.paused ? 'Go on with its jobs' : 'Pause all jobs'}
            </button>
          )}
          {mayRun() && (
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => setOpen({ window: 'task' })}
            >
              Give it a task
            </button>
          )}
        </div>
      </div>
      <div className="view assistants-view">
        {(error ?? problem) !== null && (
          <Notice inline variant="error">
            {error ?? problem}
          </Notice>
        )}
        <p className="assistants-lead">{kind.about}</p>

        {view.waiting.length > 0 && (
          <section aria-labelledby="assistant-waiting">
            <h2 id="assistant-waiting" className="section-title">
              Waits for you ({view.waiting.length})
            </h2>
            <ul className="assistant-lines">
              {view.waiting.map((one) => (
                <li key={`${one.kind} ${one.id}`}>
                  <span dir="auto">{waitingText(one)}</span>
                  <button
                    type="button"
                    className="btn"
                    aria-label={`Look: ${one.name}`}
                    onClick={() => show(one)}
                  >
                    Look
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}

        <section aria-labelledby="assistant-jobs">
          <div className="assistant-section-head">
            <h2 id="assistant-jobs" className="section-title">
              Its jobs
            </h2>
            {mayEdit() && view.jobs.length < kind.jobs.length && (
              <button type="button" className="btn" onClick={onAddJobs}>
                Add jobs
              </button>
            )}
          </div>
          {view.jobs.length === 0 && (
            <p>Its workflows are gone. Add a job to go on, or remove the assistant.</p>
          )}
          <ul className="assistant-job-list">
            {view.jobs.map((one) => {
              const job = kind.jobs.find(({ id }) => id === one.job);
              return job === undefined ? null : (
                <JobCard
                  key={one.workflowId}
                  job={job}
                  view={one}
                  onTable={(table) => setOpen({ window: 'table', job: one, table })}
                  onOpen={(window) => openJob(window, one.workflowId)}
                />
              );
            })}
          </ul>
        </section>

        <section aria-labelledby="assistant-did">
          <h2 id="assistant-did" className="section-title">
            What it did lately
          </h2>
          {view.runs.length === 0 ? (
            <p>Nothing yet. Try a job with made-up examples first.</p>
          ) : (
            <ul className="assistant-lines">
              {view.runs.map((run) => (
                <li key={run.runId}>
                  <span>
                    <bdi>{run.name}</bdi>: {statusWords(run.status)},{' '}
                    <time dateTime={run.at} title={formatTime(run.at)}>
                      {formatRelative(run.at)}
                    </time>
                  </span>
                  <button
                    type="button"
                    className="btn"
                    aria-label={`Open the run of ${run.name}, ${formatTime(run.at)}`}
                    onClick={() => void app.openRunInRuns(run.runId).catch(fail)}
                  >
                    Open
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section aria-labelledby="assistant-knows">
          <div className="assistant-section-head">
            <h2 id="assistant-knows" className="section-title">
              What it knows
            </h2>
            {mayEdit() && (
              <button
                type="button"
                className="btn"
                onClick={() => setOpen({ window: 'knowledge' })}
              >
                Change what it knows
              </button>
            )}
          </div>
          <p className="assistant-known" dir="auto">
            {known === '' ? 'Nothing yet. A draft then says what is missing.' : known}
          </p>
          {business.folder !== '' && (
            <p className="field-hint">
              Documents: <bdi>{business.folder}</bdi>
            </p>
          )}
        </section>

        <section aria-labelledby="assistant-never">
          <h2 id="assistant-never" className="section-title">
            What it never does
          </h2>
          <ul className="assistant-never">
            <li>It sends nothing by itself. You read the drafts and send them.</li>
            {kind.never.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </section>

        {mayEdit() && (
          <button
            type="button"
            className="btn btn-danger assistant-remove"
            onClick={() => setOpen({ window: 'remove' })}
          >
            Remove it
          </button>
        )}
      </div>

      {open?.window === 'task' && (
        <AssistantTaskWindow
          kind={kind}
          view={view}
          business={business}
          onJob={showJob}
          onStarted={(runId) => void showRun(runId)}
          onClose={close}
        />
      )}
      {open?.window === 'run' && workflow !== undefined && (
        <StartRunDialog
          key={workflow.id}
          workflow={workflow.definition}
          onStart={async (inputs, options) =>
            showRun(await startAsSeen(workflow, inputs, options))
          }
          onClose={close}
          onShowNode={(nodeId) => {
            app.selectNode(nodeId);
            app.setView('workflows');
          }}
        />
      )}
      {open?.window === 'examples' && workflow !== undefined && (
        <ExamplesPanel
          key={workflow.id}
          asWindow
          workflow={workflow}
          warning={null}
          onSettled={() => undefined}
          onUse={async (changed) =>
            (await app.saveActiveWorkflow(changed, undefined, 'examples')) !== undefined
          }
          onClose={close}
        />
      )}
      {open?.window === 'knowledge' && (
        <KnowledgeWindow
          kind={kind}
          business={business}
          extra={view.extra}
          onClose={close}
          onSave={async (next, extra) => {
            onChanged(await getBackend().saveBusinessKnowledge(next, kind.id, extra));
            close();
          }}
        />
      )}
      {open?.window === 'table' && (
        <AssistantTableWindow
          job={open.job.name}
          workflowId={open.job.workflowId}
          table={open.table}
          feedName={feedOf(open.job)}
          onClose={close}
          onSaved={(all) => {
            onChanged(all);
            close();
            void refreshWorkflows();
          }}
        />
      )}
      {open?.window === 'remove' && (
        <RemoveWindow
          kind={kind}
          jobs={view.jobs}
          onClose={close}
          onRemoved={(all) => {
            close();
            onBack();
            onChanged(all);
            void refreshWorkflows();
            void app.refreshAutomations();
          }}
        />
      )}
    </>
  );
}
