import { useEffect, useMemo, useState, useRef } from 'react';
import { watchCardLayout } from './lib/card-layout';
import { ViewErrorBoundary } from './components/ErrorBoundary';
import { Notice, NoticeHost } from './components/Notice';
import { AgentsView } from './components/AgentsView';
import { ConfirmHost, confirmDialog } from './components/ConfirmDialog';
import { InboxView } from './components/InboxView';
import { OnboardingWizard } from './components/OnboardingWizard';
import { useTheme } from './components/ThemeToggle';
import { GeneralSettings, isSettingsView } from './components/SettingsView';
import { WorkspaceShortcut } from './components/ConnectedWorkspace';
import { AutomationsView } from './components/AutomationsView';
import { AppsView, ToolsView } from './components/EnvironmentView';
import { MemoryView } from './components/MemoryView';
import { RunMemoryView } from './components/RunMemoryView';
import { RunsView } from './components/RunsView';
import { TemplatesView } from './components/TemplatesView';
import { UsageView } from './components/UsageView';
import { WorkflowsView } from './components/WorkflowsView';
import { HomeView } from './components/HomeView';
import { CommandPalette } from './components/CommandPalette';
import { ShortcutsDialog } from './components/ShortcutsDialog';
import { isTypingTarget, shortcutFor } from './lib/shortcuts';
import { useAppStore, type View } from './store';
import { mergeActiveRuns } from './lib/dashboard';
import { formatTime } from './lib/time';
import { MenuButton } from './components/Menu';
import type { StoredRun } from './lib/workflow';
import { errorMessage } from './lib/errors';
import { readLocal, writeLocal } from './lib/storage';
import { getBackend } from './lib/backend';
import { version } from '../package.json';
import { UpdateBanner, useAutomaticUpdateChecks } from './components/Updates';
import { BrandMark, Icon, type IconName } from './components/Icon';

/** The everyday pages; the rest live under Settings (the gear below). */
const NAV: { id: View; label: string; icon: IconName }[] = [
  { id: 'home', label: 'Home', icon: 'home' },
  { id: 'workflows', label: 'Workflows', icon: 'workflows' },
  { id: 'templates', label: 'Templates', icon: 'templates' },
  { id: 'runs', label: 'Runs', icon: 'runs' },
  { id: 'automations', label: 'Automations', icon: 'automations' },
];

function RunningShortcut({
  running,
}: {
  running: StoredRun[];
}): React.JSX.Element | null {
  const workflows = useAppStore((s) => s.workflows);
  const openRun = useAppStore((s) => s.openRunInRuns);
  const pushUiNotice = useAppStore((s) => s.pushUiNotice);
  const first = running[0];
  if (!first) return null;
  const names = new Map(workflows.map((w) => [w.id, w.name]));
  const name = (run: StoredRun): string => names.get(run.workflowId) ?? run.workflowId;
  const open = (id: string): void => {
    // Missing runs reject. A false result means newer navigation took priority.
    void openRun(id).catch((err: unknown) =>
      pushUiNotice({ content: errorMessage(err), variant: 'error' }),
    );
  };
  const multiple = running.length > 1;
  const content = (
    <>
      <span className="live-dot" aria-hidden="true" />
      <strong>{multiple ? `${String(running.length)} running` : 'Running'}</strong>
      <span className="running-names">{running.map(name).join(' · ')}</span>
      {!multiple && <span className="running-time">{formatTime(first.startedAt)}</span>}
      <Icon name={multiple ? 'more' : 'arrowRight'} size={15} />
    </>
  );
  return (
    <div className="running-shortcut">
      {multiple ? (
        <MenuButton
          label={`Choose from ${String(running.length)} runs in progress`}
          className="running-link"
          items={running.map((run) => ({
            id: run.id,
            icon: 'pulse',
            label: `${name(run)} · ${formatTime(run.startedAt)}`,
            onSelect: () => open(run.id),
          }))}
        >
          {content}
        </MenuButton>
      ) : (
        <button
          type="button"
          className="running-link"
          aria-label={`View running workflow ${name(first)}`}
          title={name(first)}
          onClick={() => open(first.id)}
        >
          {content}
        </button>
      )}
    </div>
  );
}

