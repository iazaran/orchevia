import { afterEach, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ConfirmHost } from './ConfirmDialog';
import { createDefaultProfile } from '../lib/agents';
import * as access from '../lib/backend';
import { __setMockBackendForTests, getBackend } from '../lib/backend';
import {
  EMPTY_PROFILE,
  PERSONAL_SETTING,
  serializePersonalProfile,
} from '../lib/personal';
import { taskOf } from '../lib/repeated-work';
import { builtinTemplates } from '../lib/templates';
import { createEmptyWorkflow, createSampleWorkflow } from '../lib/workflow';
import { localDayStart } from '../lib/dashboard';
import { daysInMonth, emptyUsageSummary, formatUsd } from '../lib/usage';
import { setUiMode } from '../lib/ui-mode';
import { TOUCH } from '../lib/use-media';
import { useAppStore } from '../store';
import { HomeView } from './HomeView';
import { CommandPalette, paletteMatches } from './CommandPalette';

afterEach(() => {
  vi.restoreAllMocks();
});

function seed(): void {
  __setMockBackendForTests();
  useAppStore.getState().setHomeTask('');
  const workflow = createEmptyWorkflow('Weekly report');
  const now = new Date().toISOString();
  useAppStore.setState({
    view: 'home',
    workflows: [
      {
        id: workflow.id,
        name: workflow.name,
        definition: workflow,
        createdAt: now,
        updatedAt: now,
      },
    ],
    runs: [
      { id: 'r-wait', workflowId: workflow.id, status: 'paused', startedAt: now },
      {
        id: 'r-fail',
        workflowId: workflow.id,
        status: 'failed',
        startedAt: now,
        finishedAt: now,
      },
    ],
    profiles: [],
    schedules: [],
    watchers: [],
    notifications: [],
    activeRuns: [],
    builtinTemplates: builtinTemplates(),
    userTemplates: [],
    pendingIntent: null,
    templateDomain: 'all',
    templateQuery: '',
  });
}

it('keeps drafts and attention visible while switching the amount shown on Home', () => {
  seed();
  setUiMode('simple');
  render(<HomeView />);
  const box = screen.getByLabelText('Describe what you want done');
  expect(screen.getByRole('heading', { name: 'Needs you' })).toBeVisible();
  expect(screen.getByRole('button', { name: 'Build with AI' })).toBeVisible();
  expect(screen.getByRole('button', { name: 'Apps' })).toBeVisible();
  expect(screen.getByRole('button', { name: 'Teach by example' })).toBeVisible();
  expect(
    within(screen.getByRole('group', { name: 'Example goals' })).getAllByRole('button'),
  ).toHaveLength(4);
  fireEvent.click(
    screen.getByRole('button', { name: 'Turn meeting notes into actions' }),
  );
  expect(box).toHaveFocus();
  expect(document.querySelector('.home-date time')).toHaveTextContent(/\d+:\d{2}/);
  expect((box as HTMLTextAreaElement).value).toContain('summer fair');
  expect(useAppStore.getState().pendingIntent).toBeNull();
  fireEvent.change(box, { target: { value: 'My unfinished idea' } });
  fireEvent.click(screen.getByRole('button', { name: 'More examples' }));
  expect(
    within(screen.getByRole('group', { name: 'Example goals' })).getAllByRole('button')
      .length,
  ).toBeGreaterThan(4);
  act(() => setUiMode('advanced'));
  expect(screen.getByLabelText('Describe what you want done')).toHaveValue(
    'My unfinished idea',
  );
  expect(screen.getByRole('button', { name: 'Apps' })).toBeVisible();
  act(() => setUiMode('simple'));
  expect(screen.getByRole('button', { name: 'Teach by example' })).toBeVisible();
  expect(screen.getByLabelText('Describe what you want done')).toHaveValue(
    'My unfinished idea',
  );
  act(() => setUiMode('advanced'));
});

it('keeps monthly usage even with no recent runs in Simple', async () => {
  seed();
  setUiMode('simple');
  try {
    useAppStore.setState({ runs: [], schedules: [] });
    const usage = emptyUsageSummary();
    usage.totals.agentAttempts = 3;
    vi.spyOn(getBackend(), 'usageSummary').mockResolvedValue(usage);
    render(<HomeView />);
    const month = await screen.findByRole('region', { name: 'Usage this month' });
    expect(await within(month).findByText('Tokens unknown')).toBeVisible();
  } finally {
    act(() => setUiMode('advanced'));
  }
});

it('drafts a typed goal in the generator and starts from a kind of work', () => {
  seed();
  render(<HomeView />);
  const goal = screen.getByLabelText('Describe what you want done');
  const draft = screen.getByRole('button', { name: /Build with AI/ });
  // Without a text it opens too, and helps to find the words.
  fireEvent.click(draft);
  expect(useAppStore.getState()).toMatchObject({
    view: 'workflows',
    pendingIntent: { kind: 'generate', goal: '' },
  });
  useAppStore.setState({ view: 'home', pendingIntent: null });
  fireEvent.click(screen.getByRole('button', { name: /Turn meeting notes/ }));
  expect(goal).toHaveValue('Turn meeting notes into action items and a follow-up email');
  fireEvent.click(draft);
  expect(useAppStore.getState().pendingIntent).toMatchObject({
    kind: 'generate',
    goal: 'Turn meeting notes into action items and a follow-up email',
  });
  expect(useAppStore.getState().view).toBe('workflows');

  useAppStore.setState({ view: 'home' });
  fireEvent.click(screen.getByRole('button', { name: /Media & design/ }));
  expect(useAppStore.getState().templateDomain).toBe('media');
  expect(useAppStore.getState().view).toBe('templates');
});

