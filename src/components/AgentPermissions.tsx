import { useState } from 'react';
import {
  ADAPTER_LABELS,
  permissionLevelLabel,
  type AgentProfile,
  type AppPermissionDefault,
} from '../lib/agents';
import { errorMessage } from '../lib/errors';
import {
  profilesLimitingFullAccess,
  profilesWithOwnLevel,
  workflowAgentProfiles,
} from '../lib/permissions';
import type { Workflow } from '../lib/workflow';
import { PHONE, useMedia } from '../lib/use-media';
import { useAppStore } from '../store';
import { Notice } from './Notice';

/**
 * The app-wide agent permission level (v0.1.19). Profiles at "App default"
 * follow it; Agents can still give one profile its own level. Headless Claude
 * Code and Codex cannot ask while a step runs, so this is the one place the
 * user decides whether they work without asking.
 */

const OPTIONS: { level: AppPermissionDefault; title: string; hint: string }[] = [
  {
    level: 'fullAccess',
    title: 'Allow everything, always',
    hint: 'They can run any program, change any file and use any connected app. Choose it only for work you trust them with.',
  },
  {
    level: 'cliSettings',
    title: 'Only what is allowed in the program',
    hint: 'The settings of Claude Code or Codex decide. What they do not allow is refused, and the step fails. For Claude Code, Orchevia then offers to allow what the step needed, and shows you the rule.',
  },
];

/** "Name (Allowed tools)" for the profiles a change would switch. */
function profileList(profiles: AgentProfile[]): string {
  return profiles
    .map((p) => `${p.name} (${permissionLevelLabel(p.adapter, p.permissionLevel)})`)
    .join(', ');
}

/**
 * The radio choice with every profile that sets its own level. Saved as soon
 * as it changes. Used in Environment and the setup wizard.
 */