export function App(): React.JSX.Element {
  const view = useAppStore((s) => s.view);
  const setView = useAppStore((s) => s.setView);
  const refreshAll = useAppStore((s) => s.refreshAll);
  const loading = useAppStore((s) => s.loading);
  const error = useAppStore((s) => s.error);
  const setError = useAppStore((s) => s.setError);
  const notifications = useAppStore((s) => s.notifications);
  const unread = notifications.filter((n) => !n.read).length;
  const runs = useAppStore((s) => s.runs);
  const activeRuns = useAppStore((s) => s.activeRuns);
  const running = useMemo(
    () => mergeActiveRuns(runs, activeRuns).filter((run) => run.status === 'running'),
    [runs, activeRuns],
  );
  const runningCount = running.length;
  const { theme, setTheme } = useTheme();
  const wizardOpen = useAppStore((s) => s.wizardOpen);
  const setWizardOpen = useAppStore((s) => s.setWizardOpen);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const shortcutsOpen = useAppStore((s) => s.shortcutsOpen);
  const setShortcutsOpen = useAppStore((s) => s.setShortcutsOpen);
  useAutomaticUpdateChecks();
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
  // Ctrl/⌘ + 1–5 open the sidebar pages, Ctrl/⌘ + , Settings, ? the list of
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
  // Migrate the sidebar choice saved before desktop sync existed.
  useEffect(() => {
    const backend = getBackend();
    void backend
      .getSetting('ui.sidebarCollapsed')
      .then((saved) => {
        if (saved === null && readLocal('orchevia.sidebar.v1') === 'collapsed')
          return backend.setSetting('ui.sidebarCollapsed', '1');
      })
      .catch(() => {});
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
    setCollapsed((c) => {
      const next = !c;
      writeLocal('orchevia.sidebar.v1', next ? 'collapsed' : 'open');
      void getBackend()
        .setSetting('ui.sidebarCollapsed', next ? '1' : '0')
        .catch(() => {});
      return next;
    });
  };
  useEffect(() => {
    let alive = true;
    const check = async (): Promise<void> => {
      try {
        const done = await getBackend().getSetting('onboarding.completed');
        if (alive) useAppStore.getState().setWizardOpen(done !== '1');
      } catch {
        if (alive) useAppStore.getState().setWizardOpen(false);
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
    void refreshAll().catch((err: unknown) => {
      setError(errorMessage(err));
    });
    void useAppStore
      .getState()
      .refreshActiveRuns()
      .catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const timer = setInterval(() => {
      const state = useAppStore.getState();
      void state.refreshNotifications();
      // Scheduled and watcher runs start on their own: keep the sidebar's
      // running count true on every page while the window is in view.
      if (document.visibilityState === 'visible') {
        void state.refreshRuns().catch(() => undefined);
        void state.refreshActiveRuns().catch(() => undefined);
      }
    }, 5000);
    return () => clearInterval(timer);
  }, []);

  return (
    <div className={`app-shell${collapsed ? ' sidebar-collapsed' : ''}`}>
      <a className="skip-link" href="#main-content">
        Skip to content
      </a>
      <nav className="sidebar" aria-label="Primary">
        <div className="sidebar-header">
          <div className="brand">
            <div className="brand-mark" aria-hidden="true">
              <BrandMark />
            </div>
            <div className="brand-copy">
              <div className="brand-name">Orchevia</div>
              <div className="brand-sub">v{version} · local-first</div>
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
        <button
          className="nav-search"
          onClick={() => {
            setPaletteOpen(true);
          }}
          title="Find a view, workflow, template or action (Ctrl/⌘ + K)"
          aria-label="Search (Ctrl or Command + K)"
          aria-keyshortcuts="Control+K Meta+K"
        >
          <span className="nav-icon" aria-hidden="true">
            <Icon name="search" />
          </span>
          <span className="nav-btn-label">Search</span>
          <kbd className="nav-kbd" aria-hidden="true">
            {/mac/i.test(navigator.platform) ? '⌘K' : 'Ctrl K'}
          </kbd>
        </button>
        {NAV.map((item) => {
          const live = item.id === 'runs' && runningCount > 0;
          return (
            <button
              key={item.id}
              className={`nav-btn${view === item.id ? ' active' : ''}`}
              onClick={() => {
                setView(item.id);
              }}
              // The button's own label hides its content, so the count goes in it.
              aria-label={
                live ? `${item.label}, ${String(runningCount)} running` : item.label
              }
              title={
                collapsed
                  ? live
                    ? `${item.label}, ${String(runningCount)} running`
                    : item.label
                  : undefined
              }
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
            </button>
          );
        })}
        <div className="sidebar-foot">
          {loading ? 'Loading…' : 'Local first · no telemetry'}
        </div>
        <WorkspaceShortcut />
        <button
          className={`nav-btn${view === 'inbox' ? ' active' : ''}`}
          onClick={() => {
            setView('inbox');
          }}
          title="Notifications"
          // The button's own label hides its content, so the count goes in it.
          aria-label={unread > 0 ? `Inbox, ${String(unread)} unread` : 'Inbox'}
          aria-current={view === 'inbox' ? 'page' : undefined}
        >
          <span className="nav-icon" aria-hidden="true">
            <Icon name="inbox" />
          </span>
          <span className="nav-btn-label">Inbox</span>
          {unread > 0 && (
            <span className="nav-badge" aria-hidden="true">
              {unread}
            </span>
          )}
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
      <main className="main" id="main-content" tabIndex={-1} aria-busy={loading}>
        {error !== null && (
          <Notice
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
        <NoticeHost />
        {view !== 'runs' && view !== 'home' && runningCount > 0 && (
          <RunningShortcut running={running} />
        )}
        {wizardOpen && (
          <OnboardingWizard
            onClose={() => {
              setWizardOpen(false);
            }}
          />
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
          {view === 'workflows' && <WorkflowsView />}
          {view === 'agents' && <AgentsView />}
          {view === 'templates' && <TemplatesView />}
          {view === 'automations' && <AutomationsView />}
          {view === 'inbox' && <InboxView />}
          {view === 'memory' && <MemoryView />}
          {view === 'runMemory' && <RunMemoryView />}
          {view === 'runs' && <RunsView />}
          {view === 'apps' && <AppsView />}
          {view === 'tools' && <ToolsView />}
          {view === 'usage' && <UsageView />}
        </ViewErrorBoundary>
        {/* Last, so a confirmation asked for by an open dialog is the top dialog. */}
        <ConfirmHost />
      </main>
    </div>
  );
}
