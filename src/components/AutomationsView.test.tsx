import userEvent from '@testing-library/user-event';
import { createEmptyWorkflow } from '../lib/workflow';
import { describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import { __setMockBackendForTests } from '../lib/backend';
import { useAppStore } from '../store';
import { AutomationsView } from './AutomationsView';
import { ConfirmHost } from './ConfirmDialog';
import type { RiskCategory, Schedule } from '../lib/scheduler';

describe('watcher status', () => {
  it('shows the next poll and quiet result while reserving the dismiss area', async () => {
    __setMockBackendForTests();
    useAppStore.setState({
      workflows: [],
      schedules: [],
      notifications: [],
      notificationPrefs: null,
      watchers: [
        {
          id: 'watch',
          name: 'Requested',
          workflowId: 'wf',
          kind: 'reviewRequested',
          repoDir: '/repo',
          enabled: true,
          checkIntervalSecs: 900,
          lastCheckedAt: '2026-10-05T13:21:24Z',
          lastResult: 'quiet: no new requested revisions',
        },
      ],
    });
    render(<AutomationsView />);
    const toggle = await screen.findByRole('switch', { name: "Run watcher 'Requested'" });
    expect(toggle).toHaveAttribute('aria-checked', 'true');
    const header = toggle.closest('.automation-head-actions');
    expect(header).not.toBeNull();
    expect(
      within(header as HTMLElement).getByRole('button', {
        name: "Delete watcher 'Requested'",
      }),
    ).toBeInTheDocument();
    expect(screen.getByText('Next check')).toBeDefined();
    expect(screen.getByTitle('2026-10-05T13:36:24.000Z')).toBeDefined();
    expect(screen.getByText('quiet: no new requested revisions')).toBeDefined();
    expect(
      screen
        .getByRole('button', { name: "Delete watcher 'Requested'" })
        .closest('.tool-card')
        ?.classList.contains('has-dismiss'),
    ).toBe(true);
  });
});

it('shows repository validation before allowing an enabled watcher save', async () => {
  const backend = __setMockBackendForTests();
  const workflow = createEmptyWorkflow('Review');
  workflow.id = 'wf';
  workflow.nodes.push({
    id: 'pr',
    type: 'github',
    position: { x: 0, y: 0 },
    config: { workingDir: '/other', githubOp: { op: 'prDetails', number: 0 } },
  });
  const stored = await backend.saveWorkflow(workflow);
  const saved = await backend.saveWatcher({
    id: 'watch',
    name: 'Requested',
    workflowId: 'wf',
    kind: 'reviewRequested',
    repoDir: '/repo',
    enabled: false,
    checkIntervalSecs: 900,
  });
  useAppStore.setState({
    workflows: [stored],
    schedules: [],
    watchers: [saved],
    notifications: [],
    notificationPrefs: null,
  });
  const user = userEvent.setup();
  render(<AutomationsView />);
  await user.click(screen.getByRole('button', { name: 'Edit' }));
  await user.click(screen.getByRole('checkbox', { name: /Enabled/ }));
  const save = screen.getByRole('button', { name: 'Save watcher' });
  // The scope check finishes before Save is offered; its problem waits for Save.
  await waitFor(() => expect(save).toBeEnabled());
  expect(screen.queryByText(/Watcher repository does not match/)).toBeNull();
  await user.click(save);
  expect(await screen.findByRole('alert')).toHaveTextContent(
    /Watcher repository does not match workflow node/,
  );
  expect((await backend.listWatchers())[0]?.enabled).toBe(false);
});

it('waits for Save before naming a missing schedule field', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  await storedReadOnlyWorkflow();
  useAppStore.setState({
    schedules: [],
    watchers: [],
    notifications: [],
    notificationPrefs: null,
  });
  const user = userEvent.setup();
  render(<AutomationsView />);
  const [newSchedule] = screen.getAllByRole('button', { name: '+ New schedule' });
  await user.click(newSchedule as HTMLElement);
  const name = screen.getByLabelText('Name');
  await user.clear(name);
  expect(screen.queryByRole('alert')).toBeNull();
  await user.click(screen.getByRole('button', { name: 'Save schedule' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Schedule name must not be empty.',
  );
  expect(await backend.listSchedules()).toEqual([]);
  // Once shown, the message follows the form and clears when it is fixed.
  await user.type(name, 'Nightly');
  expect(screen.queryByRole('alert')).toBeNull();
});

it('keeps automation reference guidance in the view rather than expiring it', async () => {
  localStorage.clear();
  __setMockBackendForTests();
  useAppStore.setState({
    workflows: [],
    schedules: [],
    watchers: [],
    notifications: [],
    notificationPrefs: null,
  });
  const rendered = render(<AutomationsView />);
  await screen.findByRole('switch', { name: 'Keep running when the window closes' });
  expect(rendered.container).toHaveTextContent('Orchevia must be running');
  expect(localStorage.getItem('orchevia.automationsHint.v1')).toBeNull();
});

function readOnlySchedule(enabled: boolean): Schedule {
  return {
    id: 'sched',
    name: 'Review PRs',
    workflowId: 'wf',
    kind: { kind: 'interval', everySecs: 300 },
    timezone: 'local',
    enabled,
    trusted: false,
    missedPolicy: 'skip',
  };
}

async function storedReadOnlyWorkflow(): Promise<void> {
  const workflow = createEmptyWorkflow('Review');
  workflow.id = 'wf';
  const stored = await (
    await import('../lib/backend')
  )
    .getBackend()
    .saveWorkflow(workflow);
  useAppStore.setState({ workflows: [stored] });
}

it('pauses and resumes a schedule from its card', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  await storedReadOnlyWorkflow();
  const saved = await backend.saveSchedule(readOnlySchedule(true));
  useAppStore.setState({
    schedules: [saved],
    watchers: [],
    notifications: [],
    notificationPrefs: null,
  });
  const user = userEvent.setup();
  render(<AutomationsView />);
  const toggle = screen.getByRole('switch', { name: "Run schedule 'Review PRs'" });
  expect(toggle).toHaveAttribute('aria-checked', 'true');
  await user.click(toggle);
  await waitFor(async () => {
    expect((await backend.listSchedules())[0]?.enabled).toBe(false);
  });
  await waitFor(() =>
    expect(
      screen.getByRole('switch', { name: "Run schedule 'Review PRs'" }),
    ).toHaveAttribute('aria-checked', 'false'),
  );
  expect(screen.getByText('Paused', { selector: 'dd' })).toBeInTheDocument();
  await user.click(screen.getByRole('switch', { name: "Run schedule 'Review PRs'" }));
  await waitFor(async () => {
    expect((await backend.listSchedules())[0]?.enabled).toBe(true);
  });
});

it('explains a refused resume instead of flipping the switch', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  const workflow = createEmptyWorkflow('Writes');
  workflow.id = 'wf';
  workflow.nodes.push({
    id: 'cmd',
    type: 'command',
    position: { x: 0, y: 0 },
    config: { executable: 'echo' },
  });
  const stored = await backend.saveWorkflow(workflow);
  const saved = await backend.saveSchedule(readOnlySchedule(false));
  useAppStore.setState({
    workflows: [stored],
    schedules: [saved],
    watchers: [],
    notifications: [],
    notificationPrefs: null,
  });
  const user = userEvent.setup();
  render(<AutomationsView />);
  await user.click(screen.getByRole('switch', { name: "Run schedule 'Review PRs'" }));
  expect(await screen.findByRole('alert')).toHaveTextContent(/trust/i);
  expect((await backend.listSchedules())[0]?.enabled).toBe(false);
  expect(
    screen.getByRole('switch', { name: "Run schedule 'Review PRs'" }),
  ).toHaveAttribute('aria-checked', 'false');
});

