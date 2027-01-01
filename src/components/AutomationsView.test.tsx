import * as backendModule from '../lib/backend';
import userEvent from '@testing-library/user-event';
import { createEmptyWorkflow } from '../lib/workflow';
import { describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import { __setMockBackendForTests } from '../lib/backend';
import { setUiMode } from '../lib/ui-mode';
import { useAppStore } from '../store';
import { AutomationsView } from './AutomationsView';
import { ConfirmHost } from './ConfirmDialog';
import type { Schedule } from '../lib/scheduler';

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
    const toggle = await screen.findByRole('switch', {
      name: "Run automation 'Requested'",
    });
    expect(toggle).toHaveAttribute('aria-checked', 'true');
    const header = toggle.closest('.automation-head-actions');
    expect(header).not.toBeNull();
    expect(
      within(header as HTMLElement).getByRole('button', {
        name: "Delete automation 'Requested'",
      }),
    ).toBeInTheDocument();
    expect(screen.getByText('Next check')).toBeDefined();
    expect(screen.getByTitle('2026-10-05T13:36:24.000Z')).toBeDefined();
    expect(screen.getByText('quiet: no new requested revisions')).toBeDefined();
    expect(
      screen
        .getByRole('button', { name: "Delete automation 'Requested'" })
        .closest('.tool-card')
        ?.classList.contains('has-dismiss'),
    ).toBe(true);
  });
});

it.each([
  ['deferred: run limit reached', /As many runs as may work at once are open/],
  [
    'deferred: the monthly AI budget is used up',
    /The AI budget of this month is used up/,
  ],
  ['deferred: an update is installing', /An update was being installed/],
  ['deferred: something new', /It waits for its turn/],
])('says why a start is held back: %s', async (lastStatus, says) => {
  __setMockBackendForTests();
  const at = '2026-10-05T08:00:00Z';
  useAppStore.setState({
    workflows: [],
    watchers: [],
    notifications: [],
    notificationPrefs: null,
    schedules: [
      {
        id: 'held',
        name: 'Held',
        workflowId: 'wf',
        kind: { kind: 'oneTime', at },
        missedPolicy: 'skip',
        timezone: 'UTC',
        trusted: true,
        enabled: true,
        nextRunAt: at,
        deferredSlot: at,
        lastStatus,
      },
    ],
  });
  render(<AutomationsView />);
  expect(await screen.findByText(says)).toBeInTheDocument();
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
  await user.click(screen.getByRole('checkbox', { name: /starts by itself/ }));
  const save = screen.getByRole('button', { name: 'Save automation' });
  // The scope check finishes before Save is offered; its problem waits for Save.
  await waitFor(() => expect(save).toBeEnabled());
  expect(screen.queryByText(/works in another folder/)).toBeNull();
  await user.click(save);
  expect(await screen.findByRole('alert')).toHaveTextContent(
    /works in another folder than the one that is watched/,
  );
  expect((await backend.listWatchers())[0]?.enabled).toBe(false);
});

it('goes to the empty address of a new watcher', async () => {
  localStorage.clear();
  __setMockBackendForTests();
  await storedReadOnlyWorkflow();
  useAppStore.setState({ schedules: [], watchers: [], notifications: [] });
  const user = userEvent.setup();
  render(<AutomationsView />);
  await user.click(screen.getByRole('button', { name: '+ New automation' }));
  await user.click(screen.getByRole('button', { name: /^A page changes/ }));
  const save = screen.getByRole('button', { name: 'Save automation' });
  await waitFor(() => expect(save).toBeEnabled());
  await user.click(save);
  expect(await screen.findByRole('alert')).toHaveTextContent('Enter the address');
  expect(screen.getByLabelText('Address of the page')).toHaveFocus();
});

