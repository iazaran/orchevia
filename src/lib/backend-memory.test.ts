import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { __setMockBackendForTests, type Backend } from './backend';
import { createDefaultProfile } from './agents';
import { CURRENT_SCHEMA_VERSION, type Workflow } from './workflow';

// Mirrors `runs_continue_a_memory_and_add_their_notes_when_they_end` and the
// storage tests in crates/core/src/run_memory.rs.

const at = { x: 0, y: 0 };

function workflow(profileId: string): Workflow {
  return {
    schemaVersion: CURRENT_SCHEMA_VERSION,
    id: 'wf-memory',
    name: 'Agent slice',
    inputs: [{ name: 'epic', required: false }],
    defaults: { memory: 'Epic {{input.epic}}' },
    nodes: [
      { id: 'start', type: 'start', position: at, config: {} },
      {
        id: 'agent1',
        type: 'agent',
        position: at,
        label: 'Agent',
        config: { agentProfileId: profileId, prompt: 'Say hello' },
      },
      { id: 'end', type: 'end', position: at, config: {} },
    ],
    edges: [
      { id: 'e0', source: 'start', target: 'agent1' },
      { id: 'e1', source: 'agent1', target: 'end' },
    ],
  };
}

async function finish(backend: Backend, runId: string): Promise<string> {
  await vi.runAllTimersAsync();
  return (await backend.getRun(runId))?.status ?? 'missing';
}

