import { useEffect, useState } from 'react';
import { useAppStore, viewAllowed, type View } from '../store';
import { getBackend, mayEdit, pairedBrowser } from '../lib/backend';
import { errorMessage } from '../lib/errors';
import {
  PERSONAL_SETTING,
  WORK_APPS,
  WORK_ROLES,
  WORK_TOPICS,
  parsePersonalProfile,
  type PersonalProfile,
} from '../lib/personal';
import { GUIDE_URL, ISSUES_URL, lacksInstaller } from '../lib/updates';
import { HelpMark } from './HelpMark';
import { BrandMark, Icon, type IconName } from './Icon';
import { Modal } from './Modal';
import { UpdatesSection, useDesktopInfo } from './Updates';
import { BackupSection } from './BackupSection';
import { PrivacySection } from './PrivacyChoice';
import { WorkspaceLoader } from './WorkspaceLoader';
import { ConnectedWorkspace } from './ConnectedWorkspace';
import { CopyButton } from './CopyButton';
import { SharedReports } from './SharedReports';
import { Notice, useNoticeMessage } from './Notice';
import { ModeSwitch } from './ModeSwitch';
import { LanguageSelect } from './LanguageSelect';
import { ThemeToggle } from './ThemeToggle';
import type { ThemeChoice } from '../lib/theme';
import { version } from '../../package.json';

/**
 * Settings: the pages most people set once and then leave. The sidebar keeps
 * the everyday ones (Home, Workflows, Templates, Runs, Automations); these
 * open from the gear at its foot. Every page has the same frame since v0.6.1:
 * the Settings header, tabs and a common section heading with actions.
 */
export const SETTINGS_SECTIONS: {
  id: View;
  label: string;
  icon: IconName;
  hint: string;
}[] = [
  {
    id: 'settings',
    label: 'General',
    icon: 'settings',
    hint: 'Language, how Orchevia looks, your work, and version and updates',
  },
  {
    id: 'agents',
    label: 'AI agents',
    icon: 'agents',
    hint: 'Who does your work: the AIs, the job of each one, and what they may do',
  },
  {
    id: 'apps',
    label: 'Apps',
    icon: 'plug',
    hint: 'What your workflows can open: business apps, mailboxes, and apps for your AI',
  },
  {
    id: 'keys',
    label: 'Keys',
    icon: 'key',
    hint: 'Keys of online services, kept safely on this computer',
  },
  {
    id: 'websites',
    label: 'Websites',
    icon: 'compass',
    hint: 'Lists on websites that you showed once and Orchevia reads for you',
  },
  {
    id: 'tools',
    label: 'Tools & folders',
    icon: 'terminal',
    hint: 'Programs that some workflows need, and the folder for their files',
  },
  {
    id: 'memory',
    label: 'Playbooks',
    icon: 'playbooks',
    hint: 'What Orchevia knows about each of your projects',
  },
  {
    id: 'runMemory',
    label: 'Memory',
    icon: 'memory',
    hint: 'What a run remembers for the next one',
  },
  {
    id: 'usage',
    label: 'Usage & costs',
    icon: 'usage',
    hint: 'What the work of your AIs costs, and what it brings',
  },
];

/** The arrow keys go from one page to the next. Enter opens it. */
function moveAmongTabs(event: React.KeyboardEvent<HTMLElement>): void {
  const tabs = [...event.currentTarget.querySelectorAll<HTMLElement>('.settings-tab')];
  const at = tabs.findIndex((tab) => tab === document.activeElement);
  const to =
    event.key === 'ArrowDown' || event.key === 'ArrowRight'
      ? at + 1
      : event.key === 'ArrowUp' || event.key === 'ArrowLeft'
        ? at - 1
        : event.key === 'Home'
          ? 0
          : event.key === 'End'
            ? tabs.length - 1
            : null;
  if (at < 0 || to === null) return;
  event.preventDefault();
  tabs[(to + tabs.length) % tabs.length]?.focus();
}

