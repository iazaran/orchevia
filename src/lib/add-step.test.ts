import { describe, expect, it } from 'vitest';
import {
  resultBefore,
  insertStep,
  placeOnEdge,
  stepPlaces,
  usualPlace,
  type NewStep,
  type StepPlace,
} from './add-step';
import { findChoices, materialAt, ownWords, STEP_CHOICES, stepOf } from './step-choices';
import {
  createEmptyWorkflow,
  NODE_KIND_META,
  validateWorkflowLocal,
  type NodeKind,
  type Workflow,
} from './workflow';

const FREE = { x: 900, y: 900 };
const placeOf = (wf: Workflow, id: string): StepPlace => {
  const place = stepPlaces(wf).find((p) => p.id === id);
  if (place === undefined) throw new Error(`no place ${id}`);
  return place;
};
const step = (label: string, kind: NodeKind = 'wait'): NewStep => ({
  kind,
  label,
  config: kind === 'wait' ? { waitSecs: 60 } : {},
});
/** Adds the choices one after the other, each at its usual place. */
function build(ids: string[], from = createEmptyWorkflow('Built')): Workflow {
  let selected: string | null = null;
  let wf = from;
  for (const id of ids) {
    const choice = STEP_CHOICES.find((c) => c.id === id);
    if (choice === undefined) throw new Error(`no choice ${id}`);
    const place = usualPlace(wf, stepPlaces(wf), selected);
    const added = insertStep(
      wf,
      stepOf(choice, materialAt(wf, place), 'agent-1'),
      place,
      FREE,
    );
    wf = added.workflow;
    selected = added.id;
  }
  return wf;
}
const lines = (wf: Workflow): string[] => {
  const name = (id: string): string =>
    wf.nodes.find((n) => n.id === id)?.label ?? `? ${id}`;
  return wf.edges
    .map((e) => `${name(e.source)} >${e.label ?? ''}> ${name(e.target)}`)
    .sort();
};

