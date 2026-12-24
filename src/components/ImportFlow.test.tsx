import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';
import odds from '../test/n8n/disabled-unknown.json';
import pinned from '../test/n8n/pinned.json';
import { __setMockBackendForTests, type Backend } from '../lib/backend';
import { missingIn, finished } from '../lib/unfinished';
import type { StoredRun, StoredWorkflow } from '../lib/workflow';
import { useAppStore } from '../store';
import { WorkflowsView } from './WorkflowsView';

vi.mock('./WorkflowCanvas', () => ({ WorkflowCanvas: () => null }));
vi.mock('./NodeInspector', () => ({ NodeInspector: () => null }));

let backend: Backend;
beforeEach(async () => {
  localStorage.clear();
  backend = __setMockBackendForTests();
  useAppStore.setState({
    profiles: [],
    workflows: await backend.listWorkflows(),
    activeWorkflowId: null,
    selectedNodeId: null,
    overlayRunId: null,
    overlayWorkflow: null,
    validation: [],
    pendingAutomation: null,
  });
});

const menu = async (name: string): Promise<void> => {
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'More workflow actions' }));
  await user.click(await screen.findByRole('menuitem', { name }));
};

async function bring(file: { name: string }): Promise<StoredWorkflow> {
  const user = userEvent.setup();
  render(<WorkflowsView />);
  await menu('Import / Export');
  const dialog = within(screen.getByRole('dialog'));
  const way = dialog.queryByRole('radio', { name: 'Import' });
  if (way !== null) await user.click(way);
  await user.click(dialog.getByLabelText('Workflow JSON'));
  await user.paste(JSON.stringify(file));
  await user.click(dialog.getByRole('button', { name: 'Create workflow' }));
  await screen.findByRole('dialog', { name: 'What came from n8n' });
  const found = (await backend.listWorkflows()).find(({ name }) => name === file.name);
  if (found === undefined) throw new Error('not imported');
  return found;
}

const run = async (id: string): Promise<StoredRun> => {
  const { runId } = await backend.runWorkflow(id, {});
  return vi.waitFor(async () => {
    const found = await backend.getRun(runId);
    if (found === null || ['pending', 'running'].includes(found.status))
      throw new Error('not over');
    return found;
  });
};

it('opens the report after an import, and again from the menu', async () => {
  const user = userEvent.setup();
  const { id } = await bring(pinned);
  expect(useAppStore.getState().activeWorkflowId).toBe(id);
  expect((await backend.importReport(id))?.lines).toHaveLength(6);
  expect((await backend.listExamples(id)).map((one) => one.name)).toEqual([
    'Pinned data of n8n',
  ]);
  const report = within(screen.getByRole('dialog', { name: 'What came from n8n' }));
  await user.click(report.getByRole('checkbox', { name: 'Checked: Read the news' }));
  await user.click(report.getByRole('button', { name: 'Close' }));
  expect(screen.queryByRole('dialog')).toBeNull();
  await menu('Report of the import');
  expect(screen.getByRole('checkbox', { name: 'Checked: Read the news' })).toBeChecked();
  await user.click(screen.getByRole('button', { name: 'Tell the team' }));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(useAppStore.getState().selectedNodeId).toBe('tell_the_team');
});

it('starts nothing, and no run goes past a step that is not finished', async () => {
  const stored = await bring(odds);
  expect(await backend.listSchedules()).toEqual([]);
  expect(await backend.listWatchers()).toEqual([]);
  const stopped = await run(stored.id);
  expect(stopped.status).toBe('failed');
  const results = await backend.getRunResults(stopped.id);
  const last = results.find((one) => one.nodeId === 'convert');
  expect(last?.status).toBe('failed');
  expect(last?.error).toMatch(
    /^This step is not finished, so the run stopped here\. .*n8n-nodes-pdf-magic/,
  );
  // The steps after it did not run.
  expect(results.map((one) => one.nodeId)).not.toContain('something_newer');
  expect(results.map((one) => one.nodeId)).not.toContain('run_a_script');
});

it('runs a step only after the person has finished it', async () => {
  const stored = await bring(pinned);
  expect((await run(stored.id)).status).toBe('failed');
  const { definition } = stored;
  await backend.saveWorkflow({
    ...definition,
    nodes: definition.nodes.map((node) =>
      missingIn(node) === undefined ? node : finished(node),
    ),
  });
  expect((await run(stored.id)).status).toBe('succeeded');
});

it('has no report in the menu of a workflow that was made here', async () => {
  const user = userEvent.setup();
  render(<WorkflowsView />);
  await waitFor(() => expect(screen.getAllByRole('button').length).toBeGreaterThan(3));
  await user.click(screen.getByRole('button', { name: 'More workflow actions' }));
  expect(screen.getByRole('menuitem', { name: 'Examples and tests' })).toBeVisible();
  expect(screen.queryByRole('menuitem', { name: 'Report of the import' })).toBeNull();
});