export function isSettingsView(view: View): boolean {
  return SETTINGS_SECTIONS.some((section) => section.id === view);
}

/**
 * The top of every Settings page, laid out like the other pages: the header
 * and tabs, with section-specific actions immediately below them. When
 * another page asked for a section (the update notice's How to update), it
 * scrolls there and moves focus to it, as a fragment link would.
 */
export function SettingsHeader({
  current,
  actions,
}: {
  current: View;
  actions?: React.ReactNode;
}): React.JSX.Element {
  const setView = useAppStore((s) => s.setView);
  const pending = useAppStore((s) => s.pendingSettingsSection);
  const section = SETTINGS_SECTIONS.find((item) => item.id === current);
  const shown = SETTINGS_SECTIONS.filter((item) => viewAllowed(item.id));
  useEffect(() => {
    const tab = document.querySelector<HTMLElement>('.settings-tab[aria-current="page"]');
    if (tab && tab.offsetWidth > 0)
      tab.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    if (pending === null) return;
    const target = document.getElementById(pending);
    if (target === null) return;
    useAppStore.getState().setPendingSettingsSection(null);
    if (pending !== 'settings-section-title') target.scrollIntoView({ block: 'start' });
    // A heading cannot take the focus by itself. A field can.
    if (target.tabIndex < 0) target.tabIndex = -1;
    target.focus({ preventScroll: true });
  }, [pending, current]);
  return (
    <>
      <div className="topbar settings-topbar">
        <h1>Settings</h1>
      </div>
      <nav
        className="settings-tabs"
        aria-label="Settings sections"
        onKeyDown={moveAmongTabs}
      >
        {shown.map((item) => (
          <button
            key={item.id}
            type="button"
            className="settings-tab"
            aria-current={current === item.id ? 'page' : undefined}
            title={item.hint}
            onClick={() => {
              // The new view remounts this header. Start in its section
              // so the next Tab reaches its first action.
              useAppStore.getState().setPendingSettingsSection('settings-section-title');
              setView(item.id);
            }}
          >
            <Icon name={item.icon} size={15} />
            {item.label}
          </button>
        ))}
      </nav>
      {section && (
        <div className="settings-section-head">
          <div className="settings-section-copy">
            <Icon name={section.icon} size={21} />
            <div>
              <div className="settings-section-title">
                <h2 id="settings-section-title" tabIndex={-1}>
                  {section.label}
                </h2>
                <HelpMark />
              </div>
              <p className="field-hint">{section.hint}</p>
            </div>
          </div>
          {actions !== undefined && <div className="topbar-actions">{actions}</div>}
        </div>
      )}
    </>
  );
}

function labels(
  ids: readonly string[],
  catalog: readonly { id: string; label: string }[],
): string[] {
  return ids
    .map((id) => catalog.find((item) => item.id === id)?.label)
    .filter((label): label is string => label !== undefined);
}

