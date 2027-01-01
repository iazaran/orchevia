import './ModelEnds.css';
import { useState } from 'react';
import { profileSectionId, type AgentProfile } from '../lib/agents';
import { getBackend, mayEdit } from '../lib/backend';
import { errorMessage } from '../lib/errors';
import {
  closedEnds,
  closeEnd,
  endDay,
  endingModels,
  modelEnd,
  type EndingModel,
} from '../lib/model-ends';
import { useAppStore } from '../store';
import { Icon } from './Icon';
import { Notice } from './Notice';

/** More at once would push the work of today off the page. */
const MOST = 3;

/** On Home: a model that one of the AIs uses ends soon, or has ended. */
export function ModelEndsOnHome({ now }: { now: number }): React.JSX.Element | null {
  const profiles = useAppStore((s) => s.profiles);
  const [closed, setClosed] = useState(closedEnds);
  const open = endingModels(profiles, now).filter(({ key }) => !closed.includes(key));
  if (open.length === 0) return null;
  const more = open.length - MOST;
  return (
    <section className="model-ends" aria-label="AI models that stop">
      {open.slice(0, MOST).map((end) => (
        <EndOnHome key={end.key} end={end} onClose={() => setClosed(closeEnd(end.key))} />
      ))}
      {more > 0 && (
        <p className="field-hint">
          {more === 1
            ? '1 more model of your AIs stops too.'
            : `${String(more)} more models of your AIs stop too.`}
        </p>
      )}
    </section>
  );
}

function EndOnHome({
  end,
  onClose,
}: {
  end: EndingModel;
  onClose: () => void;
}): React.JSX.Element {
  const setView = useAppStore((s) => s.setView);
  const setPendingSettingsSection = useAppStore((s) => s.setPendingSettingsSection);
  const day = endDay(end);
  const first = end.profiles[0];
  return (
    <Notice
      inline
      variant="warn"
      dismissLabel={`Close the note about ${end.name}`}
      onDismiss={onClose}
    >
      <div className="model-end">
        <span>
          <strong>
            {end.daysLeft < 0
              ? `${end.name} stopped on ${day}.`
              : `${end.name} stops on ${day}.`}
          </strong>{' '}
          {end.profiles.length === 1
            ? `Your AI “${first?.name ?? ''}” uses it.`
            : `${String(end.profiles.length)} of your AIs use it.`}
        </span>
        {mayEdit() && first !== undefined && (
          <button
            type="button"
            className="btn"
            aria-label={`Choose another model than ${end.name}`}
            onClick={() => {
              setPendingSettingsSection(profileSectionId(first.id));
              setView('agents');
            }}
          >
            Choose another model <Icon name="arrowRight" size={14} />
          </button>
        )}
      </div>
    </Notice>
  );
}

/** Beside the model of an AI in Settings. */
export function ModelEndBadge({
  profile,
}: {
  profile: AgentProfile;
}): React.JSX.Element | null {
  const end = modelEnd(profile);
  if (end === null) return null;
  return end.daysLeft < 0 ? (
    <span className="status-pill status-failed">Stopped on {endDay(end)}</span>
  ) : (
    <span className="status-pill status-paused">Stops on {endDay(end)}</span>
  );
}

/** What to do about it, with the change itself. */
export function ModelEndHelp({
  profile,
  onDone,
}: {
  profile: AgentProfile;
  /** What to tell the person. */
  onDone: (text: string, variant?: 'error') => void;
}): React.JSX.Element | null {
  const refreshProfiles = useAppStore((s) => s.refreshProfiles);
  const [busy, setBusy] = useState(false);
  const end = modelEnd(profile);
  if (end === null) return null;
  const { next } = end;
  const change = async (model: string): Promise<void> => {
    setBusy(true);
    try {
      const backend = getBackend();
      // Another device can have changed this AI. Only the model is replaced.
      const now = (await backend.listAgentProfiles()).find(({ id }) => id === profile.id);
      // The same name can be a model of another company by now.
      if (
        now === undefined ||
        now.model !== profile.model ||
        modelEnd(now)?.source !== end.source ||
        modelEnd(now)?.next !== model
      ) {
        await refreshProfiles();
        onDone('This AI was changed meanwhile. Look at it again.', 'error');
        return;
      }
      await backend.saveAgentProfile({ ...now, model });
      await refreshProfiles();
      onDone(
        `“${now.name}” now uses ${model} instead of ${now.model ?? ''}. Everything else stays as it was.`,
      );
    } catch (err) {
      onDone(errorMessage(err), 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="model-end model-end-help">
      <span>
        {end.daysLeft < 0
          ? 'The company behind this model has stopped it, so steps with this AI can fail.'
          : 'The company behind this model stops it. From that day on, steps with this AI can fail.'}
        {next === undefined && ' Choose Edit and take another model.'}
      </span>
      {next !== undefined && (
        <button
          type="button"
          className="btn btn-primary"
          disabled={busy}
          onClick={() => void change(next)}
        >
          Switch to {next}
        </button>
      )}
      <button
        type="button"
        className="btn btn-ghost btn-inline"
        onClick={() => {
          void getBackend()
            .openLink(end.source)
            .catch((err: unknown) => onDone(errorMessage(err), 'error'));
        }}
      >
        Read about it
      </button>
    </div>
  );
}
