import { useEffect, useState } from 'react';
import { profileOptionLabel, profilesForRole, roleLabel } from '../lib/agents';
import { getBackend } from '../lib/backend';
import { errorMessage } from '../lib/errors';
import {
  besideAuthor,
  countSentence,
  NEED_WORDS,
  type OpenedRoutine,
  type RoutineProof,
} from '../lib/routine';
import { templateRoleSteps } from '../lib/templates';
import type { StoredWorkflow, Workflow } from '../lib/workflow';
import { useAppStore } from '../store';
import { CaseView } from './Examples';
import { Modal } from './Modal';
import { Notice } from './Notice';
import { StartCheck } from './Preflight';
import { RoutineView, StepTests } from './RoutineView';

/** The workflow with this AI for each step that the file wants the role for. */
function withAi(
  added: Workflow,
  file: Workflow,
  role: string,
  profile: string,
): Workflow {
  const steps = new Set(
    file.nodes
      .filter((node) => node.type === 'agent' && node.config.agentRole === role)
      .map(({ id }) => id),
  );
  return {
    ...added,
    nodes: added.nodes.map((node) => {
      if (!steps.has(node.id) || node.type !== 'agent') return node;
      const config = { ...node.config, agentProfileId: profile };
      delete config.agentRole;
      return { ...node, config };
    }),
  };
}

/** The AI that all steps of a role have, or nothing. */
function aiOf(added: Workflow, file: Workflow, role: string): string {
  const ids = file.nodes
    .filter((node) => node.type === 'agent' && node.config.agentRole === role)
    .map(({ id }) => added.nodes.find((node) => node.id === id)?.config.agentProfileId);
  const first = ids[0]?.trim() ?? '';
  return ids.every((id) => id === first) ? first : '';
}

/** Try it on the made-up values of the file. Nothing of this computer is used. */
function TryIt({
  file,
  opened,
}: {
  file: string;
  opened: OpenedRoutine;
}): React.JSX.Element {
  const [proof, setProof] = useState<RoutineProof | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { examples, tests } = opened.routine;
  const beside = proof === null ? null : besideAuthor(proof.count, tests);
  const go = (): void => {
    setBusy(true);
    setError(null);
    getBackend()
      .tryRoutine(file)
      .then(setProof)
      .catch((err: unknown) => setError(errorMessage(err)))
      .finally(() => setBusy(false));
  };
  return (
    <section
      className="routine-step"
      aria-label="Try it on its examples"
      data-done={beside?.same === true}
    >
      <h4>1. Try it on its examples</h4>
      {examples.length === 0 ? (
        <p>The file has no example, so there is nothing to try it on.</p>
      ) : (
        <>
          <p>
            It works with the made-up values of the file. It asks no AI, opens no page,
            sends nothing and saves nothing.
          </p>
          <div className="routine-actions">
            <button
              type="button"
              className={proof === null ? 'btn btn-primary' : 'btn'}
              disabled={busy}
              onClick={go}
            >
              {busy ? 'Trying…' : proof === null ? 'Try it' : 'Try it again'}
            </button>
          </div>
        </>
      )}
      {error !== null && (
        <Notice inline variant="error">
          {error}
        </Notice>
      )}
      {proof !== null && beside !== null && (
        <>
          <Notice inline variant={beside.same ? 'info' : 'warn'}>
            <strong>{beside.text}</strong> {countSentence(proof.count)}
          </Notice>
          <ul className="examples-list">
            {proof.cases.map((one) => (
              <CaseView key={one.exampleId} one={one} workflow={opened.workflow} />
            ))}
          </ul>
          <StepTests steps={proof.steps} />
        </>
      )}
    </section>
  );
}

/** Choose what the workflow uses here, and see what is still open. */
function Connect({
  opened,
  added,
  onChange,
  onShowNode,
  onClose,
}: {
  opened: OpenedRoutine;
  added: StoredWorkflow;
  onChange: (workflow: Workflow) => Promise<unknown>;
  onShowNode: (nodeId: string) => void;
  onClose: () => void;
}): React.JSX.Element {
  const profiles = useAppStore((s) => s.profiles);
  const setView = useAppStore((s) => s.setView);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const file = opened.workflow;
  const now = added.definition;
  const roles = templateRoleSteps({ workflow: file });
  // The page of a step can be gone when the person changed the workflow.
  const others = opened.needs.filter(
    ({ kind, node }) => kind !== 'ai' && now.nodes.some(({ id }) => id === node),
  );
  const choose = (role: string, profile: string): void => {
    setSaving(true);
    setError(null);
    onChange(withAi(now, file, role, profile))
      .catch((err: unknown) => setError(errorMessage(err)))
      .finally(() => setSaving(false));
  };
  return (
    <>
      <p>It is one of your workflows now. Choose what it uses on this computer.</p>
      {roles.map(({ role, steps }, at) => {
        const selected = aiOf(now, file, role);
        return (
          <div key={role} className="routine-field">
            <label htmlFor={`routine-role-${String(at)}`} dir="auto">
              The AI for <strong>{roleLabel(role)}</strong>
              <small className="field-hint"> {steps.join(', ')}</small>
            </label>
            <select
              id={`routine-role-${String(at)}`}
              className="input"
              value={profiles.some(({ id }) => id === selected) ? selected : ''}
              disabled={saving || profiles.length === 0}
              onChange={(e) => choose(role, e.target.value)}
            >
              <option value="" disabled>
                Choose an AI…
              </option>
              {profilesForRole(profiles, role).map((profile) => (
                <option key={profile.id} value={profile.id}>
                  {profileOptionLabel(profile)}
                </option>
              ))}
            </select>
          </div>
        );
      })}
      {roles.length > 0 && profiles.length === 0 && (
        <p>
          There is no AI on this computer yet.{' '}
          <button
            type="button"
            className="btn btn-inline"
            onClick={() => {
              onClose();
              setView('agents');
            }}
          >
            Add an AI
          </button>
        </p>
      )}
      {others.length > 0 && (
        <ul className="routine-list">
          {others.map((need) => (
            <li key={`${need.kind} ${need.name}`} className="routine-stays">
              <span>
                {NEED_WORDS[need.kind]} <strong dir="auto">{need.name}</strong>
                <small className="field-hint" dir="auto">
                  {need.steps.join(', ')}
                </small>
              </span>
              <button
                type="button"
                className="btn"
                aria-label={`Show the step “${need.steps[0] ?? need.node}”`}
                onClick={() => onShowNode(need.node)}
              >
                Show the step
              </button>
            </li>
          ))}
        </ul>
      )}
      {error !== null && (
        <Notice inline variant="error">
          {error}
        </Notice>
      )}
      <StartCheck
        workflow={now}
        by={{ kind: 'person', inputs: {} }}
        onLeave={onClose}
        onShowNode={onShowNode}
      />
    </>
  );
}

