import { beforeEach, describe, expect, it, vi } from 'vitest';
import pairs from '../test/examples.json';
import { createDefaultProfile } from './agents';
import { __setMockBackendForTests, getBackend, type Backend } from './backend';
import {
  madeWorse,
  openSteps,
  outcomeChanges,
  stillOpen,
  verdictCounts,
  verdictOf,
  type Allowed,
  type Change,
  type Outcome,
  type Trial,
  type TrialCase,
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
  const tried = async (now: Workflow, allowed: Allowed = FREE): Promise<Trial> =>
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

  it('keeps the language that its run began with', async () => {
    const report = structuredClone(workflow);
    report.id = 'report';
    report.defaults = { language: 'automatic' };
    report.nodes = [
      node('start', 'start'),
      node('match', 'data', {
        data: {
          source: 'n\nz',
          read: 'csv',
          changes: [
            {
              op: 'match',
              with: 'n,i\nx,1',
              read: 'csv',
              pairs: [{ own: 'n', other: 'n' }],
            },
            { op: 'text', template: '{{item.why}}' },
          ],
        },
      }),
      node('tell', 'message', { message: '{{node.match.output}}', sendTo: 'inbox' }),
      node('end', 'end'),
    ];
    report.edges = [
      { id: 'a', source: 'start', target: 'match' },
      { id: 'b', source: 'match', target: 'tell' },
      { id: 'c', source: 'tell', target: 'end' },
    ];
    await backend.saveWorkflow(report);
    await backend.setSetting('ui.language', 'nl');
    const { runId } = await backend.runWorkflow('report', { guest: 'Noor' });
    await vi.waitFor(
      async () => expect((await backend.getRun(runId))?.status).toBe('succeeded'),
      { timeout: 5_000 },
    );
    // The app speaks German by the time that somebody keeps it.
    await backend.setSetting('ui.language', 'de');
    const example = await backend.keepExample(runId);
    expect(example.language).toBe('nl');
    expect(example.expected.actions[0]?.text).toBe('Niets past.');
    const [same] = (await over((await backend.startTrial(report, null, [], FREE)).id))
      .cases;
    expect(same?.verdict).toBe('same');
    const later = await backend.runWorkflow('report', { guest: 'Ada' });
    expect((await backend.getRun(later.runId))?.execution?.language).toBe('de');
  });

  /** With the settings of the AIs that the page shows. */
  const yes = async (): Promise<Allowed> => ({ ...ASK, ais: await backend.aiMarks() });

  it('asks an AI only after a yes, and only once for the same question', async () => {
    const now = change(1, { prompt: 'Greet {{input.guest}} warmly' });
    const free = await tried(now);
    expect(free.cases[0]?.verdict).toBe('untested');
    expect(stillOpen(free)).toEqual({ ask: 1, read: 0 });
    await expect(
      backend.acceptCase(free.id, free.cases[0]?.exampleId ?? ''),
    ).rejects.toThrow('tested to its end');
    await backend.allowTrial(free.id, await yes());
    const asked = await over(free.id);
    expect(asked.cases[0]?.asked).toEqual(['think']);
    expect(['same', 'different']).toContain(asked.cases[0]?.verdict);
    const again = await tried(now);
    expect(again.cases[0]?.stored).toEqual(['think']);
    expect(again.cases[0]?.asked).toEqual([]);
  });

  it('takes a yes only for the steps that the person saw', async () => {
    const now = change(1, { prompt: 'Greet {{input.guest}} warmly' });
    const check = node('check', 'agent', {
      ...now.nodes[1]?.config,
      prompt: 'Check {{node.think.output}}',
    });
    now.nodes.push(check);
    now.edges = [
      { id: 'a', source: 'start', target: 'think' },
      { id: 'b', source: 'think', target: 'check' },
      { id: 'c', source: 'check', target: 'tell' },
      { id: 'd', source: 'tell', target: 'end' },
    ];
    const free = await tried(now);
    const id = free.cases[0]?.exampleId ?? '';
    expect(openSteps(free, ASK)).toEqual({ [id]: ['think', 'check'] });
    // A message reads nothing.
    expect(openSteps(free, { ask: false, read: true })).toEqual({});
    await backend.allowTrial(free.id, { ...(await yes()), steps: { [id]: ['think'] } });
    const half = await over(free.id);
    expect(half.cases[0]?.asked).toEqual(['think']);
    expect(half.cases[0]?.verdict).toBe('untested');
    // It is another question to somebody, so it needs another yes.
    expect(stillOpen(half)).toEqual({ ask: 1, read: 0 });
    await backend.allowTrial(free.id, await yes());
    const whole = await over(free.id);
    expect(whole.round).toBe(2);
    expect(whole.cases[0]?.asked).toEqual(['check']);
    expect(whole.cases[0]?.stored).toEqual(['think']);
    expect(whole.cases[0]?.verdict).toBe('different');
    const both = await backend.allowTrial(free.id, await yes());
    expect(both.state).toBe('running');
    await expect(backend.allowTrial(free.id, await yes())).rejects.toThrow('still runs');
    await over(free.id);
  });

  it('knows an answer of then only by the AI that gave it', async () => {
    const [profile] = await backend.listAgentProfiles();
    if (profile === undefined) throw new Error('no AI');
    await backend.saveAgentProfile({ ...profile, model: 'another-model' });
    // Its settings were others when the run was made.
    const other = await tried(workflow);
    expect(other.cases[0]?.verdict).toBe('untested');
    expect(stillOpen(other)).toEqual({ ask: 1, read: 0 });
    await backend.saveAgentProfile(profile);
    expect((await tried(workflow)).cases[0]?.verdict).toBe('same');
  });

  it('asks no app for the number of a name before a yes', async () => {
    const book: Workflow = {
      ...workflow,
      id: 'book',
      nodes: [
        node('start', 'start'),
        node('make', 'http', {
          appAction: {
            app: 'pennylane',
            action: 'create-invoice-draft',
            account: 'Shop',
            fields: {
              customer: '{{input.guest}}',
              date: '2026-12-24',
              due: '2027-01-23',
              lines: JSON.stringify([
                { description: 'Bread', quantity: '2', price: '90', vat: '20 %' },
              ]),
            },
          },
        }),
        node('end', 'end'),
      ],
      edges: [
        { id: 'a', source: 'start', target: 'make' },
        { id: 'b', source: 'make', target: 'end' },
      ],
    };
    await backend.saveAppConnection({
      app: 'pennylane',
      name: 'Shop',
      settings: {},
      key: 'made-up-key',
    });
    await backend.saveWorkflow(book);
    const { runId } = await backend.runWorkflow('book', { guest: 'Boulangerie Martin' });
    await vi.waitFor(async () =>
      expect((await backend.getRun(runId))?.status).toBe('succeeded'),
    );
    await backend.keepExample(runId);
    const start = async (guest: string, allowed = FREE): Promise<Trial> => {
      const next = structuredClone(book);
      const fields = next.nodes[1]?.config.appAction?.fields;
      if (fields !== undefined) fields.customer = guest;
      return over((await backend.startTrial(next, null, [], allowed)).id);
    };
    // The app answered the same question then.
    expect((await start('{{input.guest}}')).cases[0]?.verdict).toBe('same');
    const open = await start('Somebody else');
    expect(open.cases[0]?.verdict).toBe('untested');
    expect(stillOpen(open)).toEqual({ ask: 0, read: 1 });
    // What it would do is known all the same.
    expect(open.cases[0]?.changes[0]?.now).toMatch(/Somebody else/);
    await backend.allowTrial(open.id, { ask: false, read: true });
    expect((await over(open.id)).cases[0]?.verdict).toBe('different');
  });

  it('names an answer that no check looked at', async () => {
    const [own] = await backend.listExamples('greet');
    if (own === undefined) throw new Error('no example');
    const { id: _id, runId: _run, ...like } = own;
    const n8n = await backend.saveExample({
      ...like,
      id: '',
      name: 'Execution 12',
      inputs: { guest: 'Bo' },
      fromN8n: {
        steps: [{ nodeId: 'think', name: 'Write', ran: true, gave: 'You get 20% off.' }],
      },
    });
    const says = 'Never offer a discount.';
    const check = { says, test: { kind: 'without' as const, words: ['% off'] } };
    const { cases } = await tried(change(1, { checks: [check] }));
    const of = (id: string): TrialCase | undefined =>
      cases.find(({ exampleId }) => exampleId === id);
    expect(of(own.id)).toMatchObject({ stored: ['think'], checked: ['think'] });
    // Words of n8n go on as they are, so they say nothing about the check.
    expect(of(n8n.id)).toMatchObject({ stored: ['think'], checked: [] });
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
