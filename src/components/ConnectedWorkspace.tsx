import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { getBackend } from '../lib/backend';
import type {
  SharePreview,
  SharedLink,
  SharedDraft,
  SharedGraph,
  WorkspaceAction,
  WorkspaceView,
} from '../lib/connected';
import { errorMessage } from '../lib/errors';
import { formatTime } from '../lib/time';
import { useAppStore } from '../store';
import { confirmDialog } from './ConfirmDialog';
import { Modal } from './Modal';
import { Notice } from './Notice';

function connectionLabel(view: WorkspaceView, delayed: boolean): string {
  if (view.code) return 'Pairing';
  if (!view.connected) return view.workspace.deviceId ? 'Paused' : 'Local only';
  if (delayed) return 'Sync delayed';
  return view.issue ? 'Check sync' : 'Connected';
}

function linkStatus(link: SharedLink, view: WorkspaceView, delayed: boolean): string {
  if (link.suspended) return 'Sharing suspended · Preview and share again';
  if (link.conflict)
    return view.workspace.drafts.some((d) => d.id === link.grant.id && !d.deleted)
      ? 'Sharing paused · Compare online changes'
      : 'Online copy removed · Share again to create a new one';
  const version = link.pending
    ? 'Waiting to sync · '
    : link.grant.revision
      ? 'Version ' + String(link.grant.revision) + ' · '
      : '';
  if (!link.grant.canWatch)
    return version ? version + 'Progress off' : 'Permission expired';
  if (!view.connected) return version + 'Progress paused';
  if (delayed) return version + 'Progress delayed';
  if (
    link.pending ||
    view.workspace.lastSync === null ||
    view.workspace.lastSync < link.sharedAt
  )
    return version + 'Progress pending';
  return version + 'Progress on';
}

function progressHint(view: WorkspaceView, delayed: boolean): string {
  const watched = view.workspace.links.some(
    (l) => l.grant.canWatch && !l.suspended && !l.conflict,
  );
  if (!watched)
    return 'Run progress is off. Choose Share progress for a workflow before starting a run.';
  if (!view.connected)
    return 'Progress is paused. Choose Resume sharing to send recent updates, including runs started during the pause.';
  if (delayed)
    return 'Your browser may show an older run status. Check your connection and choose Sync now.';
  if (view.endpoint === 'simulation')
    return 'Progress sharing is simulated on this computer.';
  return 'Keep Orchevia open. It sends progress for new runs about every 5 seconds. Short runs may first appear as completed.';
}

function Outline({
  graph,
  title,
}: {
  graph: SharedGraph;
  title: string;
}): React.JSX.Element {
  return (
    <section className="workspace-outline">
      <h3>{title}</h3>
      <p>
        <bdi>{graph.name}</bdi>
      </p>
      {graph.inputs.map((i) => (
        <p key={i.name}>
          <strong>{i.name}</strong> · {i.options.join(' / ')}
        </p>
      ))}
      <ol>
        {graph.steps.map((s) => (
          <li key={s.id}>
            <bdi>{s.label}</bdi> · {s.kind}
            {s.condition && (
              <span>
                {' '}
                · {s.condition.input} = {s.condition.equals}
              </span>
            )}
          </li>
        ))}
      </ol>
      <details>
        <summary>All fields and connections</summary>
        <pre>{JSON.stringify(graph, null, 2)}</pre>
      </details>
    </section>
  );
}

