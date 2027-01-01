/**
 * What the fields of a step can use from earlier steps, and sample values so
 * that an editor shows a real result before anything runs.
 */

import { getBackend } from './backend';
import { runMoment } from './dashboard';
import { appActionGives, appResult, appVars, knownAction } from './business-apps';
import { givenFields, resultFields } from './data-change';
import { factParts } from './fact-check';
import { readsInvoices, valuesOf, waitsForReview } from './file-step';
import { shown } from './language';
import {
  checksFacts,
  stepMeta,
  reachableFrom,
  type Workflow,
  type WorkflowInput,
  type WorkflowNode,
} from './workflow';

const at = (workflowId: string, nodeId: string): string => `${workflowId}\n${nodeId}`;
/** The fields of the last result that an editor read, for each step. */
const seenFields = new Map<string, string[]>();
const MOST_FIELDS = 12;

/** What an app gives by name. A list has these only when it found one thing. */
function appValues(node: WorkflowNode): { name: string; label: string }[] {
  const action = node.config.appAction;
  if (node.type !== 'http' || action === undefined) return [];
  const list = knownAction(action)?.deed.list !== undefined;
  return appActionGives(action).map(({ name, label }) => ({
    name,
    label: list && !['count', 'text'].includes(name) ? `${label}, when it is one` : label,
  }));
}

const labelOf = (input: WorkflowInput): string => input.label?.trim() || input.name;

/** What the values of a step can use, with a name people know. */
export function stepValues(
  workflow: Workflow,
  nodeId: string,
): { value: string; label: string }[] {
  return [
    ...(workflow.inputs ?? []).map((input) => ({
      value: `{{input.${input.name}}}`,
      label: `Input: ${labelOf(input)}`,
    })),
    { value: '{{run.date}}', label: 'Date of the run' },
    { value: '{{run.time}}', label: 'Time of the run' },
    { value: '{{run.weekday}}', label: 'Weekday of the run' },
    { value: '{{workflow.name}}', label: 'Name of the workflow' },
    ...workflow.nodes
      .filter((n) => n.id !== nodeId && !['start', 'end', 'condition'].includes(n.type))
      .flatMap((n) => {
        const stepName = n.label?.trim() || shown(stepMeta(n).label);
        return [
          { value: `{{node.${n.id}.output}}`, label: `Result: ${stepName}` },
          ...[
            ...new Set([
              ...givenFields(n.config.data),
              ...(seenFields.get(at(workflow.id, n.id)) ?? []),
            ]),
          ].map((field) => ({
            value: `{{node.${n.id}.output.${field}}}`,
            label: `“${field}” of: ${stepName}`,
          })),
          ...(valuesOf(n).includes('summary')
            ? [
                {
                  value: `{{node.${n.id}.summary}}`,
                  label: `In one sentence: ${stepName}`,
                },
              ]
            : []),
          ...(readsInvoices(n)
            ? [
                {
                  value: `{{node.${n.id}.details}}`,
                  label: `What to look at: ${stepName}`,
                },
              ]
            : []),
          ...(waitsForReview(n)
            ? [
                {
                  value: `{{node.${n.id}.conversations}}`,
                  label: `The open conversations: ${stepName}`,
                },
                {
                  value: `{{node.${n.id}.open}}`,
                  label: `How many conversations are open: ${stepName}`,
                },
                {
                  value: `{{node.${n.id}.decision}}`,
                  label: `What the reviewers decided: ${stepName}`,
                },
              ]
            : []),
          ...(checksFacts(n)
            ? [{ value: `{{node.${n.id}.report}}`, label: `What it found: ${stepName}` }]
            : []),
          ...appValues(n).map((one) => ({
            value: `{{node.${n.id}.${one.name}}}`,
            label: `${one.label}: ${stepName}`,
          })),
        ];
      }),
  ];
}

/** The steps that a run has done, or can have done, when it comes to this one:
 * those that lead to it, also around a loop. While nothing leads to it yet,
 * all but those behind it. */
function stepsBefore(workflow: Workflow, nodeId: string): Set<string> {
  const before = new Set(
    workflow.nodes
      .filter(({ id }) => id !== nodeId && reachableFrom(workflow, id).has(nodeId))
      .map(({ id }) => id),
  );
  if (before.size > 0) return before;
  const behind = reachableFrom(workflow, nodeId);
  return new Set(workflow.nodes.map(({ id }) => id).filter((id) => !behind.has(id)));
}

