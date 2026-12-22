import { useEffect, useId, useState } from 'react';
import './Automations.css';
import { isMotif, type Workflow } from '../lib/workflow';
import { WorkflowInputFields } from './WorkflowInputFields';
import { getBackend, pairedBrowser } from '../lib/backend';
import {
  RISK_LABELS,
  WEEKDAYS,
  automationTriggerInputs,
  resolveAutomationInputs,
  describeScheduleKind,
  fromLocalInputValue,
  oneTimeCompleted,
  oneTimeSpent,
  newScheduleId,
  toLocalInputValue,
  validateWatcher,
  watcherNextCheck,
  workflowConsumesPrNumber,
  type NotificationPrefs,
  type RiskCategory,
  type Schedule,
  type ScheduleKind,
  type Watcher,
  type WeekdayDto,
} from '../lib/scheduler';
import { formatTime } from '../lib/time';
import { DirPicker } from './DirPicker';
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
    name: 'Review requests',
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
function loginHint(on: boolean, background: boolean): string {
  if (!on) return 'After a restart, schedules and watchers wait until you open Orchevia.';
  return background
    ? 'Orchevia starts without a window and continues your schedules and watchers.'
    : 'Orchevia opens its window. Turn on the switch above to start without one.';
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
    const timer = setInterval(() => {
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
            ? `Saved watcher '${watcher.name}'. An eligible check is queued now; unchanged revisions stay quiet.`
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
            ? `Resumed watcher '${watcher.name}'. An eligible check is queued now.`
            : `Paused watcher '${watcher.name}'. It won't check GitHub until you resume it.`,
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
                {loginHint(desktop.startAtLogin, backgroundMode)}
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
            <p>
              Watchers poll GitHub for review requests, PR updates, or feedback — and run
              a workflow only for new revisions (SHA-tracked, own comments ignored).
            </p>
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
          </div>
        )}
        {watchers.length > 0 && (
          <p className="field-hint section-hint">
            Watchers poll GitHub for review requests, PR updates, or feedback — and run a
            workflow only for new revisions (SHA-tracked, own comments ignored).
          </p>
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
                  />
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
                </div>
              </div>
              <dl className="profile-facts">
                <div>
                  <dt>Kind</dt>
                  <dd>{w.kind}</dd>
                </div>
                <div>
                  <dt>Poll every</dt>
                  <dd>{Math.round(w.checkIntervalSecs / 60)} min</dd>
                </div>
                <div>
                  <dt>Repo</dt>
                  <dd title={w.repoDir}>
                    {w.repoDir}
                    {w.prNumber !== undefined ? ` #${String(w.prNumber)}` : ''}
                  </dd>
                </div>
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
                <button className="btn" onClick={() => setEditingWatcher({ ...w })}>
                  Edit
                </button>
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
              />
            )}
            <CloseButton
              variant="card"
              label={`Delete schedule '${s.name}'`}
              title={`Delete schedule '${s.name}'`}
              onClose={onDelete}
            />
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
            <dd title={`${describeScheduleKind(s.kind)} (${s.timezone})`}>
              {describeScheduleKind(s.kind)} ({s.timezone})
            </dd>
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
          <button className="btn" onClick={onEdit}>
            Edit
          </button>
          <button className="btn btn-ghost" disabled={firing} onClick={onFire}>
            Run now
          </button>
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

const TIMEZONES = ['local', 'utc', '+01:00', '+02:00', '+04:00', '-05:00', '-08:00'];

/** Offered zones, plus a stored offset that is not in the short list. */
function timezoneOptions(current: string): string[] {
  return TIMEZONES.includes(current) ? TIMEZONES : [...TIMEZONES, current];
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
  const workflow = workflows.find((item) => item.id === form.workflowId)?.definition;
  const validation = useSubmitValidation(validateScheduleForm(form, workflow));
  const set = (patch: Partial<Schedule>): void => {
    setForm((f) => ({ ...f, ...patch }));
  };

  const updateKind = (kind: ScheduleKind): void => {
    set({ kind });
    setPreview(null);
  };

  const showPreview = (): void => {
    void getBackend()
      .schedulePreview(form.kind, form.timezone, 3)
      .then((slots) => {
        // In local time, as the schedule card shows it (the core answers in UTC).
        setPreview(
          slots.length === 0 ? 'No upcoming slots.' : slots.map(formatTime).join('\n'),
        );
      })
      .catch((err: unknown) => {
        setPreview(errorMessage(err));
      });
  };

  const fields = (
    <div className="modal-body">
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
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
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 12 }}>
        <div className="field">
          <label className="field-label" htmlFor="sched-tz">
            Timezone
          </label>
          <select
            id="sched-tz"
            className="input"
            value={form.timezone}
            onChange={(e) => {
              // Slots shown for the old timezone no longer apply.
              set({ timezone: e.target.value });
              setPreview(null);
            }}
          >
            {timezoneOptions(form.timezone).map((zone) => (
              <option key={zone} value={zone}>
                {zone === 'local' ? 'local (system time)' : zone}
              </option>
            ))}
          </select>
        </div>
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
          onClick={() => validation.attempt(() => onSave(withOverrides(form, workflow)))}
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
  const [tab, setTab] = useState(kind.kind);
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
        onChange({ kind: 'weekly', weekday: 'mon', hour: 2, minute: 0 });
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
      {kind.kind === 'weekly' && (
        <>
          <select
            className="input"
            value={kind.weekday}
            aria-label="Weekday"
            onChange={(e) => {
              onChange({
                kind: 'weekly',
                weekday: e.target.value as WeekdayDto,
                hour: kind.hour,
                minute: kind.minute,
              });
            }}
            style={{ marginBottom: 8 }}
          >
            {WEEKDAYS.map((d) => (
              <option key={d} value={d}>
                {d}
              </option>
            ))}
          </select>
          <TimeFields
            hour={kind.hour}
            minute={kind.minute}
            onChange={(hour, minute) =>
              onChange({ kind: 'weekly', weekday: kind.weekday, hour, minute })
            }
          />
        </>
      )}
      {kind.kind === 'cron' && (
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
  const workflow = workflows.find((item) => item.id === form.workflowId)?.definition;
  const errors = validateWatcherForm(form, workflow !== undefined);
  const scopeKey =
    form.enabled && form.repoDir.trim() !== '' && form.workflowId.trim() !== ''
      ? JSON.stringify({
          watcher: form,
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
        .watcherScopeIssues(form)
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
  }, [form, scopeKey]);
  const validation = useSubmitValidation([
    ...errors,
    ...(scopeResult?.key === scopeKey ? scopeResult.issues : []),
  ]);
  const fields = (
    <div className="modal-body">
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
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
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
        <div className="field">
          <label className="field-label" htmlFor="watch-kind">
            Trigger
          </label>
          <select
            id="watch-kind"
            className="input"
            value={form.kind}
            onChange={(e) => set({ kind: e.target.value as Watcher['kind'] })}
          >
            <option value="reviewRequested">GitHub review requested</option>
            <option value="prUpdated">GitHub PR updated</option>
            <option value="feedback">Check / review feedback</option>
          </select>
        </div>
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
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
        <DirPicker
          id="watch-dir"
          label="Repository directory"
          value={form.repoDir}
          onChange={(repoDir) => set({ repoDir })}
        />
        <div className="field">
          <label className="field-label" htmlFor="watch-interval">
            Check every (seconds, ≥300)
          </label>
          <input
            id="watch-interval"
            className="input"
            type="number"
            min={300}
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
        Enabled (enabling runs the workflow for new revisions — review write actions
        first)
      </label>
      <p className="field-hint">
        {form.kind !== 'reviewRequested' ||
        (workflow !== undefined && workflowConsumesPrNumber(workflow))
          ? 'Each eligible PR revision starts a distinct run, within the shared two-run limit.'
          : 'This workflow does not consume prNumber: requested reviews start one repository scan for the batch.'}{' '}
        Enabling queues a check immediately. Later checks use the interval after the last
        check, including quiet checks; they do not align to wall-clock quarter-hours.
      </p>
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
          disabled={checkingScope}
          onClick={() => validation.attempt(() => onSave(withOverrides(form, workflow)))}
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
    return ['Repository directory is required (Browse… or type it).'];
  return validateWatcher(form);
}

function validateScheduleForm(form: Schedule, workflow: Workflow | undefined): string[] {
  if (form.name.trim() === '') return ['Schedule name must not be empty.'];
  if (workflow === undefined || form.workflowId.trim() === '')
    return ['Pick the workflow this schedule runs.'];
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
          disabled={osEnabled === null}
        />
      </div>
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
          <input type="checkbox" checked={form[key]} onChange={() => toggle(key)} />
          {label}
        </label>
      ))}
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
    </section>
  );
}