it('does a task once, right away, without adding a workflow', async () => {
  seed();
  const backend = __setMockBackendForTests();
  render(<HomeView />);
  const now = screen.getByRole('button', { name: 'Do it now' });
  expect(now).toBeDisabled();
  fireEvent.change(screen.getByLabelText('Describe what you want done'), {
    target: { value: 'Answer this guest.\nKeep {{their}} name.' },
  });
  const before = await backend.listWorkflows();
  // Without an AI there is nobody to do it.
  vi.spyOn(backend, 'listAgentProfiles')
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce([]);
  fireEvent.click(now);
  await waitFor(() => expect(useAppStore.getState().connectAiOpen).toBe(true));
  expect(useAppStore.getState().view).toBe('home');
  useAppStore.setState({ view: 'home' });
  // Several, and none for everyday tasks: Orchevia asks instead of guessing.
  await backend.saveAgentProfile({
    ...createDefaultProfile('codex'),
    name: 'My builder',
    role: 'implementation',
  });
  const profile = await backend.saveAgentProfile({
    ...createDefaultProfile('claude'),
    name: 'My reader',
    role: 'deepReview',
    workingDirMode: 'profile',
    workingDir: '/home/me/project',
    permissionLevel: 'fullAccess',
  });
  fireEvent.click(now);
  const question = await screen.findByRole('dialog', {
    name: 'Which AI should do your tasks?',
  });
  expect(await backend.listRuns()).toHaveLength(0);
  expect(question).toHaveTextContent('“Answer this guest” starts as soon as you choose.');
  // The next task can be in the box already. The question is about this one.
  act(() => useAppStore.getState().setHomeTask('Something else'));
  const reader = within(question).getByRole('button', { name: /My reader/ });
  expect(reader).toHaveTextContent(
    'Works in its folder /home/me/project and with full access to this computer.',
  );
  fireEvent.click(reader);
  await waitFor(() => expect(useAppStore.getState().view).toBe('runs'));
  // The box is empty for the next task, and says who does it, and where.
  const box = screen.getByLabelText('Describe what you want done');
  expect(box).toHaveValue('Something else');
  fireEvent.change(box, { target: { value: 'Answer the next one' } });
  expect((await backend.roleMapDefault())['generalPurpose']).toBe(profile.id);
  expect(await screen.findByText(/does it now, in its folder/)).toHaveTextContent(
    'My reader does it now, in its folder /home/me/project and with full access to this computer. Change',
  );
  const [run] = await backend.listRuns();
  expect(run?.execution?.file).toEqual({ name: 'Answer this guest', path: '' });
  expect(useAppStore.getState().activeRunId).toBe(run?.id);
  const step = (await backend.getRunWorkflow(run?.id ?? ''))?.nodes[1];
  expect(step?.config).toMatchObject({
    agentProfileId: profile.id,
    prompt: 'Answer this guest.\nKeep \\{{their}} name.',
  });
  expect(await backend.listWorkflows()).toEqual(before);
});

it('says that a task has started when only the look at it fails', async () => {
  localStorage.clear();
  seed();
  const backend = __setMockBackendForTests();
  for (const one of await backend.listAgentProfiles())
    await backend.deleteAgentProfile(one.id);
  await backend.saveAgentProfile(createDefaultProfile('claude'));
  await useAppStore.getState().refreshProfiles();
  useAppStore.setState({ uiNotices: [] });
  vi.spyOn(backend, 'getRun').mockRejectedValue(new Error('No answer came.'));
  render(<HomeView />);
  fireEvent.change(screen.getByLabelText('Describe what you want done'), {
    target: { value: 'Answer this guest.' },
  });
  await screen.findByText(/does it now, in a new folder of the task/);
  fireEvent.click(screen.getByRole('button', { name: 'Do it now' }));
  await waitFor(() =>
    expect(useAppStore.getState().uiNotices.map(({ text }) => text)).toEqual([
      expect.stringMatching(/^The run has started, but it could not be shown yet\./),
    ]),
  );
  const [run] = await backend.listRuns();
  expect(useAppStore.getState().activeRunId).toBe(run?.id);
});

it('starts only the AI that it names, as it names it', async () => {
  localStorage.clear();
  seed();
  const backend = __setMockBackendForTests();
  for (const one of await backend.listAgentProfiles())
    await backend.deleteAgentProfile(one.id);
  const first = await backend.saveAgentProfile({
    ...createDefaultProfile('claude'),
    permissionLevel: 'cliSettings',
  });
  await useAppStore.getState().refreshProfiles();
  render(<HomeView />);
  fireEvent.change(screen.getByLabelText('Describe what you want done'), {
    target: { value: 'Answer this guest' },
  });
  const words = await screen.findByText(/does it now, in a new folder of the task/);
  // Another device gave it more rights in the meantime.
  await backend.saveAgentProfile({ ...first, permissionLevel: 'fullAccess' });
  const now = screen.getByRole('button', { name: 'Do it now' });
  fireEvent.click(now);
  await waitFor(() =>
    expect(words).toHaveTextContent('with full access to this computer'),
  );
  await waitFor(() => expect(now).toBeEnabled());
  expect(await backend.listRuns()).toHaveLength(0);
  // Another model, or one more right, waits for another press as well.
  await backend.saveAgentProfile({
    ...first,
    permissionLevel: 'fullAccess',
    model: 'other-model',
  });
  fireEvent.click(now);
  await waitFor(() =>
    expect(useAppStore.getState().uiNotices.at(-1)?.text).toContain(
      'just changed: the model (now other-model).',
    ),
  );
  await waitFor(() => expect(now).toBeEnabled());
  // Nothing starts when its settings cannot be read, and the person reads why.
  vi.spyOn(backend, 'getSetting').mockRejectedValueOnce(new Error('No connection.'));
  fireEvent.click(now);
  await waitFor(() =>
    expect(useAppStore.getState().uiNotices.at(-1)?.text).toBe('No connection.'),
  );
  await waitFor(() => expect(now).toBeEnabled());
  expect(await backend.listRuns()).toHaveLength(0);
  fireEvent.click(now);
  await waitFor(() => expect(useAppStore.getState().view).toBe('runs'));
  expect(await backend.listRuns()).toHaveLength(1);
});

it('starts a task once, also when Home was left in the meantime', async () => {
  localStorage.clear();
  seed();
  const backend = __setMockBackendForTests();
  for (const one of await backend.listAgentProfiles())
    await backend.deleteAgentProfile(one.id);
  await backend.saveAgentProfile(createDefaultProfile('claude'));
  await useAppStore.getState().refreshProfiles();
  let go = (): void => undefined;
  const list = backend.listAgentProfiles.bind(backend);
  const first = render(<HomeView />);
  const box = (): HTMLElement => screen.getByLabelText('Describe what you want done');
  const now = (): HTMLElement =>
    screen.getByRole('button', { name: /^(Do it now|Starting…)$/ });
  fireEvent.change(box(), { target: { value: 'Answer this guest' } });
  await screen.findByText(/does it now, in a new folder of the task/);
  vi.spyOn(backend, 'listAgentProfiles').mockImplementationOnce(
    () => new Promise((resolve) => (go = () => resolve(list()))),
  );
  fireEvent.click(now());
  first.unmount();
  render(<HomeView />);
  expect(now()).toBeDisabled();
  // What is written for the next task stays.
  fireEvent.change(box(), { target: { value: 'Answer the next guest' } });
  expect(now()).toBeDisabled();
  go();
  await waitFor(() => expect(now()).toBeEnabled());
  expect(await backend.listRuns()).toHaveLength(1);
  expect(box()).toHaveValue('Answer the next guest');
});

