import { useEffect, useMemo, useState, useRef } from 'react';
import { subscribeWindows, isWindowOpen } from './lib/windows';
import { watchCardLayout } from './lib/card-layout';
import { ViewErrorBoundary } from './components/ErrorBoundary';
import { Notice, NoticeHost } from './components/Notice';
import { AdvisorView } from './components/AdvisorView';
import { AgentsView } from './components/AgentsView';
import { ConfirmHost, confirmDialog } from './components/ConfirmDialog';
import { ConnectAiWindow } from './components/ConnectAiWindow';
import { FirstResult } from './components/FirstResult';
import { ConversationsView } from './components/Conversations';
import { InboxView } from './components/InboxView';
import { RecordsView } from './components/RecordsView';
import { SentView } from './components/SentView';
import { OnboardingWizard } from './components/OnboardingWizard';
import { useTheme } from './components/ThemeToggle';
import { GeneralSettings, isSettingsView } from './components/SettingsView';
import { WorkspaceLoader } from './components/WorkspaceLoader';
import { WorkspaceShortcut } from './components/ConnectedWorkspace';
import { AutomationsView } from './components/AutomationsView';
import { KeysView } from './components/KeysView';
import { WebsitesView } from './components/WebsitesView';
import { AppsView, ToolsView } from './components/EnvironmentView';
import { MemoryView } from './components/MemoryView';
import { RunMemoryView } from './components/RunMemoryView';
import { RunsView } from './components/RunsView';
import { TemplatesView } from './components/TemplatesView';
import { UsageView } from './components/UsageView';
import { WorkflowsView } from './components/WorkflowsView';
import { AssistantsView } from './components/AssistantsView';
import { HomeView } from './components/HomeView';
import { CommandPalette } from './components/CommandPalette';
import { RepeatedWorkDialog } from './components/RepeatedWork';
import { Lookout } from './components/Lookout';
import { CatchDemosWindow } from './components/CatchDemosWindow';
import { AlongsideWindow } from './components/Alongside';
import { AppsWindow } from './components/AppsWindow';
import { TeachWindow } from './components/TeachWindow';
import { ShortcutsDialog } from './components/ShortcutsDialog';
import { isTypingTarget, shortcutFor } from './lib/shortcuts';
import { showsConversations, useAppStore, viewAllowed, type View } from './store';
import { mergeActiveRuns } from './lib/dashboard';
import { waitingChats } from './lib/chats';
import { inboxCount } from './lib/inbox';
import { shown, useLanguage } from './lib/language';
import { syncLanguage } from './lib/language-choice';
import { isNestedRun } from './lib/nested';
import { errorMessage } from './lib/errors';
import { onboardingCompleted } from './lib/onboarding';
import { readLocal, writeLocal } from './lib/storage';
import { PHONE, useMedia } from './lib/use-media';
import { getBackend, mayEdit, pairedBrowser } from './lib/backend';
import { AccessNote } from './components/EditOnly';
import { ModeSwitch } from './components/ModeSwitch';
import { PageHelp } from './components/PageHelp';
import { PAGE_HELP } from './lib/page-help';
import { PhoneNav } from './components/PhoneNav';
import { version } from '../package.json';
import { UpdateBanner, useAutomaticUpdateChecks } from './components/Updates';
import { ImportantChangeBar } from './components/ImportantChange';
import { BrandMark, Icon, type IconName } from './components/Icon';

/** The everyday pages; the rest live under Settings (the gear below). */
const NAV: { id: View; label: string; icon: IconName }[] = [
  { id: 'home', label: 'Home', icon: 'home' },
  { id: 'conversations', label: 'Conversations', icon: 'chat' },
  { id: 'workflows', label: 'Workflows', icon: 'workflows' },
  { id: 'templates', label: 'Templates', icon: 'templates' },
  { id: 'runs', label: 'Runs', icon: 'runs' },
  { id: 'automations', label: 'Automations', icon: 'automations' },
  { id: 'assistants', label: 'Assistants', icon: 'briefcase' },
];

/** For what a button does later, outside of drawing. */
const store = useAppStore.getState;