it('offers an in-app quit for desktops without a tray', async () => {
  localStorage.clear();
  __setMockBackendForTests();
  useAppStore.setState({
    workflows: [],
    schedules: [],
    watchers: [],
    notifications: [],
    notificationPrefs: null,
    backgroundMode: true,
  });
  const user = userEvent.setup();
  render(
    <>
      <ConfirmHost />
      <AutomationsView />
    </>,
  );
  expect(
    screen.getByRole('switch', { name: 'Keep running when the window closes' }),
  ).toHaveAttribute('aria-checked', 'true');
  expect(screen.getByText(/keeps Orchevia running/)).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Quit Orchevia' }));
  await user.click(await screen.findByRole('button', { name: 'Quit' }));
  // The browser mock cannot quit; the desktop app exits here.
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Quit is available in the desktop app.',
  );
});

it('starts at sign-in and keeps the computer awake as chosen', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  const start = vi.spyOn(backend, 'setStartAtLogin').mockResolvedValue();
  vi.spyOn(backend, 'desktopInfo').mockResolvedValue({
    platform: 'linux',
    arch: 'x86_64',
    installKind: 'apt',
    inPlaceUpdates: false,
    startAtLogin: false,
    canKeepAwake: true,
  });
  await backend.setSetting('power.keepAwake', 'always');
  useAppStore.setState({
    workflows: [],
    schedules: [],
    watchers: [],
    notifications: [],
    notificationPrefs: null,
    backgroundMode: true,
  });
  const user = userEvent.setup();
  render(<AutomationsView />);
  const name = 'Start Orchevia when you sign in to this computer';
  const login = await screen.findByRole('switch', { name });
  expect(login).toHaveAttribute('aria-checked', 'false');
  expect(screen.getByText(/wait until you open Orchevia/)).toBeVisible();
  await user.click(login);
  expect(start).toHaveBeenCalledWith(true);
  expect(login).toHaveAttribute('aria-checked', 'true');
  expect(screen.getByText(/starts without a window/)).toBeVisible();
  // A failure leaves the switch as it was and says why.
  start.mockRejectedValue(new Error('Could not remove the file'));
  await user.click(login);
  expect(await screen.findByRole('alert')).toHaveTextContent('Could not remove');
  expect(login).toHaveAttribute('aria-checked', 'true');

  const awake = screen.getByLabelText('Keep the computer awake');
  await waitFor(() => expect(awake).toHaveValue('always'));
  await user.selectOptions(awake, 'Never');
  expect(await backend.getSetting('power.keepAwake')).toBe('never');
});