it('asks for an answer with the name of something that every object has', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  const workflow = createEmptyWorkflow('Letters');
  workflow.id = 'wf';
  workflow.inputs = [{ name: 'constructor', required: true, label: 'Who builds it' }];
  useAppStore.setState({
    workflows: [await backend.saveWorkflow(workflow)],
    schedules: [],
    watchers: [],
    notifications: [],
  });
  const user = userEvent.setup();
  render(<AutomationsView />);
  await user.click(screen.getByRole('button', { name: '+ New automation' }));
  await user.click(screen.getByRole('button', { name: /^At a time/ }));
  await user.click(screen.getByRole('button', { name: 'Save schedule' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(
    '“Who builds it” needs an answer.',
  );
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
  await user.click(screen.getByRole('button', { name: '+ New automation' }));
  await user.click(screen.getByRole('button', { name: /^At a time/ }));
  const name = screen.getByLabelText('Name');
  expect(name).toHaveValue('Review');
  await user.clear(name);
  expect(screen.queryByRole('alert')).toBeNull();
  await user.click(screen.getByRole('button', { name: 'Save schedule' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Give the schedule a name.');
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
  expect(rendered.container).toHaveTextContent(
    'while Orchevia is running on this computer',
  );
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
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'needs your permission first',
  );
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
  const backend = __setMockBackendForTests();
  await storedReadOnlyWorkflow();
  const at = new Date(2030, 0, 2, 9, 30).toISOString();
  await backend.saveSchedule({
    ...readOnlySchedule(false),
    kind: { kind: 'oneTime', at },
  });
  useAppStore.setState({
    schedules: await backend.listSchedules(),
    watchers: [],
    notifications: [],
    notificationPrefs: null,
  });
  const user = userEvent.setup();
  render(<AutomationsView />);
  await user.click(screen.getByRole('button', { name: 'Edit' }));
  expect(screen.getByLabelText('Start once at')).toHaveValue('2030-01-02T09:30');
  // The date is typed in the time of this device, whatever zone is chosen.
  expect(screen.queryByLabelText('Time zone')).toBeNull();
  await user.click(screen.getByRole('radio', { name: 'Every day' }));
  const zone = screen.getByLabelText('Time zone');
  // Half a city name must not block a schedule that does not show the field.
  await user.clear(zone);
  await user.type(zone, 'Bru');
  await user.click(screen.getByRole('radio', { name: 'Once' }));
  await user.click(screen.getByRole('radio', { name: 'Every day' }));
  // Nor does another zone stay behind a date.
  await user.clear(screen.getByLabelText('Time zone'));
  await user.type(screen.getByLabelText('Time zone'), 'Tokyo');
  await user.click(screen.getByRole('radio', { name: 'Once' }));
  await user.click(screen.getByRole('button', { name: 'Save schedule' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(useAppStore.getState().schedules[0]?.timezone).toBe('local');
  expect(screen.queryByText(/Tokyo/)).toBeNull();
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
  await waitFor(() => expect(answers).toHaveLength(1));
  await user.click(screen.getByRole('radio', { name: 'Every day' }));
  await waitFor(() => expect(answers).toHaveLength(2));
  act(() => answers[1]?.([]));
  const never = 'It would never start with this setting.';
  expect(await screen.findByText(never)).toBeInTheDocument();
  act(() => answers[0]?.(['2030-01-02T09:30:00Z']));
  await waitFor(() => expect(screen.getByText(never)).toBeInTheDocument());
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

it('asks how often in minutes, hours or days', async () => {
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
  const every = screen.getByLabelText('How many');
  const unit = screen.getByLabelText('Minutes, hours or days');
  expect(every).toHaveValue(5);
  expect(unit).toHaveDisplayValue('minutes');
  // Nobody starts a workflow every few seconds.
  expect(within(unit).queryByRole('option', { name: 'seconds' })).toBeNull();
  await user.clear(every);
  await user.click(screen.getByRole('button', { name: 'Save schedule' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Type how often it starts');
  await user.type(every, '1.5');
  await user.selectOptions(unit, 'hours');
  await user.click(screen.getByRole('button', { name: 'Save schedule' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect((await backend.listSchedules())[0]?.kind).toEqual({
    kind: 'interval',
    everySecs: 5400,
  });
});

it('takes the time along, and asks once for what is more than reading', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  await storedReadOnlyWorkflow();
  const sends = createEmptyWorkflow('Sends');
  sends.nodes.push({
    id: 'tell',
    type: 'message',
    position: { x: 0, y: 0 },
    config: { message: 'Hello' },
  });
  const [reads] = useAppStore.getState().workflows;
  const stored = await backend.saveWorkflow(sends);
  useAppStore.setState({
    workflows: [reads!, stored],
    schedules: [],
    watchers: [],
    notifications: [],
    notificationPrefs: null,
  });
  const user = userEvent.setup();
  render(<AutomationsView />);
  await user.click(screen.getByRole('button', { name: '+ New automation' }));
  await user.click(screen.getByRole('button', { name: /^At a time/ }));
  await user.selectOptions(screen.getByLabelText('Hour'), '21');
  await user.selectOptions(screen.getByLabelText('Minute'), '05');
  await user.click(screen.getByRole('radio', { name: 'Some days' }));
  await user.click(screen.getByRole('button', { name: 'Thursday' }));
  expect(await screen.findByText(/^Next starts: .*9:05 PM/)).toBeVisible();
  const asked = { name: 'It may do this without asking me each time' };
  // Reading asks for nothing.
  expect(screen.queryByRole('checkbox', asked)).toBeNull();
  await user.selectOptions(screen.getByLabelText('Workflow to run'), stored.id);
  expect(screen.getByLabelText('Name')).toHaveValue('Sends');
  await user.click(screen.getByRole('button', { name: 'Save schedule' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Tick “It may do this');
  // It goes to what is missing.
  expect(screen.getByRole('checkbox', asked)).toHaveFocus();
  await user.click(screen.getByRole('checkbox', asked));
  await user.click(screen.getByRole('button', { name: 'Save schedule' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect((await backend.listSchedules())[0]).toMatchObject({
    name: 'Sends',
    kind: { kind: 'cron', expr: '5 21 * * 1,4' },
    enabled: true,
    trusted: true,
    missedPolicy: 'runOnce',
  });
});

it('forgets the start that an AI draft should have once it is set up', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  await storedReadOnlyWorkflow();
  const schedule = await backend.saveSchedule(readOnlySchedule(false));
  useAppStore.setState({
    schedules: [schedule],
    watchers: [],
    notifications: [],
    notificationPrefs: null,
    startWishes: { wf: { kind: 'mail' }, other: { kind: 'files' } },
  });
  const user = userEvent.setup();
  render(<AutomationsView />);
  await user.click(screen.getByRole('button', { name: 'Edit' }));
  await user.click(screen.getByRole('button', { name: 'Save schedule' }));
  await waitFor(() =>
    expect(useAppStore.getState().startWishes).toEqual({ other: { kind: 'files' } }),
  );
});

it('says that a workflow from another page stays without its start', async () => {
  localStorage.clear();
  __setMockBackendForTests();
  await storedReadOnlyWorkflow();
  useAppStore.setState({
    schedules: [],
    watchers: [],
    notifications: [],
    notificationPrefs: null,
    pendingAutomation: {
      kind: 'watcher',
      workflowId: 'wf',
      preset: { kind: 'pageChanged', words: 'free' },
    },
  });
  const user = userEvent.setup();
  render(<AutomationsView />);
  // What starts it is known, so the form does not ask.
  expect(await screen.findByText('A page changes')).toBeVisible();
  expect(screen.getByDisplayValue('free')).toBeVisible();
  expect(useAppStore.getState().pendingAutomation).toBeNull();
  await user.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(
    await screen.findByText(
      "The workflow 'Review' is saved. It does not start by itself yet.",
    ),
  ).toBeVisible();
  await user.click(screen.getByRole('button', { name: '+ New automation' }));
  expect(
    screen.getByRole('heading', { name: 'What should start the workflow?' }),
  ).toBeVisible();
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
  expect(await screen.findByText(/\(in your own time\)$/)).toBeInTheDocument();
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
  expect(screen.getByText('Every Friday at 9:00 AM')).toBeInTheDocument();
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
  expect(
    await screen.findByText('Every Monday and Sunday at 9:00 AM'),
  ).toBeInTheDocument();
  // It opens as a weekly schedule again, not as a cron.
  await user.click(screen.getByRole('button', { name: 'Edit' }));
  expect(screen.getByRole('radio', { name: 'Some days' })).toBeChecked();
  // A line for experts is only for the view that shows every setting.
  expect(screen.getByRole('radio', { name: 'Cron' })).toBeVisible();
  act(() => setUiMode('simple'));
  expect(screen.queryByRole('radio', { name: 'Cron' })).toBeNull();
  act(() => setUiMode('advanced'));
  expect(screen.getByRole('button', { name: 'Sunday' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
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
  await user.selectOptions(screen.getByLabelText('Workflow to run'), second.id);
  expect(screen.getByLabelText('topic')).toHaveValue('Other');
  await user.selectOptions(screen.getByLabelText('Workflow to run'), workflow.id);
  expect(screen.getByLabelText('topic (required)')).toHaveValue('');
  await user.click(screen.getByRole('checkbox', { name: /starts by itself/ }));
  await user.click(screen.getByRole('button', { name: 'Save schedule' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('“topic” needs an answer.');
  // It goes to the empty field.
  expect(screen.getByLabelText('topic (required)')).toHaveFocus();
  await user.type(screen.getByLabelText('topic (required)'), 'Release');
  await user.selectOptions(screen.getByLabelText('tone'), 'Long');
  // A name that an older computer would take for another one, switched off or not.
  const starts = screen.getByRole('checkbox', { name: /starts by itself/ });
  await user.type(screen.getByLabelText('document'), "'/tmp/one two '");
  for (const _ of ['on', 'off']) {
    await user.click(screen.getByRole('button', { name: 'Save schedule' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The name “one two ” begins or ends with a space.',
    );
    await user.click(starts);
  }
  await user.clear(screen.getByLabelText('document'));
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
  await user.click(screen.getByRole('button', { name: /usual answer for tone/ }));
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
  expect(screen.getByText(/^What starts it fills in/)).toHaveTextContent(
    'repoDir, prNumber, prHeadSha.',
  );
  expect(screen.queryByLabelText('prHeadSha (required)')).toBeNull();
  expect(screen.queryByLabelText('repoDir (required)')).toBeNull();
  await user.type(screen.getByLabelText('reviewer (required)'), 'Alice');
  await user.click(screen.getByRole('checkbox', { name: /starts by itself/ }));
  const save = screen.getByRole('button', { name: 'Save automation' });
  await waitFor(() => expect(save).toBeEnabled());
  await user.click(save);
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect((await backend.listWatchers())[0]?.inputs).toEqual({ reviewer: 'Alice' });
});

it('points to Edit instead of offering to resume a malformed saved schedule', async () => {
  localStorage.clear();
  __setMockBackendForTests();
  await storedReadOnlyWorkflow();
  const old: Schedule = {
    ...readOnlySchedule(true),
    kind: { kind: 'cron', expr: '0 9 * * 1,' },
    nextRunAt: '2026-06-30T09:00:00Z',
  };
  useAppStore.setState({
    schedules: [old],
    watchers: [],
    notifications: [],
    notificationPrefs: null,
  });
  render(<AutomationsView />);
  expect(screen.getByText('Check the time of this schedule.')).toBeInTheDocument();
  expect(
    screen.queryByRole('switch', { name: "Run schedule 'Review PRs'" }),
  ).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Edit' })).toBeEnabled();
});

it('lets a paired browser pause a malformed schedule on an older computer', async () => {
  localStorage.clear();
  __setMockBackendForTests();
  await storedReadOnlyWorkflow();
  const paired = vi
    .spyOn(backendModule, 'pairedBrowser')
    .mockReturnValue({} as backendModule.PairedBrowser);
  try {
    useAppStore.setState({
      schedules: [
        { ...readOnlySchedule(true), kind: { kind: 'cron', expr: '0 9 * * 1,' } },
      ],
      watchers: [],
      notifications: [],
      notificationPrefs: null,
    });
    render(<AutomationsView />);
    expect(screen.getByText(/This schedule may still run/)).toBeVisible();
    expect(
      screen.getByRole('switch', { name: "Run schedule 'Review PRs'" }),
    ).toBeEnabled();
  } finally {
    paired.mockRestore();
  }
});

it('asks before a switch replaces settings changed on a paired device', async () => {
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
  render(
    <>
      <AutomationsView />
      <ConfirmHost />
    </>,
  );
  await backend.saveSchedule({ ...saved, name: 'New name' });
  await user.click(screen.getByRole('switch', { name: "Run schedule 'Review PRs'" }));
  expect(await screen.findByRole('button', { name: 'Replace' })).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(
    await screen.findByRole('switch', { name: "Run schedule 'New name'" }),
  ).toBeVisible();
  expect(screen.queryByText(/Close this form/)).toBeNull();
  expect(screen.queryByText(/changed meanwhile/)).toBeNull();
  expect((await backend.listSchedules())[0]).toMatchObject({
    name: 'New name',
    enabled: true,
  });
});

it('protects edits that arrive between checking the switch and saving it', async () => {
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
  render(<AutomationsView />);
  const save = backend.saveSchedule.bind(backend);
  const saving = vi
    .spyOn(backend, 'saveSchedule')
    .mockImplementationOnce(async (...args) => {
      await save({ ...saved, name: 'Changed in between' });
      return save(...args);
    });
  await userEvent.click(
    screen.getByRole('switch', { name: "Run schedule 'Review PRs'" }),
  );
  await waitFor(() => expect(saving).toHaveBeenCalled());
  expect((await backend.listSchedules())[0]).toMatchObject({
    name: 'Changed in between',
    enabled: true,
  });
  expect(
    await screen.findByText('This automation was changed meanwhile. Try again.'),
  ).toBeVisible();
});

it('explains when a confirmed switch is superseded during the question', async () => {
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
  render(
    <>
      <AutomationsView />
      <ConfirmHost />
    </>,
  );
  await backend.saveSchedule({ ...saved, name: 'Second' });
  await userEvent.click(
    screen.getByRole('switch', { name: "Run schedule 'Review PRs'" }),
  );
  const replace = await screen.findByRole('button', { name: 'Replace' });
  await backend.saveSchedule({ ...saved, name: 'Third' });
  await userEvent.click(replace);
  expect(
    await screen.findByText('This automation was changed meanwhile. Try again.'),
  ).toBeVisible();
  expect(
    await screen.findByRole('switch', { name: "Run schedule 'Third'" }),
  ).toBeChecked();
});