it('starts a task with its own files, also when the next one is in the box', async () => {
  localStorage.clear();
  seed();
  const backend = __setMockBackendForTests();
  for (const name of ['One', 'Two'])
    await backend.saveAgentProfile({ ...createDefaultProfile('claude'), name });
  await useAppStore.getState().refreshProfiles();
  useAppStore.setState({ homeTask: 'Add up A', homeFiles: ['/home/me/a.pdf'] });
  render(<HomeView />);
  fireEvent.click(screen.getByRole('button', { name: 'Do it now' }));
  const chooser = await screen.findByRole('dialog', {
    name: 'Which AI should do your tasks?',
  });
  const next = { homeTask: 'Translate B', homeFiles: ['/home/me/b.pdf'] };
  act(() => useAppStore.setState(next));
  fireEvent.click(within(chooser).getByRole('button', { name: /^Two/ }));
  await waitFor(async () => expect(await backend.listRuns()).toHaveLength(1));
  const [run] = await backend.listRuns();
  const workflow = await backend.getRunWorkflow(run?.id ?? '');
  if (workflow === null) throw new Error('The run keeps its workflow.');
  expect(taskOf(workflow)).toMatchObject({
    prompt: 'Add up A',
    files: ['/home/me/a.pdf'],
  });
  expect(useAppStore.getState()).toMatchObject(next);
});

it('shows what is already there for a goal before an AI drafts something new', () => {
  seed();
  render(<HomeView />);
  const goal = screen.getByLabelText('Describe what you want done');
  expect(screen.queryByText('Already there:')).toBeNull();
  fireEvent.change(goal, {
    target: { value: 'Turn my meeting notes into a list of actions' },
  });
  expect(screen.getByText('Already there:')).toBeInTheDocument();
  fireEvent.click(
    screen.getByRole('button', { name: 'Template: Meeting Notes to Actions' }),
  );
  expect(useAppStore.getState()).toMatchObject({
    view: 'templates',
    templateDomain: 'all',
    templateQuery: 'Meeting Notes to Actions',
  });
});

it('makes a workflow with a fitting action, and starts nothing', async () => {
  localStorage.clear();
  seed();
  const backend = getBackend();
  await backend.saveAppConnection({
    app: 'odoo',
    name: 'Shop',
    settings: { address: 'my-company.odoo.com', version: 'new' },
    key: 'made-up-key',
  });
  const start = vi.spyOn(backend, 'runWorkflow');
  const doAction = vi.spyOn(backend, 'tryAppAction');
  render(<HomeView />);
  expect(screen.queryByText('Ready without AI:')).toBeNull();
  fireEvent.change(screen.getByLabelText('Describe what you want done'), {
    target: { value: 'Show me the overdue invoices' },
  });
  const ready = screen.getByRole('group', { name: 'Ready actions without AI' });
  await waitFor(() =>
    expect(within(ready).getAllByRole('button')[0]).toHaveTextContent(
      'List unpaid invoices in Odoo',
    ),
  );
  expect(within(ready).getAllByRole('button')).toHaveLength(3);
  const choose = within(ready).getAllByRole('button')[0];
  if (choose === undefined) throw new Error('fixture');
  // Two quick clicks make one workflow.
  fireEvent.click(choose);
  fireEvent.click(choose);
  await waitFor(() => expect(useAppStore.getState().view).toBe('workflows'));
  const made = (await backend.listWorkflows()).filter(
    ({ name }) => name === 'List unpaid invoices in Odoo',
  );
  expect(made).toHaveLength(1);
  const workflow = made[0]?.definition;
  const { nodes = [], edges = [] } = workflow ?? {};
  const next = (id: string | undefined): string[] =>
    edges.filter(({ source }) => source === id).map(({ target }) => target);
  const [first] = nodes.filter(({ type }) => type === 'start');
  const [action] = nodes.filter(({ id }) => next(first?.id).includes(id));
  const [tell] = nodes.filter(({ id }) => next(action?.id).includes(id));
  const [end] = nodes.filter(({ id }) => next(tell?.id).includes(id));
  expect(nodes).toHaveLength(4);
  expect(action).toMatchObject({
    type: 'http',
    config: {
      appAction: {
        app: 'odoo',
        action: 'list-unpaid-invoices',
        account: 'Shop',
        fields: { overdue: 'yes' },
      },
    },
  });
  expect(tell).toMatchObject({
    type: 'message',
    config: { message: `{{node.${action?.id ?? ''}.text}}` },
  });
  expect(end?.type).toBe('end');
  expect(useAppStore.getState()).toMatchObject({
    activeWorkflowId: workflow?.id,
    selectedNodeId: action?.id,
  });
  expect(start).not.toHaveBeenCalled();
  expect(doAction).not.toHaveBeenCalled();
  expect(await backend.listRuns()).toEqual([]);
});

it('opens the list of apps from Home', () => {
  seed();
  render(<HomeView />);
  fireEvent.click(screen.getByRole('button', { name: 'Apps' }));
  expect(useAppStore.getState().appsOpen).toBe('');
  useAppStore.setState({ appsOpen: null });
});

it('offers a browser that may not change workflows no apps and no actions', () => {
  seed();
  vi.spyOn(access, 'mayEdit').mockReturnValue(false);
  useAppStore.getState().setAppsOpen('');
  expect(useAppStore.getState().appsOpen).toBeNull();
  useAppStore.getState().setHomeTask('Who owes me money?');
  render(<HomeView />);
  expect(screen.queryByRole('button', { name: 'Apps' })).toBeNull();
  expect(screen.queryByText('Ready without AI:')).toBeNull();
});

it('offers a person who has not opened setup a sample and the setup questions', async () => {
  seed();
  useAppStore.setState({ runs: [], firstResultOpen: false, wizardOpen: false });
  render(<HomeView />);
  const setup = screen.getByRole('region', { name: /Get set up/ });
  // The example opens at once, and nothing else on the page leads to it or asks
  // about the work again.
  fireEvent.click(await within(setup).findByRole('button', { name: 'Try an example' }));
  expect(
    screen.getByRole('dialog', { name: 'Example with made-up invoices' }),
  ).toBeInTheDocument();
  expect(useAppStore.getState().firstResultOpen).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: 'Close the example' }));
  expect(screen.getAllByRole('button', { name: 'Try an example' })).toHaveLength(1);
  expect(screen.queryByRole('region', { name: 'Make Orchevia yours' })).toBeNull();
  fireEvent.click(within(setup).getByRole('button', { name: 'Answer setup questions' }));
  expect(useAppStore.getState().wizardOpen).toBe(true);
  useAppStore.setState({ firstResultOpen: false, wizardOpen: false });
});

