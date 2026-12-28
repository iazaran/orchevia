/**
 * The connections of a draft (v1.3.0). The AI never knows them, so the person
 * chooses each one before the draft is used: once for all steps of an app.
 */
import {
  appFamily,
  knownAction,
  type AppConnection,
  type AppDeed,
  type BusinessApp,
} from './business-apps';
import type { Workflow, WorkflowNode } from './workflow';

export interface DraftApp {
  app: BusinessApp;
  /** The new steps that work with it, in the order of the draft. */
  steps: WorkflowNode[];
  /** What they do there, each once. */
  deeds: AppDeed[];
}

/** The apps of the new steps. A step that is there already keeps what it has. */
export function appsOfDraft(draft: Workflow, base: Workflow | null): DraftApp[] {
  const found: DraftApp[] = [];
  for (const step of draft.nodes) {
    const known =
      step.config.appAction === undefined ? null : knownAction(step.config.appAction);
    if (known === null || base?.nodes.some(({ id }) => id === step.id) === true) continue;
    const { app, deed } = known;
    const same = found.find((one) => one.app.id === app.id);
    if (same === undefined) found.push({ app, steps: [step], deeds: [deed] });
    else {
      same.steps.push(step);
      if (!same.deeds.includes(deed)) same.deeds.push(deed);
    }
  }
  return found;
}

/** What the person chose for an app, else the only connection there is. */
export function draftConnection(
  app: BusinessApp,
  connections: readonly AppConnection[],
  chosen: ReadonlyMap<string, string>,
): string {
  const own = connections.filter((one) => one.app === appFamily(app));
  return chosen.get(app.id) ?? (own.length === 1 ? (own[0]?.name ?? '') : '');
}

/** The draft with the connections of its new steps. */
export function withConnections(
  draft: Workflow,
  base: Workflow | null,
  connections: readonly AppConnection[],
  chosen: ReadonlyMap<string, string>,
): Workflow {
  const accounts = new Map(
    appsOfDraft(draft, base).flatMap(({ app, steps }) => {
      const account = draftConnection(app, connections, chosen);
      return account === '' ? [] : steps.map(({ id }) => [id, account] as const);
    }),
  );
  if (accounts.size === 0) return draft;
  return {
    ...draft,
    nodes: draft.nodes.map((node) => {
      const account = accounts.get(node.id);
      const action = node.config.appAction;
      return account === undefined || action === undefined
        ? node
        : { ...node, config: { ...node.config, appAction: { ...action, account } } };
    }),
  };
}
