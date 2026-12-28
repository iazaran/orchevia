import type { AgentProfile } from './agents';
import type { NodeConfig, Workflow, WorkflowDefaults } from './workflow';

/** Settings of steps that Orchevia knows since 1.2.0 or later. A computer with an
 * older version saves a workflow without them and says nothing. New kinds of
 * steps and the choice of what may leave the computer are refused there
 * instead. */
const SINCE_1_2: readonly (keyof NodeConfig)[] = [
  'checks',
  'secondOpinion',
  'exact',
  'onlyReads',
  'staysLocal',
  'language',
  'unfinished',
  'skipAiRules',
];

/** The same for the settings of a workflow. */
const OF_WORKFLOWS: readonly (keyof WorkflowDefaults)[] = ['language', 'aiRules'];

const isSet = (value: unknown): boolean =>
  value !== undefined &&
  value !== null &&
  value !== false &&
  value !== 'automatic' &&
  !(Array.isArray(value) && value.length === 0);

/** Whether the computer left out a setting of the workflow that it was given. */
export function leftOut(sent: Workflow, kept: Workflow): boolean {
  if (
    OF_WORKFLOWS.some(
      (name) => isSet(sent.defaults?.[name]) && kept.defaults?.[name] === undefined,
    )
  )
    return true;
  // Since 1.3.0. An older version would start its copy from an old state.
  if (isSet(sent.defaults?.worktreeFresh) && kept.defaults?.worktreeFresh === undefined)
    return true;
  return sent.nodes.some((node) => {
    const there = kept.nodes.find((one) => one.id === node.id);
    return (
      there !== undefined &&
      SINCE_1_2.some(
        (name) => isSet(node.config[name]) && there.config[name] === undefined,
      )
    );
  });
}

/** The same for an AI. Without its chosen tools it may use all tools of an app. */
export const agentLeftOut = (sent: AgentProfile, kept: AgentProfile): boolean =>
  (sent.secondChoice !== undefined && kept.secondChoice === undefined) ||
  (Object.keys(sent.connection?.appTools ?? {}).length > 0 &&
    kept.connection?.appTools === undefined);

export const LEFT_OUT =
  'Your computer did not keep some of these settings, because its Orchevia is older than this page. Update Orchevia there, then set them again.';
