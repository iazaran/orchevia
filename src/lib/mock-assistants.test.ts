/** The assistants of the browser copy. The desktop app tests the same in
 * `crates/core/src/assistants_tests.rs`. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDefaultProfile } from './agents';
import { ASSISTANTS, suggestedColumns, type AssistantView } from './assistants';
import { __setMockBackendForTests } from './backend';
import type { Trial } from './examples';
import type { Schedule } from './scheduler';
import { setWordsForTests } from './language';
import type { Workflow, WorkflowNode } from './workflow';

/** A busy computer needs longer than the second that is usual. */
const WAIT = { timeout: 10_000 };
vi.setConfig({ testTimeout: 30_000 });

let backend: ReturnType<typeof __setMockBackendForTests>;
let writer = '';
const PLACE = 'We are Harbor House in Porto.';

beforeEach(async () => {
  localStorage.clear();
  backend = __setMockBackendForTests();
  writer = (await backend.saveAgentProfile(createDefaultProfile('claude'))).id;
});
afterEach(() => {
  setWordsForTests('en', null);
});

const setUp = (id: string, jobs: string[], profile = writer): Promise<AssistantView> =>
  backend.setUpAssistant({
    id,
    jobs,
    business: { about: PLACE, facts: { sign: 'Kind regards, Ana' }, folder: '' },
    extra: 'Dogs may stay.',
    profile,
  });
const first = (view: AssistantView | undefined): AssistantView['jobs'][number] => {
  const job = view?.jobs[0];
  if (job === undefined) throw new Error('no job');
  return job;
};
const definition = async (id: string): Promise<Workflow> => {
  const stored = await backend.getWorkflow(id);
  if (stored === null) throw new Error(id);
  return stored.definition;
};
const daily = (id: string, workflowId: string, enabled: boolean): Schedule => ({
  id,
  name: id,
  workflowId,
  enabled,
  kind: { kind: 'daily', hour: 7, minute: 0 },
  timezone: 'Europe/Brussels',
  trusted: true,
  missedPolicy: 'runOnce',
});

describe('setting one up', () => {
  it.each(ASSISTANTS.map(({ id }) => id))(
    'makes the jobs of %s, starts nothing, and their examples pass',
    async (id) => {
      const kind = ASSISTANTS.find((one) => one.id === id);
      const jobs = kind?.jobs.map((job) => job.id) ?? [];
      const view = await setUp(id, jobs);
      expect(view.jobs.map(({ job }) => job)).toEqual(jobs);
      expect(view.jobs.every(({ state }) => state === 'notStarted')).toBe(true);
      expect(await backend.listRuns()).toEqual([]);
      expect(await backend.listSchedules()).toEqual([]);
      expect(await backend.listWatchers()).toEqual([]);
      for (const { workflowId, job } of view.jobs) {
        const workflow = await definition(workflowId);
        expect(JSON.stringify(workflow), job).not.toContain('Harbor House in Porto');
        const issues = await backend.validateWorkflow(workflow);
        expect(
          issues.filter(({ severity }) => severity === 'error'),
          job,
        ).toEqual([]);
        const free = { ask: false, read: false };
        const { id: trialId } = await backend.startTrial(workflow, null, [], free);
        const trial = await vi.waitFor(async (): Promise<Trial> => {
          const now = await backend.getTrial(trialId);
          if (now?.state !== 'done') throw new Error('not yet');
          return now;
        }, WAIT);
        expect(trial.cases.length, job).toBeGreaterThanOrEqual(2);
        expect(
          trial.cases.map(({ verdict }) => verdict),
          job,
        ).toEqual(trial.cases.map(() => 'same'));
      }
    },
  );

  it('needs an AI only for jobs that ask one, and at least one job', async () => {
    const view = await setUp('bookkeeping', ['payment-reminders'], '');
    expect(first(view).asksAi).toBe(false);
    await expect(setUp('sales', ['request-table'], '')).rejects.toThrow('Choose the AI');
    await expect(setUp('sales', [])).rejects.toThrow('Choose at least one job.');
    expect((await backend.listAssistants()).list.map(({ id }) => id)).toEqual([
      'bookkeeping',
    ]);
  });

  it('adds only the jobs that are missing', async () => {
    const before = first(await setUp('sales', ['open-answers']));
    const after = await setUp('sales', ['open-answers', 'request-table']);
    expect(after.jobs.map(({ job }) => job)).toEqual(['request-table', 'open-answers']);
    expect(after.jobs[1]?.workflowId).toBe(before.workflowId);
  });
});

