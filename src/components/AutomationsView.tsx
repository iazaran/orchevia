import { useEffect, useState } from 'react';
import { getBackend, lookAgain, mayEdit, mayRun, pairedBrowser } from '../lib/backend';
import { errorMessage } from '../lib/errors';
import { shown } from '../lib/language';
import {
  KEEP_AWAKE_CHOICES,
  KEEP_AWAKE_SETTING,
  parseKeepAwake,
  type KeepAwake,
} from '../lib/keep-awake';
import {
  newScheduleId,
  oneTimeCompleted,
  oneTimeSpent,
  scheduleKindProblem,
  recordsFirst,
  watcherNextCheck,
  type NotificationPrefs,
  type Schedule,
  type Watcher,
} from '../lib/scheduler';
import { isAboutChat } from '../lib/inbox';
import { readLocal, writeLocal } from '../lib/storage';
import { formatTime } from '../lib/time';
import { scheduleWhen } from '../lib/time-zones';
import type { DesktopInfo } from '../lib/updates';
import { everyText, KINDS, watchedPlace } from '../lib/watch-kinds';
import { tellsOnly } from '../lib/lookout';
import type { Workflow } from '../lib/workflow';
import { useAppStore, type AutomationIntent } from '../store';
import { HelpMark } from './HelpMark';
import { AlertChannels } from './AlertChannels';
import './Automations.css';
import { CloseButton } from './CloseButton';
import { confirmDialog } from './ConfirmDialog';
import { EditOnly } from './EditOnly';
import { LookoutOffer } from './LookoutCards';
import { Modal } from './Modal';
import { Notice, useNoticeMessage } from './Notice';
import { AlongsideLines, useHandOver } from './Alongside';
import { useResume } from './ResumeQuestion';
import { KEPT_NEWER, replacement, toChange } from './mayReplace';
import { emptySchedule, ScheduleEditor } from './ScheduleEditor';
import { Switch } from './Switch';
import { TouchDialog } from './TouchLabel';
import { useSystem } from './useSystem';
import { useMailboxes } from './Mailboxes';
import { WatcherEditor } from './WatcherEditor';

