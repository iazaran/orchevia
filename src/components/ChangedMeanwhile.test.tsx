/**
 * A question, a window of the system or a page of its own can stay open for a
 * while. What another device saves in that time stays when the person goes on.
 */
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { __setMockBackendForTests } from '../lib/backend';
import type { Check } from '../lib/checks';
import type { Workflow, WorkflowNode } from '../lib/workflow';
import { useAppStore } from '../store';
import { ConfirmHost } from './ConfirmDialog';
import { NodeInspector } from './NodeInspector';
import { PlanView } from './PlanView';
import { WorkflowsView } from './WorkflowsView';

const pick = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: pick }));
vi.mock('./WorkflowCanvas', () => ({ WorkflowCanvas: () => null }));
type Window = React.ComponentProps<typeof import('./WhatIf').WhatIf>;
/** A window that makes something of the workflow it was opened with. */
const useIt = ({
  workflow,
  onUse,
}: Pick<Window, 'workflow' | 'onUse'>): React.JSX.Element => (
  <button
    type="button"
    onClick={() => void onUse(named(workflow, 'Tried')).catch(() => 0)}
  >
    Use this change
  </button>
);
vi.mock('./WhatIf', () => ({ WhatIf: (props: Window) => useIt(props) }));
vi.mock('./LessAi', () => ({ LessAi: (props: Window) => useIt(props) }));

const named = (workflow: Workflow, name: string): Workflow => ({ ...workflow, name });
const step = (
  id: string,
  type: WorkflowNode['type'],
  config: WorkflowNode['config'] = {},
): WorkflowNode => ({ id, type, label: id, position: { x: 0, y: 0 }, config });
const checks = [
  { says: 'Be short.', test: { kind: 'told' } },
  { says: 'Be kind.', test: { kind: 'told' } },
] as const;
const letters: Workflow = {
  schemaVersion: 6,
  id: 'letters',
  name: 'Letters',
  nodes: [
    step('start', 'start'),
    step('Urgent?', 'condition'),
    step('Answer', 'agent', { prompt: 'Answer it', checks: [...checks] }),
    step('Pass on', 'agent', { prompt: 'Pass it on' }),
    step('Book', 'http', {
      appAction: {
        app: 'pennylane',
        action: 'find-customer',
        account: '',
        fields: { name: 'Janssens' },
      },
    }),
    step('Mark', 'git', { gitOp: { op: 'stage', paths: ['a.txt'] } }),
    step('end', 'end'),
  ],
  edges: [
    { id: '1', source: 'start', target: 'Urgent?' },
    { id: '2', source: 'Urgent?', target: 'Answer', label: 'true' },
    { id: '3', source: 'Urgent?', target: 'Pass on', label: 'false' },
    { id: '4', source: 'Answer', target: 'Book' },
    { id: '5', source: 'Pass on', target: 'Book' },
    { id: '6', source: 'Book', target: 'Mark' },
    { id: '7', source: 'Mark', target: 'end' },
  ],
};

let backend: ReturnType<typeof __setMockBackendForTests>;
const now = (): Workflow =>
  useAppStore.getState().workflows.find(({ id }) => id === 'letters')?.definition ??
  letters;
const steps = (): string[] => now().nodes.map(({ id }) => id);
/** Another device saves a change, and this window hears of it. */
const elsewhere = async (change: (workflow: Workflow) => Workflow): Promise<void> => {
  const saved = await backend.getWorkflow('letters');
  if (saved === null) throw new Error('The workflow is saved.');
  await backend.saveWorkflow(change(structuredClone(saved.definition)), saved.updatedAt);
  await act(() => useAppStore.getState().refreshWorkflows());
};
/** Changes the text of one step. */
const prompt =
  (id: string, text: string) =>
  (workflow: Workflow): Workflow => ({
    ...workflow,
    nodes: workflow.nodes.map((node) =>
      node.id === id ? { ...node, config: { ...node.config, prompt: text } } : node,
    ),
  });