export function AgentPermissionsSettings({
  idPrefix = 'agent-permissions',
}: {
  idPrefix?: string;
}): React.JSX.Element {
  const profiles = useAppStore((s) => s.profiles);
  const appDefault = useAppStore((s) => s.agentPermissionDefault);
  const setDefault = useAppStore((s) => s.setAgentPermissionDefault);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const own = profilesWithOwnLevel(profiles);
  const limiting = profilesLimitingFullAccess(profiles);

  const save = (level: AppPermissionDefault, switching: AgentProfile[] = []): void => {
    setBusy(true);
    setError(null);
    setDefault(level, switching)
      .catch((err: unknown) => {
        setError(errorMessage(err));
      })
      .finally(() => {
        setBusy(false);
      });
  };

  return (
    <div className="agent-permissions">
      <div role="radiogroup" aria-label="Agent permissions" className="access-options">
        {OPTIONS.map((option) => (
          <label
            key={option.level}
            className={`access-option${appDefault === option.level ? ' selected' : ''}`}
            htmlFor={`${idPrefix}-${option.level}`}
          >
            <input
              id={`${idPrefix}-${option.level}`}
              type="radio"
              name={`${idPrefix}-level`}
              value={option.level}
              checked={appDefault === option.level}
              disabled={busy}
              onChange={() => {
                save(option.level);
              }}
            />
            <span>
              <strong>{option.title}</strong>
              <span className="field-hint">{option.hint}</span>
            </span>
          </label>
        ))}
      </div>
      {appDefault === null && (
        <p className="field-hint">
          You have not chosen yet, so the settings of the programs count. Orchevia asks
          you once when you start a workflow.
        </p>
      )}
      {own.length > 0 && (
        <div className="access-overrides">
          <p className="field-hint" style={{ margin: '8px 0 4px' }}>
            {own.length === 1
              ? 'This one has its own permission and does not follow the choice above:'
              : 'These have their own permission and do not follow the choice above:'}
          </p>
          <ul className="tool-grant-list" aria-label="AIs with their own permission">
            {own.map((profile) => (
              <li key={profile.id}>
                <strong>{profile.name}</strong>{' '}
                <span className="field-hint">
                  ({ADAPTER_LABELS[profile.adapter]},{' '}
                  {permissionLevelLabel(profile.adapter, profile.permissionLevel)})
                </span>
              </li>
            ))}
          </ul>
          {appDefault !== null && (
            <button
              className="btn"
              disabled={busy}
              onClick={() => {
                save(appDefault, own);
              }}
            >
              {own.length === 1
                ? 'Let it follow too'
                : `Let all ${String(own.length)} follow too`}
            </button>
          )}
          {appDefault === 'fullAccess' && limiting.length > 0 && (
            <p className="field-hint" style={{ marginBottom: 0 }}>
              {profileList(limiting)} can still be refused something.
            </p>
          )}
        </div>
      )}
      {error !== null && (
        <p className="field-hint" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

/**
 * The one-time question before a workflow or template runs agents while the
 * app-wide level is not chosen yet. Renders nothing once it is chosen, or
 * when the workflow has no Claude Code or Codex Agent step.
 */
export function AgentAccessChoice({
  workflow,
  roleMap,
  style,
  onDismiss,
  onBusy,
}: {
  workflow: Workflow;
  /** Role → profile id for nodes that name only a role (templates). */
  roleMap?: Record<string, string> | undefined;
  style?: React.CSSProperties;
  onDismiss?: () => void;
  /** Whether the answer is being saved (`ToolGrantNotice`). */
  onBusy?: (busy: boolean) => void;
}): React.JSX.Element | null {
  const profiles = useAppStore((s) => s.profiles);
  const appDefault = useAppStore((s) => s.agentPermissionDefault);
  const setDefault = useAppStore((s) => s.setAgentPermissionDefault);
  const [switchOwn, setSwitchOwn] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const phone = useMedia(PHONE);
  const [asked, setAsked] = useState(false);
  if (
    appDefault !== null ||
    workflowAgentProfiles(workflow, profiles, roleMap).length === 0
  )
    return null;
  const limiting = profilesLimitingFullAccess(profiles);
  // On a phone the workflow comes first: the question is one line until it is opened.
  if (phone && !asked && onDismiss !== undefined)
    return (
      <Notice
        inline
        variant="info"
        onDismiss={onDismiss}
        dismissLabel="Close the question"
      >
        May your AIs do everything without asking?{' '}
        <button type="button" className="btn btn-inline" onClick={() => setAsked(true)}>
          Decide
        </button>
      </Notice>
    );

  const choose = (level: AppPermissionDefault): void => {
    setBusy(true);
    onBusy?.(true);
    setError(null);
    setDefault(level, level === 'fullAccess' && switchOwn ? limiting : [])
      .catch((err: unknown) => {
        setError(errorMessage(err));
      })
      .finally(() => {
        setBusy(false);
        onBusy?.(false);
      });
  };

  return (
    <Notice
      inline
      variant="info"
      {...(style === undefined ? {} : { style })}
      {...(onDismiss === undefined
        ? {}
        : { onDismiss, dismissLabel: 'Close the question' })}
    >
      <strong>May your AIs do everything without asking?</strong>
      <p className="field-hint" style={{ margin: '4px 0 6px' }}>
        They cannot stop and ask you while a step runs. If you allow everything, they can
        run any program, change any file and use any connected app, in every workflow.
      </p>
      <details className="field-hint" style={{ marginBottom: 8 }}>
        <summary>What if I do not?</summary>A step that needs more then fails. For Claude
        Code you can allow what it needed afterwards. You can change your answer in
        Settings → AI agents.
      </details>
      {limiting.length > 0 && (
        <label className="field-hint" style={{ display: 'block', marginBottom: 8 }}>
          <input
            type="checkbox"
            checked={switchOwn}
            disabled={busy}
            onChange={(e) => {
              setSwitchOwn(e.target.checked);
            }}
          />{' '}
          If you allow it, also for {profileList(limiting)}
        </label>
      )}
      {error !== null && (
        <p className="field-hint" role="alert">
          {error}
        </p>
      )}
      <div className="permission-denials-actions">
        <button
          className="btn btn-primary"
          disabled={busy}
          onClick={() => {
            choose('fullAccess');
          }}
        >
          Allow everything, always
        </button>
        <button
          className="btn"
          disabled={busy}
          onClick={() => {
            choose('cliSettings');
          }}
        >
          Only what is allowed in the program
        </button>
      </div>
    </Notice>
  );
}
