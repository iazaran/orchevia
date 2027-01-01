import { describe, expect, it, vi } from 'vitest';
import templates from './builtin-templates.json';
import { insertStep, placeOnEdge, stepPlaces, type NewStep } from './add-step';
import {
  copiedStepLabel,
  copyInPlan,
  deleteSteps,
  moveInPlan,
  moveProblem,
  placeInGap,
  planOf,
  type Plan,
  type PlanGap,
  type PlanLine,
} from './plan';
import { validateWorkflowLocal, type NodeKind, type Workflow } from './workflow';

/** `a>b:yes` is a connection; a name that ends with `?` is a question. */
function flow(...lines: string[]): Workflow {
  const edges = lines.map((line, index) => {
    const [way = '', label] = line.split(':');
    const [source = '', target = ''] = way.split('>');
    return {
      id: `e${String(index)}`,
      source,
      target,
      ...(label !== undefined && { label }),
    };
  });
  const names = [...new Set(edges.flatMap(({ source, target }) => [source, target]))];
  const kind = (name: string): NodeKind =>
    name === 'start'
      ? 'start'
      : name.startsWith('end')
        ? 'end'
        : name.endsWith('?')
          ? 'condition'
          : 'agent';
  return {
    schemaVersion: 6,
    id: 'w',
    name: 'W',
    nodes: names.map((name, index) => ({
      id: name,
      type: kind(name),
      label: name,
      position: { x: 0, y: index * 160 },
      config: kind(name) === 'agent' ? { prompt: 'Do it' } : {},
    })),
    edges,
  };
}

/** The plan as a person reads it. */
function read(plan: Plan): string[] {
  const say = (list: PlanLine[], deep: string): string[] =>
    list.flatMap((line) => {
      if (line.kind === 'end') return [`${deep}done`];
      if (line.kind === 'goTo')
        return [`${deep}${line.back ? 'back to' : 'on with'} ${line.id}`];
      const on = line.on === undefined ? '' : ` (${line.on} goes on)`;
      return [
        `${deep}${String(line.number)} ${line.id}${on}`,
        ...line.ways.flatMap((way) => [
          `${deep}  ${way.when}:${way.lines.length > 0 ? '' : way.ends ? ' ends' : ' goes on'}`,
          ...say(way.lines, `${deep}    `),
        ]),
      ];
    });
  return say(plan.lines, '');
}

const step: NewStep = { kind: 'agent', label: 'New', config: { prompt: 'x' } };
const put = (workflow: Workflow, gap: PlanGap): Workflow => {
  const place = placeInGap(workflow, gap, stepPlaces(workflow));
  if (place === null) throw new Error('This gap has a place.');
  return insertStep(workflow, step, place, { x: 0, y: 0 }).workflow;
};
const ways = (workflow: Workflow): string[] =>
  workflow.edges
    .map(({ source, target, label }) => `${source}>${target}${label ? `:${label}` : ''}`)
    .sort();
const lineOf = (plan: Plan, id: string): PlanLine => {
  const look = (list: PlanLine[]): PlanLine | undefined => {
    for (const line of list) {
      if (line.id === id && line.kind !== 'goTo') return line;
      if (line.kind !== 'step') continue;
      const found = look(line.ways.flatMap((way) => way.lines));
      if (found) return found;
    }
    return undefined;
  };
  const found = look(plan.lines);
  if (found === undefined) throw new Error(`${id} is in the plan.`);
  return found;
};

