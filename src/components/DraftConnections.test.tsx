import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi, type MockInstance } from 'vitest';
import { createDefaultProfile } from '../lib/agents';
import * as backendModule from '../lib/backend';
import type { GenerationPreview } from '../lib/generation';
import { createEmptyWorkflow, type Workflow } from '../lib/workflow';
import { useAppStore } from '../store';
import { expectNoAxeViolations } from '../test/axe';
import { WorkflowsView } from './WorkflowsView';

vi.mock('./WorkflowCanvas', () => ({ WorkflowCanvas: () => null }));
vi.mock('./NodeInspector', () => ({ NodeInspector: () => null }));

type Mock = ReturnType<typeof backendModule.__setMockBackendForTests>;

let backend: Mock;
let user: UserEvent;

const connect = (app: string, name: string): Promise<unknown> =>
  backend.saveAppConnection({ app, name, settings: {}, key: 'made-up-key' });

/** Two steps in Pennylane, as the AI gives them: without a connection. */
function drafted(): Workflow {
  const workflow = createEmptyWorkflow('Invoices of the week');
  const [start, end] = workflow.nodes;
  if (start === undefined || end === undefined) throw new Error('fixture');
  const step = (
    id: string,
    label: string,
    action: string,
    fields: Record<string, string> = {},
  ): Workflow['nodes'][number] => ({
    id,
    type: 'http',
    label,
    position: { x: 0, y: 0 },
    config: { appAction: { app: 'pennylane', action, account: '', fields } },
  });
  workflow.nodes = [
    start,
    step('find', 'Find the customer', 'find-customer', { name: 'Janssens' }),
    step('open', 'List what is open', 'list-unpaid-invoices'),
    end,
  ];
  workflow.edges = workflow.nodes.slice(1).map((node, i) => ({
    id: `e${String(i)}`,
    source: workflow.nodes[i]?.id ?? '',
    target: node.id,
  }));
  return workflow;
}

async function draft(): Promise<{
  workflow: Workflow;
  section: HTMLElement;
  asked: MockInstance<Mock['generateWorkflow']>;
}> {
  const workflow = drafted();
  const generator = await backend.saveAgentProfile({
    ...createDefaultProfile('claude'),
    role: 'workflowGenerator',
  });
  const preview: GenerationPreview = {
    generationId: 'with-apps',
    proposalName: workflow.name,
    explanation: '',
    workflow,
    issues: [],
    unavailable: [],
    riskLabels: [],
    riskyNodes: [],
    blocking: [],
    repairs: [],
    setupNeeded: [],
    unmappedRoles: [],
  };
  const asked = vi.spyOn(backend, 'generateWorkflow').mockResolvedValue(preview);
  useAppStore.setState({
    workflows: [],
    activeWorkflowId: null,
    profiles: [generator],
    tools: [],
    toolsChecked: true,
    overlayRunId: null,
    overlayWorkflow: null,
    validation: [],
  });
  render(
    <main>
      <WorkflowsView />
    </main>,
  );
  await user.click(screen.getByRole('button', { name: /Build with AI/ }));
  await user.type(
    screen.getByLabelText('Describe your work in your own words'),
    'List unpaid invoices',
  );
  await user.click(
    within(screen.getByRole('dialog', { name: 'Build with AI' })).getByRole('button', {
      name: '✦ Build it',
    }),
  );
  const section = await screen.findByRole('region', {
    name: 'Connections of this draft',
  });
  return { workflow, section, asked };
}

const useIt = async (id: string): Promise<(string | undefined)[]> => {
  await user.click(screen.getByRole('button', { name: 'Use this draft' }));
  await waitFor(async () => expect(await backend.getWorkflow(id)).not.toBeNull());
  const stored = await backend.getWorkflow(id);
  return (stored?.definition.nodes ?? []).flatMap((node) =>
    node.config.appAction === undefined ? [] : [node.config.appAction.account],
  );
};

