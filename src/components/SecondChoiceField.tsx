import type { AgentProfile } from '../lib/agents';
import { mayAct } from '../lib/ai-services';
import { secondChoices } from '../lib/no-answer';
import { providerOf } from '../lib/private-mode';

/** Which AI a step asks when this one does not answer. */
export function SecondChoiceField({
  id,
  profile,
  profiles,
  onChange,
}: {
  id: string;
  profile: AgentProfile;
  profiles: readonly AgentProfile[];
  onChange: (secondChoice: string | undefined) => void;
}): React.JSX.Element | null {
  // What an agent of another system began cannot be given to somebody else.
  if (mayAct(profile.connection)) return null;
  const chosen = profile.secondChoice ?? '';
  const others = secondChoices(profile, profiles);
  const second = others.find((one) => one.id === chosen);
  const gone = profiles.find((one) => one.id === chosen);
  const leaves =
    second !== undefined && providerOf(profile).here && !providerOf(second).here;
  return (
    <div className="field">
      <label className="field-label" htmlFor={id}>
        If it does not answer, ask
      </label>
      <select
        id={id}
        className="input"
        aria-describedby={`${id}-hint`}
        value={chosen}
        onChange={(e) => onChange(e.target.value || undefined)}
      >
        <option value="">Nobody, the step fails</option>
        {others.map((one) => (
          <option key={one.id} value={one.id}>
            {one.name}
          </option>
        ))}
        {chosen !== '' && second === undefined && (
          <option value={chosen}>
            {gone?.name ?? 'An AI that is not there any more'}
          </option>
        )}
      </select>
      <span className="field-hint" id={`${id}-hint`}>
        For example when your plan reaches its limit. The second AI gets the same text, so
        choose one that may see it.
      </span>
      {leaves && (
        <span className="field-hint field-hint-warn" role="note">
          This AI works on this computer, and {second.name} does not. The texts of a step
          then go to {providerOf(second).name}.
        </span>
      )}
      {chosen !== '' && second === undefined && (
        <span className="field-hint field-hint-warn" role="note">
          This one is not asked, because it is not there any more or works in its own
          system. Choose another one.
        </span>
      )}
    </div>
  );
}
