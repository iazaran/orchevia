import { useEffect, useRef, useState } from 'react';
import { getBackend } from '../lib/backend';
import { errorMessage } from '../lib/errors';
import {
  askEachTime,
  folderOfFiles,
  inputOf,
  nameOf,
  partsOf,
  rhythmText,
  scheduleKindOf,
  scheduleOf,
  taskWorkflow,
  withoutParts,
  type Changing,
  type Rhythm,
} from '../lib/repeated-work';
import { scheduleTitle } from '../lib/schedule-text';
import { WEEKDAYS } from '../lib/schedule-times';
import { uniqueName } from '../lib/unique-name';
import { useAppStore } from '../store';
import { PickedFiles } from './FilesField';
import { Notice } from './Notice';

/** A task that an AI did before, and that a workflow should take over. */
export interface Task {
  prompt: string;
  /** Only its beginning is known. */
  cut?: boolean | undefined;
  changing: Changing[];
  rhythm: Rhythm | null;
  folder?: string | undefined;
  /** Files that the AI reads first, with their full paths. */
  files?: readonly string[] | undefined;
  /** It was done once: the workflow that did it and when. */
  once?: { id: string; at: Rhythm };
  /** The AI that did it. */
  profileId?: string | undefined;
}

type When = 'rhythm' | 'daily' | 'weekly' | 'files' | 'event' | 'hand';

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
  backLabel = 'Back',
}: {
  task: Task;
  backLabel?: string;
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
  const [files, setFiles] = useState(task.files ?? []);
  const promptField = useRef<HTMLTextAreaElement>(null);
  const [asked, setAsked] = useState<Changing[]>([]);
  const [profileId, setProfileId] = useState<string | null>(task.profileId ?? null);
  const [usual, setUsual] = useState<string | null>(null);
  // The same files again are seldom what somebody wants next week.
  const folder = folderOfFiles(files);
  const [when, setWhen] = useState<When>(
    task.rhythm !== null
      ? 'rhythm'
      : task.once === undefined
        ? 'hand'
        : folder !== null
          ? 'files'
          : 'daily',
  );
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
  const changing = [...task.changing, ...asked].filter((part) =>
    prompt.includes(mark(part.name)),
  );
  const parts = task.cut === true ? [] : partsOf(prompt);
  const at = task.once?.at ?? { days: ['mon'], hour: 8, minute: 0 };
  const daily: Rhythm = { ...at, days: [...WEEKDAYS] };
  // Nobody is there to ask when it starts by itself.
  const possible: When = when === 'files' && folder === null ? 'daily' : when;
  const start: When = changing.length === 0 ? possible : 'hand';
  const rhythm =
    start === 'rhythm'
      ? task.rhythm
      : start === 'daily'
        ? daily
        : start === 'weekly'
          ? at
          : null;
  const choices: { value: When; label: string; hint?: string }[] = [
    ...(folder === null
      ? []
      : [
          {
            value: 'files' as const,
            label: `When a file in the folder “${folder.name}” is new or changed`,
            hint: 'It then reads only the new or changed ones, not all of the files above.',
          },
        ]),
    ...(task.rhythm !== null
      ? [
          {
            value: 'rhythm' as const,
            label: `By itself, ${rhythmText(task.rhythm)}`,
            hint: 'You check the time on the next page.',
          },
        ]
      : [
          {
            value: 'daily' as const,
            label: scheduleTitle(scheduleKindOf(daily)),
          },
          { value: 'weekly' as const, label: scheduleTitle(scheduleKindOf(at)) },
        ]),
    {
      value: 'event',
      label: 'When something happens',
      hint: 'Such as a new email, a new file in a folder or a change of a web page. You choose it on the next page.',
    },
    { value: 'hand', label: 'Only when I start it' },
  ];

  const ask = (words: string): void => {
    const next = askEachTime(prompt, words);
    if (next === null) {
      setError(
        'First select the words in the text above that are other ones each time. Select a link or a path as a whole.',
      );
      return;
    }
    setError(null);
    setPrompt(next.prompt);
    setAsked((all) => [...all.filter((one) => one.name !== next.part.name), next.part]);
  };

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
      id: task.once?.id,
      files: start === 'files' ? 'new' : files,
    });
    void (async () => {
      const stored = await getBackend().saveWorkflow(
        workflow,
        undefined,
        undefined,
        task.once === undefined ? undefined : 'once',
      );
      const store = useAppStore.getState();
      await store.refreshWorkflows();
      store.selectWorkflow(stored.id);
      onClose();
      if (rhythm !== null) {
        setPendingAutomation({
          kind: 'schedule',
          schedule: scheduleOf(stored.definition, rhythm),
        });
        setView('automations');
      } else if (start === 'event' || start === 'files') {
        setPendingAutomation({
          kind: 'watcher',
          workflowId: stored.id,
          ...(start === 'files' &&
            folder !== null && {
              preset: {
                kind: 'folderChanged' as const,
                repoDir: folder.path,
                ...(folder.pattern !== undefined && { pattern: folder.pattern }),
              },
            }),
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
            ref={promptField}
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
              <p className="field-hint">Orchevia asks you for this at every start:</p>
              <ul>
                {changing.map((part) => (
                  <li key={part.name}>
                    <strong dir="auto">{inputOf(part).label}</strong>{' '}
                    <code>{mark(part.name)}</code>
                    {part.last !== '' && (
                      <span className="field-hint" dir="auto">
                        Last time: “
                        {part.last.length > 60 ? part.last.slice(0, 60) : part.last}
                        {part.cut === true || part.last.length > 60 ? '…' : ''}”
                      </span>
                    )}
                    {part.last !== '' && part.cut !== true && (
                      <button
                        type="button"
                        className="btn btn-ghost"
                        aria-label={`Always use this one: ${inputOf(part).label ?? part.name}`}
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
          <div className="task-parts">
            <span className="field-hint">Is something different each time?</span>
            {parts.map(({ last }) => (
              <button
                key={last}
                type="button"
                className="filter-chip"
                title={last}
                dir="auto"
                onClick={() => ask(last)}
              >
                Ask me for “{last.length > 40 ? `${last.slice(0, 40)}…` : last}”
              </button>
            ))}
            <button
              type="button"
              className="btn btn-ghost btn-inline"
              onClick={() => {
                const field = promptField.current;
                ask(prompt.slice(field?.selectionStart ?? 0, field?.selectionEnd ?? 0));
              }}
            >
              Ask me for the words I select
            </button>
          </div>
        </div>
        {files.length > 0 && (
          <div className="field">
            <span className="field-label">Files for it</span>
            <PickedFiles
              label="Files for it"
              files={files}
              onRemove={(path) => setFiles(files.filter((one) => one !== path))}
            />
            <span className="field-hint">
              {start === 'files'
                ? 'It read these files last time.'
                : 'It reads these files each time. When you start it yourself, you can choose others.'}
            </span>
          </div>
        )}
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
        {changing.length > 0 ? (
          <p className="field-hint">
            You start this workflow yourself, because it asks you for something.
          </p>
        ) : (
          <fieldset className="field task-when">
            <legend className="field-label">When does it start?</legend>
            {choices.map(({ value, label, hint }) => (
              <label className="check-row" key={value}>
                <input
                  type="radio"
                  name="task-when"
                  checked={start === value}
                  onChange={() => setWhen(value)}
                />
                <span>
                  {label}
                  {hint !== undefined && <span className="field-hint">{hint}</span>}
                </span>
              </label>
            ))}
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
          {rhythm !== null || start === 'event' || start === 'files'
            ? 'Create and set the start'
            : 'Create workflow'}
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
          {backLabel}
        </button>
      </div>
    </>
  );
}
