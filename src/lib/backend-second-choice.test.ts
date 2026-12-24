import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDefaultProfile, type AgentProfile } from './agents';
import { __setMockBackendForTests, type Backend } from './backend';
import { proofGroups } from './evidence';
import { insteadLine, standsInOf } from './no-answer';
import type { Finding } from './preflight';
import { countAgentAttempts } from './run-controls';
import { opinionsIn } from './second-opinion';
import {
  CURRENT_SCHEMA_VERSION,
  type NodeConfig,
  type StoredNodeResult,
  type Workflow,
} from './workflow';

// The browser copy goes on with the second choice of an AI like the engine; see
// crates/core/src/second_choice_engine_tests.rs. Here an AI only fails to answer
// when its key is not saved.

const at = { x: 0, y: 0 };
const workflow = (config: NodeConfig = {}, privacy?: 'local'): Workflow => ({
  schemaVersion: CURRENT_SCHEMA_VERSION,
  id: 'wf',
  name: 'Menu',
  nodes: [
    { id: 'start', type: 'start', position: at, config: {} },
    {
      id: 'think',
      type: 'agent',
      label: 'Write the menu',
      position: at,
      config: { agentProfileId: 'first', prompt: 'Write the menu.', ...config },
    },
    { id: 'end', type: 'end', position: at, config: {} },
  ],
  edges: [
    { id: 'e1', source: 'start', target: 'think' },
    { id: 'e2', source: 'think', target: 'end' },
  ],
  ...(privacy !== undefined && { limits: { privacy: { mayLeave: privacy } } }),
});

let backend: Backend;
const save = (id: string, more: Partial<AgentProfile> = {}): Promise<unknown> =>
  backend.saveAgentProfile({
    ...createDefaultProfile(more.adapter ?? 'claude'),
    id,
    name: id.charAt(0).toUpperCase() + id.slice(1),
    ...more,
  });
/** An AI service whose key nobody saved. */
const withoutKey: Partial<AgentProfile> = {
  adapter: 'direct',
  model: 'gpt-6',
  connection: { service: 'openai', key: 'work' },
};

async function go(one: Workflow): Promise<[string, StoredNodeResult[]]> {
  await backend.saveWorkflow(one);
  const { runId } = await backend.runWorkflow(one.id, {});
  await vi.runAllTimersAsync();
  const rows = await backend.getRunResults(runId);
  return [runId, rows.filter((row) => row.nodeId === 'think')];
}
const notes = async (one: Workflow): Promise<Finding[]> => {
  await backend.saveWorkflow(one);
  const { findings } = await backend.preflightSaved(one.id);
  return findings.filter(
    ({ code, severity }) => code === 'ai-second-choice' || severity === 'stops',
  );
};

beforeEach(async () => {
  localStorage.clear();
  vi.useFakeTimers();
  backend = __setMockBackendForTests();
  await save('first', { ...withoutKey, secondChoice: 'second' });
  await save('second');
});
afterEach(() => {
  vi.useRealTimers();
});

describe('the second choice of an AI in the browser copy', () => {
  it('does the step and says so on every page', async () => {
    const [runId, rows] = await go(workflow());
    expect((await backend.getRun(runId))?.status).toBe('succeeded');
    expect(rows.map(({ status }) => status)).toEqual(['retrying', 'succeeded']);
    expect(rows.map(insteadLine)).toEqual([
      'First has no key that works, so the step goes on with Second.',
      'First had no key that works, so Second did this step.',
    ]);
    expect(rows[1]?.stdout).toContain("profile 'Second'");
    expect(countAgentAttempts(workflow(), rows)).toBe(1);
    const usage = await backend.usageSummary({});
    expect(usage.byProfile.map(({ profileId }) => profileId)).toEqual(['second']);
    const proof = proofGroups(await backend.runEvidence(runId));
    expect(proof.find(({ id }) => id === 'instead')?.lines).toMatchObject([
      {
        title: 'First had no key that works, so Second did this step.',
        about: ['Write the menu'],
      },
    ]);
  });

  it('is known before a run', async () => {
    expect(await notes(workflow())).toMatchObject([
      {
        severity: 'fine',
        problem: 'First has no key that works, so Second does this step.',
        profileId: 'first',
      },
    ]);
    // With the key it only counts when it cannot help.
    await backend.saveKey('work', 'secret-value', ['api.openai.com']);
    expect(await notes(workflow())).toEqual([]);
    expect(await notes(workflow({ sessionGroup: 'g' }))).toMatchObject([
      {
        severity: 'fine',
        problem:
          'If First does not answer, Second is not asked for this step. This step goes on with a conversation that only the first AI knows.',
      },
    ]);
  });

  it('does not help where nothing may leave this computer', async () => {
    await save('first', {
      ...withoutKey,
      connection: { service: 'ollama', key: 'work' },
      secondChoice: 'second',
    });
    await expect(go(workflow({}, 'local'))).rejects.toThrow("The key 'work'");
  });

  it('does not help below a workflow that keeps everything here', async () => {
    await save('first', {
      ...withoutKey,
      connection: { service: 'ollama', key: 'work' },
      secondChoice: 'second',
    });
    await backend.saveWorkflow({ ...workflow(), id: 'below' });
    const above = workflow({}, 'local');
    const top = above.nodes.map((node) =>
      node.id === 'think'
        ? { ...node, type: 'workflow' as const, config: { workflowId: 'below' } }
        : node,
    );
    await expect(go({ ...above, nodes: top })).rejects.toThrow("The key 'work'");

    // Also when only a workflow between them is the strict one.
    await backend.saveWorkflow({ ...above, id: 'between', nodes: top });
    const first = {
      ...workflow(),
      id: 'first-of-three',
      nodes: top.map((node) =>
        node.id === 'think' ? { ...node, config: { workflowId: 'between' } } : node,
      ),
    };
    await expect(go(first)).rejects.toThrow("The key 'work'");
  });

  it('is only one step long', async () => {
    await save('second', { ...withoutKey, secondChoice: 'third' });
    await save('third');
    await expect(go(workflow())).rejects.toThrow("The key 'work'");
  });

  it('does not check its own answer', async () => {
    await save('third');
    const [, rows] = await go(
      workflow({ secondOpinion: { by: ['second', 'third'], whenOpen: 'goOn' } }),
    );
    const last = rows.at(-1);
    const found = last === undefined ? null : opinionsIn(last);
    expect(found?.writer).toBe('Second');
    expect(found?.by[0]).toMatchObject({
      state: 'noAnswer',
      problem: 'It wrote this answer itself, so it does not check it.',
    });
    expect(found?.by[1]?.state).not.toBe('noAnswer');
    expect(last === undefined ? null : standsInOf(last)?.by.id).toBe('second');
  });

  it('is gone when that AI is deleted', async () => {
    await backend.deleteAgentProfile('second');
    const [first] = await backend.listAgentProfiles();
    expect(first?.id).toBe('first');
    expect(first).not.toHaveProperty('secondChoice');
  });
});
