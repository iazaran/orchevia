import { useEffect, useState } from 'react';
import { getBackend } from '../lib/backend';
import { errorMessage } from '../lib/errors';
import {
  inputOf,
  nameOf,
  rhythmText,
  scheduleOf,
  taskWorkflow,
  withoutParts,
  type Changing,
  type Rhythm,
} from '../lib/repeated-work';
import { uniqueName } from '../lib/unique-name';
import { useAppStore } from '../store';
import { Notice } from './Notice';

/** A task that an AI did before, and that a workflow should take over. */
export interface Task {
  prompt: string;
  /** Only its beginning is known. */
  cut?: boolean | undefined;
  changing: Changing[];
  rhythm: Rhythm | null;
  folder?: string | undefined;
}

/** The input as it reads in the text of the task. */
const mark = (name: string): string => `{{input.${name}}}`;

/**
 * Turns a task into a workflow of one AI step, without asking an AI: its name,
 * what to do, what changes each time, who does it and when.
 */
export function TaskForm({
  task,
  onBack,
  onClose,
}: {
  task: Task;
  onBack: () => void;
  onClose: () => void;
}): React.JSX.Element {
  const workflows = useAppStore((s) => s.workflows);
  const profiles = useAppStore((s) => s.profiles);
  const setView = useAppStore((s) => s.setView);
  const setPendingIntent = useAppStore((s) => s.setPendingIntent);
  const setPendingAutomation = useAppStore((s) => s.setPendingAutomation);
  const [name, setName] = useState(() =>
    uniqueName(
      nameOf(withoutParts(task.prompt)),
      workflows.map((w) => w.name),
    ),
  );
  const [prompt, setPrompt] = useState(task.prompt);
  const [profileId, setProfileId] = useState<string | null>(null);
  const [usual, setUsual] = useState<string | null>(null);
  const [byItself, setByItself] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    getBackend()
      .roleMapDefault()
      .then((roles) => {
        if (alive) setUsual(roles['generalPurpose'] ?? null);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);
  const known = (id: string | null): boolean => profiles.some((p) => p.id === id);
  const chosen = known(profileId)
    ? profileId
    : known(usual)
      ? usual
      : (profiles[0]?.id ?? null);
  // Only what the text still names is asked for.
  const changing = task.changing.filter((part) => prompt.includes(mark(part.name)));
  // A schedule has nobody to ask.
  const rhythm = changing.length === 0 ? task.rhythm : null;

  const create = (): void => {
    if (chosen === null || busy) return;
    if (name.trim() === '' || prompt.trim() === '') {
      setError('Give it a name and say what the AI should do.');
      return;
    }
    setBusy(true);
    setError(null);
    const workflow = taskWorkflow({
      name: name.trim(),
      prompt: prompt.trim(),
      inputs: changing.map(inputOf),
      profileId: chosen,
      folder: task.folder,
    });
    void (async () => {
      const stored = await getBackend().saveWorkflow(workflow);
      const store = useAppStore.getState();
      await store.refreshWorkflows();
      store.selectWorkflow(stored.id);
      onClose();
      if (rhythm !== null && byItself) {
        setPendingAutomation({
          kind: 'schedule',
          schedule: scheduleOf(stored.definition, rhythm),
        });
        setView('automations');
      } else setView('workflows');
    })().catch((err: unknown) => {
      setBusy(false);
      setError(errorMessage(err));
    });
  };

  return (
    <>
      <h3 className="modal-title">Let a workflow do it</h3>
      <div className="modal-body task-form">
        <div className="field">
          <label className="field-label" htmlFor="task-name">
            Name
          </label>
          <input
            id="task-name"
            className="input"
            value={name}
            maxLength={200}
            onChange={(event) => setName(event.target.value)}
          />
        </div>
        <div className="field">
          <label className="field-label" htmlFor="task-prompt">
            What the AI should do
          </label>
          <textarea
            id="task-prompt"
            className="textarea"
            rows={6}
            value={prompt}
            onChange={(event) => setPrompt(event.target.value)}
          />
          {task.cut === true && (
            <p className="field-hint">
              This question was very long, so only its beginning is here. Add the rest
              yourself.
            </p>
          )}
          {changing.length > 0 && (
            <div className="task-changes">
              <p className="field-hint">
                This was another one each time, so Orchevia asks you for it at every
                start:
              </p>
              <ul>
                {changing.map((part) => (
                  <li key={part.name}>
                    <strong>{inputOf(part).label}</strong> <code>{mark(part.name)}</code>
                    {part.last !== '' && (
                      <span className="field-hint">
                        Last time: “
                        {part.last.length > 60 ? part.last.slice(0, 60) : part.last}
                        {part.cut === true || part.last.length > 60 ? '…' : ''}”
                      </span>
                    )}
                    {part.last !== '' && part.cut !== true && (
                      <button
                        type="button"
                        className="btn btn-ghost"
                        aria-label={`Always use the same ${inputOf(part).label?.toLowerCase() ?? 'text'}`}
                        onClick={() =>
                          setPrompt((text) => text.split(mark(part.name)).join(part.last))
                        }
                      >
                        Always use this one
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
        {profiles.length === 0 ? (
          <Notice inline variant="warn">
            First connect an AI that does the work.{' '}
            <button
              type="button"
              className="btn"
              onClick={() => {
                onClose();
                setView('agents');
              }}
            >
              Connect an AI
            </button>
          </Notice>
        ) : (
          <div className="field">
            <label className="field-label" htmlFor="task-agent">
              Which AI does it
            </label>
            <select
              id="task-agent"
              className="input"
              value={chosen ?? ''}
              onChange={(event) => setProfileId(event.target.value)}
            >
              {profiles.map((profile) => (
                <option key={profile.id} value={profile.id}>
                  {profile.name}
                </option>
              ))}
            </select>
          </div>
        )}
        {rhythm !== null && (
          <fieldset className="field task-when">
            <legend className="field-label">When</legend>
            <label className="check-row">
              <input
                type="radio"
                name="task-when"
                checked={byItself}
                onChange={() => setByItself(true)}
              />
              <span>
                By itself, {rhythmText(rhythm)}
                <span className="field-hint">You check the time on the next page.</span>
              </span>
            </label>
            <label className="check-row">
              <input
                type="radio"
                name="task-when"
                checked={!byItself}
                onChange={() => setByItself(false)}
              />
              <span>Only when I start it</span>
            </label>
          </fieldset>
        )}
        {error !== null && (
          <Notice inline variant="error">
            {error}
          </Notice>
        )}
      </div>
      <div className="modal-footer">
        <button
          type="button"
          className="btn btn-primary"
          disabled={busy || chosen === null}
          onClick={create}
        >
          Create workflow
        </button>
        <button
          type="button"
          className="btn"
          title="An AI plans several steps for it, which you review first"
          onClick={() => {
            setPendingIntent({ kind: 'generate', goal: prompt.trim() });
            onClose();
            setView('workflows');
          }}
        >
          Plan more steps with AI
        </button>
        <button type="button" className="btn btn-ghost" onClick={onBack}>
          Back
        </button>
      </div>
    </>
  );
}
