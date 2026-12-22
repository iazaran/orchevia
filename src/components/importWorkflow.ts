import { getBackend } from '../lib/backend';
import {
  arrangeWorkflowPositions,
  copyName,
  newId,
  type StoredWorkflow,
  type Workflow,
} from '../lib/workflow';
import type { ProjectFileContent, ProjectLink } from '../lib/project-files';
import { offerMissingHelpers } from './MissingHelpers';

const helperNotes = (helpers: string[]): string[] =>
  helpers.length === 0
    ? []
    : [
        `Created ${helpers.length === 1 ? 'the AI helper' : 'AI helpers'} ${helpers.join(', ')}.`,
      ];

/**
 * Decode first so a document that cannot import leaves no new helpers; decode
 * again once helpers were created, to use them.
 */
async function decode(
  json: string,
  base?: Workflow,
  nodeIds?: Record<string, string>,
): Promise<{ workflow: Workflow; notes: string[] }> {
  const read = (): Promise<Workflow> =>
    getBackend().decodeWorkflowDocument(json, base, nodeIds);
  let workflow = await read();
  const helpers = await offerMissingHelpers(json);
  if (helpers.length > 0) workflow = await read();
  return { workflow, notes: helperNotes(helpers) };
}

function arranged(workflow: Workflow): Workflow {
  const positions = arrangeWorkflowPositions(workflow.nodes, workflow.edges);
  return {
    ...workflow,
    nodes: workflow.nodes.map((node) => ({
      ...node,
      position: positions[node.id] ?? node.position,
    })),
  };
}

/** Always a new workflow, even when Advanced JSON carries an existing id. */
export async function decodeAsNew(
  json: string,
): Promise<{ workflow: Workflow; notes: string[] }> {
  const { workflow, notes } = await decode(json);
  return { workflow: { ...arranged(workflow), id: newId('wf') }, notes };
}

/** A workflow after a change, and what to tell the person about it. */
export interface Imported {
  stored: StoredWorkflow;
  intro: string;
  notes: string[];
}

/**
 * Give a workflow the version in its project folder. With `keepMine`, the
 * version here first becomes a separate workflow, which is then the open one.
 */
export async function takeFromProject(
  workflowId: string,
  link: ProjectLink,
  content: ProjectFileContent,
  keepMine: boolean,
): Promise<Imported> {
  const backend = getBackend();
  const mine = await backend.getWorkflow(workflowId);
  if (mine === null) throw new Error('This workflow is no longer in Orchevia.');
  // Steps keep their ids and places. Without this session they get new ones,
  // for example when a step's AI helper was deleted here.
  const session = await backend
    .encodeWorkflowDocument(mine.definition)
    .catch(() => undefined);
  const { workflow, notes } =
    session === undefined
      ? await decode(content.text)
      : await decode(content.text, mine.definition, session.nodeIds);
  const copy = keepMine
    ? await backend.saveWorkflow(
        { ...mine.definition, id: newId('wf'), name: copyName(mine.name) },
        undefined,
        mine.id,
      )
    : null;
  const stored = await backend.saveWorkflow(
    { ...(session === undefined ? arranged(workflow) : workflow), id: mine.id },
    mine.updatedAt,
  );
  await backend.linkProjectFile(mine.id, link.folder, link.file, content.stamp);
  const intro = `'${stored.name}' now has the version in the project folder.`;
  return copy === null
    ? { stored, intro, notes }
    : { stored: copy, intro: `${intro} Yours is '${copy.name}'.`, notes };
}
