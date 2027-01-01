/**
 * A workflow belongs to the person as soon as it exists, so its texts are kept
 * as they are from then on. What Orchevia writes into a new one, such as the
 * names of its steps, is therefore written in the language of the person.
 * `your_words.rs` does the same for the workflows that the core makes.
 */
import { namedValue } from './conditions';
import type { DataOp } from './data-change';
import { shown, shownWhole } from './language';
import type { Workflow, WorkflowInput, WorkflowNode } from './workflow';

type Config = WorkflowNode['config'];

/**
 * Whether people read words in a text of a step, such as
 * `Late: {{node.count.output}}` (`words_in`). `NOTHING` is for a condition.
 */
export const hasWords = (text: string): boolean =>
  /\p{L}{2}/u.test(text.replace(/\{\{.*?(?:\}\}|$)/gsu, ' ')) &&
  !/^\p{Lu}+$/u.test(text.trim());

/** Only as a whole: a half of it in another language helps nobody. */
const whole = (text: string): string => (hasWords(text) ? shownWhole(text) : text);

/** With the steps in it as a whole, and else as far as its sentences are known. */
function said(text: string): string {
  const all = whole(text);
  return all === text ? shown(text) : all;
}

/** The words in front of a value: `, room ` is about `room`. */
const lead = (text: string): string =>
  text.replace(/^[\s,.;]*(\S.*?)\s*$/su, (all, words: string) =>
    all.replace(words, () => whole(words)),
  );

function changeInYourWords(change: DataOp): DataOp {
  switch (change.op) {
    case 'text':
      return {
        ...change,
        template: whole(change.template),
        ...(change.empty !== undefined && { empty: whole(change.empty) }),
      };
    case 'pick':
      return {
        ...change,
        values: change.values.map((pick) => ({
          ...pick,
          ...(pick.lead !== undefined && { lead: lead(pick.lead) }),
        })),
      };
    case 'check':
      return {
        ...change,
        sources: change.sources.map((source) => ({
          ...source,
          name: whole(source.name),
        })),
      };
    default:
      return change;
  }
}

/** What people read of a step. A prompt stays as it was tested. */
const configInYourWords = (config: Config): Config => ({
  ...config,
  ...(config.message !== undefined && { message: said(config.message) }),
  ...(config.subject !== undefined && { subject: said(config.subject) }),
  // A rule is also what the person reads, and a test finds it, not its words.
  ...(config.checks !== undefined && {
    checks: config.checks.map((check) => ({ ...check, says: whole(check.says) })),
  }),
  ...(config.file?.text !== undefined && {
    file: { ...config.file, text: whole(config.file.text) },
  }),
  ...(config.data !== undefined && {
    data: { ...config.data, changes: config.data.changes.map(changeInYourWords) },
  }),
});

/** A new step, before it is put into a workflow. */
export const stepInYourWords = <T extends { label?: string | undefined; config: Config }>(
  step: T,
): T => ({
  ...step,
  ...(step.label !== undefined && { label: shown(step.label) }),
  config: configInYourWords(step.config),
});

/** Inputs that a decision compares with the time of the run. `{{run.weekday}}` is
 * `Saturday` in every language, so their values stay as they are. */
const ofTheRun = (workflow: Workflow): Set<string> =>
  new Set(
    workflow.nodes.flatMap((node) =>
      (node.config.condition?.clauses ?? [])
        .filter((clause) => namedValue(clause)?.startsWith('run.') === true)
        .map(({ left }) => left),
    ),
  );

function inputInYourWords(
  input: WorkflowInput,
  compared: string,
  kept: ReadonlySet<string>,
): WorkflowInput {
  const { label, description, options, default: usual } = input;
  // A decision that looks for an answer needs the answer as it was written.
  const isFree = (text: string): boolean =>
    !kept.has(`input.${input.name}`) && !compared.includes(JSON.stringify(text));
  const free = options?.every(isFree);
  // Words that are filled in already, not `main` or `1d`.
  const words =
    options === undefined &&
    usual !== undefined &&
    /\s|^\p{Lu}/u.test(usual) &&
    isFree(usual);
  return {
    ...input,
    ...(label !== undefined && { label: shown(label) }),
    ...(description !== undefined && { description: shown(description) }),
    ...(words && { default: whole(usual) }),
    ...(options !== undefined &&
      free === true && {
        options: options.map(shown),
        ...(usual !== undefined && {
          default: options.includes(usual) ? shown(usual) : usual,
        }),
      }),
  };
}

/** The workflow that was made from this built-in example, by its name. */
export const madeFrom = <T extends { name: string }>(
  template: { name: string },
  workflows: T[],
): T | undefined =>
  workflows.find(
    (one) => one.name === template.name || one.name === shown(template.name),
  );

/** A workflow made from a built-in example. */
export function inYourWords(workflow: Workflow): Workflow {
  const compared = JSON.stringify(workflow.nodes.map((node) => node.config));
  const kept = ofTheRun(workflow);
  return {
    ...workflow,
    name: shown(workflow.name),
    nodes: workflow.nodes.map(stepInYourWords),
    ...(workflow.inputs !== undefined && {
      inputs: workflow.inputs.map((input) => inputInYourWords(input, compared, kept)),
    }),
  };
}
