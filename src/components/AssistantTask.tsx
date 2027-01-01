// A task for an assistant: one run of a normal workflow with what it knows.
import { useState } from 'react';
import {
  jobForTask,
  type AssistantJob,
  type AssistantKind,
  type AssistantView,
  type Business,
} from '../lib/assistants';
import { mayAct } from '../lib/ai-services';
import { getBackend, mayEdit } from '../lib/backend';
import { errorMessage } from '../lib/errors';
import { inputFiles } from '../lib/workflow';
import { useAppStore } from '../store';
import { ChooseAi, ChosenAi } from './AssistantSetUp';
import { FilesField } from './FilesField';
import { Modal } from './Modal';
import { Notice } from './Notice';
import { Unsaved } from './useUnsaved';

export function AssistantTaskWindow({
  kind,
  view,
  business,
  onJob,
  onStarted,
  onClose,
}: {
  kind: AssistantKind;
  view: AssistantView;
  business: Business;
  /** The person takes the job that fits instead. */
  onJob: (job: AssistantJob) => void;
  onStarted: (runId: string) => void;
  onClose: () => void;
}): React.JSX.Element {
  const profiles = useAppStore((s) => s.profiles);
  const known = profiles.some((one) => one.id === view.profile);
  // Only a device with full control chooses the AI. Another one uses what is
  // chosen, and nothing is taken for chosen that is not.
  const only = mayEdit() && profiles.length === 1 ? (profiles[0]?.id ?? '') : '';
  const [pickedAi, setProfile] = useState(known ? view.profile : '');
  const profile = pickedAi === '' ? only : pickedAi;
  const [kept] = useState(() => useAppStore.getState().typedTasks[kind.id]);
  const [task, setTask] = useState(kept?.task ?? '');
  const [files, setFiles] = useState(kept?.files ?? '');
  const keep = (typed: { task: string; files: string }): void =>
    useAppStore.setState(({ typedTasks }) => ({
      typedTasks: { ...typedTasks, [kind.id]: typed },
    }));
  const [busy, setBusy] = useState(false);
  const close = (): void => {
    // While it starts, nobody knows yet whether the words are still needed.
    if (!busy) keep({ task: '', files: '' });
    onClose();
  };
  const [error, setError] = useState<string | null>(null);
  const fits = jobForTask(kind, task);
  const added = view.jobs.some(({ job }) => job === fits?.id);
  const used = profiles.find((one) => one.id === profile);
  const acts = mayAct(used?.connection);
  const start = async (): Promise<void> => {
    const backend = getBackend();
    keep({ task, files });
    // It had only jobs without an AI, its AI is gone, or this is another one.
    if (profile !== '' && profile !== view.profile)
      await backend.setUpAssistant({
        id: kind.id,
        jobs: [],
        business,
        extra: view.extra,
        profile,
      });
    const all = inputFiles(files);
    const { runId } = await backend.giveAssistantTask(kind.id, task, all);
    keep({ task: '', files: '' });
    onStarted(runId);
  };
  return (
    <Modal
      label={`A task for ${kind.name}`}
      maxWidth={640}
      className="assistant-window"
      onClose={close}
    >
      <Unsaved changed={!busy && `${task}${files}`.trim() !== ''} />
      <h2 className="modal-title">A task for {kind.name}</h2>
      <div className="modal-body assistant-form">
        <div className="field">
          <label className="field-label" htmlFor="assistant-task">
            What should it prepare?
          </label>
          <textarea
            id="assistant-task"
            className="textarea prose"
            dir="auto"
            rows={5}
            value={task}
            readOnly={busy}
            autoFocus
            onChange={(e) => setTask(e.target.value)}
          />
          <span className="field-hint">
            {acts
              ? 'You get a draft. What it says without a source is marked.'
              : 'You get a draft. What it says without a source is marked, and nothing is sent.'}
          </span>
        </div>
        {fits !== null && (added || mayEdit()) && (
          <Notice inline>
            <p>
              This looks like its job “{fits.name}”. That job has made-up examples and its
              own checks.
            </p>
            <p>What you wrote stays here, in case you come back to it.</p>
            <button
              type="button"
              className="btn"
              onClick={() => {
                keep({ task, files });
                onJob(fits);
              }}
            >
              {added ? 'Use this job' : 'Add this job'}
            </button>
          </Notice>
        )}
        <div className="field">
          <label className="field-label" htmlFor="assistant-task-files">
            Files that it may read (optional)
          </label>
          <FilesField
            id="assistant-task-files"
            label="this task"
            value={files}
            disabled={busy}
            onChange={setFiles}
          />
        </div>
        {mayEdit() ? (
          <ChooseAi id="assistant-task-ai" value={profile} onChange={setProfile} />
        ) : (
          <ChosenAi profile={used} />
        )}
      </div>
      <div className="modal-footer">
        {error !== null && (
          <Notice inline variant="error">
            {error}
          </Notice>
        )}
        <button type="button" className="btn" onClick={close}>
          Cancel
        </button>
        <button
          type="button"
          className="btn btn-primary"
          disabled={busy || task.trim() === '' || (used === undefined && !mayEdit())}
          onClick={() => {
            setBusy(true);
            setError(null);
            start().catch((err: unknown) => {
              setError(errorMessage(err));
              setBusy(false);
            });
          }}
        >
          {busy ? 'Starting…' : 'Do it now'}
        </button>
      </div>
    </Modal>
  );
}