beforeEach(() => {
  localStorage.clear();
  Element.prototype.scrollIntoView = vi.fn();
  backend = backendModule.__setMockBackendForTests();
  user = userEvent.setup();
});
afterEach(() => {
  vi.restoreAllMocks();
});

it('sends the actions that possibly fit, and fills in the only connection', async () => {
  await connect('pennylane', 'Our books');
  const { workflow, section, asked } = await draft();
  expect(screen.getByText(/^No AI is needed to run it/)).toBeVisible();
  // Only ids go out, never the name of the connection.
  expect(asked).toHaveBeenCalledWith(
    expect.any(String),
    'List unpaid invoices',
    {},
    undefined,
    expect.any(Object),
    ['pennylane/list-unpaid-invoices'],
  );
  await waitFor(() =>
    expect(within(section).getByLabelText('Connection to Pennylane')).toHaveValue(
      'Our books',
    ),
  );
  expect(
    within(section).getByText(
      'For the steps “Find the customer” and “List what is open”',
    ),
  ).toBeVisible();
  await expectNoAxeViolations(document.body);
  expect(await useIt(workflow.id)).toEqual(['Our books', 'Our books']);
});

it('asks once for all steps of an app when there are several connections', async () => {
  await connect('pennylane', 'Shop');
  await connect('pennylane', 'Studio');
  const { workflow, section } = await draft();
  const fields = within(section).getAllByRole('combobox');
  expect(fields).toHaveLength(1);
  expect(fields[0]).toHaveValue('');
  await user.selectOptions(within(section).getByRole('combobox'), 'Studio');
  expect(await useIt(workflow.id)).toEqual(['Studio', 'Studio']);
});

it('keeps the draft when connecting is cancelled or fails', async () => {
  const { workflow, section } = await draft();
  const open = async (): Promise<HTMLElement> => {
    await user.click(within(section).getByRole('button', { name: 'Connect Pennylane' }));
    return screen.findByRole('dialog', { name: 'Connect Pennylane' });
  };
  const first = await open();
  await user.click(within(first).getByRole('button', { name: 'Close' }));
  const isThere = (): void => {
    expect(
      screen.getByRole('heading', { name: 'Draft: Invoices of the week' }),
    ).toBeVisible();
    expect(within(section).getByRole('combobox')).toHaveValue('');
  };
  expect(screen.queryByRole('dialog', { name: 'Connect Pennylane' })).toBeNull();
  isThere();

  vi.spyOn(backend, 'saveAppConnection').mockRejectedValueOnce(
    new Error('Pennylane does not take this key.'),
  );
  const second = await open();
  await user.type(within(second).getByLabelText(/key|token/i), 'made-up-key');
  await user.click(within(second).getByRole('button', { name: /^Connect/ }));
  expect(
    await within(second).findByText('Pennylane does not take this key.'),
  ).toBeVisible();
  isThere();

  await user.click(within(second).getByRole('button', { name: /^Connect/ }));
  await waitFor(() =>
    expect(screen.queryByRole('dialog', { name: 'Connect Pennylane' })).toBeNull(),
  );
  await waitFor(() =>
    expect(within(section).getByRole('combobox')).toHaveValue('Pennylane'),
  );
  // What was asked for is still there too.
  expect(screen.getByLabelText('Describe your work in your own words')).toHaveValue(
    'List unpaid invoices',
  );
  expect(await useIt(workflow.id)).toEqual(['Pennylane', 'Pennylane']);
});

it('says on a paired phone that connecting is done on the computer', async () => {
  vi.spyOn(backendModule, 'pairedBrowser').mockReturnValue({
    level: 'full',
  } as ReturnType<typeof backendModule.pairedBrowser>);
  const { section } = await draft();
  expect(within(section).queryByRole('button', { name: /Connect/ })).toBeNull();
  expect(
    within(section).getByText(
      'Connect apps in the desktop app. Keys and sign-ins stay on that computer.',
    ),
  ).toBeVisible();
});
