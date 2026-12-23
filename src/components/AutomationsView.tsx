import { useEffect, useId, useMemo, useRef, useState } from 'react';
import './Automations.css';
import { isMotif, type Workflow } from '../lib/workflow';
import { WorkflowInputFields } from './WorkflowInputFields';
import { getBackend, mayEdit, mayRefresh, mayRun, pairedBrowser } from '../lib/backend';
import { EditOnly } from './EditOnly';
import {
  RISK_LABELS,
  WEEKDAYS,
  automationTriggerInputs,
  resolveAutomationInputs,
  describeScheduleKind,
  normalizeWatcher,
  fromLocalInputValue,
  oneTimeCompleted,
  oneTimeSpent,
  newScheduleId,
  toLocalInputValue,
  validateWatcher,
  minWatcherInterval,
  recordsFirst,
  WATCHER_KINDS,
  watcherNextCheck,
  workflowConsumesInput,
  workflowConsumesPrNumber,
  type NotificationPrefs,
  type RiskCategory,
  type Schedule,
  type ScheduleKind,
  type Watcher,
  type WeekdayDto,
} from '../lib/scheduler';
import { nestedSteps } from '../lib/nested';
import {
  checkCron,
  validTimezone,
  weeklyKind,
  weeklyTimes,
  type WeeklyTimes,
} from '../lib/schedule-times';
import { formatTime } from '../lib/time';
import { timeZoneLabel } from '../lib/time-zones';
import { DirPicker } from './DirPicker';
import { TimeZoneField } from './TimeZoneField';
import { confirmDialog } from './ConfirmDialog';
import { useAppStore } from '../store';
import { CloseButton } from './CloseButton';
import { Modal } from './Modal';
import { Notice, useNoticeMessage } from './Notice';
import { FormError, useSubmitValidation } from './FormValidation';
import { readLocal, writeLocal } from '../lib/storage';
import { errorMessage } from '../lib/errors';
import {
  KEEP_AWAKE_CHOICES,
  KEEP_AWAKE_SETTING,
  parseKeepAwake,
  type KeepAwake,
} from '../lib/keep-awake';
import type { DesktopInfo } from '../lib/updates';
import { useSystem } from './useSystem';
import { AlertChannels } from './AlertChannels';
import { Switch } from './Switch';
import { Segmented } from './Segmented';

function emptySchedule(workflowId: string): Schedule {
  return {
    id: newScheduleId('sched'),
    name: 'Nightly review',
    workflowId,
    kind: { kind: 'daily', hour: 2, minute: 0 },
    timezone: 'local',
    enabled: false,
    trusted: false,
    missedPolicy: 'skip',
  };
}

function emptyWatcher(workflowId: string): Watcher {
  return {
    id: newScheduleId('watch'),
    name: WATCHER_NAMES.reviewRequested,
    workflowId,
    kind: 'reviewRequested',
    repoDir: '',
    enabled: false,
    checkIntervalSecs: 900,
  };
}

function workflowName(
  workflows: { id: string; name: string }[],
  workflowId: string,
): string {
  return (
    workflows.find((w) => w.id === workflowId)?.name ??
    'Deleted workflow (delete this automation)'
  );
}

function oneHourFromNow(): string {
  return new Date(Date.now() + 3600000).toISOString();
}

/** What closing the window does, given background mode and the tray. */
function backgroundHint(on: boolean, desktop: DesktopInfo | null): string {
  if (!on)
    return 'Closing the window quits Orchevia, so schedules and watchers stop until you open it again.';
  if (desktop?.trayAvailable === true)
    return 'Closing the window keeps Orchevia running in the tray. Use the tray icon to show or quit it.';
  if (desktop?.trayAvailable === false)
    return 'Closing the window keeps Orchevia running without a window. Open Orchevia from your app menu to bring it back; it never starts a second copy.';
  return 'Closing the window keeps Orchevia running. Bring it back from the tray icon or by opening Orchevia again from your app menu.';
}

/** What happens at sign-in, given the switch and background mode. */
function loginHint(
  on: boolean,
  background: boolean,
  platform: string | undefined,
): string {
  if (!on) return 'After a restart, schedules and watchers wait until you open Orchevia.';
  const starts = background
    ? 'Orchevia starts without a window and continues your schedules and watchers.'
    : 'Orchevia opens its window. Turn on the switch above to start without one.';
  // macOS has its own switch for each app, which wins and which no app can read.
  return platform === 'macos'
    ? `${starts} It must also be on in System Settings → General → Login Items.`
    : starts;
}

/** A slot in the past that has not run yet: held back, or waiting for the next check. */
function overdueNote(schedule: Schedule): string | null {
  if (!schedule.enabled || schedule.nextRunAt === undefined) return null;
  if (Date.parse(schedule.nextRunAt) > Date.now()) return null;
  return schedule.deferredSlot !== undefined
    ? 'Waiting for a free run slot; it runs as soon as one frees.'
    : 'Due now; it starts on the next check.';
}