describe('a new step finds its place', () => {
  it('goes between two steps and moves the later ones down', () => {
    const wf = build(['page', 'sum-up', 'tell']);
    expect(lines(wf)).toEqual(
      [
        'Start >> Read a web page',
        'Read a web page >> Sum it up',
        'Sum it up >> Tell me',
        'Tell me >> End',
      ].sort(),
    );
    const heights = ['Start', 'Read a web page', 'Sum it up', 'Tell me', 'End'].map(
      (label) => wf.nodes.find((n) => n.label === label)?.position.y ?? NaN,
    );
    for (let i = 1; i < heights.length; i += 1)
      expect((heights[i] ?? 0) - (heights[i - 1] ?? 0)).toBeGreaterThanOrEqual(160);
  });

  it('gives steps names people recognise, also twice and in any script', () => {
    const start = createEmptyWorkflow('Names');
    const at = usualPlace(start, stepPlaces(start), null);
    const one = insertStep(start, step('Größe prüfen'), at, FREE);
    expect(one.id).toBe('gro-e-prufen');
    const two = insertStep(one.workflow, step('Größe prüfen'), null, FREE);
    expect(two.id).toBe('gro-e-prufen-2');
    expect(insertStep(start, step('天気'), at, FREE).id).toBe('wait');
    const long = insertStep(
      start,
      step('Compare the prices of all my rooms with last week'),
      at,
      FREE,
    ).id;
    expect(long).toBe('compare-the-prices-of-all-my');
  });

  it('gives a new condition both ways, so that nothing is left to connect', () => {
    const wf = build(['page', 'tell']);
    const before = placeOf(wf, 'read-a-web-page');
    const added = insertStep(wf, step('Which way?', 'condition'), before, FREE).workflow;
    expect(lines(added)).toEqual(
      [
        'Start >> Read a web page',
        'Read a web page >> Which way?',
        'Which way? >true> Tell me',
        'Which way? >false> End',
        'Tell me >> End',
      ].sort(),
    );
    const no = placeOf(added, 'which-way:false');
    const both = insertStep(added, step('Later'), no, FREE).workflow;
    expect(lines(both)).toContain('Which way? >false> Later');
    expect(lines(both)).toContain('Later >> End');
    expect(lines(both)).toContain('Which way? >true> Tell me');
  });

  it('adds what happens when a step does not work beside the normal way', () => {
    const wf = build(['page', 'tell']);
    const added = insertStep(
      wf,
      step('Say so', 'message'),
      placeOf(wf, 'read-a-web-page:failure'),
      FREE,
    );
    expect(lines(added.workflow)).toEqual(
      [...lines(wf), 'Read a web page >failure> Say so', 'Say so >> End'].sort(),
    );
    const x = (id: string): number | undefined =>
      added.workflow.nodes.find((n) => n.id === id)?.position.x;
    expect(x(added.id)).toBeGreaterThan(x('tell-me') ?? Infinity);
    // Nothing else moved.
    for (const node of wf.nodes) expect(added.workflow.nodes).toContainEqual(node);
  });

  it('goes on one connection only, and keeps its label', () => {
    const wf = build(['page', 'two-ways', 'tell']);
    const edge = wf.edges.find((e) => e.label === 'true');
    const place = placeOnEdge(wf, edge?.id ?? '');
    expect(place?.text).toBe('Between “Which way?” and “Tell me”, if yes');
    const added = insertStep(wf, step('Pause'), place, FREE).workflow;
    expect(lines(added)).toContain('Which way? >true> Pause');
    expect(lines(added)).toContain('Pause >> Tell me');
    expect(placeOnEdge(wf, 'gone')).toBeNull();
  });

  it('stands alone when nobody says where', () => {
    const wf = createEmptyWorkflow('Alone');
    const added = insertStep(wf, step('Loose'), null, FREE).workflow;
    expect(added.edges).toEqual(wf.edges);
    expect(added.nodes.at(-1)?.position).toEqual(FREE);
  });

  it('never lies on another step, and goes sideways in a sideways drawing', () => {
    const wf = createEmptyWorkflow('Sideways');
    const [start, end] = wf.nodes;
    if (start === undefined || end === undefined) throw new Error('fixture');
    end.position = { x: 360, y: 80 };
    const { workflow: added, id } = insertStep(
      wf,
      step('Between'),
      usualPlace(wf, stepPlaces(wf), null),
      FREE,
      true,
    );
    const at = (nodeId: string): { x: number; y: number } | undefined =>
      added.nodes.find((n) => n.id === nodeId)?.position;
    expect(at(id)).toEqual({ x: 360, y: 80 });
    expect(at(end.id)).toEqual({ x: 640, y: 80 });
  });

  it('offers the free way of a condition first, and the last place without a selection', () => {
    const wf = build(['page', 'two-ways']);
    wf.edges = wf.edges.filter((e) => e.label !== 'false');
    expect(usualPlace(wf, stepPlaces(wf), 'which-way')?.id).toBe('which-way:false');
    const plain = build(['page', 'tell']);
    expect(usualPlace(plain, stepPlaces(plain), null)?.id).toBe('tell-me');
    const end = plain.nodes.find((n) => n.type === 'end')?.id ?? '';
    expect(usualPlace(plain, stepPlaces(plain), end)?.id).toBe('tell-me');
    plain.edges = [];
    expect(usualPlace(plain, stepPlaces(plain), null)?.moves).toEqual([]);
  });
});