beforeEach(() => {
  localStorage.clear();
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('mock run memory', () => {
  it('continues a memory, adds notes when a run ends and leaves it out when asked', async () => {
    const backend = __setMockBackendForTests();
    const profile = await backend.saveAgentProfile(createDefaultProfile('claude'));
    const wf = workflow(profile.id);
    await backend.saveWorkflow(wf);

    const first = await backend.runWorkflow(wf.id, { epic: 'PAY-120' });
    expect(await finish(backend, first.runId)).toBe('succeeded');
    const run = await backend.getRun(first.runId);
    expect(run?.execution?.memory?.name).toBe('Epic PAY-120');
    expect(run?.execution?.memory?.text).toContain('this is the first one');
    const [rows] = [await backend.getRunResults(first.runId)];
    expect(rows.find((r) => r.nodeId === 'agent1')?.stdout).toContain(
      'Memory from earlier runs',
    );
    const memories = await backend.listMemories();
    expect(memories.map((m) => [m.name, m.entryCount])).toEqual([['Epic PAY-120', 1]]);
    const id = memories[0]?.id ?? '';
    const detail = await backend.getMemory(id);
    expect(detail?.entries[0]?.runId).toBe(first.runId);
    expect(detail?.entries[0]?.text).toMatch(
      /^Inputs: epic = PAY-120\nSteps:\n- Agent \(AI step, succeeded\):/,
    );

    // The next run reads what the first one did.
    const second = await backend.runWorkflow(wf.id, { epic: 'PAY-120' });
    await finish(backend, second.runId);
    expect((await backend.getRun(second.runId))?.execution?.memory?.text).toContain(
      '· Agent slice · succeeded\nInputs: epic = PAY-120',
    );
    expect((await backend.getMemory(id))?.entries).toHaveLength(2);

    // Blank in the start form: no memory, nothing added.
    const none = await backend.runWorkflow(wf.id, { epic: 'PAY-120' }, { memory: ' ' });
    await finish(backend, none.runId);
    expect((await backend.getRun(none.runId))?.execution?.memory).toBeUndefined();
    expect((await backend.getMemory(id))?.entries).toHaveLength(2);

    // A step can leave the memory out of its own prompt.
    await backend.saveWorkflow({
      ...wf,
      nodes: wf.nodes.map((n) =>
        n.id === 'agent1' ? { ...n, config: { ...n.config, includeMemory: false } } : n,
      ),
    });
    const quiet = await backend.runWorkflow(wf.id, { epic: 'PAY-120' });
    await finish(backend, quiet.runId);
    expect(
      (await backend.getRunResults(quiet.runId)).find((r) => r.nodeId === 'agent1')
        ?.stdout,
    ).not.toContain('Memory from earlier runs');
    expect((await backend.getMemory(id))?.entries).toHaveLength(3);

    // No epic: no memory. Dry runs never create one.
    const blank = await backend.runWorkflow(wf.id, {});
    await finish(backend, blank.runId);
    expect((await backend.getRun(blank.runId))?.execution?.memory).toBeUndefined();
    const dry = await backend.runWorkflow(wf.id, { epic: 'DRY-1' }, { dryRun: true });
    await finish(backend, dry.runId);
    expect((await backend.listMemories()).map((m) => m.name)).toEqual(['Epic PAY-120']);

    // A name from the start form wins over the workflow's.
    const named = await backend.runWorkflow(
      wf.id,
      { epic: 'PAY-120' },
      { memory: 'Release notes' },
    );
    expect((await backend.getRun(named.runId))?.execution?.memory?.name).toBe(
      'Release notes',
    );
    await finish(backend, named.runId);
  });

  it('keeps names unique, one entry per run, and remembers finished runs', async () => {
    const backend = __setMockBackendForTests();
    const profile = await backend.saveAgentProfile(createDefaultProfile('claude'));
    const wf = workflow(profile.id);
    await backend.saveWorkflow({ ...wf, defaults: {} });
    const { runId } = await backend.runWorkflow(wf.id, {});
    await finish(backend, runId);

    const remembered = await backend.rememberRun(runId, '  Release   notes ');
    expect(remembered.memory.name).toBe('Release notes');
    expect(remembered.entry?.runId).toBe(runId);
    expect((await backend.rememberRun(runId, 'release notes')).entry).toBeNull();
    await expect(backend.rememberRun('run-missing', 'Release notes')).rejects.toThrow(
      "Unknown run 'run-missing'.",
    );

    const other = await backend.saveMemory({
      id: 'mem-other',
      name: 'Other',
      summary: '',
      budgetChars: 8_000,
      entryCount: 0,
      createdAt: '',
      updatedAt: '',
    });
    await expect(backend.saveMemory({ ...other, name: 'RELEASE notes' })).rejects.toThrow(
      "A memory named 'Release notes' already exists.",
    );
    await expect(backend.saveMemory({ ...other, budgetChars: 100 })).rejects.toThrow(
      '2000–32000',
    );
    await expect(
      backend.saveMemory({ ...other, summarizerProfileId: 'nobody' }),
    ).rejects.toThrow("The AI 'nobody' is not there any more.");
    const saved = await backend.saveMemory({ ...other, summary: '  Goal: ship.  ' });
    expect(saved.summary).toBe('Goal: ship.');
    expect((await backend.getMemory(other.id))?.preview).toContain(
      'Summary so far:\nGoal: ship.',
    );

    const entryId = remembered.entry?.id ?? 0;
    expect(await backend.deleteMemoryEntry(remembered.memory.id, entryId)).toBe(true);
    expect((await backend.getMemory(remembered.memory.id))?.entries).toEqual([]);
    expect(await backend.deleteMemory(other.id)).toBe(true);
    expect(await backend.getMemory(other.id)).toBeNull();
  });

  it('folds older runs into the summary with a summarizer', async () => {
    const backend = __setMockBackendForTests();
    const profile = await backend.saveAgentProfile(createDefaultProfile('claude'));
    const wf = workflow(profile.id);
    await backend.saveWorkflow(wf);
    const runIds: string[] = [];
    for (let i = 0; i < 3; i++) {
      const { runId } = await backend.runWorkflow(wf.id, { epic: 'PAY-9' });
      await finish(backend, runId);
      runIds.push(runId);
    }
    const memory = (await backend.listMemories())[0];
    if (memory === undefined) throw new Error('expected a memory');
    await expect(backend.summarizeMemory(memory.id)).rejects.toThrow(
      'Choose the AI that sums it up.',
    );
    // A summary already at its limit gives way, so folded runs are in it.
    await backend.saveMemory({ ...memory, summary: 'x'.repeat(4_000) });
    const compacted = await backend.summarizeMemory(memory.id, profile.id);
    expect(compacted.summary).toContain('Folded in by the browser preview');
    expect(compacted.summary).toContain('Agent slice · succeeded');
    expect(compacted.summary.length).toBeLessThanOrEqual(4_000);
    const detail = await backend.getMemory(memory.id);
    expect(detail?.entries.map((e) => e.folded)).toEqual([true, false, false]);
    await expect(backend.summarizeMemory(memory.id, profile.id)).rejects.toThrow(
      'Nothing to fold in yet',
    );
    // With a summarizer and a small budget, runs compact on their own.
    await backend.saveMemory({
      ...compacted,
      budgetChars: 2_000,
      summarizerProfileId: profile.id,
    });
    for (let i = 0; i < 3; i++) {
      const { runId } = await backend.runWorkflow(wf.id, { epic: 'PAY-9' });
      await finish(backend, runId);
    }
    const after = await backend.getMemory(memory.id);
    expect(after?.entries.filter((e) => !e.folded).length).toBeLessThanOrEqual(3);
    expect(after?.preview.length).toBeLessThanOrEqual(2_000);
  });

  it('never lets a stale editor undo a summary, and checks runs before making memories', async () => {
    const backend = __setMockBackendForTests();
    const profile = await backend.saveAgentProfile(createDefaultProfile('claude'));
    const memory = await backend.saveMemory({
      id: 'mem-stale',
      name: 'Epic',
      summary: 'Old summary',
      budgetChars: 8_000,
      summarizerProfileId: profile.id,
      entryCount: 0,
      createdAt: '',
      updatedAt: '',
    });
    // A summarizer rewrote the summary while the page still showed the old one.
    await backend.saveMemory({ ...memory, summary: 'Folded summary' });
    const stale = { ...memory, summaryBase: 'Old summary', budgetChars: 4_000 };
    const kept = await backend.saveMemory(stale);
    expect(kept).toMatchObject({ summary: 'Folded summary', budgetChars: 4_000 });
    await expect(
      backend.saveMemory({ ...stale, summary: 'My own edit' }),
    ).rejects.toThrow('changed since you opened it');
    // Deleting the summarizer clears it.
    await backend.deleteAgentProfile(profile.id);
    expect(
      (await backend.getMemory(memory.id))?.memory.summarizerProfileId,
    ).toBeUndefined();
    // An unknown run never leaves an empty memory behind.
    await expect(backend.rememberRun('run-missing', 'Never made')).rejects.toThrow(
      "Unknown run 'run-missing'.",
    );
    expect((await backend.listMemories()).map((m) => m.name)).toEqual(['Epic']);
  });

  it('lists runs with their memory name but not its text', async () => {
    const backend = __setMockBackendForTests();
    const profile = await backend.saveAgentProfile(createDefaultProfile('claude'));
    const wf = workflow(profile.id);
    await backend.saveWorkflow(wf);
    const { runId } = await backend.runWorkflow(wf.id, { epic: 'PAY-7' });
    await finish(backend, runId);
    expect((await backend.getRun(runId))?.execution?.memory?.text).not.toBe('');
    const listed = (await backend.listRuns(10)).find((r) => r.id === runId);
    expect(listed?.execution?.memory).toMatchObject({ name: 'Epic PAY-7', text: '' });
    // Dated when the run ended.
    const run = await backend.getRun(runId);
    const entry = (await backend.listMemories())[0];
    const detail = await backend.getMemory(entry?.id ?? '');
    expect(detail?.entries[0]?.createdAt).toBe(
      new Date(run?.finishedAt ?? '').toISOString().replace(/\.\d{3}Z$/, 'Z'),
    );
  });
});
