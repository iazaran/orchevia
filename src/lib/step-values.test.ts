import { expect, it } from 'vitest';
import { usedValues, valuesBefore } from './step-values';
import type { Workflow } from './workflow';

it('names what a text uses, once each and in its order', () => {
  const values = [
    { value: '{{input.guest}}', label: 'Input: Guest' },
    { value: '{{node.a.output}}', label: 'Result: Read it' },
  ];
  expect(
    usedValues(
      'Dear {{ input.guest }}, {{node.a.output}} {{input.guest}} {{input.gone}}',
      values,
    ).map(({ label }) => label),
  ).toEqual(['Input: Guest', 'Result: Read it']);
});

it('offers no result of a step that comes later', () => {
  const step = (
    id: string,
    type: 'start' | 'agent' | 'end',
  ): Workflow['nodes'][number] => ({
    id,
    type,
    label: id,
    position: { x: 0, y: 0 },
    config: {},
  });
  const edge = (source: string, target: string): Workflow['edges'][number] => ({
    id: `${source}-${target}`,
    source,
    target,
  });
  const workflow: Workflow = {
    schemaVersion: 6,
    id: 'w',
    name: 'W',
    nodes: [
      step('start', 'start'),
      step('read', 'agent'),
      step('write', 'agent'),
      step('send', 'agent'),
      step('loose', 'agent'),
      step('end', 'end'),
    ],
    edges: [
      edge('start', 'read'),
      edge('read', 'write'),
      edge('write', 'send'),
      edge('send', 'end'),
    ],
  };
  const names = (from: Workflow, id: string, text = ''): string[] =>
    valuesBefore(from, id, text).flatMap(({ value }) =>
      value.startsWith('{{node.') ? [value.slice(7, value.indexOf('.', 7))] : [],
    );
  expect(names(workflow, 'write')).toEqual(['read']);
  // What the text uses already keeps its name.
  expect(names(workflow, 'write', 'Use {{node.send.output}}')).toEqual(['read', 'send']);
  // Around a loop the later step was there before.
  const round = { ...workflow, edges: [...workflow.edges, edge('send', 'write')] };
  expect(names(round, 'write')).toEqual(['read', 'send']);
  // Not joined yet, so nobody knows its place.
  expect(names(workflow, 'loose')).toEqual(['read', 'write', 'send']);
});
