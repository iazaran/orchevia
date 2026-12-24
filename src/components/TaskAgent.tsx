import { useState } from 'react';
import {
  hasFullAccess,
  profileOptionLabel,
  withAppDefault,
  type AgentProfile,
} from '../lib/agents';
import { keepTaskAgent } from '../lib/do-once';
import { errorMessage } from '../lib/errors';
import { useAppStore } from '../store';
import { Modal } from './Modal';
import { Notice } from './Notice';

/** Where a task of this AI works, in the words of the task box. */
function placeOf(profile: AgentProfile): string {
  const own = (profile.workingDir ?? '').trim();
  if (profile.workingDirMode === 'profile' && own !== '') return `in its folder ${own}`;
  return profile.workingDirMode === 'inherit'
    ? 'in the folder that Orchevia started in'
    : 'in a new folder of the task';
}

/** Below the task: who does it, where, and with which rights. */
export function TaskAgentLine({
  agent,
  onChange,
}: {
  agent: AgentProfile;
  onChange: () => void;
}): React.JSX.Element {
  const appDefault = useAppStore((s) => s.agentPermissionDefault);
  const full = hasFullAccess(withAppDefault(agent, appDefault));
  return (
    <p className="field-hint task-agent">
      <strong>{agent.name}</strong> does it now, {placeOf(agent)}
      {full && ' and with full access to this computer'}.{' '}
      <button type="button" className="btn btn-ghost btn-inline" onClick={onChange}>
        Change
      </button>
    </p>
  );
}

/** Asks which AI does the tasks of Home, and keeps the answer. */
export function ChooseTaskAgent({
  current,
  onChosen,
  onClose,
}: {
  current: string | null;
  onChosen: (id: string) => void;
  onClose: () => void;
}): React.JSX.Element {
  const profiles = useAppStore((s) => s.profiles);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const choose = (id: string): void => {
    setBusy(true);
    setError(null);
    keepTaskAgent(id)
      .then(() => onChosen(id))
      .catch((err: unknown) => {
        setError(errorMessage(err));
        setBusy(false);
      });
  };
  return (
    <Modal
      label="Which AI should do your tasks?"
      onClose={onClose}
      closeDisabled={busy}
      maxWidth={520}
    >
      <h3 className="modal-title">Which AI should do your tasks?</h3>
      <div className="modal-body">
        <p className="field-hint">
          Orchevia uses it for every task that you start on Home, until you choose another
          one here.
        </p>
        <div className="task-agents">
          {profiles.map((profile) => (
            <button
              key={profile.id}
              type="button"
              className="choice-card"
              aria-pressed={profile.id === current}
              disabled={busy}
              onClick={() => choose(profile.id)}
            >
              <span className="choice-card-text">
                <strong>{profileOptionLabel(profile)}</strong>
                <span className="field-hint">Works {placeOf(profile)}.</span>
              </span>
            </button>
          ))}
        </div>
        {error !== null && (
          <Notice inline variant="error">
            {error}
          </Notice>
        )}
      </div>
    </Modal>
  );
}
