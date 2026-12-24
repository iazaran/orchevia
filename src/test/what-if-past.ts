/** The invented runs of `what-if.json` as the browser copy stores them. */
import { createDefaultProfile } from '../lib/agents';
import type { StoredNodeResult, StoredRun, Workflow } from '../lib/workflow';
import shared from './what-if.json';

export interface PastRun {
  workflow: string;
  id: string;
  status: StoredRun['status'];
  startedAt: string;
  /** The step, how it ended, from when to when, and what it says of itself. */
  rows: [string, string, number, number, Record<string, unknown>][];
  execution?: StoredRun['execution'];
  /** The version of the workflow that it used, when that was another one. */
  definition?: string;
}

export const pastWorkflows = shared.workflows as unknown as Record<string, Workflow>;
export const pastRuns = shared.runs as unknown as PastRun[];

export function storedPast(later = 0): {
  runs: StoredRun[];
  results: [string, StoredNodeResult[]][];
  runWorkflows: [string, Workflow][];
} {
  const time = ({ startedAt }: PastRun, ms: number): string =>
    new Date(Date.parse(startedAt) + later + ms).toISOString();
  let number = 0;
  return {
    runs: pastRuns.map((run) => ({
      id: run.id,
      workflowId: run.workflow,
      status: run.status,
      startedAt: time(run, 0),
      finishedAt: time(run, Math.max(...run.rows.map((row) => row[3]))),
      inputs: {},
      ...(run.execution && { execution: run.execution }),
    })),
    results: pastRuns.map((run) => [
      run.id,
      run.rows.map(([nodeId, status, from, to, about]) => ({
        id: ++number,
        runId: run.id,
        nodeId,
        status,
        stdout: '',
        stderr: '',
        startedAt: time(run, from),
        finishedAt: time(run, to),
        durationMs: to - from,
        structuredJson: JSON.stringify(about),
      })),
    ]),
    runWorkflows: pastRuns.map((run) => [
      run.id,
      { ...pastWorkflows[run.definition ?? run.workflow], id: run.workflow } as Workflow,
    ]),
  };
}

/** Puts them into the browser copy as if they ended yesterday, all or some of them. */
export function rememberPast(names = ['main', 'child', 'new', 'checked']): void {
  const later = Date.now() - Date.parse(shared.now);
  const createdAt = new Date(0).toISOString();
  const { runs, results, runWorkflows } = storedPast(later);
  const kept = new Set(
    runs.filter((run) => names.includes(run.workflowId)).map((run) => run.id),
  );
  const profile = createDefaultProfile('claude');
  localStorage.setItem(
    'orchevia.mock-backend.v1',
    JSON.stringify({
      runs: runs.filter((run) => kept.has(run.id)),
      results: results.filter(([id]) => kept.has(id)),
      runWorkflows: runWorkflows.filter(([id]) => kept.has(id)),
      workflows: names.map((id) => ({
        id,
        name: pastWorkflows[id]?.name,
        definition: pastWorkflows[id],
        createdAt,
        updatedAt: createdAt,
      })),
      profiles: [
        { ...profile, id: 'big', name: 'Careful AI' },
        { ...profile, id: 'small', name: 'Quick AI' },
      ],
    }),
  );
}
