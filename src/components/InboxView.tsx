import { useRef, useState } from 'react';
import { Conversations } from './Conversations';
import { HelpMark } from './HelpMark';
import { LinkedText } from './LinkedText';
import { MenuButton } from './Menu';
import { Notice } from './Notice';
import { Segmented } from './Segmented';
import { useWaitingRecords, WaitingRecords } from './WaitingRecords';
import { StartWarningButton } from './Preflight';
import { UnsureActions, useUnsureActions, WaitingRuns } from './WaitingRuns';
import { asWritten, entryWords, shown } from '../lib/language';
import { mergeActiveRuns } from '../lib/dashboard';
import { errorMessage } from '../lib/errors';
import { offersMessages } from '../lib/business-apps';
import { chatName, serviceName, waitingChats, waitsForPerson } from '../lib/chats';
import { isAboutChat, runsWaiting, saysItWaits } from '../lib/inbox';
import { olderComputer } from '../lib/lookout';
import { getBackend, mayEdit, mayRun } from '../lib/backend';
import { OTHER_AIS_KIND } from '../lib/other-ais';
import { formatRelative, formatTime } from '../lib/time';
import { START_CHECK } from '../lib/preflight';
import { PHONE, useMedia } from '../lib/use-media';
import { useAppStore } from '../store';