function emptyWatcher(
  workflowId: string,
  known: Partial<Watcher> & Pick<Watcher, 'kind'> = { kind: 'newEntry' },
): Watcher {
  return {
    id: newScheduleId('watch'),
    name: shown(KINDS[known.kind].name),
    workflowId,
    repoDir: '',
    enabled: true,
    checkIntervalSecs: KINDS[known.kind].every,
    ...known,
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

/** Orchevia can say what came while such a watcher was paused. */
function asksAboutPause(watcher: Watcher): boolean {
  return watcher.kind === 'folderChanged' || watcher.kind === 'newEntry';
}

/** What closing the window does, given background mode and the tray. */
function backgroundHint(on: boolean, desktop: DesktopInfo | null): string {
  if (!on)
    return 'Closing the window quits Orchevia, so automations stop until you open it again.';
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
  if (!on) return 'After a restart, automations wait until you open Orchevia.';
  const starts = background
    ? 'Orchevia starts without a window and continues your automations.'
    : 'Orchevia opens its window. Turn on the switch above to start without one.';
  // macOS has its own switch for each app, which wins and which no app can read.
  return platform === 'macos'
    ? `${starts} It must also be on in System Settings → General → Login Items.`
    : starts;
}

/** Why a start is held back, for what the computer writes down (`defer`). */
const HELD_BACK: Readonly<Record<string, string>> = {
  'run limit reached': 'As many runs as may work at once are open.',
  'the monthly AI budget is used up':
    'The AI budget of this month is used up. You can raise it in Usage.',
  'workflow already active': 'An earlier run of this workflow is still open.',
  'an update is installing': 'An update was being installed.',
  'another run is starting': 'Another run was starting.',
  'a run is still open in its workspace folder':
    'Another run is still open in the same folder.',
};

/** A slot in the past that has not run yet: held back, or waiting for the next check. */
function overdueNote(schedule: Schedule): string | null {
  if (!schedule.enabled || schedule.nextRunAt === undefined) return null;
  if (Date.parse(schedule.nextRunAt) > Date.now()) return null;
  const why = schedule.lastStatus?.replace(/^deferred: /, '') ?? '';
  return schedule.deferredSlot !== undefined
    ? `Held back. ${HELD_BACK[why] ?? 'It waits for its turn.'}`
    : 'It starts with the next look, within a minute, unless a limit holds it.';
}

/** What the last look brought, or why there is none yet. */
function lastResult({ enabled, kind, lastResult }: Watcher): string {
  if (lastResult !== undefined) return lastResult;
  if (!enabled) return kind === 'newMessage' ? 'Nothing yet' : 'never checked';
  return kind === 'newMessage'
    ? 'Waiting for the first message'
    : 'Waiting for first check';
}

/** A form that another page began opens this page anew, also when it is open. */
export function AutomationsView(): React.JSX.Element {
  const pending = useAppStore((s) => s.pendingAutomation);
  const [page, setPage] = useState({ begun: pending, round: 0 });
  if (pending !== null && pending !== page.begun)
    setPage({ begun: pending, round: page.round + 1 });
  return <Automations key={page.round} begun={page.begun} />;
}

function Automations({ begun }: { begun: AutomationIntent | null }): React.JSX.Element {
  const schedules = useAppStore((s) => s.schedules);
  const current = useAppStore((s) => s.automationsCurrent);
  const watchers = useAppStore((s) => s.watchers);
  const workflows = useAppStore((s) => s.workflows);
  const notifications = useAppStore((s) => s.notifications);
  const unreadCount = notifications.filter((n) => !n.read && !isAboutChat(n)).length;
  const setView = useAppStore((s) => s.setView);
  const setTemplateDomain = useAppStore((s) => s.setTemplateDomain);
  const setLookout = useAppStore((s) => s.setLookout);
  const notificationPrefs = useAppStore((s) => s.notificationPrefs);
  const backgroundMode = useAppStore((s) => s.backgroundMode);
  const refreshAutomations = useAppStore((s) => s.refreshAutomations);
  const refreshNotifications = useAppStore((s) => s.refreshNotifications);

  const [editingSchedule, setEditingSchedule] = useState<Schedule | null>(
    begun?.kind === 'schedule' ? begun.schedule : null,
  );
  const [editingWatcher, setEditingWatcher] = useState<Watcher | null>(() =>
    begun?.kind === 'watcher' ? emptyWatcher(begun.workflowId, begun.preset) : null,
  );
  useEffect(() => {
    if (begun !== null) useAppStore.getState().setPendingAutomation(null);
  }, [begun]);
  // The first form came with it, and what starts the workflow may be known.
  const [begunId] = useState(editingSchedule?.id ?? editingWatcher?.id);
  const begunFor =
    begun?.kind === 'schedule' ? begun.schedule.workflowId : begun?.workflowId;
  const kindKnown =
    begun?.kind === 'watcher' &&
    begun.preset !== undefined &&
    editingWatcher?.id === begunId;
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

  const [firstWorkflow] = workflows;
  const newSchedule = (workflowId: string | undefined): void => {
    const workflow = workflows.find(({ id }) => id === workflowId) ?? firstWorkflow;
    if (workflow !== undefined) setEditingSchedule(emptySchedule(workflow));
  };
  // With more than one workflow, the person says which of them it is.
  const newWatcher = (): void => {
    if (firstWorkflow !== undefined)
      setEditingWatcher(emptyWatcher(workflows.length === 1 ? firstWorkflow.id : ''));
  };
  // Another page saved the workflow before it opened this form.
  const closeForm = (): void => {
    const id = editingSchedule?.id ?? editingWatcher?.id;
    setEditingSchedule(null);
    setEditingWatcher(null);
    if (id === undefined || id !== begunId) return;
    if (begun?.kind === 'watcher' && begun.nothingSaved === true) return;
    const name = workflows.find((w) => w.id === begunFor)?.name;
    if (name !== undefined)
      setMessage(`The workflow '${name}' is saved. It does not start by itself yet.`);
  };
  /** The comparison that this new automation comes from. */
  const turnsOn = (id: string): string | undefined =>
    begun?.kind === 'watcher' && id === begunId ? begun.alongside : undefined;
  const reload = (): void => {
    void Promise.all([refreshAutomations(), refreshNotifications()]);
  };
  const handOver = useHandOver((message) => {
    setMessage(message);
    reload();
  });
  const { mailboxes } = useMailboxes();
  const place = (watcher: Watcher): { label: string; text: string } =>
    watchedPlace(
      watcher,
      (id) => workflowName(workflows, id),
      (id) => mailboxes?.find((one) => one.id === id)?.address,
    );

  useEffect(() => {
    // The scheduler runs independently; refresh visible status while this
    // view is open, including quiet checks that create no run or notification.
    return lookAgain(() => void refreshAutomations(), 5000);
  }, [refreshAutomations]);

  /** Workflows offers to set up a start until there is one. */
  const startIsSetUp = (workflowId: string): void =>
    useAppStore.getState().setStartWish(workflowId, null);
  // A problem is shown in the form, where it can be corrected.
  const saveSchedule = async (schedule: Schedule): Promise<void> => {
    const checked = await replacement(schedule, editingSchedule, () =>
      getBackend().listSchedules(),
    );
    if (!checked) throw new Error(KEPT_NEWER);
    await getBackend().saveSchedule(schedule, checked.expected);
    startIsSetUp(schedule.workflowId);
    setEditingSchedule(null);
    setMessage(
      schedule.enabled
        ? `Saved schedule '${schedule.name}'.`
        : `Saved schedule '${schedule.name}'. It is off.`,
    );
    reload();
  };
  const saveWatcher = async (watcher: Watcher): Promise<void> => {
    const checked = await replacement(watcher, editingWatcher, () =>
      getBackend().listWatchers(),
    );
    if (!checked) throw new Error(KEPT_NEWER);
    const paused = watchers.some((one) => one.id === watcher.id && !one.enabled);
    if (watcher.enabled && paused && asksAboutPause(watcher)) {
      // Save the rest first: turning it on asks what to do with the pause.
      const saved = await getBackend().saveWatcher(
        { ...watcher, enabled: false },
        checked.expected,
      );
      startIsSetUp(watcher.workflowId);
      setEditingWatcher(null);
      reload();
      resumeWatcher(saved);
      return;
    }
    const compared = watcher.enabled
      ? await handOver.find(turnsOn(watcher.id))
      : undefined;
    // On, it would work with what is new before the question is answered.
    await getBackend().saveWatcher(
      compared === undefined ? watcher : { ...watcher, enabled: false },
      checked.expected,
    );
    startIsSetUp(watcher.workflowId);
    setEditingWatcher(null);
    if (compared !== undefined) {
      await handOver
        .begin(compared, watcher)
        .catch((err: unknown) => setMessage(errorMessage(err), 'error'));
      reload();
      return;
    }
    setMessage(
      !watcher.enabled
        ? `Saved automation '${watcher.name}'. It is off.`
        : watcher.kind === 'newMessage'
          ? `Saved automation '${watcher.name}'. The next message starts a run.`
          : recordsFirst(watcher.kind) && watcher.startWithNewest !== true
            ? `Saved automation '${watcher.name}'. It first records what is already there.`
            : `Saved automation '${watcher.name}'. The first check comes now.`,
    );
    reload();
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
    const next = { ...schedule, enabled };
    void replacement(
      next,
      toChange(schedule),
      () => getBackend().listSchedules(),
      'This automation was changed meanwhile. Try again.',
    )
      .then((ok) => {
        return ok ? getBackend().saveSchedule(next, ok.expected) : null;
      })
      .then((saved) => {
        if (!saved) {
          reload();
          return;
        }
        setMessage(
          enabled
            ? `Resumed schedule '${schedule.name}'.`
            : `Paused schedule '${schedule.name}'. It won't run until you resume it.`,
        );
        reload();
      })
      .catch((err: unknown) => {
        reload();
        const text = errorMessage(err);
        setMessage(
          enabled && /trust/i.test(text)
            ? `'${schedule.name}' needs your permission first. Open Edit, look at what it can touch and allow it.`
            : text,
          'error',
        );
      })
      .finally(() => {
        markSaving(schedule.id, false);
      });
  };

  // What came while a folder or a site was not watched is shown first.
  const { resuming, resume, question } = useResume({
    onError: (text) => {
      setMessage(text, 'error');
      reload();
    },
    onResumed: (watcher, told) => {
      setMessage(
        told > 0
          ? `Resumed automation '${watcher.name}'. What came in the pause starts a run now.`
          : `Resumed automation '${watcher.name}'. What comes from now on starts a run.`,
      );
      reload();
    },
  });
  const resumeWatcher = (watcher: Watcher): void => {
    const workflow = workflows.find((one) => one.id === watcher.workflowId);
    resume({
      id: watcher.id,
      original: watcher,
      name: watcher.name,
      kind: watcher.kind === 'folderChanged' ? 'folder' : 'feed',
      onlyTells: workflow !== undefined && tellsOnly(workflow.definition),
    });
  };
  const setWatcherEnabled = (watcher: Watcher, enabled: boolean): void => {
    if (enabled && asksAboutPause(watcher)) {
      resumeWatcher(watcher);
      return;
    }
    markSaving(watcher.id, true);
    const next = { ...watcher, enabled };
    void replacement(
      next,
      toChange(watcher),
      () => getBackend().listWatchers(),
      'This automation was changed meanwhile. Try again.',
    )
      .then((ok) => {
        return ok ? getBackend().saveWatcher(next, ok.expected) : null;
      })
      .then((saved) => {
        if (!saved) {
          reload();
          return;
        }
        setMessage(
          enabled
            ? recordsFirst(watcher.kind)
              ? `Resumed automation '${watcher.name}'. What changed while it was paused does not start a run.`
              : `Resumed automation '${watcher.name}'. It checks now.`
            : `Paused automation '${watcher.name}'. It won't check anything until you resume it.`,
        );
        reload();
      })
      .catch((err: unknown) => {
        reload();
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
          ? `${activeRuns === 1 ? 'The run that is going on stops.' : `${String(activeRuns)} runs that are going on stop.`} Automations pause until you open Orchevia again.`
          : 'Automations pause until you open Orchevia again.',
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

  // On an empty page it stands in the middle, where the page explains itself.
  const newAutomation = mayEdit() && (
    <button
      className="btn btn-primary"
      data-help="automation-new"
      disabled={firstWorkflow === undefined}
      onClick={newWatcher}
    >
      + New automation
    </button>
  );

  return (
    <>
      <div className="topbar">
        <h1>Automations</h1>
        <HelpMark />
        <span className="topbar-sub">
          What starts by itself, and how you hear about it.
        </span>
        <div className="topbar-actions">
          {schedules.length + watchers.length > 0 && newAutomation}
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
              Workflows start by themselves while Orchevia is running on this computer.
              <strong> Background mode</strong> keeps it running after you close the
              window.
            </span>{' '}
          </Notice>
        )}

        {schedules.length + watchers.length === 0 && (
          <div className="empty-state">
            <h2>Nothing starts by itself yet</h2>
            <p>
              Let a workflow start at the times you choose, or when something happens: a
              new mail or message, a new entry on a site, a file in a folder or news on
              GitHub.
            </p>
            {mayEdit() && (
              <div className="template-actions">
                {firstWorkflow !== undefined && newAutomation}
                <button
                  className={`btn${firstWorkflow === undefined ? ' btn-primary' : ''}`}
                  onClick={() => {
                    setTemplateDomain('everyday');
                    setView('templates');
                  }}
                >
                  Pick a ready helper
                </button>
              </div>
            )}
          </div>
        )}

        {schedules.length + watchers.length > 0 && (
          <h2 className="section-title">
            Your automations ({schedules.length + watchers.length})
          </h2>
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
              onEdit={() => setEditingSchedule(toChange(s))}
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
                    label={`Run automation '${w.name}'`}
                    title={w.enabled ? 'Pause this automation' : 'Resume this automation'}
                    onText="On"
                    offText="Paused"
                    busy={saving.has(w.id) || resuming === w.id}
                    disabled={!mayEdit()}
                  />
                  {mayEdit() && (
                    <CloseButton
                      variant="card"
                      label={`Delete automation '${w.name}'`}
                      title={`Delete automation '${w.name}'`}
                      onClose={() => {
                        void confirmDialog({
                          title: `Delete automation '${w.name}'?`,
                          message:
                            'The workflow is kept; only this automation is removed.',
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
                  <dt>Starts when</dt>
                  <dd>{KINDS[w.kind].title}</dd>
                </div>
                {w.kind !== 'newMessage' && (
                  <div>
                    <dt>Check every</dt>
                    <dd>{everyText(w.checkIntervalSecs)}</dd>
                  </div>
                )}
                <div>
                  <dt>{place(w).label}</dt>
                  <dd title={place(w).text}>{place(w).text}</dd>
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
                {w.words !== undefined && (
                  <div>
                    <dt>Words</dt>
                    <dd title={w.words}>{w.words}</dd>
                  </div>
                )}
                {w.pattern !== undefined && (
                  <div>
                    <dt>File names</dt>
                    <dd title={w.pattern}>{w.pattern}</dd>
                  </div>
                )}
                {/* A message starts its run when it comes. */}
                {w.kind !== 'newMessage' && (
                  <>
                    <div>
                      <dt>Next check</dt>
                      <dd title={current ? watcherNextCheck(w) : undefined}>
                        {!current
                          ? 'Not known'
                          : !w.enabled
                            ? 'Paused'
                            : watcherNextCheck(w) !== undefined
                              ? formatTime(watcherNextCheck(w) ?? '')
                              : 'It checks soon'}
                      </dd>
                    </div>
                    <div>
                      <dt>Last check</dt>
                      <dd title={w.lastCheckedAt}>
                        {w.lastCheckedAt !== undefined
                          ? formatTime(w.lastCheckedAt)
                          : 'never'}
                      </dd>
                    </div>
                  </>
                )}
              </dl>
              <div className="watcher-result" title={lastResult(w)}>
                <span className="field-label">Last result</span>
                <span>{lastResult(w)}</span>
              </div>
              {!w.enabled && w.lastCheckedAt !== undefined && asksAboutPause(w) && (
                <p className="field-hint">
                  Nothing is lost in a pause. When you resume, you see what came in the
                  meantime and choose whether it still counts.
                </p>
              )}
              <div className="profile-actions">
                {mayEdit() && (
                  <button className="btn" onClick={() => setEditingWatcher(toChange(w))}>
                    Edit
                  </button>
                )}
                <TouchButton
                  workflow={workflows.find((one) => one.id === w.workflowId)?.definition}
                />
              </div>
            </div>
          ))}
        </div>

        {mayEdit() && (
          <LookoutOffer
            text="Hear about new files or headlines, without a workflow of your own:"
            onOpen={setLookout}
          />
        )}
        {question}

        <section aria-label="Background mode" className="tool-card background-card">
          <EditOnly>
            <div className="background-card-head">
              <h2 className="card-title">Background mode</h2>
              <Switch
                checked={backgroundMode}
                onChange={toggleBackground}
                label="Keep running when the window closes"
                onText="Keeps running when you close the window"
                offText="Stops when you close the window"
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
              Orchevia looks every minute what is due. A start can wait for a run that
              still works, and your monthly budget can hold it.
            </span>
          </div>
        </section>

        <AlongsideLines />
        {handOver.question}

        {editingSchedule !== null && (
          <Modal
            label="Schedule editor"
            onClose={closeForm}
            closeLabel="Close schedule editor"
            onBackdrop={closeForm}
          >
            <ScheduleEditor
              initial={editingSchedule}
              isNew={!schedules.some((s) => s.id === editingSchedule.id)}
              onCancel={closeForm}
              onSave={saveSchedule}
            />
          </Modal>
        )}
        {editingWatcher !== null && (
          <Modal
            label="Automation editor"
            onClose={closeForm}
            closeLabel="Close automation editor"
            onBackdrop={closeForm}
          >
            <WatcherEditor
              initial={editingWatcher}
              isNew={!watchers.some((w) => w.id === editingWatcher.id)}
              kindKnown={kindKnown}
              onCancel={closeForm}
              onSave={saveWatcher}
              onTime={() => {
                setEditingWatcher(null);
                newSchedule(editingWatcher.workflowId);
              }}
              // Once it is saved, or the comparison was already there, this is
              // no question any more.
              onAlongside={
                watchers.some((w) => w.id === editingWatcher.id) ||
                turnsOn(editingWatcher.id) !== undefined
                  ? undefined
                  : (watcher) => {
                      setEditingWatcher(null);
                      useAppStore.getState().setAlongside({
                        kind: 'begin',
                        workflowId: watcher.workflowId,
                        watcher,
                      });
                    }
              }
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

function TouchButton({
  workflow,
}: {
  workflow: Workflow | undefined;
}): React.JSX.Element | null {
  const [open, setOpen] = useState(false);
  if (workflow === undefined) return null;
  return (
    <>
      <button className="btn btn-ghost" onClick={() => setOpen(true)}>
        What it can touch
      </button>
      {open && <TouchDialog workflow={workflow} onClose={() => setOpen(false)} />}
    </>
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
  const current = useAppStore((state) => state.automationsCurrent);
  const invalid = scheduleKindProblem(s.kind) !== null;
  // An older computer may still honour a cached slot. Keep Pause available.
  const stillOn = invalid && s.enabled && !!pairedBrowser();
  const when = scheduleWhen(s);
  return (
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
          {invalid && !stillOn ? (
            <span className="status-pill status-paused">Paused</span>
          ) : !s.enabled && oneTimeSpent(s) !== null ? (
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
      <dl className="profile-facts">
        <div>
          <dt>Starts</dt>
          <dd title={when}>{when}</dd>
        </div>
        <div>
          <dt>Next start</dt>
          <dd title={current && !invalid ? s.nextRunAt : undefined}>
            {stillOn
              ? 'This schedule may still run. Pause it and check the time on the computer.'
              : invalid
                ? 'Check the time of this schedule.'
                : !current
                  ? 'Not known'
                  : !s.enabled && oneTimeSpent(s) !== null
                    ? '—'
                    : !s.enabled
                      ? 'Paused'
                      : s.nextRunAt !== undefined
                        ? formatTime(s.nextRunAt)
                        : '—'}
            {!invalid && current && overdueNote(s) !== null && (
              <span className="fact-note">{overdueNote(s)}</span>
            )}
          </dd>
        </div>
        <div>
          <dt>Last start</dt>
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
        <TouchButton workflow={workflow} />
      </div>
    </div>
  );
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
    <section aria-label="What you hear about" className="tool-card">
      <div className="background-card-head">
        <h3 className="card-title">What you hear about</h3>
        <Switch
          checked={osEnabled === true}
          onChange={setOs}
          label="Show notifications on this computer"
          onText="Shown on this computer"
          offText="Only in the Inbox"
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
        Everything stays in the{' '}
        <button className="btn btn-ghost" onClick={onOpenInbox}>
          Inbox{unreadCount > 0 && ` (${String(unreadCount)} new)`}{' '}
          <span aria-hidden="true">→</span>
        </button>
      </p>
      {(
        [
          ['onApproval', 'A run or a conversation waits for you'],
          ['onFailure', 'Something failed or could not start'],
          ['onActionableFindings', 'A check found a serious problem'],
          ['onFeedbackNeedsAction', 'Someone answered on GitHub, and it needs you'],
        ] as const
      ).map(([key, label]) => (
        <label key={key} className="check-row">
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
                onMessage('Saved.');
                onSaved();
              })
              .catch((err: unknown) => {
                onMessage(errorMessage(err), 'error');
              });
          }}
        >
          Save
        </button>
      )}
    </section>
  );
}