const promptOf = (id: string): string | undefined =>
  now().nodes.find((node) => node.id === id)?.config.prompt;
const user = userEvent.setup();
const press = (name: string | RegExp): Promise<void> =>
  user.click(screen.getByRole('button', { name }));

function Steps(): React.JSX.Element {
  const workflow = useAppStore((s) => s.workflows[0]?.definition) ?? letters;
  return (
    <>
      <PlanView
        workflow={workflow}
        readOnly={false}
        statuses={{}}
        issues={[]}
        selectedId={null}
        onSelect={vi.fn()}
        onAdd={vi.fn()}
        onMap={vi.fn()}
        onChange={useAppStore.getState().updateActiveWorkflow}
      />
      <ConfirmHost />
    </>
  );
}
const askFor = async (name: string): Promise<HTMLElement> => {
  render(<Steps />);
  await press(`Change “${name}”`);
  await user.click(screen.getByRole('menuitem', { name: 'Delete' }));
  return screen.findByRole('alertdialog');
};

beforeEach(async () => {
  localStorage.clear();
  pick.mockReset();
  backend = __setMockBackendForTests();
  const stored = await backend.saveWorkflow(letters);
  useAppStore.setState({
    workflows: [stored],
    activeWorkflowId: 'letters',
    selectedNodeId: null,
    selectedEdgeId: null,
    overlayRunId: null,
    overlayWorkflow: null,
    pendingIntent: null,
    profiles: [],
    validation: [],
    workflowSaveStates: {},
    undoSteps: {},
    uiNotices: [],
  });
});
afterEach(() => {
  delete (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
});

it('deletes from the workflow that is there after the question', async () => {
  const asked = await askFor('Urgent?');
  await elsewhere(prompt('Book', 'Changed elsewhere'));
  await user.click(within(asked).getByRole('button', { name: 'Delete' }));
  await waitFor(() => expect(steps()).toEqual(['start', 'Book', 'Mark', 'end']));
  expect(promptOf('Book')).toBe('Changed elsewhere');
  expect(screen.queryByRole('alertdialog')).toBeNull();
});

it('asks again when more steps would go than the question named', async () => {
  const asked = await askFor('Urgent?');
  expect(asked).toHaveTextContent('2 more steps go too');
  await elsewhere((workflow) => ({
    ...workflow,
    nodes: [...workflow.nodes, step('Call', 'agent', { prompt: 'Call them' })],
    edges: [
      ...workflow.edges.filter(({ id }) => id !== '4'),
      { id: '8', source: 'Answer', target: 'Call' },
      { id: '9', source: 'Call', target: 'Book' },
    ],
  }));
  await user.click(within(asked).getByRole('button', { name: 'Delete' }));
  await waitFor(() =>
    expect(screen.getByRole('alertdialog')).toHaveTextContent('3 more steps go too'),
  );
  const again = screen.getByRole('alertdialog');
  expect(again).toHaveTextContent('The workflow has changed since you were asked.');
  expect(again).toHaveTextContent('Call');
  expect(steps()).toContain('Urgent?');
  await user.click(within(again).getByRole('button', { name: 'Delete' }));
  await waitFor(() => expect(steps()).toEqual(['start', 'Book', 'Mark', 'end']));
});

it('changes nothing when the step went elsewhere, and asks nothing for fewer', async () => {
  const asked = await askFor('Urgent?');
  await elsewhere((workflow) => ({
    ...workflow,
    nodes: workflow.nodes.filter(({ id }) => id !== 'Urgent?'),
    edges: [{ id: '10', source: 'start', target: 'Answer' }, ...workflow.edges.slice(3)],
  }));
  const before = now();
  await user.click(within(asked).getByRole('button', { name: 'Delete' }));
  await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  expect(now()).toBe(before);
});

const editor = (id: string): void => {
  useAppStore.setState({ selectedNodeId: id });
  render(
    <>
      <NodeInspector />
      <ConfirmHost />
    </>,
  );
};
const checksNow = (): string[] =>
  (now().nodes.find(({ id }) => id === 'Answer')?.config.checks ?? []).map(
    ({ says }) => says,
  );
/** Puts a check in front of the others. */
const checkFirst = (workflow: Workflow): Workflow => ({
  ...workflow,
  nodes: workflow.nodes.map((node) =>
    node.id === 'Answer'
      ? {
          ...node,
          config: {
            ...node.config,
            checks: [{ says: 'Be true.', test: { kind: 'told' } }, ...checks],
          },
        }
      : node,
  ),
});

it('removes the check that the question named, and keeps the rest', async () => {
  editor('Answer');
  await press('Remove the check “Be short.”');
  await elsewhere((workflow) => checkFirst(prompt('Pass on', 'Elsewhere')(workflow)));
  await user.click(
    within(await screen.findByRole('alertdialog')).getByRole('button', {
      name: 'Remove',
    }),
  );
  await waitFor(() => expect(checksNow()).toEqual(['Be true.', 'Be kind.']));
  expect(promptOf('Pass on')).toBe('Elsewhere');
});

it('saves a check in its own place, also when the list has changed', async () => {
  editor('Answer');
  await press('Change the check “Be kind.”');
  const says = screen.getByRole('textbox', { name: 'The rule, in your words' });
  await user.clear(says);
  await user.type(says, 'Be friendly.');
  await elsewhere(checkFirst);
  expect(says).toHaveValue('Be friendly.');
  await press('Save the check');
  await waitFor(() =>
    expect(checksNow()).toEqual(['Be true.', 'Be short.', 'Be friendly.']),
  );
});

/** Another device changes the list of checks. */
const checksElsewhere = (change: (checks: Check[]) => Check[]): Promise<void> =>
  elsewhere((workflow) => {
    const answer = workflow.nodes.find(({ id }) => id === 'Answer');
    if (answer) answer.config.checks = change(answer.config.checks ?? []);
    return workflow;
  });
/** Opens “Be kind.”, changes its words, and saves after the other device. */
const saveAfter = async (change: (checks: Check[]) => Check[]): Promise<void> => {
  editor('Answer');
  await press('Change the check “Be kind.”');
  const says = screen.getByRole('textbox', { name: 'The rule, in your words' });
  await user.clear(says);
  await user.type(says, 'Be friendly.');
  await checksElsewhere(change);
  await press('Save the check');
};

it('leaves a check off that was turned off meanwhile', async () => {
  await saveAfter((all) =>
    all.map((one) => (one.says === 'Be kind.' ? { ...one, off: true } : one)),
  );
  await waitFor(() => expect(checksNow()).toEqual(['Be short.', 'Be friendly.']));
  expect(
    now()
      .nodes.find(({ id }) => id === 'Answer')
      ?.config.checks?.map(({ off }) => off),
  ).toEqual([undefined, true]);
});

it('asks before it brings back a check that was removed meanwhile', async () => {
  await saveAfter((all) => all.slice(0, 1));
  const asked = await screen.findByRole('alertdialog', {
    name: 'Add it as a new check?',
  });
  expect(checksNow()).toEqual(['Be short.']);
  await user.click(within(asked).getByRole('button', { name: 'Cancel' }));
  // What was written is still there.
  expect(await screen.findByText(/^Your check is not saved\./)).toBeVisible();
  expect(checksNow()).toEqual(['Be short.']);
  await press('Save the check');
  await user.click(await screen.findByRole('button', { name: 'Add it' }));
  await waitFor(() => expect(checksNow()).toEqual(['Be short.', 'Be friendly.']));
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('never makes more checks than a step can have', async () => {
  const many = Array.from({ length: 19 }, (_, index) => ({
    says: `Rule ${String(index)}`,
    test: { kind: 'told' as const },
  }));
  await saveAfter(([first]) => [
    ...(first ? [first] : []),
    ...many.slice(0, 18),
    // The same words, so the form itself sees no difference.
    { says: 'Be kind.', test: { kind: 'words', words: ['kind'], must: true } } as never,
  ]);
  await user.click(await screen.findByRole('button', { name: 'Add it' }));
  expect(await screen.findByText('A step can have at most 20 checks.')).toBeVisible();
  expect(checksNow()).toHaveLength(20);
});

it('replaces what a step does in the workflow of now', async () => {
  editor('Book');
  await press('Change');
  await press(/^Add a customer/);
  const asked = await screen.findByRole('alertdialog');
  await elsewhere((workflow) => {
    const next = prompt('Answer', 'Elsewhere')(workflow);
    const book = next.nodes.find(({ id }) => id === 'Book')?.config.appAction;
    if (book) book.fields = { name: 'Peeters' };
    return next;
  });
  await user.click(within(asked).getByRole('button', { name: 'Replace it' }));
  await waitFor(() =>
    expect(now().nodes.find(({ id }) => id === 'Book')?.config.appAction).toMatchObject({
      action: 'add-customer',
      fields: { name: 'Peeters' },
    }),
  );
  expect(promptOf('Answer')).toBe('Elsewhere');
});

it('replaces what a request does in the workflow of now', async () => {
  await elsewhere((workflow) => ({
    ...workflow,
    nodes: workflow.nodes.map((node) =>
      node.id === 'Book'
        ? { ...node, config: { http: { url: 'https://example.com/book' } } }
        : node,
    ),
  }));
  editor('Book');
  await press('Find a service by name');
  await user.type(await screen.findByLabelText('Which service?'), 'Weather');
  await user.click(await screen.findByRole('button', { name: /^Weather/ }));
  await user.click(await screen.findByRole('button', { name: /Get the weather/ }));
  const asked = await screen.findByRole('alertdialog');
  // In this step, too: only what it asks for is replaced.
  await elsewhere(prompt('Book', 'Elsewhere'));
  await user.click(within(asked).getByRole('button', { name: 'Replace it' }));
  await waitFor(() =>
    expect(now().nodes.find(({ id }) => id === 'Book')?.config.http?.from?.name).toMatch(
      /weather/i,
    ),
  );
  expect(promptOf('Book')).toBe('Elsewhere');
});

it.each([
  ['with the key', { type: 'bearer', key: '' } as const, 'booking'],
  ['without one when it asks for none any more', undefined, undefined],
])('keeps a newer address of the step, %s', async (_, auth, key) => {
  const request = (http: NonNullable<WorkflowNode['config']['http']>): Promise<void> =>
    elsewhere((workflow) => ({
      ...workflow,
      nodes: workflow.nodes.map((node) =>
        node.id === 'Book' ? { ...node, config: { http } } : node,
      ),
    }));
  await request({
    url: 'https://api.example.com/old',
    auth: { type: 'bearer', key: '' },
  });
  editor('Book');
  await press('Add a key');
  const form = within(screen.getByRole('dialog', { name: 'Add a key' }));
  await user.clear(form.getByLabelText('Name'));
  await user.type(form.getByLabelText('Name'), 'booking');
  await user.type(form.getByLabelText('Key'), 'made-up');
  const save = backend.saveKey.bind(backend);
  vi.spyOn(backend, 'saveKey').mockImplementationOnce(async (...given) => {
    await request({ url: 'https://api.example.com/new', ...(auth && { auth }) });
    return save(...given);
  });
  await user.click(form.getByRole('button', { name: 'Save key' }));
  await waitFor(async () =>
    expect((await backend.listKeys()).map(({ name }) => name)).toContain('booking'),
  );
  const http = (): WorkflowNode['config']['http'] =>
    now().nodes.find(({ id }) => id === 'Book')?.config.http;
  await waitFor(() => expect(http()?.auth?.key).toBe(key));
  expect(http()?.url).toBe('https://api.example.com/new');
});

it('keeps the other steps when a new key was saved for this one', async () => {
  await elsewhere((workflow) => ({
    ...workflow,
    nodes: workflow.nodes.map((node) =>
      node.id === 'Book'
        ? {
            ...node,
            config: {
              http: {
                url: 'https://api.example.com/book',
                auth: { type: 'bearer', key: '' },
              },
            },
          }
        : node,
    ),
  }));
  editor('Book');
  await press('Add a key');
  const form = within(screen.getByRole('dialog', { name: 'Add a key' }));
  await user.clear(form.getByLabelText('Name'));
  await user.type(form.getByLabelText('Name'), 'booking');
  await user.type(form.getByLabelText('Key'), 'made-up');
  const save = backend.saveKey.bind(backend);
  vi.spyOn(backend, 'saveKey').mockImplementationOnce(async (...key) => {
    await elsewhere(prompt('Answer', 'Elsewhere'));
    return save(...key);
  });
  await user.click(form.getByRole('button', { name: 'Save key' }));
  await waitFor(() =>
    expect(now().nodes.find(({ id }) => id === 'Book')?.config.http?.auth?.key).toBe(
      'booking',
    ),
  );
  expect(promptOf('Answer')).toBe('Elsewhere');
});

it('takes a file from the window of the system into the workflow of now', async () => {
  Object.assign(window, { __TAURI_INTERNALS__: {} });
  let choose = (_: string[]): void => undefined;
  pick.mockReturnValueOnce(new Promise((done) => (choose = done)));
  editor('Mark');
  await press('Add files…');
  await waitFor(() => expect(pick).toHaveBeenCalled());
  await elsewhere((workflow) => {
    const next = prompt('Answer', 'Elsewhere')(workflow);
    const mark = next.nodes.find(({ id }) => id === 'Mark');
    if (mark) mark.config = { gitOp: { op: 'stage', paths: ['a.txt', 'b.txt'] } };
    return next;
  });
  act(() => choose(['c.txt']));
  await waitFor(() =>
    expect(now().nodes.find(({ id }) => id === 'Mark')?.config.gitOp).toEqual({
      op: 'stage',
      paths: ['a.txt', 'b.txt', 'c.txt'],
    }),
  );
  expect(promptOf('Answer')).toBe('Elsewhere');
});

it.each([
  ['What if', { kind: 'whatIf' }],
  ['Does this step need an AI?', { kind: 'lessAi', stepId: 'Answer' }],
] as const)(
  'lets the person choose when “%s” meets a newer version',
  async (_, intent) => {
    useAppStore.setState({ pendingIntent: intent as never });
    render(<WorkflowsView />);
    await screen.findByRole('button', { name: 'Use this change' });
    await elsewhere((workflow) => named(workflow, 'Saved elsewhere'));
    await press('Use this change');
    expect(
      await screen.findByRole('button', { name: 'Keep mine as a copy' }),
    ).toBeVisible();
    expect((await backend.getWorkflow('letters'))?.name).toBe('Saved elsewhere');
  },
);

it('uses the change when only this window has edited the workflow', async () => {
  act(() => useAppStore.getState().updateActiveWorkflow(named(now(), 'Typed here')));
  useAppStore.setState({ pendingIntent: { kind: 'whatIf' } });
  render(<WorkflowsView />);
  await screen.findByRole('button', { name: 'Use this change' });
  // What was typed before is saved while the window is open.
  await act(() => useAppStore.getState().saveActiveWorkflow());
  await press('Use this change');
  await waitFor(async () =>
    expect((await backend.getWorkflow('letters'))?.name).toBe('Tried'),
  );
  expect(screen.queryByRole('button', { name: 'Keep mine as a copy' })).toBeNull();
});
