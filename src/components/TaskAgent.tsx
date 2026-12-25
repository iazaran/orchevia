import { useRef, useState } from 'react';
import { profileOptionLabel, type AgentProfile } from '../lib/agents';
import { howItWorks, keepTaskAgent, toldAbout } from '../lib/do-once';
import { errorMessage } from '../lib/errors';
import { nameOf } from '../lib/repeated-work';
import { useAppStore } from '../store';
import { Modal } from './Modal';
import { Notice } from './Notice';

/** Below the task: who does it, where, and with which rights. */
export function TaskAgentLine({
  agent,
  onChange,
}: {
  agent: AgentProfile;
  onChange: () => void;
}): React.JSX.Element {
  const appDefault = useAppStore((s) => s.agentPermissionDefault);
  return (
    <p className="field-hint task-agent">
      <strong>{agent.name}</strong> does it now, {howItWorks(agent, appDefault)}.{' '}
      <button type="button" className="btn btn-ghost btn-inline" onClick={onChange}>
        Change
      </button>
    </p>
  );
}

/** Asks which AI does the tasks of Home, and keeps the answer. */
export function ChooseTaskAgent({
  current,
  starts,
  onChosen,
  onClose,
}: {
  current: string | null;
  /** The task that the choice starts. */
  starts: string | null;
  /** The AI, and what its card said about it. */
  onChosen: (id: string, told: string) => void;
  onClose: () => void;
}): React.JSX.Element {
  const profiles = useAppStore((s) => s.profiles);
  const appDefault = useAppStore((s) => s.agentPermissionDefault);
  const abilities = useAppStore((s) => s.agentAbilities);
  const [busy, setBusy] = useState(false);
  // Whoever closes the question while the answer is on its way starts nothing.
  const closed = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const choose = (profile: AgentProfile): void => {
    const { id } = profile;
    const told = toldAbout(profile, appDefault, abilities);
    setBusy(true);
    setError(null);
    keepTaskAgent(id)
      .then(() => {
        if (!closed.current) onChosen(id, told);
      })
      .catch((err: unknown) => {
        setError(errorMessage(err));
        setBusy(false);
      });
  };
  return (
    <Modal
      label="Which AI should do your tasks?"
      onClose={() => {
        closed.current = true;
        onClose();
      }}
      maxWidth={520}
    >
      <h3 className="modal-title">Which AI should do your tasks?</h3>
      <div className="modal-body">
        <p className="field-hint">
          Orchevia uses it for every task that you start on Home, until you choose another
          one here.
          {starts !== null && ` “${nameOf(starts)}” starts as soon as you choose.`}
        </p>
        <div className="task-agents">
          {profiles.map((profile) => (
            <button
              key={profile.id}
              type="button"
              className="choice-card"
              aria-pressed={profile.id === current}
              disabled={busy}
              onClick={() => choose(profile)}
            >
              <span className="choice-card-text">
                <strong>{profileOptionLabel(profile)}</strong>
                <span className="field-hint">
                  Works {howItWorks(profile, appDefault)}.
                </span>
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
