/**
 * Conditions in the words of the person who made them (v1.2.0):
 * “Result of “Only once a day” is not empty” for `node.<id>.output != ""`.
 */
import {
  clauseOp,
  withClauseOp,
  type ClauseOp,
  type ConditionClause,
  type ConditionConfig,
} from './conditions';
import { NODE_KIND_META, type Workflow } from './workflow';

/** What a clause asks. An empty text on the right has words of its own. */
export type PlainOp = ClauseOp | 'isEmpty' | 'isNotEmpty';

export const PLAIN_OPS: { value: PlainOp; label: string }[] = [
  { value: 'contains', label: 'has the text' },
  { value: 'notContains', label: 'does not have the text' },
  { value: 'isEmpty', label: 'is empty' },
  { value: 'isNotEmpty', label: 'is not empty' },
  { value: 'equals', label: 'is exactly' },
  { value: 'notEquals', label: 'is not' },
  { value: 'greater', label: 'is more than' },
  { value: 'greaterOrEqual', label: 'is at least' },
  { value: 'less', label: 'is less than' },
  { value: 'lessOrEqual', label: 'is at most' },
  { value: 'verdictIs', label: 'answers with' },
];

/** The words that a strict answer is made of. Anything else fails the step. */
export const VERDICTS = [
  { value: 'PASS', label: 'PASS: everything is right' },
  { value: 'FAIL', label: 'FAIL: something is wrong' },
];

export function plainOp(
  clause: Pick<ConditionClause, 'op' | 'right' | 'strict'>,
): PlainOp {
  const op = clauseOp(clause);
  if (clause.right !== '') return op;
  if (op === 'equals') return 'isEmpty';
  return op === 'notEquals' ? 'isNotEmpty' : op;
}

export function withPlainOp(clause: ConditionClause, op: PlainOp): ConditionClause {
  if (op === 'isEmpty' || op === 'isNotEmpty')
    return {
      left: clause.left,
      op: op === 'isEmpty' ? 'equals' : 'notEquals',
      right: '',
    };
  return withClauseOp(clause, op);
}

const STEP_PARTS: Record<string, (step: string) => string> = {
  output: (step) => `Result of ${step}`,
  status: (step) => `How ${step} ended`,
  severity: (step) => `Worst problem that ${step} found`,
  exitCode: (step) => `Exit code of ${step}`,
  visits: (step) => `How often ${step} ran`,
};

/** `node.a.output` as “Result of “Write the news””. Unknown names stay as they are. */
export function valueName(workflow: Workflow, name: string): string {
  if (name === 'run.date') return 'Date of the run';
  if (name === 'run.id') return 'this run';
  if (name === 'workflow.name') return 'Name of the workflow';
  const [scope, id = '', ...rest] = name.split('.');
  if (scope === 'input' && rest.length === 0) {
    const input = (workflow.inputs ?? []).find((one) => one.name === id);
    return input === undefined ? name : `“${input.label?.trim() || input.name}”`;
  }
  if (scope === 'ticket' && id !== '')
    return `Ticket: ${id.replace(/[A-Z]/g, (letter) => ` ${letter.toLowerCase()}`)}`;
  const step = workflow.nodes.find((node) => node.id === id);
  const words = STEP_PARTS[rest.length === 0 ? 'output' : rest.join('.')];
  if (scope !== 'node' || step === undefined || words === undefined) return name;
  return words(`“${step.label?.trim() || NODE_KIND_META[step.type].label}”`);
}

/** `{{input.site}} is down` as “Your website” is down, to read and not to edit. */
export const readableText = (workflow: Workflow, text: string): string =>
  text.replace(/\{\{\s*([\w.-]+)\s*\}\}/g, (_, name: string) =>
    valueName(workflow, name),
  );

export interface ValueGroup {
  title: string;
  values: { value: string; label: string }[];
}

/** What a condition can look at: results first, then what is known about a step. */
export function conditionValues(workflow: Workflow, nodeId: string): ValueGroup[] {
  const steps = workflow.nodes.filter(
    (node) => node.id !== nodeId && !['start', 'end', 'condition'].includes(node.type),
  );
  const named = (name: string): { value: string; label: string } => ({
    value: name,
    label: valueName(workflow, name),
  });
  const about = steps.flatMap((step) => [
    ...(step.type === 'agent' ? [named(`node.${step.id}.severity`)] : []),
    named(`node.${step.id}.status`),
    ...(step.type === 'command' ? [named(`node.${step.id}.exitCode`)] : []),
    ...((step.config.maxVisits ?? 1) > 1 ? [named(`node.${step.id}.visits`)] : []),
  ]);
  const groups = [
    {
      title: 'What a step gave',
      values: steps.map((step) => named(`node.${step.id}.output`)),
    },
    {
      title: 'What was asked at the start',
      values: (workflow.inputs ?? []).map((input) => named(`input.${input.name}`)),
    },
    { title: 'More about a step', values: about },
    {
      title: 'The ticket',
      values: steps.some((step) => step.type === 'ticket')
        ? [named('ticket.status'), named('ticket.title')]
        : [],
    },
  ];
  return groups.filter((group) => group.values.length > 0);
}

/** What usually stands on the right, to choose from. */
export function usualAnswers(name: string): string[] {
  if (/^node\..+\.severity$/.test(name)) return ['P0', 'P1', 'P2', 'P3'];
  if (/^node\..+\.status$/.test(name))
    return ['succeeded', 'failed', 'approved', 'rejected', 'skipped'];
  return [];
}

/** One line for a clause, such as “Result of “Look” has the text “sold out””. */
export function clauseText(workflow: Workflow, clause: ConditionClause): string {
  const op = plainOp(clause);
  const words = PLAIN_OPS.find((one) => one.value === op)?.label ?? op;
  const left = clause.left === '' ? '…' : valueName(workflow, clause.left);
  if (op === 'isEmpty' || op === 'isNotEmpty') return `${left} ${words}`;
  return `${left} ${words} ${clause.right === '' ? '…' : `“${clause.right}”`}`;
}

export function conditionText(workflow: Workflow, condition: ConditionConfig): string {
  return condition.clauses
    .map((clause) => clauseText(workflow, clause))
    .join(condition.logic === 'and' ? ' and ' : ' or ');
}