describe('a new step already uses what came before', () => {
  it('takes the nearest result, past steps that have none', () => {
    const wf = build(['page', 'sum-up', 'ask-me', 'tell']);
    expect(wf.nodes.find((n) => n.id === 'sum-it-up')?.config.prompt).toContain(
      '{{node.read-a-web-page.output}}',
    );
    expect(wf.nodes.find((n) => n.id === 'tell-me')?.config.message).toBe(
      '{{node.sum-it-up.output}}',
    );
  });

  it('decides on a yes or no, and goes on with the text itself', () => {
    const wf = build(['page', 'write', 'check', 'two-ways', 'tell']);
    expect(wf.nodes.find((n) => n.id === 'which-way')?.config.condition?.clauses).toEqual(
      [{ left: 'node.check-it.output', op: 'equals', right: 'PASS', strict: true }],
    );
    expect(wf.nodes.find((n) => n.id === 'tell-me')?.config.message).toBe(
      '{{node.write-a-text.output}}',
    );
  });

  it('takes what the workflow is started with when nothing came before', () => {
    const start = createEmptyWorkflow('Mail');
    start.inputs = [{ name: 'mailSubject', label: 'Subject' }, { name: 'mailText' }];
    const wf = build(['sum-up'], start);
    expect(wf.nodes.at(-1)?.config.prompt).toMatch(
      /Subject: {{input\.mailSubject}}\nmailText: {{input\.mailText}}$/,
    );
    start.inputs = [{ name: 'url' }];
    expect(materialAt(start, usualPlace(start, stepPlaces(start), null)).text).toBe(
      '{{input.url}}',
    );
  });

  it('says which step did not work instead of using its result', () => {
    const wf = build(['page', 'sum-up']);
    const material = materialAt(wf, placeOf(wf, 'sum-it-up:failure'));
    expect(material).toMatchObject({
      text: '{{node.read-a-web-page.output}}',
      failed: 'Sum it up',
    });
    const tell = STEP_CHOICES.find((c) => c.id === 'tell');
    expect(tell?.config(material).message).toBe(
      '“Sum it up” did not work in {{workflow.name}}.',
    );
  });

  it('never uses a result that a condition which failed has skipped', () => {
    const at = { x: 0, y: 0 };
    const wf = createEmptyWorkflow('Checks');
    const start = wf.nodes.find((node) => node.type === 'start');
    wf.nodes.push(
      { id: 'big', type: 'condition', position: at, config: {} },
      { id: 'write', type: 'agent', position: at, config: { prompt: 'Write' } },
      { id: 'tell', type: 'message', position: at, config: {} },
    );
    wf.edges = [
      { id: 'a', source: start?.id ?? '', target: 'big' },
      { id: 'b', source: 'big', target: 'write', label: 'true' },
      { id: 'c', source: 'write', target: 'tell' },
    ];
    const before = (): string | undefined => resultBefore(wf, placeOf(wf, 'tell'))?.id;
    expect(before()).toBe('write');
    // Now the message is also sent when the comparison did not work.
    wf.edges.push({ id: 'd', source: 'big', target: 'tell', label: 'failure' });
    expect(before()).toBeUndefined();
  });

  it('says the same for a step on the way of a failure', () => {
    const wf = build(['page', 'sum-up']);
    const handled = insertStep(
      wf,
      step('Say so', 'message'),
      placeOf(wf, 'sum-it-up:failure'),
      FREE,
    ).workflow;
    const way = handled.edges.find((edge) => edge.label === 'failure');
    const place = placeOnEdge(handled, way?.id ?? '');
    expect(materialAt(handled, place)).toMatchObject({
      text: '{{node.read-a-web-page.output}}',
      failed: 'Sum it up',
    });
  });

  it('offers no way after a no, because that ends the run', () => {
    const wf = build(['page', 'ask-me']);
    expect(stepPlaces(wf).filter((p) => p.text.startsWith('If “')).length).toBe(1);
  });

  it('uses only a result that every way to the new step has', () => {
    const wf = build(['page', 'two-ways', 'sum-up']);
    const sumUp = wf.nodes.find((n) => n.label === 'Sum it up');
    const end = wf.nodes.find((n) => n.type === 'end');
    if (sumUp === undefined || end === undefined) throw new Error('fixture');
    // Yes sums up first, no goes straight on. Both meet again.
    const joined = insertStep(wf, step('Pause'), placeOf(wf, sumUp.id), FREE);
    for (const edge of joined.workflow.edges)
      if (edge.label === 'false') edge.target = joined.id;
    const after = joined.workflow;
    expect(materialAt(after, placeOf(after, sumUp.id)).text).toBe(
      `{{node.${sumUp.id}.output}}`,
    );
    expect(materialAt(after, placeOf(after, joined.id)).text).toBe('');
    // A step before the fork has one, whichever way it went.
    after.nodes = after.nodes.map((n) =>
      n.id === sumUp.id ? { ...n, type: 'wait', config: { waitSecs: 5 } } : n,
    );
    expect(materialAt(after, placeOf(after, joined.id)).text).toBe(
      '{{node.read-a-web-page.output}}',
    );
    // Nor when it is there only because another step did not work.
    const plain = build(['page', 'sum-up', 'wait']);
    const wait = plain.nodes.find((n) => n.type === 'wait')?.id ?? '';
    const failed = insertStep(
      plain,
      step('Pause more'),
      placeOf(plain, 'sum-it-up:failure'),
      FREE,
    );
    for (const edge of failed.workflow.edges)
      if (edge.source === failed.id) edge.target = wait;
    expect(materialAt(failed.workflow, placeOf(failed.workflow, wait)).text).toBe('');
    expect(materialAt(plain, placeOf(plain, wait)).text).toBe(
      '{{node.sum-it-up.output}}',
    );
  });

  it('does not take a step that nothing leads to', () => {
    const wf = build(['wait', 'sum-up']);
    const [wait, sumUp] = ['wait', 'agent'].map((type) =>
      wf.nodes.find((n) => n.type === type),
    );
    const end = wf.nodes.find((n) => n.type === 'end');
    if (wait === undefined || sumUp === undefined || end === undefined)
      throw new Error('fixture');
    // Both lead to the pause, but only the first one is ever reached.
    wf.edges = wf.edges.filter((e) => e.target !== sumUp.id && e.source !== sumUp.id);
    const next = { ...wait, id: 'next' };
    wf.nodes.push(next);
    wf.edges.push(
      { id: 'a', source: wait.id, target: 'next', label: 'done' },
      { id: 'b', source: sumUp.id, target: 'next' },
      { id: 'c', source: 'next', target: end.id },
    );
    expect(materialAt(wf, placeOf(wf, 'next')).text).toBe('');
  });

  it('needs only what a person must decide', () => {
    // What is still open is a place, an address or a name, never a connection.
    const wf = build(['entries', 'only-new', 'sum-up', 'ask-me', 'save', 'tell']);
    const codes = validateWorkflowLocal(wf)
      .filter((issue) => issue.severity === 'error')
      .map((issue) => `${issue.nodeId ?? ''} ${issue.code}`);
    expect(codes).toEqual(['newest-posts http-invalid']);
  });
});

