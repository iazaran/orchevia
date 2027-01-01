import { useCallback, useEffect, useMemo, useState } from 'react';
import { ALERTS_CARD } from './AlertChannels';
import { Icon, type IconName } from './Icon';
import { Modal } from './Modal';
import { Notice } from './Notice';
import { useSetupChecks } from './SetupCheck';
import { askToLeave } from './useUnsaved';
import { getBackend, mayEdit, pairedBrowser } from '../lib/backend';
import { errorMessage } from '../lib/errors';
import { MAY_LEAVE, withPrivacy } from '../lib/private-mode';
import {
  isOffer,
  placeButton,
  readyLine,
  sorted,
  whereText,
  withAiChecks,
  type AiCheck,
  type Finding,
  type PreflightReport,
  type Sorted,
  type Starter,
  type StartWarning,
} from '../lib/preflight';
import { canRehearse } from '../lib/rehearsal';
import { useAppStore } from '../store';
import type { Notification } from '../lib/scheduler';
import type { Workflow } from '../lib/workflow';
import './Preflight.css';

/** What is checked, and how to leave the page or form around it. */
export interface PreflightSource {
  workflow: Workflow;
  by: Starter;
  /** The list opens over the form that starts the workflow. */
  inForm?: boolean;
  /** The form around it has something that is not saved. */
  unsaved?: boolean;
  /** Close what is around the list, before another page opens. */
  onLeave?: () => void;
  /** Show a step of this workflow. */
  onShowNode?: (nodeId: string) => void;
}

/** What is asked: a browser without full control only gets what is saved. */
async function ask(
  workflow: Workflow,
  by: Starter,
  programs: boolean,
): Promise<PreflightReport> {
  if (mayEdit()) return getBackend().preflight(workflow, by, programs);
  if (by.kind === 'person') return getBackend().preflightSaved(workflow.id);
  return getBackend().preflightSaved(
    workflow.id,
    by.kind === 'schedule' ? { schedule: by.schedule.id } : { watcher: by.watcher.id },
  );
}

/** Set “Hide personal data first” for a saved workflow. */
async function hidePersonalData(workflowId: string): Promise<void> {
  const store = useAppStore.getState();
  const state = store.workflowSaveStates[workflowId]?.status;
  // Edits that are not saved yet come first, or they would be in conflict.
  if (store.activeWorkflowId === workflowId && (state === 'saving' || state === 'error'))
    await store.saveActiveWorkflow();
  const stored = await getBackend().getWorkflow(workflowId);
  if (stored === null)
    throw new Error('Save the workflow first. Then you can change this in its settings.');
  await getBackend().saveWorkflow(
    withPrivacy(stored.definition, { mayLeave: 'hide' }),
    stored.updatedAt,
  );
  await store.refreshWorkflows();
}

type Hiding = 'done' | { error: string } | null;

/** What the button of the offer did. `after` looks again. */
function useHiding(workflowId: string, after: () => void): [Hiding, () => void] {
  const [hiding, setHiding] = useState<Hiding>(null);
  const hide = (): void => {
    setHiding(null);
    hidePersonalData(workflowId).then(
      () => {
        setHiding('done');
        after();
      },
      (reason: unknown) => setHiding({ error: errorMessage(reason) }),
    );
  };
  return [hiding, hide];
}

function HidingNotice({ hiding }: { hiding: Hiding }): React.JSX.Element | null {
  if (hiding === null) return null;
  return (
    <Notice variant={hiding === 'done' ? 'info' : 'error'} inline>
      {hiding === 'done'
        ? 'From now on this workflow hides personal data first. You can change that under “What may leave this computer” in its settings.'
        : hiding.error}
    </Notice>
  );
}

const PAIRED_PAUSE_MS = 1_500;

interface Looked {
  report: PreflightReport | null;
  error: string | null;
  checking: boolean;
}

