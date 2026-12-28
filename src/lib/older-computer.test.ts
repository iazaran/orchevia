import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useAppStore } from '../store';
import {
  __setMockBackendForTests,
  usePairedComputer as pairWith,
  type PairedBrowser,
} from './backend';
import type { Check } from './checks';
import { createDefaultProfile } from './agents';
import { agentLeftOut, LEFT_OUT, leftOut } from './older-computer';
import { changeStep, tellLeftOut } from './save-step';
import { createEmptyWorkflow, type NodeConfig, type Workflow } from './workflow';

function asks(config: NodeConfig, name = 'Asks'): Workflow {
  const workflow = createEmptyWorkflow(name);
  workflow.nodes.push({
    id: 'ask',
    type: 'agent',
    label: 'Ask',
    position: { x: 0, y: 0 },
    config,
  });
  return workflow;
}

/** As a computer with 1.1.1 keeps it. */
function older(workflow: Workflow): Workflow {
  const kept = structuredClone(workflow);
  delete kept.defaults?.language;
  delete kept.defaults?.worktreeFresh;
  for (const { config } of kept.nodes) {
    delete config.language;
    delete config.exact;
    delete config.checks;
    delete config.unfinished;
  }
  return kept;
}

beforeEach(() => {
  __setMockBackendForTests();
  useAppStore.setState({ uiNotices: [], workflowSaveStates: {} });
});
afterEach(() => {
  pairWith(null as unknown as PairedBrowser);
  vi.restoreAllMocks();
});

it('sees only settings that somebody chose and that are gone', () => {
  const plain = asks({ prompt: 'Go', language: 'automatic', checks: [], exact: false });
  expect(leftOut(plain, older(plain))).toBe(false);
  // Without the last one, a step that is not finished would run there.
  const chosen = [{ language: 'fr' }, { exact: true }, { unfinished: 'Its key' }];
  for (const config of chosen as NodeConfig[]) {
    const workflow = asks({ prompt: 'Go', ...config });
    expect(leftOut(workflow, workflow)).toBe(false);
    expect(leftOut(workflow, older(workflow))).toBe(true);
  }
  const french = { ...asks({ prompt: 'Go' }), defaults: { language: 'fr' as const } };
  expect(leftOut(french, older(french))).toBe(true);
  const fresh = {
    ...asks({ prompt: 'Go' }),
    defaults: { repoDir: '/code/app', worktree: true, worktreeFresh: true },
  };
  expect(leftOut(fresh, fresh)).toBe(false);
  expect(leftOut(fresh, older(fresh))).toBe(true);
});

it('sees that the chosen tools of an app are gone', () => {
  const connection = { service: 'ollama', apps: ['mail'] };
  const plain = { ...createDefaultProfile('direct'), connection };
  const chosen = {
    ...plain,
    connection: { ...connection, appTools: { mail: ['read'] } },
  };
  expect(agentLeftOut(plain, plain)).toBe(false);
  expect(agentLeftOut(chosen, chosen)).toBe(false);
  expect(agentLeftOut(chosen, plain)).toBe(true);
  expect(agentLeftOut({ ...plain, secondChoice: 'other' }, plain)).toBe(true);
});

it.each([false, true])(
  'tells only a paired browser (%s) that it is gone',
  async (pair) => {
    if (pair) pairWith({ device: 'Office PC', scope: 'a' } as PairedBrowser);
    const backend = __setMockBackendForTests();
    const workflow = asks({ prompt: 'Go' });
    await backend.saveWorkflow(workflow);
    await useAppStore.getState().refreshWorkflows();
    useAppStore.getState().selectWorkflow(workflow.id);
    const save = backend.saveWorkflow.bind(backend);
    vi.spyOn(backend, 'saveWorkflow').mockImplementation((sent, ...rest) =>
      save(older(sent), ...rest),
    );
    const now = useAppStore.getState().workflows.find(({ id }) => id === workflow.id);
    if (now === undefined) throw new Error('No workflow');
    const next = structuredClone(now.definition);
    for (const { id, config } of next.nodes) if (id === 'ask') config.language = 'fr';
    await useAppStore.getState().saveActiveWorkflow(next, now.updatedAt);
    const told = useAppStore.getState().uiNotices.map(({ content }) => content);
    expect(told).toEqual([pair ? LEFT_OUT : 'Saved']);
  },
);

it('does not call a check saved that an older computer left out', async () => {
  pairWith({ device: 'Office PC', scope: 'a' } as PairedBrowser);
  const backend = __setMockBackendForTests();
  const workflow = asks({ prompt: 'Go' });
  await backend.saveWorkflow(workflow);
  const save = backend.saveWorkflow.bind(backend);
  const check: Check = { says: 'Never name a price', test: { kind: 'told' } };
  const add = (): Promise<string> =>
    changeStep(workflow.id, 'ask', (config) => ({ ...config, checks: [check] }));
  const spy = vi
    .spyOn(backend, 'saveWorkflow')
    .mockImplementation((sent, ...rest) => save(older(sent), ...rest));
  await expect(add()).rejects.toThrow(LEFT_OUT);
  spy.mockRestore();
  await expect(add()).resolves.toBeTruthy();
  // The same for a workflow that is new there.
  const full = asks({ prompt: 'Go', language: 'fr' }, 'New');
  tellLeftOut(full, await backend.saveWorkflow(full));
  expect(useAppStore.getState().uiNotices).toEqual([]);
  const less = asks({ prompt: 'Go', language: 'fr' }, 'Less');
  tellLeftOut(less, await backend.saveWorkflow(older(less)));
  expect(useAppStore.getState().uiNotices.map(({ content }) => content)).toEqual([
    LEFT_OUT,
  ]);
});

it.each([false, true])(
  'tells only a paired browser (%s) that a copy of its edits has less in it',
  async (pair) => {
    if (pair) pairWith({ device: 'Office PC', scope: 'a' } as PairedBrowser);
    const backend = __setMockBackendForTests();
    const stored = await backend.saveWorkflow(asks({ prompt: 'Go' }));
    const edited = structuredClone(stored);
    for (const { id, config } of edited.definition.nodes)
      if (id === 'ask') config.language = 'fr';
    useAppStore.setState({
      workflows: [edited],
      activeWorkflowId: stored.id,
      workflowSaveStates: {
        [stored.id]: { status: 'error', error: 'Newer', conflict: true },
      },
    });
    const save = backend.saveWorkflow.bind(backend);
    vi.spyOn(backend, 'saveWorkflow').mockImplementation((sent, ...rest) =>
      save(pair ? older(sent) : sent, ...rest),
    );
    await useAppStore.getState().resolveSaveConflict(stored.id, 'copy');
    expect(useAppStore.getState().workflows).toHaveLength(2);
    const told = useAppStore.getState().uiNotices.map(({ content }) => content);
    expect(told).toEqual(pair ? [LEFT_OUT] : []);
  },
);
