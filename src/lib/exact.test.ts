import { describe, expect, it } from 'vitest';
import {
  draftProblem,
  editsOf,
  withDraft,
  type ExactApproval,
  type ExactField,
  type PlannedAction,
} from './exact';
import { mockDecide, mockExact } from './mock-exact';
import type { Workflow, WorkflowNode } from './workflow';

const form: PlannedAction = {
  nodeId: 'send',
  step: 'Send the form',
  kind: 'web',
  does: 'Send a POST request',
  target: 'POST https://shop.example/tags',
  place: 'POST https://shop.example/tags',
  content: '',
  fields: [
    { name: 'tag', value: 'red' },
    { name: 'tag', value: 'blue' },
    { name: 'note', value: 'x' },
  ],
  editable: true,
};
const approval = (action: PlannedAction): ExactApproval => ({
  actions: [action],
  seen: 'abc',
});

describe('values with the same name', () => {
  const draft = { send: { fields: { 1: 'green' } } };

  it('changes only the one that the person typed in', () => {
    expect(withDraft(form, draft).fields?.map((one) => one.value)).toEqual([
      'red',
      'green',
      'x',
    ]);
    expect(editsOf(approval(form), draft)).toEqual([
      { nodeId: 'send', fields: [{ name: 'tag', value: 'green', at: 1 }] },
    ]);
  });

  it('sends what was approved', () => {
    const edits = editsOf(approval(form), draft);
    const decided = mockDecide(approval(form), { seen: 'abc', edits });
    expect(decided.actions[0]?.fields?.map((one) => one.value)).toEqual([
      'red',
      'green',
      'x',
    ]);
  });

  it('takes a change without a place only when one value has the name', () => {
    const change = (name: string): ExactField[] | undefined =>
      mockDecide(approval(form), {
        seen: 'abc',
        edits: [{ nodeId: 'send', fields: [{ name, value: 'green' }] }],
      }).actions[0]?.fields;
    expect(change('note')?.[2]?.value).toBe('green');
    expect(() => change('tag')).toThrow('more than one value “tag”');
    expect(() => change('size')).toThrow('has no value size');
  });
});

const at = { position: { x: 0, y: 0 } };
const flow = (node: Omit<WorkflowNode, 'position'>): Workflow => ({
  schemaVersion: 6,
  id: 'wf',
  name: 'Ask first',
  nodes: [
    { id: 'start', type: 'start', config: {}, ...at },
    { id: 'ask', type: 'approval', config: { exact: true }, ...at },
    { ...node, ...at },
  ],
  edges: [
    { id: 'a', source: 'start', target: 'ask' },
    { id: 'b', source: 'ask', target: node.id },
  ],
});
const shown = (
  node: Omit<WorkflowNode, 'position'>,
  vars = {},
): PlannedAction | undefined =>
  mockExact(
    flow(node),
    'ask',
    vars,
    () => '',
    () => 'Notes',
  ).actions[0];

describe('values with several lines', () => {
  it('shows the whole value of an app', () => {
    const action = shown(
      {
        id: 'add',
        type: 'mcp',
        config: {
          mcpServerId: 'notes',
          mcpTool: 'create_note',
          mcpArgs: { title: 'Plan', description: '{{input.text}}', 'to: whom': 'A' },
        },
      },
      { 'input.text': 'First line\nStatus: ready\nLast line' },
    );
    expect(action?.fields).toEqual([
      { name: 'description', value: 'First line\nStatus: ready\nLast line' },
      { name: 'title', value: 'Plan' },
      { name: 'to: whom', value: 'A' },
    ]);
  });

  it('shows the whole value of a form, in its order', () => {
    const action = shown({
      id: 'send',
      type: 'http',
      config: {
        http: {
          url: 'https://shop.example/tags',
          method: 'post',
          body: {
            type: 'form',
            fields: [
              { name: 'tag', value: 'red\nor: blue' },
              { name: 'tag', value: '' },
            ],
          },
        },
      },
    });
    expect(action?.fields).toEqual([
      { name: 'tag', value: 'red\nor: blue' },
      { name: 'tag', value: '' },
    ]);
    expect(draftProblem(action ?? form, {})).toBeNull();
  });
});

it('a title of a message is never longer than services take', () => {
  const action: PlannedAction = { ...form, kind: 'message', title: 'Offer' };
  const long = { send: { title: 'a'.repeat(151) } };
  expect(draftProblem(action, long)).toBe(
    'The title for “Send the form” is too long. It can have 150 characters.',
  );
  expect(draftProblem(action, { send: { title: 'a'.repeat(150) } })).toBeNull();
  expect(draftProblem({ ...action, kind: 'pullRequest' }, long)).toBeNull();
});
