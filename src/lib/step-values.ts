/**
 * What the fields of a step can use from earlier steps, and sample values so
 * that an editor shows a real result before anything runs.
 */

import { getBackend } from './backend';
import { localDay } from './dashboard';
import { factParts } from './fact-check';
import { keepsRecords } from './file-step';
import { checksFacts, NODE_KIND_META, type Workflow } from './workflow';

/** What the values of a step can use, with a name people know. */
export function stepValues(
  workflow: Workflow,
  nodeId: string,
): { value: string; label: string }[] {
  return [
    ...(workflow.inputs ?? []).map((input) => ({
      value: `{{input.${input.name}}}`,
      label: `Input: ${input.label?.trim() || input.name}`,
    })),
    { value: '{{run.date}}', label: 'Date of the run' },
    ...workflow.nodes
      .filter((n) => n.id !== nodeId && !['start', 'end', 'condition'].includes(n.type))
      .flatMap((n) => {
        const name = n.label?.trim() || NODE_KIND_META[n.type].label;
        return [
          { value: `{{node.${n.id}.output}}`, label: `Result: ${name}` },
          ...(keepsRecords(n)
            ? [{ value: `{{node.${n.id}.summary}}`, label: `In one sentence: ${name}` }]
            : []),
          ...(checksFacts(n)
            ? [{ value: `{{node.${n.id}.report}}`, label: `What it found: ${name}` }]
            : []),
        ];
      }),
  ];
}

/** Answers of **Try it**, until the app closes. They are never saved. */
const tried = new Map<string, string>();
const listeners = new Set<() => void>();
const at = (workflowId: string, nodeId: string): string => `${workflowId}\n${nodeId}`;

export function rememberTry(workflowId: string, nodeId: string, text: string): void {
  tried.set(at(workflowId, nodeId), text);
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
    'run.date': localDay(Date.now()),
  };
  for (const input of workflow.inputs ?? [])
    vars[`input.${input.name}`] = input.default ?? '';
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
          for (const [part, text] of factParts(row.structuredJson))
            vars[`node.${row.nodeId}.${part}`] = text;
        }
    }
  } catch {
    // Without a readable run the editor still works with what was tried.
  }
  for (const node of workflow.nodes) {
    const text = tried.get(at(workflow.id, node.id));
    if (text === undefined) continue;
    vars[`node.${node.id}`] = text;
    vars[`node.${node.id}.output`] = text;
    vars[`node.${node.id}.status`] = 'succeeded';
  }
  return vars;
}
