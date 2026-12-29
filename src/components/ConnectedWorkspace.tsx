import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { pairedBrowser, getBackend, type PairedBrowser } from '../lib/backend';
import { ACCESS_LEVELS, accessLabel, type AccessLevel } from '../lib/access';
import type {
  Automatic,
  StartChoice,
  SyncScope,
  SharePreview,
  SharedLink,
  SharedDraft,
  SharedGraph,
  WorkspaceAction,
  WorkspaceView,
} from '../lib/connected';
import { waitingBrowsers } from '../lib/connected';
import { errorMessage } from '../lib/errors';
import { shown, t } from '../lib/language';
import { formatTime } from '../lib/time';
import { useAppStore } from '../store';
import { BrowserList, LevelChoice } from './BrowserList';
import { confirmDialog } from './ConfirmDialog';
import { CopyButton } from './CopyButton';
import { AlertsOffer, AlertsOnDevice } from './DeviceAlerts';
import { Icon } from './Icon';
import { Modal } from './Modal';
import { Notice } from './Notice';
import { QrCode } from './QrCode';

function connectionLabel(view: WorkspaceView, delayed: boolean): string {
  if (view.code) return 'Pairing';
  if (!view.connected) {
    if (!view.workspace.deviceId) return 'Local only';
    if (view.workspace.paused) return 'Paused';
    return view.issue ? 'Check connection' : 'Reconnecting';
  }
  if (delayed) return 'Sync delayed';
  return view.issue ? 'Check sync' : 'Connected';
}

/** An unchanged computer stays in sync without sending anything. */
function inSyncAt(view: WorkspaceView): number | null {
  const { lastSync } = view.workspace;
  return lastSync === null ? null : Math.max(lastSync, view.upToDateAt ?? 0);
}

function syncDelayed(view: WorkspaceView | null, now: number): boolean {
  const last = view && inSyncAt(view);
  return (
    !!view?.connected &&
    view.endpoint !== 'simulation' &&
    last != null &&
    (now - last >= 60_000 || last > now)
  );
}

function showConnection(view: WorkspaceView): void {
  const { deviceId, account, applied } = view.workspace;
  const store = useAppStore.getState();
  if (applied && store.workspaceSummary?.applied !== applied) {
    void store
      .refreshWorkflows()
      .catch((error: unknown) => useAppStore.setState({ error: errorMessage(error) }));
  }
  const status = connectionLabel(view, syncDelayed(view, Date.now()));
  useAppStore.setState({
    workspaceSummary:
      view.endpoint && view.endpoint !== 'simulation'
        ? {
            ...(!view.workspace.automatic &&
            deviceId &&
            !view.workspace.paused &&
            view.connected
              ? { legacyDevice: deviceId }
              : {}),
            applied: applied ?? 0,
            waiting: waitingBrowsers(view).length,
            online: deviceId
              ? view.workspace.drafts
                  .filter(
                    (d) =>
                      !d.deleted &&
                      !view.workspace.links.some(
                        (l) =>
                          l.grant.id === d.id &&
                          l.grant.revision === d.revision &&
                          !l.conflict,
                      ),
                  )
                  .map((d) => ({ id: d.id, name: d.graph.name, revision: d.revision }))
              : [],
            account: deviceId ? account : '',
            status:
              status === 'Local only'
                ? 'Sign in & sync'
                : status === 'Paused'
                  ? 'Sync paused'
                  : status,
            lastSync: deviceId ? inSyncAt(view) : null,
            appearance:
              view.connected &&
              view.workspace.allowed?.preferences &&
              view.workspace.automatic?.scope.preferences
                ? (view.workspace.appearance ?? null)
                : null,
            connected: status === 'Connected',
          }
        : null,
  });
}

function PairingSteps({ current }: { current?: number }): React.JSX.Element {
  return (
    <ol className="pairing-steps" aria-label="How to pair">
      <li>
        <strong>Desktop</strong> · Open <b>Home → Sign in &amp; sync</b> and choose
        <b> Sign in with browser</b>. Sign in and leave the browser open.
      </li>
      <li>
        <strong>Desktop</strong> · Name this computer and choose{' '}
        <b>Connect this computer</b> to get a 12-character code.
      </li>
      <li aria-current={current === 3 ? 'step' : undefined}>
        <strong>Browser</strong> · Open <b>Home → Pair desktop</b> or{' '}
        <b>Settings → General → Connected devices</b>. Enter the desktop code within five
        minutes and choose <b>Request pairing</b>.
      </li>
      <li aria-current={current === 4 ? 'step' : undefined}>
        <strong>Desktop</strong> · Choose <b>Check pairing</b>. Verify the email, then
        compare the numbers and choose <b>Confirm pairing</b>.
      </li>
      <li>
        <strong>Test sync</strong> · Choose what to sync when you confirm. Open Workflows
        in the browser, then run a workflow here and check Runs.
      </li>
    </ol>
  );
}