/** What an editor offers for a step: nothing that is only there later. What the
 * `text` uses already keeps its name. */
export function valuesBefore(
  workflow: Workflow,
  nodeId: string,
  text = '',
): ReturnType<typeof stepValues> {
  const before = stepsBefore(workflow, nodeId);
  const inText = new Set(namesIn(text));
  return stepValues(workflow, nodeId).filter(({ value }) => {
    const step = /^\{\{node\.([^.}]+)\./.exec(value)?.[1];
    return step === undefined || before.has(step) || inText.has(value);
  });
}

const namesIn = (text: string): string[] =>
  [...text.matchAll(/\{\{\s*([^{}]+?)\s*\}\}/g)].map(([, name]) => `{{${name ?? ''}}}`);

/** The values that a text uses, in its order and each once. */
export function usedValues<T extends { value: string }>(
  text: string,
  values: readonly T[],
): T[] {
  return [...new Set(namesIn(text))].flatMap((name) => {
    const found = values.find(({ value }) => value === name);
    return found === undefined ? [] : [found];
  });
}

/** Answers of **Try it**, until the app closes. They are never saved. */
const tried = new Map<string, { text: string; values: Record<string, unknown> }>();
const listeners = new Set<() => void>();

export function rememberTry(
  workflowId: string,
  nodeId: string,
  text: string,
  /** What an app gave by name. */
  values: Record<string, unknown> = {},
): void {
  tried.set(at(workflowId, nodeId), { text, values });
  for (const listener of listeners) listener();
}

export function onTry(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Values of the newest run of this workflow, its input defaults and what
 * **Try it** brought back. The last one wins.
 */
export async function sampleValues(workflow: Workflow): Promise<Record<string, string>> {
  const vars: Record<string, string> = {
    'workflow.id': workflow.id,
    'workflow.name': workflow.name,
    'run.id': 'sample',
    ...runMoment(Date.now()),
  };
  for (const input of workflow.inputs ?? [])
    vars[`input.${input.name}`] = input.default ?? '';
  // Only of the last result: an earlier one can have had other fields.
  const last = new Map<string, string>();
  const backend = getBackend();
  try {
    const run = (await backend.listRuns(200)).find(
      (item) =>
        item.workflowId === workflow.id && item.execution?.options.dryRun !== true,
    );
    if (run) {
      for (const [name, value] of Object.entries(run.inputs ?? {}))
        vars[`input.${name}`] = value;
      for (const row of await backend.getRunResults(run.id))
        if (row.status === 'succeeded' || row.status === 'approved') {
          vars[`node.${row.nodeId}`] = row.stdout;
          vars[`node.${row.nodeId}.output`] = row.stdout;
          vars[`node.${row.nodeId}.status`] = row.status;
          last.set(row.nodeId, row.stdout);
          for (const [part, text] of factParts(row.structuredJson))
            vars[`node.${row.nodeId}.${part}`] = text;
          const inApp = appResult(row.structuredJson);
          if (inApp !== null) Object.assign(vars, appVars(row.nodeId, inApp.values));
        }
    }
  } catch {
    // Without a readable run the editor still works with what was tried.
  }
  for (const node of workflow.nodes) {
    const known = tried.get(at(workflow.id, node.id));
    if (known === undefined) continue;
    const { text, values } = known;
    // What an earlier run found is no result of this try.
    if (node.config.appAction !== undefined)
      for (const { name } of appActionGives(node.config.appAction))
        Reflect.deleteProperty(vars, `node.${node.id}.${name}`);
    Object.assign(vars, appVars(node.id, values));
    vars[`node.${node.id}`] = text;
    vars[`node.${node.id}.output`] = text;
    vars[`node.${node.id}.status`] = 'succeeded';
    last.set(node.id, text);
  }
  for (const [id, text] of last) {
    const fields = resultFields(text);
    for (const [field, value] of fields) vars[`node.${id}.output.${field}`] = value;
    seenFields.set(at(workflow.id, id), [...fields.keys()].slice(0, MOST_FIELDS));
  }
  return vars;
}
