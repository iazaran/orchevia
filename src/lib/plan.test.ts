import { describe, expect, it } from 'vitest';
import templates from './builtin-templates.json';
import { insertStep, placeOnEdge, stepPlaces, type NewStep } from './add-step';
import {
  copyInPlan,
  deletedWith,
  deleteFromPlan,
  goesBackNoMore,
  moveInPlan,
  moveProblem,
  placeInGap,
  planOf,
  type Plan,
  type PlanGap,
  type PlanLine,
} from './plan';
import {
  removeFromWorkflow,
  validateWorkflowLocal,
  type NodeKind,
  type Workflow,
} from './workflow';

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
    expect([...deletedWith(workflow, 'x')]).toEqual(['x']);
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
    expect([...deletedWith(line, 'a')]).toEqual(['a']);
    expect(ways(deleteFromPlan(line, 'a', removeFromWorkflow))).toEqual([
      'b>end',
      'start>b',
    ]);
  });

  it('deletes a question with the steps under it, and goes on after them', () => {
    expect([...deletedWith(meet, 'q?')].sort()).toEqual(['a', 'b', 'q?']);
    expect(ways(deleteFromPlan(meet, 'q?', removeFromWorkflow))).toEqual([
      'c>end',
      'start>c',
    ]);
  });

  it('keeps the steps that follow when a step with a way for failure goes', () => {
    const workflow = flow('start>a', 'a>b', 'a>f:failure', 'f>c', 'b>c', 'c>end');
    expect([...deletedWith(workflow, 'a')].sort()).toEqual(['a', 'f']);
    expect(ways(deleteFromPlan(workflow, 'a', removeFromWorkflow))).toEqual([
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
    expect(goesBackNoMore(again, 'fix')).toBeNull();
    const less = deleteFromPlan(again, 'fix', removeFromWorkflow);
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
    expect(goesBackNoMore(round, 'fix')).toBe('good?');
    expect(ways(deleteFromPlan(round, 'fix', removeFromWorkflow))).toContain(
      'good?>end:false',
    );
    const both = flow('start>a', 'a>b', 'b>a', 'b>c', 'c>end');
    expect(goesBackNoMore(both, 'b')).toBe('a');
    expect(goesBackNoMore(both, 'c')).toBeNull();
  });

  it('keeps what follows when a question goes that led back', () => {
    expect([...deletedWith(again, 'good?')].sort()).toEqual(['fix', 'good?']);
    expect(ways(deleteFromPlan(again, 'good?', removeFromWorkflow))).toEqual([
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

  it('leaves every ready-made workflow whole when any one step goes', () => {
    for (const { workflow, name } of templates as unknown as {
      name: string;
      workflow: Workflow;
    }[])
      for (const node of workflow.nodes) {
        if (node.type === 'start' || node.type === 'end') continue;
        const less = deleteFromPlan(workflow, node.id, removeFromWorkflow);
        expect(planOf(less).loose, `${name}: ${node.id}`).toEqual([]);
        const broken = validateWorkflowLocal(less).filter(({ code }) =>
          ['unreachable-node', 'edge-self', 'condition-edges', 'no-path-to-end'].includes(
            code,
          ),
        );
        expect(broken, `${name}: ${node.id}`).toEqual([]);
      }
  });
});