describe('the plan of a workflow', () => {
  it('reads one step after the other', () => {
    expect(read(planOf(flow('start>a', 'a>b', 'b>end')))).toEqual(['1 a', '2 b', 'done']);
  });

  it('shows both answers, and goes on where they meet', () => {
    const plan = planOf(
      flow('start>q?', 'q?>a:true', 'q?>b:false', 'a>c', 'b>c', 'c>end'),
    );
    expect(read(plan)).toEqual([
      '1 q?',
      '  yes:',
      '    2 a',
      '  no:',
      '    3 b',
      '4 c',
      'done',
    ]);
  });

  it('keeps the rest on one level when the other answer only ends', () => {
    const plan = planOf(
      flow('start>a?', 'a?>b?:yes', 'a?>end:no', 'b?>end:yes', 'b?>c:no', 'c>end'),
    );
    expect(read(plan)).toEqual([
      '1 a? (yes goes on)',
      '  no: ends',
      '2 b? (no goes on)',
      '  yes: ends',
      '3 c',
      'done',
    ]);
  });

  it('says where a missing answer stops, and gives it a place', () => {
    const workflow = flow('start>q?', 'q?>a:true', 'a>end');
    const plan = planOf(workflow);
    expect(read(plan)).toEqual(['1 q? (yes goes on)', '  no: ends', '2 a', 'done']);
    const line = lineOf(plan, 'q?');
    const gap = line.kind === 'step' ? line.ways[0]?.gap : null;
    if (!gap) throw new Error('The answer has a place.');
    expect(ways(put(workflow, gap))).toEqual(
      ['a>end', 'new>end', 'q?>a:true', 'q?>new:false', 'start>q?'].sort(),
    );
  });

  it('shows what happens when a step does not work, right under it', () => {
    const plan = planOf(flow('start>a', 'a>b', 'a>f:failure', 'f>c', 'b>c', 'c>end'));
    expect(read(plan)).toEqual([
      '1 a',
      '  failed:',
      '    2 f',
      '    on with c',
      '3 b',
      '4 c',
      'done',
    ]);
  });

  it('shows a way back', () => {
    const plan = planOf(
      flow(
        'start>write',
        'write>good?',
        'good?>send:true',
        'good?>write:false',
        'send>end',
      ),
    );
    expect(read(plan)).toEqual([
      '1 write',
      '2 good?',
      '  yes: goes on',
      '  no:',
      '    back to write',
      '3 send',
      'done',
    ]);
  });

  it('shows what runs at the same time', () => {
    const plan = planOf(flow('start>a', 'a>b', 'a>c', 'b>d', 'c>d', 'd>end'));
    expect(read(plan)).toEqual([
      '1 a',
      '  also:',
      '    2 b',
      '  also:',
      '    3 c',
      '4 d',
      'done',
    ]);
  });

  it('names a step again instead of showing it twice', () => {
    const plan = planOf(
      flow('start>q?', 'q?>a:true', 'q?>r?:false', 'r?>a:true', 'r?>end2:false', 'a>end'),
    );
    expect(read(plan)).toEqual([
      '1 q?',
      '  yes:',
      '    2 a',
      '    done',
      '  no:',
      '    3 r? (yes goes on)',
      '      no: ends',
      '    on with a',
    ]);
  });

  it('lists steps that nothing leads to', () => {
    const plan = planOf(flow('start>a', 'a>end', 'x>y'));
    expect(plan.loose).toEqual(['x', 'y']);
  });

  it('ends for steps that go round without the start', () => {
    // Nothing leads to a, b and x, so no way back among them is known.
    const workflow = flow('start>end', 'a>b', 'b>a', 'x>a', 'x>end');
    const plan = planOf(workflow);
    expect(read(plan)).toEqual(['done']);
    expect([...plan.loose].sort()).toEqual(['a', 'b', 'x']);
    expect([...deleteSteps(workflow, ['x']).gone]).toEqual(['x']);
  });

  it('shows every step of every ready-made workflow once', () => {
    for (const { workflow, name } of templates as unknown as {
      name: string;
      workflow: Workflow;
    }[]) {
      const plan = planOf(workflow);
      expect(plan.loose, name).toEqual([]);
      expect(plan.numbers.size, name).toBe(
        workflow.nodes.filter(({ type }) => type !== 'start' && type !== 'end').length,
      );
    }
  });
});

