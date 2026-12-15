import { afterEach, beforeEach, expect, it } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { __setMockBackendForTests } from '../lib/backend';
import { useAppStore } from '../store';
import { ConnectedWorkspace } from './ConnectedWorkspace';
import { ConfirmHost } from './ConfirmDialog';
import { CURRENT_SCHEMA_VERSION, type Workflow } from '../lib/workflow';
import fixture from '../../crates/core/src/connected/decision.json';

function sample(): Workflow {
  return {
    schemaVersion: CURRENT_SCHEMA_VERSION,
    id: 'flow',
    name: fixture.name,
    inputs: fixture.inputs.map((i) => ({ ...i, required: true })),
    nodes: fixture.steps.map((s) => ({
      id: s.id,
      type: s.kind as 'start' | 'condition' | 'end',
      label: s.label,
      position: { x: s.x, y: s.y },
      config: s.condition
        ? {
            condition: {
              logic: 'and',
              clauses: [
                {
                  left: 'input.' + s.condition.input,
                  op: 'equals',
                  right: s.condition.equals,
                },
              ],
            },
          }
        : {},
    })),
    edges: fixture.edges.map((e, i) => ({
      id: 'e' + String(i),
      source: e.from,
      target: e.to,
      ...(e.when ? { label: e.when } : {}),
    })),
  };
}
beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup();
  localStorage.clear();
});
it('shares only the explicitly previewed version and saves a separate copy', async () => {
  const backend = __setMockBackendForTests();
  await backend.saveWorkflow(sample());
  const initialCount = (await backend.listWorkflows()).length;
  const original = await backend.workspacePreview('flow');
  expect(original.graph).toEqual(fixture);
  expect(original.eligible).toBe(true);
  await useAppStore.getState().refreshWorkflows();
  const user = userEvent.setup();
  render(
    <>
      <ConnectedWorkspace />
      <ConfirmHost />
    </>,
  );
  const click = async (name: string): Promise<void> => {
    await user.click(await screen.findByRole('button', { name }));
  };
  await click('Connect this computer');
  await click('Simulate entering code');
  await click('Confirm pairing');
  await user.selectOptions(await screen.findByLabelText('Workflow to share'), 'flow');
  await click('Preview sharing');
  const send = await screen.findByRole('button', { name: 'Share this version' });
  expect(send).toBeDisabled();
  await user.click(screen.getByLabelText(/Allow fixed-choice/));
  await user.click(send);
  await click('Review changes');
  await click('Save separate local copy');
  expect(await screen.findByText(/Saved a separate copy/)).toBeInTheDocument();
  expect(await backend.listWorkflows()).toHaveLength(initialCount + 1);
  expect((await backend.getWorkflow('flow'))?.definition).toEqual(sample());
  await click('Pause sharing');
  const paused = (await backend.workspaceAction({ type: 'status' })).workspace.links;
  expect(paused).toMatchObject([
    { suspended: true, pending: false, grant: { canCheck: false, revision: 1 } },
  ]);
  await click('Resume sharing');
  await click('Preview sharing');
  await user.click(screen.getByLabelText(/Allow fixed-choice/));
  await click('Share this version');
  const renewed = (await backend.workspaceAction({ type: 'sync' })).workspace;
  expect(renewed.drafts).toMatchObject([{ id: paused[0]?.grant.id, revision: 2 }]);
  await click('Disconnect');
  await user.click(
    within(await screen.findByRole('alertdialog')).getByRole('button', {
      name: 'Disconnect',
    }),
  );
  expect(
    await screen.findByRole('button', { name: 'Connect this computer' }),
  ).toBeEnabled();
  expect(await backend.listWorkflows()).toHaveLength(initialCount + 1);
});
it('requires a local confirmation, a current preview and at least one grant', async () => {
  const backend = __setMockBackendForTests();
  await backend.saveWorkflow(sample());
  const { fingerprint } = await backend.workspacePreview('flow');
  const selection = {
    workflowId: 'flow',
    fingerprint,
    canEdit: true,
    canWatch: false,
    canCheck: false,
  };
  await expect(backend.workspaceAction({ type: 'share', selection })).rejects.toThrow(
    'Connect',
  );
  await backend.workspaceAction({ type: 'start', name: 'My PC' });
  await expect(
    backend.workspaceAction({ type: 'confirm', account: 'wrong' }),
  ).rejects.toThrow('code');
  const { claim } = await backend.workspaceAction({ type: 'sync' });
  await backend.workspaceAction({ type: 'confirm', account: claim ?? '' });
  await expect(
    backend.workspaceAction({
      type: 'share',
      selection: { ...selection, canEdit: false },
    }),
  ).rejects.toThrow('permission');
  await backend.saveWorkflow({ ...sample(), name: 'Changed' });
  await expect(backend.workspaceAction({ type: 'share', selection })).rejects.toThrow(
    'changed',
  );
});
it('omits local files, profile data and prompt text from the shared outline', async () => {
  const backend = __setMockBackendForTests();
  const w = sample();
  w.nodes.push({
    id: 'private',
    type: 'agent',
    config: {
      agentProfileId: 'never-send',
      prompt: 'never-send',
      workingDir: 'never-send',
    },
    position: { x: 2, y: 1 },
  });
  await backend.saveWorkflow(w);
  const result = await backend.workspacePreview('flow');
  expect(result.eligible).toBe(false);
  expect(JSON.stringify(result)).not.toContain('never-send');
});
it('disarms queued checks on resume and allows progress alone for unsupported outlines', async () => {
  const backend = __setMockBackendForTests();
  const workflow = { ...sample(), name: 'risk-assessment-report' };
  await backend.saveWorkflow(workflow);
  await backend.workspaceAction({ type: 'start', name: 'Monitor' });
  const { claim } = await backend.workspaceAction({ type: 'sync' });
  await backend.workspaceAction({ type: 'confirm', account: claim ?? '' });
  await backend.workspaceAction({ type: 'pause' });
  const { fingerprint } = await backend.workspacePreview('flow');
  const selection = {
    workflowId: 'flow',
    fingerprint,
    canCheck: true,
    canEdit: false,
    canWatch: false,
  };
  await backend.workspaceAction({ type: 'share', selection });
  await backend.workspaceAction({ type: 'resume' });
  const { workspace } = await backend.workspaceAction({ type: 'sync' });
  expect(workspace.drafts).toEqual([]);
  expect(workspace.links).toEqual([]);
  const first = workflow.nodes[0];
  if (!first) throw new Error('Missing start');
  first.label = 'x'.repeat(81);
  await backend.saveWorkflow(workflow);
  const p = await backend.workspacePreview('flow');
  expect(p).toMatchObject({
    outlineAvailable: false,
    eligible: false,
    graph: { name: workflow.name, steps: [] },
  });
  const next = {
    ...selection,
    canCheck: false,
    canEdit: true,
    fingerprint: p.fingerprint,
  };
  await expect(
    backend.workspaceAction({ type: 'share', selection: next }),
  ).rejects.toThrow('progress');
  await backend.workspaceAction({
    type: 'share',
    selection: { ...next, canWatch: true, canEdit: false },
  });
  const result = await backend.workspaceAction({ type: 'sync' });
  expect(result.workspace.drafts).toEqual([]);
  expect(result.workspace.links[0]?.grant.canWatch).toBe(true);
});
