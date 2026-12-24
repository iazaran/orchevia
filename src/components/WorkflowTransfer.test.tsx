import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import pinned from '../test/n8n/pinned.json';
import { WorkflowTransfer, type FromN8nFile } from './WorkflowTransfer';
import { useAppStore } from '../store';
import { __setMockBackendForTests } from '../lib/backend';
import { createEmptyWorkflow, type Workflow } from '../lib/workflow';

afterEach(cleanup);

const pages = { onShare: vi.fn(), onRoutine: vi.fn() };

it('exports the open workflow as n8n JSON with notes', async () => {
  __setMockBackendForTests();
  useAppStore.setState({ profiles: [] });
  const wf = createEmptyWorkflow('Hello');
  wf.nodes.splice(1, 0, {
    id: 'ok',
    type: 'approval',
    label: 'Approve',
    position: { x: 0, y: 100 },
    config: { message: 'Go?' },
  });
  render(
    <WorkflowTransfer workflow={wf} onClose={vi.fn()} onImport={vi.fn()} {...pages} />,
  );
  expect(screen.getByRole('radio', { name: 'Export' })).toBeChecked();
  expect(screen.getByRole('radio', { name: 'n8n workflow' })).toBeChecked();
  expect(document.querySelector('.transfer-output')?.textContent).toContain(
    'n8n-nodes-base.manualTrigger',
  );
  expect(screen.getByText(/Approvals become Wait nodes/)).toBeVisible();
  await userEvent
    .setup()
    .click(screen.getByRole('radio', { name: 'Orchevia Simple JSON' }));
  await waitFor(() =>
    expect(document.querySelector('.transfer-output')?.textContent).toContain(
      '"version": 1',
    ),
  );
});

it('imports n8n JSON as a new, arranged workflow', async () => {
  __setMockBackendForTests();
  useAppStore.setState({ profiles: [] });
  const onImport = vi.fn<
    (wf: Workflow, notes: string[], from?: FromN8nFile) => Promise<void>
  >(() => Promise.resolve());
  render(
    <WorkflowTransfer workflow={null} onClose={vi.fn()} onImport={onImport} {...pages} />,
  );
  expect(screen.getByRole('radio', { name: 'Import' })).toBeChecked();
  const n8n = {
    name: 'From n8n',
    nodes: [
      { name: 'Go', type: 'n8n-nodes-base.manualTrigger', parameters: {} },
      {
        name: 'List files',
        type: 'n8n-nodes-base.executeCommand',
        parameters: { command: 'ls -la' },
      },
    ],
    connections: { Go: { main: [[{ node: 'List files', type: 'main', index: 0 }]] } },
  };
  const user = userEvent.setup();
  const input = screen.getByLabelText('Workflow JSON');
  await user.click(input);
  await user.paste(JSON.stringify(n8n));
  expect(screen.getByText('n8n workflow')).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Create workflow' }));
  await waitFor(() => expect(onImport).toHaveBeenCalledTimes(1));
  const [created, , from] = onImport.mock.calls[0] ?? [];
  expect(created?.name).toBe('From n8n');
  expect(created?.nodes.map((n) => n.type)).toEqual(['start', 'command', 'end']);
  expect(created?.nodes.find((n) => n.type === 'command')?.config).toEqual({
    // It waits until the person has read it.
    args: ['ls', '-la'],
    unfinished: expect.stringContaining('“Use this command”') as string,
  });
  // Arranged top to bottom rather than stacked at one point.
  const ys = created?.nodes.map((n) => n.position.y) ?? [];
  expect(new Set(ys).size).toBe(3);
  expect(from?.report.lines.map(({ notes }) => notes.join(' ')).join(' ')).toMatch(
    /Commands run on this computer/,
  );
  expect(from?.pinned).toBeUndefined();
});