describe('the choices', () => {
  it('cover every kind of step that can be added, each with its own name', () => {
    const kinds = new Set(STEP_CHOICES.map((c) => c.kind));
    expect(
      (Object.keys(NODE_KIND_META) as NodeKind[]).filter(
        (k) => k !== 'start' && k !== 'end' && !kinds.has(k),
      ),
    ).toEqual([]);
    expect(new Set(STEP_CHOICES.map((c) => c.id)).size).toBe(STEP_CHOICES.length);
    expect(new Set(STEP_CHOICES.map((c) => c.title)).size).toBe(STEP_CHOICES.length);
  });

  it.each([
    ['send me a mail', 'tell'],
    ['summary', 'sum-up'],
    ['summarize', 'sum-up'],
    ['youtube', 'entries'],
    ['youtube videos', 'entries'],
    ['excel', 'add-row'],
    ['table of invoices', 'keep-records'],
    ['no duplicates', 'keep-records'],
    ['approval', 'ask-me'],
    ['Übersetzen translate', 'translate'],
    ['if', 'two-ways'],
    ['delay', 'wait'],
    ['pdf invoice facts', 'facts'],
    ['mcp', 'app'],
    ['notion', 'service'],
    ['read e-invoice', 'read-invoice'],
    ['factur-x', 'read-invoice'],
    ['validate invoice', 'check-invoice'],
    ['create invoice', 'make-invoice'],
    ['send invoice', 'send-invoice'],
    ['every item', 'each'],
  ])('finds “%s”', (query, id) => {
    expect(findChoices(query).choices[0]?.id).toBe(id);
  });

  it('says when it does not know all of the words', () => {
    expect(findChoices('').choices).toHaveLength(STEP_CHOICES.length);
    expect(findChoices('sum up')).toMatchObject({ known: true });
    expect(findChoices('compare two contracts')).toMatchObject({ known: false });
    expect(findChoices('zzzz').choices).toEqual([]);
  });

  it('turns own words into an AI step that has the material', () => {
    const wf = build(['page']);
    const place = placeOf(wf, 'read-a-web-page');
    const made = ownWords(
      '  compare the prices with last week and tell me what changed ',
      materialAt(wf, place),
      'agent-1',
    );
    expect(made).toEqual({
      kind: 'agent',
      label: 'Compare the prices with last week and t…',
      config: {
        agentProfileId: 'agent-1',
        prompt:
          'compare the prices with last week and tell me what changed\n\n{{node.read-a-web-page.output}}',
      },
    });
  });
});