describe('what it knows', () => {
  it('reaches the next run of every job, and each run keeps its own', async () => {
    const desk = first(await setUp('front-desk', ['review-answers']));
    const care = first(await setUp('customer-care', ['customer-replies']));
    const run = async (id: string): Promise<string> => {
      const { runId } = await backend.runWorkflow(id, { review: 'Nice. Ada' });
      const about = (await backend.getRun(runId))?.inputs?.['about'] ?? '';
      await backend.cancelRun(runId);
      return about;
    };
    expect(await run(desk.workflowId)).toBe(
      `${PLACE}\n\nHow you sign: Kind regards, Ana\n\nDogs may stay.`,
    );
    const { business } = await backend.listAssistants();
    await backend.saveBusinessKnowledge(
      { ...business, about: 'We moved to Faro.' },
      'front-desk',
      '',
    );
    expect(await run(desk.workflowId)).toBe(
      'We moved to Faro.\n\nHow you sign: Kind regards, Ana',
    );
    const { list } = await backend.listAssistants();
    expect(list.find(({ id }) => id === 'customer-care')?.extra).toBe('Dogs may stay.');
    expect(care.knowsLess).toBe(false);
    const kept = (await backend.listRuns()).map(({ inputs }) => inputs?.['about']);
    expect(kept.some((about) => about?.startsWith(PLACE))).toBe(true);
  });

  it('gives way to what somebody writes at the start', async () => {
    const { workflowId } = first(await setUp('front-desk', ['review-answers']));
    const { runId } = await backend.runWorkflow(workflowId, {
      review: 'Nice. Ada',
      about: 'Only this.',
    });
    expect((await backend.getRun(runId))?.inputs?.['about']).toBe('Only this.');
  });
});

describe('its jobs', () => {
  it('go on when a workflow is changed or deleted by hand', async () => {
    const view = await setUp('front-desk', ['guest-replies', 'arrivals']);
    const [replies, arrivals] = view.jobs;
    if (replies === undefined || arrivals === undefined) throw new Error('jobs');
    const workflow = await definition(replies.workflowId);
    await backend.saveWorkflow({
      ...workflow,
      name: 'My replies',
      inputs: (workflow.inputs ?? []).filter(({ name }) => name !== 'about'),
      nodes: workflow.nodes.map((node) => ({
        ...node,
        config: JSON.parse(
          JSON.stringify(node.config).replaceAll('{{input.about}}', ''),
        ) as typeof node.config,
      })),
    });
    await backend.deleteWorkflow(arrivals.workflowId);
    const [now] = (await backend.listAssistants()).list;
    expect(now?.jobs.map(({ name, knowsLess }) => [name, knowsLess])).toEqual([
      ['My replies', true],
    ]);
  });

  it('stop together, and only what was on starts again', async () => {
    const view = await setUp('front-desk', ['guest-replies', 'arrivals']);
    const [replies, arrivals] = view.jobs;
    if (replies === undefined || arrivals === undefined) throw new Error('jobs');
    await backend.saveSchedule({
      ...daily('on', arrivals.workflowId, true),
      inputs: { table: '/work/bookings.csv' },
    });
    await backend.saveSchedule(daily('off', replies.workflowId, false));
    const states = async (): Promise<Record<string, boolean>> =>
      Object.fromEntries(
        (await backend.listSchedules()).map(({ id, enabled }) => [id, enabled]),
      );
    expect(first((await backend.listAssistants()).list[0]).state).toBe('paused');

    const off = await backend.pauseAssistant('front-desk', true);
    expect(off.assistant.paused).toBe(true);
    expect(off.assistant.jobs.map(({ state }) => state)).toEqual(['paused', 'paused']);
    expect(await states()).toEqual({ on: false, off: false });

    const on = await backend.pauseAssistant('front-desk', false);
    expect(on.assistant.paused).toBe(false);
    expect(await states()).toEqual({ on: true, off: false });
  });

  it('stay as workflows with what is known today, or go too', async () => {
    const desk = first(await setUp('front-desk', ['review-answers']));
    const care = first(await setUp('customer-care', ['customer-replies']));
    const { list, business } = await backend.removeAssistant('front-desk', true);
    expect(list.map(({ id }) => id)).toEqual(['customer-care']);
    expect(business.about).toBe(PLACE);
    const kept = await definition(desk.workflowId);
    expect(kept.inputs?.find(({ name }) => name === 'about')?.default).toContain(PLACE);
    await backend.removeAssistant('customer-care', false);
    expect(await backend.getWorkflow(care.workflowId)).toBeNull();
  });
});

