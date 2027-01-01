/**
 * Conditions in the words of the person who made them (v1.2.0):
 * “Result of “Only once a day” is not empty” for `node.<id>.output != ""`.
 */
import { fieldOf, replaceVariables } from './agents';
import {
  comparedValue,
  clauseOp,
  withClauseOp,
  type ClauseOp,
  type ConditionClause,
  type ConditionConfig,
} from './conditions';
import { APP_VALUES, appActionGives } from './business-apps';
import { givenFields } from './data-change';
import { keepsRecords, readsInvoices } from './file-step';
import { andList, locale, orList, shown } from './language';
import { stepMeta, reachableFrom, type Workflow, type WorkflowNode } from './workflow';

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
  // A step that keeps records in a table.
  summary: (step) => `What ${step} did, in one sentence`,
  added: (step) => `How many records ${step} added`,
  toReview: (step) => `How many entries of ${step} need a look`,
  report: (step) => `What ${step} found, in words`,
  claims: (step) => `What ${step} found, as a list`,
  // A step that reads e-invoices.
  problems: (step) => `How many things ${step} found to look at`,
  details: (step) => `What ${step} found to look at`,
};

const ownName = (step: WorkflowNode): string => stepMeta(step).label;

/** `node.a.output` as “Result of “Write the news””. Unknown names stay as they are.
 * `unnamed` says what a step without a name is called. */
export function valueName(
  workflow: Workflow,
  name: string,
  unnamed: (step: WorkflowNode) => string = ownName,
): string {
  if (name === 'run.date') return 'Date of the run';
  if (name === 'run.time') return 'Time of the run';
  if (name === 'run.weekday') return 'Weekday of the run';
  if (name === 'run.id') return 'this run';
  if (name === 'workflow.name') return 'Name of the workflow';
  const inside = fieldOf(name);
  if (inside !== null) {
    const step = workflow.nodes.find((node) => node.id === inside.step);
    return step === undefined
      ? name
      : `“${inside.field}” of “${step.label?.trim() || unnamed(step)}”`;
  }
  const [scope, id = '', ...rest] = name.split('.');
  if (scope === 'input' && rest.length === 0) {
    const input = (workflow.inputs ?? []).find((one) => one.name === id);
    return input === undefined ? name : `“${input.label?.trim() || input.name}”`;
  }
  if (scope === 'ticket' && id !== '')
    return `Ticket: ${id.replace(/[A-Z]/g, (letter) => ` ${letter.toLowerCase()}`)}`;
  const step = workflow.nodes.find((node) => node.id === id);
  const part = rest.length === 0 ? 'output' : rest.join('.');
  if (scope !== 'node' || step === undefined) return name;
  const label = `“${step.label?.trim() || unnamed(step)}”`;
  const inApp =
    step.type === 'http' && step.config.appAction !== undefined
      ? APP_VALUES.find((value) => value.name === part)
      : undefined;
  if (inApp !== undefined) return `${inApp.label}, from ${label}`;
  return STEP_PARTS[part]?.(label) ?? name;
}

/** `{{input.site}} is down` as “Your website” is down, to read and not to edit. */
export const readableText = (
  workflow: Workflow,
  text: string,
  unnamed: (step: WorkflowNode) => string = ownName,
): string =>
  replaceVariables(text, (name) => {
    const words = valueName(workflow, name, unnamed);
    if (words === name) return words;
    // What stands around it can be a name, which nothing looks into.
    const said = shown(words);
    if (words.includes('“')) return said;
    // `Result {{run.date}}.md`: brackets tell the value from the text around it.
    const isNoun = locale().startsWith('de');
    return `(${isNoun ? said : said.charAt(0).toLowerCase() + said.slice(1)})`;
  });

export interface ValueGroup {
  title: string;
  values: { value: string; label: string }[];
}

/**
 * The steps that can be done before this one. A step that nothing leads to yet
 * can still come after any other, except the ones behind it.
 */
function stepsBefore(workflow: Workflow, nodeId: string): Set<string> {
  const joined = workflow.edges.some((edge) => edge.target === nodeId);
  const behind = reachableFrom(workflow, nodeId);
  return new Set(
    workflow.nodes
      .map((node) => node.id)
      .filter((id) =>
        id === nodeId
          ? false
          : joined
            ? reachableFrom(workflow, id).has(nodeId)
            : !behind.has(id),
      ),
  );
}

/** Whether `node.a.output` is about a step that is never done before this one. */
export function comesLater(workflow: Workflow, nodeId: string, name: string): boolean {
  const [scope, id = ''] = name.split('.');
  return (
    scope === 'node' &&
    id !== nodeId &&
    workflow.nodes.some((node) => node.id === id) &&
    !stepsBefore(workflow, nodeId).has(id)
  );
}

/** What a condition can look at: results first, then what is known about a step. */
export function conditionValues(workflow: Workflow, nodeId: string): ValueGroup[] {
  const before = stepsBefore(workflow, nodeId);
  const steps = workflow.nodes.filter(
    (node) => before.has(node.id) && !['start', 'end', 'condition'].includes(node.type),
  );
  const named = (name: string): { value: string; label: string } => ({
    value: name,
    label: valueName(workflow, name),
  });
  const about = steps.flatMap((step) => [
    ...(step.type === 'agent' ? [named(`node.${step.id}.severity`)] : []),
    named(`node.${step.id}.status`),
    ...(step.type === 'command' ? [named(`node.${step.id}.exitCode`)] : []),
    ...(keepsRecords(step)
      ? ['added', 'toReview'].map((part) => named(`node.${step.id}.${part}`))
      : []),
    ...(readsInvoices(step) ? [named(`node.${step.id}.problems`)] : []),
    ...(step.type === 'http' && step.config.appAction !== undefined
      ? appActionGives(step.config.appAction).map(({ name }) =>
          named(`node.${step.id}.${name}`),
        )
      : []),
    ...((step.config.maxVisits ?? 1) > 1 ? [named(`node.${step.id}.visits`)] : []),
  ]);
  const groups = [
    {
      title: 'What a step gave',
      values: steps.flatMap((step) => [
        named(`node.${step.id}.output`),
        ...givenFields(step.config.data).map((field) =>
          named(`node.${step.id}.output.${field}`),
        ),
      ]),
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
  const words = shown(PLAIN_OPS.find((one) => one.value === op)?.label ?? op);
  const left = clause.left === '' ? '…' : shown(valueName(workflow, clause.left));
  if (op === 'isEmpty' || op === 'isNotEmpty') return `${left} ${words}`;
  const named = comparedValue(clause.right);
  if (named !== null) return `${left} ${words} ${shown(valueName(workflow, named))}`;
  // Marks around it are part of what is looked for, but nobody needs two pairs.
  const right = /^"([^"]+)"$/.exec(clause.right)?.[1] ?? clause.right;
  return `${left} ${words} ${right === '' ? '…' : `“${right}”`}`;
}

export function conditionText(workflow: Workflow, condition: ConditionConfig): string {
  const clauses = condition.clauses.map((clause) => clauseText(workflow, clause));
  return condition.logic === 'and' ? andList(clauses) : orList(clauses);
}