/** Settings → General: version and updates, the person's work, the theme. */
export function GeneralSettings({
  theme,
  setTheme,
}: {
  theme: ThemeChoice;
  setTheme: (theme: ThemeChoice) => void;
}): React.JSX.Element {
  const wizardOpen = useAppStore((s) => s.wizardOpen);
  const setWizardOpen = useAppStore((s) => s.setWizardOpen);
  const setShortcutsOpen = useAppStore((s) => s.setShortcutsOpen);
  const updateCheck = useAppStore((s) => s.updateCheck);
  const desktop = useDesktopInfo();
  const [profile, setProfile] = useState<PersonalProfile | null | undefined>(undefined);
  const [diagnostics, setDiagnostics] = useState<string | null>(null);
  const [message, setMessage, messageVariant, messageEvent] = useNoticeMessage();

  useEffect(() => {
    if (wizardOpen) return;
    let current = 0;
    const refresh = (): void => {
      const version = ++current;
      void getBackend()
        .getSetting(PERSONAL_SETTING)
        .then((raw) => {
          if (version === current) setProfile(parsePersonalProfile(raw));
        })
        .catch((err: unknown) => {
          if (version === current) {
            setProfile(null);
            setMessage(errorMessage(err), 'error');
          }
        });
    };
    refresh();
    window.addEventListener('orchevia-refresh-view', refresh);
    return () => {
      current++;
      window.removeEventListener('orchevia-refresh-view', refresh);
    };
  }, [wizardOpen, setMessage]);

  const open = (url: string): void => {
    void getBackend()
      .openExternalUrl(url)
      .catch((err: unknown) => {
        setMessage(errorMessage(err), 'error');
      });
  };
  const kinds = profile === null || profile === undefined ? [] : profile.roles;
  // Nothing is ready on Windows while the release has no installer for it.
  const newer =
    updateCheck?.updateAvailable === true &&
    desktop !== undefined &&
    !lacksInstaller(updateCheck.latest, desktop)
      ? updateCheck.latest.version
      : null;

  return (
    <>
      <SettingsHeader current="settings" />
      <div className="view settings-view">
        {message !== null && (
          <Notice
            variant={messageVariant}
            eventId={messageEvent}
            onDismiss={() => {
              setMessage(null);
            }}
          >
            {message}
          </Notice>
        )}
        <div className="settings-pair">
          <section
            id="settings-language"
            className="settings-card"
            aria-labelledby="settings-language-title"
            tabIndex={-1}
          >
            <h2 id="settings-language-title" className="section-title">
              Language
            </h2>
            <LanguageSelect
              label="Language of the app"
              onError={(error) => {
                setMessage(errorMessage(error), 'error');
              }}
            />
            <p className="field-hint">
              {pairedBrowser() === null
                ? 'Alerts on your phone and in other apps use it too, and what an AI writes for you. Each workflow can have another language for its results.'
                : 'Only for this browser. The computer keeps its own language.'}
            </p>
          </section>
          <section
            id="settings-look"
            className="settings-card"
            aria-labelledby="settings-look-title"
            tabIndex={-1}
          >
            <h2 id="settings-look-title" className="section-title">
              Appearance
            </h2>
            <div className="settings-theme">
              <ThemeToggle theme={theme} setTheme={setTheme} />
              <div className="theme-toggle" data-help="settings-mode">
                <span className="field-hint" aria-hidden="true">
                  How much to show
                </span>
                <ModeSwitch size="small" />
              </div>
            </div>
            <p className="field-hint">
              Simple shows what most people need, and puts the rest one click away.
              Advanced shows every setting at once. Your workflows do the same in both.
              This choice is for this device.
            </p>
          </section>
        </div>

        <section className="settings-card" aria-labelledby="settings-work-title">
          <div className="settings-card-head">
            <h2 id="settings-work-title" className="section-title">
              Your work
            </h2>
            {mayEdit() && (
              <button
                className="btn"
                onClick={() => {
                  setWizardOpen(true);
                }}
              >
                {kinds.length > 0 ? 'Change' : 'Personalize'}
              </button>
            )}
          </div>
          {profile === undefined ? (
            <WorkspaceLoader>Reading your profile…</WorkspaceLoader>
          ) : profile === null || kinds.length + profile.tasks.length === 0 ? (
            <p className="field-hint">
              Not set yet. Tell setup what you do to get AI helpers, ready-made workflows
              and ideas that fit your work.
            </p>
          ) : (
            <dl className="settings-facts">
              <dt>I am</dt>
              <dd>{labels(kinds, WORK_ROLES).join(', ') || '—'}</dd>
              <dt>Help with</dt>
              <dd>{labels(profile.tasks, WORK_TOPICS).join(', ') || '—'}</dd>
              <dt>Apps</dt>
              <dd>{labels(profile.apps, WORK_APPS).join(', ') || '—'}</dd>
            </dl>
          )}
        </section>

        <ConnectedWorkspace />
        {mayEdit() && <SharedReports />}
        <PrivacySection />

        {/* Only someone at the computer saves or replaces its data. */}
        {!pairedBrowser() && <BackupSection />}

        <section className="settings-about" aria-labelledby="settings-about-title">
          <span className="settings-about-mark" aria-hidden="true">
            <BrandMark />
          </span>
          <div className="settings-about-body">
            <div className="settings-about-title">
              <h2 id="settings-about-title">Orchevia {version}</h2>
              <span
                className={`status-pill ${newer === null ? 'status-succeeded' : 'status-paused'}`}
              >
                {newer === null
                  ? updateCheck?.updateAvailable !== false
                    ? 'On this computer'
                    : 'Up to date'
                  : `${newer} is ready`}
              </span>
            </div>
            <p className="field-hint">
              {pairedBrowser()
                ? 'Your workflows and runs stay on the computer you chose. This browser reaches it over an encrypted connection, and can keep edits that are not saved yet.'
                : 'Your workflows and runs stay on this computer. There is no account, and nobody counts what you do.'}{' '}
              Your AIs and connected apps get what a step gives them.
            </p>
            <div className="settings-row">
              <button
                className="btn"
                onClick={() => {
                  open(GUIDE_URL);
                }}
              >
                Guide
              </button>
              <button
                className="btn btn-ghost"
                onClick={() => {
                  setShortcutsOpen(true);
                }}
                aria-keyshortcuts="Shift+?"
              >
                Keyboard shortcuts
              </button>
              <button
                className="btn btn-ghost"
                onClick={() => {
                  open(ISSUES_URL);
                }}
              >
                Report an issue
              </button>
              {mayEdit() && (
                <button
                  className="btn btn-ghost"
                  onClick={() => {
                    setWizardOpen(true);
                  }}
                >
                  Run setup again
                </button>
              )}
            </div>
          </div>
        </section>

        <div id="settings-updates" className="settings-updates" tabIndex={-1}>
          <UpdatesSection />
        </div>

        <section
          id="settings-diagnostics"
          className="settings-card"
          aria-labelledby="settings-diagnostics-title"
          tabIndex={-1}
        >
          <div className="settings-card-head">
            <h2 id="settings-diagnostics-title" className="section-title">
              Help with a problem
            </h2>
            {/* It reads the whole computer, so only full access gets it. */}
            {mayEdit() && (
              <button
                className="btn"
                onClick={() => {
                  void getBackend()
                    .diagnosticsBundle()
                    .then((json) => {
                      setDiagnostics(json);
                      setMessage(null);
                    })
                    .catch((err: unknown) => {
                      setMessage(errorMessage(err), 'error');
                    });
                }}
              >
                Show the report
              </button>
            )}
          </div>
          <p className="field-hint">
            A report that you can read and send along when you report an issue: versions,
            counts, which programs are there and the titles of the last errors. It has no
            tasks, files or keys, and it stays here until you share it.
          </p>
        </section>
        {diagnostics !== null && (
          <DiagnosticsModal
            bundle={diagnostics}
            onClose={() => {
              setDiagnostics(null);
            }}
          />
        )}
      </div>
    </>
  );
}

function DiagnosticsModal({
  bundle,
  onClose,
}: {
  bundle: string;
  onClose: () => void;
}): React.JSX.Element {
  return (
    <Modal
      label="Report about a problem"
      onClose={onClose}
      closeLabel="Close diagnostics"
      onBackdrop={onClose}
    >
      <h3 className="modal-title">Report about a problem</h3>
      <div className="modal-body">
        <p className="field-hint">
          Versions, counts, which programs are there and the titles of the last errors. No
          tasks, files or keys. Read it before you share it.
        </p>
        <textarea
          className="textarea"
          rows={14}
          readOnly
          value={bundle}
          aria-label="The report"
        />
      </div>
      <div className="modal-footer">
        <button className="btn" onClick={onClose}>
          Close
        </button>
        <CopyButton className="btn btn-primary" text={bundle} />
      </div>
    </Modal>
  );
}