/** Look now and after each change, a moment after the last one. */
function useLook(workflow: Workflow, by: Starter, programs: boolean, turn = 0): Looked {
  // Without full control only what is saved is checked, whatever the form holds.
  const key = JSON.stringify([workflow, mayEdit() ? by : by.kind, programs, turn]);
  const [done, setDone] = useState<{
    key: string;
    report: PreflightReport | null;
    error: string | null;
  } | null>(null);
  useEffect(() => {
    let alive = true;
    const timer = setTimeout(
      () => {
        ask(workflow, by, programs).then(
          (report) => {
            if (alive) setDone({ key, report, error: null });
          },
          (error: unknown) => {
            if (alive) setDone({ key, report: null, error: errorMessage(error) });
          },
        );
      },
      // A paired browser asks over the internet, so not for each letter.
      programs ? 0 : pairedBrowser() === null ? 400 : PAIRED_PAUSE_MS,
    );
    return () => {
      alive = false;
      clearTimeout(timer);
    };
    // The key holds everything that the question depends on.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  // What was true before the last change may be wrong now.
  const now = done?.key === key ? done : null;
  return {
    report: now?.report ?? null,
    error: now?.error ?? null,
    checking: now === null,
  };
}

/** The findings in their groups, with what the last check of each AI said. */
function useSorted(report: PreflightReport | null): Sorted | null {
  const profiles = useAppStore((s) => s.profiles);
  const { checks } = useSetupChecks(profiles);
  if (report === null) return null;
  const known = new Map<string, AiCheck>();
  for (const [id, state] of checks) {
    if (state.kind !== 'done' && state.kind !== 'previous') continue;
    const status = state.kind === 'done' ? state.report.status : state.status;
    known.set(id, { status, changed: state.changed !== undefined });
  }
  return sorted(withAiChecks(report.findings, known));
}

/** Only the yes of the person is missing, which the form around it asks for. */
const asksForYes = (groups: Sorted): boolean =>
  groups.stops.length > 0 &&
  groups.stops.every(({ code }) => code === 'start-not-allowed');

const look = (groups: Sorted): { icon: IconName; tone: string } =>
  groups.stops.length > 0
    ? { icon: 'alert', tone: 'stops' }
    : groups.mayStop.length > 0
      ? { icon: 'alert', tone: 'may-stop' }
      : { icon: 'check', tone: 'ready' };

/** One line where a workflow starts: `Ready`, or what to fix first. */
export function StartCheck({
  missing = 0,
  onShowMissing,
  ...source
}: PreflightSource & {
  /** How many answers the form around it still needs. */
  missing?: number;
  onShowMissing?: () => void;
}): React.JSX.Element {
  const [open, setOpen] = useState(false);
  const [turn, setTurn] = useState(0);
  const { report, error, checking } = useLook(source.workflow, source.by, false, turn);
  const groups = useSorted(report);
  const [hiding, hide] = useHiding(source.workflow.id, () => setTurn(turn + 1));
  const offer = hiding === 'done' ? undefined : groups?.hints.find(isOffer);
  const yes = source.inForm === true && groups !== null && asksForYes(groups);
  // Whoever still writes the answers needs no other news, unless it cannot start.
  const needsAnswers = missing > 0 && (yes || (groups?.stops.length ?? 0) === 0);
  const { icon, tone } = needsAnswers
    ? { icon: 'pen' as const, tone: 'yes' }
    : groups === null
      ? { icon: 'search' as const, tone: 'checking' }
      : yes
        ? { icon: 'eye' as const, tone: 'yes' }
        : look(groups);
  return (
    <>
      <div className={`start-check start-check-${tone}`}>
        <span className="start-check-line" role="status" aria-busy={checking}>
          <Icon name={icon} size={16} />
          {needsAnswers
            ? missing === 1
              ? '1 answer is missing'
              : `${String(missing)} answers are missing`
            : groups !== null
              ? yes
                ? 'Look below at what it can touch, and allow it. Nothing else is missing.'
                : readyLine(groups)
              : error === null
                ? 'Checking what it needs…'
                : 'What it needs could not be checked.'}
        </span>
        {needsAnswers ? (
          <button type="button" className="btn btn-ghost" onClick={onShowMissing}>
            Go to the answer
          </button>
        ) : (
          <button type="button" className="btn btn-ghost" onClick={() => setOpen(true)}>
            {tone === 'stops' || tone === 'may-stop'
              ? 'See what to do'
              : 'See what is checked'}
          </button>
        )}
        {open && <PreflightDialog {...source} onClose={() => setOpen(false)} />}
      </div>
      {offer !== undefined && mayEdit() && (
        <div className="start-offer">
          <span dir="auto">{offer.problem}</span>
          <button type="button" className="btn btn-ghost" onClick={hide}>
            {MAY_LEAVE.hide.name}
          </button>
        </div>
      )}
      <HidingNotice hiding={hiding} />
    </>
  );
}

function FindingRow({
  finding,
  onFix,
}: {
  finding: Finding;
  onFix: ((finding: Finding) => void) | null;
}): React.JSX.Element {
  const where = whereText(finding);
  const button = isOffer(finding) ? MAY_LEAVE.hide.name : placeButton(finding.place);
  return (
    <li className="preflight-item">
      <div className="preflight-text" dir="auto">
        {where !== '' && <span className="field-hint">{where}</span>}
        <strong>{finding.problem}</strong>
        {finding.fix !== undefined && <span>{finding.fix}</span>}
      </div>
      {finding.fix !== undefined && button !== null && onFix !== null && (
        <button
          type="button"
          className="btn"
          aria-label={where === '' ? undefined : `${button}: ${where}`}
          onClick={() => onFix(finding)}
        >
          {button}
        </button>
      )}
    </li>
  );
}

function Group({
  title,
  hint,
  tone,
  findings,
  onFix,
}: {
  title: string;
  hint?: string;
  tone: 'stops' | 'may-stop' | 'hints';
  findings: Finding[];
  onFix: ((finding: Finding) => void) | null;
}): React.JSX.Element | null {
  if (findings.length === 0) return null;
  return (
    <section className={`preflight-group preflight-${tone}`} aria-label={title}>
      <h4>{title}</h4>
      {hint !== undefined && <p className="field-hint">{hint}</p>}
      <ul>
        {findings.map((finding, index) => (
          <FindingRow key={index} finding={finding} onFix={onFix} />
        ))}
      </ul>
    </section>
  );
}

/** What was found, what to do about it, and ways to try it first. */
export function PreflightDialog({
  workflow,
  by,
  inForm = false,
  unsaved = false,
  onLeave,
  onShowNode,
  onClose,
}: PreflightSource & { onClose: () => void }): React.JSX.Element {
  const [turn, setTurn] = useState(0);
  const [hiding, hide] = useHiding(workflow.id, () => setTurn(turn + 1));
  const { report, error, checking } = useLook(workflow, by, true, turn);
  const groups = useSorted(report);
  const edits = mayEdit();

  const leave = useCallback(
    async (go: () => void): Promise<void> => {
      if (unsaved && !(await askToLeave())) return;
      onClose();
      onLeave?.();
      go();
    },
    [unsaved, onClose, onLeave],
  );
  const fix = (finding: Finding): void => {
    const { place, nodeId, workflowId } = finding;
    if (isOffer(finding)) {
      hide();
      return;
    }
    if (inForm && (place === 'startForm' || place === 'automation')) onClose();
    else if (
      place === 'step' &&
      nodeId !== undefined &&
      workflowId === undefined &&
      onShowNode !== undefined
    ) {
      onClose();
      onShowNode(nodeId);
    } else void leave(() => openPlace(finding, workflow, by));
  };

  return (
    <Modal
      label="Check before running"
      onClose={onClose}
      onBackdrop={onClose}
      maxWidth={640}
      className="preflight-dialog"
    >
      <h3 className="modal-title">Check before running</h3>
      <div className="modal-body">
        <p role="status" aria-busy={checking} className="preflight-status">
          {groups === null || checking
            ? error === null || checking
              ? 'Checking what it needs…'
              : ''
            : `${readyLine(groups)}.`}
        </p>
        {error !== null && !checking && (
          <Notice variant="error" inline>
            What it needs could not be checked: {error}
          </Notice>
        )}
        <HidingNotice hiding={hiding} />
        {groups !== null && (
          <>
            <Group
              title="Fix this first"
              tone="stops"
              findings={groups.stops}
              onFix={edits ? fix : null}
            />
            <Group
              title="This may stop it"
              hint="You can start it anyway."
              tone="may-stop"
              findings={groups.mayStop}
              onFix={edits ? fix : null}
            />
            <Group
              title="Good to know"
              tone="hints"
              findings={groups.hints.filter(
                (one) => !(hiding === 'done' && isOffer(one)),
              )}
              onFix={edits ? fix : null}
            />
            {groups.fine.length > 0 && (
              <details className="preflight-fine">
                <summary>What is all right ({groups.fine.length})</summary>
                <ul>
                  {groups.fine.map((finding, index) => (
                    <li key={index} dir="auto">
                      {finding.problem}
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </>
        )}
        {edits && report !== null && report.contacts.length > 0 && (
          <Connections
            key={report.contacts.join('\n')}
            workflow={workflow}
            by={by}
            contacts={report.contacts}
            onFix={fix}
          />
        )}
        {edits && <TrySafely workflow={workflow} onGo={(go) => void leave(go)} />}
        <p className="field-hint">
          This check only reads. It changes nothing, gives no permission, sends no message
          and asks no AI.
        </p>
      </div>
      <div className="modal-footer">
        <button
          type="button"
          className="btn"
          disabled={checking}
          onClick={() => setTurn(turn + 1)}
        >
          Check again
        </button>
        <button type="button" className="btn btn-ghost" onClick={onClose}>
          Close
        </button>
      </div>
    </Modal>
  );
}

/** Asks the services whether they answer, after a click and only those named. */
function Connections({
  workflow,
  by,
  contacts,
  onFix,
}: {
  workflow: Workflow;
  by: Starter;
  contacts: string[];
  onFix: (finding: Finding) => void;
}): React.JSX.Element {
  const [busy, setBusy] = useState(false);
  const [found, setFound] = useState<Finding[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const check = (): void => {
    setBusy(true);
    setError(null);
    getBackend()
      .preflightConnect(workflow, by, contacts)
      .then(setFound, (reason: unknown) => setError(errorMessage(reason)))
      .finally(() => setBusy(false));
  };
  return (
    <section className="preflight-group" aria-label="Connections">
      <h4>Connections</h4>
      <p>
        Orchevia can ask whether these answer:{' '}
        <strong dir="auto">{contacts.join(', ')}</strong>.
      </p>
      <p className="field-hint">
        It only happens when you press the button. No key, message or text of the workflow
        goes there, and no AI does any work.
        {contacts.some((name) => name.includes('GitHub CLI')) &&
          ' The GitHub CLI asks with its own sign-in.'}
      </p>
      <div role="status">
        {found !== null && (
          <ul>
            {found.map((finding, index) => (
              <FindingRow key={index} finding={finding} onFix={onFix} />
            ))}
          </ul>
        )}
      </div>
      {error !== null && (
        <Notice variant="error" inline>
          {error}
        </Notice>
      )}
      <button type="button" className="btn" disabled={busy} onClick={check}>
        {busy ? 'Asking…' : 'Check the connections'}
      </button>
    </section>
  );
}

/** Ways to see what a workflow does before it does it. */
function TrySafely({
  workflow,
  onGo,
}: {
  workflow: Workflow;
  onGo: (go: () => void) => void;
}): React.JSX.Element | null {
  const [examples, setExamples] = useState(0);
  useEffect(() => {
    let alive = true;
    const count = async (): Promise<void> => {
      const list = await getBackend().listExamples(workflow.id);
      if (alive) setExamples(list.length);
    };
    count().catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [workflow.id]);
  const rehearses = useMemo(() => canRehearse(workflow), [workflow]);
  if (!rehearses && examples === 0) return null;
  const asksAi = workflow.nodes.some(
    (node) => node.type === 'agent' || node.type === 'workflow',
  );
  const open = (kind: 'rehearse' | 'examples'): void =>
    onGo(() => {
      const store = useAppStore.getState();
      if (store.activeWorkflowId !== workflow.id) store.selectWorkflow(workflow.id);
      // The settings of a step would take the place of the examples.
      store.selectNode(null);
      store.setPendingIntent({ kind });
      store.setView('workflows');
    });
  return (
    <section className="preflight-group" aria-label="Try it safely">
      <h4>Try it safely</h4>
      {rehearses && (
        <div className="preflight-item">
          <p>
            A rehearsal shows what each step would send or change, and does not do it.{' '}
            {asksAi
              ? 'It asks the real AI, so it can use your plan or cost money.'
              : 'It has no AI step, so it costs nothing.'}
          </p>
          <button type="button" className="btn" onClick={() => open('rehearse')}>
            Rehearse
          </button>
        </div>
      )}
      {examples > 0 && (
        <div className="preflight-item">
          <p>
            A test compares the workflow with past work that you kept
            {` (${String(examples)})`}. Nothing is sent or changed, and it asks an AI only
            when you allow it.
          </p>
          <button type="button" className="btn" onClick={() => open('examples')}>
            Test on examples
          </button>
        </div>
      )}
    </section>
  );
}

/** The page where the person can change it. */
function openPlace(finding: Finding, workflow: Workflow, by: Starter): void {
  const store = useAppStore.getState();
  const { place, nodeId, workflowId = workflow.id } = finding;
  const section = (id: string, view: 'apps' | 'usage'): void => {
    store.setPendingSettingsSection(id);
    store.setView(view);
  };
  switch (place) {
    case 'step':
    case 'workflow':
      if (store.activeWorkflowId !== workflowId) store.selectWorkflow(workflowId);
      store.selectNode(nodeId ?? null);
      store.setView('workflows');
      return;
    case 'startForm':
      if (store.activeWorkflowId !== workflow.id) store.selectWorkflow(workflow.id);
      store.setPendingIntent({ kind: 'run' });
      store.setView('workflows');
      return;
    case 'automation':
      if (by.kind === 'schedule')
        store.setPendingAutomation({ kind: 'schedule', schedule: by.schedule });
      store.setView('automations');
      return;
    case 'alerts':
      // A browser has no such card: the services stay on the computer.
      if (pairedBrowser() === null) store.setPendingSettingsSection(ALERTS_CARD);
      store.setView('automations');
      return;
    case 'mailboxes':
      section('settings-mailboxes-title', 'apps');
      return;
    case 'usage':
      section('budget-amount', 'usage');
      return;
    case 'agents':
    case 'apps':
    case 'keys':
    case 'websites':
    case 'tools':
      store.setView(place);
      return;
    case 'elsewhere':
  }
}

/** Opens the list for a start that the Inbox says is in danger. Nothing when
 * that is solved. */
export function StartWarningButton({
  notification: { id, body },
}: {
  notification: Notification;
}): React.JSX.Element | null {
  const [warning, setWarning] = useState<StartWarning | null>(null);
  const [source, setSource] = useState<PreflightSource | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    const read = async (): Promise<void> => {
      const all = await getBackend().startWarnings();
      if (alive) setWarning(all.find((one) => one.notificationId === id) ?? null);
    };
    read().catch(() => undefined);
    return () => {
      alive = false;
    };
    // The words change when the problem does.
  }, [id, body]);
  if (warning === null) return null;
  const open = (): void => {
    setBusy(true);
    setError(null);
    void (async () => {
      const [stored, by] = await Promise.all([
        getBackend().getWorkflow(warning.workflowId),
        starterOf(warning.automation, warning.automationId),
      ]);
      if (stored === null || by === null)
        setError('This automation is not there any more.');
      else setSource({ workflow: stored.definition, by });
    })()
      .catch((reason: unknown) => setError(errorMessage(reason)))
      .finally(() => setBusy(false));
  };
  return (
    <>
      <button type="button" className="btn" disabled={busy} onClick={open}>
        {busy ? 'Opening…' : 'See why'}
      </button>
      {error !== null && (
        <span className="field-hint start-warning-error" role="alert">
          {error}
        </span>
      )}
      {source !== null && <PreflightDialog {...source} onClose={() => setSource(null)} />}
    </>
  );
}

async function starterOf(
  kind: 'schedule' | 'watcher',
  id: string,
): Promise<Starter | null> {
  if (kind === 'schedule') {
    const all = await getBackend().listSchedules();
    const schedule = all.find((one) => one.id === id);
    return schedule === undefined ? null : { kind, schedule };
  }
  const watcher = (await getBackend().listWatchers()).find((one) => one.id === id);
  return watcher === undefined ? null : { kind, watcher };
}
