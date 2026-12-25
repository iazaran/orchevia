import { useState, type CSSProperties } from 'react';
import { getBackend } from '../lib/backend';
import { errorMessage } from '../lib/errors';
import {
  allowedToolsBlocker,
  dormantAllowedTools,
  inheritedAbilities,
  missingToolGrants,
  profilesLimitingFullAccess,
  ruleText,
  withAllowedTools,
} from '../lib/permissions';
import type { Workflow } from '../lib/workflow';
import { useAppStore } from '../store';
import { AgentAccessChoice } from './AgentPermissions';
import { confirmDialog } from './ConfirmDialog';
import { Notice } from './Notice';

/**
 * Agent permissions for a workflow, shown on import, on Use template and
 * before a run starts. While the app-wide level is not chosen it asks that
 * once (`AgentAccessChoice`). Otherwise it lists tools the Agent nodes declare
 * (`requiredTools`) that their Claude Code profile does not grant, with
 * actions that give agents full access or add the tools to each profile's
 * allowed tools after confirmation. Renders nothing when nothing is missing.
 */
export function ToolGrantNotice({
  workflow,
  roleMap,
  style,
  onDismiss,
  onBusy,
}: {
  workflow: Workflow;
  /** Role → profile id for nodes that name only a role (templates). */
  roleMap?: Record<string, string>;
  /** Whether a yes is being saved, so that nothing starts with the AI as it was. */
  onBusy?: (busy: boolean) => void;
  style?: CSSProperties;
  onDismiss?: () => void;
}): React.JSX.Element | null {
  const profiles = useAppStore((s) => s.profiles);
  const appDefault = useAppStore((s) => s.agentPermissionDefault);
  const abilities = useAppStore((s) => s.agentAbilities);
  const setDefault = useAppStore((s) => s.setAgentPermissionDefault);
  const refreshProfiles = useAppStore((s) => s.refreshProfiles);
  const [busy, setBusy] = useState(false);
  const working = (now: boolean): void => {
    setBusy(now);
    onBusy?.(now);
  };
  const [error, setError] = useState<string | null>(null);
  // Until the app-wide level is chosen, that one choice covers every tool.
  if (appDefault === null)
    return (
      <AgentAccessChoice
        workflow={workflow}
        roleMap={roleMap}
        {...(style === undefined ? {} : { style })}
        {...(onDismiss === undefined ? {} : { onDismiss })}
        {...(onBusy === undefined ? {} : { onBusy })}
      />
    );
  const grants = missingToolGrants(workflow, profiles, roleMap, appDefault, abilities);
  if (grants.length === 0) return null;
  // Profiles whose own extra arguments set permissions must be edited by hand.
  const addable = grants.filter((grant) => allowedToolsBlocker(grant.profile) === null);
  const limiting = profilesLimitingFullAccess(grants.map((grant) => grant.profile));

  const giveFullAccess = (): void => {
    const switching =
      limiting.length > 0
        ? ` ${limiting.map((p) => p.name).join(', ')} ${limiting.length === 1 ? 'follows' : 'follow'} this choice too.`
        : '';
    void confirmDialog({
      title: 'Allow everything, always?',
      message: `Claude Code and Codex can then run any program, change any file and use any connected app without asking, in every workflow.${switching} You can change this in Settings → AI agents.`,
      confirmLabel: 'Allow everything',
      danger: true,
    }).then(async (ok) => {
      if (!ok) return;
      working(true);
      setError(null);
      try {
        await setDefault('fullAccess', limiting);
      } catch (err: unknown) {
        setError(errorMessage(err));
      } finally {
        working(false);
      }
    });
  };

  const add = (): void => {
    const changes = addable.map((grant) => {
      const dormant = dormantAllowedTools(grant.profile);
      const inherited = inheritedAbilities(grant.profile, abilities);
      return `${grant.profile.name}: ${grant.rules.join(', ')}${
        dormant.length > 0 ? ` (its saved list ${dormant.join(', ')} applies too)` : ''
      }${
        inherited.length > 0
          ? ` (keeps what Settings → AI agents allows for steps: ${inherited.join(', ')})`
          : ''
      }`;
    });
    void confirmDialog({
      title: 'Allow this for your AI agents?',
      message: `${changes.join('; ')}. It counts for every workflow that uses them. What your Claude Code settings allow still applies.`,
      confirmLabel: 'Allow',
    }).then(async (ok) => {
      if (!ok) return;
      working(true);
      setError(null);
      try {
        for (const grant of addable) {
          const next = withAllowedTools(
            grant.profile,
            grant.rules,
            appDefault,
            abilities,
          );
          if (next !== null) await getBackend().saveAgentProfile(next);
        }
        await refreshProfiles();
      } catch (err: unknown) {
        setError(errorMessage(err));
      } finally {
        working(false);
      }
    });
  };

  return (
    <Notice
      inline
      variant="warn"
      {...(style === undefined ? {} : { style })}
      {...(onDismiss === undefined
        ? {}
        : { onDismiss, dismissLabel: 'Dismiss tool permissions notice' })}
    >
      <strong>Some steps need more than their AI agent is allowed to do.</strong>
      <ul className="tool-grant-list" aria-label="Not allowed yet">
        {grants.map((grant) => (
          <li key={grant.profile.id}>
            <strong>{grant.profile.name}</strong>{' '}
            <span className="field-hint" title={grant.nodes.join(', ')}>
              (
              {grant.nodes.length > 2
                ? `${String(grant.nodes.length)} steps`
                : grant.nodes.join(', ')}
              )
            </span>
            :{' '}
            {grant.rules.map((rule, index) => (
              <span key={rule} title={rule}>
                {index > 0 && ', '}
                {ruleText(rule)}
              </span>
            ))}
          </li>
        ))}
      </ul>
      <p className="field-hint" style={{ margin: '0 0 8px' }}>
        What is not allowed is refused, and the step fails. Your Claude Code settings may
        allow it already.
      </p>
      {error !== null && (
        <p className="field-hint" role="alert">
          {error}
        </p>
      )}
      {grants
        .filter((grant) => !addable.includes(grant))
        .map((grant) => (
          <p key={grant.profile.id} className="field-hint">
            {allowedToolsBlocker(grant.profile)}
          </p>
        ))}
      <div className="permission-denials-actions">
        {addable.length > 0 && (
          <button className="btn btn-primary" disabled={busy} onClick={add}>
            {busy ? 'Allowing…' : 'Allow these'}
          </button>
        )}
        <button className="btn" disabled={busy} onClick={giveFullAccess}>
          Allow everything, always
        </button>
      </div>
    </Notice>
  );
}
