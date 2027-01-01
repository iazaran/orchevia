import { useId } from 'react';
import { helpersOf, profileProviderName, type AgentProfile } from '../lib/agents';
import { andList } from '../lib/language';

/** One AI for all the steps of a template, for who does not mind which helper does what. */
export function OneAi({
  roles,
  steps,
  profiles,
  chosen,
  disabled,
  onChoose,
  onEach,
}: {
  roles: string[];
  steps: number;
  profiles: readonly AgentProfile[];
  chosen: Record<string, string>;
  disabled: boolean;
  onChoose: (chosen: Record<string, string>) => void;
  onEach: () => void;
}): React.JSX.Element {
  const id = useId();
  const names = [...new Set(profiles.map(profileProviderName))];
  const used = [
    ...new Set(
      roles.map((role) => {
        const profile = profiles.find((one) => one.id === chosen[role]);
        return profile === undefined ? '' : profileProviderName(profile);
      }),
    ),
  ];
  const several = used.length > 1 && !used.includes('');
  return (
    <div className="role-pick">
      <label className="field-hint" htmlFor={id}>
        It does the {steps} AI steps
      </label>
      <select
        id={id}
        className="input"
        value={used.length === 1 ? used[0] : several ? 'several' : ''}
        disabled={disabled}
        aria-required
        onChange={(event) => onChoose(helpersOf(event.target.value, roles, profiles))}
      >
        {several ? (
          <option value="several" disabled>
            {andList(used)}
          </option>
        ) : (
          <option value="" disabled>
            Choose an AI…
          </option>
        )}
        {names.map((name) => (
          <option key={name} value={name}>
            {name}
          </option>
        ))}
      </select>
      <button type="button" className="btn btn-inline" onClick={onEach}>
        Choose for each kind of step
      </button>
    </div>
  );
}