it('shows a syntax error instead of importing broken JSON', async () => {
  __setMockBackendForTests();
  useAppStore.setState({ profiles: [] });
  const onImport = vi.fn(() => Promise.resolve());
  render(
    <WorkflowTransfer workflow={null} onClose={vi.fn()} onImport={onImport} {...pages} />,
  );
  const user = userEvent.setup();
  await user.click(screen.getByLabelText('Workflow JSON'));
  await user.paste('{"nodes": [}');
  expect(screen.getByText(/Line 1, column 12: Expected a value/)).toBeVisible();
  expect(screen.getByRole('button', { name: 'Create workflow' })).toBeDisabled();
  expect(onImport).not.toHaveBeenCalled();
});

it('counts what comes along, and keeps the pinned data when the person wants it', async () => {
  __setMockBackendForTests();
  useAppStore.setState({ profiles: [] });
  const onImport = vi.fn<
    (wf: Workflow, notes: string[], from?: FromN8nFile) => Promise<void>
  >(() => Promise.resolve());
  render(
    <WorkflowTransfer workflow={null} onClose={vi.fn()} onImport={onImport} {...pages} />,
  );
  const user = userEvent.setup();
  await user.click(screen.getByLabelText('Workflow JSON'));
  await user.paste(JSON.stringify(pinned));
  expect(screen.getByRole('list', { name: 'Result of the import' })).toHaveTextContent(
    /Works the same: 1.*Works a little differently: 4.*You have to connect it again: 1/,
  );
  const keep = screen.getByRole('checkbox', { name: /Keep the pinned data/ });
  await user.click(screen.getByRole('button', { name: 'Create workflow' }));
  await waitFor(() => expect(onImport).toHaveBeenCalledTimes(1));
  expect(onImport.mock.calls[0]?.[2]?.pinned?.name).toBe('Pinned data of n8n');
  await user.click(keep);
  await user.click(screen.getByRole('button', { name: 'Create workflow' }));
  await waitFor(() => expect(onImport).toHaveBeenCalledTimes(2));
  expect(onImport.mock.calls[1]?.[2]?.pinned).toBeUndefined();
});

it('says why a workflow of n8n cannot be imported, and does not break', async () => {
  __setMockBackendForTests();
  useAppStore.setState({ profiles: [] });
  render(
    <WorkflowTransfer workflow={null} onClose={vi.fn()} onImport={vi.fn()} {...pages} />,
  );
  const user = userEvent.setup();
  const node = { name: 'A', type: 'n8n-nodes-base.noOp' };
  await user.click(screen.getByLabelText('Workflow JSON'));
  await user.paste(JSON.stringify({ nodes: [node, node], connections: {} }));
  expect(screen.getByText(/Two nodes have the name/)).toBeVisible();
  expect(screen.getByRole('button', { name: 'Create workflow' })).toBeDisabled();
});

it('imports the workflow also when its pinned data cannot be used', async () => {
  __setMockBackendForTests();
  useAppStore.setState({ profiles: [] });
  const onImport = vi.fn<
    (wf: Workflow, notes: string[], from?: FromN8nFile) => Promise<void>
  >(() => Promise.resolve());
  render(
    <WorkflowTransfer workflow={null} onClose={vi.fn()} onImport={onImport} {...pages} />,
  );
  const user = userEvent.setup();
  await user.click(screen.getByLabelText('Workflow JSON'));
  // Pinned for a trigger only: no step gives anything that can be compared.
  await user.paste(
    JSON.stringify({
      name: 'Only a start',
      nodes: [{ name: 'Go', type: 'n8n-nodes-base.manualTrigger', parameters: {} }],
      connections: {},
      pinData: { Go: [{ json: { a: 1 } }] },
    }),
  );
  await user.click(screen.getByRole('button', { name: 'Create workflow' }));
  await waitFor(() => expect(onImport).toHaveBeenCalledTimes(1));
  const [, notes, from] = onImport.mock.calls[0] ?? [];
  expect(from?.pinned).toBeUndefined();
  expect(notes?.join(' ')).toContain('The pinned data is not kept.');
});