export function InboxView(): React.JSX.Element {
  const notifications = useAppStore((s) => s.notifications);
  const refreshNotifications = useAppStore((s) => s.refreshNotifications);
  const setView = useAppStore((s) => s.setView);
  const openRunInRuns = useAppStore((s) => s.openRunInRuns);
  const openRecords = useAppStore((s) => s.openRecords);
  const [showRead, setShowRead] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [pendingIds, setPendingIds] = useState<Set<number>>(new Set());
  const [markingAll, setMarkingAll] = useState(false);
  // Synchronous guard: duplicate clicks in the same tick must not both fire.
  const busyRef = useRef(new Set<number>());
  const runs = useAppStore((s) => s.runs);
  /** The list can be from before: the computer did not answer, or is off. */
  const listsLate = useAppStore(
    (s) =>
      s.notificationsLate || s.activeRunsLate || s.pairedConnection?.online === false,
  );
  const activeRuns = useAppStore((s) => s.activeRuns);
  // Those stand above with their question.
  const asking = new Set(
    runsWaiting(mergeActiveRuns(runs, activeRuns)).map((run) => run.id),
  );
  // A decision on another device or a new run changes them.
  const { tables, late: tablesLate } = useWaitingRecords(
    `${runs.map((run) => run.status).join()} ${String(notifications[0]?.id ?? 0)}`,
  );
  const someWait = tables !== null && tables.length > 0;
  const chats = useAppStore((s) => s.chats);
  const openChat = useAppStore((s) => s.openChat);
  const setOpenChat = useAppStore((s) => s.setOpenChat);
  const readsMessages = useAppStore((s) =>
    s.watchers.some(({ kind }) => kind === 'newMessage'),
  );
  const talks = offersMessages() && (chats.length > 0 || readsMessages);
  const inChats = openChat !== null;
  const mine = chats.filter(waitsForPerson);
  const waiting = asking.size + (tables?.length ?? 0) + waitingChats(chats);
  const visible = notifications.filter(
    (n) =>
      (showRead || !n.read) &&
      !isAboutChat(n) &&
      !(!showRead && saysItWaits(n, asking)) &&
      // The tables stand above.
      !(!showRead && n.kind === 'records' && someWait),
  );

  const unsure = useUnsureActions();
  // An older app on the computer keeps no list of what it sent.
  const unsureLate = unsure.problem !== null && !olderComputer(unsure.problem);
  const late = listsLate || tablesLate || unsureLate;
  const isLooking =
    !late && (tables === null || (unsure.actions === null && unsure.problem === null));
  const nothing =
    visible.length === 0 &&
    asking.size === 0 &&
    mine.length === 0 &&
    !someWait &&
    (unsure.actions?.length ?? 0) === 0;

  const track = (id: number, busy: boolean): void => {
    if (busy) busyRef.current.add(id);
    else busyRef.current.delete(id);
    setPendingIds(new Set(busyRef.current));
  };

  const openRun = (notificationId: number, runId: string): void => {
    if (busyRef.current.has(notificationId)) return;
    track(notificationId, true);
    setMessage(null);
    void (async () => {
      try {
        // Mark read only after successful committed navigation; a late or
        // failed request leaves the notification unread.
        if ((await openRunInRuns(runId)) && mayRun()) {
          await getBackend().markNotificationRead(notificationId);
          await refreshNotifications();
        }
      } catch (err) {
        setMessage(errorMessage(err));
        if (useAppStore.getState().view !== 'inbox')
          useAppStore.getState().setError(errorMessage(err));
      } finally {
        track(notificationId, false);
      }
    })();
  };

  const markRead = (notificationId: number): void => {
    if (busyRef.current.has(notificationId)) return;
    track(notificationId, true);
    setMessage(null);
    void (async () => {
      try {
        await getBackend().markNotificationRead(notificationId);
        await refreshNotifications();
      } catch (err) {
        setMessage(errorMessage(err));
        if (useAppStore.getState().view !== 'inbox')
          useAppStore.getState().setError(errorMessage(err));
      } finally {
        track(notificationId, false);
      }
    })();
  };

  const openWaiting = (runId: string): void => {
    setMessage(null);
    openRunInRuns(runId).catch((err: unknown) => setMessage(errorMessage(err)));
  };

  /** A notification names the workflow. Two can have the same name. */
  const openComparison = (title: string): void => {
    const { observations, setAlongside } = useAppStore.getState();
    const named = observations.filter(({ workflowName }) => title.endsWith(workflowName));
    const [only] = named;
    if (only !== undefined && named.length === 1)
      setAlongside({ kind: 'see', id: only.observation.id });
    else setView('automations');
  };

  const unread = notifications.filter((n) => !n.read && !isAboutChat(n)).length;

  const markAllRead = (): void => {
    if (markingAll) return;
    setMarkingAll(true);
    setMessage(null);
    void (async () => {
      try {
        await getBackend().markAllNotificationsRead();
        await refreshNotifications();
      } catch (err) {
        setMessage(errorMessage(err));
      } finally {
        setMarkingAll(false);
      }
    })();
  };

  const phone = useMedia(PHONE);
  const readLabel = showRead ? 'Show only new' : 'Show what you read';

  return (
    <>
      <div className="topbar">
        <h1>Inbox</h1>
        <HelpMark />
        <span className="topbar-sub">
          {waiting === 0
            ? unread === 0
              ? late
                ? 'The computer has not answered yet.'
                : 'Nothing new.'
              : `${String(unread)} new.`
            : waiting === 1
              ? '1 waits for you.'
              : `${String(waiting)} wait for you.`}{' '}
          What needs you, and what went wrong.
        </span>
        <div className="topbar-actions">
          {!phone && (
            <>
              {/* They are about the notices, which are not on this tab. */}
              {!inChats && (
                <button className="btn" onClick={() => setShowRead(!showRead)}>
                  {readLabel}
                </button>
              )}
              {!inChats && mayRun() && (
                <button
                  className="btn"
                  disabled={markingAll || unread === 0}
                  onClick={markAllRead}
                >
                  {markingAll ? 'Marking…' : 'Mark all read'}
                </button>
              )}
              <button
                className="btn btn-ghost"
                data-help="inbox-records"
                onClick={() => openRecords(null)}
              >
                Entries for your tables <span aria-hidden="true">→</span>
              </button>
            </>
          )}
          <button
            className="btn btn-ghost"
            data-help="inbox-sent"
            onClick={() => setView('sent')}
          >
            Sent and changed <span aria-hidden="true">→</span>
          </button>
          {phone && (
            <span data-help="inbox-records">
              <MenuButton
                label="More for the Inbox"
                items={[
                  {
                    id: 'records',
                    label: 'Entries for your tables',
                    icon: 'file',
                    onSelect: () => openRecords(null),
                  },
                  ...(inChats
                    ? []
                    : [
                        {
                          id: 'read',
                          label: readLabel,
                          icon: 'eye' as const,
                          onSelect: () => setShowRead(!showRead),
                        },
                      ]),
                  ...(!inChats && mayRun()
                    ? [
                        {
                          id: 'all-read',
                          label: 'Mark all read',
                          icon: 'check' as const,
                          disabled: markingAll || unread === 0,
                          onSelect: markAllRead,
                        },
                      ]
                    : []),
                ]}
              />
            </span>
          )}
        </div>
      </div>
      <div className="view">
        {message !== null && (
          <Notice variant="error" onDismiss={() => setMessage(null)}>
            {message}
          </Notice>
        )}
        {(talks || inChats) && (
          <Segmented
            className="inbox-tabs"
            label="Show in the Inbox"
            value={inChats ? 'chats' : 'all'}
            onChange={(next) => setOpenChat(next === 'chats' ? '' : null)}
            options={[
              { value: 'all', label: 'What needs you' },
              {
                value: 'chats',
                label:
                  mine.length === 0
                    ? 'Conversations'
                    : `Conversations (${String(mine.length)})`,
              },
            ]}
          />
        )}
        {inChats ? (
          <Conversations />
        ) : (
          <>
            {mine.length > 0 && (
              <section className="waiting-list" aria-label="Conversations">
                <h2>Conversations</h2>
                {mine.map((chat) => (
                  <div key={chat.id} className="waiting-run waiting-other">
                    <span>
                      <strong dir="auto">{chatName(chat)}</strong>{' '}
                      <span className="field-hint">
                        {serviceName(chat.app)} · {formatRelative(chat.lastAt)}
                      </span>
                      <span className="chat-row-last" dir="auto">
                        {(chat.reason ?? '') === '' ? chat.lastText : chat.reason}
                      </span>
                    </span>
                    <button
                      type="button"
                      className="btn btn-primary"
                      aria-label={`Answer ${chatName(chat)}`}
                      onClick={() => setOpenChat(chat.id)}
                    >
                      Answer
                    </button>
                  </div>
                ))}
              </section>
            )}
            <WaitingRuns onOpenRun={openWaiting} />
            <WaitingRecords tables={tables} />
            <UnsureActions found={unsure} onOpenRun={openWaiting} />
            {nothing && isLooking && (
              <p className="field-hint" role="status">
                Loading…
              </p>
            )}
            {nothing && !isLooking && (
              <div className="empty-state">
                <h2>{late ? 'Nothing is known yet' : 'All caught up'}</h2>
                <p>
                  {late
                    ? 'The computer has not answered. This page asks again by itself, and then shows here what waits for you.'
                    : 'Orchevia tells you here when a run waits for your answer, fails or finds a serious problem.'}
                </p>
              </div>
            )}
            {late && !nothing && (
              <p className="field-hint" role="status">
                The computer has not answered yet, so something new can be missing here.
              </p>
            )}
            <div className="inbox-list">
              {visible.slice(0, 100).map((n) => {
                const busy = pendingIds.has(n.id);
                const hasRun = n.runId !== undefined && n.runId !== '';
                return (
                  <article
                    key={n.id}
                    className={`inbox-card${n.read ? ' is-read' : ''}`}
                    aria-label={asWritten(
                      `${shown(notificationWords(n.kind))}: ${entryWords(n.kind, n.title)}`,
                    )}
                  >
                    <span className="inbox-kind">
                      <span className={`status-pill ${notificationPill(n.kind)}`}>
                        {notificationWords(n.kind)}
                      </span>
                      {!n.read && (
                        <span className="inbox-unread" aria-label="New">
                          New
                        </span>
                      )}
                    </span>
                    <span className="inbox-content">
                      <div className="inbox-title" dir="auto">
                        {entryWords(n.kind, n.title)}
                      </div>
                      <div className="wf-card-meta inbox-body">
                        <LinkedText text={entryWords(n.kind, n.body)} />
                      </div>
                      <div className="wf-card-meta" title={formatTime(n.createdAt)}>
                        {formatRelative(n.createdAt)}
                      </div>
                    </span>
                    <span className="inbox-actions">
                      {n.kind === START_CHECK && <StartWarningButton notification={n} />}
                      {n.kind === 'alongside' && (
                        <button className="btn" onClick={() => openComparison(n.title)}>
                          Compare
                        </button>
                      )}
                      {n.kind === OTHER_AIS_KIND && mayEdit() && (
                        <button className="btn" onClick={() => setView('apps')}>
                          Open Apps
                        </button>
                      )}
                      {hasRun && (
                        <button
                          className="btn"
                          disabled={busy}
                          onClick={() => {
                            const runId = n.runId;
                            if (runId === undefined || runId === '') return;
                            openRun(n.id, runId);
                          }}
                        >
                          {busy ? 'Opening…' : 'Open run'}
                        </button>
                      )}
                      {!n.read && mayRun() && (
                        <button
                          className="btn btn-ghost"
                          disabled={busy}
                          onClick={() => markRead(n.id)}
                        >
                          Mark read
                        </button>
                      )}
                    </span>
                  </article>
                );
              })}
            </div>
          </>
        )}
      </div>
    </>
  );
}

/** The kind of a notification in the words of the person. */
function notificationWords(kind: string): string {
  switch (kind) {
    case 'approval':
    case 'feedback':
    case 'records':
      return 'Needs you';
    case 'failure':
      return 'Failed';
    case 'success':
      return 'Done';
    case 'findings':
      return 'Problem';
    case 'budget':
      return 'Costs';
    case 'message':
      return 'Message';
    case 'workspace':
      return 'Your devices';
    case 'alongside':
      return 'Alongside you';
    case OTHER_AIS_KIND:
      return 'Other AIs';
    case 'update':
      return 'Orchevia';
    case START_CHECK:
    case 'schedule-blocked':
    case 'schedule-failed':
    case 'watcher-error':
      return 'Automation';
    default:
      return 'News';
  }
}

function notificationPill(kind: string): string {
  switch (kind) {
    case 'failure':
      return 'status-failed';
    case 'success':
      return 'status-succeeded';
    case 'approval':
    case 'feedback':
    case 'records':
      return 'status-paused';
    default:
      return 'status-cancelled';
  }
}
