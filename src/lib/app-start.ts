/**
 * From an action of an app that somebody found to a workflow with it: Start,
 * that action, a message with its result, End. It is an ordinary workflow that
 * opens in the editor. It runs, connects and sends nothing by itself, and it
 * needs no AI (v1.3.0).
 */
import { useAppStore } from '../store';
import { insertStep, isAfterFailure, stepPlaces } from './add-step';
import { appStep, choiceTitle, type AppChoice } from './app-choices';
import { getBackend, mayEdit } from './backend';
import type { AppConnection } from './business-apps';
import { errorMessage } from './errors';
import { tellLeftOut } from './save-step';
import { materialAt, STEP_CHOICES, stepOf } from './step-choices';
import { uniqueName } from './unique-name';
import { createEmptyWorkflow, type Workflow } from './workflow';
import { stepInYourWords } from './your-words';

/** The workflow, and the step in it that the person looks at first. */
export function workflowWithAction(
  choice: AppChoice,
  connections: readonly AppConnection[],
  name = choiceTitle(choice),
): { workflow: Workflow; stepId: string } {
  const empty = createEmptyWorkflow(name);
  const at = { x: 80, y: 80 };
  const { workflow, id } = insertStep(
    empty,
    stepInYourWords(appStep(choice, connections)),
    stepPlaces(empty)[0] ?? null,
    at,
  );
  const next =
    stepPlaces(workflow).find((place) => place.after === id && !isAfterFailure(place)) ??
    null;
  const tell = STEP_CHOICES.find((one) => one.id === 'tell');
  if (tell === undefined) return { workflow, stepId: id };
  const message = stepInYourWords(stepOf(tell, materialAt(workflow, next), null));
  // Nobody chose who gets it. Without this, it goes to every service and
  // browser that is switched on, also to a chat with others in it.
  message.config = { ...message.config, sendTo: 'inbox' };
  return { workflow: insertStep(workflow, message, next, at).workflow, stepId: id };
}

/** Two quick clicks make one workflow. */
let isMaking = false;

/** Saves it and opens it at the action. */
export async function startWithAction(choice: AppChoice): Promise<void> {
  if (isMaking || !mayEdit()) return;
  isMaking = true;
  try {
    // An older computer has none.
    const connections = await getBackend()
      .listAppConnections()
      .catch(() => []);
    const names = useAppStore.getState().workflows.map((workflow) => workflow.name);
    const { workflow, stepId } = workflowWithAction(
      choice,
      connections,
      uniqueName(choiceTitle(choice), names),
    );
    const stored = await getBackend().saveWorkflow(workflow);
    tellLeftOut(workflow, stored);
    const store = useAppStore.getState();
    await store.refreshWorkflows();
    store.selectWorkflow(stored.id);
    store.selectNode(stepId);
    store.setView('workflows');
  } catch (err) {
    useAppStore.getState().pushUiNotice({ content: errorMessage(err), variant: 'error' });
  } finally {
    isMaking = false;
  }
}
