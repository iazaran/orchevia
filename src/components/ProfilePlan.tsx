import { connectionOnlyAnswers } from '../lib/ai-services';
import {
  profileOptionLabel,
  profilePreset,
  ROLE_LABELS,
  ROLE_PURPOSES,
  type AgentProfile,
  type WellKnownRole,
} from '../lib/agents';

function textOnly(profile: AgentProfile): boolean {
  return (
    connectionOnlyAnswers(profile.connection) ||
    (profile.adapter === 'custom' && profilePreset(profile)?.textOnly === true)
  );
}

/** Use the exact profiles that setup or Settings will save. */
export function ProfilePlan({
  roles,
  additions,
  existing = [],
  summary,
}: {
  roles: readonly WellKnownRole[];
  additions: readonly AgentProfile[];
  existing?: readonly AgentProfile[];
  summary: string;
}): React.JSX.Element {
  const profiles = [...existing, ...additions];
  return (
    <>
      {profiles.some(textOnly) && (
        <p className="field-hint">
          Text-only tools get the same roles. Use pasted text with them. Choose a tool
          with file or web access for steps that need it.
        </p>
      )}
      {additions.some((p) => p.adapter === 'codex' || p.adapter === 'claude') && (
        <p className="field-hint">
          New helpers use CLI default effort. A model is suggested only when the signed-in
          CLI lists it.
        </p>
      )}
      <details className="profile-plan">
        <summary>{summary}</summary>
        {roles.map((role) => {
          const matches = profiles.filter((p) => p.role === role);
          return matches.length ? (
            <div key={role}>
              <strong>{ROLE_LABELS[role]}</strong>
              <span>
                {ROLE_PURPOSES[role]}
                {matches.map((profile) => (
                  <small key={profile.id}>
                    {profileOptionLabel(profile)}
                    {textOnly(profile) && ' · Text only'}
                    {existing.length > 0 &&
                      (existing.includes(profile) ? ' · Already set up' : ' · New')}
                  </small>
                ))}
              </span>
            </div>
          ) : null;
        })}
      </details>
    </>
  );
}