/**
 * A workflow from somebody else. Opening the file only shows it. Trying it,
 * adding it and starting it are three steps of their own, and each can wait.
 */
export function OpenRoutine({
  file,
  added,
  onAdd,
  onChange,
  onRun,
  onRepeat,
  onShowNode,
  onClose,
}: {
  file: string;
  /** The workflow that was made of the file, once it is one of the person. */
  added: StoredWorkflow | null;
  onAdd: () => Promise<void>;
  onChange: (workflow: Workflow) => Promise<unknown>;
  onRun: () => void;
  onRepeat: (by: 'schedule' | 'watcher') => void;
  onShowNode: (nodeId: string) => void;
  onClose: () => void;
}): React.JSX.Element {
  const [opened, setOpened] = useState<OpenedRoutine | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);
  // Only what was there when the page opened decides what it shows first.
  const [known] = useState(added !== null);
  useEffect(() => {
    let alive = true;
    getBackend()
      .openRoutine(file)
      .then((next) => {
        if (alive) setOpened(next);
      })
      .catch((err: unknown) => {
        if (alive) setError(errorMessage(err));
      });
    return () => {
      alive = false;
    };
  }, [file]);
  const add = (): void => {
    setAdding(true);
    setAddError(null);
    onAdd()
      .catch((err: unknown) => setAddError(errorMessage(err)))
      .finally(() => setAdding(false));
  };
  return (
    <Modal
      label="A workflow from a file"
      className="routine-page"
      maxWidth={760}
      onClose={onClose}
      closeDisabled={adding}
    >
      <h3 className="modal-title">
        {opened === null ? (
          'A workflow from a file'
        ) : (
          <bdi dir="auto">{opened.workflow.name}</bdi>
        )}
      </h3>
      <div className="modal-body">
        {error !== null && (
          <Notice inline variant="error">
            {error}
          </Notice>
        )}
        {opened === null && error === null && <p role="status">Reading the file…</p>}
        {opened !== null && (
          <>
            {known ? (
              <details className="preview-details">
                <summary>What the file says</summary>
                <RoutineView opened={opened} />
              </details>
            ) : (
              <>
                <p>
                  This only shows the file. Nothing of it runs, connects or is saved until
                  you say so below.
                </p>
                <RoutineView opened={opened} />
              </>
            )}
            <TryIt file={file} opened={opened} />
            <section
              className="routine-step"
              aria-label="Connect your own things"
              data-done={
                added !== null &&
                templateRoleSteps(opened).every(
                  ({ role }) => aiOf(added.definition, opened.workflow, role) !== '',
                )
              }
            >
              <h4>2. Connect your own things</h4>
              {added === null ? (
                <>
                  <p>
                    First it becomes one of your workflows. It arrives with nothing on: no
                    AI, app, account or key is chosen, and it does not start.
                  </p>
                  {addError !== null && (
                    <Notice inline variant="error">
                      {addError}
                    </Notice>
                  )}
                  <div className="routine-actions">
                    <button
                      type="button"
                      className="btn btn-primary"
                      disabled={adding}
                      onClick={add}
                    >
                      {adding ? 'Adding…' : 'Add it to my workflows'}
                    </button>
                  </div>
                </>
              ) : (
                <Connect
                  opened={opened}
                  added={added}
                  onChange={onChange}
                  onShowNode={onShowNode}
                  onClose={onClose}
                />
              )}
            </section>
            <section className="routine-step" aria-label="Run it or let it repeat">
              <h4>3. Run it or let it repeat</h4>
              <p>
                {added === null
                  ? 'This comes after step 2.'
                  : 'Now it works with your own data. The next page shows what it will do, and starts it when you say so.'}
              </p>
              <div className="routine-actions">
                <button
                  type="button"
                  className="btn"
                  disabled={added === null}
                  onClick={onRun}
                >
                  Run it once…
                </button>
                <button
                  type="button"
                  className="btn"
                  disabled={added === null}
                  onClick={() => onRepeat('schedule')}
                >
                  Repeat it at a time…
                </button>
                <button
                  type="button"
                  className="btn"
                  disabled={added === null}
                  onClick={() => onRepeat('watcher')}
                >
                  Start it when something happens…
                </button>
              </div>
            </section>
          </>
        )}
      </div>
      <div className="modal-footer">
        <button type="button" className="btn" disabled={adding} onClick={onClose}>
          Close
        </button>
      </div>
    </Modal>
  );
}
