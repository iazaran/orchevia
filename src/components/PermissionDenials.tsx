import { useState } from 'react';
import { getBackend } from '../lib/backend';
import { capital } from '../lib/capital';
import { errorMessage } from '../lib/errors';
import {
  allowedToolsBlocker,
  dormantAllowedTools,
  inheritedAbilities,
  profileGrants,
  profilesLimitingFullAccess,
  ruleText,
  withAllowedTools,
  type PermissionDenied,
} from '../lib/permissions';
import { useAppStore } from '../store';
import { confirmDialog } from './ConfirmDialog';

/** "read files, run npm": allow rules in words, each once. */
const told = (rules: readonly string[]): string =>
  [...new Set(rules.map(ruleText))].join(', ');

/** The same, and each rule as it is saved. One rule can cover more than its words say. */
const exact = (rules: readonly string[]): string =>
  `${told(rules)} (${rules.join(', ')})`;

/**
 * What Claude refused on a step, each with what would admit it, and actions
 * (after confirmation) that allow the AI of the step these rules, or give all
 * agents full access. The run itself goes on separately.
 */
export function PermissionDenials({
  denied,
  profileId,
}: {
  denied: PermissionDenied;
  /** Fallback when the stored result predates the recorded profile id. */
  profileId?: string | undefined;
}): React.JSX.Element {
  const profiles = useAppStore((s) => s.profiles);
  const appDefault = useAppStore((s) => s.agentPermissionDefault);
  const abilities = useAppStore((s) => s.agentAbilities);
  const setDefault = useAppStore((s) => s.setAgentPermissionDefault);
  const refreshProfiles = useAppStore((s) => s.refreshProfiles);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const id = denied.profileId ?? profileId;
  const profile = profiles.find((p) => p.id === id);
  const pending =
    profile === undefined
      ? denied.rules
      : denied.rules.filter(
          (rule) => !profileGrants(profile, rule, appDefault, abilities),
        );
  const blocker = profile === undefined ? null : allowedToolsBlocker(profile);

  const giveFullAccess = (): void => {
    if (profile === undefined) return;
    const switching = profilesLimitingFullAccess([profile]);
    void confirmDialog({
      title: 'Allow everything, always?',
      message: `Claude Code and Codex can then run any command, change any file and use any app without asking, in all your workflows.${
        switching.length > 0 ? ` '${profile.name}' follows this choice too.` : ''
      } You change it in Settings → AI agents, below “What your AIs may do”.`,
      confirmLabel: 'Allow everything',
      danger: true,
    }).then(async (ok) => {
      if (!ok) return;
      setBusy(true);
      setError(null);
      try {
        await setDefault('fullAccess', switching);
      } catch (err: unknown) {
        setError(errorMessage(err));
      } finally {
        setBusy(false);
      }
    });
  };

  const add = (): void => {
    if (profile === undefined) return;
    const next = withAllowedTools(profile, pending, appDefault, abilities);
    if (next === null) return;
    const dormant = dormantAllowedTools(profile);
    const inherited = inheritedAbilities(profile, abilities);
    const switching = (profile.permissionLevel ?? 'appDefault') !== 'allowedTools';
    void confirmDialog({
      title: `Allow this for '${profile.name}'?`,
      message: `${capital(exact(pending))}.${
        dormant.length > 0 ? ` Also what you allowed it before: ${exact(dormant)}.` : ''
      }${switching ? ' What the settings of Claude Code allow stays allowed.' : ''}${
        inherited.length > 0
          ? ` So does what all workflow steps may do: ${exact(inherited)}.`
          : ''
      } It counts in every workflow that uses this AI, and can cover more than it asked for this time.`,
      confirmLabel: 'Allow these',
    }).then(async (ok) => {
      if (!ok) return;
      setBusy(true);
      setError(null);
      try {
        await getBackend().saveAgentProfile(next);
        await refreshProfiles();
      } catch (err: unknown) {
        setError(errorMessage(err));
      } finally {
        setBusy(false);
      }
    });
  };

  return (
    <section
      className="permission-denials"
      aria-label="What the AI was not allowed to do"
    >
      <h4>What the AI was not allowed to do</h4>
      <ul>
        {denied.denials.map((denial, index) => (
          <li key={denial.toolUseId ?? `${denial.toolName}-${String(index)}`}>
            <code>{denial.toolName}</code>
            {denial.detail !== undefined && (
              <>
                {' '}
                <span className="denial-detail" title={denial.detail}>
                  {denial.detail}
                </span>
              </>
            )}
            {denial.rules.length > 0 && (
              <span className="field-hint">
                {' '}
                · needs your permission to {told(denial.rules)}
              </span>
            )}
          </li>
        ))}
      </ul>
      {error !== null && (
        <p className="field-hint" role="alert">
          {error}
        </p>
      )}
      {profile === undefined ? (
        <p className="field-hint">
          The AI of this step was deleted. Choose another one in the step, and allow it
          there what it needs.
        </p>
      ) : pending.length === 0 ? (
        <p className="field-hint">
          {profile.name} may do this now. Choose Go on from this step above.
        </p>
      ) : blocker !== null ? (
        <p className="field-hint">{blocker}</p>
      ) : (
        <div className="permission-denials-actions">
          <button className="btn btn-primary" disabled={busy} onClick={add}>
            {busy ? 'Saving…' : 'Allow these'}
          </button>
          <button className="btn" disabled={busy} onClick={giveFullAccess}>
            Allow everything, always
          </button>
          <span className="field-hint">Then choose Go on from this step above.</span>
        </div>
      )}
    </section>
  );
}
