import { useState } from 'react';
import { mayEdit } from '../lib/backend';
import { isOnce, timeOf } from '../lib/do-once';
import { taskOf } from '../lib/repeated-work';
import type { StoredRun, Workflow } from '../lib/workflow';
import { useAppStore } from '../store';
import { Modal } from './Modal';
import { TaskForm } from './TaskForm';

/** A task that was done once can be kept, so that nobody asks for it again. */
export function DoAgain({
  run,
  workflow,
}: {
  run: StoredRun;
  workflow: Workflow | null;
}): React.JSX.Element | null {
  const [open, setOpen] = useState(false);
  const listed = useAppStore((s) => s.workflows.some((w) => w.id === run.workflowId));
  const task = workflow && taskOf(workflow);
  if (!isOnce(run) || listed || !mayEdit() || !task) return null;
  const { prompt, files, step } = task;
  const close = (): void => setOpen(false);
  return (
    <section className="do-again" aria-labelledby="do-again-title">
      <div>
        <h3 id="do-again-title">Do you need this more often?</h3>
        <p className="field-hint">
          Then you do not have to ask again: it can start every day, when something
          happens, or when you press Run.
        </p>
      </div>
      <button type="button" className="btn btn-primary" onClick={() => setOpen(true)}>
        Let it repeat
      </button>
      {open && (
        <Modal
          label="Let a workflow do it"
          onClose={close}
          onBackdrop={close}
          maxWidth={680}
        >
          <TaskForm
            task={{
              prompt,
              files,
              changing: [],
              rhythm: null,
              folder: step.config.workingDir,
              once: { id: run.workflowId, at: timeOf(run.startedAt) },
              profileId: step.config.agentProfileId,
            }}
            backLabel="Not now"
            onBack={close}
            onClose={close}
          />
        </Modal>
      )}
    </section>
  );
}
