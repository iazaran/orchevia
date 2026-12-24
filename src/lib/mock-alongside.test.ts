import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createDefaultProfile } from './agents';
import type {
  AlongsidePlan,
  AlongsideView,
  Compare,
  Glance,
  ItemView,
} from './alongside';
import { __setMockBackendForTests } from './backend';
import type { Watcher } from './scheduler';
import type { Workflow, WorkflowNode } from './workflow';

const at = { x: 0, y: 0 };
const node = (
  id: string,
  type: WorkflowNode['type'],
  config: WorkflowNode['config'] = {},
): WorkflowNode => ({ id, type, position: at, config, label: id });

const flow = (id: string, steps: WorkflowNode[], inputs: string[]): Workflow => {
  const nodes = [node('start', 'start'), ...steps, node('end', 'end')];
  return {
    schemaVersion: 6,
    id,
    name: 'Letters',
    inputs: inputs.map((name) => ({ name })),
    nodes,
    edges: nodes.slice(1).map((one, index) => ({
      id: `e${String(index)}`,
      source: nodes[index]?.id ?? '',
      target: one.id,
    })),
  };
};

describe('working alongside in the browser copy', () => {
  let backend: ReturnType<typeof __setMockBackendForTests>;
  let agentProfileId: string;

  const think = (prompt: string): WorkflowNode =>
    node('think', 'agent', { agentProfileId, prompt });
  const save = node('save', 'file', {
    file: {
      action: 'save',
      path: '/work/out/{{input.fileNames}}.txt',
      text: '{{node.think.output}}',
    },
  });
  const tell = node('tell', 'message', {
    subject: 'News',
    message: 'There is a letter',
    sendTo: 'inbox',
  });
  const letters = (): Workflow =>
    flow(
      'letters',
      [think('Write about {{input.fileNames}}'), save, tell],
      ['fileNames'],
    );

  const folder: Watcher = {
    id: 'alongside',
    name: 'Letters',
    workflowId: 'letters',
    kind: 'folderChanged',
    repoDir: '/work/in',
    checkIntervalSecs: 30,
    enabled: false,
    inputs: {},
  };
  const planOf = (
    compare: Compare = {},
    more: Partial<AlongsidePlan> = {},
  ): AlongsidePlan => ({
    workflowId: 'letters',
    watcher: folder,
    inputs: {},
    compare,
    days: 7,
    waitHours: 48,
    maxAttempts: 50,
    tell: 'end',
    ...more,
  });
  const begin = async (plan = planOf(), keep = false): Promise<Glance> => {
    const terms = await backend.alongsideTerms(plan);
    expect(terms.problems).toEqual([]);
    return backend.startAlongside(terms.plan, terms.fingerprint, keep);
  };
  const view = async (id: string): Promise<AlongsideView> => {
    const found = await backend.getAlongside(id);
    if (found === null) throw new Error('gone');
    return found;
  };
  /** Until there is a suggestion for everything. */
  const over = async (id: string): Promise<ItemView[]> =>
    vi.waitFor(
      async () => {
        const { items, observation } = await view(id);
        const busy = items.some(({ state }) => ['waiting', 'working'].includes(state));
        if (busy && observation.stage === 'running') throw new Error('preparing');
        return items;
      },
      { timeout: 10_000 },
    );
  const outside = async (): Promise<number> =>
    (await backend.listOutsideActions({})).length;

  beforeEach(async () => {
    localStorage.clear();
    backend = __setMockBackendForTests();
    backend.alongside.demo = false;
    const profile = await backend.saveAgentProfile(createDefaultProfile('claude'));
    agentProfileId = profile.id;
    await backend.saveWorkflow(letters());
  });

  it('says exactly what it reads, asks and holds back, and starts nothing', async () => {
    const terms = await backend.alongsideTerms(planOf({ folder: '/work/done' }));
    expect(terms).toMatchObject({
      workflowName: 'Letters',
      reads: [
        'The names of new and changed files in the folder /work/in.',
        'New and changed files in the folder /work/done, to see what you made yourself.',
      ],
      asks: [{ step: 'think', service: 'Claude Code', place: 'Anthropic', here: false }],
      held: ['save', 'tell'],
      problems: [],
      notes: [],
    });
    expect(await backend.listAlongside()).toEqual([]);
  });

  it('begins only with a yes to the terms as they are now', async () => {
    const terms = await backend.alongsideTerms(planOf());
    await expect(
      backend.startAlongside(
        { ...terms.plan, maxAttempts: 60 },
        terms.fingerprint,
        false,
      ),
    ).rejects.toThrow('changed meanwhile');
    await backend.saveWorkflow({ ...letters(), name: 'Other' });
    await expect(
      backend.startAlongside(terms.plan, terms.fingerprint, false),
    ).rejects.toThrow('changed meanwhile');
    expect(await backend.listAlongside()).toEqual([]);
  });

  it.each([
    [{ folder: '/work/in/done' }, {}, 'have to be apart'],
    [{ table: '/work/in/a.csv' }, {}, 'in the folder with new files'],
    [{ table: '/work/a.xlsx' }, {}, '.csv or .tsv'],
    [{ sent: { folder: 'Sent' } }, {}, 'new mails of the same mailbox'],
    [{}, { watcher: { ...folder, kind: 'workflowFinished' } }, 'Choose one of them'],
    [{}, { paste: 'nothing' }, 'the input that a pasted text goes into'],
  ] as [Compare, Partial<AlongsidePlan>, string][])(
    'refuses %j',
    async (compare, more, problem) => {
      const { problems } = await backend.alongsideTerms(planOf(compare, more));
      expect(problems.join('\n')).toContain(problem);
    },
  );

  it('prepares in quiet, and nothing goes out', async () => {
    const { observation } = await begin(planOf({ folder: '/work/done' }));
    for (const name of ['anna.pdf', 'ben.pdf', 'cleo.pdf'])
      backend.alongside.arrive('letters', { name });
    const items = await over(observation.id);
    expect(items.map(({ name }) => name)).toEqual(['cleo.pdf', 'ben.pdf', 'anna.pdf']);
    const [cleo, ben, anna] = items as [ItemView, ItemView, ItemView];
    expect(anna.suggestion?.acts).toHaveLength(1);
    expect(anna.suggestion?.acts[0]).toMatchObject({
      kind: 'file',
      nodeId: 'save',
      place: '/work/out/anna.pdf.txt',
    });
    expect(anna.suggestion?.told?.[0]?.text).toBe('There is a letter');
    // Nothing shows up anywhere else.
    expect(await backend.listRuns()).toEqual([]);
    expect(await backend.listActiveRuns()).toEqual([]);
    expect(await outside()).toBe(0);
    expect(await backend.listNotifications()).toEqual([]);

    const file = { kind: 'file' as const, what: 'You saved a file' };
    const text = anna.suggestion?.acts[0]?.text ?? '';
    backend.alongside.found(anna.id, { ...file, text, place: '/work/done/anna.pdf.txt' });
    backend.alongside.found(ben.id, { ...file, text: 'No', place: '/work/done/ben.txt' });
    await backend.answerAlongside(observation.id, cleo.id, { say: 'nothing' });
    const now = await view(observation.id);
    expect(now.items.map(({ verdict }) => verdict)).toEqual([
      'falseAlarm',
      'different',
      'same',
    ]);
    expect(now.counts).toMatchObject({ items: 3, same: 1, different: 1, falseAlarm: 1 });

    // It was taken for the wrong item, and can still belong to another one.
    await backend.answerAlongside(observation.id, ben.id, { say: 'noneOfThese' });
    const after = await view(observation.id);
    const again = after.items.find(({ id }) => id === ben.id);
    expect(again?.did).toBeUndefined();
    expect(again?.not).toHaveLength(1);
    expect(after.observation.loose?.map(({ text: own }) => own)).toEqual(['No']);
  });

  it('holds back what a workflow below would do', async () => {
    const below = flow('below', [save], ['fileNames']);
    const step = below.nodes[1];
    if (step?.config.file) step.config.file.text = '{{input.fileNames}}';
    await backend.saveWorkflow({ ...below, name: 'Below' });
    const each = node('each', 'workflow', {
      workflowId: 'below',
      workflowInputs: { fileNames: '{{input.fileNames}}' },
    });
    await backend.saveWorkflow(flow('letters', [each], ['fileNames']));
    const { observation } = await begin();
    backend.alongside.arrive('letters', { name: 'a.pdf' });
    const [item] = await over(observation.id);
    expect(item?.suggestion?.acts).toMatchObject([{ kind: 'file', text: 'a.pdf' }]);
    expect(await outside()).toBe(0);
    expect(await backend.listRuns()).toEqual([]);
  });

  it('waits when the workflow is another one, and asks again', async () => {
    const { observation } = await begin();
    backend.alongside.arrive('letters', { name: 'a.pdf' });
    await over(observation.id);
    const other = letters();
    const step = other.nodes[1];
    if (step) step.config.prompt = 'Now {{input.fileNames}}';
    await backend.saveWorkflow(other);
    backend.alongside.arrive('letters', { name: 'b.pdf' });
    expect((await view(observation.id)).observation.stage).toBe('changed');
    const on = await begin(planOf(), true);
    expect(on.observation).toMatchObject({ id: observation.id, version: 2 });
    await over(observation.id);
    const { counts, items } = await view(observation.id);
    expect(counts).toMatchObject({ items: 1, earlier: 1 });
    expect(items[0]).toMatchObject({ name: 'b.pdf', state: 'ready', version: 2 });
  });

  it('waits when more may leave this computer than at the yes', async () => {
    await backend.savePrivacyDefault({ mayLeave: 'hide', openFiles: true });
    const { notes } = await backend.alongsideTerms(planOf());
    expect(notes[0]).toContain('“Hide personal data first” counts here too');
    const { observation } = await begin();
    await backend.savePrivacyDefault({ mayLeave: 'everything' });
    backend.alongside.arrive('letters', { name: 'a.pdf' });
    expect((await view(observation.id)).observation.stage).toBe('changed');
  });

  it('stops asking at the limit, and says so once', async () => {
    const { observation } = await begin(planOf({}, { maxAttempts: 1 }));
    for (const name of ['a', 'b']) backend.alongside.arrive('letters', { name });
    await over(observation.id);
    const { counts, observation: seen } = await view(observation.id);
    expect(seen).toMatchObject({ stage: 'limit', attempts: 1 });
    expect(counts.preparing).toBe(1);
    await backend.listAlongside();
    const told = await backend.listNotifications();
    expect(told).toHaveLength(1);
    expect(told[0]?.body).toContain('The limit that you set is used up');
  });

  it('keeps their version as an example, and only with an answer', async () => {
    const { observation } = await begin();
    backend.alongside.arrive('letters', { name: 'a.pdf' });
    const [item] = await over(observation.id);
    const itemId = item?.id ?? '';
    await expect(backend.keepAlongsideExample(observation.id, itemId)).rejects.toThrow(
      'Say first what you did',
    );
    const say = { say: 'different', text: 'My letter' } as const;
    const answered = await backend.answerAlongside(observation.id, itemId, say);
    expect(answered.verdict).toBe('different');
    const example = await backend.keepAlongsideExample(observation.id, itemId);
    expect(example.expected.actions[0]).toMatchObject({
      nodeId: 'save',
      text: 'My letter',
    });
    expect(example.note).toContain('while Orchevia worked alongside you');
    const twice = await backend.keepAlongsideExample(observation.id, itemId);
    expect(twice.id).toBe(example.id);
    expect(await backend.listExamples('letters')).toHaveLength(1);
  });

  it('stops, and discards for good', async () => {
    const { observation } = await begin();
    backend.alongside.arrive('letters', { name: 'a.pdf' });
    await over(observation.id);
    const stopped = await backend.stopAlongside(observation.id);
    expect(stopped.observation.stage).toBe('stopped');
    backend.alongside.arrive('letters', { name: 'b.pdf' });
    expect((await view(observation.id)).items).toHaveLength(1);
    expect(await backend.discardAlongside(observation.id)).toBe(true);
    expect(await backend.getAlongside(observation.id)).toBeNull();
    expect(JSON.stringify(localStorage)).not.toContain('a.pdf');
    expect(await backend.discardAlongside(observation.id)).toBe(false);
  });

  it('goes with its workflow', async () => {
    await begin();
    await backend.deleteWorkflow('letters');
    expect(await backend.listAlongside()).toEqual([]);
  });

  it('gives no permission when it is turned on', async () => {
    const { observation } = await begin();
    backend.alongside.arrive('letters', { name: 'a.pdf' });
    await over(observation.id);
    const watcher = { ...folder, id: 'real', enabled: true };
    await expect(backend.handOverAlongside(observation.id, 'real', true)).rejects.toThrow(
      'belongs to another workflow',
    );
    const saved = await backend.saveWatcher(watcher);
    expect(saved.approvedRisks).toBeUndefined();
    // An automation that works for real ends the comparison by itself.
    expect((await view(observation.id)).observation).toMatchObject({
      stage: 'stopped',
      endedWhy: expect.stringContaining('“Letters”') as string,
    });
    const { observation: seen } = await backend.handOverAlongside(
      observation.id,
      'real',
      false,
    );
    expect(seen).toMatchObject({ stage: 'stopped', turnedOn: 'real' });
    expect(seen.endedWhy).toBeUndefined();
    expect(await backend.standingApprovals('letters')).toEqual([]);
  });

  it('takes pasted texts', async () => {
    await backend.saveWorkflow(
      flow('letters', [think('Answer {{input.mailText}}')], ['mailText']),
    );
    const { watcher: _none, ...plan } = planOf({}, { paste: 'mailText' });
    const { observation } = await begin(plan);
    await expect(backend.pasteAlongside(observation.id, '  ')).rejects.toThrow(
      'Paste a text first.',
    );
    await backend.pasteAlongside(observation.id, 'Hello\nWhere is my order?');
    const [item] = await over(observation.id);
    expect(item).toMatchObject({ name: 'Hello', verdict: 'open' });
    expect(item?.inputs).toMatchObject({ watcherKind: 'NewMail' });
    expect(item?.suggestion?.acts[0]?.kind).toBe('result');
  });

  it('is still there after a reload', async () => {
    const { observation } = await begin();
    backend.alongside.arrive('letters', { name: 'a.pdf' });
    await over(observation.id);
    const again = __setMockBackendForTests();
    expect((await again.getAlongside(observation.id))?.items).toHaveLength(1);
  });
});