it('loses nothing when one of its jobs cannot go', async () => {
  const { jobs } = await setUp('bookkeeping', ['payment-reminders', 'payments-match']);
  const [one, two] = jobs.map(({ workflowId }) => workflowId);
  const { runId } = await backend.runWorkflow(two ?? '', {
    table: '/work/invoices.csv',
    payments: '/work/bank.csv',
  });
  const host = backend as unknown as { runs: { id: string; status: string }[] };
  const set = (status: string): void => {
    const run = host.runs.find(({ id }) => id === runId);
    if (run !== undefined) run.status = status;
  };
  await vi.waitFor(async () => {
    expect((await backend.getRun(runId))?.finishedAt).toBeTruthy();
  }, WAIT);
  set('paused');
  await expect(backend.removeAssistant('bookkeeping', false)).rejects.toThrow(
    'has running or paused runs',
  );
  expect(await backend.getWorkflow(one ?? '')).not.toBeNull();
  // It waits for the person, however many runs came after it.
  for (let at = 0; at < 9; at++)
    host.runs.unshift({
      ...(await backend.getRun(runId)),
      id: `more-${String(at)}`,
      status: 'succeeded',
    });
  const [view] = (await backend.listAssistants()).list;
  expect(view?.waiting.map(({ id }) => id)).toEqual([runId]);
  expect(view?.runs).toHaveLength(8);
  set('cancelled');
  const { list } = await backend.removeAssistant('bookkeeping', false);
  expect(list).toEqual([]);
  expect(await backend.getWorkflow(one ?? '')).toBeNull();
});

it('reads the table that somebody chose, with its columns', async () => {
  const { workflowId, tables } = first(await setUp('bookkeeping', ['payment-reminders']));
  const [table] = tables;
  if (table === undefined) throw new Error('table');
  expect(table.path).toBe('');
  const found = await backend.lookAtTable('/work/invoices.csv');
  const columns = suggestedColumns(table.columns, found);
  expect(columns).toMatchObject({ customer: 'Name', amount: 'Total', due: 'Due date' });
  const choice = {
    workflowId,
    input: table.input,
    path: '/work/invoices.csv',
    decimals: 'comma',
    dates: 'dayFirst',
  } as const;
  await expect(backend.chooseAssistantTable({ ...choice, columns: {} })).rejects.toThrow(
    'Choose the column for',
  );
  await expect(
    backend.chooseAssistantTable({
      ...choice,
      columns: { ...columns, invoice: 'Name' },
    }),
  ).rejects.toThrow('“Name” is chosen twice.');
  const { list } = await backend.chooseAssistantTable({
    ...choice,
    columns: { ...columns, invoice: 'Number' },
  });
  const [now] = first(list[0]).tables;
  expect(now).toMatchObject({ path: '/work/invoices.csv', decimals: 'comma' });
  expect(now?.columns.find(({ name }) => name === 'invoice')?.column).toBe('Number');

  // The examples follow the names, so they still say the same.
  const free = { ask: false, read: false };
  const { id } = await backend.startTrial(await definition(workflowId), null, [], free);
  const trial = await vi.waitFor(async (): Promise<Trial> => {
    const done = await backend.getTrial(id);
    if (done?.state !== 'done') throw new Error('not yet');
    return done;
  }, WAIT);
  expect(trial.cases.map(({ verdict }) => verdict)).toEqual(
    trial.cases.map(() => 'same'),
  );
});

