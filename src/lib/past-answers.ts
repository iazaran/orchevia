/** What an AI step was given in past runs, and what it answered. */
import { getBackend, pairedBrowser, type Backend } from './backend';
import { fieldOf, referencedVariables } from './agents';
import { resultFields } from './data-change';
import { findRule, testedBy, type LessAi, type PastAnswer } from './less-ai';
import { isPractice, isPrivate } from './run-controls';
import type { StoredNodeResult, StoredRun, Workflow } from './workflow';

/** The runs to look at. A paired browser asks the computer for each one. */
const MAX_RUNS = 40;
const MAX_RUNS_PAIRED = 15;

function reportedCost(structuredJson: string | undefined): number | undefined {
  if (structuredJson === undefined) return undefined;
  try {
    const { agentUsage } = JSON.parse(structuredJson) as {
      agentUsage?: { reported_cost_usd?: unknown };
    };
    const cost = agentUsage?.reported_cost_usd;
    return typeof cost === 'number' && cost >= 0 ? cost : undefined;
  } catch {
    return undefined;
  }
}

/** The answers of one step in a run, with the values that it had then. */
export function answersIn(
  run: StoredRun,
  results: readonly StoredNodeResult[],
  stepId: string,
  prompt: string,
): PastAnswer[] {
  const names = referencedVariables(prompt);
  const last = new Map<string, string>();
  const valueOf = (name: string): string | undefined => {
    if (name.startsWith('input.')) return run.inputs?.[name.slice('input.'.length)];
    if (!name.startsWith('node.')) return undefined;
    const field = fieldOf(name);
    if (field !== null) return resultFields(last.get(field.step) ?? '').get(field.field);
    return last.get(name.slice('node.'.length).replace(/\.output$/, ''));
  };
  const found: PastAnswer[] = [];
  for (const one of [...results].sort((a, b) => a.id - b.id)) {
    if (one.status !== 'succeeded') continue;
    if (one.nodeId === stepId) {
      const vars: Record<string, string> = {};
      for (const name of names) {
        const value = valueOf(name);
        if (value !== undefined) vars[name] = value;
      }
      const costUsd = reportedCost(one.structuredJson);
      found.push({
        runId: run.id,
        at: one.finishedAt ?? one.startedAt,
        vars,
        answer: one.stdout,
        durationMs:
          one.durationMs ??
          Math.max(0, Date.parse(one.finishedAt ?? '') - Date.parse(one.startedAt) || 0),
        ...(costUsd !== undefined && { costUsd }),
      });
    }
    last.set(one.nodeId, one.stdout);
  }
  return found;
}

/** The answers of a step in runs that had the same task as now. */
export async function pastAnswers(
  workflow: Workflow,
  stepId: string,
  backend: Backend = getBackend(),
): Promise<PastAnswer[]> {
  const prompt = workflow.nodes.find((node) => node.id === stepId)?.config.prompt ?? '';
  if (referencedVariables(prompt).length === 0) return [];
  const runs = await backend.searchRuns({
    text: '',
    status: 'succeeded',
    workflowId: workflow.id,
    limit: pairedBrowser() === null ? MAX_RUNS : MAX_RUNS_PAIRED,
  });
  const apart = new Set(
    (await backend.listExamples(workflow.id))
      .filter((one) => one.apart === true)
      .map((one) => one.runId),
  );
  const found = await Promise.all(
    runs
      .filter((run) => !isPractice(run) && !isPrivate(run))
      .map(async (run) => {
        const then = await backend.getRunWorkflow(run.id);
        const step = then?.nodes.find((node) => node.id === stepId);
        // Another task had other answers.
        if (step?.type !== 'agent' || step.config.prompt !== prompt) return [];
        const answers = answersIn(
          run,
          await backend.getRunResults(run.id),
          stepId,
          prompt,
        );
        return apart.has(run.id)
          ? answers.map((one) => ({ ...one, apart: true }))
          : answers;
      }),
  );
  return found.flat();
}

/** Whether a fixed rule does what an AI step did, and what it was given. */
export async function lessAi(
  workflow: Workflow,
  stepId: string,
): Promise<{ past: PastAnswer[]; found: LessAi }> {
  const node = workflow.nodes.find(({ id }) => id === stepId);
  const tested = testedBy(node);
  if (tested !== null) return { past: [], found: tested };
  const past = await pastAnswers(workflow, stepId);
  return { past, found: findRule(node?.config.prompt ?? '', past) };
}