it('hides what this computer cannot do', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  const info = vi.spyOn(backend, 'desktopInfo');
  render(<AutomationsView />);
  await waitFor(() => expect(info).toHaveBeenCalled());
  expect(screen.queryByRole('switch', { name: /sign in/ })).toBeNull();
  expect(screen.queryByLabelText('Keep the computer awake')).toBeNull();
});

it('shows and edits a one-time schedule in local time', async () => {
  localStorage.clear();
  __setMockBackendForTests();
  await storedReadOnlyWorkflow();
  const at = new Date(2030, 0, 2, 9, 30).toISOString();
  useAppStore.setState({
    schedules: [{ ...readOnlySchedule(false), kind: { kind: 'oneTime', at } }],
    watchers: [],
    notifications: [],
    notificationPrefs: null,
  });
  const user = userEvent.setup();
  render(<AutomationsView />);
  await user.click(screen.getByRole('button', { name: 'Edit' }));
  expect(screen.getByLabelText('Run once at (local time)')).toHaveValue(
    '2030-01-02T09:30',
  );
  // The date is typed in the time of this device, whatever zone is chosen.
  expect(screen.queryByLabelText('Time zone')).toBeNull();
  await user.click(screen.getByRole('radio', { name: 'Daily' }));
  const zone = screen.getByLabelText('Time zone');
  // Half a city name must not block a schedule that does not show the field.
  await user.clear(zone);
  await user.type(zone, 'Bru');
  await user.click(screen.getByRole('radio', { name: 'Once' }));
  await user.click(screen.getByRole('button', { name: 'Save schedule' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
});

it('shows only the preview of the settings on the screen', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  await storedReadOnlyWorkflow();
  useAppStore.setState({ schedules: [readOnlySchedule(false)], watchers: [] });
  const answers: ((slots: string[]) => void)[] = [];
  vi.spyOn(backend, 'schedulePreview').mockImplementation(
    () => new Promise((resolve) => answers.push(resolve)),
  );
  const user = userEvent.setup();
  render(<AutomationsView />);
  await user.click(screen.getByRole('button', { name: 'Edit' }));
  const preview = screen.getByRole('button', { name: 'Preview next runs' });
  await user.click(preview);
  await user.click(screen.getByRole('radio', { name: 'Daily' }));
  await user.click(preview);
  await waitFor(() => expect(answers).toHaveLength(2));
  act(() => answers[1]?.([]));
  expect(await screen.findByText('No upcoming slots.')).toBeInTheDocument();
  act(() => answers[0]?.(['2030-01-02T09:30:00Z']));
  await waitFor(() => expect(screen.getByText('No upcoming slots.')).toBeInTheDocument());
});

it('shows a finished one-time schedule as done instead of a dead switch', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  await storedReadOnlyWorkflow();
  const at = new Date(Date.now() - 3600_000).toISOString();
  const done: Schedule = {
    ...readOnlySchedule(false),
    kind: { kind: 'oneTime', at },
    lastRunAt: at,
  };
  useAppStore.setState({
    schedules: [done],
    watchers: [],
    notifications: [],
    notificationPrefs: null,
  });
  render(<AutomationsView />);
  expect(screen.getByText('Done')).toBeInTheDocument();
  expect(screen.queryByRole('switch', { name: "Run schedule 'Review PRs'" })).toBeNull();
  await expect(backend.saveSchedule({ ...done, enabled: true })).rejects.toThrow(
    'This one-time schedule already ran.',
  );
});

it('refuses a fractional interval and drops a preview when the timezone changes', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  await storedReadOnlyWorkflow();
  useAppStore.setState({
    schedules: [readOnlySchedule(false)],
    watchers: [],
    notifications: [],
    notificationPrefs: null,
  });
  const save = vi.spyOn(backend, 'saveSchedule');
  const user = userEvent.setup();
  render(<AutomationsView />);
  await user.click(screen.getByRole('button', { name: 'Edit' }));
  await user.click(screen.getByRole('button', { name: 'Preview next runs' }));
  await waitFor(() => expect(document.querySelector('.log-block')).toBeInTheDocument());
  const zone = screen.getByLabelText('Time zone');
  await user.clear(zone);
  await user.type(zone, 'UTC');
  expect(document.querySelector('.log-block')).toBeNull();
  const every = screen.getByLabelText(/^Every \(seconds/);
  await user.clear(every);
  await user.type(every, '90.5');
  await user.click(screen.getByRole('button', { name: 'Save schedule' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('whole number of seconds');
  expect(save).not.toHaveBeenCalled();
});

it('starts at the computer time zone and finds others by city, name or offset', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  await storedReadOnlyWorkflow();
  const schedule = await backend.saveSchedule(readOnlySchedule(false));
  useAppStore.setState({
    schedules: [schedule],
    watchers: [],
    notifications: [],
    notificationPrefs: null,
  });
  const user = userEvent.setup();
  render(<AutomationsView />);
  await user.click(screen.getByRole('button', { name: 'Edit' }));
  const zone = screen.getByLabelText('Time zone');
  const own = Intl.DateTimeFormat().resolvedOptions().timeZone.replaceAll('_', ' ');
  expect(zone).toHaveValue(`This computer (${own})`);
  const offered = [...document.querySelectorAll('datalist option')].map((option) =>
    option.getAttribute('value'),
  );
  expect(offered.slice(0, 2)).toEqual([`This computer (${own})`, 'UTC']);
  expect(offered).toContain('America/New York');

  await user.clear(zone);
  await user.type(zone, 'Atlantis');
  await user.click(screen.getByRole('button', { name: 'Save schedule' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Pick a time zone');

  await user.clear(zone);
  await user.type(zone, '+2:00');
  await user.tab();
  expect(zone).toHaveValue('UTC+02:00');
  await user.clear(zone);
  await user.type(zone, 'new york');
  await user.tab();
  expect(zone).toHaveValue('America/New York');
  await user.click(screen.getByRole('button', { name: 'Preview next runs' }));
  expect(await screen.findByText(/Shown in your own time\.$/)).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Save schedule' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect((await backend.listSchedules())[0]?.timezone).toBe('America/New_York');
  expect(await screen.findByText(/\(America\/New York\)$/)).toBeInTheDocument();
});

it('runs a weekly schedule on any set of days, one at least', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  await storedReadOnlyWorkflow();
  const schedule = await backend.saveSchedule({
    ...readOnlySchedule(false),
    kind: { kind: 'weekly', weekday: 'fri', hour: 9, minute: 0 },
  });
  useAppStore.setState({
    schedules: [schedule],
    watchers: [],
    notifications: [],
    notificationPrefs: null,
  });
  const user = userEvent.setup();
  render(<AutomationsView />);
  expect(screen.getByText('fri 09:00 (local)')).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Edit' }));
  const friday = screen.getByRole('button', { name: 'Friday' });
  expect(friday).toHaveAttribute('aria-pressed', 'true');
  await user.click(friday);
  expect(friday).toHaveAttribute('aria-pressed', 'true');
  await user.click(screen.getByRole('button', { name: 'Monday' }));
  await user.click(friday);
  expect(friday).toHaveAttribute('aria-pressed', 'false');
  await user.click(screen.getByRole('button', { name: 'Sunday' }));
  await user.click(screen.getByRole('button', { name: 'Save schedule' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect((await backend.listSchedules())[0]?.kind).toEqual({
    kind: 'cron',
    expr: '0 9 * * 1,0',
  });
  expect(await screen.findByText('mon, sun 09:00 (local)')).toBeInTheDocument();
  // It opens as a weekly schedule again, not as a cron.
  await user.click(screen.getByRole('button', { name: 'Edit' }));
  expect(screen.getByRole('radio', { name: 'Weekly' })).toBeChecked();
  expect(screen.getByRole('button', { name: 'Sunday' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
});

it('keeps the fields of a weekly schedule while a time is typed', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  await storedReadOnlyWorkflow();
  const schedule = await backend.saveSchedule({
    ...readOnlySchedule(false),
    kind: { kind: 'cron', expr: '0 9 * * 1,3' },
  });
  useAppStore.setState({
    schedules: [schedule],
    watchers: [],
    notifications: [],
    notificationPrefs: null,
  });
  const user = userEvent.setup();
  render(<AutomationsView />);
  await user.click(screen.getByRole('button', { name: 'Edit' }));
  // 9 to 21: the last digit is taken away only after the new ones are typed.
  const hour = screen.getByRole('spinbutton', { name: 'Hour' });
  await user.type(hour, '21', { initialSelectionStart: 0, initialSelectionEnd: 0 });
  expect(hour).toHaveValue(219);
  expect(screen.getByRole('button', { name: 'Monday' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  // Not saved: the computer could never start it.
  await user.click(screen.getByRole('button', { name: 'Save schedule' }));
  expect(await screen.findByText(/Value out of range 0-23/)).toBeInTheDocument();
  await user.type(hour, '{Backspace}', {
    initialSelectionStart: 3,
    initialSelectionEnd: 3,
  });
  expect(hour).toHaveValue(21);
  await user.click(screen.getByRole('button', { name: 'Save schedule' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect((await backend.listSchedules())[0]?.kind).toEqual({
    kind: 'cron',
    expr: '0 21 * * 1,3',
  });
});

it('edits declared inputs, clears them on a workflow change and saves only overrides', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  const workflow = createEmptyWorkflow('First');
  workflow.id = 'wf';
  workflow.inputs = [
    { name: 'topic', required: true, description: 'What to cover' },
    { name: 'tone', default: 'Short', options: ['Short', 'Long'] },
    { name: 'notes', multiline: true },
    { name: 'document', kind: 'file' },
    { name: 'automationId', required: true },
  ];
  const second = createEmptyWorkflow('Second');
  second.inputs = [{ name: 'topic', default: 'Other' }];
  const workflows = await Promise.all([
    backend.saveWorkflow(workflow),
    backend.saveWorkflow(second),
  ]);
  const schedule = await backend.saveSchedule(readOnlySchedule(false));
  useAppStore.setState({ workflows, schedules: [schedule], watchers: [] });
  const user = userEvent.setup();
  render(<AutomationsView />);
  await user.click(screen.getByRole('button', { name: 'Edit' }));
  expect(screen.getByLabelText('tone')).toHaveValue('Short');
  expect(screen.getByLabelText('notes').tagName).toBe('TEXTAREA');
  expect(screen.queryByRole('textbox', { name: /automationId/ })).toBeNull();
  await user.type(screen.getByLabelText('topic (required)'), 'Private draft');
  await user.selectOptions(screen.getByLabelText('tone'), 'Long');
  await user.selectOptions(screen.getByLabelText('Workflow'), second.id);
  expect(screen.getByLabelText('topic')).toHaveValue('Other');
  await user.selectOptions(screen.getByLabelText('Workflow'), workflow.id);
  expect(screen.getByLabelText('topic (required)')).toHaveValue('');
  await user.click(screen.getByRole('checkbox', { name: 'Enabled' }));
  await user.click(screen.getByRole('button', { name: 'Save schedule' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(/topic.*required/);
  await user.type(screen.getByLabelText('topic (required)'), 'Release');
  await user.selectOptions(screen.getByLabelText('tone'), 'Long');
  await user.type(screen.getByLabelText('document'), 'file:///tmp/one%20two');
  await user.click(screen.getByRole('button', { name: 'Save schedule' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect((await backend.listSchedules())[0]?.inputs).toEqual({
    topic: 'Release',
    tone: 'Long',
    document: '/tmp/one two',
  });
  await user.click(screen.getByRole('button', { name: 'Edit' }));
  expect(screen.getByLabelText('tone')).toHaveValue('Long');
  await user.click(screen.getByRole('button', { name: /Reset tone/ }));
  expect(screen.getByLabelText('tone')).toHaveFocus();
  expect(screen.getByLabelText('tone')).toHaveValue('Short');
  await user.click(screen.getByRole('button', { name: 'Save schedule' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect((await backend.listSchedules())[0]?.inputs).toEqual({
    topic: 'Release',
    document: '/tmp/one two',
  });
});

it('labels watcher-supplied PR fields and leaves only user inputs editable', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  const workflow = createEmptyWorkflow('Review');
  workflow.inputs = [
    { name: 'repoDir', required: true },
    { name: 'prNumber', required: true },
    { name: 'prHeadSha', required: true },
    { name: 'reviewer', required: true },
  ];
  const stored = await backend.saveWorkflow(workflow);
  const watcher = await backend.saveWatcher({
    id: 'review',
    name: 'Review',
    workflowId: workflow.id,
    enabled: false,
    repoDir: '/repo',
    prNumber: 7,
    kind: 'prUpdated',
    checkIntervalSecs: 900,
  });
  useAppStore.setState({ workflows: [stored], schedules: [], watchers: [watcher] });
  const user = userEvent.setup();
  render(<AutomationsView />);
  await user.click(screen.getByRole('button', { name: 'Edit' }));
  expect(screen.getByText(/prNumber.*supplied by the trigger/i)).toBeInTheDocument();
  expect(screen.queryByLabelText('prHeadSha (required)')).toBeNull();
  expect(screen.queryByLabelText('repoDir (required)')).toBeNull();
  await user.type(screen.getByLabelText('reviewer (required)'), 'Alice');
  await user.click(screen.getByRole('checkbox', { name: /Enabled/ }));
  const save = screen.getByRole('button', { name: 'Save watcher' });
  await waitFor(() => expect(save).toBeEnabled());
  await user.click(save);
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect((await backend.listWatchers())[0]?.inputs).toEqual({ reviewer: 'Alice' });
});

it('keeps Risks attached to each schedule through late replies, closing and workflow changes', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  await storedReadOnlyWorkflow();
  const first = readOnlySchedule(false);
  const second = { ...first, id: 'another', name: 'Other' };
  useAppStore.setState({ schedules: [first, second], watchers: [] });
  const replies: ((value: RiskCategory[]) => void)[] = [];
  vi.spyOn(backend, 'workflowRisks').mockImplementation(
    () => new Promise((resolve) => replies.push(resolve)),
  );
  const user = userEvent.setup();
  render(<AutomationsView />);
  const a = screen.getByRole('button', { name: /Risks.*Review PRs/ });
  const b = screen.getByRole('button', { name: /Risks.*Other/ });
  await user.click(a);
  await user.click(b);
  const one = a.closest('.tool-card')?.nextElementSibling;
  const two = b.closest('.tool-card')?.nextElementSibling;
  expect(one).toHaveTextContent(/Checking/i);
  expect(a).toHaveAttribute('aria-controls', one?.id);
  expect(b).toHaveAttribute('aria-controls', two?.id);
  await act(async () => {
    replies[1]!(['localWrite']);
    await Promise.resolve();
  });
  await act(async () => {
    replies[0]!(['readOnly']);
    await Promise.resolve();
  });
  expect(one).toHaveTextContent('Read repository');
  expect(two).toHaveTextContent('Modify local files');
  expect(b).toHaveFocus();
  await user.keyboard('{Enter}');
  await user.click(b);
  await user.click(b);
  await act(async () => {
    replies[2]!(['remoteWrite']);
    await Promise.resolve();
  });
  expect(b).toHaveAttribute('aria-expanded', 'false');
  expect(screen.queryByText(/Publish, push/)).toBeNull();
  expect(one).toHaveTextContent('Read repository');
  await user.click(b);
  act(() =>
    useAppStore.setState({ schedules: [first, { ...second, workflowId: 'changed' }] }),
  );
  await act(async () => {
    replies[3]!(['remoteWrite']);
    await Promise.resolve();
  });
  expect(screen.queryByText(/Publish, push/)).toBeNull();
  expect(one).toHaveTextContent('Read repository');
});

it('keeps a failed risk check at its toggle and allows a retry', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  await storedReadOnlyWorkflow();
  useAppStore.setState({ schedules: [readOnlySchedule(false)], watchers: [] });
  vi.spyOn(backend, 'workflowRisks').mockRejectedValueOnce(
    new Error('Cannot load profiles.'),
  );
  const user = userEvent.setup();
  render(<AutomationsView />);
  const toggle = screen.getByRole('button', { name: /Risks.*Review PRs/ });
  await user.click(toggle);
  const region = screen.getByRole('region', { name: /Risks.*Review PRs/ });
  expect(await within(region).findByRole('alert')).toHaveTextContent(
    'Cannot load profiles.',
  );
  expect(toggle).toHaveFocus();
  await user.click(toggle);
  await user.click(toggle);
  expect(await screen.findByText(/Read repository/)).toBeInTheDocument();
});

it('sets up a folder watcher in plain words and shows it on the card', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  const stored = await backend.saveWorkflow(createEmptyWorkflow('Sort files'));
  useAppStore.setState({ workflows: [stored], schedules: [], watchers: [] });
  const user = userEvent.setup();
  render(<AutomationsView />);
  await user.click(screen.getAllByRole('button', { name: '+ New watcher' })[0]!);
  const dialog = within(screen.getByRole('dialog'));
  // A wrong value of another trigger is gone with its field.
  await user.type(dialog.getByLabelText('PR number (for PR scopes)'), '0');
  await user.selectOptions(dialog.getByLabelText('Trigger'), 'folderChanged');
  expect(dialog.getByLabelText('Name')).toHaveValue('New files');
  await user.clear(dialog.getByLabelText('Name'));
  await user.type(dialog.getByLabelText('Name'), 'Downloads');
  expect(dialog.queryByLabelText('PR number (for PR scopes)')).toBeNull();
  expect(dialog.getByLabelText('Check every (seconds, ≥30)')).toHaveValue(60);
  expect(dialog.getByText(/filePaths/)).toBeInTheDocument();
  expect(dialog.getByText(/only records what is already there/)).toBeInTheDocument();
  await user.type(dialog.getByLabelText('File names (optional)'), 'docs/*.pdf');
  const save = dialog.getByRole('button', { name: 'Save watcher' });
  await user.click(save);
  expect(dialog.getByText(/A folder to watch is required/)).toBeInTheDocument();
  await user.type(dialog.getByLabelText('Folder to watch'), '/home/ana/Downloads');
  await user.click(save);
  expect(dialog.getByText(/without folders/)).toBeInTheDocument();
  await user.clear(dialog.getByLabelText('File names (optional)'));
  await user.type(dialog.getByLabelText('File names (optional)'), '*.pdf');
  await user.click(save);
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(await screen.findByText('New files')).toHaveAttribute(
    'title',
    'New or changed files in a folder',
  );
  expect(screen.getByText('*.pdf')).toBeInTheDocument();
  expect(screen.getByText('/home/ana/Downloads')).toBeInTheDocument();
  const [saved] = await backend.listWatchers();
  expect(saved).toMatchObject({
    kind: 'folderChanged',
    pattern: '*.pdf',
    checkIntervalSecs: 60,
    enabled: false,
  });
});

it('offers a branch or a label, and goes back to a GitHub interval', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  const stored = await backend.saveWorkflow(createEmptyWorkflow('Triage'));
  const watcher = await backend.saveWatcher({
    id: 'files',
    name: 'Files',
    workflowId: stored.id,
    enabled: false,
    repoDir: '/in',
    kind: 'folderChanged',
    checkIntervalSecs: 30,
  });
  useAppStore.setState({ workflows: [stored], schedules: [], watchers: [watcher] });
  const user = userEvent.setup();
  render(<AutomationsView />);
  expect(screen.getByText('30 s')).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Edit' }));
  const dialog = within(screen.getByRole('dialog'));
  await user.selectOptions(dialog.getByLabelText('Trigger'), 'newIssue');
  expect(dialog.getByLabelText('Name')).toHaveValue('Files');
  expect(dialog.getByLabelText('Label (optional)')).toBeInTheDocument();
  expect(dialog.getByLabelText('Check every (seconds, ≥300)')).toHaveValue(900);
  await user.selectOptions(dialog.getByLabelText('Trigger'), 'checksFailed');
  expect(dialog.getByText(/of your PR/)).toBeInTheDocument();
  await user.type(dialog.getByLabelText('Branch (optional)'), 'main');
  expect(dialog.queryByText(/of your PR/)).toBeNull();
  await user.click(dialog.getByRole('button', { name: 'Save watcher' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(await screen.findByText('Failed checks')).toBeInTheDocument();
  expect(screen.getByText('main')).toBeInTheDocument();
});