function BrowserStatus({
  browser,
  home = false,
  settings = false,
  onOpen,
}: {
  browser: PairedBrowser;
  settings?: boolean;
} & ShortcutProps): React.JSX.Element {
  const [status, setStatus] = useState(browser.status);
  const connection = useAppStore((s) => s.pairedConnection);
  const offline = connection?.online === false;
  const heartbeat = useAppStore((s) => s.pairedLastSeen);
  const lastSeen = offline && heartbeat > 0 ? new Date(heartbeat).toISOString() : null;
  useEffect(() => browser.subscribe(() => setStatus(browser.status())), [browser]);
  const failed = status.includes('Failed') || status.includes('unsaved changes');
  if (settings)
    return (
      <section id="settings-connected" className="tool-card">
        <h2>Connected devices</h2>
        <p>
          <bdi>{browser.device}</bdi> · {status}
        </p>
        <button className="btn" onClick={browser.devices}>
          Account & sync
        </button>
        <p className="field-hint">
          {accessLabel(browser.level ?? 'full')} · Change the access of this browser and
          encrypted report sharing on the computer.
        </p>
        {failed && (
          <div className="row">
            <button className="btn" onClick={() => void browser.recover()}>
              Download unsaved changes
            </button>
            <button
              className="btn btn-ghost danger-hover"
              onClick={() => {
                void confirmDialog({
                  title: 'Discard unsaved changes?',
                  message:
                    'Download any edits you need first. This removes failed changes saved in this browser.',
                  confirmLabel: 'Discard changes',
                  danger: true,
                }).then((ok) => (ok ? browser.dismiss() : undefined));
              }}
            >
              Discard changes
            </button>
          </div>
        )}
        {browser.alerts && <AlertsOnDevice alerts={browser.alerts} />}
      </section>
    );
  if (home)
    return (
      <>
        <section className="home-workspace" aria-label="Account and sync">
          <Icon name={offline ? 'clock' : 'checkCircle'} />
          <div>
            <strong>
              <bdi>{browser.device}</bdi>
            </strong>
            <span className="field-hint" role="status">
              {status}
              {lastSeen && (
                <>
                  {' '}
                  · Last contact{' '}
                  <time dateTime={lastSeen} title={lastSeen}>
                    {formatTime(lastSeen)}
                  </time>
                </>
              )}
            </span>
          </div>
          <div className="browser-account">
            <bdi>{browser.email}</bdi>
            <button className="btn" onClick={browser.devices} aria-haspopup="dialog">
              <Icon name="users" size={15} /> Account & sync
            </button>
          </div>
        </section>
        {browser.alerts && <AlertsOffer alerts={browser.alerts} />}
      </>
    );
  // The name of the computer is of the person, also when it is a word of the app.
  const name = t('Account & sync · {0} · {1}', [browser.device, shown(status)]);
  return (
    <button
      className="nav-btn nav-workspace"
      aria-label={name}
      aria-haspopup="dialog"
      title={name}
      onClick={() => {
        onOpen?.();
        browser.devices();
      }}
    >
      <span className="nav-icon">
        <Icon name="users" />
      </span>
      <span className="nav-btn-label">
        <span>Account & sync</span>
        <span className="nav-device">
          {status} · <bdi>{browser.device}</bdi>
        </span>
      </span>
    </button>
  );
}
interface ShortcutProps {
  home?: boolean;
  /** Closes what the button stands in. The button calls it itself: closed any earlier, such as on
   * the way of a tap to the button, the button is gone before the tap reaches it. */
  onOpen?: (() => void) | undefined;
}
export function WorkspaceShortcut({
  home = false,
  onOpen,
}: ShortcutProps): React.JSX.Element | null {
  const browser = pairedBrowser();
  return browser ? (
    <BrowserStatus browser={browser} home={home} onOpen={onOpen} />
  ) : (
    <LocalShortcut home={home} onOpen={onOpen} />
  );
}
function LocalShortcut({
  home = false,
  onOpen,
}: ShortcutProps): React.JSX.Element | null {
  const summary = useAppStore((s) => s.workspaceSummary);
  const [upgrade, setUpgrade] = useState<{ id: string; options: Automatic }>();
  const [saving, setSaving] = useState(false);
  const [issue, setIssue] = useState('');
  async function enableSync(): Promise<void> {
    if (!upgrade || saving) return;
    setSaving(true);
    try {
      const result = await getBackend().workspaceAction({
        type: 'configure',
        expectedDevice: upgrade.id,
        automatic: upgrade.options,
      });
      showConnection(result);
      setUpgrade(undefined);
      if (result.connected)
        showConnection(await getBackend().workspaceAction({ type: 'sync' }));
    } catch (error) {
      setIssue(errorMessage(error));
    } finally {
      setSaving(false);
    }
  }
  const settings = useAppStore((s) => s.view === 'settings');
  useEffect(() => {
    // The sidebar reads local status only. General settings already refreshes
    // it during pairing and after each change, and owns the private code.
    if (home || settings) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const refresh = async (): Promise<void> => {
      try {
        const view = await getBackend().workspaceAction({ type: 'status' });
        if (stopped) return;
        showConnection(view);
        if (
          !view.connected &&
          !view.code &&
          (!view.workspace.deviceId || view.workspace.paused)
        )
          return;
      } catch {
        if (stopped) return;
        useAppStore.setState({ workspaceSummary: null });
      }
      timer = setTimeout(() => void refresh(), 10000);
    };
    void refresh();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [home, settings]);
  if (!summary) return null;
  const { account, lastSync, legacyDevice } = summary;
  const waiting = summary.waiting ?? 0;
  const connected = summary.connected && waiting === 0;
  const status =
    waiting === 0
      ? summary.status
      : waiting === 1
        ? 'A browser asks for access'
        : `${String(waiting)} browsers ask for access`;
  const manage = (): void => {
    onOpen?.();
    const store = useAppStore.getState();
    store.setPendingSettingsSection('settings-connected');
    store.setView('settings');
  };
  const title = account ? status + ' · ' + account : status;
  const icon = (
    <Icon name={waiting > 0 ? 'alert' : connected ? 'checkCircle' : 'users'} />
  );
  if (!home)
    return (
      <button
        className="nav-btn nav-workspace"
        onClick={manage}
        aria-label={title}
        title={title}
      >
        <span className="nav-icon" aria-hidden="true">
          {icon}
        </span>
        <span className="nav-btn-label">
          <span>{status}</span>
          {account && <bdi className="nav-device">{account}</bdi>}
        </span>
      </button>
    );
  const pairing = status === 'Pairing';
  return (
    <section className="home-workspace" aria-label="Account and sync">
      {icon}
      <div>
        <strong>
          {account ? (
            <bdi>{account}</bdi>
          ) : pairing ? (
            'Pairing in progress'
          ) : (
            'Online workspace'
          )}
        </strong>
        <span className="field-hint">
          {account ? (
            <>
              {status} ·{' '}
              {lastSync === null
                ? 'No sync yet'
                : 'Last sync ' + formatTime(new Date(lastSync).toISOString())}
            </>
          ) : pairing ? (
            'Check the account and confirm on this computer.'
          ) : (
            'Sign in from your browser. Choose which drafts and run progress to share.'
          )}
        </span>
      </div>
      {legacyDevice && (
        <button
          className="btn btn-primary"
          onClick={() => {
            setIssue('');
            setUpgrade({ id: legacyDevice, options: everything });
          }}
        >
          Set up automatic sync
        </button>
      )}
      {upgrade && upgrade.id === summary.legacyDevice && (
        <Modal
          label="Keep this computer in sync"
          onClose={() => setUpgrade(undefined)}
          closeDisabled={saving}
        >
          <h2 className="modal-title">Keep this computer in sync</h2>
          <div className="modal-body">
            <p>
              Connected to <bdi>{account}</bdi>. Choose once for this computer. This
              replaces earlier version-specific permissions. Stopped workflows stay
              excluded.
            </p>
            <SyncChoices
              options={upgrade.options}
              disabled={saving}
              onChange={(options) => setUpgrade({ ...upgrade, options })}
            />
            {issue && <Notice variant="error">{issue}</Notice>}
          </div>
          <div className="modal-footer">
            <button
              className="btn"
              disabled={saving}
              onClick={() => setUpgrade(undefined)}
            >
              Cancel
            </button>
            <button
              className="btn btn-primary"
              disabled={saving}
              onClick={() => void enableSync()}
            >
              Keep in sync
            </button>
          </div>
        </Modal>
      )}
      <button className="btn" onClick={manage}>
        {waiting > 0
          ? 'Review'
          : account
            ? 'Manage sync'
            : pairing
              ? 'Continue pairing'
              : 'Sign in & sync'}
      </button>
      {!account && (
        <details>
          <summary>How to pair this computer</summary>
          <PairingSteps />
        </details>
      )}
    </section>
  );
}

function linkStatus(link: SharedLink, view: WorkspaceView, delayed: boolean): string {
  if (view.workspace.allowed?.runs === false && link.grant.canWatch)
    return 'Progress paused on web';
  if (link.suspended)
    return view.workspace.automatic && !view.workspace.exceptions?.includes(link.localId)
      ? 'Automatic sync suspended'
      : 'Sharing suspended · Preview and share again';
  if (link.outlineRemoved) return 'Online copy removed · Progress only';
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
  if (view.workspace.allowed?.runs === false)
    return 'Run updates paused. Resume in Connected devices on the web.';
  if (!view.connected && !view.workspace.paused && view.credentialsDeclined)
    return 'Not connected. Choose Reconnect and unlock the credential store. Local work continues.';
  if (!watched)
    return 'Run progress is off. Choose Share progress for a workflow before starting a run.';
  if (!view.connected && !view.workspace.paused)
    return 'Reconnecting automatically. Keep this computer online and unlock its credential store.';
  if (!view.connected)
    return 'Progress is paused. Choose Resume sharing to send recent updates, including runs started during the pause.';
  if (delayed)
    return 'Your browser may show an older run status. Check your connection and choose Sync now.';
  if (view.endpoint === 'simulation')
    return 'Progress sharing is simulated on this computer.';
  if (view.workspace.accountAccess)
    return 'Keep this computer awake and Orchevia open to follow live steps from another device.';
  return 'Keep Orchevia open. It sends progress for new runs about every 5 seconds. Short runs may first appear as completed.';
}

/** The one question about access when a browser or phone is paired. */
function PairedAccess({
  value,
  possible,
  disabled,
  onChange,
}: {
  value: AccessLevel | 'progress' | null;
  /** False while a sync category is off that the workspace needs. */
  possible: boolean;
  disabled: boolean;
  onChange: (value: AccessLevel | 'progress') => void;
}): React.JSX.Element {
  const group = useId();
  const choices = [
    {
      value: 'progress' as const,
      label: 'Follow progress',
      hint: 'See the names, steps and progress of runs. Nothing on this computer opens.',
    },
    ...ACCESS_LEVELS,
  ];
  return (
    <fieldset className="level-choice" disabled={disabled}>
      <legend>What may this browser do?</legend>
      {choices.map((item) => (
        <label key={item.value}>
          <input
            type="radio"
            name={group}
            checked={value === item.value}
            disabled={!possible && item.value !== 'progress'}
            onChange={() => {
              onChange(item.value);
            }}
          />
          <span>
            <strong>{item.label}</strong>
            <span className="field-hint">{item.hint}</span>
          </span>
        </label>
      ))}
      {!possible && (
        <p className="field-hint">More than progress needs all four sync categories.</p>
      )}
    </fieldset>
  );
}

function describeChanges(before: SharedGraph, after: SharedGraph): string {
  const edits: string[] = [];
  if (before.name !== after.name) edits.push('Workflow renamed');
  const old = new Map(before.steps.map((s) => [s.id, s]));
  for (const next of after.steps) {
    const prev = old.get(next.id);
    if (!prev) edits.push('Added ' + next.label);
    else {
      if (prev.label !== next.label) edits.push(prev.label + ' renamed to ' + next.label);
      if (prev.x !== next.x || prev.y !== next.y) edits.push('Moved ' + next.label);
      if (
        prev.kind !== next.kind ||
        JSON.stringify(prev.condition) !== JSON.stringify(next.condition)
      )
        edits.push('Changed ' + next.label);
    }
    old.delete(next.id);
  }
  for (const step of old.values()) edits.push('Removed ' + step.label);
  if (JSON.stringify(before.edges) !== JSON.stringify(after.edges))
    edits.push('Connections changed');
  if (JSON.stringify(before.inputs) !== JSON.stringify(after.inputs))
    edits.push('Input choices changed');
  return edits.join(' · ') || 'The shared fields match.';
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

const everything: Automatic = {
  scope: { workflows: true, runs: true, schedules: true, preferences: true },
  only: null,
};
/** The address behind the QR code of a page, or null where there is no website. */
function siteLink(view: WorkspaceView, path: string): string | null {
  return view.endpoint?.startsWith('http') === true ? view.endpoint + path : null;
}

/** Whether the computer can give the paired browser access to the workspace. */
function canOpen(view: WorkspaceView): boolean {
  const { browserId, allowed } = view.workspace;
  return (
    view.connected &&
    view.controlsAvailable === true &&
    view.accountBrowsers === true &&
    Boolean(browserId) &&
    allowed != null &&
    Object.values(allowed).every(Boolean)
  );
}

const manual: Automatic = {
  scope: { workflows: false, runs: false, schedules: false, preferences: false },
  only: null,
};
const categories: Record<keyof SyncScope, string> = {
  workflows: 'Workflow outlines and step names',
  runs: 'Run progress and timing',
  schedules: 'Schedule names, times and status',
  preferences: 'Theme and sidebar layout',
};

function PreviewFields({
  id,
  outline,
}: {
  id: string;
  outline: boolean;
}): React.JSX.Element {
  const [preview, setPreview] = useState<SharePreview | null>(null);
  const [issue, setIssue] = useState('');
  if (!outline) return <p>Progress only. No outline will be shared.</p>;
  if (issue) return <p className="field-hint">{issue}</p>;
  if (!preview)
    return (
      <button
        className="btn"
        onClick={() =>
          void getBackend()
            .workspacePreview(id)
            .then(setPreview)
            .catch((error: unknown) => setIssue(errorMessage(error)))
        }
      >
        Inspect fields
      </button>
    );
  if (!preview.outlineAvailable)
    return <p>{preview.reason} No outline will be shared.</p>;
  return <Outline graph={preview.graph} title="Selected fields" />;
}

function SyncChoices({
  options,
  onChange,
  disabled,
}: {
  options: Automatic;
  onChange: (next: Automatic) => void;
  disabled: boolean;
}): React.JSX.Element {
  const workflows = useAppStore((s) => s.workflows);
  const [custom, setCustom] = useState(
    () => options.only !== null || !Object.values(options.scope).every(Boolean),
  );
  const group = useId();
  return (
    <fieldset className="sync-options" disabled={disabled}>
      <legend>What to sync</legend>
      <div className="settings-row">
        <label className="workspace-choice">
          <input
            type="radio"
            name={group}
            checked={!custom}
            onChange={() => {
              setCustom(false);
              onChange(everything);
            }}
          />
          Sync everything
        </label>
        <label className="workspace-choice">
          <input
            type="radio"
            name={group}
            checked={custom}
            onChange={() => setCustom(true)}
          />
          Custom
        </label>
      </div>
      <p className="field-hint">
        Sync everything includes current and future outlines, new run progress, schedules,
        theme and sidebar. The service can read names, labels, choices and timing.
        Commands, prompts, credentials, logs and remote access stay out of sync.
      </p>
      {custom && (
        <>
          {(Object.keys(categories) as (keyof SyncScope)[]).map((k) => (
            <label key={k} className="workspace-choice">
              <input
                type="checkbox"
                checked={options.scope[k]}
                onChange={(e) =>
                  onChange({
                    ...options,
                    scope: { ...options.scope, [k]: e.target.checked },
                  })
                }
              />
              {categories[k]}
            </label>
          ))}
          {(options.scope.workflows || options.scope.runs || options.scope.schedules) && (
            <>
              <label className="workspace-choice">
                <input
                  type="checkbox"
                  checked={options.only === null}
                  onChange={(e) =>
                    onChange({ ...options, only: e.target.checked ? null : [] })
                  }
                />
                All current and future workflows
              </label>
              {options.only !== null && (
                <div className="sync-workflows">
                  {workflows.map((w) => (
                    <label className="workspace-choice" key={w.id}>
                      <input
                        type="checkbox"
                        checked={options.only?.includes(w.id) ?? false}
                        onChange={(e) =>
                          onChange({
                            ...options,
                            only: e.target.checked
                              ? [...(options.only ?? []), w.id]
                              : (options.only ?? []).filter((id) => id !== w.id),
                          })
                        }
                      />
                      <bdi>{w.name}</bdi>
                    </label>
                  ))}
                </div>
              )}
            </>
          )}
        </>
      )}
      {(options.scope.workflows || options.scope.runs) && (
        <details>
          <summary>Preview selected workflows</summary>
          <div className="sync-workflows">
            {workflows
              .filter((w) => options.only === null || options.only.includes(w.id))
              .map((w) => (
                <details key={w.id}>
                  <summary>{w.name}</summary>
                  <PreviewFields id={w.id} outline={options.scope.workflows} />
                </details>
              ))}
          </div>
        </details>
      )}
      <p className="field-hint">
        Sharing resumes automatically. Each computer can share 24 workflows and 64
        schedules. Changes to tool routing need desktop approval.
      </p>
    </fieldset>
  );
}

export function ConnectedWorkspace(): React.JSX.Element {
  const browser = pairedBrowser();
  return browser ? <BrowserStatus browser={browser} settings /> : <LocalWorkspace />;
}
function LocalWorkspace(): React.JSX.Element {
  const workflows = useAppStore((s) => s.workflows);
  const progressDescription = useId();
  const outlineDescription = useId();
  const checkDescription = useId();
  const [choices, setChoices] = useState<Automatic | null>(null);
  const [remote, setRemote] = useState<string[]>([]);
  const [backupIds, setBackupIds] = useState<string[]>([]);
  const [recovery, setRecovery] = useState('');
  const [restoreCode, setRestoreCode] = useState('');
  const [matched, setMatched] = useState('');
  const [starts, setStarts] = useState<StartChoice[]>([]);
  const [shareReports, setShareReports] = useState(false);
  const [editing, setEditing] = useState(false);
  const [level, setLevel] = useState<AccessLevel>('full');
  /** The answer to what the browser that pairs now may do. */
  const [pairLevel, setPairLevel] = useState<AccessLevel | 'progress' | null>(null);
  const [view, setView] = useState<WorkspaceView | null>(null);
  const [checkedAt, setCheckedAt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [issue, setIssue] = useState('');
  const [note, setNote] = useState('');
  const [name, setName] = useState('My computer');
  const [workflowId, setId] = useState('');
  const [preview, setPreview] = useState<SharePreview | null>(null);
  const [selection, setReview] = useState<{
    draft: SharedDraft;
    latest: number;
    fingerprint: string | undefined;
  } | null>(null);
  const review = selection?.draft;
  const [edit, setEdit] = useState(false);
  const [watch, setWatch] = useState(false);
  const [follow, setFollow] = useState(true);
  const [check, setCheck] = useState(false);
  const serial = useRef(0);
  // An answer that comes after the page closed changes nothing any more.
  useEffect(
    () => () => {
      serial.current++;
    },
    [],
  );
  const acting = useRef(0);
  /** `after`: it completes the action before it, whose note stays. */
  const run = useCallback(async (action: WorkspaceAction, after = false) => {
    const asked = action.type !== 'status';
    // A routine look must not discard the answer to what the person asked for.
    if (!asked && acting.current > 0) return;
    const seq = ++serial.current;
    if (asked) {
      acting.current++;
      setBusy(true);
      if (!after) {
        setIssue('');
        setNote('');
      }
    }
    try {
      const result = await getBackend().workspaceAction(action);
      if (seq !== serial.current) return;
      setView(result);
      const pending = useAppStore.getState().pendingOnlineDraft;
      if (pending) {
        useAppStore.setState({ pendingOnlineDraft: null });
        const selected = result.workspace.drafts.find(
          (d) => d.id === pending && !d.deleted,
        );
        if (selected)
          setReview({
            draft: selected,
            latest: selected.revision,
            fingerprint: result.workspace.links.find((l) => l.grant.id === selected.id)
              ?.fingerprint,
          });
        else setIssue('This draft is no longer available.');
      }
      if (result.recoveryKey) {
        setRecovery(result.recoveryKey);
        if (result.backupUnconfirmed)
          setIssue(
            'Upload unconfirmed. Save this key and check for its prefix in web Settings before trying again.',
          );
      }
      if (action.type === 'disconnect' || !result.connected) {
        setRecovery('');
        setRestoreCode('');
      }
      if (action.type === 'restore') {
        setRestoreCode('');
        setNote(
          'Restored separate copies. Review actions, profiles, paths and schedule inputs before running.',
        );
        const store = useAppStore.getState();
        await Promise.all([
          store.refreshWorkflows(),
          store.refreshProfiles(),
          store.refreshAutomations(),
        ]);
      }
      if (
        ['start', 'pairBrowser', 'confirm', 'disconnect', 'cancelBrowser'].includes(
          action.type,
        )
      ) {
        setRemote([]);
        setStarts([]);
        setMatched('');
        setPairLevel(null);
        setShareReports(false);
      }
      showConnection(result);
      setCheckedAt(Date.now());
      if (action.type === 'applyVersion') {
        setReview(null);
        setNote(
          action.draft.revision < action.latest
            ? 'Restored this version. The next sync will publish it as a new version.'
            : 'Updated the current workflow. Your local tool settings were kept for matching steps.',
        );
      }
      if (action.type === 'rejectVersion' || action.type === 'deleteDraft') {
        setReview(null);
        setNote(
          action.type === 'rejectVersion'
            ? 'Rejected the changes. The online outline matches this computer again.'
            : 'Deleted the online draft. Local workflows are unchanged.',
        );
      }
      if (result.imported) {
        setReview(null);
        await useAppStore.getState().refreshWorkflows();
        setNote(
          'Saved a separate copy in Workflows. Review local bindings before running it.',
        );
      }
      if (
        action.type === 'configure' ||
        action.type === 'confirm' ||
        action.type === 'disconnect'
      ) {
        setChoices(null);
        setEditing(false);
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
      if (asked) acting.current--;
      if (seq === serial.current) setBusy(false);
    }
  }, []);
  const reconnecting = !!view?.workspace.deviceId && !view.workspace.paused;
  useEffect(() => {
    if (busy) return;
    const refresh = (): void => {
      void run({ type: 'status' });
    };
    const first = setTimeout(refresh, 0);
    const timer =
      view?.connected || view?.code || reconnecting
        ? setInterval(refresh, 3000)
        : undefined;
    return () => {
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [busy, run, view?.connected, view?.code, reconnecting]);
  const send = (a: WorkspaceAction) => () => {
    void run(a);
  };
  const data = view?.workspace;
  const linked = !!data?.deviceId;
  const simulation = view?.endpoint === 'simulation';
  const openSignIn = view?.endpoint && !simulation && !linked && !view.claim && (
    <button
      className={view.code ? 'btn btn-ghost' : 'btn'}
      disabled={busy}
      onClick={send({ type: 'openSignIn' })}
    >
      Sign in with browser
    </button>
  );
  const delayed = syncDelayed(view, checkedAt);
  const lastSync = view && inSyncAt(view);
  const warning = linked && (!view?.connected || !!view.issue || delayed);
  const prior = data?.links.find((l) => l.localId === workflowId);
  const eligibleLinks =
    data?.links.filter(
      (l) =>
        l.grant.canEdit &&
        l.grant.canWatch &&
        l.grant.revision > 0 &&
        !l.pending &&
        !l.suspended &&
        !l.conflict,
    ) ?? [];
  const selectedGrants = eligibleLinks
    .map((l) => l.grant.id + '.' + String(l.grant.revision))
    .filter((id) => remote.includes(id));
  // The relay also returns our own uploads and drafts from other computers.
  // A matching name alone cannot establish an earlier local version.
  const comparison = (draft: SharedDraft): SharedLink | undefined =>
    data?.links.find(
      (link) =>
        link.grant.id === draft.id &&
        (link.conflict ||
          (link.grant.revision > 0 && link.grant.revision < draft.revision)),
    );
  const latestDraft = data?.drafts.find((d) => d.id === review?.id && !d.deleted);
  const retained = data?.history?.filter((d) => d.id === review?.id) ?? [];
  const historical = !!selection && selection.draft.revision < selection.latest;
  const changedDuringReview =
    selection &&
    (selection.latest !== latestDraft?.revision ||
      selection.fingerprint !==
        data?.links.find((l) => l.grant.id === selection.draft.id)?.fingerprint);
  const link = data?.links.find((l) => l.grant.id === review?.id);
  const current = review && (historical ? link : comparison(review));
  const saveStatus = useAppStore(
    (s) => link && s.workflowSaveStates[link.localId]?.status,
  );
  const unsaved = saveStatus === 'saving' || saveStatus === 'error';
  const canDecide =
    !changedDuringReview &&
    view?.connected &&
    !data?.paused &&
    data?.allowed?.workflows !== false;
  const draftTitle = historical
    ? 'Version history'
    : current
      ? 'Review online changes'
      : 'Online draft';
  const canApply =
    canDecide &&
    !unsaved &&
    current &&
    current.grant.canEdit &&
    !current.suspended &&
    !current.pending;
  const reject = async (): Promise<void> => {
    if (!review || historical || !canDecide || (link && !canApply)) return;
    const confirmed = await confirmDialog(
      link
        ? {
            title: 'Reject online changes?',
            message:
              'Publish the saved desktop outline as the latest online version. The previous version stays in history. Your desktop workflow stays as it is.',
            confirmLabel: 'Reject changes',
            danger: true,
          }
        : {
            title: 'Delete online draft?',
            message:
              'This draft has no linked workflow on this computer. Deleting it removes it from the online workspace for every device. Local workflows stay as they are.',
            confirmLabel: 'Delete online draft',
            danger: true,
          },
    );
    if (!confirmed) return;
    const latestSave =
      link && useAppStore.getState().workflowSaveStates[link.localId]?.status;
    if (latestSave === 'saving' || latestSave === 'error') {
      setIssue('Save your local changes before deciding.');
      return;
    }
    const result = await run(
      link
        ? { type: 'rejectVersion', draft: review, fingerprint: link.fingerprint }
        : { type: 'deleteDraft', draft: review },
    );
    // A conflict is also a reason to refresh. Keep its explanation, and
    // invalidate the comparison immediately if the service has a newer draft.
    if (result?.connected !== false) await run({ type: 'sync' }, true);
  };
  const applyVersion = async (): Promise<void> => {
    if (!selection || !review || !current || !latestDraft || !canApply) return;
    const accepted = await run({
      type: 'applyVersion',
      draft: review,
      fingerprint: current.fingerprint,
      latest: selection.latest,
      restore: historical,
    });
    if (accepted?.connected) await run({ type: 'sync' }, true);
    else if (!accepted) await run({ type: 'status' });
  };
  const previewShare = async (): Promise<void> => {
    setIssue('');
    setNote('');
    setBusy(true);
    try {
      const result = await getBackend().workspacePreview(workflowId);
      setEdit(!!prior?.grant.canEdit && result.outlineAvailable && !prior.suspended);
      setFollow(true);
      setWatch(!!prior?.grant.canWatch && !prior.suspended);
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
      follow: follow && (edit || watch),
      selection: {
        workflowId,
        fingerprint: preview.fingerprint,
        canEdit: edit,
        canCheck: check,
        canWatch: watch,
        keepBoth: !!prior?.conflict,
      },
    });
    if (accepted?.connected) await run({ type: 'sync' }, true);
  };
  const options = choices ?? everything;
  const everyCategory = linked
    ? !!data.allowed && Object.values(data.allowed).every(Boolean)
    : Object.values(options.scope).every(Boolean);
  // An older service cannot open the workspace, so there is nothing to ask.
  const limitedPairing = !everyCategory || pairLevel === 'progress';
  const asksLevel = view?.controlsAvailable === true;
  const selectable = workflows.filter(
    (w) =>
      options.scope.workflows &&
      options.scope.runs &&
      (options.only === null || options.only.includes(w.id)),
  );
  const approved = Object.keys(data?.starts ?? {});
  const fullAccess = data?.accountAccess ?? data?.workspaceAccess;
  const grant = data?.accountAccess;
  const fullWarning = (chosen: AccessLevel): string =>
    'The paired browser gets “' +
    accessLabel(chosen) +
    '” now. Every other browser that signs in to ' +
    (view?.claim ?? data?.account ?? 'your account') +
    ' waits until you compare its code here and choose what it may do. A browser with full control can run commands with your permissions even when you are away, and read and change private workflows, history, files, settings and automations. The workspace service delivers the page in your browser, so allow this only if you trust it.';
  const allowFull = async (): Promise<void> => {
    if (
      !data?.browserId ||
      !(await confirmDialog({
        title: fullAccess ? 'Include other browsers?' : 'Allow full workspace?',
        message: fullAccess
          ? 'This replaces the original browser grant and discards its queued edits. Sync any pending changes first. ' +
            fullWarning(level)
          : fullWarning(level),
        confirmLabel: 'Allow access',
        danger: true,
      }))
    )
      return;
    await changeAccess({
      type: 'browserAccess',
      device: data.deviceId,
      browser: data.browserId,
      full: true,
      enabled: true,
      level,
    });
  };
  const changeAccess = async (action: WorkspaceAction): Promise<void> => {
    const updated = await run(action);
    // Granting access needs its key. Other changes do not ask for one again.
    const unlock = 'enabled' in action && action.enabled;
    if (updated?.connected) await run({ type: 'sync', unlock }, true);
  };
  /** Give the browser that was just paired what the person chose for it. */
  const openTo = async (chosen: AccessLevel, first?: WorkspaceView): Promise<void> => {
    let latest = first;
    setBusy(true);
    // The service reports what it supports a moment after the pairing.
    for (let i = 0; i < 8 && (latest === undefined || !canOpen(latest)); i++) {
      if (i > 0) await new Promise((resolve) => setTimeout(resolve, 1500));
      latest = await getBackend()
        .workspaceAction({ type: 'status' })
        .catch(() => undefined);
    }
    setBusy(false);
    if (latest === undefined || !canOpen(latest)) {
      setNote(
        'The browser is paired. Choose Allow next to Full workspace to let it use this workspace.',
      );
      return;
    }
    await changeAccess({
      type: 'browserAccess',
      device: latest.workspace.deviceId,
      browser: latest.workspace.browserId ?? '',
      full: true,
      enabled: true,
      level: chosen,
    });
  };
  const configure = async (): Promise<void> => {
    const chosen = view?.claim && everyCategory ? pairLevel : null;
    const next = choices ?? (linked ? (data.automatic ?? manual) : everything);
    const accepted = await run(
      view?.claim
        ? {
            type: 'confirm',
            account: view.claim,
            automatic: next,
            browserId: view.verification ?? '',
            // A level covers both. These choices are for limited sharing only.
            reports: chosen === null && shareReports && next.scope.runs,
            starts:
              chosen === null && view.controlsAvailable
                ? starts.filter((c) =>
                    selectable.some(
                      (w) => w.id === c.workflowId && c.updatedAt === w.updatedAt,
                    ),
                  )
                : [],
          }
        : { type: 'configure', automatic: next, expectedDevice: data?.deviceId ?? '' },
    );
    if (accepted?.connected) {
      const synced = await run({ type: 'sync' }, true);
      if (chosen !== null && chosen !== 'progress') await openTo(chosen, synced);
      if (accepted.workspace.deviceId && view?.claim)
        useAppStore.getState().setPendingSettingsSection('settings-connected');
    }
  };
  const pairLink =
    view?.code && !view.claim ? siteLink(view, '/app#pair=' + view.code) : null;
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
    <section
      id="settings-connected"
      tabIndex={-1}
      className="settings-card connected-workspace"
      aria-label="Connected devices"
    >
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
      {view?.endpoint && !simulation && !linked && (
        <>
          {!view.claim && (
            <p>
              Sign in to <strong>{view.endpoint}</strong>, then get a pairing code here.
            </p>
          )}
          {!view.claim && (
            <details>
              <summary>How to pair this computer</summary>
              <PairingSteps current={view.code ? 3 : 0} />
            </details>
          )}
        </>
      )}
      {view?.endpoint && !linked && !view.code && (
        <>
          <div className="settings-row">
            {openSignIn}
            <input
              aria-label="Computer name"
              className="input"
              value={name}
              maxLength={48}
              onChange={(e) => setName(e.target.value)}
            />
            <button
              className="btn btn-primary"
              disabled={busy || !name.trim()}
              onClick={send({ type: 'start', name })}
            >
              Connect this computer
            </button>
          </div>
        </>
      )}
      {view?.code && (
        <>
          {!view.claim && (
            <>
              {pairLink !== null && (
                <div className="pair-qr">
                  <QrCode
                    text={pairLink}
                    label="Pairing link for the camera of a phone"
                  />
                  <p>
                    <strong>Pair a phone:</strong> scan this with its camera, sign in and
                    compare the numbers. Answer on the phone first, then confirm here.
                  </p>
                </div>
              )}
              <p>
                {pairLink === null ? 'Enter' : 'Or enter'} this code in the website’s{' '}
                <strong>Connected devices</strong>. Keep it private.
              </p>
              <div className="settings-row">
                <code className="workspace-code">{view.code}</code>
                {!simulation && !view.claim && (
                  <CopyButton text={view.code} label="Copy code" />
                )}
                {view.expires && (
                  <span title={new Date(view.expires).toISOString()}>
                    Expires {formatTime(new Date(view.expires).toISOString())}
                  </span>
                )}
              </div>
            </>
          )}
          {view.claim && (
            <div className="workspace-group">
              <p>
                Confirm{' '}
                <strong>
                  <bdi>{view.claim}</bdi>
                </strong>{' '}
                only if you started this request.
              </p>
              {simulation ? (
                <p>Simulated browser pairing</p>
              ) : (
                <label className="workspace-choice">
                  <input
                    type="checkbox"
                    checked={!!matched && matched === view.verification}
                    onChange={(e) =>
                      setMatched(e.target.checked ? (view.verification ?? '') : '')
                    }
                  />
                  <span>
                    These numbers match the website{' '}
                    <code className="workspace-code">
                      {view.verification?.match(/.{4}/g)?.join(' ')}
                    </code>
                  </span>
                </label>
              )}
              {asksLevel && (
                <PairedAccess
                  value={everyCategory ? pairLevel : 'progress'}
                  possible={everyCategory}
                  disabled={busy}
                  onChange={setPairLevel}
                />
              )}
              {asksLevel && everyCategory && (pairLevel ?? 'progress') !== 'progress' && (
                <Notice inline variant="warn">
                  {fullWarning(pairLevel as AccessLevel)}
                </Notice>
              )}
              {linked ? (
                <p>
                  This browser will replace the previous one for reports and web runs.
                  Your current sharing choices will carry over.
                </p>
              ) : (
                <>
                  <SyncChoices options={options} onChange={setChoices} disabled={busy} />
                  {options.scope.runs && (!asksLevel || limitedPairing) && (
                    <fieldset className="sync-options" disabled={busy}>
                      <legend>Browser access · optional</legend>
                      <label className="workspace-choice">
                        <input
                          type="checkbox"
                          checked={shareReports}
                          onChange={(e) => setShareReports(e.target.checked)}
                        />{' '}
                        Share encrypted reports
                      </label>
                      <p className="field-hint">
                        The paired browser can read final output from successful shared
                        runs. Reports can include private text.
                      </p>
                      {view.controlsAvailable && selectable.length > 0 && (
                        <>
                          <h3>Run from the website</h3>
                          <p className="field-hint">
                            Only selected workflows can start with their saved defaults.
                            Runs can use local tools and incur costs. You can turn this
                            off here at any time.
                          </p>
                          <div className="sync-workflows">
                            {selectable.map((w) => (
                              <label key={w.id} className="workspace-choice">
                                <input
                                  type="checkbox"
                                  checked={starts.some(
                                    (c) =>
                                      c.workflowId === w.id &&
                                      c.updatedAt === w.updatedAt,
                                  )}
                                  onChange={(e) => {
                                    const rest = starts.filter(
                                      (c) => c.workflowId !== w.id,
                                    );
                                    setStarts(
                                      e.target.checked
                                        ? [
                                            ...rest,
                                            { workflowId: w.id, updatedAt: w.updatedAt },
                                          ]
                                        : rest,
                                    );
                                  }}
                                />
                                <bdi>{w.name}</bdi>
                              </label>
                            ))}
                          </div>
                        </>
                      )}
                    </fieldset>
                  )}
                </>
              )}
            </div>
          )}
          <div className="settings-row">
            {view.claim ? (
              <button
                className="btn btn-primary"
                disabled={
                  busy ||
                  (!simulation && (!matched || matched !== view.verification)) ||
                  (asksLevel && everyCategory && pairLevel === null)
                }
                onClick={() => void configure()}
              >
                Confirm pairing
              </button>
            ) : (
              <button
                className="btn"
                disabled={busy}
                onClick={send({ type: 'sync', unlock: true })}
              >
                {simulation ? 'Simulate entering code' : 'Check pairing'}
              </button>
            )}
            {openSignIn}
            <button
              className="btn btn-ghost"
              disabled={busy}
              onClick={send({ type: linked ? 'cancelBrowser' : 'disconnect' })}
            >
              Cancel pairing
            </button>
          </div>
        </>
      )}
      {linked && view && !view.code && (
        <>
          <div className="workspace-overview">
            <div className="workspace-identity">
              <p className="workspace-account">
                <bdi>{data.account}</bdi>
                {lastSync !== null ? (
                  <span title={new Date(lastSync).toISOString()}>
                    Last sync {formatTime(new Date(lastSync).toISOString())}
                  </span>
                ) : (
                  <span>No sync yet</span>
                )}
              </p>
              <p className="field-hint" role="status" aria-label="Run progress">
                {progressHint(view, delayed)}
              </p>
            </div>
            <div className="settings-row connection-actions">
              {view.endpoint && !simulation && (
                <button
                  className="btn btn-primary"
                  disabled={busy}
                  onClick={send({ type: 'openSignIn' })}
                >
                  Open workspace in browser
                </button>
              )}
              {view.connected && (
                <button
                  className="btn"
                  disabled={busy}
                  onClick={send({ type: 'sync', unlock: true })}
                >
                  Sync now
                </button>
              )}
              {!view.connected && !data.paused && view.credentialsDeclined && (
                <button
                  className="btn"
                  disabled={busy}
                  onClick={send({ type: 'resume' })}
                >
                  Reconnect
                </button>
              )}
              <button
                className="btn"
                disabled={busy}
                onClick={send({ type: data.paused ? 'resume' : 'pause' })}
              >
                {data.paused ? 'Resume sharing' : 'Pause sharing'}
              </button>
              <button
                className="btn btn-ghost danger-hover"
                disabled={busy}
                onClick={() => void forget()}
              >
                Disconnect
              </button>
            </div>
          </div>
          {!data.browserId && view.connected && (
            <div className="workspace-access">
              <strong>Pair this browser once</strong>
              <p>
                Keep this connection and add automatic access to shared reports and
                approved web runs.
              </p>
              <button
                className="btn btn-primary"
                disabled={busy}
                onClick={send({ type: 'pairBrowser' })}
              >
                Pair browser
              </button>
            </div>
          )}
          <div
            className={
              'workspace-panels' + (grant && view.members ? ' panels-stacked' : '')
            }
          >
            {data.browserId && (
              <div className="workspace-access access-settings">
                <h3>
                  <Icon name="users" /> Browser access
                </h3>
                {grant && view.members && (
                  <BrowserList
                    members={view.members}
                    grant={grant}
                    busy={busy}
                    act={changeAccess}
                    link={siteLink(
                      view,
                      '/app?computer=' + encodeURIComponent(data.deviceId),
                    )}
                    account={data.account}
                  />
                )}
                <div className="browser-grants">
                  {(fullAccess ? [true] : [true, false]).map((full) => {
                    const enabled = Boolean(full ? fullAccess : data.inputAccess);
                    const label = full ? 'Full workspace' : 'Run inputs and options';
                    const restricted =
                      full &&
                      (!data.allowed || !Object.values(data.allowed).every(Boolean));
                    return (
                      <div
                        className="settings-row access-row"
                        key={label}
                        data-enabled={enabled}
                      >
                        <div>
                          <b>
                            {label} · {enabled ? 'On' : 'Off'}
                          </b>
                          <p className="field-hint">
                            {full
                              ? enabled
                                ? 'Approved browsers use this workspace as far as you allow each of them. Revoking keeps any valid limited permissions.'
                                : 'Use this workspace from your phone or another computer. You approve each browser and choose what it may do.'
                              : 'Let the browser enter inputs and override limits for workflows you allow under Remote controls.'}
                          </p>
                          {full && !view.accountBrowsers && view.connected && (
                            <p className="field-hint">
                              Signed-in browsers need an updated workspace service.
                            </p>
                          )}
                          {restricted && (
                            <p className="field-hint">
                              Allow all four sync categories on the website first.
                            </p>
                          )}
                        </div>
                        <button
                          className="btn"
                          disabled={
                            busy ||
                            (!enabled &&
                              (restricted ||
                                (full && !view.accountBrowsers) ||
                                !view.connected ||
                                !view.controlsAvailable))
                          }
                          onClick={() => {
                            void (async () => {
                              if (full && !enabled) return allowFull();
                              if (
                                full &&
                                enabled &&
                                !(await confirmDialog({
                                  title: 'Revoke full workspace?',
                                  message:
                                    'This stops Full workspace on all browsers and discards queued changes. Started runs continue. Valid limited permissions and encrypted report sharing stay as configured.',
                                  confirmLabel: 'Revoke access',
                                  danger: true,
                                }))
                              )
                                return;
                              if (
                                !enabled &&
                                !(await confirmDialog({
                                  title: 'Allow run inputs and options?',
                                  message:
                                    'Check browser ' +
                                    (data.browserId ?? '') +
                                    ' on ' +
                                    data.account +
                                    '. ' +
                                    'The paired browser will see input fields and defaults for workflows allowed to run. It can supply arbitrary input, choose run memory and override limits. Inputs can affect local commands.',
                                  confirmLabel: 'Allow access',
                                  danger: true,
                                }))
                              )
                                return;
                              await changeAccess({
                                type: 'browserAccess',
                                device: data.deviceId,
                                browser: data.browserId ?? '',
                                full,
                                enabled: !enabled,
                              });
                            })();
                          }}
                        >
                          {full
                            ? enabled
                              ? 'Revoke full workspace'
                              : 'Allow full workspace'
                            : enabled
                              ? 'Revoke run inputs and options'
                              : 'Allow run inputs and options'}
                        </button>
                      </div>
                    );
                  })}
                </div>
                {!grant && !!view.accountBrowsers && !!view.controlsAvailable && (
                  <LevelChoice
                    name="paired-level"
                    label="With Full workspace, the paired browser may"
                    value={level}
                    disabled={busy}
                    onChange={setLevel}
                  />
                )}
                {fullAccess && !grant && (
                  <div className="settings-row">
                    <p>
                      Only the originally paired browser has Full workspace. To let others
                      ask for access, save pending changes before replacing this grant.
                    </p>
                    <button
                      className="btn"
                      disabled={
                        busy ||
                        !view.connected ||
                        !view.controlsAvailable ||
                        !view.accountBrowsers
                      }
                      onClick={() => void allowFull()}
                    >
                      Include other browsers
                    </button>
                  </div>
                )}
                {!fullAccess && (
                  <>
                    <details>
                      <summary>
                        Remote controls ·{' '}
                        {approved.length ? String(approved.length) + ' allowed' : 'Off'}
                      </summary>
                      <p className="field-hint">
                        Run selected workflows from the paired browser{' '}
                        {data.inputAccess
                          ? 'with inputs and options'
                          : 'with saved defaults'}
                        . Runs use local tools and may incur costs. Changes to executable
                        steps require your permission again.
                      </p>
                      {!view.controlsAvailable && (
                        <p className="field-hint">
                          Remote runs are paused. The service must allow them, with
                          outlines and progress enabled.
                        </p>
                      )}
                      {!eligibleLinks.length && (
                        <p className="field-hint">
                          Share a workflow’s outline and progress to allow web runs.
                        </p>
                      )}
                      <div className="sync-workflows">
                        {data.links
                          .filter(
                            (l) =>
                              eligibleLinks.includes(l) || approved.includes(l.localId),
                          )
                          .map((l) => {
                            const allowed = approved.includes(l.localId);
                            const workflow = workflows.find((w) => w.id === l.localId);
                            return (
                              <label className="workspace-choice" key={l.localId}>
                                <input
                                  type="checkbox"
                                  checked={allowed}
                                  disabled={
                                    busy ||
                                    !workflow ||
                                    (!allowed &&
                                      (!view.controlsAvailable || !view.connected))
                                  }
                                  onChange={(e) => {
                                    if (workflow)
                                      void changeAccess({
                                        type: 'startAccess',
                                        device: data.deviceId,
                                        choice: {
                                          workflowId: l.localId,
                                          updatedAt: workflow.updatedAt,
                                        },
                                        enabled: e.target.checked,
                                      });
                                  }}
                                />
                                <bdi>{l.graph.name}</bdi>
                                {!eligibleLinks.includes(l) && ' · Paused'}
                              </label>
                            );
                          })}
                      </div>
                      <details>
                        <summary>
                          Temporary actions · {view.controlUntil ? 'On' : 'Off'}
                        </summary>
                        {view.controlUntil ? (
                          <div className="settings-row">
                            <p>
                              Until{' '}
                              {formatTime(new Date(view.controlUntil).toISOString())} or
                              restart.
                            </p>
                            <button
                              className="btn"
                              disabled={busy}
                              onClick={() => void changeAccess({ type: 'disarm' })}
                            >
                              End temporary access
                            </button>
                          </div>
                        ) : (
                          <>
                            <p className="field-hint">
                              Separately allow decisions on approvals, cancellations and
                              schedule actions for up to 12 hours.
                            </p>
                            {eligibleLinks.map((l) => (
                              <label className="workspace-choice" key={l.grant.id}>
                                <input
                                  type="checkbox"
                                  checked={remote.includes(
                                    l.grant.id + '.' + String(l.grant.revision),
                                  )}
                                  onChange={(e) =>
                                    setRemote(
                                      e.target.checked
                                        ? [
                                            ...remote,
                                            l.grant.id + '.' + String(l.grant.revision),
                                          ]
                                        : remote.filter(
                                            (id) =>
                                              id !==
                                              l.grant.id + '.' + String(l.grant.revision),
                                          ),
                                    )
                                  }
                                />
                                {l.graph.name} · v{l.grant.revision}
                              </label>
                            ))}
                            <button
                              className="btn"
                              disabled={
                                busy || !view.controlsAvailable || !selectedGrants.length
                              }
                              onClick={() =>
                                void (async () => {
                                  if (
                                    await confirmDialog({
                                      title: 'Allow remote actions for 12 hours?',
                                      message:
                                        'The paired browser can cancel runs, decide approvals and manage schedules for these workflows. This includes running schedules with saved inputs.',
                                      confirmLabel: 'Allow temporary actions',
                                      danger: true,
                                    })
                                  ) {
                                    const granted = await run({
                                      type: 'arm',
                                      grants: selectedGrants,
                                    });
                                    if (granted?.connected)
                                      await run({ type: 'sync' }, true);
                                  }
                                })()
                              }
                            >
                              Allow temporary actions
                            </button>
                          </>
                        )}
                      </details>
                    </details>
                    <details>
                      <summary>Change paired browser</summary>
                      <p className="field-hint">
                        Pair another browser if you switched devices or cleared site data.
                        The previous browser loses access to new reports and runs.
                      </p>
                      <button
                        className="btn"
                        disabled={busy || !view.connected}
                        onClick={send({ type: 'pairBrowser' })}
                      >
                        Pair browser
                      </button>
                    </details>
                  </>
                )}
              </div>
            )}
            <div className="workspace-access access-settings">
              <div className="workspace-group sharing-settings">
                <h3>
                  <Icon name="shield" /> Sync permissions
                </h3>
                {editing ? (
                  <>
                    <SyncChoices
                      options={choices ?? data.automatic ?? manual}
                      onChange={setChoices}
                      disabled={busy}
                    />
                    <p className="field-hint">
                      Saving replaces one-version shares and ends temporary controls.
                      Stopped and restored workflows stay excluded until you include them.
                    </p>
                    <div className="settings-row">
                      <button
                        className="btn btn-primary"
                        disabled={busy}
                        onClick={() => void configure()}
                      >
                        Save permissions
                      </button>
                      <button
                        className="btn"
                        disabled={busy}
                        onClick={() => {
                          setChoices(null);
                          setEditing(false);
                        }}
                      >
                        Cancel
                      </button>
                    </div>
                  </>
                ) : (
                  <>
                    {data.automatic &&
                    Object.values(data.automatic.scope).some(Boolean) ? (
                      <ul className="sync-summary">
                        {(Object.keys(categories) as (keyof SyncScope)[])
                          .filter((k) => data.automatic?.scope[k])
                          .map((k) => (
                            <li key={k} data-paused={data.allowed?.[k] === false}>
                              <Icon
                                name={
                                  data.allowed?.[k] === false ? 'clock' : 'checkCircle'
                                }
                              />
                              {categories[k]}
                              {data.allowed?.[k] === false ? ' (paused on web)' : ''}
                            </li>
                          ))}
                      </ul>
                    ) : (
                      <p className="field-hint">
                        {data.automatic
                          ? 'Automatic sync off'
                          : 'Per-workflow sharing only'}
                      </p>
                    )}
                    <button
                      className="btn"
                      disabled={busy}
                      onClick={() => setEditing(true)}
                    >
                      Change sync permissions
                    </button>
                  </>
                )}
                {!!data.skipped && (
                  <Notice inline variant="warn">
                    {data.skipped} skipped. Check names and outline limits, or choose
                    fewer workflows.
                  </Notice>
                )}
              </div>
              {(data.browserId || data.reports) && (
                <div className="settings-row access-row" data-enabled={!!data.reports}>
                  <div>
                    <strong>Encrypted reports · {data.reports ? 'On' : 'Off'}</strong>
                    <small>
                      {data.reports
                        ? 'Open Runs → Report on the paired browser. Stopping removes reports at the next sync.'
                        : 'Share final output from successful runs, including recent ones. It can contain private text.'}
                    </small>
                    {/* The list above names every browser once they all have access. */}
                    {data.browserId && !grant && (
                      <small>
                        Paired browser ID · <code>{data.browserId}</code>
                      </small>
                    )}
                  </div>
                  <button
                    className="btn"
                    disabled={
                      busy || (!data.reports && (!view.connected || !data.browserId))
                    }
                    onClick={() =>
                      void changeAccess({
                        type: 'reports',
                        device: data.deviceId,
                        enabled: !data.reports,
                      })
                    }
                  >
                    {data.reports ? 'Stop sharing reports' : 'Share encrypted reports'}
                  </button>
                </div>
              )}
            </div>
          </div>
          {!!data.skippedSchedules && (
            <Notice inline variant="warn">
              {data.skippedSchedules === 1
                ? '1 schedule was left out.'
                : `${String(data.skippedSchedules)} schedules were left out.`}{' '}
              Check the names of the schedules and workflows, or choose at most 64
              schedules.
            </Notice>
          )}
          {view.connected && !simulation && (
            <details>
              <summary>Transfer setup to another computer</summary>
              <p className="field-hint">
                Create an encrypted copy of selected workflows, including commands,
                prompts and defaults, plus the AI profiles they use and related schedules.
                Connect AI programs of your own again after the restore. Remove embedded
                secrets first. Logins, run history, permission grants, schedule inputs and
                local tool bindings stay here.
              </p>
              <div className="sync-workflows">
                <label className="workspace-choice">
                  <input
                    type="checkbox"
                    checked={!!workflows.length && workflows.length === backupIds.length}
                    onChange={(e) =>
                      setBackupIds(e.target.checked ? workflows.map((w) => w.id) : [])
                    }
                  />
                  Select all workflows
                </label>
                {workflows.map((w) => (
                  <label key={w.id} className="workspace-choice">
                    <input
                      type="checkbox"
                      checked={backupIds.includes(w.id)}
                      onChange={(e) =>
                        setBackupIds(
                          e.target.checked
                            ? [...backupIds, w.id]
                            : backupIds.filter((id) => id !== w.id),
                        )
                      }
                    />
                    {w.name}
                  </label>
                ))}
              </div>
              <button
                className="btn"
                disabled={busy || !backupIds.length || !!recovery}
                onClick={() =>
                  void confirmDialog({
                    title: 'Create an encrypted setup copy?',
                    message:
                      'Save the recovery key somewhere private. Only someone with the key and access to your account can restore the copy.',
                    confirmLabel: 'Create copy',
                  }).then((ok) => {
                    if (ok) void run({ type: 'backup', workflowIds: backupIds });
                  })
                }
              >
                Create encrypted copy
              </button>
              {recovery && (
                <Notice inline variant="warn" onDismiss={() => setRecovery('')}>
                  Save this recovery key before leaving Settings. On the other desktop,
                  open Transfer setup, paste it in Recovery key and choose Restore setup.
                  <div className="settings-row setup-recovery">
                    <code>{recovery}</code>
                    <CopyButton text={recovery} label="Copy recovery key" />
                  </div>
                </Notice>
              )}
              <p className="field-hint">
                On your other paired desktop, enter the recovery key below. Restored
                schedules start paused. No existing workflow is replaced.
              </p>
              <div className="settings-row">
                <input
                  className="input"
                  type="password"
                  autoComplete="off"
                  placeholder="Recovery key"
                  aria-label="Recovery key"
                  value={restoreCode}
                  onChange={(e) => setRestoreCode(e.target.value)}
                />
                <button
                  className="btn"
                  disabled={busy || !restoreCode.trim()}
                  onClick={() =>
                    void confirmDialog({
                      title: 'Restore separate copies?',
                      message:
                        'Only restore a copy you created. Check commands and local paths before using restored workflows.',
                      confirmLabel: 'Restore',
                    }).then((ok) => {
                      if (ok) void run({ type: 'restore', code: restoreCode.trim() });
                    })
                  }
                >
                  Restore setup
                </button>
              </div>
            </details>
          )}
          <details open={simulation || data.links.some((l) => l.suspended || l.conflict)}>
            <summary>Individual workflow permissions</summary>
            <p className="field-hint">
              Shared workflows follow future edits unless you choose one version. Stop
              sharing excludes a workflow from automatic sync. Existing online copies
              remain until removed.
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
            {data.automatic && data.exceptions?.includes(workflowId) && !prior && (
              <button
                className="btn"
                disabled={busy}
                onClick={() =>
                  void run({ type: 'follow', workflowId }).then((v) => {
                    if (v?.connected) void run({ type: 'sync' }, true);
                  })
                }
              >
                Include in automatic sync
              </button>
            )}
            {data.links.map((l) => (
              <div
                className="workspace-item"
                key={l.grant.id}
                role="group"
                aria-label={l.graph.name}
              >
                <span>
                  <bdi>{l.graph.name}</bdi> · {linkStatus(l, view, delayed)}
                  {!l.suspended &&
                    !l.conflict &&
                    l.grant.canWatch &&
                    !l.grant.canEdit &&
                    !l.grant.canCheck &&
                    ' · Progress only'}
                  {data.followed?.[l.localId]
                    ? ' · Automatic'
                    : data.exceptions?.includes(l.localId) && ' · One version'}
                  {!l.conflict && !l.suspended && l.grant.canCheck
                    ? ' · Checks until ' + formatTime(new Date(l.expires).toISOString())
                    : ''}
                </span>
                {l.suspended &&
                  !l.conflict &&
                  data.automatic &&
                  !data.exceptions?.includes(l.localId) && (
                    <button
                      className="btn"
                      disabled={busy}
                      onClick={() =>
                        void run({ type: 'follow', workflowId: l.localId }).then(
                          (result) =>
                            result?.connected ? run({ type: 'sync' }, true) : undefined,
                        )
                      }
                    >
                      Retry automatic sync
                    </button>
                  )}
                <button
                  className="btn btn-ghost danger-hover"
                  disabled={busy}
                  onClick={() => void forget(l.localId)}
                >
                  Stop sharing
                </button>
              </div>
            ))}
          </details>
          <details open={simulation || data.drafts.some((d) => !!comparison(d))}>
            <summary>Online drafts and version history</summary>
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
                      setReview({
                        draft: d,
                        latest: d.revision,
                        fingerprint: data.links.find((l) => l.grant.id === d.id)
                          ?.fingerprint,
                      });
                    }}
                  >
                    {comparison(d) ? 'Review changes' : 'View draft'}
                  </button>
                </div>
              ))}
          </details>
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
              Progress alone shows a read-only entry in Workflows with numbered steps.
              Your browser shows runs started after sharing this version. While connected,
              Orchevia sends status, numbered steps and timing{' '}
              {view?.workspace.accountAccess ? 'periodically' : 'about every 5 seconds'}.
              Run inputs, logs and output stay on this computer.
            </p>
            {!preview.outlineAvailable && (
              <Notice>
                Only progress can be shared for this workflow.{' '}
                {preview.reason ?? 'Review the labels and connections.'} Try a smaller
                outline with short, visible labels and supported routes.
              </Notice>
            )}
            <label className="workspace-choice">
              <input
                type="checkbox"
                aria-describedby={outlineDescription}
                disabled={!preview.outlineAvailable}
                checked={edit}
                onChange={(e) => setEdit(e.target.checked)}
              />
              Share the outline for online draft editing
            </label>
            <p className="field-hint" id={outlineDescription}>
              Show names, layout, connections and fixed choices in Workflows. Edit an
              online draft without changing local actions. Share progress too to see step
              names in Runs.
              {!preview.outlineAvailable &&
                ' ' + (preview.reason ?? 'Check the outline limits above.')}
            </p>
            <label className="workspace-choice">
              <input
                aria-describedby={checkDescription}
                disabled={!preview.eligible}
                type="checkbox"
                checked={check}
                onChange={(e) => setCheck(e.target.checked)}
              />
              Allow fixed-choice checks for 30 minutes
            </label>
            <p className="field-hint" id={checkDescription}>
              For 30 minutes the browser can send listed choices to this computer and see
              the matching end label. This shares the outline. Commands, prompts, files
              and approvals stay local.
              {!preview.eligible &&
                ' Unavailable here. Use a decision tree with Start, fixed-choice Conditions and End steps only.'}
            </p>
            {(edit || watch) && (
              <>
                <label className="workspace-choice">
                  <input
                    type="checkbox"
                    checked={follow}
                    onChange={(e) => setFollow(e.target.checked)}
                  />
                  Keep future edits in sync
                </label>
                <p className="field-hint">
                  These permissions also apply after you edit the workflow. Fixed-choice
                  checks expire after 30 minutes and stop on edit. Turn this off to share
                  only the current version.
                </p>
              </>
            )}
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
              {prior?.conflict
                ? 'Keep both and share'
                : follow && (edit || watch)
                  ? 'Keep in sync'
                  : 'Share this version'}
            </button>
          </div>
        </Modal>
      )}
      {review && (
        <Modal label={draftTitle} onClose={close} closeDisabled={busy} maxWidth={860}>
          <h2 className="modal-title">{draftTitle}</h2>
          <div className="modal-body">
            {message}
            {latestDraft && retained.length > 0 && (
              <label className="settings-row">
                Version history
                <select
                  className="select"
                  disabled={busy}
                  value={review.revision}
                  onChange={(e) => {
                    const selected = [latestDraft, ...retained].find(
                      (d) => d.revision === Number(e.currentTarget.value),
                    );
                    if (selected)
                      setReview({
                        draft: selected,
                        latest: latestDraft.revision,
                        fingerprint: data?.links.find((l) => l.grant.id === selected.id)
                          ?.fingerprint,
                      });
                  }}
                >
                  {[latestDraft, ...retained].map((d) => (
                    <option key={d.revision} value={d.revision}>
                      Version {d.revision} ·{' '}
                      {formatTime(new Date(d.updatedAt).toISOString())}
                      {d === latestDraft ? ' · Latest' : ''}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {current && (
              <p className="field-hint">{describeChanges(current.graph, review.graph)}</p>
            )}
            {changedDuringReview ? (
              <Notice inline variant="warn">
                This workflow changed. Reopen the comparison before applying a version.
              </Notice>
            ) : !historical && !link ? (
              <p className="field-hint">
                No workflow on this computer is linked to this draft. Save a copy to work
                on it here, or delete the online draft.
              </p>
            ) : !historical && !current ? (
              <p className="field-hint">There are no online changes to review.</p>
            ) : unsaved ? (
              <Notice inline variant="warn">
                Save your local changes before deciding.
              </Notice>
            ) : canApply ? (
              <Notice inline variant="warn">
                {historical
                  ? 'Restore the saved version, including its earlier local tool settings when available. This publishes a new version. '
                  : 'Matching steps keep their local settings. '}
                This updates the current workflow used by schedules. Check routes and
                approvals before applying.
              </Notice>
            ) : (
              <p className="field-hint">
                Reconnect and check workflow sharing to review this version. A separate
                copy contains the outline only.
              </p>
            )}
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
              className={canApply ? 'btn' : 'btn btn-primary'}
              disabled={busy || historical || !!changedDuringReview}
              onClick={send({ type: 'import', draft: review })}
            >
              Save separate local copy
            </button>
            {!historical && !changedDuringReview && (!link || current) && (
              <button
                className="btn btn-ghost danger-hover"
                disabled={busy || !canDecide || (!!link && !canApply)}
                onClick={() => void reject()}
              >
                {link ? 'Reject changes' : 'Delete online draft'}
              </button>
            )}
            {current && !changedDuringReview && (
              <button
                className="btn btn-primary"
                disabled={busy || !canApply}
                onClick={() => void applyVersion()}
              >
                {historical ? 'Restore this version' : 'Accept changes'}
              </button>
            )}
          </div>
        </Modal>
      )}
    </section>
  );
}
