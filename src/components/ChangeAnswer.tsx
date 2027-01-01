import { useId, useState } from 'react';
import { hasFullAccess, withAppDefault } from '../lib/agents';
import { mayEdit } from '../lib/backend';
import { isOnce, opensFiles, taskAgain, toldAbout, whatChanged } from '../lib/do-once';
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
  const appDefault = useAppStore((s) => s.agentPermissionDefault);
  const abilities = useAppStore((s) => s.agentAbilities);
  const agent = profiles.find((one) => one.id === task?.step.config.agentProfileId);
  // What the AI may do since this page is open. Another device can change it meanwhile,
  // and then the person reads that before anything starts.
  const [told, setTold] = useState<string | null>(null);
  if (told === null && agent) setTold(toldAbout(agent, appDefault, abilities));
  if (
    !isOnce(run) ||
    listed ||
    !mayEdit() ||
    !workflow ||
    !task ||
    !agent ||
    answer.trim() === ''
  )
    return null;
  /** Gives the new run, or null when the person has to know something first. */
  const begin = async (): Promise<string | null> => {
    // The slow part comes first, so that nothing is between the check and the start.
    const again = await taskAgain(run, workflow, answer, text);
    const { profiles: all, ...may } = await useAppStore.getState().agentsNow();
    const fresh = all.find((one) => one.id === agent.id);
    if (fresh === undefined) {
      const content = `The AI '${agent.name}' is not there any more.`;
      useAppStore.getState().pushUiNotice({ content, text: content, variant: 'error' });
      return null;
    }
    const now = toldAbout(fresh, may.agentPermissionDefault, may.agentAbilities);
    if (now !== told) {
      setTold(now);
      setError(
        `${fresh.name} just changed: ${whatChanged(told ?? now, now)}. If that is right, choose Do it again with this change once more.`,
      );
      return null;
    }
    if (task.files.length > 0 && !opensFiles(fresh)) {
      setError(
        `${fresh.name} cannot open files, so this task did not start: “${task.prompt.slice(0, 200)}”`,
      );
      return null;
    }
    return again();
  };
  const start = (): void => {
    if (busy || text.trim() === '') return;
    setBusy(true);
    setError(null);
    begin()
      .then((runId) => {
        if (runId === null) return undefined;
        // Meanwhile the person can have left and typed something else here.
        setText((now) => (now === text ? undefined : now));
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
          {hasFullAccess(withAppDefault(agent, appDefault)) &&
            ' The AI works with full access to this computer.'}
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