export function App(): React.JSX.Element {
  const view = useAppStore((s) => s.view);
  const setView = useAppStore((s) => s.setView);
  const refreshAll = useAppStore((s) => s.refreshAll);
  const loading = useAppStore((s) => s.loading);
  const [opening, setOpening] = useState(true);
  const error = useAppStore((s) => s.error);
  const setError = useAppStore((s) => s.setError);
  const notifications = useAppStore((s) => s.notifications);
  const runs = useAppStore((s) => s.runs);
  const activeRuns = useAppStore((s) => s.activeRuns);
  const talks = useAppStore(showsConversations);
  const waitingCount = useAppStore((s) => waitingChats(s.chats));
  const inbox = useMemo(
    () => inboxCount(notifications, mergeActiveRuns(runs, activeRuns)),
    [notifications, runs, activeRuns],
  );
  const running = useMemo(
    () =>
      mergeActiveRuns(runs, activeRuns).filter(
        // A run counts once, with the runs its steps start.
        (run) => run.status === 'running' && !isNestedRun(run),
      ),
    [runs, activeRuns],
  );
  const runsCurrent = useAppStore((s) => s.runsCurrent);
  const runningCount = runsCurrent ? running.length : 0;
  const { theme, setTheme } = useTheme();
  const phone = useMedia(PHONE);
  const { ready: speaks } = useLanguage();
  useEffect(() => {
    // Without the saved choice, the one of this window stays.
    void syncLanguage().catch(() => undefined);
  }, []);
  const firstResultOpen = useAppStore((s) => s.firstResultOpen);
  const wizardOpen = useAppStore((s) => s.wizardOpen);
  const setWizardOpen = useAppStore((s) => s.setWizardOpen);
  const connectAiOpen = useAppStore((s) => s.connectAiOpen);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const repeatsOpen = useAppStore((s) => s.repeatsOpen);
  const lookout = useAppStore((s) => s.lookout);
  const alongside = useAppStore((s) => s.alongside);
  const appsOpen = useAppStore((s) => s.appsOpen);
  const teachOpen = useAppStore((s) => s.teachOpen);
  const demo = useAppStore((s) => s.demo);
  const setRepeatsOpen = useAppStore((s) => s.setRepeatsOpen);
  const shortcutsOpen = useAppStore((s) => s.shortcutsOpen);
  const setShortcutsOpen = useAppStore((s) => s.setShortcutsOpen);
  const helpOpen = useAppStore((s) => s.helpOpen);
  const setHelpOpen = useAppStore((s) => s.setHelpOpen);
  useAutomaticUpdateChecks();
  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    // A reconnect can arrive only once in fallback mode. Refresh activity
    // behind a dialog without replacing the data being edited in that dialog.
    const resumeActivity = (): void => {
      if (disposed || document.hidden) return;
      const state = useAppStore.getState();
      if (!state.pairedConnection?.online) return;
      const reads: Promise<void>[] = [];
      if (!state.runsCurrent) reads.push(state.refreshRuns(), state.refreshActiveRuns());
      if (!state.automationsCurrent) reads.push(state.refreshAutomations());
      void Promise.all(reads).catch(() => undefined);
    };
    // On the computer: something changed that this window did not read yet.
    let missed = false;
    const refresh = (): void => {
      if (disposed) return;
      if (document.hidden) {
        missed = true;
        return;
      }
      if (document.querySelector('[aria-modal="true"]')) {
        missed = true;
        if (browser) resumeActivity();
        return;
      }
      missed = false;
      const state = useAppStore.getState();
      window.dispatchEvent(new Event('orchevia-refresh-view'));
      void Promise.all([
        state.refreshWorkflows(),
        state.refreshProfiles(),
        state.refreshLibrary(),
        state.refreshAutomations(),
        state.refreshIntegrations(!!browser),
        state.refreshWorkspaceRoot(),
        state.refreshRuns(),
        state.refreshActiveRuns(),
      ]).catch(() => undefined);
    };
    const readMissed = (): void => {
      if (missed && !document.hidden) refresh();
    };
    const stopWatching = subscribeWindows(() => {
      // Wait for the portal to leave the document. A nested dialog may replace it.
      if (missed && !isWindowOpen()) queueMicrotask(readMissed);
    });
    const browser = pairedBrowser();
    if (browser) {
      window.addEventListener('orchevia-workspace-changed', refresh);
      document.addEventListener('visibilitychange', resumeActivity);
    } else if ('__TAURI_INTERNALS__' in window) {
      void import('@tauri-apps/api/event')
        .then(({ listen }) => listen('orchevia://workspace-changed', refresh))
        .then((stop) => {
          if (disposed) stop();
          else unlisten = stop;
        });
    }
    document.addEventListener('visibilitychange', readMissed);
    return () => {
      disposed = true;
      stopWatching();
      unlisten?.();
      window.removeEventListener('orchevia-workspace-changed', refresh);
      document.removeEventListener('visibilitychange', resumeActivity);
      document.removeEventListener('visibilitychange', readMissed);
    };
  }, []);
  useEffect(() => {
    if (
      !['automations', 'apps', 'tools', 'usage', 'home', 'templates', 'agents'].includes(
        view,
      )
    )
      return;
    const root = document.getElementById('main-content');
    if (root) return watchCardLayout(root);
  }, [view]);
  useEffect(() => {
    const refresh = (): void => {
      document.documentElement.classList.toggle('window-hidden', document.hidden);
    };
    refresh();
    document.addEventListener('visibilitychange', refresh);
    return () => document.removeEventListener('visibilitychange', refresh);
  }, []);
  // Ctrl/⌘ + 1–6 open the sidebar pages, Ctrl/⌘ + , Settings, ? the list of
  // keys. Like the palette, they wait while another dialog is open.
  useEffect(() => {
    const mac = /mac/i.test(navigator.platform);
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || event.repeat) return;
      const action = shortcutFor(event, mac, isTypingTarget(event.target));
      if (action === null) return;
      if (document.querySelector('[aria-modal="true"]') !== null) return;
      event.preventDefault();
      if (action.kind === 'shortcuts') useAppStore.getState().setShortcutsOpen(true);
      else useAppStore.getState().setView(action.view);
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
    };
  }, []);
  // Ctrl/⌘ + K finds a view, workflow, template, run or action. Another open
  // dialog keeps the keys: the palette never opens over it.
  useEffect(() => {
    // On macOS Ctrl+K deletes to the end of a line in text fields: only ⌘K.
    const mac = /mac/i.test(navigator.platform);
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key.toLowerCase() !== 'k' || !(mac ? event.metaKey : event.ctrlKey))
        return;
      if (event.altKey || event.shiftKey) return;
      if (document.querySelector('[aria-modal="true"]') !== null) return;
      event.preventDefault();
      setPaletteOpen(true);
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
    };
  }, []);
  const [collapsed, setCollapsed] = useState<boolean>(
    () => readLocal('orchevia.sidebar.v1') === 'collapsed',
  );
  const appearance = useAppStore((s) => s.workspaceSummary?.appearance);
  const sidebarEdits = useRef({ revision: 0, pending: 0 });
  useEffect(() => {
    let mounted = true;
    const backend = getBackend();
    const refresh = (): void => {
      // A browser that may not change settings keeps its own choice.
      if (sidebarEdits.current.pending || !mayEdit()) return;
      const revision = sidebarEdits.current.revision;
      void backend
        .getSetting('ui.sidebarCollapsed')
        .then((saved) => {
          if (!mounted || revision !== sidebarEdits.current.revision) return;
          if (saved === '0' || saved === '1') {
            setCollapsed(saved === '1');
            writeLocal('orchevia.sidebar.v1', saved === '1' ? 'collapsed' : 'open');
          } else if (saved === null && readLocal('orchevia.sidebar.v1') === 'collapsed') {
            // Migrate the sidebar choice saved before desktop sync existed.
            return backend.setSetting('ui.sidebarCollapsed', '1');
          }
        })
        .catch(() => {});
    };
    refresh();
    window.addEventListener('orchevia-refresh-view', refresh);
    return () => {
      mounted = false;
      window.removeEventListener('orchevia-refresh-view', refresh);
    };
  }, []);
  const applied = useRef(0);
  useEffect(() => {
    if (!appearance) {
      applied.current = 0;
      return;
    }
    if (applied.current === appearance.revision) return;
    applied.current = appearance.revision;
    setCollapsed(appearance.collapsed);
    writeLocal('orchevia.sidebar.v1', appearance.collapsed ? 'collapsed' : 'open');
    if (theme !== appearance.theme) setTheme(appearance.theme);
  }, [appearance, setTheme, theme]);
  const toggleSidebar = (): void => {
    const next = !collapsed;
    sidebarEdits.current.revision++;
    setCollapsed(next);
    writeLocal('orchevia.sidebar.v1', next ? 'collapsed' : 'open');
    if (!mayEdit()) return;
    sidebarEdits.current.pending++;
    void getBackend()
      .setSetting('ui.sidebarCollapsed', next ? '1' : '0')
      .catch(() => {})
      .finally(() => {
        sidebarEdits.current.pending--;
      });
  };
  useEffect(() => {
    if (!mayEdit()) return;
    let alive = true;
    const check = async (): Promise<void> => {
      try {
        const done = await onboardingCompleted();
        if (alive) useAppStore.getState().setFirstResultOpen(!done);
      } catch {
        if (alive) useAppStore.getState().setFirstResultOpen(false);
      }
    };
    void check();
    return () => {
      alive = false;
    };
  }, []);

  // Closing the window (or the tray's Quit) while runs are running asks first:
  // quitting stops their steps.
  useEffect(
    () =>
      getBackend().onQuitRequested((running) => {
        void confirmDialog({
          title: 'Quit Orchevia?',
          message: `${String(running)} run${running === 1 ? ' is' : 's are'} still running. Quitting stops ${running === 1 ? 'it' : 'them'}; ${running === 1 ? 'it shows' : 'they show'} as failed and can be recovered. Paused runs and approvals wait safely.`,
          confirmLabel: 'Quit and stop runs',
          danger: true,
        }).then((ok) => {
          const backend = getBackend();
          void (ok ? backend.quitApp() : backend.cancelQuit()).catch(() => undefined);
        });
      }),
    [],
  );

  useEffect(() => {
    let alive = true;
    void refreshAll()
      .catch((err: unknown) => {
        setError(errorMessage(err));
      })
      .finally(() => {
        if (alive) setOpening(false);
      });
    void useAppStore
      .getState()
      .refreshActiveRuns()
      .catch(() => undefined);
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    let refreshed = 0;
    const look = (): void => {
      const browser = pairedBrowser();
      const delay = browser?.refreshDelayMs?.() ?? 0;
      if (
        browser &&
        (document.hidden || Date.now() - refreshed < Math.min(delay * 3, 300000))
      )
        return;
      refreshed = Date.now();
      const state = useAppStore.getState();
      void state.refreshNotifications();
      void state.refreshChats();
      // Scheduled and watcher runs start on their own: keep the sidebar's
      // running count true on every page while the window is in view.
      if (document.visibilityState === 'visible') {
        void state.refreshRuns().catch(() => undefined);
        void state.refreshActiveRuns().catch(() => undefined);
      }
    };
    const timer = setInterval(look, 5000);
    // A run that ended while the window was hidden shows it at once.
    const resume = (): void => {
      if (!document.hidden && pairedBrowser() === null) look();
    };
    document.addEventListener('visibilitychange', resume);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', resume);
    };
  }, []);

  if (opening || !speaks) return <WorkspaceLoader opening />;
  return (
    <div className={`app-shell${collapsed ? ' sidebar-collapsed' : ''}`}>
      <a className="skip-link" href="#main-content">
        Skip to content
      </a>
      {!phone && (
        <nav className="sidebar" aria-label="Primary">
          <div className="sidebar-header">
            <div className="brand">
              <div className="brand-mark" aria-hidden="true">
                <BrandMark />
              </div>
              <div className="brand-copy">
                <div className="brand-name">Orchevia</div>
                <div className="brand-sub">v{version}</div>
              </div>
            </div>
            <button
              className="sidebar-toggle"
              onClick={toggleSidebar}
              title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
              aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
              aria-expanded={!collapsed}
            >
              <svg viewBox="0 0 20 20" fill="none" aria-hidden="true">
                <rect x="2.5" y="3" width="15" height="14" rx="2" />
                <path d="M7.5 3v14" />
                <path d={collapsed ? 'm11 8 2 2-2 2' : 'm13 8-2 2 2 2'} />
              </svg>
            </button>
          </div>
          {!collapsed && <ModeSwitch size="small" />}
          <button
            className="nav-search"
            onClick={() => {
              setPaletteOpen(true);
            }}
            title="Find a view, workflow, template or action"
            aria-label="Search"
            aria-keyshortcuts="Control+K Meta+K"
          >
            <span className="nav-icon" aria-hidden="true">
              <Icon name="search" />
            </span>
            <span className="nav-btn-label">Search</span>
            <kbd className="nav-kbd" aria-hidden="true">
              {/mac/i.test(navigator.platform) ? '⌘K' : `${shown('Ctrl')} K`}
            </kbd>
          </button>
          {NAV.filter(
            ({ id }) => viewAllowed(id) && (id !== 'conversations' || talks),
          ).map((item) => {
            const live = item.id === 'runs' && runningCount > 0;
            const waits = item.id === 'conversations' ? waitingCount : 0;
            const name = live
              ? `${item.label}, ${String(runningCount)} running`
              : waits > 0
                ? `${item.label}, ${String(waits)} waiting for you`
                : item.label;
            return (
              <button
                key={item.id}
                className={`nav-btn${view === item.id || (item.id === 'home' && view === 'advisor') || (item.id === 'runs' && view === 'sent') ? ' active' : ''}`}
                onClick={() => {
                  setView(item.id);
                }}
                // The button's own label hides its content, so the count goes in it.
                aria-label={name}
                title={collapsed ? name : undefined}
                aria-current={view === item.id ? 'page' : undefined}
              >
                <span className="nav-icon" aria-hidden="true">
                  <Icon name={item.icon} />
                </span>
                <span className="nav-btn-label">{item.label}</span>
                {live && (
                  <span className="nav-live" aria-hidden="true">
                    <span className="live-dot" />
                    {runningCount}
                  </span>
                )}
                {waits > 0 && (
                  <span className="nav-badge" aria-hidden="true">
                    {waits}
                  </span>
                )}
              </button>
            );
          })}
          <div className="sidebar-foot">
            {loading ? 'Loading…' : 'Saved on your computer'}
          </div>
          <WorkspaceShortcut />
          <button
            className={`nav-btn${['inbox', 'records'].includes(view) ? ' active' : ''}`}
            onClick={() => {
              setView('inbox');
            }}
            title="Notifications"
            // The button's own label hides its content, so the count goes in it.
            aria-label={inbox > 0 ? `Inbox, ${String(inbox)} to look at` : 'Inbox'}
            aria-current={view === 'inbox' ? 'page' : undefined}
          >
            <span className="nav-icon" aria-hidden="true">
              <Icon name="inbox" />
            </span>
            <span className="nav-btn-label">Inbox</span>
            {inbox > 0 && (
              <span className="nav-badge" aria-hidden="true">
                {inbox}
              </span>
            )}
          </button>
          <button
            className="nav-btn"
            aria-haspopup="dialog"
            aria-label={`Help for ${PAGE_HELP[view].title}`}
            title={`Help for ${PAGE_HELP[view].title}`}
            onClick={() => {
              setHelpOpen(true);
            }}
          >
            <span className="nav-icon" aria-hidden="true">
              <Icon name="help" />
            </span>
            <span className="nav-btn-label">
              <span>Help</span>
              <span className="nav-device">For {PAGE_HELP[view].title}</span>
            </span>
          </button>
          <button
            className={`nav-btn${isSettingsView(view) ? ' active' : ''}`}
            onClick={() => {
              setView('settings');
            }}
            title={
              collapsed
                ? 'Settings'
                : 'Version and updates, AI agents, apps, tools, playbooks, memory and usage'
            }
            aria-label="Settings"
            aria-current={isSettingsView(view) ? 'page' : undefined}
          >
            <span className="nav-icon" aria-hidden="true">
              <Icon name="settings" />
            </span>
            <span className="nav-btn-label">Settings</span>
          </button>
        </nav>
      )}
      <main className="main" id="main-content" tabIndex={-1} aria-busy={loading}>
        {error !== null && (
          <Notice
            inline
            className="page-problem"
            variant="error"
            onDismiss={() => {
              setError(null);
            }}
            dismissLabel="Dismiss error"
          >
            {error}
          </Notice>
        )}
        <UpdateBanner />
        <ImportantChangeBar />
        <AccessNote keep={view === 'settings'} />
        <NoticeHost />
        {helpOpen && (
          <ViewErrorBoundary onClose={() => setHelpOpen(false)}>
            <PageHelp />
          </ViewErrorBoundary>
        )}
        {firstResultOpen && (
          <ViewErrorBoundary onClose={() => store().setFirstResultOpen(false)}>
            <FirstResult />
          </ViewErrorBoundary>
        )}
        {wizardOpen && (
          <ViewErrorBoundary onClose={() => setWizardOpen(false)}>
            <OnboardingWizard
              onClose={() => {
                setWizardOpen(false);
              }}
            />
          </ViewErrorBoundary>
        )}
        {connectAiOpen && (
          <ViewErrorBoundary onClose={() => store().setConnectAiOpen(false)}>
            <ConnectAiWindow onClose={() => store().setConnectAiOpen(false)} />
          </ViewErrorBoundary>
        )}
        {repeatsOpen && (
          <ViewErrorBoundary onClose={() => setRepeatsOpen(false)}>
            <RepeatedWorkDialog onClose={() => setRepeatsOpen(false)} />
          </ViewErrorBoundary>
        )}
        {lookout && (
          <ViewErrorBoundary key={lookout.kind} onClose={() => store().setLookout(null)}>
            <Lookout target={lookout} />
          </ViewErrorBoundary>
        )}
        {alongside && (
          <ViewErrorBoundary
            key={alongside.kind}
            onClose={() => store().setAlongside(null)}
          >
            <AlongsideWindow target={alongside} />
          </ViewErrorBoundary>
        )}
        {appsOpen !== null && (
          <ViewErrorBoundary
            key={`apps-${appsOpen}`}
            onClose={() => store().setAppsOpen(null)}
          >
            <AppsWindow app={appsOpen} />
          </ViewErrorBoundary>
        )}
        {teachOpen && (
          <ViewErrorBoundary onClose={() => store().setTeachOpen(false)}>
            <TeachWindow />
          </ViewErrorBoundary>
        )}
        {demo !== null && (
          <ViewErrorBoundary key={demo} onClose={() => store().setDemo(null)}>
            <CatchDemosWindow first={demo} />
          </ViewErrorBoundary>
        )}
        {shortcutsOpen && (
          <ShortcutsDialog
            onClose={() => {
              setShortcutsOpen(false);
            }}
          />
        )}
        {paletteOpen && (
          <CommandPalette
            onClose={() => {
              setPaletteOpen(false);
            }}
            onOpenWizard={() => {
              setWizardOpen(true);
            }}
          />
        )}
        <ViewErrorBoundary key={view}>
          {view === 'settings' && <GeneralSettings theme={theme} setTheme={setTheme} />}
          {view === 'home' && <HomeView />}
          {view === 'advisor' && <AdvisorView />}
          {view === 'assistants' && <AssistantsView />}
          {view === 'workflows' && <WorkflowsView />}
          {view === 'agents' && <AgentsView />}
          {view === 'templates' && <TemplatesView />}
          {view === 'automations' && <AutomationsView />}
          {view === 'conversations' && <ConversationsView />}
          {view === 'inbox' && <InboxView />}
          {view === 'sent' && <SentView />}
          {view === 'records' && <RecordsView />}
          {view === 'memory' && <MemoryView />}
          {view === 'runMemory' && <RunMemoryView />}
          {view === 'runs' && <RunsView />}
          {view === 'apps' && <AppsView />}
          {view === 'keys' && <KeysView />}
          {view === 'websites' && <WebsitesView />}
          {view === 'tools' && <ToolsView />}
          {view === 'usage' && <UsageView />}
        </ViewErrorBoundary>
        {/* Last, so a confirmation asked for by an open dialog is the top dialog. */}
        <ConfirmHost />
      </main>
      {phone && (
        <PhoneNav
          view={view}
          onView={setView}
          onSearch={() => setPaletteOpen(true)}
          running={runningCount}
          inbox={inbox}
          talks={talks}
          waiting={waitingCount}
        />
      )}
    </div>
  );
}
