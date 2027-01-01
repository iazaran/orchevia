/**
 * What a watcher hands to its workflow, and whether the workflow reads it. A
 * person who picks "A new mail" should not have to know names of inputs.
 */
import { workflowConsumesInput, type WatcherKind } from './scheduler';
import type { Workflow, WorkflowInput } from './workflow';

interface Arrival {
  name: string;
  /** What it is, for the input and for the text in the step. */
  label: string;
}

const ARRIVALS: Partial<Record<WatcherKind, readonly Arrival[]>> = {
  folderChanged: [{ name: 'filePath', label: 'File' }],
  newEntry: [
    { name: 'entryTitle', label: 'Title' },
    { name: 'entryUrl', label: 'Address' },
    { name: 'entryText', label: 'Text' },
  ],
  pageChanged: [
    { name: 'pageUrl', label: 'Page' },
    { name: 'pageChanges', label: 'New text' },
  ],
  newMail: [
    { name: 'mailFrom', label: 'From' },
    { name: 'mailSubject', label: 'Subject' },
    { name: 'mailText', label: 'Mail' },
    { name: 'mailFiles', label: 'Attached files' },
  ],
  newMessage: [
    { name: 'chatFrom', label: 'From' },
    { name: 'chatHistory', label: 'Written before' },
    { name: 'chatText', label: 'New message' },
  ],
  workflowFailed: [
    { name: 'endedWorkflow', label: 'Workflow' },
    { name: 'endedResult', label: 'What went wrong' },
  ],
  workflowFinished: [
    { name: 'endedWorkflow', label: 'Workflow' },
    { name: 'endedResult', label: 'Result' },
  ],
};

/** Other names under which a workflow can read the same. */
const ALSO: Partial<Record<WatcherKind, readonly string[]>> = {
  folderChanged: ['filePaths', 'fileNames'],
  newEntry: ['entries', 'entryList'],
  newMail: ['mailId', 'mailThread', 'mailAccount'],
  newMessage: ['chatId', 'chatApp', 'chatFiles', 'chatLastAnswer'],
  workflowFailed: ['endedRunId'],
  workflowFinished: ['endedRunId'],
};

export const arrivals = (kind: WatcherKind): readonly Arrival[] => ARRIVALS[kind] ?? [];

/** Everything that such a start fills in, so nobody is asked for it. */
export const brought = (kind: WatcherKind): readonly string[] => [
  ...arrivals(kind).map(({ name }) => name),
  ...(ALSO[kind] ?? []),
];

/** An id of Orchevia itself, which only a start with a mail or a message can
 * fill in. */
export const isOwnId = ({ name, required }: WorkflowInput): boolean =>
  required !== true &&
  [...(ALSO.newMail ?? []), 'chatId', 'chatApp', 'chatLastAnswer'].includes(name);

/** Whether a step reads anything of what arrives. */
export function usesArrival(workflow: Workflow, kind: WatcherKind): boolean {
  const names = brought(kind);
  return (
    names.length === 0 || names.some((name) => workflowConsumesInput(workflow, name))
  );
}

/** The first AI step after the start, which can be told what arrived. */
export function firstAgentStep(
  workflow: Workflow,
): { id: string; label: string } | undefined {
  const next = workflow.nodes.filter((node) => node.type === 'start').map((n) => n.id);
  const seen = new Set<string>();
  for (let id = next.shift(); id !== undefined; id = next.shift()) {
    if (seen.has(id)) continue;
    seen.add(id);
    const node = workflow.nodes.find((one) => one.id === id);
    if (node?.type === 'agent') return { id, label: node.label ?? 'AI step' };
    for (const edge of workflow.edges) if (edge.source === id) next.push(edge.target);
  }
  return undefined;
}

/** The workflow with what arrives as inputs, so that every step can pick it. */
export function withArrivalInputs(workflow: Workflow, kind: WatcherKind): Workflow {
  const known = new Set((workflow.inputs ?? []).map((input) => input.name));
  const added: WorkflowInput[] = arrivals(kind)
    .filter(({ name }) => !known.has(name))
    .map(({ name, label }) => ({ name, label }));
  return added.length === 0
    ? workflow
    : { ...workflow, inputs: [...(workflow.inputs ?? []), ...added] };
}

/** The workflow with what arrives at the end of the task of this step. Null
 * when it has no such AI step (any more). */
export function withArrival(
  workflow: Workflow,
  kind: WatcherKind,
  stepId: string,
): Workflow | null {
  const step = workflow.nodes.find(({ id, type }) => id === stepId && type === 'agent');
  const all = arrivals(kind);
  if (step === undefined || all.length === 0) return null;
  const text = all.map(({ name, label }) => `${label}: {{input.${name}}}`).join('\n');
  return {
    ...withArrivalInputs(workflow, kind),
    nodes: workflow.nodes.map((node) =>
      node.id === step.id
        ? {
            ...node,
            config: {
              ...node.config,
              prompt: [(node.config.prompt ?? '').trimEnd(), text]
                .filter((part) => part !== '')
                .join('\n\n'),
            },
          }
        : node,
    ),
  };
}