describe('changing the plan', () => {
  const meet = flow('start>q?', 'q?>a:true', 'q?>b:false', 'a>c', 'b>c', 'c>end');

  it('puts a step between two others, and behind both answers', () => {
    const line = flow('start>a', 'a>b', 'b>end');
    const gap = lineOf(planOf(line), 'b').gap;
    if (gap === null) throw new Error('There is a place before b.');
    expect(ways(put(line, gap))).toEqual(['a>new', 'b>end', 'new>b', 'start>a']);

    const both = lineOf(planOf(meet), 'c').gap;
    if (both === null) throw new Error('There is a place before c.');
    expect(both.fork).toBe('q?');
    expect(ways(put(meet, both))).toEqual(
      ['a>new', 'b>new', 'c>end', 'new>c', 'q?>a:true', 'q?>b:false', 'start>q?'].sort(),
    );
  });

  it('puts a step behind both answers when one of them passes by', () => {
    const inner = flow(
      'start>q?',
      'q?>r?:true',
      'r?>a:true',
      'r?>c:false',
      'a>c',
      'q?>b:false',
      'b>c',
      'c>end',
    );
    const gap = lineOf(planOf(inner), 'c').gap;
    if (gap === null) throw new Error('There is a place before c.');
    const after = put(inner, gap);
    // Nothing goes past the new step.
    expect(after.edges.filter((edge) => edge.target === 'c')).toHaveLength(1);
  });

  it('deletes a step and closes the gap', () => {
    const line = flow('start>a', 'a>b', 'b>end');
    expect([...deleteSteps(line, ['a']).gone]).toEqual(['a']);
    expect(ways(deleteSteps(line, ['a']).workflow)).toEqual(['b>end', 'start>b']);
  });

  it('deletes a question with the steps under it, and goes on after them', () => {
    expect([...deleteSteps(meet, ['q?']).gone].sort()).toEqual(['a', 'b', 'q?']);
    expect(ways(deleteSteps(meet, ['q?']).workflow)).toEqual(['c>end', 'start>c']);
  });

  it('lets the run fail again when nothing is left to do about a failure', () => {
    const line = flow('start>a', 'a>b', 'a>tell:failure', 'b>end', 'tell>end');
    const { gone, workflow } = deleteSteps(line, ['tell']);
    expect([...gone]).toEqual(['tell']);
    expect(ways(workflow)).toEqual(['a>b', 'b>end', 'start>a']);
    // What comes after both ways is still there, and so is one of two steps.
    const meet = flow('start>a', 'a>b', 'a>tell:failure', 'tell>b', 'b>end');
    expect(ways(deleteSteps(meet, ['tell']).workflow)).toContain('a>b:failure');
    const two = flow('start>a', 'a>end', 'a>tell:failure', 'tell>log', 'log>end');
    expect(ways(deleteSteps(two, ['tell']).workflow)).toContain('a>log:failure');
    // A “no” of a person ends the run by itself.
    const nodes = line.nodes.map((node) =>
      node.id === 'a' ? { ...node, type: 'approval' as const, config: {} } : node,
    );
    expect(ways(deleteSteps({ ...line, nodes }, ['tell']).workflow)).toEqual([
      'a>b',
      'b>end',
      'start>a',
    ]);
  });

  it('keeps the steps that follow when a step with a way for failure goes', () => {
    const workflow = flow('start>a', 'a>b', 'a>f:failure', 'f>c', 'b>c', 'c>end');
    expect([...deleteSteps(workflow, ['a']).gone].sort()).toEqual(['a', 'f']);
    expect(ways(deleteSteps(workflow, ['a']).workflow)).toEqual([
      'b>c',
      'c>end',
      'start>b',
    ]);
  });

  const again = flow(
    'start>write',
    'write>review',
    'review>good?',
    'good?>send:true',
    'good?>fix:false',
    'fix>write',
    'send>end',
  );

  it('still goes back when the step before it goes', () => {
    expect(deleteSteps(again, ['fix']).back).toEqual([]);
    const less = deleteSteps(again, ['fix']).workflow;
    expect(ways(less)).toEqual(
      ['good?>send:true', 'good?>write:false', 'review>good?', 'send>end'].concat([
        'start>write',
        'write>review',
      ]),
    );
    expect(read(planOf(less))).toContain('    back to write');
  });

  it('says when a step goes that alone led back', () => {
    const round = flow(
      'start>good?',
      'good?>send:true',
      'good?>fix:false',
      'fix>good?',
      'send>end',
    );
    // Without it the question would only ask itself again.
    expect(deleteSteps(round, ['fix']).back).toEqual(['good?']);
    expect(ways(deleteSteps(round, ['fix']).workflow)).toContain('good?>end:false');
    const both = flow('start>a', 'a>b', 'b>a', 'b>c', 'c>end');
    expect(deleteSteps(both, ['b']).back).toEqual(['a']);
    expect(deleteSteps(both, ['c']).back).toEqual([]);
  });

  it('keeps what follows when a question goes that led back', () => {
    expect([...deleteSteps(again, ['good?']).gone].sort()).toEqual(['fix', 'good?']);
    expect(ways(deleteSteps(again, ['good?']).workflow)).toEqual([
      'review>send',
      'send>end',
      'start>write',
      'write>review',
    ]);
  });

  it('names the answer of a place for a new step', () => {
    const workflow = flow('start>q?', 'q?>end:true', 'q?>end:false', 'a>end:failure');
    const text = (edge: string): string | undefined =>
      placeInGap(workflow, { edges: [edge] }, stepPlaces(workflow))?.text;
    expect(text('e1')).toBe('Between “q?” and “end”, if yes');
    expect(text('e2')).toBe('Between “q?” and “end”, if no');
    expect(text('e3')).toBe('Between “a” and “end”, if it does not work');
    expect(placeOnEdge(workflow, 'e2')?.text).toBe(text('e2'));
  });

  it('moves a step only where the result stays right', () => {
    const line = flow('start>a', 'a>b', 'b>c', 'c>end');
    expect(ways(moveInPlan(line, 'b', -1))).toEqual(['a>c', 'b>a', 'c>end', 'start>b']);
    expect(ways(moveInPlan(line, 'b', 1))).toEqual(ways(moveInPlan(line, 'c', -1)));
    expect(moveProblem(line, 'a', -1)).toBe('edge');
    expect(moveProblem(line, 'c', 1)).toBe('edge');
    expect(moveProblem(meet, 'a', -1)).toBe('way');
    const uses: Workflow = {
      ...line,
      nodes: line.nodes.map((node) =>
        node.id === 'b' ? { ...node, config: { prompt: 'Use {{node.a.output}}' } } : node,
      ),
    };
    expect(moveProblem(uses, 'b', -1)).toBe('uses');
    expect(moveProblem(uses, 'b', 1)).toBeNull();
  });

  // A page asks this for every step on every key. When each answer read all steps,
  // a workflow with 60 steps took more than five seconds to open.
  it('looks only at the two steps that would change places', () => {
    const names = Array.from({ length: 40 }, (_, index) => `s${String(index)}`);
    const long = flow(
      'start>s0',
      ...names.slice(1).map((name, index) => `s${String(index)}>${name}`),
      's39>end',
    );
    const read = vi.spyOn(JSON, 'stringify');
    expect(moveProblem(long, 's20', 1)).toBeNull();
    expect(read.mock.calls.length).toBeLessThanOrEqual(1);
    read.mockRestore();
  });

  it('copies a step right behind itself', () => {
    const line = flow('start>a', 'a>b', 'b>end');
    const copied = copyInPlan(line, 'a');
    if (copied === null) throw new Error('A step can be copied.');
    expect(read(planOf(copied.workflow))).toEqual([
      '1 a',
      `2 ${copied.id}`,
      '3 b',
      'done',
    ]);
    expect(copyInPlan(meet, 'q?')).toBeNull();
  });

  it('keeps the shared step, in whatever order the steps are stored', () => {
    for (const order of [
      ['a', 'c', 'b', 'q?', 'start', 'end'],
      ['c', 'b', 'a', 'end', 'q?', 'start'],
      ['b', 'end', 'c', 'start', 'a', 'q?'],
    ]) {
      const nodes = order.flatMap((id) => meet.nodes.filter((node) => node.id === id));
      const { workflow, gone } = deleteSteps({ ...meet, nodes }, ['q?']);
      expect([...gone].sort(), order.join()).toEqual(['a', 'b', 'q?']);
      expect(ways(workflow), order.join()).toEqual(['c>end', 'start>c']);
      expect(read(planOf({ ...meet, nodes })), order.join()).toEqual(read(planOf(meet)));
    }
  });

  it('says which way back goes with a question, and with the step it leads to', () => {
    const retry = flow(
      'start>write',
      'write>good?',
      'good?>send:true',
      'good?>write:false',
      'send>end',
    );
    const question = deleteSteps(retry, ['good?']);
    expect([...question.gone]).toEqual(['good?']);
    expect(question.back).toEqual(['write']);
    expect(ways(question.workflow)).toEqual(['send>end', 'start>write', 'write>send']);
    // The question would only ask itself again.
    expect(deleteSteps(retry, ['write']).back).toEqual(['write']);
    // Another question that leads back does not hide the one that goes.
    const two = flow(
      'start>write',
      'write>good?',
      'good?>short?:true',
      'good?>fix:false',
      'short?>send:true',
      'short?>fix:false',
      'fix>write',
      'send>end',
    );
    expect(deleteSteps(two, ['short?']).back).toEqual(['write']);
    expect([...deleteSteps(two, ['short?']).gone]).toEqual(['short?']);
    // Nobody misses a way between steps that all go.
    const all = deleteSteps(retry, ['write', 'good?']);
    expect(all.back).toEqual([]);
    expect(ways(all.workflow)).toEqual(['send>end', 'start>send']);
  });

  it('deletes several steps at once, and an end or a start that is too many', () => {
    const line = flow('start>a', 'a>b', 'b>c', 'c>end');
    for (const ids of [
      ['a', 'c'],
      ['c', 'a'],
    ])
      expect(ways(deleteSteps(line, ids).workflow)).toEqual(['b>end', 'start>b']);
    // A connection that was chosen with them goes, too.
    expect(ways(deleteSteps(line, ['a'], new Set(['e2'])).workflow)).toEqual([
      'c>end',
      'start>b',
    ]);
    const ends = flow('start>q?', 'q?>end:true', 'q?>end2:false');
    for (const [id, other] of [
      ['end', 'end2'],
      ['end2', 'end'],
    ] as const) {
      const less = deleteSteps(ends, [id]);
      expect([...less.gone]).toEqual([id]);
      expect(ways(less.workflow)).toEqual([
        `q?>${other}:false`,
        `q?>${other}:true`,
        'start>q?',
      ]);
    }
    const second = { ...line.nodes[0], id: 'start2' } as (typeof line.nodes)[number];
    const starts = {
      ...line,
      nodes: [second, ...line.nodes],
      edges: [...line.edges, { id: 'x', source: 'start2', target: 'b' }],
    };
    for (const id of ['start', 'start2'])
      expect([...deleteSteps(starts, [id]).gone], id).toEqual([id]);
  });

  it('takes only the step itself where the start does not lead to it', () => {
    // Without a start, with a second one, and with steps that hang free.
    for (const [lines, id] of [
      [['a>shared', 'shared>end', 'b>shared'], 'a'],
      [['a>b', 'b>c', 'c>end'], 'a'],
      [['q?>a:true', 'q?>b:false', 'a>c', 'b>c', 'c>end'], 'q?'],
      [['start>x', 'x>end', 'a>shared', 'b>shared', 'shared>end'], 'a'],
      [['start>x', 'x>end', 'q?>a:true', 'q?>b:false', 'a>end', 'b>end'], 'q?'],
    ] as const) {
      const workflow = flow(...lines);
      const less = deleteSteps(workflow, [id]);
      expect([...less.gone], lines.join()).toEqual([id]);
      expect(less.back, lines.join()).toEqual([]);
    }
    const two = flow('start>x', 'x>end', 'start2>q?', 'q?>a:true', 'q?>b:false', 'a>end');
    two.nodes = two.nodes.map((node) =>
      node.id === 'start2' ? { ...node, type: 'start', config: {} } : node,
    );
    expect([...deleteSteps(two, ['q?']).gone]).toEqual(['q?']);
  });

  it('keeps a step to which another one leads, also one that hangs free', () => {
    const lines = ['start>q?', 'q?>a:true', 'q?>b:false', 'a>end', 'b>end'];
    expect([...deleteSteps(flow(...lines), ['q?']).gone].sort()).toEqual([
      'a',
      'b',
      'q?',
    ]);
    const { gone, workflow } = deleteSteps(flow(...lines, 'free>a'), ['q?']);
    expect([...gone].sort()).toEqual(['b', 'q?']);
    expect(ways(workflow)).toEqual(['a>end', 'free>a', 'start>end']);
  });

  it('never says that nothing else leads to a step when something does', () => {
    const whole = [
      'start>write',
      'write>good?',
      'good?>short?:true',
      'good?>fix:false',
      'fix>write',
      'short?>send:true',
      'short?>print:false',
      'send>tell',
      'print>tell',
      'send>note:failure',
      'note>end',
      'tell>end',
    ];
    // Every workflow that is left when one or two connections are missing, with
    // its start, without it, and with a second one.
    for (let one = 0; one < whole.length; one += 1)
      for (let two = one; two < whole.length; two += 1)
        for (const kind of ['one', 'none', 'two'] as const) {
          const lines = whole.filter((_, at) => at !== one && at !== two);
          const made = flow(...lines, ...(kind === 'two' ? ['start2>send'] : []));
          const workflow: Workflow = {
            ...made,
            nodes: made.nodes.map((node) =>
              node.id === 'start2'
                ? { ...node, type: 'start', config: {} }
                : node.id === 'start' && kind === 'none'
                  ? { ...node, type: 'agent', config: { prompt: 'Do it' } }
                  : node,
            ),
          };
          for (const { id, type } of workflow.nodes) {
            if (type === 'start' || type === 'end') continue;
            const { gone } = deleteSteps(workflow, [id]);
            const kept = workflow.edges.filter(
              ({ source, target }) =>
                target !== id && gone.has(target) && !gone.has(source),
            );
            expect(kept, `${lines.join()} without ${id}`).toEqual([]);
            if (kind === 'none') expect([...gone]).toEqual([id]);
          }
        }
  });

  /** What goes with one step in the ready-made workflows, and to which step the
   * run does not go back any more. With every other step nothing else goes. */
  const WITH: Record<string, [others: string, back?: string]> = {
    'Review Pull Request: diff': ['revA revB'],
    'Review Pull Request: gate': ['approve note clean'],
    'Run Multi-Agent Review: diff': ['revA revB'],
    'Run Multi-Agent Review: gate': ['triage clean'],
    'Address Review Feedback: gate': ['fix', 'tests'],
    'Ticket to Draft PR: tests': ['rev_fast rev_deep'],
    'Ticket to Draft PR: gate': ['fix', 'tests'],
    'Blog Post from a Brief: gate': ['revise', 'review'],
    'Product Launch Kit: position': ['landing email posts ads'],
    'Research Report with Sources: gate': ['revise', 'check'],
    'Write Anything After a Few Questions: gate': ['revise', 'review'],
    'Motif · AI briefing: changed': ['brief'],
    'Morning News Brief: any': ['brief tell'],
    'A Draft Reply for Every Mail: needs': [
      'urgent ring draft check clear look outlook into ready tell',
    ],
    'A Draft Reply for Every Mail: urgent': ['ring'],
    'A Draft Reply for Every Mail: clear': ['look outlook into ready tell'],
    'A Draft Reply for Every Mail: outlook': ['into ready tell'],
    'Invoices from Mail into a Table: found': ['add line tell'],
    'Tell Me When a Page Shows It: matters': ['tell'],
    'A Welcome Letter for Every Booking: booking': ['ask save'],
    'Is My Website Up?: look': ['today first tell'],
    'Is My Website Up?: first': ['tell'],
    'Answers to Reviews: clear': ['look tell'],
    'New Requests into a Table: found': ['add draft check clear look tell'],
    'New Requests into a Table: clear': ['look tell'],
    'Customer Requests Sorted into a Table: found': ['add line tell'],
    'Questions Your Documents Do Not Answer: any': ['draft tell'],
    'Delivery Notes into a Table: found': ['add line tell'],
    'Tell a Customer about a Delay: clear': ['look tell'],
    'Applications into a Table: found': ['add line tell'],
    'Answers to People Who Applied: clear': ['look tell'],
    'A Job Ad from a Few Facts: clear': ['look tell'],
    'Answer Customer Messages: person': ['polite wait hand check alone ask send'],
    'Answer Customer Messages: polite': ['wait'],
    'Answer Customer Messages: alone': ['ask'],
    'Requests from Messages into a Table: found': ['add line tell'],
    'Reply When We Are Closed: off': ['late night closed again send'],
    'Reply When We Are Closed: late': ['night closed'],
    'Reply When We Are Closed: again': ['send'],
  };

  it('leaves every ready-made workflow whole when any one step goes', () => {
    const met = new Set<string>();
    for (const { workflow, name } of templates as unknown as {
      name: string;
      workflow: Workflow;
    }[])
      for (const node of workflow.nodes) {
        if (node.type === 'start' || node.type === 'end') continue;
        const at = `${name}: ${node.id}`;
        met.add(at);
        const { workflow: less, gone, back } = deleteSteps(workflow, [node.id]);
        // These steps go, and no other one.
        const [others = '', lost] = WITH[at] ?? [];
        const all = new Set([node.id, ...others.split(' ').filter((id) => id !== '')]);
        expect([...gone].sort(), at).toEqual([...all].sort());
        expect(back, at).toEqual(lost === undefined ? [] : [lost]);
        expect(
          less.nodes.map(({ id }) => id),
          at,
        ).toEqual(workflow.nodes.map(({ id }) => id).filter((id) => !all.has(id)));
        // A connection between two steps that stay is the same as before, one
        // that led to the step leads on, all to one place, and none is new.
        const stays = workflow.edges.filter(
          ({ source, target }) => !all.has(source) && !all.has(target),
        );
        expect(
          less.edges.filter(({ id }) => stays.some((edge) => edge.id === id)),
          at,
        ).toEqual(stays);
        const moved = less.edges.filter(
          ({ id }) => !stays.some((edge) => edge.id === id),
        );
        for (const edge of moved) {
          const was = workflow.edges.find(({ id }) => id === edge.id);
          expect({ ...edge, target: node.id }, at).toEqual(was);
        }
        expect(new Set(moved.map(({ target }) => target)).size, at).toBe(1);
        expect(planOf(less).loose, at).toEqual([]);
        const broken = validateWorkflowLocal(less).filter(({ code }) =>
          ['unreachable-node', 'edge-self', 'condition-edges', 'no-path-to-end'].includes(
            code,
          ),
        );
        expect(broken, at).toEqual([]);
        // The order in which the steps are stored changes nothing.
        for (let first = 1; first < workflow.nodes.length; first += 1) {
          const nodes = [
            ...workflow.nodes.slice(first),
            ...workflow.nodes.slice(0, first),
          ].reverse();
          const again = deleteSteps({ ...workflow, nodes }, [node.id]);
          expect([...again.gone].sort(), at).toEqual([...all].sort());
          expect(again.workflow.edges, at).toEqual(less.edges);
        }
      }
    expect(Object.keys(WITH).filter((at) => !met.has(at))).toEqual([]);
  });
});

it('numbers step copies within the limit of a web outline', () => {
  expect(copiedStepLabel('My step', ['My step COPY'])).toBe('My step copy (2)');
  const name = 'A'.repeat(75) + '😀';
  const first = copiedStepLabel(name, [], 80);
  expect(first.length).toBeLessThanOrEqual(80);
  expect(copiedStepLabel(name, [first], 80)).toHaveLength(80);
});
