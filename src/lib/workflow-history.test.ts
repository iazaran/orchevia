import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { __setMockBackendForTests, type Backend } from './backend';
import { createEmptyWorkflow, type Workflow } from './workflow';
import { MAX_VERSIONS, MAX_VERSION_BYTES, type ReplaceReason } from './workflow-history';

const workflow = createEmptyWorkflow('Start');
let backend: Backend;

beforeEach(() => {
  localStorage.clear();
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-01T08:00:00Z') });
  backend = __setMockBackendForTests();
});
afterEach(() => vi.useRealTimers());

const save = (change: Partial<Workflow>, reason?: ReplaceReason): Promise<unknown> =>
  backend.saveWorkflow({ ...workflow, ...change }, undefined, undefined, reason);
const minutes = (count: number): void => {
  vi.setSystemTime(Date.now() + count * 60_000);
};
async function kept(): Promise<string[]> {
  const list = await backend.listWorkflowVersions(workflow.id);
  const versions = await Promise.all(
    list.map((v) => backend.getWorkflowVersion(workflow.id, v.id)),
  );
  return versions.map((v) => `${v?.definition.name ?? '?'} (${v?.reason ?? '?'})`);
}

// The same rules as `workflow_history.rs`, for the browser preview and tests.
describe('versions in the mock backend', () => {
  it('keeps one version per ten minutes of editing and the one before a pause', async () => {
    await save({ name: 'a' });
    expect(await kept()).toEqual([]);
    for (let i = 0; i < 12; i++) {
      minutes(1);
      await save({ name: `edit ${String(i)}` });
    }
    expect(await kept()).toEqual(['edit 9 (edit)', 'a (edit)']);
    minutes(60);
    await save({ name: 'after a break' });
    expect((await kept())[0]).toBe('edit 11 (edit)');
  });

  it('always keeps the version before a larger change, each content once', async () => {
    await save({ name: 'a' });
    await save({ name: 'b' }, 'refine');
    await save({ name: 'c' }, 'json');
    await save({ name: 'a' }, 'restore');
    await save({ name: 'b' }, 'restore');
    expect(await kept()).toEqual(['a (restore)', 'c (restore)', 'b (json)']);
    await save({ name: 'b' }, 'restore');
    expect(await kept()).toHaveLength(3);
  });

  it('keeps the version a run used', async () => {
    await save({ name: 'a' });
    minutes(1);
    await save({ name: 'ran' });
    minutes(1);
    await backend.runWorkflow(workflow.id);
    await save({ name: 'after the run' });
    expect(await kept()).toEqual(['ran (run)', 'a (edit)']);
  });

  it('limits the number and the size of versions', async () => {
    for (let i = 0; i <= MAX_VERSIONS + 2; i++)
      await save({ name: `v${String(i)}` }, 'restore');
    const names = await kept();
    expect(names).toHaveLength(MAX_VERSIONS);
    expect(names.at(-1)).toBe('v2 (restore)');
    const prompt = 'x'.repeat(MAX_VERSION_BYTES);
    const nodes = workflow.nodes.map((n) => ({ ...n, config: { ...n.config, prompt } }));
    await save({ name: 'large', nodes }, 'restore');
    await save({ name: 'small' }, 'restore');
    expect(await kept()).toEqual(['large (restore)']);
  });

  it('survives a reload and goes with the workflow', async () => {
    await save({ name: 'a' });
    await save({ name: 'b' }, 'restore');
    const [version] = await backend.listWorkflowVersions(workflow.id);
    expect(version).not.toHaveProperty('definition');
    backend = __setMockBackendForTests();
    expect(await kept()).toEqual(['a (restore)']);
    await backend.deleteWorkflow(workflow.id);
    expect(await backend.listWorkflowVersions(workflow.id)).toEqual([]);
    expect(await backend.getWorkflowVersion(workflow.id, version?.id ?? 0)).toBeNull();
  });

  it('keeps nothing when a save is refused', async () => {
    await save({ name: 'a' });
    await expect(
      backend.saveWorkflow({ ...workflow, name: 'b' }, 'old', undefined, 'restore'),
    ).rejects.toThrow('newer');
    expect(await kept()).toEqual([]);
  });
});
