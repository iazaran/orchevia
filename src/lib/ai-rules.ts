/**
 * The rules that every AI step of a workflow gets before its task (v1.3.0).
 * Twin of `ai_rules.rs`, which says who gets them and who does not;
 * `src/test/ai-rules.json` pins both.
 */
import { referencedVariables } from './agents';
import type { Workflow, WorkflowDefaults, WorkflowNode } from './workflow';

/** Characters. Every AI step gets them, each time that it asks. */
export const MOST_AI_RULES = 8000;

const HEADING = '## Rules for every AI step of this workflow';
const TASK = '## The task of this step';

type Step = Pick<WorkflowNode, 'type' | 'config'>;

/** The rules that a step gets (`ai_rules::of`). */
export function aiRulesOf(
  defaults: WorkflowDefaults | undefined,
  node: Step,
): string | undefined {
  if (node.type !== 'agent' || node.config.skipAiRules === true) return undefined;
  const rules = (defaults?.aiRules ?? '').trim();
  return rules === '' ? undefined : rules;
}

/** What an AI step is asked to do, rules and all (`ai_rules::task_of`). */
export function wholeTask(defaults: WorkflowDefaults | undefined, node: Step): string {
  const rules = aiRulesOf(defaults, node);
  const task = node.config.prompt ?? '';
  return rules === undefined ? task : `${HEADING}\n\n${rules}\n\n${TASK}\n\n${task}`;
}

/** The step with the rules in its task, for everything that reads the texts
 * that its AI gets. */
export function withItsRules<T extends Step>(
  defaults: WorkflowDefaults | undefined,
  node: T,
): T {
  return aiRulesOf(defaults, node) === undefined
    ? node
    : { ...node, config: { ...node.config, prompt: wholeTask(defaults, node) } };
}

/** The settings that hold for every step, so not the rules (`others`). */
export function withoutAiRules(defaults: WorkflowDefaults | undefined): WorkflowDefaults {
  const { aiRules: _rules, ...others } = defaults ?? {};
  void _rules;
  return others;
}

/** What is wrong with the rules of a workflow (`problems`). */
export function aiRulesProblems(
  workflow: Pick<Workflow, 'defaults' | 'inputs'>,
): string[] {
  const rules = (workflow.defaults?.aiRules ?? '').trim();
  const found: string[] = [];
  if (Array.from(rules).length > MOST_AI_RULES)
    found.push(
      `The rules for every AI step can have at most ${String(MOST_AI_RULES)} characters. Write what only one step needs into its own task.`,
    );
  for (const name of referencedVariables(rules).sort()) {
    if (/^(?:run\.(?:id|date)|workflow\.(?:name|id))$/.test(name)) continue;
    if (!name.startsWith('input.')) {
      found.push(
        `The rules for every AI step use {{${name}}}. The first step has no result of another step yet, so they can only use what the start form asks, {{run.date}} and {{workflow.name}}.`,
      );
      continue;
    }
    const input = name.slice('input.'.length);
    if (workflow.inputs?.some((one) => one.name === input) !== true)
      found.push(
        `The rules for every AI step use {{${name}}}, but the start form has no '${input}'.`,
      );
  }
  return found;
}
