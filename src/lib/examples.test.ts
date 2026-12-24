import { beforeEach, describe, expect, it, vi } from 'vitest';
import pairs from '../test/examples.json';
import { createDefaultProfile } from './agents';
import { __setMockBackendForTests, getBackend, type Backend } from './backend';
import {
  madeWorse,
  outcomeChanges,
  stillOpen,
  verdictCounts,
  verdictOf,
  type Change,
  type Outcome,
  type Trial,
} from './examples';
import type { Workflow, WorkflowNode } from './workflow';

describe('what counts as the same', () => {
  it.each(pairs.map((pair) => [pair.name, pair] as const))('%s', (_name, pair) => {
    const { then, now } = pair as unknown as { then: Outcome; now: Outcome };
    expect(outcomeChanges(then, now)).toEqual(pair.changes);
  });

  it('never calls something fine that was not tested', () => {
    const now: Outcome = { text: '', actions: [] };
    const change: Change = { part: 'result', name: '', then: 'a' };
    expect(verdictOf(now, [])).toBe('same');
    expect(verdictOf(now, [change])).toBe('different');
    const untested = [{ nodeId: 'a', step: 'A', why: 'No answer.' }];
    expect(verdictOf({ ...now, untested }, [])).toBe('untested');
    expect(verdictOf({ ...now, untested, problem: 'It failed.' }, [])).toBe('broken');
    expect(verdictOf(now, [], ['Never promise a price.'])).toBe('broken');
  });
});

const at = { x: 0, y: 0 };
const node = (
  id: string,
  type: WorkflowNode['type'],
  config: WorkflowNode['config'] = {},
): WorkflowNode => ({ id, type, position: at, config, label: id });

const FREE = { ask: false, read: false };
const ASK = { ask: true, read: false };

describe('a test on past work in the browser copy', () => {
  let backend: Backend;
  let workflow: Workflow;

  const flow = (prompt: string, message: string): Workflow => ({
    schemaVersion: 6,
    id: 'greet',
    name: 'Greet',
    inputs: [{ name: 'guest', required: true }],
    nodes: [
      node('start', 'start'),
      node('think', 'agent', { agentProfileId: 'claude', prompt }),
      node('tell', 'message', { message, sendTo: 'inbox' }),
      node('end', 'end'),
    ],
    edges: [
      { id: 'a', source: 'start', target: 'think' },
      { id: 'b', source: 'think', target: 'tell' },
      { id: 'c', source: 'tell', target: 'end' },
    ],
  });

  const over = async (id: string): Promise<Trial> =>
    vi.waitFor(
      async () => {
        const trial = await backend.getTrial(id);
        if (trial === null || trial.state === 'running') throw new Error('running');
        return trial;
      },
      { timeout: 10_000 },
    );
  const tried = async (now: Workflow, allowed = FREE): Promise<Trial> =>
    over((await backend.startTrial(now, workflow, [], allowed)).id);

  beforeEach(async () => {
    localStorage.clear();
    __setMockBackendForTests();
    backend = getBackend();
    const profile = await backend.saveAgentProfile(createDefaultProfile('claude'));
    workflow = flow('Greet {{input.guest}}', '{{node.think.output}}');
    const think = workflow.nodes[1];
    if (think !== undefined) think.config.agentProfileId = profile.id;
    await backend.saveWorkflow(workflow);
    const { runId } = await backend.runWorkflow('greet', { guest: 'Noor' });
    await vi.waitFor(
      async () => {
        expect((await backend.getRun(runId))?.status).toBe('succeeded');
      },
      { timeout: 5_000 },
    );
    const example = await backend.keepExample(runId);
    expect(example).toMatchObject({ name: 'Noor', stored: ['think'], enabled: true });
    expect(example.answers).toBeUndefined();
  });

  const change = (index: number, config: WorkflowNode['config']): Workflow => {
    const next = structuredClone(workflow);
    const step = next.nodes[index];
    if (step !== undefined) step.config = { ...step.config, ...config };
    return next;
  };

  it('is free, tells the difference and stays out of the runs', async () => {
    const same = await tried(workflow);
    expect(same.cases[0]).toMatchObject({
      verdict: 'same',
      was: 'same',
      stored: ['think'],
      asked: [],
      costUsd: 0,
      unknownCosts: 0,
    });
    const other = await tried(change(2, { message: '{{node.think.output}} Bye.' }));
    expect(other.cases[0]?.verdict).toBe('different');
    expect(other.cases[0]?.changes[0]?.now).toMatch(/ Bye\.$/);
    expect(madeWorse(other)).toHaveLength(1);
    expect(verdictCounts(other)).toEqual([{ verdict: 'different', count: 1 }]);
    expect(await backend.listRuns()).toHaveLength(1);
    expect((await backend.listOutsideActions({})).length).toBeLessThan(2);

    await backend.acceptCase(other.id, other.cases[0]?.exampleId ?? '');
    const [example] = await backend.listExamples('greet');
    expect(example?.expected.actions[0]?.text).toMatch(/ Bye\.$/);
  });

  it('asks an AI only after a yes, and only once for the same question', async () => {
    const now = change(1, { prompt: 'Greet {{input.guest}} warmly' });
    const free = await tried(now);
    expect(free.cases[0]?.verdict).toBe('untested');
    expect(stillOpen(free)).toEqual({ ask: 1, read: 0 });
    await expect(
      backend.acceptCase(free.id, free.cases[0]?.exampleId ?? ''),
    ).rejects.toThrow('tested to its end');
    await backend.allowTrial(free.id, ASK);
    const asked = await over(free.id);
    expect(asked.cases[0]?.asked).toEqual(['think']);
    expect(['same', 'different']).toContain(asked.cases[0]?.verdict);
    const again = await tried(now);
    expect(again.cases[0]?.stored).toEqual(['think']);
    expect(again.cases[0]?.asked).toEqual([]);
  });

  it('says what cannot start, and refuses a test without examples', async () => {
    const now = structuredClone(workflow);
    now.inputs = [{ name: 'room', required: true }];
    const trial = await tried(now);
    expect(trial.cases[0]?.verdict).toBe('broken');
    expect(trial.cases[0]?.now?.problem).not.toBe('');
    const [example] = await backend.listExamples('greet');
    if (example === undefined) throw new Error('no example');
    await expect(backend.saveExample({ ...example, name: ' ' })).rejects.toThrow(
      'Give the example a name.',
    );
    await backend.deleteExample(example.id);
    await expect(backend.startTrial(workflow, null, [], FREE)).rejects.toThrow(
      'no example yet',
    );
  });
});
