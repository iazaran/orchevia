import { useId, useState } from 'react';
import { mayEdit } from '../lib/backend';
import { doTaskAgain, isOnce } from '../lib/do-once';
import { errorMessage } from '../lib/errors';
import { MAX_FEEDBACK_CHARS } from '../lib/feedback';
import { showStarted } from '../lib/go-on';
import { isLongAnswer, taskOf } from '../lib/repeated-work';
import { useTypedDraft } from '../lib/typed-drafts';
import type { StoredRun, Workflow } from '../lib/workflow';
import { useAppStore } from '../store';
import { Notice } from './Notice';

/** An answer is often almost right: say what should be different below a task
 * that was done once, and the same AI does it again. */
export function ChangeAnswer({
  run,
  workflow,
  answer,
}: {
  run: StoredRun;
  workflow: Workflow | null;
  answer: string;
}): React.JSX.Element | null {
  const id = useId();
  const [kept, setText] = useTypedDraft<string>(`change/${run.id}`);
  const text = kept ?? '';
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const listed = useAppStore((s) => s.workflows.some((w) => w.id === run.workflowId));
  const profiles = useAppStore((s) => s.profiles);
  const task = workflow && taskOf(workflow);
  const agent = profiles.find((one) => one.id === task?.step.config.agentProfileId);
  if (!isOnce(run) || listed || !mayEdit() || !workflow || !agent || answer.trim() === '')
    return null;
  const start = (): void => {
    if (busy || text.trim() === '') return;
    setBusy(true);
    setError(null);
    doTaskAgain(run, workflow, answer, text)
      .then((runId) => {
        setText(undefined);
        return showStarted(runId);
      })
      .catch((err: unknown) => setError(errorMessage(err)))
      .finally(() => setBusy(false));
  };
  return (
    <form
      className="change-answer"
      onSubmit={(event) => {
        event.preventDefault();
        start();
      }}
    >
      <label htmlFor={`${id}-text`}>What should be different?</label>
      <textarea
        id={`${id}-text`}
        className="textarea"
        rows={2}
        maxLength={MAX_FEEDBACK_CHARS}
        placeholder="e.g. Shorter, and in French."
        value={text}
        readOnly={busy}
        aria-describedby={`${id}-gets`}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            start();
          }
        }}
      />
      <div className="change-answer-start">
        <button
          type="submit"
          className="btn btn-primary"
          disabled={busy || text.trim() === ''}
        >
          {busy ? 'Starting…' : 'Do it again with this change'}
        </button>
        <p id={`${id}-gets`} className="field-hint">
          {isLongAnswer(answer)
            ? `${agent.name} gets your task, the beginning of this long answer and your words.`
            : `${agent.name} gets your task, this answer and your words.`}{' '}
          This answer stays here.
        </p>
      </div>
      {error !== null && (
        <Notice inline variant="error">
          {error}
        </Notice>
      )}
    </form>
  );
}