export function ConnectedWorkspace(): React.JSX.Element {
  const workflows = useAppStore((s) => s.workflows);
  const progressDescription = useId();
  const [view, setView] = useState<WorkspaceView | null>(null);
  const [checkedAt, setCheckedAt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [issue, setIssue] = useState('');
  const [note, setNote] = useState('');
  const [name, setName] = useState('My computer');
  const [workflowId, setId] = useState('');
  const [preview, setPreview] = useState<SharePreview | null>(null);
  const [review, setReview] = useState<SharedDraft | null>(null);
  const [edit, setEdit] = useState(false);
  const [watch, setWatch] = useState(false);
  const [check, setCheck] = useState(false);
  const serial = useRef(0);
  const run = useCallback(async (action: WorkspaceAction) => {
    const seq = ++serial.current;
    if (action.type !== 'status') {
      setBusy(true);
      setIssue('');
      setNote('');
    }
    try {
      const result = await getBackend().workspaceAction(action);
      if (seq !== serial.current) return;
      setView(result);
      setCheckedAt(Date.now());
      if (result.imported) {
        setReview(null);
        await useAppStore.getState().refreshWorkflows();
        setNote(
          'Saved a separate copy in Workflows. Review local bindings before running it.',
        );
      }
      if (action.type === 'share') {
        setPreview(null);
        setNote('Permissions saved on this computer.');
      }
      if (action.type === 'disconnect' || action.type === 'unshare') {
        setNote('Local access removed. Previously shared copies may remain online.');
        setReview(null);
        setPreview(null);
      }
      return result;
    } catch (e) {
      if (seq === serial.current) setIssue(errorMessage(e));
    } finally {
      if (seq === serial.current) setBusy(false);
    }
  }, []);
  useEffect(() => {
    if (busy) return;
    const refresh = (): void => {
      void run({ type: 'status' });
    };
    const first = setTimeout(refresh, 0);
    const timer = view?.connected || view?.code ? setInterval(refresh, 3000) : undefined;
    return () => {
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [busy, run, view?.connected, view?.code]);
  const send = (a: WorkspaceAction) => () => {
    void run(a);
  };
  const data = view?.workspace;
  const linked = !!data?.deviceId;
  const simulation = view?.endpoint === 'simulation';
  const openSignIn = view?.endpoint && !simulation && !linked && !view.claim && (
    <button
      className="btn btn-ghost"
      disabled={busy}
      onClick={send({ type: 'openSignIn' })}
    >
      Open workspace in browser
    </button>
  );
  const delayed = !!(
    view?.connected &&
    !simulation &&
    data?.lastSync != null &&
    (checkedAt - data.lastSync >= 60_000 || data.lastSync > checkedAt)
  );
  const warning = linked && (!view?.connected || !!view.issue || delayed);
  const prior = data?.links.find((l) => l.localId === workflowId);
  const current = data?.links.find((l) => l.grant.id === review?.id);
  const previewShare = async (): Promise<void> => {
    setIssue('');
    setNote('');
    setBusy(true);
    try {
      const result = await getBackend().workspacePreview(workflowId);
      setEdit(false);
      setWatch(false);
      setCheck(false);
      setPreview(result);
    } catch (e) {
      setIssue(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const forget = async (id?: string): Promise<void> => {
    if (
      await confirmDialog({
        title: id ? 'Stop sharing this workflow?' : 'Disconnect this computer?',
        message:
          'This stops local access. Copies already shared online may remain there. Local workflows will stay on this computer.',
        confirmLabel: id ? 'Stop sharing' : 'Disconnect',
        danger: true,
      })
    ) {
      await run(id ? { type: 'unshare', workflowId: id } : { type: 'disconnect' });
    }
  };
  const save = async (): Promise<void> => {
    if (!preview) return;
    const accepted = await run({
      type: 'share',
      selection: {
        workflowId,
        fingerprint: preview.fingerprint,
        canEdit: edit,
        canCheck: check,
        canWatch: watch,
        keepBoth: !!prior?.conflict,
      },
    });
    if (accepted?.connected) await run({ type: 'sync' });
  };
  const message = issue && (
    <Notice variant="error" onDismiss={() => setIssue('')}>
      {issue}
    </Notice>
  );
  const close = (): void => {
    setReview(null);
    setPreview(null);
  };
  return (
    <section className="settings-card connected-workspace" aria-label="Connected devices">
      <div className="settings-card-head">
        <h2 className="section-title">Connected devices</h2>
        {view && (
          <span
            role="status"
            aria-label="Workspace connection"
            className={
              'status-pill ' +
              (warning ? 'status-paused' : view.connected ? 'status-succeeded' : '')
            }
          >
            {connectionLabel(view, delayed)}
          </span>
        )}
      </div>
      {!review && !preview && message}
      {note && <Notice onDismiss={() => setNote('')}>{note}</Notice>}
      {view?.issue && (
        <Notice inline variant="warn">
          {view.issue}
        </Notice>
      )}
      {!view && !issue && <p>Checking connection…</p>}
      {!view && issue && (
        <button
          className="btn btn-ghost danger-hover"
          disabled={busy}
          onClick={() => void forget()}
        >
          Disconnect this computer
        </button>
      )}
      {view && view.endpoint === null && !linked && (
        <p className="field-hint">
          Online pairing is unavailable in this build. Your workflows stay on this
          computer.
        </p>
      )}
      {simulation && (
        <p className="field-hint">
          Browser simulation · No account or network connection is used.
        </p>
      )}
      {view?.endpoint && !linked && !view.code && (
        <>
          <p className="field-hint">
            Pair with the account you use in your browser. Then choose which workflows can
            share progress or drafts.
          </p>
          {!simulation && <p>Service · {view.endpoint}</p>}
          <div className="settings-row">
            <input
              aria-label="Computer name"
              className="input"
              value={name}
              maxLength={48}
              onChange={(e) => setName(e.target.value)}
            />
            <button
              className="btn"
              disabled={busy || !name.trim()}
              onClick={send({ type: 'start', name })}
            >
              Connect this computer
            </button>
            {openSignIn}
          </div>
        </>
      )}
      {view?.code && (
        <>
          <p>
            Enter this code in Settings at{' '}
            <strong>{simulation ? 'the simulated workspace' : view.endpoint}</strong>.
            Keep it private.
          </p>
          <div className="settings-row">
            <code className="workspace-code">{view.code}</code>
            {view.expires && (
              <span title={new Date(view.expires).toISOString()}>
                Expires {formatTime(new Date(view.expires).toISOString())}
              </span>
            )}
          </div>
          {view.claim && (
            <p>
              Account reported by the service ·{' '}
              <strong>
                <bdi>{view.claim}</bdi>
              </strong>
              . Confirm only if you started this request.
            </p>
          )}
          <div className="settings-row">
            {view.claim ? (
              <button
                className="btn btn-primary"
                disabled={busy}
                onClick={send({ type: 'confirm', account: view.claim })}
              >
                Confirm pairing
              </button>
            ) : (
              <button className="btn" disabled={busy} onClick={send({ type: 'sync' })}>
                {simulation ? 'Simulate entering code' : 'Check pairing'}
              </button>
            )}
            {openSignIn}
            <button
              className="btn btn-ghost"
              disabled={busy}
              onClick={send({ type: 'disconnect' })}
            >
              Cancel pairing
            </button>
          </div>
        </>
      )}
      {linked && view && (
        <>
          <p>
            <bdi>{data.account}</bdi>
            {data.lastSync !== null ? (
              <span title={new Date(data.lastSync).toISOString()}>
                {' '}
                · Last sync {formatTime(new Date(data.lastSync).toISOString())}
              </span>
            ) : (
              ' · No sync yet'
            )}
          </p>
          <p className="field-hint" role="status" aria-label="Run progress">
            {progressHint(view, delayed)}
          </p>
          <div className="settings-row">
            {view.connected && (
              <button className="btn" disabled={busy} onClick={send({ type: 'sync' })}>
                Sync now
              </button>
            )}
            <button
              className="btn"
              disabled={busy}
              onClick={send({ type: view.connected ? 'pause' : 'resume' })}
            >
              {view.connected ? 'Pause sharing' : 'Resume sharing'}
            </button>
            <button
              className="btn btn-ghost danger-hover"
              disabled={busy}
              onClick={() => void forget()}
            >
              Disconnect
            </button>
          </div>
          <h3>Share from this computer</h3>
          <p className="field-hint">
            Preview the current version each time you share. Local edits suspend access
            until you share again.
          </p>
          <div className="settings-row">
            <select
              className="select"
              aria-label="Workflow to share"
              value={workflowId}
              disabled={busy}
              onChange={(e) => setId(e.target.value)}
            >
              <option value="">Select a workflow</option>
              {workflows.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name}
                </option>
              ))}
            </select>
            <button
              className="btn"
              disabled={busy || !workflowId}
              onClick={() => void previewShare()}
            >
              Preview sharing
            </button>
          </div>
          {data.links.map((l) => (
            <div
              className="workspace-item"
              key={l.grant.id}
              role="group"
              aria-label={l.graph.name}
            >
              <span>
                <bdi>{l.graph.name}</bdi> · {linkStatus(l, view, delayed)}
                {!l.conflict && !l.suspended && l.grant.canCheck
                  ? ' · Checks until ' + formatTime(new Date(l.expires).toISOString())
                  : ''}
              </span>
              <button
                className="btn btn-ghost danger-hover"
                disabled={busy}
                onClick={() => void forget(l.localId)}
              >
                Stop sharing
              </button>
            </div>
          ))}
          <h3>Online drafts</h3>
          {!data.drafts.some((d) => !d.deleted) && (
            <p className="field-hint">New drafts will appear after a sync.</p>
          )}
          {data.drafts
            .filter((d) => !d.deleted)
            .map((d) => (
              <div key={d.id} className="workspace-item">
                <span>
                  <bdi>{d.graph.name}</bdi> · Version {d.revision}
                </span>
                <button
                  className="btn"
                  disabled={busy}
                  onClick={() => {
                    setIssue('');
                    setReview(d);
                  }}
                >
                  Review changes
                </button>
              </div>
            ))}
        </>
      )}
      {preview && (
        <Modal label="Preview sharing" onClose={close} closeDisabled={busy}>
          <h2 className="modal-title">Preview sharing</h2>
          <div className="modal-body">
            {message}
            {prior?.conflict && (
              <Notice variant="warn">
                Online changes exist. Sharing will keep both versions.
              </Notice>
            )}
            <p>
              The service can read what you share. Check names, labels and choices for
              sensitive information.
            </p>
            <label className="workspace-choice">
              <input
                type="checkbox"
                aria-describedby={progressDescription}
                checked={watch}
                onChange={(e) => setWatch(e.target.checked)}
              />
              Share progress for new runs
            </label>
            <p className="field-hint" id={progressDescription}>
              Your browser shows runs started after sharing this version. While connected,
              Orchevia sends status, numbered steps and timing about every 5 seconds. Run
              inputs, logs and output stay on this computer.
            </p>
            {!preview.outlineAvailable && (
              <Notice>
                Only progress can be shared for this workflow. Its outline includes
                unsupported fields or connections.
              </Notice>
            )}
            <label className="workspace-choice">
              <input
                type="checkbox"
                disabled={!preview.outlineAvailable}
                checked={edit}
                onChange={(e) => setEdit(e.target.checked)}
              />
              Share the outline for online draft editing
            </label>
            <label className="workspace-choice">
              <input
                disabled={!preview.eligible}
                type="checkbox"
                checked={check}
                onChange={(e) => setCheck(e.target.checked)}
              />
              Allow fixed-choice checks for 30 minutes
            </label>
            <p className="field-hint">
              {preview.eligible
                ? 'Checks share the outline and return the matching end label.'
                : 'Only fixed-choice decision trees can run remotely.'}{' '}
              Commands, prompts, files and approvals stay local.
            </p>
            {edit || check ? (
              <Outline title="Shared outline" graph={preview.graph} />
            ) : (
              <p>
                Workflow name · <strong>{preview.graph.name}</strong>
              </p>
            )}
          </div>
          <div className="modal-footer">
            <button className="btn" onClick={close} disabled={busy}>
              Cancel
            </button>
            <button
              disabled={busy || (!edit && !watch && !check)}
              className="btn btn-primary"
              onClick={() => void save()}
            >
              {prior?.conflict ? 'Keep both and share' : 'Share this version'}
            </button>
          </div>
        </Modal>
      )}
      {review && (
        <Modal
          label="Review online draft"
          onClose={close}
          closeDisabled={busy}
          maxWidth={860}
        >
          <h2 className="modal-title">Review online draft</h2>
          <div className="modal-body">
            {message}
            <Notice variant="warn">
              Online drafts can contain unsafe instructions. Only save changes you
              understand. The copy has no local commands, profiles, paths or schedules.
            </Notice>
            <div className="workspace-compare">
              {current && (
                <Outline title="Last shared from this computer" graph={current.graph} />
              )}
              <Outline
                title={'Online version ' + String(review.revision)}
                graph={review.graph}
              />
            </div>
          </div>
          <div className="modal-footer">
            <button className="btn" onClick={close} disabled={busy}>
              Cancel
            </button>
            <button
              className="btn btn-primary"
              disabled={busy}
              onClick={send({ type: 'import', draft: review })}
            >
              Save separate local copy
            </button>
          </div>
        </Modal>
      )}
    </section>
  );
}