export function AutomationsView(): React.JSX.Element {
  const schedules = useAppStore((s) => s.schedules);
  const current = useAppStore((s) => s.automationsCurrent);
  const watchers = useAppStore((s) => s.watchers);
  const workflows = useAppStore((s) => s.workflows);
  const notifications = useAppStore((s) => s.notifications);
  const unreadCount = notifications.filter((n) => !n.read).length;
  const setView = useAppStore((s) => s.setView);
  const notificationPrefs = useAppStore((s) => s.notificationPrefs);
  const backgroundMode = useAppStore((s) => s.backgroundMode);
  const refreshAutomations = useAppStore((s) => s.refreshAutomations);
  const refreshNotifications = useAppStore((s) => s.refreshNotifications);

  const [editingSchedule, setEditingSchedule] = useState<Schedule | null>(null);
  const [editingWatcher, setEditingWatcher] = useState<Watcher | null>(null);
  const [message, setMessage, messageVariant, messageEvent] = useNoticeMessage();
  const [hintDismissed, setHintDismissed] = useState<boolean>(
    () => readLocal('orchevia.automationsHint.v1') === 'dismissed',
  );
  const dismissHint = (): void => {
    setHintDismissed(true);
    writeLocal('orchevia.automationsHint.v1', 'dismissed');
  };
  const [desktop, setDesktop] = useState<DesktopInfo | null>(null);
  const [keepAwake, setKeepAwake] = useState<KeepAwake>('runs');
  const [saving, setSaving] = useState<ReadonlySet<string>>(new Set());
  const markSaving = (id: string, busy: boolean): void => {
    setSaving((current) => {
      const next = new Set(current);
      if (busy) next.add(id);
      else next.delete(id);
      return next;
    });
  };
  const activeRuns = useAppStore(
    (s) => s.runs.filter((r) => r.status === 'running' || r.status === 'pending').length,
  );

  useEffect(() => {
    let alive = true;
    void getBackend()
      .desktopInfo()
      .then((info) => {
        if (alive) setDesktop(info);
        return info.canKeepAwake === true
          ? getBackend().getSetting(KEEP_AWAKE_SETTING)
          : null;
      })
      .then((choice) => {
        if (alive) setKeepAwake(parseKeepAwake(choice));
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  const defaultWorkflow = workflows[0]?.id ?? '';

  useEffect(() => {
    // The scheduler runs independently; refresh visible status while this
    // view is open, including quiet checks that create no run or notification.
    let refreshed = Date.now();
    const timer = setInterval(() => {
      if (!mayRefresh(refreshed)) return;
      refreshed = Date.now();
      void refreshAutomations();
    }, 5000);
    return () => clearInterval(timer);
  }, [refreshAutomations]);

  const reload = (): void => {
    void Promise.all([refreshAutomations(), refreshNotifications()]);
  };

  const saveSchedule = (schedule: Schedule): void => {
    void getBackend()
      .saveSchedule(schedule)
      .then(() => {
        setEditingSchedule(null);
        setMessage(`Saved schedule '${schedule.name}'.`);
        reload();
      })
      .catch((err: unknown) => {
        setMessage(errorMessage(err), 'error');
      });
  };

  const saveWatcher = (watcher: Watcher): void => {
    void getBackend()
      .saveWatcher(watcher)
      .then(() => {
        setEditingWatcher(null);
        setMessage(
          watcher.enabled
            ? recordsFirst(watcher.kind)
              ? `Saved watcher '${watcher.name}'. A new watcher first records what is already there.`
              : `Saved watcher '${watcher.name}'. An eligible check is queued now; unchanged revisions stay quiet.`
            : `Saved watcher '${watcher.name}' (disabled).`,
        );
        reload();
      })
      .catch((err: unknown) => {
        setMessage(errorMessage(err), 'error');
      });
  };

  const [firing, setFiring] = useState<ReadonlySet<string>>(new Set());
  const fireNow = (id: string): void => {
    // One start per press: a double-click never starts two runs.
    if (firing.has(id)) return;
    setFiring((current) => new Set(current).add(id));
    void getBackend()
      .fireScheduleNow(id)
      .then(() => {
        setMessage('Run started.');
        reload();
      })
      .catch((err: unknown) => {
        setMessage(errorMessage(err), 'error');
      })
      .finally(() => {
        setFiring((current) => {
          const next = new Set(current);
          next.delete(id);
          return next;
        });
      });
  };

  const setScheduleEnabled = (schedule: Schedule, enabled: boolean): void => {
    markSaving(schedule.id, true);
    void getBackend()
      .saveSchedule({ ...schedule, enabled })
      .then(() => {
        setMessage(
          enabled
            ? `Resumed schedule '${schedule.name}'.`
            : `Paused schedule '${schedule.name}'. It won't run until you resume it.`,
        );
        reload();
      })
      .catch((err: unknown) => {
        const text = errorMessage(err);
        setMessage(
          enabled && /trust/i.test(text)
            ? `${text} Use Edit → Trusted to allow it.`
            : text,
          'error',
        );
      })
      .finally(() => {
        markSaving(schedule.id, false);
      });
  };

  const setWatcherEnabled = (watcher: Watcher, enabled: boolean): void => {
    markSaving(watcher.id, true);
    void getBackend()
      .saveWatcher({ ...watcher, enabled })
      .then(() => {
        setMessage(
          enabled
            ? recordsFirst(watcher.kind)
              ? `Resumed watcher '${watcher.name}'. What changed while it was paused does not start a run.`
              : `Resumed watcher '${watcher.name}'. An eligible check is queued now.`
            : `Paused watcher '${watcher.name}'. It won't check anything until you resume it.`,
        );
        reload();
      })
      .catch((err: unknown) => {
        setMessage(errorMessage(err), 'error');
      })
      .finally(() => {
        markSaving(watcher.id, false);
      });
  };

  const quit = (): void => {
    void confirmDialog({
      title: 'Quit Orchevia?',
      message:
        activeRuns > 0
          ? `${String(activeRuns)} active run(s) will be stopped. Schedules and watchers pause until you open Orchevia again.`
          : 'Schedules and watchers pause until you open Orchevia again.',
      confirmLabel: 'Quit',
      danger: activeRuns > 0,
    }).then((ok) => {
      if (!ok) return;
      return getBackend()
        .quitApp()
        .catch((err: unknown) => {
          setMessage(errorMessage(err), 'error');
        });
    });
  };

  const toggleBackground = (on: boolean): void => {
    void getBackend()
      .setSetting('background.mode', on ? '1' : '0')
      .then(() => refreshAutomations())
      .catch((err: unknown) => {
        setMessage(errorMessage(err), 'error');
      });
  };

  const toggleStartAtLogin = (on: boolean): void => {
    void getBackend()
      .setStartAtLogin(on)
      .then(() => {
        setDesktop((current) => current && { ...current, startAtLogin: on });
      })
      .catch((err: unknown) => {
        setMessage(errorMessage(err), 'error');
      });
  };

  const changeKeepAwake = (choice: KeepAwake): void => {
    const previous = keepAwake;
    setKeepAwake(choice);
    void getBackend()
      .setSetting(KEEP_AWAKE_SETTING, choice)
      .catch((err: unknown) => {
        setKeepAwake(previous);
        setMessage(errorMessage(err), 'error');
      });
  };

  return (
    <>
      <div className="topbar">
        <h1>Automations</h1>
        <span className="topbar-sub">
          Schedules, watchers, and notifications — all local.
        </span>
        <div className="topbar-actions">
          {mayEdit() && (
            <>
              <button
                className="btn btn-primary"
                disabled={defaultWorkflow === ''}
                onClick={() => {
                  setEditingSchedule(emptySchedule(defaultWorkflow));
                }}
              >
                + New schedule
              </button>
              <button
                className="btn"
                disabled={defaultWorkflow === ''}
                onClick={() => {
                  setEditingWatcher(emptyWatcher(defaultWorkflow));
                }}
              >
                + New watcher
              </button>
            </>
          )}
          <button className="btn" onClick={reload}>
            Refresh
          </button>
        </div>
      </div>
      <div className="view">
        {message !== null && (
          <Notice
            variant={messageVariant}
            eventId={messageEvent}
            style={{ marginBottom: 12 }}
            onDismiss={() => {
              setMessage(null);
            }}
          >
            <span>{message}</span>{' '}
          </Notice>
        )}
        {!hintDismissed && (
          <Notice inline style={{ marginBottom: 16 }} onDismiss={dismissHint}>
            <span>
              Orchevia must be running for schedules and watchers to fire (background mode
              keeps it running when the window closes). New automations start{' '}
              <strong>disabled</strong>; enabling anything above read-only needs an
              explicit trust opt-in. Missed windows never storm: at most one catch-up per
              policy.
            </span>{' '}
          </Notice>
        )}

        <section aria-label="Background mode" className="tool-card">
          <EditOnly>
            <div className="background-card-head">
              <h2 className="card-title">Background mode</h2>
              <Switch
                checked={backgroundMode}
                onChange={toggleBackground}
                label="Keep running when the window closes"
                onText="Keep running when closed"
                offText="Quit when closed"
              />
            </div>
            <p className="field-hint" style={{ margin: '8px 0 0' }}>
              {backgroundHint(backgroundMode, desktop)}
            </p>
            {backgroundMode && desktop?.trayAvailable === false && (
              <Notice inline style={{ marginTop: 10 }}>
                <span>
                  Your desktop shows no tray icons. On GNOME, install the AppIndicator
                  extension (
                  <code>sudo apt install gnome-shell-extension-appindicator</code>
                  ), then log out and back in to get Orchevia&apos;s tray icon.
                </span>
              </Notice>
            )}
            {/* Only someone at the computer decides what starts on it. */}
            {desktop?.startAtLogin !== undefined && !pairedBrowser() && (
              <div className="background-card-option">
                <Switch
                  checked={desktop.startAtLogin}
                  onChange={toggleStartAtLogin}
                  label="Start Orchevia when you sign in to this computer"
                  onText="Starts when you sign in"
                  offText="Start when you sign in"
                />
                <span className="field-hint">
                  {loginHint(desktop.startAtLogin, backgroundMode, desktop.platform)}
                </span>
              </div>
            )}
            {desktop?.canKeepAwake === true && (
              <div className="background-card-option">
                <label htmlFor="keep-awake">Keep the computer awake</label>
                <select
                  id="keep-awake"
                  value={keepAwake}
                  onChange={(event) => {
                    changeKeepAwake(parseKeepAwake(event.target.value));
                  }}
                >
                  {KEEP_AWAKE_CHOICES.map((choice) => (
                    <option key={choice.value} value={choice.value}>
                      {choice.label}
                    </option>
                  ))}
                </select>
                <span className="field-hint">
                  The screen can still turn off. Closing a laptop still puts it to sleep.
                </span>
              </div>
            )}
          </EditOnly>
          <div className="background-card-actions">
            {pairedBrowser() ? (
              <button
                className="btn btn-ghost"
                onClick={() => pairedBrowser()?.devices()}
              >
                Account &amp; sync
              </button>
            ) : (
              <button className="btn btn-ghost danger-hover" onClick={quit}>
                Quit Orchevia
              </button>
            )}
            <span className="field-hint">
              Schedules start on time while Orchevia runs; it checks again at least every
              minute.
            </span>
          </div>
        </section>

        <h2 className="section-title">Schedules ({schedules.length})</h2>
        {schedules.length === 0 && (
          <div className="empty-state">
            <h2>No schedules yet</h2>
            <p>
              Run a workflow nightly, weekly, or on a cron — disabled until you trust it.
            </p>
            {mayEdit() && (
              <button
                className="btn btn-primary"
                disabled={defaultWorkflow === ''}
                title={
                  defaultWorkflow === ''
                    ? 'Create a workflow first — schedules need something to run'
                    : undefined
                }
                onClick={() => {
                  setEditingSchedule(emptySchedule(defaultWorkflow));
                }}
              >
                + New schedule
              </button>
            )}
          </div>
        )}
        <div className="tool-grid">
          {schedules.map((s) => (
            <ScheduleCard
              key={JSON.stringify([s.id, s.workflowId])}
              schedule={s}
              workflow={workflows.find((item) => item.id === s.workflowId)?.definition}
              saving={saving.has(s.id)}
              firing={firing.has(s.id)}
              onToggle={(on) => setScheduleEnabled(s, on)}
              onEdit={() => setEditingSchedule({ ...s })}
              onFire={() => fireNow(s.id)}
              onDelete={() => {
                void confirmDialog({
                  title: `Delete schedule '${s.name}'?`,
                  message: 'The workflow is kept; only this schedule is removed.',
                  confirmLabel: 'Delete',
                  danger: true,
                }).then((ok) => {
                  if (!ok) return;
                  return getBackend()
                    .deleteSchedule(s.id)
                    .then(() => refreshAutomations())
                    .catch((err: unknown) => {
                      setMessage(errorMessage(err), 'error');
                    });
                });
              }}
            />
          ))}
        </div>

        <h2 className="section-title">Watchers ({watchers.length})</h2>
        {watchers.length === 0 && (
          <div className="empty-state">
            <h2>No watchers yet</h2>
            <p>{WATCHERS_HINT}</p>
            {mayEdit() && (
              <button
                className="btn btn-primary"
                disabled={defaultWorkflow === ''}
                title={
                  defaultWorkflow === ''
                    ? 'Create a workflow first — watchers need something to run'
                    : undefined
                }
                onClick={() => {
                  setEditingWatcher(emptyWatcher(defaultWorkflow));
                }}
              >
                + New watcher
              </button>
            )}
          </div>
        )}
        {watchers.length > 0 && (
          <p className="field-hint section-hint">{WATCHERS_HINT}</p>
        )}
        <div className="tool-grid">
          {watchers.map((w) => (
            <div
              key={w.id}
              className="tool-card profile-card has-dismiss automation-card"
              style={{ position: 'relative' }}
            >
              <div className="profile-head">
                <div style={{ minWidth: 0 }}>
                  <h3 style={{ margin: 0 }}>{w.name}</h3>
                  <div className="profile-sub">
                    {workflowName(workflows, w.workflowId)}
                  </div>
                </div>
                <div className="automation-head-actions">
                  <Switch
                    checked={w.enabled}
                    onChange={(on) => {
                      setWatcherEnabled(w, on);
                    }}
                    label={`Run watcher '${w.name}'`}
                    title={w.enabled ? 'Pause this watcher' : 'Resume this watcher'}
                    onText="On"
                    offText="Paused"
                    busy={saving.has(w.id)}
                    disabled={!mayEdit()}
                  />
                  {mayEdit() && (
                    <CloseButton
                      variant="card"
                      label={`Delete watcher '${w.name}'`}
                      title={`Delete watcher '${w.name}'`}
                      onClose={() => {
                        void confirmDialog({
                          title: `Delete watcher '${w.name}'?`,
                          message: 'The workflow is kept; only this watcher is removed.',
                          confirmLabel: 'Delete',
                          danger: true,
                        }).then((ok) => {
                          if (!ok) return;
                          return getBackend()
                            .deleteWatcher(w.id)
                            .then(() => refreshAutomations())
                            .catch((err: unknown) => {
                              setMessage(errorMessage(err), 'error');
                            });
                        });
                      }}
                    />
                  )}
                </div>
              </div>
              <dl className="profile-facts">
                <div>
                  <dt>Kind</dt>
                  <dd title={WATCHER_KINDS[w.kind]}>{WATCHER_NAMES[w.kind]}</dd>
                </div>
                <div>
                  <dt>Check every</dt>
                  <dd>
                    {w.checkIntervalSecs % 60 !== 0 && w.checkIntervalSecs < 600
                      ? `${String(w.checkIntervalSecs)} s`
                      : `${String(Math.round(w.checkIntervalSecs / 60))} min`}
                  </dd>
                </div>
                <div>
                  <dt>{w.kind === 'folderChanged' ? 'Folder' : 'Repo'}</dt>
                  <dd title={w.repoDir}>
                    {w.repoDir}
                    {w.prNumber !== undefined ? ` #${String(w.prNumber)}` : ''}
                  </dd>
                </div>
                {w.kind === 'checksFailed' && (
                  <div>
                    <dt>Checks of</dt>
                    <dd title={w.branch}>{w.branch ?? 'Your open PRs'}</dd>
                  </div>
                )}
                {w.label !== undefined && (
                  <div>
                    <dt>Label</dt>
                    <dd title={w.label}>{w.label}</dd>
                  </div>
                )}
                {w.pattern !== undefined && (
                  <div>
                    <dt>File names</dt>
                    <dd title={w.pattern}>{w.pattern}</dd>
                  </div>
                )}
                <div>
                  <dt>Next check</dt>
                  <dd title={current ? watcherNextCheck(w) : undefined}>
                    {!current
                      ? 'Unconfirmed'
                      : !w.enabled
                        ? 'Paused'
                        : watcherNextCheck(w) !== undefined
                          ? formatTime(watcherNextCheck(w) ?? '')
                          : 'Queued for first check'}
                  </dd>
                </div>
                <div>
                  <dt>Last check</dt>
                  <dd title={w.lastCheckedAt ?? undefined}>
                    {w.lastCheckedAt !== undefined
                      ? formatTime(w.lastCheckedAt)
                      : 'never'}
                  </dd>
                </div>
              </dl>
              <div
                className="watcher-result"
                title={
                  w.lastResult ??
                  (w.enabled ? 'Waiting for first check' : 'never checked')
                }
              >
                <span className="field-label">Last result</span>
                <span>
                  {w.lastResult ??
                    (w.enabled ? 'Waiting for first check' : 'never checked')}
                </span>
              </div>
              <div className="profile-actions">
                {mayEdit() && (
                  <button className="btn" onClick={() => setEditingWatcher({ ...w })}>
                    Edit
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>

        {editingSchedule !== null && (
          <Modal
            label="Schedule editor"
            onClose={() => setEditingSchedule(null)}
            closeLabel="Close schedule editor"
            onBackdrop={() => setEditingSchedule(null)}
          >
            <ScheduleEditor
              initial={editingSchedule}
              onCancel={() => setEditingSchedule(null)}
              onSave={saveSchedule}
            />
          </Modal>
        )}
        {editingWatcher !== null && (
          <Modal
            label="Watcher editor"
            onClose={() => setEditingWatcher(null)}
            closeLabel="Close watcher editor"
            onBackdrop={() => setEditingWatcher(null)}
          >
            <WatcherEditor
              initial={editingWatcher}
              onCancel={() => setEditingWatcher(null)}
              onSave={saveWatcher}
            />
          </Modal>
        )}

        <h2 className="section-title">Notifications</h2>

        <NotificationPrefsEditor
          // Remount once stored preferences arrive; later refreshes keep edits.
          key={notificationPrefs === null ? 'pending' : 'loaded'}
          prefs={notificationPrefs}
          unreadCount={unreadCount}
          onOpenInbox={() => {
            setView('inbox');
          }}
          onSaved={() => {
            void refreshAutomations();
          }}
          onMessage={setMessage}
        />
        {/* Addresses stay on the computer that sends the alerts. */}
        {!pairedBrowser() && <AlertChannels onMessage={setMessage} />}
      </div>
    </>
  );
}

/** Each open disclosure owns its request. Closing it or changing the
 * schedule's workflow unmounts it and retires any in-flight result. */
function ScheduleRisks({
  workflow,
}: {
  workflow: Workflow | undefined;
}): React.JSX.Element {
  const [result, setResult] = useState<RiskCategory[] | string | null>(null);
  useEffect(() => {
    if (workflow === undefined) return;
    let active = true;
    void getBackend()
      .workflowRisks(workflow)
      .then(
        (values) => {
          if (active) setResult(values);
        },
        (error: unknown) => {
          if (active) setResult(errorMessage(error));
        },
      );
    return () => {
      active = false;
    };
  }, [workflow]);
  if (workflow === undefined || typeof result === 'string') {
    return (
      <Notice inline variant="error">
        {workflow === undefined
          ? 'Choose an existing workflow to check its risks.'
          : result}
      </Notice>
    );
  }
  return (
    <Notice inline>
      {result === null ? (
        'Checking workflow risks…'
      ) : (
        <>
          <strong>Risk summary</strong>{' '}
          {result.map((risk) => RISK_LABELS[risk]).join(' · ') || 'none'}
        </>
      )}
    </Notice>
  );
}

function ScheduleCard({
  schedule: s,
  workflow,
  saving,
  firing,
  onToggle,
  onEdit,
  onFire,
  onDelete,
}: {
  schedule: Schedule;
  workflow: Workflow | undefined;
  saving: boolean;
  firing: boolean;
  onToggle: (enabled: boolean) => void;
  onEdit: () => void;
  onFire: () => void;
  onDelete: () => void;
}): React.JSX.Element {
  const [open, setOpen] = useState(false);
  const toggleId = useId();
  const detailsId = useId();
  const current = useAppStore((state) => state.automationsCurrent);
  const zone = s.timezone.trim().toLowerCase();
  const when = `${describeScheduleKind(s.kind)} (${zone === 'local' ? zone : timeZoneLabel(zone === 'utc' ? zone : s.timezone)})`;
  return (
    <div className="automation-pair">
      <div
        className="tool-card profile-card has-dismiss automation-card"
        style={{ position: 'relative' }}
      >
        <div className="profile-head">
          <div style={{ minWidth: 0 }}>
            <h3 style={{ margin: 0 }}>{s.name}</h3>
            <div className="profile-sub">
              {workflow?.name ?? 'Deleted workflow (delete this automation)'}
            </div>
          </div>
          <div className="automation-head-actions">
            {!s.enabled && oneTimeSpent(s) !== null ? (
              // A spent one-time schedule needs a new time, not a switch.
              <span
                className="status-pill status-cancelled"
                title={oneTimeSpent(s) ?? undefined}
              >
                {oneTimeCompleted(s) ? 'Done' : 'Expired'}
              </span>
            ) : (
              <Switch
                checked={s.enabled}
                onChange={onToggle}
                label={`Run schedule '${s.name}'`}
                title={s.enabled ? 'Pause this schedule' : 'Resume this schedule'}
                onText="On"
                offText="Paused"
                busy={saving}
                disabled={!mayEdit()}
              />
            )}
            {mayEdit() && (
              <CloseButton
                variant="card"
                label={`Delete schedule '${s.name}'`}
                title={`Delete schedule '${s.name}'`}
                onClose={onDelete}
              />
            )}
          </div>
        </div>
        {s.trusted && (
          <div>
            <span className="status-pill status-running">trusted</span>
          </div>
        )}
        <dl className="profile-facts">
          <div>
            <dt>Schedule</dt>
            <dd title={when}>{when}</dd>
          </div>
          <div>
            <dt>Next run</dt>
            <dd title={current ? s.nextRunAt : undefined}>
              {!current
                ? 'Unconfirmed'
                : !s.enabled && oneTimeSpent(s) !== null
                  ? '—'
                  : !s.enabled
                    ? 'Paused'
                    : s.nextRunAt !== undefined
                      ? formatTime(s.nextRunAt)
                      : '—'}
              {current && overdueNote(s) !== null && (
                <span className="fact-note">{overdueNote(s)}</span>
              )}
            </dd>
          </div>
          <div>
            <dt>Last run</dt>
            <dd title={s.lastRunAt ?? 'never'}>
              {s.lastRunAt !== undefined ? formatTime(s.lastRunAt) : 'never'}
            </dd>
          </div>
        </dl>
        {s.lastStatus !== undefined && (
          <div className="watcher-result" title={s.lastStatus}>
            <span className="field-label">Last result</span>
            <span>{s.lastStatus}</span>
          </div>
        )}
        <div className="profile-actions">
          {mayEdit() && (
            <button className="btn" onClick={onEdit}>
              Edit
            </button>
          )}
          {mayRun() && (
            <button className="btn btn-ghost" disabled={firing} onClick={onFire}>
              Run now
            </button>
          )}
          <button
            className="btn btn-ghost"
            id={toggleId}
            aria-expanded={open}
            aria-label={`Risks for schedule '${s.name}'`}
            aria-controls={open ? detailsId : undefined}
            onClick={() => setOpen((value) => !value)}
          >
            Risks
          </button>
        </div>
      </div>
      {open && (
        <div
          className="automation-risks"
          id={detailsId}
          role="region"
          aria-labelledby={toggleId}
        >
          <ScheduleRisks workflow={workflow} />
        </div>
      )}
    </div>
  );
}

function AutomationInputs({
  form,
  workflow,
  onChange,
}: {
  form: Schedule | Watcher;
  workflow: Workflow;
  onChange: (inputs: Record<string, string>) => void;
}): React.JSX.Element | null {
  const [picked, setPicked] = useState<Record<string, string>>({});
  if (!workflow.inputs?.length) return null;
  const trigger = automationTriggerInputs(workflow, form);
  return (
    <section className="automation-inputs" aria-label="Workflow inputs">
      <h4>Workflow inputs</h4>
      {workflow.inputs.some((input) => !Object.hasOwn(trigger, input.name)) && (
        <p className="field-hint">
          Unchanged fields follow the workflow defaults. Overrides are saved locally as
          plain text. Keep secrets out of these fields.
        </p>
      )}
      <WorkflowInputFields
        historyFor={isMotif(workflow) ? workflow.id : undefined}
        fields={workflow.inputs}
        inputs={form.inputs ?? {}}
        trigger={trigger}
        picked={picked}
        setPicked={setPicked}
        setInput={(name, value) => onChange({ ...form.inputs, [name]: value })}
        onReset={(name) => {
          onChange(
            Object.fromEntries(
              Object.entries(form.inputs ?? {}).filter(([key]) => key !== name),
            ),
          );
        }}
      />
    </section>
  );
}

/** Drop defaults, removed fields and values now owned by a different trigger. */
function withOverrides<T extends Schedule | Watcher>(
  form: T,
  workflow: Workflow | undefined,
): T {
  if (workflow === undefined || form.inputs === undefined) return form;
  const trigger = automationTriggerInputs(workflow, form);
  const editable = new Set(
    (workflow.inputs ?? [])
      .filter((field) => !Object.hasOwn(trigger, field.name))
      .map((field) => field.name),
  );
  const saved = { ...form };
  saved.inputs = Object.fromEntries(
    Object.entries(form.inputs).filter(([name]) => editable.has(name)),
  );
  if (!Object.keys(saved.inputs).length) delete saved.inputs;
  return saved;
}

/** What a workflow with steps that run others may do, for the person to approve
 * by saving. Those workflows change in their own editor; the automation stops
 * when one of them needs more than what was approved here. */
function useNestedRisks(workflow: Workflow | undefined): {
  /** Undefined without such steps. */
  risks: RiskCategory[] | undefined;
  /** Still reading them, or they could not be read: nothing to approve yet. */
  waiting: boolean;
  notice: React.JSX.Element | null;
} {
  const nested = workflow !== undefined && nestedSteps(workflow).length > 0;
  const [found, setFound] = useState<{
    workflow: Workflow;
    risks: RiskCategory[] | string;
  } | null>(null);
  useEffect(() => {
    if (!nested) return;
    let active = true;
    getBackend()
      .workflowRisks(workflow)
      .then((risks) => {
        if (active) setFound({ workflow, risks });
      })
      .catch((err: unknown) => {
        if (active) setFound({ workflow, risks: errorMessage(err) });
      });
    return () => {
      active = false;
    };
  }, [workflow, nested]);
  if (!nested) return { risks: undefined, waiting: false, notice: null };
  const risks = found?.workflow === workflow ? found.risks : null;
  if (risks === null || typeof risks === 'string')
    return {
      risks: undefined,
      waiting: true,
      notice: (
        <Notice inline variant={risks === null ? 'info' : 'error'}>
          {risks ?? 'Checking what the workflows it runs may do…'}
        </Notice>
      ),
    };
  return {
    risks,
    waiting: false,
    notice: (
      <Notice inline>
        This workflow runs other workflows. Together they can do this:{' '}
        <strong>{risks.map((risk) => RISK_LABELS[risk]).join(' · ') || 'nothing'}</strong>
        . Saving allows it. If one of them is changed later and needs more, nothing starts
        until you save here again.
      </Notice>
    ),
  };
}

/** The form with what the person approved, or without it when nothing needs it. */
function withApproval<T extends Schedule | Watcher>(
  form: T,
  risks: RiskCategory[] | undefined,
): T {
  const { approvedRisks: _old, ...rest } = form;
  return (risks === undefined ? rest : { ...rest, approvedRisks: risks }) as T;
}

function ScheduleEditor({
  initial,
  onCancel,
  onSave,
}: {
  initial: Schedule;
  onCancel: () => void;
  onSave: (s: Schedule) => void;
}): React.JSX.Element {
  const workflows = useAppStore((s) => s.workflows);
  const [form, setForm] = useState<Schedule>({ ...initial });
  const [preview, setPreview] = useState<string | null>(null);
  // Only the last request may answer, and only for the timing on the screen.
  const asked = useRef(0);
  const clearPreview = (): void => {
    asked.current += 1;
    setPreview(null);
  };
  const workflow = workflows.find((item) => item.id === form.workflowId)?.definition;
  const validation = useSubmitValidation(validateScheduleForm(form, workflow));
  const nested = useNestedRisks(workflow);
  const set = (patch: Partial<Schedule>): void => {
    setForm((f) => ({ ...f, ...patch }));
  };

  const updateKind = (kind: ScheduleKind): void => {
    // A single date hides the zone, so an unfinished one must not block it.
    const zoneless = kind.kind === 'oneTime' && !validTimezone(form.timezone);
    set({ kind, ...(zoneless ? { timezone: 'local' } : {}) });
    clearPreview();
  };

  const showPreview = (): void => {
    const request = ++asked.current;
    void getBackend()
      .schedulePreview(form.kind, form.timezone, 3)
      .then((slots) => {
        if (request !== asked.current) return;
        // In local time, as the schedule card shows it (the core answers in UTC).
        setPreview(
          slots.length === 0
            ? 'No upcoming slots.'
            : [
                ...slots.map(formatTime),
                ...(form.timezone === 'local' ? [] : ['Shown in your own time.']),
              ].join('\n'),
        );
      })
      .catch((err: unknown) => {
        if (request === asked.current) setPreview(errorMessage(err));
      });
  };

  const fields = (
    <div className="modal-body">
      <div className="automation-fields">
        <div className="field">
          <label className="field-label" htmlFor="sched-name">
            Name
          </label>
          <input
            id="sched-name"
            className="input"
            value={form.name}
            onChange={(e) => set({ name: e.target.value })}
          />
        </div>
        <div className="field">
          <label className="field-label" htmlFor="sched-wf">
            Workflow
          </label>
          <select
            id="sched-wf"
            className="input"
            value={form.workflowId}
            onChange={(e) => set({ workflowId: e.target.value, inputs: {} })}
          >
            {workflows.map((w) => (
              <option key={w.id} value={w.id}>
                {w.name}
              </option>
            ))}
          </select>
        </div>
      </div>
      {workflow !== undefined && (
        <AutomationInputs
          key={form.workflowId}
          form={form}
          workflow={workflow}
          onChange={(inputs) =>
            setForm((current) =>
              current.workflowId === form.workflowId ? { ...current, inputs } : current,
            )
          }
        />
      )}
      <KindEditor kind={form.kind} onChange={updateKind} />
      <div className="automation-fields">
        {/* A single date is an exact moment, typed in the time of this device. */}
        {form.kind.kind !== 'oneTime' && (
          <TimeZoneField
            id="sched-tz"
            value={form.timezone}
            onChange={(timezone) => {
              // Slots shown for the old time zone no longer apply.
              set({ timezone });
              clearPreview();
            }}
          />
        )}
        <div className="field">
          <label className="field-label" htmlFor="sched-missed">
            If a run is missed
          </label>
          <select
            id="sched-missed"
            className="input"
            value={form.missedPolicy}
            onChange={(e) =>
              set({ missedPolicy: e.target.value === 'runOnce' ? 'runOnce' : 'skip' })
            }
          >
            <option value="skip">Skip (no catch-up storm)</option>
            <option value="runOnce">Run once, then continue</option>
          </select>
        </div>
        <div className="field">
          <span className="field-label">State</span>
          <label className="field-hint" style={{ display: 'flex', gap: 6 }}>
            <input
              type="checkbox"
              checked={form.enabled}
              onChange={(e) => set({ enabled: e.target.checked })}
            />
            Enabled
          </label>
          <label className="field-hint" style={{ display: 'flex', gap: 6, marginTop: 4 }}>
            <input
              type="checkbox"
              checked={form.trusted}
              onChange={(e) => set({ trusted: e.target.checked })}
            />
            Trusted (required for write-capable workflows)
          </label>
        </div>
      </div>
      {nested.notice}
      <div className="field">
        <button className="btn btn-ghost" onClick={showPreview}>
          Preview next runs
        </button>
        {preview !== null && (
          <div className="log-block" style={{ marginTop: 8 }}>
            {preview}
          </div>
        )}
      </div>
    </div>
  );
  return (
    <>
      <h3 className="modal-title">Schedule</h3>
      {fields}
      <div className="modal-footer">
        <FormError error={validation.error} />
        <button
          className="btn btn-primary"
          disabled={nested.waiting}
          onClick={() =>
            validation.attempt(() =>
              onSave(withApproval(withOverrides(form, workflow), nested.risks)),
            )
          }
        >
          Save schedule
        </button>
        <button className="btn btn-ghost" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </>
  );
}

function KindEditor({
  kind,
  onChange,
}: {
  kind: ScheduleKind;
  onChange: (k: ScheduleKind) => void;
}): React.JSX.Element {
  // What the fields show. A time that is not valid yet, such as 214 on the way
  // to 21, reads as a plain cron and would take the fields away.
  const [weekly, setWeekly] = useState(() => weeklyTimes(kind));
  const changeWeekly = (times: WeeklyTimes): void => {
    setWeekly(times);
    onChange(weeklyKind(times));
  };
  const [tab, setTab] = useState(weekly === undefined ? kind.kind : 'weekly');
  const switchTab = (next: ScheduleKind['kind']): void => {
    setTab(next);
    switch (next) {
      case 'oneTime':
        onChange({ kind: 'oneTime', at: oneHourFromNow() });
        break;
      case 'interval':
        onChange({ kind: 'interval', everySecs: 3600 });
        break;
      case 'daily':
        onChange({ kind: 'daily', hour: 2, minute: 0 });
        break;
      case 'weekly':
        changeWeekly({ days: ['mon'], hour: 2, minute: 0 });
        break;
      case 'cron':
        onChange({ kind: 'cron', expr: '0 2 * * *' });
        break;
    }
  };
  return (
    <div className="field">
      <span className="field-label" id="schedule-cadence-label">
        Cadence
      </span>
      <Segmented
        labelledBy="schedule-cadence-label"
        className="cadence-switch"
        value={tab}
        onChange={switchTab}
        options={[
          { value: 'oneTime', label: 'Once' },
          { value: 'interval', label: 'Every…' },
          { value: 'daily', label: 'Daily' },
          { value: 'weekly', label: 'Weekly' },
          { value: 'cron', label: 'Cron' },
        ]}
      />
      {kind.kind === 'oneTime' && (
        <input
          className="input"
          type="datetime-local"
          aria-label="Run once at (local time)"
          value={toLocalInputValue(kind.at)}
          onChange={(e) => {
            const at = fromLocalInputValue(e.target.value);
            // Keep the last valid time while the field is being cleared.
            if (at !== null) onChange({ kind: 'oneTime', at });
          }}
        />
      )}
      {kind.kind === 'interval' && (
        <label className="field-hint">
          Every (seconds, 60 – 2592000)
          <input
            className="input"
            type="number"
            min={60}
            max={2592000}
            value={kind.everySecs}
            onChange={(e) =>
              onChange({ kind: 'interval', everySecs: Number(e.target.value) })
            }
          />
        </label>
      )}
      {kind.kind === 'daily' && (
        <TimeFields
          hour={kind.hour}
          minute={kind.minute}
          onChange={(hour, minute) => onChange({ kind: 'daily', hour, minute })}
        />
      )}
      {tab === 'weekly' && weekly !== undefined && (
        <>
          <WeekdayPicker
            days={weekly.days}
            onChange={(days) => changeWeekly({ ...weekly, days })}
          />
          <TimeFields
            hour={weekly.hour}
            minute={weekly.minute}
            onChange={(hour, minute) => changeWeekly({ ...weekly, hour, minute })}
          />
        </>
      )}
      {tab === 'cron' && kind.kind === 'cron' && (
        <label className="field-hint">
          Cron (minute hour day month weekday)
          <input
            className="input"
            value={kind.expr}
            placeholder="0 2 * * *"
            onChange={(e) => onChange({ kind: 'cron', expr: e.target.value })}
          />
        </label>
      )}
    </div>
  );
}

const DAY_NAMES: Record<WeekdayDto, string> = {
  mon: 'Monday',
  tue: 'Tuesday',
  wed: 'Wednesday',
  thu: 'Thursday',
  fri: 'Friday',
  sat: 'Saturday',
  sun: 'Sunday',
};

/** Any set of weekdays, one at least: the last chosen day stays on. */
function WeekdayPicker({
  days,
  onChange,
}: {
  days: WeekdayDto[];
  onChange: (days: WeekdayDto[]) => void;
}): React.JSX.Element {
  return (
    <div className="chip-toggles weekday-picker" role="group" aria-label="Days">
      {WEEKDAYS.map((day) => {
        const chosen = days.includes(day);
        const last = chosen && days.length === 1;
        return (
          <button
            key={day}
            type="button"
            className="chip-toggle"
            aria-label={DAY_NAMES[day]}
            aria-pressed={chosen}
            aria-disabled={last}
            title={last ? 'Pick another day first. One day is needed.' : DAY_NAMES[day]}
            onClick={() => {
              if (last) return;
              onChange(chosen ? days.filter((d) => d !== day) : [...days, day]);
            }}
          >
            {DAY_NAMES[day].slice(0, 3)}
          </button>
        );
      })}
    </div>
  );
}

function TimeFields({
  hour,
  minute,
  onChange,
}: {
  hour: number;
  minute: number;
  onChange: (h: number, m: number) => void;
}): React.JSX.Element {
  return (
    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
      <label className="field-hint">
        Hour
        <input
          className="input"
          type="number"
          min={0}
          max={23}
          value={hour}
          onChange={(e) => onChange(Number(e.target.value), minute)}
        />
      </label>
      <label className="field-hint">
        Minute
        <input
          className="input"
          type="number"
          min={0}
          max={59}
          value={minute}
          onChange={(e) => onChange(hour, Number(e.target.value))}
        />
      </label>
    </div>
  );
}

const WATCHERS_HINT =
  'Watchers look at GitHub or at a folder on this computer from time to time and run a workflow when something is new: a review request, a PR update, feedback, failed checks, an issue, or files.';

/** Suggested names for a new watcher; the card shows them as its kind. */
const WATCHER_NAMES: Record<Watcher['kind'], string> = {
  reviewRequested: 'Review requests',
  prUpdated: 'PR updates',
  feedback: 'PR feedback',
  checksFailed: 'Failed checks',
  newIssue: 'New issues',
  folderChanged: 'New files',
};

/** The optional detail of the newer kinds, next to the trigger. */
const WATCHER_DETAILS: Partial<
  Record<
    Watcher['kind'],
    { field: 'branch' | 'label' | 'pattern'; label: string; placeholder: string }
  >
> = {
  checksFailed: {
    field: 'branch',
    label: 'Branch (optional)',
    placeholder: 'blank = your open PRs',
  },
  newIssue: {
    field: 'label',
    label: 'Label (optional)',
    placeholder: 'blank = every new issue',
  },
  folderChanged: {
    field: 'pattern',
    label: 'File names (optional)',
    placeholder: 'e.g. *.pdf, *.docx',
  },
};

/** When this watcher starts a run and what the run gets. */
function WatcherHint({
  form,
  workflow,
}: {
  form: Watcher;
  workflow: Workflow | undefined;
}): React.JSX.Element {
  if (!recordsFirst(form.kind))
    return (
      <p className="field-hint">
        {form.kind !== 'reviewRequested' ||
        (workflow !== undefined && workflowConsumesPrNumber(workflow))
          ? 'Each eligible PR revision starts a distinct run, within the shared two-run limit.'
          : 'This workflow does not consume prNumber: requested reviews start one repository scan for the batch.'}{' '}
        Enabling queues a check immediately. Later checks use the interval after the last
        check, including quiet checks; they do not align to wall-clock quarter-hours.
      </p>
    );
  const what =
    form.kind === 'checksFailed' ? (
      <>
        Starts one run for each commit whose checks fail, once the other checks are done.
        After three runs without passing checks it waits until they pass. The run gets{' '}
        <code>branch</code>, <code>headSha</code> and <code>failedCount</code>
        {(form.branch ?? '').trim() === '' && (
          <>
            , and <code>prNumber</code> of your PR
          </>
        )}
        .
      </>
    ) : form.kind === 'newIssue' ? (
      <>
        Starts one run for each new issue, one after the other. The run gets{' '}
        <code>issueNumber</code> and <code>issueUrl</code>.
      </>
    ) : workflow !== undefined && workflowConsumesInput(workflow, 'filePath') ? (
      <>
        Starts one run for each file, one after the other, with its path in{' '}
        <code>filePath</code>.
      </>
    ) : (
      <>
        Starts one run for all files found together, with their paths in{' '}
        <code>filePaths</code>. For one run for each file, use{' '}
        <code>{'{{input.filePath}}'}</code> in a step.
      </>
    );
  return (
    <>
      <p className="field-hint">
        {what} To use these details, give the workflow inputs with the same names.
      </p>
      {form.kind === 'folderChanged' && (
        <p className="field-hint">
          A file counts when it stays the same for one check. Hidden files, unfinished
          downloads and tool folders such as node_modules are left out. Files that change
          while the workflow is working do not start another run.
        </p>
      )}
      <p className="field-hint">
        The first check comes right after enabling and only records what is already there.
      </p>
    </>
  );
}

function WatcherEditor({
  initial,
  onCancel,
  onSave,
}: {
  initial: Watcher;
  onCancel: () => void;
  onSave: (w: Watcher) => void;
}): React.JSX.Element {
  const workflows = useAppStore((s) => s.workflows);
  const [form, setForm] = useState<Watcher>({ ...initial });
  const set = (patch: Partial<Watcher>): void => {
    setForm((f) => ({ ...f, ...patch }));
  };
  const changeKind = (kind: Watcher['kind']): void => {
    // A folder can be checked far more often than GitHub.
    const checkIntervalSecs =
      kind === 'folderChanged'
        ? Math.min(form.checkIntervalSecs, 60)
        : form.checkIntervalSecs < minWatcherInterval(kind)
          ? 900
          : form.checkIntervalSecs;
    // A name the person did not change follows the trigger.
    const untouched = Object.values(WATCHER_NAMES).includes(form.name);
    const name = untouched ? WATCHER_NAMES[kind] : form.name;
    set({ kind, checkIntervalSecs, name });
  };
  const detail = WATCHER_DETAILS[form.kind];
  const workflow = workflows.find((item) => item.id === form.workflowId)?.definition;
  const errors = validateWatcherForm(form, workflow !== undefined);
  const nested = useNestedRisks(workflow);
  const checked = useMemo(() => withApproval(form, nested.risks), [form, nested.risks]);
  const scopeKey =
    form.enabled &&
    form.repoDir.trim() !== '' &&
    form.workflowId.trim() !== '' &&
    !nested.waiting
      ? JSON.stringify({
          watcher: checked,
          definition: workflow,
        })
      : null;
  const [scopeResult, setScopeResult] = useState<{
    key: string;
    issues: string[];
  } | null>(null);
  const checkingScope = scopeKey !== null && scopeResult?.key !== scopeKey;
  useEffect(() => {
    if (scopeKey === null) return;
    let active = true;
    const timer = setTimeout(() => {
      void getBackend()
        .watcherScopeIssues(normalizeWatcher(checked))
        .then((issues) => {
          if (active) setScopeResult({ key: scopeKey, issues });
        })
        .catch((err: unknown) => {
          if (active) setScopeResult({ key: scopeKey, issues: [errorMessage(err)] });
        });
    }, 200);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [checked, scopeKey]);
  const validation = useSubmitValidation([
    ...errors,
    ...(scopeResult?.key === scopeKey ? scopeResult.issues : []),
  ]);
  const fields = (
    <div className="modal-body">
      <div className="automation-fields">
        <div className="field">
          <label className="field-label" htmlFor="watch-name">
            Name
          </label>
          <input
            id="watch-name"
            className="input"
            value={form.name}
            onChange={(e) => set({ name: e.target.value })}
          />
        </div>
        <div className="field">
          <label className="field-label" htmlFor="watch-wf">
            Workflow
          </label>
          <select
            id="watch-wf"
            className="input"
            value={form.workflowId}
            onChange={(e) => set({ workflowId: e.target.value, inputs: {} })}
          >
            {workflows.map((w) => (
              <option key={w.id} value={w.id}>
                {w.name}
              </option>
            ))}
          </select>
        </div>
      </div>
      <div className="automation-fields">
        <div className="field">
          <label className="field-label" htmlFor="watch-kind">
            Trigger
          </label>
          <select
            id="watch-kind"
            className="input"
            value={form.kind}
            onChange={(e) => changeKind(e.target.value as Watcher['kind'])}
          >
            {Object.entries(WATCHER_KINDS).map(([kind, label]) => (
              <option key={kind} value={kind}>
                {label}
              </option>
            ))}
          </select>
        </div>
        {detail === undefined ? (
          <div className="field">
            <label className="field-label" htmlFor="watch-pr">
              PR number (for PR scopes)
            </label>
            <input
              id="watch-pr"
              className="input"
              type="number"
              placeholder="blank = all requested reviews"
              value={form.prNumber ?? ''}
              onChange={(e) => {
                set({
                  prNumber: e.target.value === '' ? undefined : Number(e.target.value),
                });
              }}
            />
          </div>
        ) : (
          <div className="field">
            <label className="field-label" htmlFor="watch-detail">
              {detail.label}
            </label>
            <input
              id="watch-detail"
              className="input"
              placeholder={detail.placeholder}
              value={form[detail.field] ?? ''}
              onChange={(e) => set({ [detail.field]: e.target.value })}
            />
          </div>
        )}
      </div>
      <div className="automation-fields">
        <DirPicker
          id="watch-dir"
          label={
            form.kind === 'folderChanged' ? 'Folder to watch' : 'Repository directory'
          }
          example={form.kind === 'folderChanged' ? 'folder' : 'repo'}
          value={form.repoDir}
          onChange={(repoDir) => set({ repoDir })}
        />
        <div className="field">
          <label className="field-label" htmlFor="watch-interval">
            Check every (seconds, ≥{minWatcherInterval(form.kind)})
          </label>
          <input
            id="watch-interval"
            className="input"
            type="number"
            min={minWatcherInterval(form.kind)}
            max={2592000}
            value={form.checkIntervalSecs}
            onChange={(e) => set({ checkIntervalSecs: Number(e.target.value) })}
          />
        </div>
      </div>
      {workflow !== undefined && (
        <AutomationInputs
          key={form.workflowId}
          form={form}
          workflow={workflow}
          onChange={(inputs) =>
            setForm((current) =>
              current.workflowId === form.workflowId ? { ...current, inputs } : current,
            )
          }
        />
      )}
      <label className="field-hint" style={{ display: 'flex', gap: 6, marginBottom: 12 }}>
        <input
          type="checkbox"
          checked={form.enabled}
          onChange={(e) => set({ enabled: e.target.checked })}
        />
        {recordsFirst(form.kind)
          ? 'Enabled (the workflow then runs on its own — review write actions first)'
          : 'Enabled (enabling runs the workflow for new revisions — review write actions first)'}
      </label>
      {nested.notice}
      <WatcherHint form={form} workflow={workflow} />
    </div>
  );
  return (
    <>
      <h3 className="modal-title">Watcher</h3>
      {fields}
      <div className="modal-footer">
        <FormError error={validation.error} />
        <button
          className="btn btn-primary"
          disabled={checkingScope || nested.waiting}
          onClick={() =>
            validation.attempt(() =>
              onSave(withApproval(withOverrides(form, workflow), nested.risks)),
            )
          }
        >
          Save watcher
        </button>
        <button className="btn btn-ghost" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </>
  );
}

function validateWatcherForm(form: Watcher, hasWorkflows: boolean): string[] {
  if (form.name.trim() === '') return ['Watcher name must not be empty.'];
  if (!hasWorkflows || form.workflowId.trim() === '')
    return ['Pick the workflow this watcher runs.'];
  if (form.repoDir.trim() === '')
    return [
      `${form.kind === 'folderChanged' ? 'A folder to watch' : 'Repository directory'} is required (Browse… or type it).`,
    ];
  // A detail of another trigger is not shown, so it must not block either.
  return validateWatcher(normalizeWatcher(form));
}

function validateScheduleForm(form: Schedule, workflow: Workflow | undefined): string[] {
  if (form.name.trim() === '') return ['Schedule name must not be empty.'];
  if (workflow === undefined || form.workflowId.trim() === '')
    return ['Pick the workflow this schedule runs.'];
  if (!validTimezone(form.timezone))
    return ['Pick a time zone from the list, or type a city such as Brussels.'];
  const kind = form.kind;
  if (kind.kind === 'oneTime') {
    if (Number.isNaN(Date.parse(kind.at)))
      return ['One-time schedules need a valid date.'];
  } else if (kind.kind === 'interval') {
    // The core stores whole seconds, hours and minutes.
    if (
      !Number.isInteger(kind.everySecs) ||
      kind.everySecs < 60 ||
      kind.everySecs > 2592000
    )
      return ['Interval must be a whole number of seconds from 60 s to 30 days.'];
  } else if (kind.kind === 'daily' || kind.kind === 'weekly') {
    if (
      !Number.isInteger(kind.hour) ||
      !Number.isInteger(kind.minute) ||
      kind.hour < 0 ||
      kind.hour > 23 ||
      kind.minute < 0 ||
      kind.minute > 59
    )
      return ['Hour must be a whole number 0–23 and minute 0–59.'];
  } else if (kind.expr.trim() === '') {
    return ['Cron expression must not be empty (e.g. “0 2 * * *”).'];
  } else {
    try {
      checkCron(kind.expr);
    } catch (err) {
      return [errorMessage(err)];
    }
  }
  if (form.enabled) {
    try {
      resolveAutomationInputs(workflow, form);
    } catch (err) {
      return [errorMessage(err)];
    }
  }
  return [];
}

function fromPrefs(stored: NotificationPrefs | null): NotificationPrefs {
  return {
    onApproval: stored?.onApproval ?? true,
    onFailure: stored?.onFailure ?? true,
    onActionableFindings: stored?.onActionableFindings ?? true,
    onScheduledSuccess: false,
    onFeedbackNeedsAction: stored?.onFeedbackNeedsAction ?? true,
  };
}

function NotificationPrefsEditor({
  prefs,
  unreadCount,
  onOpenInbox,
  onSaved,
  onMessage,
}: {
  prefs: NotificationPrefs | null;
  unreadCount: number;
  onOpenInbox: () => void;
  onSaved: () => void;
  onMessage: (message: string | null, variant?: 'info' | 'warn' | 'error') => void;
}): React.JSX.Element {
  const [form, setForm] = useState<NotificationPrefs>(() => fromPrefs(prefs));
  const [osEnabled, setOsEnabled] = useState<boolean | null>(null);
  const system = useSystem();
  useEffect(() => {
    let alive = true;
    void getBackend()
      .getSetting('notifications.os')
      .then((value) => {
        if (alive) setOsEnabled(value === '1');
      })
      .catch(() => {
        if (alive) setOsEnabled(false);
      });
    return () => {
      alive = false;
    };
  }, []);
  const toggle = (key: keyof NotificationPrefs): void => {
    setForm((f) => ({ ...f, [key]: !f[key] }));
  };
  const setOs = (on: boolean): void => {
    setOsEnabled(on);
    void getBackend()
      .setSetting('notifications.os', on ? '1' : '0')
      .catch((err: unknown) => {
        setOsEnabled(!on);
        onMessage(errorMessage(err), 'error');
      });
  };
  return (
    <section aria-label="Notification preferences" className="tool-card">
      <div className="background-card-head">
        <h3 className="card-title">Notification preferences</h3>
        <Switch
          checked={osEnabled === true}
          onChange={setOs}
          label="Also send system desktop notifications"
          onText="Desktop notifications on"
          offText="Desktop notifications off"
          disabled={osEnabled === null || !mayEdit()}
        />
      </div>
      {osEnabled === true && system === 'macos' && (
        <p className="field-hint">
          macOS shows them as <strong>Script Editor</strong>. If none appear, allow Script
          Editor in System Settings → Notifications.
        </p>
      )}
      <p className="field-hint">
        {unreadCount} unread — approvals, failures, and findings live in the{' '}
        <button className="btn btn-ghost" onClick={onOpenInbox}>
          Inbox <span aria-hidden="true">→</span>
        </button>
      </p>
      {(
        [
          ['onApproval', 'Approval needed'],
          ['onFailure', 'Failures (workflows, blocked schedules, watcher errors)'],
          ['onActionableFindings', 'Actionable P0/P1 findings'],
          ['onFeedbackNeedsAction', 'Feedback needs action'],
        ] as const
      ).map(([key, label]) => (
        <label key={key} className="field-hint" style={{ display: 'flex', gap: 6 }}>
          <input
            type="checkbox"
            checked={form[key]}
            disabled={!mayEdit()}
            onChange={() => toggle(key)}
          />
          {label}
        </label>
      ))}
      {mayEdit() && (
        <button
          className="btn"
          style={{ marginTop: 8 }}
          onClick={() => {
            void getBackend()
              .setNotificationPrefs(form)
              .then(() => {
                onMessage('Saved notification preferences.');
                onSaved();
              })
              .catch((err: unknown) => {
                onMessage(errorMessage(err), 'error');
              });
          }}
        >
          Save preferences
        </button>
      )}
    </section>
  );
}
