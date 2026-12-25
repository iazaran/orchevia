import { describe, expect, it } from 'vitest';
import type { ConditionClause } from './conditions';
import {
  PLAIN_OPS,
  clauseText,
  comesLater,
  conditionText,
  conditionValues,
  plainOp,
  readableText,
  valueName,
  withPlainOp,
} from './plain-condition';
import { touchLabel } from './touch';
import { createEmptyWorkflow, type Workflow, type WorkflowNode } from './workflow';

const at = { x: 0, y: 0 };
const step = (id: string, type: WorkflowNode['type'], label?: string): WorkflowNode => ({
  id,
  type,
  position: at,
  config: {},
  ...(label !== undefined && { label }),
});
const workflow: Workflow = {
  ...createEmptyWorkflow('Rooms'),
  inputs: [{ name: 'site', label: 'Your website' }, { name: 'raw' }],
  nodes: [
    step('start', 'start'),
    step('look', 'http', 'Open the website'),
    { ...step('review', 'agent', ' '), config: { maxVisits: 3 } },
    step('build', 'command', 'Build'),
    step('which', 'condition', 'Which way?'),
  ],
};

describe('what a condition can look at', () => {
  const offered = (edges: [string, string][]): string[] =>
    conditionValues(
      {
        ...workflow,
        edges: edges.map(([source, target]) => ({
          id: `${source}-${target}`,
          source,
          target,
        })),
      },
      'which',
    )
      .flatMap((group) => group.values)
      .map(({ value }) => value)
      .filter((value) => value.endsWith('.output'));

  it('is only what comes before it', () => {
    const line: [string, string][] = [
      ['start', 'look'],
      ['look', 'which'],
      ['which', 'review'],
      ['review', 'build'],
    ];
    expect(offered(line)).toEqual(['node.look.output']);
    // In a loop, the steps behind it come before it too.
    expect(offered([...line, ['build', 'look']])).toHaveLength(3);
    // Nothing leads to it yet: anything but the steps behind it.
    expect(offered([['which', 'build']])).toEqual([
      'node.look.output',
      'node.review.output',
    ]);
    const joined = {
      ...workflow,
      edges: line.map(([source, target]) => ({
        id: `${source}-${target}`,
        source,
        target,
      })),
    };
    expect(comesLater(joined, 'which', 'node.build.output')).toBe(true);
    for (const name of [
      'node.look.output',
      'node.which.visits',
      'node.gone',
      'input.site',
    ])
      expect(comesLater(joined, 'which', name)).toBe(false);
  });
});

describe('a condition in plain words', () => {
  it('names what a condition looks at', () => {
    const names = {
      'node.look.output': 'Result of “Open the website”',
      'node.look': 'Result of “Open the website”',
      'node.look.status': 'How “Open the website” ended',
      'node.review.severity': 'Worst problem that “AI step” found',
      'node.build.exitCode': 'Exit code of “Build”',
      'node.review.visits': 'How often “AI step” ran',
      'input.site': '“Your website”',
      'input.raw': '“raw”',
      'run.date': 'Date of the run',
      'ticket.acceptanceCriteria': 'Ticket: acceptance criteria',
      // What it does not know stays as it is, so that nothing is hidden.
      'node.gone.output': 'node.gone.output',
      'node.look.other': 'node.look.other',
      'input.gone': 'input.gone',
      'my.value': 'my.value',
    };
    for (const [name, words] of Object.entries(names))
      expect(valueName(workflow, name)).toBe(words);
    expect(readableText(workflow, '{{input.site}} is down: {{ node.gone }} {{x')).toBe(
      '“Your website” is down: node.gone {{x',
    );
    expect(readableText(workflow, 'Result {{run.date}}.md')).toBe(
      'Result (date of the run).md',
    );
  });

  it('has words of its own for an empty text, and keeps every clause', () => {
    const clause = (op: ConditionClause['op'], right: string): ConditionClause => ({
      left: 'node.look.output',
      op,
      right,
    });
    expect(plainOp(clause('equals', ''))).toBe('isEmpty');
    expect(plainOp(clause('notEquals', ''))).toBe('isNotEmpty');
    expect(plainOp(clause('contains', ''))).toBe('contains');
    expect(plainOp(clause('equals', 'a'))).toBe('equals');
    expect(withPlainOp(clause('contains', 'sold out'), 'isNotEmpty')).toEqual(
      clause('notEquals', ''),
    );
    for (const { value } of PLAIN_OPS) {
      const made = withPlainOp(clause('contains', 'PASS'), value);
      expect(plainOp(made)).toBe(value);
    }
    expect(clauseText(workflow, clause('notEquals', ''))).toBe(
      'Result of “Open the website” is not empty',
    );
    expect(clauseText(workflow, clause('contains', ''))).toBe(
      'Result of “Open the website” has the text …',
    );
    // One pair of marks is enough.
    expect(clauseText(workflow, clause('contains', '"supplier"'))).toBe(
      'Result of “Open the website” has the text “supplier”',
    );
    expect(
      conditionText(workflow, {
        logic: 'or',
        clauses: [clause('contains', 'sold out'), { left: '', op: 'less', right: '3' }],
      }),
    ).toBe('Result of “Open the website” has the text “sold out” or … is less than “3”');
  });

  it('offers results first, then what else is known', () => {
    const groups = conditionValues(workflow, 'which');
    expect(groups.map((group) => group.title)).toEqual([
      'What a step gave',
      'What was asked at the start',
      'More about a step',
    ]);
    expect(groups[0]?.values.map((one) => one.value)).toEqual([
      'node.look.output',
      'node.review.output',
      'node.build.output',
    ]);
    expect(groups[2]?.values.map((one) => one.value)).toEqual([
      'node.look.status',
      'node.review.severity',
      'node.review.status',
      'node.review.visits',
      'node.build.status',
      'node.build.exitCode',
    ]);
  });
});

it('calls a step without a name like its app, but not where shared files keep the text', () => {
  const orders: WorkflowNode = {
    ...step('list', 'http'),
    config: {
      appAction: { app: 'odoo', action: 'list-orders', account: 'Shop', fields: {} },
    },
  };
  const save: WorkflowNode = {
    ...step('save', 'file'),
    config: { file: { action: 'save', path: '~/Out/{{node.list.output}}.txt' } },
  };
  const shop: Workflow = {
    ...createEmptyWorkflow('Shop'),
    nodes: [step('start', 'start'), orders, save],
    edges: [
      { id: 'a', source: 'start', target: 'list' },
      { id: 'b', source: 'list', target: 'save' },
    ],
  };
  expect(valueName(shop, 'node.list.output')).toBe('Result of “Odoo”');
  expect(readableText(shop, '{{node.list.output}}')).toBe('Result of “Odoo”');
  const { touches } = touchLabel(shop, {
    profiles: [],
    servers: [],
    channels: [],
    lookup: () => undefined,
  });
  expect(JSON.stringify(touches)).toContain('Result of “Web page or service”.txt');
});