it('does a task once, with its limits, and keeps no workflow for it', async () => {
  // No job of it asks an AI, so nobody chose one yet.
  expect((await setUp('front-desk', ['arrivals'])).profile).toBe('');
  await expect(backend.giveAssistantTask('front-desk', 'Write', [])).rejects.toThrow(
    'Choose the AI',
  );
  expect((await setUp('front-desk', [])).profile).toBe(writer);
  const before = await backend.listWorkflows();
  await expect(backend.giveAssistantTask('front-desk', ' ', [])).rejects.toThrow(
    'Write what it should do.',
  );
  await expect(backend.giveAssistantTask('sales', 'Write', [])).rejects.toThrow(
    'Set this assistant up first.',
  );
  await expect(
    backend.giveAssistantTask('front-desk', 'Read this', ['/tmp/letter.txt ']),
  ).rejects.toThrow('The name “letter.txt ” begins or ends with a space.');
  const { runId } = await backend.giveAssistantTask(
    'front-desk',
    'Write a sign for the pool',
    ['/work/rules.txt'],
  );
  const run = await backend.getRun(runId);
  expect(run?.inputs?.['about']).toContain(PLACE);
  const workflow = await backend.getRunWorkflow(runId);
  const draft = workflow?.nodes.find(({ type }) => type === 'agent');
  expect(draft?.config.prompt).toContain('Never confirm a booking');
  expect(draft?.config.checks).toHaveLength(3);
  expect(await backend.listWorkflows()).toHaveLength(before.length);
  const [view] = (await backend.listAssistants()).list;
  expect(view?.runs[0]).toMatchObject({
    runId,
    name: 'Front desk: Write a sign for the pool',
  });
  expect(view?.jobs).toHaveLength(1);
});

it('writes the fixed texts of a task in the language of the app, and no other', async () => {
  setWordsForTests('nl', {
    'Your task': 'Je opdracht',
    'Check the facts in it': 'De feiten nakijken',
    'Show me the draft': 'Laat me het concept zien',
    'Check this first: {0}': 'Kijk dit eerst na: {0}',
    'Front desk': 'Receptie',
    'Write a sign': 'Dit mag nergens staan',
  });
  await setUp('front-desk', ['arrivals']);
  await setUp('front-desk', []);
  const { runId } = await backend.giveAssistantTask('front-desk', 'Write a sign', []);
  const workflow = await backend.getRunWorkflow(runId);
  // The rest of the name is what the person wrote.
  expect(workflow?.name).toBe('Receptie: Write a sign');
  const step = (id: string): WorkflowNode | undefined =>
    workflow?.nodes.find((node) => node.id === id);
  expect(step('check')?.label).toBe('De feiten nakijken');
  expect(step('tell')?.label).toBe('Laat me het concept zien');
  expect(step('look')?.config.subject).toBe('Kijk dit eerst na: {{workflow.name}}');
  const checks = step('check')?.config.data?.changes[0];
  expect(checks).toMatchObject({ sources: [{ name: 'Je opdracht' }, {}, {}] });
  expect(workflow?.inputs?.[0]?.label).toBe('Je opdracht');
  // What an AI reads stays as it was written and tried.
  expect(step('draft')?.config.prompt).toContain('You help in a small business.');
});

it('is still there after a restart of the preview', async () => {
  await setUp('office', ['ends-soon']);
  const again = __setMockBackendForTests();
  const { list, business } = await again.listAssistants();
  expect(list.map(({ id, jobs }) => [id, jobs.length])).toEqual([['office', 1]]);
  expect(business.about).toBe(PLACE);
});
