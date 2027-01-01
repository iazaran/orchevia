import { act, render, screen, within } from '@testing-library/react';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createDefaultProfile } from '../lib/agents';
import { insertStep, stepPlaces } from '../lib/add-step';
import { APP_CHOICES } from '../lib/app-choices';
import { __setMockBackendForTests } from '../lib/backend';
import { createEmptyWorkflow, type Workflow } from '../lib/workflow';
import { useAppStore } from '../store';
import { StepPicker, type StepPickerStart } from './StepPicker';
import { WorkflowCanvas } from './WorkflowCanvas';

beforeEach(() => {
  localStorage.clear();
  __setMockBackendForTests();
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    },
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
});

function withPage(): Workflow {
  const empty = createEmptyWorkflow('Prices');
  return insertStep(
    empty,
    {
      kind: 'http',
      label: 'Read the prices',
      config: { http: { url: 'https://a.example' } },
    },
    stepPlaces(empty)[0] ?? null,
    { x: 0, y: 0 },
  ).workflow;
}

function open(
  start: StepPickerStart = {},
  workflow = withPage(),
): {
  onAdd: ReturnType<typeof vi.fn>;
  onClose: ReturnType<typeof vi.fn>;
  user: UserEvent;
} {
  const onAdd = vi.fn();
  const onClose = vi.fn();
  render(
    <StepPicker
      workflow={workflow}
      start={start}
      profileId="agent-1"
      onAdd={onAdd}
      onClose={onClose}
    />,
  );
  return { onAdd, onClose, user: userEvent.setup() };
}

it('adds a step by its outcome, after the selected one', async () => {
  const { onAdd, user } = open({ nodeId: 'read-the-prices' });
  expect(screen.getByLabelText('Where?')).toHaveDisplayValue('After “Read the prices”');
  await user.click(screen.getByRole('button', { name: /^Sum it up/ }));
  expect(onAdd).toHaveBeenCalledWith(
    {
      kind: 'agent',
      label: 'Sum it up',
      config: {
        agentProfileId: 'agent-1',
        prompt: expect.stringMatching(/{{node\.read-the-prices\.output}}$/) as string,
      },
    },
    expect.objectContaining({ after: 'read-the-prices' }),
  );
});

it('takes the best match with Enter, and own words when nothing is known', async () => {
  const { onAdd, user } = open();
  const what = screen.getByLabelText('What should happen?');
  expect(what).toHaveFocus();
  await user.type(what, 'tell me{Enter}');
  expect(onAdd).toHaveBeenLastCalledWith(
    expect.objectContaining({ kind: 'message', label: 'Tell me' }),
    expect.anything(),
  );
  await user.clear(what);
  await user.type(what, 'slack{Enter}');
  expect(onAdd).toHaveBeenLastCalledWith(
    expect.objectContaining({ kind: 'http', label: 'Send a message in Slack' }),
    expect.anything(),
  );
  await user.clear(what);
  await user.type(what, 'compare two contracts for me{Enter}');
  expect(onAdd).toHaveBeenLastCalledWith(
    expect.objectContaining({
      kind: 'agent',
      label: 'Compare two contracts for me',
      config: {
        agentProfileId: 'agent-1',
        prompt: 'compare two contracts for me\n\n{{node.read-the-prices.output}}',
      },
    }),
    expect.anything(),
  );
});

it('asks for the task of an AI step and says what the step gets', async () => {
  const { onAdd, user } = open();
  await user.click(screen.getByRole('button', { name: /^Anything you can describe/ }));
  expect(
    screen.getByText('It gets the result of “Read the prices” by itself.'),
  ).toBeInTheDocument();
  const add = screen.getByRole('button', { name: 'Add this step' });
  expect(add).toBeDisabled();
  await user.type(
    screen.getByLabelText('Say it as you would to a colleague'),
    'Find the cheapest one.',
  );
  await user.click(screen.getByRole('button', { name: 'Back' }));
  await user.click(screen.getByRole('button', { name: /^Anything you can describe/ }));
  await user.click(screen.getByRole('button', { name: 'Add this step' }));
  expect(onAdd).toHaveBeenCalledWith(
    expect.objectContaining({ label: 'Find the cheapest one.' }),
    expect.anything(),
  );
});

it('looks for a service with the words already typed, and comes back', async () => {
  const { onAdd, user } = open();
  await user.type(screen.getByLabelText('What should happen?'), 'weather');
  await user.click(screen.getByRole('button', { name: /^Look for a service called/ }));
  expect(screen.getByLabelText('Which service?')).toHaveValue('weather');
  await user.click(screen.getByRole('button', { name: 'Close' }));
  expect(screen.getByLabelText('What should happen?')).toHaveValue('weather');
  await user.click(screen.getByRole('button', { name: /^Look for a service called/ }));
  const list = await screen.findByRole('region', { name: 'Free, without a key' });
  const service = within(list).getAllByRole('button')[0];
  if (service === undefined) throw new Error('no service');
  await user.click(service);
  const action = (await screen.findAllByRole('listitem'))[0];
  await user.click(within(action as HTMLElement).getByRole('button'));
  await vi.waitFor(() => expect(onAdd).toHaveBeenCalledOnce());
  const [step] = onAdd.mock.calls[0] as [
    { kind: string; config: { http: { from: unknown } } },
  ];
  expect(step.kind).toBe('http');
  expect(step.config.http.from).toBeDefined();
});