it.each([
  // Skipping setup saves empty answers too.
  [PERSONAL_SETTING, serializePersonalProfile(EMPTY_PROFILE)],
  // Versions before 0.6.0 saved only that setup was finished.
  ['onboarding.completed', '1'],
])(
  'takes a person who went through setup to the First Workflow (%s)',
  async (...saved) => {
    seed();
    await getBackend().setSetting(...saved);
    useAppStore.setState({ runs: [] });
    render(<HomeView />);
    await screen.findByRole('region', { name: 'Make Orchevia yours' });
    const setup = screen.getByRole('region', { name: /Get set up/ });
    expect(
      within(setup).queryByRole('button', { name: 'Answer setup questions' }),
    ).toBeNull();
    fireEvent.click(within(setup).getByRole('button', { name: 'Try First Workflow' }));
    expect(useAppStore.getState().templateDomain).toBe('start');
    expect(useAppStore.getState().templateQuery).toBe('First Workflow');
    expect(useAppStore.getState().view).toBe('templates');
  },
);

it('lists what needs you, the setup left and recent work', () => {
  seed();
  render(<HomeView />);
  const attention = screen.getByRole('region', { name: 'Needs you' });
  expect(within(attention).getByText('Waiting')).toBeInTheDocument();
  expect(within(attention).getByText('Failed')).toBeInTheDocument();
  const setup = screen.getByRole('region', { name: /Get set up · 1 of 3/ });
  const done = within(setup).getByText('Run your first workflow').closest('li');
  expect(done).toHaveClass('done');
  expect(done).toHaveTextContent('(done)');
  fireEvent.click(within(setup).getAllByRole('button', { name: 'Start' })[0]!);
  expect(useAppStore.getState().connectAiOpen).toBe(true);
  useAppStore.setState({ view: 'home' });
  const workflows = screen.getByRole('region', { name: 'Your workflows' });
  fireEvent.click(within(workflows).getByRole('button', { name: 'Run Weekly report' }));
  expect(useAppStore.getState().pendingIntent).toEqual({ kind: 'run' });
  expect(useAppStore.getState().view).toBe('workflows');
});

it('shows a running run’s progress, what needs you, this month’s usage and what is next', async () => {
  seed();
  const backend = __setMockBackendForTests();
  const workflow = useAppStore.getState().workflows[0]!.definition;
  workflow.nodes.push(
    { id: 'draft', type: 'agent', label: 'Draft', position: { x: 0, y: 0 }, config: {} },
    { id: 'edit', type: 'agent', label: 'Edit', position: { x: 0, y: 0 }, config: {} },
  );
  const now = new Date().toISOString();
  const soon = new Date(Date.now() + 30 * 60_000).toISOString();
  useAppStore.setState({
    runs: [
      { id: 'r-live', workflowId: workflow.id, status: 'running', startedAt: now },
      ...useAppStore.getState().runs,
    ],
    notifications: [
      // About the waiting run, which is already listed: shown once.
      {
        id: 2,
        kind: 'approval',
        title: 'Approval needed',
        body: 'Weekly report waits.',
        runId: 'r-wait',
        createdAt: now,
        read: false,
      },
      {
        id: 1,
        kind: 'findings',
        title: '3 findings to fix',
        body: 'Two reviewers agreed.',
        createdAt: now,
        read: false,
      },
    ],
    schedules: [
      {
        id: 's',
        name: 'Morning digest',
        workflowId: workflow.id,
        kind: { kind: 'daily', hour: 9, minute: 0 },
        timezone: 'UTC',
        enabled: true,
        trusted: true,
        missedPolicy: 'skip',
        nextRunAt: soon,
      },
    ],
  });
  vi.spyOn(backend, 'getRunWorkflow').mockResolvedValue(workflow);
  vi.spyOn(backend, 'getRunResults').mockResolvedValue([
    {
      id: 1,
      runId: 'r-live',
      nodeId: 'draft',
      status: 'succeeded',
      stdout: '',
      stderr: '',
      startedAt: now,
    },
    {
      id: 2,
      runId: 'r-live',
      nodeId: 'edit',
      status: 'running',
      stdout: '',
      stderr: '',
      startedAt: now,
    },
  ]);
  const summary = emptyUsageSummary();
  summary.totals.agentAttempts = 12;
  summary.totals.inputTokens = 1_500_000;
  summary.totals.coverage.inputTokens = 12;
  summary.totals.coverage.outputTokens = 12;
  summary.totals.reportedUsd = 4.5;
  summary.totals.reportedUsdAttempts = 12;
  summary.byWorkflow = [
    {
      workflowId: workflow.id,
      workflowName: 'Weekly report',
      runs: 3,
      agentAttempts: 12,
      reportedUsd: 4.5,
      unknownUsdAttempts: 0,
    },
  ];
  summary.providerDays = [
    {
      day: now.slice(0, 10),
      adapter: 'claude',
      agentAttempts: 12,
      durationMs: 1000,
      reportedUsd: 4.5,
      reportedUsdAttempts: 12,
      allAgentAttempts: 12,
      allDurationMs: 1000,
    },
  ];
  const usage = vi.spyOn(backend, 'usageSummary').mockResolvedValue(summary);
  vi.spyOn(backend, 'getSetting').mockImplementation((key) =>
    Promise.resolve(
      key === 'usage.plans'
        ? JSON.stringify({ claude: { billing: 'subscription', monthlyUsd: 300 } })
        : null,
    ),
  );
  render(<HomeView />);

  const live = screen.getByRole('region', { name: /Running now/ });
  expect(await within(live).findByText('1 of 2 steps done · Edit')).toBeInTheDocument();
  expect(
    within(live).getByRole('progressbar', { name: 'Weekly report progress' }),
  ).toHaveAttribute('aria-valuenow', '1');
  expect(screen.getByRole('list', { name: 'Right now' })).toHaveTextContent('1 running');

  const attention = screen.getByRole('region', { name: /Needs you/ });
  expect(within(attention).queryByText('Approval needed')).toBeNull();
  expect(within(attention).getByText('3 findings to fix')).toBeInTheDocument();
  fireEvent.click(within(attention).getByRole('button', { name: 'Inbox' }));
  expect(useAppStore.getState().view).toBe('inbox');

  const month = screen.getByRole('region', { name: /Usage this month/ });
  await waitFor(() => {
    expect(within(month).getByText('API value').parentElement).toHaveTextContent(
      'USD 4.50',
    );
  });
  expect(within(month).getByText('1.5M')).toBeInTheDocument();
  expect(within(month).getByRole('list', { name: /used an AI most/ })).toHaveTextContent(
    'Weekly report12',
  );
  // The month so far, in whole UTC days.
  // A monthly plan's fee for the one day it was used, never the API value.
  const day = now.slice(0, 10);
  const estimate = formatUsd(300 / daysInMonth(day));
  expect(
    within(month).getByText('Estimated on your plans').parentElement,
  ).toHaveTextContent(estimate);
  const tile = screen.getByRole('button', { name: /Cost this month/ });
  expect(tile).toHaveTextContent(estimate);
  expect(tile).not.toHaveTextContent('USD 4.50');
  // The UTC month so far, in whole days.
  const filter = usage.mock.calls[0]?.[0];
  expect(filter?.from).toBe(`${now.slice(0, 7)}-01T00:00:00.000Z`);
  expect(Date.parse(filter?.to ?? '')).toBe(
    Date.parse(`${day}T00:00:00.000Z`) + 86_400_000,
  );

  const next = screen.getByRole('region', { name: /Up next/ });
  expect(within(next).getByText('Morning digest')).toBeInTheDocument();
  expect(within(next).getByText(/^in (29|30) min$/)).toBeInTheDocument();
});

