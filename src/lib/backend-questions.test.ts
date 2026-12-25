import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { __setMockBackendForTests, type Backend } from './backend';
import { createDefaultProfile } from './agents';
import { ANSWERED, ASKING, pendingQuestions } from './questions';
import { CURRENT_SCHEMA_VERSION, type Workflow } from './workflow';

// The mock backend handles AI questions like the engine; each case mirrors
// one in crates/core/src/questions_engine_tests.rs.

const at = { x: 0, y: 0 };

/** start → write (AI, may ask) → publish → end */
function writingWorkflow(ask: boolean, rounds?: number): Workflow {
  return {
    schemaVersion: CURRENT_SCHEMA_VERSION,
    id: 'wf-questions',
    name: 'Questions',
    nodes: [
      { id: 'start', type: 'start', position: at, config: {} },
      {
        id: 'write',
        type: 'agent',
        label: 'Write post',
        position: at,
        config: {
          agentProfileId: 'fake',
          prompt: 'Write the launch post.',
          ...(ask ? { askQuestions: true } : {}),
          ...(rounds === undefined ? {} : { maxQuestionRounds: rounds }),
        },
      },
      {
        id: 'publish',
        type: 'command',
        position: at,
        config: { executable: 'echo', args: ['{{node.write.output}}'] },
      },
      { id: 'end', type: 'end', position: at, config: {} },
    ],
    edges: [
      { id: 'e1', source: 'start', target: 'write' },
      { id: 'e2', source: 'write', target: 'publish' },
      { id: 'e3', source: 'publish', target: 'end' },
    ],
  };
}

let backend: Backend;

async function start(wf: Workflow): Promise<string> {
  backend = __setMockBackendForTests();
  await backend.saveAgentProfile({ ...createDefaultProfile('claude'), id: 'fake' });
  await backend.saveWorkflow(wf);
  const { runId } = await backend.runWorkflow(wf.id, {}, {});
  await vi.runAllTimersAsync();
  return runId;
}

beforeEach(() => {
  localStorage.clear();
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('mock AI questions', () => {
  it('keeps a doubt about a step that can act, and the answer starts it again', async () => {
    const workflow = writingWorkflow(true);
    const write = workflow.nodes.find((node) => node.id === 'write');
    if (write !== undefined) write.config.publishes = true;
    const runId = await start(workflow);
    const states = async (): Promise<string[]> => {
      const all = await backend.listOutsideActions({ runId });
      return all.filter((one) => one.nodeId === 'write').map((one) => one.state);
    };
    const [pending] = pendingQuestions(await backend.getRunResults(runId));
    expect(pending?.mayHaveActed).toBe(true);
    expect(await states()).toEqual(['uncertain']);
    await backend.answerQuestions(runId, pending?.resultId ?? 0, []);
    await vi.runAllTimersAsync();
    expect(await states()).toEqual(['confirmed', 'again']);
  });

  it('pauses the run until the answers continue it', async () => {
    const runId = await start(writingWorkflow(true));
    const run = await backend.getRun(runId);
    expect(run?.status).toBe('paused');
    expect(run?.execution?.questionsPause).toBeDefined();
    let rows = await backend.getRunResults(runId);
    expect(rows.some((r) => r.nodeId === 'publish')).toBe(false);
    const [pending] = pendingQuestions(rows);
    expect(pending?.nodeId).toBe('write');
    expect(pending?.round.round).toBe(1);
    expect(pending?.round.items.map((q) => q.id)).toEqual([
      'audience',
      'formats',
      'avoid',
    ]);
    expect(pending?.round.items[1]?.multiSelect).toBe(true);
    // An approval cannot continue a run that waits for answers.
    await expect(backend.approveRun(runId, true)).rejects.toThrow(
      'This was decided already',
    );

    await backend.answerQuestions(runId, pending?.resultId ?? 0, [
      { id: 'audience', choices: ['Customers'] },
      { id: 'formats', choices: ['Summary', 'Table'], text: 'and a short intro' },
    ]);
    await vi.runAllTimersAsync();
    const done = await backend.getRun(runId);
    expect(done?.status).toBe('succeeded');
    expect(done?.execution?.questionsPause).toBeUndefined();
    rows = await backend.getRunResults(runId);
    expect(rows.filter((r) => r.nodeId === 'write').map((r) => r.status)).toEqual([
      ASKING,
      ANSWERED,
      'succeeded',
    ]);
    const final = rows.find((r) => r.nodeId === 'write' && r.status === 'succeeded');
    expect(final?.stdout).toContain(
      '1. Audience — Who is "Write post" for?\n   Answer: Customers',
    );
    expect(final?.stdout).toContain('Answer: Summary; Table — and a short intro');
    expect(final?.stdout).toContain(
      '3. Avoid — Anything to leave out or avoid?\n   No answer: decide this yourself',
    );
    expect(final?.stdout).toContain('(round 2 of 3)');
    // The publish step saw the final reply, not the questions.
    const publish = rows.find((r) => r.nodeId === 'publish');
    expect(publish?.stdout).not.toContain('a few choices only you can make');
    // Usage counts the asking reply as an attempt, like the engine: the
    // agent step asked, then wrote.
    const usage = await backend.usageSummary();
    expect(usage.totals.agentAttempts).toBe(2);
  });

  it('checks answers like the engine and takes them once', async () => {
    const runId = await start(writingWorkflow(true));
    const [pending] = pendingQuestions(await backend.getRunResults(runId));
    const id = pending?.resultId ?? 0;
    await expect(
      backend.answerQuestions(runId, id, [{ id: 'budget', text: '10' }]),
    ).rejects.toThrow("There is no question 'budget' to answer.");
    await expect(
      backend.answerQuestions(runId, id, [
        { id: 'audience', choices: ['Customers', 'My team'] },
      ]),
    ).rejects.toThrow("'Audience' takes one choice.");
    await expect(backend.answerQuestions(runId, 999, [])).rejects.toThrow(
      'These questions are not part of this run.',
    );
    await backend.answerQuestions(runId, id, []);
    await vi.runAllTimersAsync();
    expect((await backend.getRun(runId))?.status).toBe('succeeded');
    await expect(backend.answerQuestions(runId, id, [])).rejects.toThrow(
      'This run is no longer waiting for answers.',
    );
  });

  it('never waits when the step does not ask', async () => {
    const runId = await start(writingWorkflow(false));
    expect((await backend.getRun(runId))?.status).toBe('succeeded');
    const rows = await backend.getRunResults(runId);
    expect(rows.some((r) => r.status === ASKING)).toBe(false);
  });

  it('tells the AI to decide once its one round is used', async () => {
    const runId = await start(writingWorkflow(true, 1));
    const [pending] = pendingQuestions(await backend.getRunResults(runId));
    await backend.answerQuestions(runId, pending?.resultId ?? 0, []);
    await vi.runAllTimersAsync();
    const rows = await backend.getRunResults(runId);
    const final = rows.find((r) => r.nodeId === 'write' && r.status === 'succeeded');
    expect(final?.stdout).toContain('you have asked all the questions this step allows');
  });

  it('ends when cancelled while waiting for answers', async () => {
    const runId = await start(writingWorkflow(true));
    await backend.cancelRun(runId);
    expect((await backend.getRun(runId))?.status).toBe('cancelled');
  });
});
