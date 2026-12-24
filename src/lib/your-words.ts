/**
 * A workflow belongs to the person as soon as it exists, so its texts are kept
 * as they are from then on. What Orchevia writes into a new one, such as the
 * names of its steps, is therefore written in the language of the person.
 */
import { shown } from './language';
import type { Workflow, WorkflowInput, WorkflowNode } from './workflow';

type Config = WorkflowNode['config'];

/** The question of an approval and a message to people. A prompt stays as it was tested. */
const configInYourWords = (config: Config): Config => ({
  ...config,
  ...(config.message !== undefined && { message: shown(config.message) }),
  ...(config.subject !== undefined && { subject: shown(config.subject) }),
});

/** A new step, before it is put into a workflow. */
export const stepInYourWords = <T extends { label?: string | undefined; config: Config }>(
  step: T,
): T => ({
  ...step,
  ...(step.label !== undefined && { label: shown(step.label) }),
  config: configInYourWords(step.config),
});

function inputInYourWords(input: WorkflowInput, compared: string): WorkflowInput {
  const { label, description, options, default: usual } = input;
  // A decision that looks for an answer needs the answer as it was written.
  const free = options?.every((option) => !compared.includes(JSON.stringify(option)));
  return {
    ...input,
    ...(label !== undefined && { label: shown(label) }),
    ...(description !== undefined && { description: shown(description) }),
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
  return {
    ...workflow,
    name: shown(workflow.name),
    nodes: workflow.nodes.map(stepInYourWords),
    ...(workflow.inputs !== undefined && {
      inputs: workflow.inputs.map((input) => inputInYourWords(input, compared)),
    }),
  };
}