it('uses the time of the history reply for a run that finished between Home ticks', async () => {
  seed();
  const before = new Date(2026, 10, 3, 12).getTime();
  const clock = vi.spyOn(Date, 'now').mockReturnValue(before);
  vi.spyOn(getBackend(), 'runStamps').mockImplementation(() => {
    clock.mockReturnValue(before + 3000);
    return Promise.resolve([
      {
        workflowId: 'w',
        status: 'succeeded',
        startedAt: new Date(before + 1000).toISOString(),
        finishedAt: new Date(before + 2000).toISOString(),
      },
    ]);
  });
  render(<HomeView />);
  fireEvent.click(await screen.findByText('Workflow reliability'));
  expect(await screen.findByText('Succeeded: 1')).toBeInTheDocument();
  expect(screen.getByText(/Median time:/)).toHaveTextContent('1/1');
});

it('waits for older active runs and refreshes the report on recovery', async () => {
  seed();
  useAppStore.setState({ activeRunsLate: false, runsCurrent: true });
  const read = vi
    .spyOn(getBackend(), 'runStamps')
    .mockResolvedValue([
      { workflowId: 'w', startedAt: new Date().toISOString(), status: 'succeeded' },
    ]);
  render(<HomeView />);
  fireEvent.click(await screen.findByText('Workflow reliability'));
  const save = await screen.findByRole('button', { name: 'Save report as CSV' });
  expect(save).toBeEnabled();
  act(() => useAppStore.setState({ activeRunsLate: true }));
  expect(save).toBeDisabled();
  act(() => useAppStore.setState({ activeRunsLate: false }));
  await waitFor(() => expect(save).toBeEnabled());
  expect(read.mock.calls.length).toBeGreaterThan(1);
});

it('rereads the full window before saving if an old run vanished on another device', async () => {
  seed();
  const backend = getBackend();
  const save = vi.spyOn(backend, 'saveTextAs').mockResolvedValue(null);
  const startedAt = new Date().toISOString();
  const kept = { workflowId: 'kept', startedAt, status: 'succeeded' as const };
  const removed = {
    workflowId: 'gone',
    startedAt,
    status: 'failed' as const,
    failedRunId: 'old',
  };
  const read = vi
    .spyOn(backend, 'runStamps')
    .mockResolvedValueOnce([kept, removed])
    .mockResolvedValue([kept]);
  render(<HomeView />);
  fireEvent.click(await screen.findByText('Workflow reliability'));
  expect(await screen.findByText('Open last failure')).toBeVisible();
  fireEvent.click(screen.getByText('Save report as CSV'));
  await waitFor(() => expect(save).toHaveBeenCalledOnce());
  expect(save.mock.calls[0]?.[1].split('\n')).toHaveLength(2);
  expect(screen.queryByText('Open last failure')).toBeNull();
  read.mockRejectedValueOnce(new Error('Offline'));
  fireEvent.click(screen.getByText('Save report as CSV'));
  expect(await screen.findByText('Try again')).toBeVisible();
  expect(save).toHaveBeenCalledOnce();
});

it('retries a partial history without offering an incomplete download', async () => {
  seed();
  const backend = __setMockBackendForTests();
  const startedAt = new Date().toISOString();
  const read = vi
    .spyOn(backend, 'runStamps')
    .mockRejectedValueOnce(new Error('Offline'))
    .mockResolvedValue([
      { workflowId: 'w', startedAt, status: 'succeeded' },
      { workflowId: 'w', startedAt, status: 'failed', practice: true },
      { workflowId: 'w', startedAt, status: 'failed', unreadable: true },
    ]);
  render(<HomeView />);
  const retry = await screen.findByRole('button', { name: 'Try again' });
  expect(screen.queryByText('Workflow reliability')).toBeNull();
  fireEvent.click(retry);
  expect(await screen.findByText('Workflow reliability')).toBeInTheDocument();
  expect(read).toHaveBeenCalledTimes(2);
  expect(screen.getByRole('button', { name: /Success rate/ })).toHaveTextContent('100%');
});

it('counts the whole window from the backend, not the capped recent list', async () => {
  seed();
  const backend = __setMockBackendForTests();
  const startedAt = new Date().toISOString();
  const stamps = Array.from({ length: 150 }, () => ({
    workflowId: 'w',
    status: 'succeeded' as const,
    startedAt,
    finishedAt: startedAt,
  }));
  const window = vi.spyOn(backend, 'runStamps').mockResolvedValue(stamps);
  vi.spyOn(backend, 'usageSummary').mockResolvedValue(emptyUsageSummary());
  render(<HomeView />);
  const runs = screen.getByRole('button', { name: /Runs, last 7 days/ });
  await waitFor(() => {
    expect(runs).toHaveTextContent('150');
  });
  // From local midnight of the first of 30 days.
  const since = Date.parse(window.mock.calls[0]?.[0] ?? '');
  expect(since).toBe(localDayStart(Date.now(), 29));
  // No plans: the cost tile says so instead of showing the API value.
  expect(screen.getByRole('button', { name: /Cost this month/ })).toHaveTextContent(
    'Enter your plans in Usage for an estimate',
  );
});

