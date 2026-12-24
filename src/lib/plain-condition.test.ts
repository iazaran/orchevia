import { describe, expect, it } from 'vitest';
import type { ConditionClause } from './conditions';
import {
  PLAIN_OPS,
  clauseText,
  conditionText,
  conditionValues,
  plainOp,
  readableText,
  valueName,
  withPlainOp,
} from './plain-condition';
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
