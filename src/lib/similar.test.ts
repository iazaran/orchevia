import { describe, expect, it } from 'vitest';
import type { WorkflowTemplate } from './generation';
import cases from '../test/goal-words.json';
import { goalWords, similarAssistants, similarStarts } from './similar';
import { createEmptyWorkflow, type StoredWorkflow } from './workflow';

function saved(id: string, name: string, label?: string): StoredWorkflow {
  const definition = createEmptyWorkflow(name);
  definition.id = id;
  if (label !== undefined)
    definition.nodes.push({
      id: 'step',
      type: 'agent',
      label,
      position: { x: 0, y: 0 },
      config: {},
    });
  return {
    id,
    name,
    definition,
    createdAt: '',
    updatedAt: '',
  };
}

function template(id: string, name: string, description: string): WorkflowTemplate {
  return {
    id,
    version: 1,
    name,
    description,
    category: 'work',
    workflow: createEmptyWorkflow(name),
  };
}

// Pinned for `words` in `draft_context.rs` too.
it.each(cases)('reads the words of $text like the desktop', ({ text, words }) => {
  expect([...goalWords(text)].sort()).toEqual(words);
});

describe('similarStarts', () => {
  const workflows = [
    saved('a', 'Weekly sales report', 'Read the numbers'),
    saved('b', 'Reports'),
    saved('c', 'Clean downloads', 'Report the sales files'),
  ];
  const templates = [
    template('t', 'Report writer', 'Turns sales numbers into a report.'),
    template('u', 'Pull request review', 'Reviews a change.'),
  ];

  it('puts the closest first and leaves out what only shares one word', () => {
    expect(
      similarStarts('Write a report of my weekly sales', workflows, templates),
    ).toEqual([
      { kind: 'workflow', id: 'a', name: 'Weekly sales report' },
      { kind: 'template', id: 't', name: 'Report writer' },
    ]);
  });

  it('brings up nothing for words that stand in nearly every goal', () => {
    const others = [
      template('v', 'Use a Skill That Asks You First', 'It asks before it works.'),
      template('w', 'Summarize a Web Page', 'Read one page, write a summary.'),
    ];
    const goal =
      'Every Monday, read the new reviews of our house, write one page, and ask me before you send it.';
    expect(similarStarts(goal, [], others)).toEqual([]);
    expect(similarStarts('Summarize a web page for me', [], others)).toEqual([
      { kind: 'template', id: 'w', name: 'Summarize a Web Page' },
    ]);
  });

  it('says nothing about a goal of one word or none', () => {
    expect(similarStarts('report', workflows, templates)).toEqual([]);
    expect(similarStarts('', workflows, templates)).toEqual([]);
  });

  it('shows at most three', () => {
    const many = ['1', '2', '3', '4'].map((id) => saved(id, `Sales report ${id}`));
    expect(similarStarts('sales report', many, templates)).toHaveLength(3);
  });
});

describe('similarAssistants', () => {
  const ids = (goal: string, work?: string[]): string[] =>
    similarAssistants(goal, work).map(({ id }) => id);

  it('finds the one whose job the goal describes', () => {
    expect(ids("Answer guests' messages, but I want to read each answer first")).toEqual([
      'front-desk',
    ]);
    expect(ids('Remind customers of unpaid invoices')).toEqual(['bookkeeping']);
    expect(ids('Antworten auf E-Mails von Gästen')).toContain('front-desk');
  });

  it('asks for two words, and puts the work of the person first', () => {
    expect(ids('Investigate a bug in the login page')).toEqual([]);
    expect(ids('Answer')).toEqual([]);
    expect(ids('Answer my mails')).toEqual(['front-desk', 'customer-care']);
    expect(ids('Answer my mails', ['support'])[0]).toBe('customer-care');
  });
});