it('says where the items that did not fit are', () => {
  seed();
  const startedAt = new Date().toISOString();
  useAppStore.setState({
    runs: Array.from({ length: 5 }, (_, i) => ({
      id: `w${String(i)}`,
      workflowId: `wf${String(i)}`,
      status: 'paused' as const,
      startedAt,
    })),
    notifications: [
      {
        id: 1,
        kind: 'findings',
        title: 'Findings',
        body: '',
        createdAt: startedAt,
        read: false,
      },
      {
        id: 2,
        kind: 'success',
        title: 'Done',
        body: '',
        createdAt: startedAt,
        read: false,
      },
    ],
  });
  render(<HomeView />);
  const attention = screen.getByRole('region', { name: /Needs you/ });
  fireEvent.click(within(attention).getByRole('button', { name: /1 more in Runs/ }));
  expect(useAppStore.getState().view).toBe('runs');
  fireEvent.click(within(attention).getByRole('button', { name: /1 more in the Inbox/ }));
  expect(useAppStore.getState().view).toBe('inbox');
  expect(within(attention).queryByText('Done')).toBeNull();
});

it('keeps older waiting runs, says when opening fails, and marks overdue slots due', async () => {
  seed();
  const backend = __setMockBackendForTests();
  const long = new Date(Date.now() - 3 * 86_400_000).toISOString();
  const past = new Date(Date.now() - 5 * 60_000).toISOString();
  const workflow = useAppStore.getState().workflows[0]!;
  useAppStore.setState({
    runs: [],
    // Out of the recent list, still waiting.
    activeRuns: [
      { id: 'old-wait', workflowId: workflow.id, status: 'paused', startedAt: long },
    ],
    schedules: [
      {
        id: 's',
        name: 'Nightly',
        workflowId: workflow.id,
        kind: { kind: 'daily', hour: 9, minute: 0 },
        timezone: 'UTC',
        enabled: true,
        trusted: true,
        missedPolicy: 'skip',
        nextRunAt: past,
      },
    ],
    uiNotices: [],
  });
  vi.spyOn(backend, 'getRun').mockResolvedValue(null);
  const summary = emptyUsageSummary();
  summary.totals.agentAttempts = 3;
  vi.spyOn(backend, 'usageSummary').mockResolvedValue(summary);
  render(<HomeView />);
  const attention = screen.getByRole('region', { name: /Needs you/ });
  expect(within(attention).getByText('Weekly report')).toBeInTheDocument();
  fireEvent.click(within(attention).getByRole('button', { name: 'Review' }));
  await waitFor(() => {
    expect(useAppStore.getState().uiNotices.map((n) => n.text)).toContain(
      "Unknown run 'old-wait'.",
    );
  });
  const next = screen.getByRole('region', { name: /Up next/ });
  expect(within(next).getByText('due now')).toBeInTheDocument();
  expect(screen.getByText('Next run: Nightly, due now')).toBeVisible();
  // A CLI that reports no tokens shows unknown, never a measured zero.
  const month = screen.getByRole('region', { name: /Usage this month/ });
  expect(await within(month).findByText('Tokens unknown')).toBeInTheDocument();
  expect(within(month).getByText('API value unknown')).toBeInTheDocument();
});

it('opens all saved workflows before the first run and counts beyond the six previews', () => {
  seed();
  const saved = useAppStore.getState().workflows[0]!;
  const workflows = Array.from({ length: 7 }, (_, i) => ({
    ...saved,
    id: String(i),
    name: 'Saved ' + String(i),
  }));
  useAppStore.setState({ runs: [], workflows });
  render(<HomeView />);
  const cards = within(screen.getByRole('region', { name: 'Your workflows' }));
  expect(cards.getAllByRole('listitem')).toHaveLength(6);
  fireEvent.click(cards.getByRole('button', { name: 'All workflows (7)' }));
  expect(useAppStore.getState().view).toBe('workflows');
  expect(useAppStore.getState().pendingIntent).toBeNull();
});

it('keeps the figures and the chart out of a fresh install', () => {
  seed();
  useAppStore.setState({ runs: [] });
  render(<HomeView />);
  expect(screen.queryByRole('region', { name: 'Workspace at a glance' })).toBeNull();
  expect(screen.queryByRole('region', { name: /Activity/ })).toBeNull();
  // Nor what is empty: work that has not begun needs nothing and costs nothing.
  for (const name of ['Running now', 'Up next', 'Recent runs', 'Needs you'])
    expect(screen.queryByRole('region', { name })).toBeNull();
  expect(screen.queryByRole('region', { name: 'Usage this month' })).toBeNull();
  expect(screen.getByRole('region', { name: /Get set up · 0 of 3/ })).toBeInTheDocument();
});

it('leaves the sample of Orchevia out until there is work of the person', () => {
  seed();
  const sample = createSampleWorkflow();
  const at = new Date().toISOString();
  const stored = { ...useAppStore.getState().workflows[0]!, id: 'mine', name: 'Mine' };
  useAppStore.setState({
    runs: [],
    workflows: [
      {
        id: sample.id,
        name: sample.name,
        definition: sample,
        createdAt: at,
        updatedAt: at,
      },
    ],
  });
  render(<HomeView />);
  expect(screen.queryByRole('region', { name: 'Your workflows' })).toBeNull();
  act(() => {
    const { workflows } = useAppStore.getState();
    useAppStore.setState({ workflows: [...workflows, stored] });
  });
  const list = screen.getByRole('region', { name: 'Your workflows' });
  expect(within(list).getAllByRole('listitem')).toHaveLength(2);
});

it('puts what waits for an answer above the question, and its number opens it', async () => {
  seed();
  render(<HomeView />);
  const needs = screen.getByRole('region', { name: 'Needs you' });
  expect(needs.nextElementSibling).toHaveClass('home-hero');
  const { openRunInRuns } = useAppStore.getState();
  const open = vi.fn(() => Promise.resolve(true));
  act(() => useAppStore.setState({ openRunInRuns: open }));
  fireEvent.click(screen.getByRole('button', { name: '1 waiting for you' }));
  await waitFor(() => expect(open).toHaveBeenCalledWith('r-wait'));
  act(() => useAppStore.setState({ openRunInRuns }));
  // A failure holds nothing up: it stands below the question.
  act(() =>
    useAppStore.setState({
      runs: useAppStore.getState().runs.filter(({ id }) => id !== 'r-wait'),
    }),
  );
  expect(
    screen.getByRole('region', { name: 'Needs you' }).previousElementSibling,
  ).toHaveClass('home-hero');
});