it('puts a step where the person says', async () => {
  const { onAdd, user } = open();
  const where = screen.getByLabelText('Where?');
  await user.selectOptions(where, 'If “Read the prices” does not work');
  await user.click(screen.getByRole('button', { name: /^Tell me or my team/ }));
  expect(onAdd).toHaveBeenLastCalledWith(
    expect.objectContaining({
      config: { message: '“Read the prices” did not work in {{workflow.name}}.' },
    }),
    expect.objectContaining({ label: 'failure' }),
  );
  await user.selectOptions(where, 'On its own, I connect it later');
  await user.click(screen.getByRole('button', { name: /^Wait a while/ }));
  expect(onAdd).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'wait' }), null);
});

it('opens from the plus on the selected step and adds one undo step', async () => {
  const user = userEvent.setup();
  const workflow = withPage();
  const profile = { ...createDefaultProfile('claude'), id: 'agent-1' };
  let changed = workflow;
  const update = vi.fn((wf: Workflow) => {
    changed = wf;
  });
  act(() => {
    useAppStore.setState({
      activeWorkflowId: workflow.id,
      overlayRunId: null,
      selectedNodeId: 'read-the-prices',
      selectedEdgeId: null,
      validation: [],
      overlayResults: [],
      profiles: [profile],
      updateActiveWorkflow: update,
    });
  });
  const { rerender } = render(<WorkflowCanvas workflow={workflow} />);
  await user.click(
    // The canvas hides its steps until a real browser has measured them.
    screen.getByLabelText('Add a step after Read the prices'),
  );
  await user.click(screen.getByRole('button', { name: /^Go one way or the other/ }));
  expect(update).toHaveBeenCalledOnce();
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(useAppStore.getState().selectedNodeId).toBe('which-way');
  rerender(<WorkflowCanvas workflow={changed} />);
  expect(await screen.findByText('Which way?')).toBeInTheDocument();
  rerender(<WorkflowCanvas workflow={changed} readOnly />);
  expect(screen.queryByLabelText(/^Add a step after/)).toBeNull();
});

const results = (): string[] =>
  within(screen.getByRole('list', { name: 'Steps that fit' }))
    .getAllByRole('button')
    .map((button) => button.querySelector('strong')?.textContent ?? '');

it('puts the ready action first whose title is typed', async () => {
  const { user } = open();
  const what = screen.getByLabelText('What should happen?');
  for (const { title } of APP_CHOICES) {
    await user.clear(what);
    await user.click(what);
    await user.paste(title);
    expect(results()[0], title).toBe(title);
  }
}, 60_000);

it('puts AI behind a ready action that fits all the words', async () => {
  const { onAdd, user } = open();
  const what = screen.getByLabelText('What should happen?');
  await user.click(what);
  await user.paste('Who owes me money?');
  expect(results()[0]).toMatch(/^List unpaid invoices in /);
  expect(
    results().findIndex((name) => name.startsWith('Let AI do this')),
  ).toBeGreaterThan(0);
  await user.clear(what);
  await user.type(what, 'overdue invoices in odoo{Enter}');
  expect(onAdd).toHaveBeenLastCalledWith(
    expect.objectContaining({
      kind: 'http',
      label: 'List unpaid invoices in Odoo',
      config: {
        appAction: {
          app: 'odoo',
          action: 'list-unpaid-invoices',
          account: '',
          fields: { overdue: 'yes' },
        },
      },
    }),
    expect.anything(),
  );
});

it.each(['List Todoist reminders', 'List Asana teams', 'Asana tasks by priority'])(
  'keeps the request on Enter when a task connector cannot answer “%s”',
  async (query) => {
    const { user, onAdd } = open();
    await user.click(screen.getByLabelText('What should happen?'));
    await user.paste(query);
    await user.keyboard('{Enter}');
    expect(onAdd).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'agent' }),
      expect.anything(),
    );
  },
);

it('shows Excel before a table in a CSV file when Excel is named', async () => {
  const { user } = open();
  const what = screen.getByLabelText('What should happen?');
  await user.click(what);
  await user.paste('Add a row to Excel');
  expect(results()[0]).toBe('Add a row to a table in Excel');
  await user.clear(what);
  await user.paste('Add a row');
  expect(results()[0]).not.toMatch(/Excel/);
});

it('says when a product has no ready action, and offers no other one for it', async () => {
  const { user } = open();
  const what = screen.getByLabelText('What should happen?');
  for (const name of ['Google Drive', 'Google Calendar', 'Google Sheets']) {
    await user.clear(what);
    await user.click(what);
    await user.paste(name);
    expect(screen.getByRole('status')).toHaveTextContent(
      `There is no ready action for ${name}.`,
    );
    expect(results()[0]).toBe(`Look for a service called “${name}”`);
    expect(results().join(' ')).not.toMatch(/OneDrive|Outlook calendar|Excel/);
  }
});
