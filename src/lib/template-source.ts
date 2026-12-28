import { businessApp } from './business-apps';
import type { WorkflowTemplate } from './generation';
import type { NodeConfig } from './workflow';

type TemplateNode = WorkflowTemplate['workflow']['nodes'][number];

/** A business app that can take the place of the table file of a template. */
export interface TemplateSource {
  app: string;
  /** Each one takes the place of the step with the same id. */
  nodes: TemplateNode[];
  /** The questions that nobody has to answer then. */
  leavesOut: string[];
}

/** What the person chose in the setup. */
export interface ChosenSource {
  app: string;
  /** The name of the connection. */
  account: string;
}

const withAccount = (config: NodeConfig, account: string): NodeConfig =>
  config.appAction == null
    ? config
    : { ...config, appAction: { ...config.appAction, account } };

/** The same template with the steps for this app. Mirrors `Template::taken_from`. */
export function takenFrom(
  template: WorkflowTemplate,
  chosen: ChosenSource | null,
): WorkflowTemplate {
  if (chosen === null) return template;
  const source = template.sources?.find((one) => one.app === chosen.app);
  if (source === undefined)
    throw new Error('This template cannot take its list from this app.');
  const { workflow, samples: _table, sources: _choice, ...rest } = template;
  return {
    ...rest,
    workflow: {
      ...workflow,
      nodes: workflow.nodes.map((node) => {
        const own = source.nodes.find((one) => one.id === node.id) ?? node;
        return { ...own, config: withAccount(own.config, chosen.account) };
      }),
      ...(workflow.inputs !== undefined && {
        inputs: workflow.inputs.filter(({ name }) => !source.leavesOut.includes(name)),
      }),
    },
  };
}

/** The names of the apps that it can take its list from. */
export const sourceNames = (template: WorkflowTemplate): string[] =>
  (template.sources ?? []).map(({ app }) => businessApp(app)?.name ?? app);