it('offers the assistant that a goal describes', () => {
  seed();
  render(<HomeView />);
  fireEvent.change(screen.getByLabelText('Describe what you want done'), {
    target: { value: 'Answer guests’ messages, but I want to read each answer first' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Assistant: Front desk' }));
  expect(useAppStore.getState()).toMatchObject({
    view: 'assistants',
    assistantOpen: 'front-desk',
  });
});

it('finds views, workflows, templates and drafts from a long query', () => {
  seed();
  const onClose = vi.fn();
  render(<CommandPalette onClose={onClose} onOpenWizard={() => undefined} />);
  const box = screen.getByRole('combobox', {
    name: 'Search views, workflows, templates and actions',
  });
  expect(box).toHaveFocus();
  fireEvent.change(box, { target: { value: 'run weekly' } });
  expect(screen.getByRole('option', { name: /Run Weekly report/ })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  fireEvent.keyDown(box, { key: 'Enter' });
  expect(onClose).toHaveBeenCalled();
  expect(useAppStore.getState().pendingIntent).toEqual({ kind: 'run' });

  fireEvent.change(box, { target: { value: 'video cuts' } });
  fireEvent.keyDown(box, { key: 'Enter' });
  expect(useAppStore.getState().view).toBe('templates');
  expect(useAppStore.getState().templateQuery).toBe('Social Video Cuts');

  fireEvent.change(box, { target: { value: 'summarize my inbox every morning' } });
  const draft = screen.getByRole('option', { name: /Build with AI/ });
  fireEvent.click(draft);
  expect(useAppStore.getState().pendingIntent).toMatchObject({
    kind: 'generate',
    goal: 'summarize my inbox every morning',
  });
  expect(
    paletteMatches(
      {
        id: 'x',
        label: 'Usage & costs',
        group: 'Go to',
        icon: 'usage',
        run: () => undefined,
      },
      'GO usage',
    ),
  ).toBe(true);
});

it('moves through results with the arrow keys', () => {
  seed();
  render(<CommandPalette onClose={() => undefined} onOpenWizard={() => undefined} />);
  const box = screen.getByRole('combobox');
  const options = screen.getAllByRole('option');
  expect(options[0]).toHaveAttribute('aria-selected', 'true');
  fireEvent.keyDown(box, { key: 'ArrowDown' });
  expect(screen.getAllByRole('option')[1]).toHaveAttribute('aria-selected', 'true');
  fireEvent.keyDown(box, { key: 'ArrowUp' });
  fireEvent.keyDown(box, { key: 'ArrowUp' });
  const all = screen.getAllByRole('option');
  expect(all[all.length - 1]).toHaveAttribute('aria-selected', 'true');
  expect(box).toHaveAttribute('aria-activedescendant', all[all.length - 1]?.id);
});

it('reads schedules again every 30 seconds so Up next moves on', () => {
  vi.useFakeTimers();
  try {
    seed();
    const original = useAppStore.getState().refreshAutomations;
    const refresh = vi.fn().mockResolvedValue(undefined);
    useAppStore.setState({ refreshAutomations: refresh });
    const { unmount } = render(<HomeView />);
    vi.advanceTimersByTime(29_000);
    expect(refresh).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1_000);
    expect(refresh).toHaveBeenCalledTimes(1);
    unmount();
    vi.advanceTimersByTime(60_000);
    expect(refresh).toHaveBeenCalledTimes(1);
    useAppStore.setState({ refreshAutomations: original });
  } finally {
    vi.useRealTimers();
  }
});

it('offers personal setup until the person tells it about their work', async () => {
  seed();
  localStorage.clear();
  // Everything works: the steps, which ask for the same, are gone.
  useAppStore.setState({
    wizardOpen: false,
    profiles: [createDefaultProfile('claude')],
    watchers: [
      {
        id: 'w',
        name: 'New mail',
        workflowId: useAppStore.getState().workflows[0]!.id,
        kind: 'newMail',
        repoDir: '',
        checkIntervalSecs: 300,
        enabled: false,
      },
    ],
  });
  render(<HomeView />);
  const offer = await screen.findByRole('region', { name: 'Make Orchevia yours' });
  fireEvent.click(within(offer).getByRole('button', { name: 'Personalize' }));
  expect(useAppStore.getState().wizardOpen).toBe(true);
  useAppStore.setState({ wizardOpen: false });
  fireEvent.click(screen.getByRole('button', { name: 'Dismiss personal setup' }));
  expect(screen.queryByRole('region', { name: 'Make Orchevia yours' })).toBeNull();
});

it('shows ideas and ready-made workflows for the person’s work', async () => {
  seed();
  const backend = __setMockBackendForTests();
  await backend.setSetting(
    'personal.profile',
    JSON.stringify({
      roles: ['travel'],
      tasks: ['travel'],
      apps: [],
      ideas: ['Build a 5-day Rome itinerary'],
    }),
  );
  // A task that is still in the box has nothing to do with a suggestion.
  const box = { homeTask: 'Add up these invoices', homeFiles: ['/home/me/invoices.pdf'] };
  useAppStore.setState({ wizardOpen: false, ...box });
  render(<HomeView />);
  const card = await screen.findByRole('region', {
    name: 'For you · Travel agent or tour leader',
  });
  fireEvent.click(
    within(card).getByRole('button', { name: 'Build: Build a 5-day Rome itinerary' }),
  );
  expect(useAppStore.getState().pendingIntent).toEqual({
    kind: 'generate',
    goal: 'Build a 5-day Rome itinerary',
    from: { view: 'home', templateQuery: '' },
  });
  expect(useAppStore.getState()).toMatchObject({ view: 'workflows', ...box });
  // “New in this version” further down has the same button, without the task.
  fireEvent.click(screen.getAllByRole('button', { name: 'Build with AI' })[0]!);
  // The box keeps both until the workflow exists.
  expect(useAppStore.getState()).toMatchObject(box);
  expect(useAppStore.getState().pendingIntent).toMatchObject({
    goal: expect.stringContaining('invoices.pdf') as string,
  });
});

it('takes files along to the builder also without a description', () => {
  seed();
  useAppStore.setState({ homeTask: '', homeFiles: ['/home/me/invoices.pdf'] });
  render(<HomeView />);
  fireEvent.click(screen.getAllByRole('button', { name: 'Build with AI' })[0]!);
  expect(useAppStore.getState()).toMatchObject({
    view: 'workflows',
    pendingIntent: {
      kind: 'generate',
      goal: 'It works with files such as invoices.pdf, which it asks for at the start.',
    },
  });
});

it('offers editable goals for any work and opens a saved workflow without running it', () => {
  seed();
  render(<HomeView />);
  const examples = within(
    screen.getByRole('group', { name: 'Example goals' }),
  ).getAllByRole('button');
  expect(examples[0]).toHaveTextContent('Write some posts');
  expect(examples.at(-1)).toHaveTextContent('Investigate a bug');
  fireEvent.click(examples[0]!);
  const goal = screen.getByLabelText('Describe what you want done');
  expect(goal).toHaveFocus();
  expect(goal).toHaveValue(
    'Write three short posts about our summer offer: one for Instagram, one for Facebook and one for LinkedIn.',
  );
  const cards = within(screen.getByRole('region', { name: 'Your workflows' }));
  const open = cards.getByRole('button', { name: 'Weekly report' });
  expect(open.querySelectorAll('svg rect')).toHaveLength(2);
  expect(open.querySelectorAll('svg path')).toHaveLength(1);
  fireEvent.click(open);
  expect(useAppStore.getState().activeWorkflowId).toBe(
    useAppStore.getState().workflows[0]!.id,
  );
  expect(useAppStore.getState().pendingIntent).toBeNull();
  expect(useAppStore.getState().view).toBe('workflows');
});

it('asks before an example takes the place of a text of your own', async () => {
  seed();
  render(
    <>
      <HomeView />
      <ConfirmHost />
    </>,
  );
  const goal = screen.getByLabelText('Describe what you want done');
  const press = (index: number): void => {
    fireEvent.click(
      within(screen.getByRole('group', { name: 'Example goals' })).getAllByRole('button')[
        index
      ]!,
    );
  };
  // From one example to the next nothing gets lost.
  press(0);
  press(1);
  expect(screen.queryByRole('alertdialog')).toBeNull();
  fireEvent.change(goal, { target: { value: 'Answer the letter of Ana' } });
  press(0);
  fireEvent.click(await screen.findByRole('button', { name: 'Keep it' }));
  await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  expect(goal).toHaveValue('Answer the letter of Ana');
  press(0);
  fireEvent.click(await screen.findByRole('button', { name: 'Replace it' }));
  await waitFor(() => expect(goal).not.toHaveValue('Answer the letter of Ana'));
  expect(goal).not.toHaveValue('');
});

it('opens the full workflow library from its count', () => {
  seed();
  render(<HomeView />);
  fireEvent.click(screen.getByRole('button', { name: 'Workflows (1). Open library' }));
  expect(useAppStore.getState().view).toBe('workflows');
});

it('keeps active workflows visible and opens their exact run without starting another', async () => {
  seed();
  const { workflows } = useAppStore.getState();
  const original = workflows[0]!;
  const open = vi.spyOn(useAppStore.getState(), 'openRunInRuns').mockResolvedValue(true);
  const now = new Date().toISOString();
  useAppStore.setState({
    runs: [
      { id: 'finish', workflowId: original.id, status: 'succeeded', startedAt: now },
    ],
    activeRuns: [
      {
        id: 'older',
        workflowId: original.id,
        status: 'running',
        startedAt: '2026-01-01T11:00:00.000Z',
      },
    ],
    workflows: [
      ...Array.from({ length: 6 }, (_, i) => ({
        ...original,
        id: String(i),
        name: 'Other ' + String(i),
      })),
      { ...original, updatedAt: '2025-01-01T00:00:00Z' },
    ],
  });
  render(<HomeView />);
  const cards = within(screen.getByRole('region', { name: 'Your workflows' }));
  const link = await cards.findByRole('button', {
    name: 'View run for Weekly report · Running',
  });
  expect(cards.getAllByRole('listitem')[0]).toContainElement(link);
  fireEvent.click(link);
  expect(open).toHaveBeenCalledWith('older');
  expect(useAppStore.getState().pendingIntent).toBeNull();
});

it('finds older active runs and distinguishes repeated runs by start time in the palette', () => {
  seed();
  const workflowId = useAppStore.getState().workflows[0]!.id;
  const startedAt = '2026-10-11T11:30:00Z';
  useAppStore.setState({
    runs: Array.from({ length: 12 }, (_, i) => ({
      id: String(i),
      workflowId,
      status: 'succeeded' as const,
      startedAt: new Date(Date.parse(startedAt) + i * 60000).toISOString(),
    })),
    activeRuns: [{ id: 'active', workflowId, status: 'running', startedAt }],
  });
  render(<CommandPalette onClose={() => {}} onOpenWizard={() => {}} />);
  fireEvent.change(screen.getByRole('combobox'), { target: { value: 'Weekly report' } });
  expect(
    screen.getByRole('option', { name: /Weekly report · Running/ }),
  ).toBeInTheDocument();
  const entries = screen.getAllByRole('option', { name: /Weekly report · Succeeded/ });
  expect(entries.length).toBeGreaterThan(1);
  expect(entries[0]?.textContent).not.toBe(entries[1]?.textContent);
});

it('names a run of a workflow file by the workflow in the file', () => {
  seed();
  const run = {
    ...useAppStore.getState().runs[0]!,
    workflowId: 'file-1',
    execution: { options: {}, file: { name: 'Team check', path: '/r/team.json' } },
  };
  useAppStore.setState({ runs: [run] });
  render(<HomeView />);
  expect(screen.getAllByText(/Team check/).length).toBeGreaterThan(0);
  expect(screen.queryByText(/file-1/)).toBeNull();
});

it('knows the work as soon as the first task closes, and still offers the setup', async () => {
  seed();
  const backend = getBackend();
  useAppStore.setState({ runs: [], firstResultOpen: true, wizardOpen: false });
  render(<HomeView />);
  await backend.setSetting(
    PERSONAL_SETTING,
    serializePersonalProfile({ ...EMPTY_PROFILE, roles: ['sales'] }),
  );
  await backend.setSetting('onboarding.completed', 'later');
  act(() => useAppStore.setState({ firstResultOpen: false }));
  await waitFor(() =>
    expect(screen.queryByRole('region', { name: 'Make Orchevia yours' })).toBeNull(),
  );
  const setup = screen.getByRole('region', { name: /Get set up/ });
  expect(
    await within(setup).findByText(
      'Optional: choose permissions, notifications and apps.',
    ),
  ).toBeVisible();
  expect(
    within(setup).getByRole('button', { name: 'Answer setup questions' }),
  ).toBeVisible();
});

it('names the key for a draft only where there is a keyboard', () => {
  __setMockBackendForTests();
  const { unmount } = render(<HomeView />);
  expect(screen.getByText(/Build with AI/, { selector: 'span' })).toHaveTextContent(
    'Does the work come back? Build with AI ( Ctrl + Enter ), and check the steps before they run.',
  );
  unmount();
  vi.stubGlobal('matchMedia', (query: string) =>
    Object.assign(new EventTarget(), { matches: query === TOUCH }),
  );
  render(<HomeView />);
  expect(screen.getByText(/Build with AI/, { selector: 'span' })).toHaveTextContent(
    'Does the work come back? Build with AI, and check the steps before they run.',
  );
  vi.unstubAllGlobals();
});
