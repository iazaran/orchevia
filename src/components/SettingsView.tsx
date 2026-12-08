import { useEffect, useState } from 'react';
import { useAppStore, type View } from '../store';
import { getBackend } from '../lib/backend';
import { errorMessage } from '../lib/errors';
import {
  PERSONAL_SETTING,
  WORK_APPS,
  WORK_ROLES,
  WORK_TOPICS,
  parsePersonalProfile,
  type PersonalProfile,
} from '../lib/personal';
import { REPOSITORY_URL } from '../lib/updates';
import { Icon, type IconName } from './Icon';
import { Notice, useNoticeMessage } from './Notice';
import { ThemeToggle } from './ThemeToggle';
import type { ThemeChoice } from '../lib/theme';
import { version } from '../../package.json';

/**
 * Settings (v0.6.0): the pages most people set once and then leave. The
 * sidebar keeps the everyday ones (Home, Workflows, Templates, Runs,
 * Automations); these open from the gear at its foot.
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
    hint: 'Your work, theme and setup',
  },
  {
    id: 'agents',
    label: 'AI agents',
    icon: 'agents',
    hint: 'The AI CLIs you use and the job each one does',
  },
  {
    id: 'environment',
    label: 'Connections & tools',
    icon: 'environment',
    hint: 'Apps (MCP), permissions, local tools, updates',
  },
  {
    id: 'memory',
    label: 'Playbooks',
    icon: 'playbooks',
    hint: 'What Orchevia should know about each project',
  },
  {
    id: 'runMemory',
    label: 'Memory',
    icon: 'memory',
    hint: 'What earlier runs carry into the next ones',
  },
  {
    id: 'usage',
    label: 'Usage & costs',
    icon: 'usage',
    hint: 'Tokens, time and estimated cost',
  },
];

export function isSettingsView(view: View): boolean {
  return SETTINGS_SECTIONS.some((section) => section.id === view);
}

/** The Settings pages, above whichever one is open. */
export function SettingsNav({ current }: { current: View }): React.JSX.Element {
  const setView = useAppStore((s) => s.setView);
  return (
    <nav className="settings-nav" aria-label="Settings">
      <span className="settings-nav-title">
        <Icon name="settings" size={16} /> Settings
      </span>
      <div className="settings-nav-tabs">
        {SETTINGS_SECTIONS.map((section) => (
          <button
            key={section.id}
            type="button"
            className="settings-tab"
            aria-current={current === section.id ? 'page' : undefined}
            title={section.hint}
            onClick={() => {
              setView(section.id);
            }}
          >
            <Icon name={section.icon} size={15} />
            {section.label}
          </button>
        ))}
      </div>
    </nav>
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

/** Settings → General: the person's work, the theme, setup and about. */
export function GeneralSettings({
  theme,
  setTheme,
}: {
  theme: ThemeChoice;
  setTheme: (theme: ThemeChoice) => void;
}): React.JSX.Element {
  const wizardOpen = useAppStore((s) => s.wizardOpen);
  const setWizardOpen = useAppStore((s) => s.setWizardOpen);
  const setView = useAppStore((s) => s.setView);
  const [profile, setProfile] = useState<PersonalProfile | null | undefined>(undefined);
  const [message, setMessage, messageVariant, messageEvent] = useNoticeMessage();

  useEffect(() => {
    if (wizardOpen) return;
    let alive = true;
    getBackend()
      .getSetting(PERSONAL_SETTING)
      .then((raw) => {
        if (alive) setProfile(parsePersonalProfile(raw));
      })
      .catch((err: unknown) => {
        if (alive) {
          setProfile(null);
          setMessage(errorMessage(err), 'error');
        }
      });
    return () => {
      alive = false;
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

  return (
    <>
      <div className="topbar">
        <h1>General</h1>
        <span className="topbar-sub">Your work, how Orchevia looks, and setup.</span>
      </div>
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
        <section className="settings-card" aria-labelledby="settings-work-title">
          <div className="settings-card-head">
            <h2 id="settings-work-title" className="section-title">
              Your work
            </h2>
            <button
              className="btn btn-primary"
              onClick={() => {
                setWizardOpen(true);
              }}
            >
              {kinds.length > 0 ? 'Change' : 'Personalize'}
            </button>
          </div>
          {profile === undefined ? (
            <p className="field-hint">Reading…</p>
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

        <section className="settings-card" aria-labelledby="settings-look-title">
          <h2 id="settings-look-title" className="section-title">
            Appearance
          </h2>
          <div className="settings-theme">
            <ThemeToggle theme={theme} setTheme={setTheme} />
          </div>
        </section>

        <section className="settings-card" aria-labelledby="settings-more-title">
          <h2 id="settings-more-title" className="section-title">
            More settings
          </h2>
          <div className="settings-links">
            {SETTINGS_SECTIONS.filter((s) => s.id !== 'settings').map((section) => (
              <button
                key={section.id}
                type="button"
                className="settings-link"
                onClick={() => {
                  setView(section.id);
                }}
              >
                <span className="settings-link-icon" aria-hidden="true">
                  <Icon name={section.icon} />
                </span>
                <span>
                  <strong>{section.label}</strong>
                  <span className="field-hint">{section.hint}</span>
                </span>
              </button>
            ))}
          </div>
        </section>

        <section className="settings-card" aria-labelledby="settings-about-title">
          <h2 id="settings-about-title" className="section-title">
            About
          </h2>
          <p className="field-hint">
            Orchevia {version}. Local-first: no account, no telemetry, no API keys. Your
            AI CLIs sign in with your own plans.
          </p>
          <div className="settings-row">
            <button
              className="btn"
              onClick={() => {
                setWizardOpen(true);
              }}
            >
              Run setup again
            </button>
            <button
              className="btn btn-ghost"
              onClick={() => {
                open(`${REPOSITORY_URL}#readme`);
              }}
            >
              Guide
            </button>
            <button
              className="btn btn-ghost"
              onClick={() => {
                open(`${REPOSITORY_URL}/issues`);
              }}
            >
              Report an issue
            </button>
          </div>
        </section>
      </div>
    </>
  );
}
