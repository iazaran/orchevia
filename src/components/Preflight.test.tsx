import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ConfirmHost } from './ConfirmDialog';
import { InboxView } from './InboxView';
import { ALERTS_CARD } from './AlertChannels';
import { PreflightDialog, StartCheck } from './Preflight';
import * as backendModule from '../lib/backend';
import { __setMockBackendForTests } from '../lib/backend';
import {
  START_CHECK,
  TOLD_SETTING,
  type Finding,
  type PreflightReport,
  type Starter,
} from '../lib/preflight';
import type { Schedule } from '../lib/scheduler';
import { createEmptyWorkflow, type Workflow } from '../lib/workflow';
import { useAppStore } from '../store';
import { expectNoAxeViolations } from '../test/axe';

const WAIT = { timeout: 5_000 };
const byHand: Starter = { kind: 'person', inputs: {} };
const folder: Finding = {
  code: 'folder-missing',
  kind: 'folder',
  severity: 'stops',
  problem: 'The folder /home/me/invoices is not there.',
  fix: 'Choose another folder, or connect the disk that it is on.',
  place: 'step',
  nodeId: 'read',
  step: 'Read invoices',
};
const key: Finding = {
  code: 'key-missing',
  kind: 'key',
  severity: 'stops',
  problem: "The key 'news' is not saved on this computer.",
  fix: 'Add it in Settings under Keys.',
  place: 'keys',
  nodeId: 'get',
  step: 'Get the news',
};
const service: Finding = {
  code: 'message-service-failed',
  kind: 'message',
  severity: 'mayStop',
  problem: 'The last alert to “Team” did not arrive.',
  fix: 'Look at it under Automations → Alerts.',
  place: 'alerts',
};
const fine: Finding = {
  code: 'program-missing',
  kind: 'program',
  severity: 'fine',
  problem: 'The program “git” is there.',
  place: 'step',
};

let backend: ReturnType<typeof __setMockBackendForTests>;
let workflow: Workflow;
const before = useAppStore.getState();

beforeEach(() => {
  backend = __setMockBackendForTests();
  workflow = createEmptyWorkflow('Invoices');
});
afterEach(() => {
  vi.restoreAllMocks();
  useAppStore.setState(before, true);
});

const finds = (findings: Finding[], contacts: string[] = []): PreflightReport => ({
  findings,
  contacts,
});

it('says in one line whether the workflow is ready, and opens the list', async () => {
  const look = vi.spyOn(backend, 'preflight').mockResolvedValue(finds([folder, key]));
  render(<StartCheck workflow={workflow} by={byHand} />);
  expect(await screen.findByText('2 things to fix first')).toBeVisible();
  // The line starts no program. The list, which the person opened, may.
  expect(look.mock.calls.map(([, , programs]) => programs)).toEqual([false]);
  await userEvent.click(screen.getByRole('button', { name: 'See what to do' }));
  const list = await screen.findByRole('region', { name: 'Fix this first' });
  expect(within(list).getAllByRole('listitem')).toHaveLength(2);
  expect(within(list).getByText('Step “Read invoices”')).toBeVisible();
  expect(look.mock.calls.at(-1)?.[2]).toBe(true);
});

it('shows no fault in a form that only waits for the yes of the person', async () => {
  const yes: Finding = {
    code: 'start-not-allowed',
    kind: 'start',
    severity: 'stops',
    problem: 'This schedule may not do yet what its workflow does.',
    fix: 'Open the schedule.',
    place: 'automation',
  };
  const look = vi.spyOn(backend, 'preflight').mockResolvedValue(finds([yes]));
  const { unmount } = render(<StartCheck workflow={workflow} by={byHand} inForm />);
  const line = await screen.findByText(/^Look below at what it can touch, and allow it/);
  expect(line.closest('.start-check')).toHaveClass('start-check-yes');
  expect(screen.getByRole('button', { name: 'See what is checked' })).toBeVisible();
  unmount();
  // Something else is missing too, or the schedule is somewhere else.
  look.mockResolvedValue(finds([yes, key]));
  const second = render(<StartCheck workflow={workflow} by={byHand} inForm />);
  expect(await screen.findByText('2 things to fix first')).toBeVisible();
  second.unmount();
  look.mockResolvedValue(finds([yes]));
  render(<StartCheck workflow={workflow} by={byHand} />);
  expect(await screen.findByText('1 thing to fix first')).toBeVisible();
});

it('keeps what only may stop it apart, and says that it can start anyway', async () => {
  vi.spyOn(backend, 'preflight').mockResolvedValue(finds([service, fine]));
  render(<PreflightDialog workflow={workflow} by={byHand} onClose={vi.fn()} />);
  const group = await screen.findByRole('region', { name: 'This may stop it' });
  expect(within(group).getByText('You can start it anyway.')).toBeVisible();
  expect(screen.getByText('Ready, but 1 thing may stop it.')).toBeVisible();
  expect(screen.queryByRole('region', { name: 'Fix this first' })).toBeNull();
  expect(screen.getByText('What is all right (1)')).toBeVisible();
});

it('works with the keyboard and names everything for a screen reader', async () => {
  vi.spyOn(backend, 'preflight').mockResolvedValue(
    finds([folder, key, service, fine], ['api.example.com']),
  );
  render(<StartCheck workflow={workflow} by={byHand} />);
  const user = userEvent.setup();
  await screen.findByText('2 things to fix first');
  await user.tab();
  expect(screen.getByRole('button', { name: 'See what to do' })).toHaveFocus();
  await user.keyboard('{Enter}');
  const dialog = await screen.findByRole('dialog', { name: 'Check before running' });
  await within(dialog).findByRole('region', { name: 'Connections' });
  await expectNoAxeViolations(document.body);
  await user.keyboard('{Escape}');
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(screen.getByRole('button', { name: 'See what to do' })).toHaveFocus();
});

const offer: Finding = {
  code: 'private-offer',
  kind: 'privacy',
  severity: 'fine',
  problem: 'Bank accounts (IBAN) go to Anthropic as they are.',
  fix: 'Orchevia can put stand-ins in their place first, such as “IBAN 1”.',
  place: 'workflow',
};

it('offers to hide personal data with one button, and only while it is not chosen', async () => {
  vi.spyOn(backend, 'preflight').mockResolvedValue(finds([offer]));
  await backend.saveWorkflow(workflow);
  render(<PreflightDialog workflow={workflow} by={byHand} onClose={vi.fn()} />);
  expect(await screen.findByText(offer.problem)).toBeVisible();
  // It is an offer: the workflow is ready.
  expect(screen.queryByRole('region', { name: 'Fix this first' })).toBeNull();
  await expectNoAxeViolations(document.body);
  await userEvent.click(screen.getByRole('button', { name: 'Hide personal data first' }));
  expect(await screen.findByText(/hides personal data first/)).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Hide personal data first' })).toBeNull();
  const saved = await backend.getWorkflow(workflow.id);
  expect(saved?.definition.limits).toEqual({ privacy: { mayLeave: 'hide' } });
});

it('says the offer in the start form too, and nothing to a browser that may not change it', async () => {
  vi.spyOn(backend, 'preflight').mockResolvedValue(finds([offer]));
  await backend.saveWorkflow(workflow);
  const { unmount } = render(<StartCheck workflow={workflow} by={byHand} />);
  expect(await screen.findByText(offer.problem)).toBeVisible();
  expect(screen.getByRole('status')).toHaveTextContent('Ready');
  await userEvent.click(screen.getByRole('button', { name: 'Hide personal data first' }));
  expect(await screen.findByText(/hides personal data first/)).toBeVisible();
  expect(screen.queryByText(offer.problem)).toBeNull();
  const saved = await backend.getWorkflow(workflow.id);
  expect(saved?.definition.limits).toEqual({ privacy: { mayLeave: 'hide' } });
  unmount();
  vi.spyOn(backendModule, 'mayEdit').mockReturnValue(false);
  render(<StartCheck workflow={workflow} by={byHand} />);
  expect(await screen.findByText('Ready')).toBeVisible();
  expect(screen.queryByText(offer.problem)).toBeNull();
});

it('leads to the card of the alerts, which only the computer has', async () => {
  vi.spyOn(backend, 'preflight').mockResolvedValue(finds([service]));
  const lead = async (): Promise<string | null> => {
    useAppStore.setState({ view: 'workflows', pendingSettingsSection: null });
    const { unmount } = render(
      <PreflightDialog workflow={workflow} by={byHand} onClose={vi.fn()} />,
    );
    await userEvent.click(await screen.findByRole('button', { name: 'Open Alerts' }));
    unmount();
    expect(useAppStore.getState().view).toBe('automations');
    return useAppStore.getState().pendingSettingsSection;
  };
  expect(await lead()).toBe(ALERTS_CARD);
  vi.spyOn(backendModule, 'pairedBrowser').mockReturnValue({} as never);
  expect(await lead()).toBeNull();
});

it('never shows a paired browser what was true before the last change', async () => {
  vi.spyOn(backendModule, 'pairedBrowser').mockReturnValue({} as never);
  const look = vi
    .spyOn(backend, 'preflight')
    .mockImplementation((_, by) =>
      Promise.resolve(
        finds(by.kind === 'person' && by.inputs.file === '/here' ? [fine] : [folder]),
      ),
    );
  const line = (file: string): React.JSX.Element => (
    <StartCheck workflow={workflow} by={{ kind: 'person', inputs: { file } }} />
  );
  const { rerender } = render(line('/here'));
  expect(await screen.findByText('Ready')).toBeVisible();
  // Not for each letter, and nothing old in the meantime.
  for (const file of ['/g', '/go', '/gon', '/gone']) {
    rerender(line(file));
    expect(screen.queryByText('Ready')).toBeNull();
    expect(screen.getByText('Checking what it needs…')).toBeVisible();
  }
  expect(await screen.findByText('1 thing to fix first', {}, WAIT)).toBeVisible();
  expect(look).toHaveBeenCalledTimes(2);
});

it('asks once for a browser whose answer does not depend on the form', async () => {
  vi.spyOn(backendModule, 'pairedBrowser').mockReturnValue({} as never);
  vi.spyOn(backendModule, 'mayEdit').mockReturnValue(false);
  const look = vi.spyOn(backend, 'preflightSaved').mockResolvedValue(finds([fine]));
  const line = (file: string): React.JSX.Element => (
    <StartCheck workflow={workflow} by={{ kind: 'person', inputs: { file } }} />
  );
  const { rerender } = render(line('/here'));
  expect(await screen.findByText('Ready')).toBeVisible();
  rerender(line('/gone'));
  expect(screen.getByText('Ready')).toBeVisible();
  expect(look).toHaveBeenCalledTimes(1);
});

it('keeps an edit that was not saved yet when the offer is taken', async () => {
  vi.spyOn(backend, 'preflight').mockResolvedValue(finds([offer]));
  await backend.saveWorkflow(workflow);
  await useAppStore.getState().refreshWorkflows();
  useAppStore.setState({ activeWorkflowId: workflow.id });
  useAppStore.getState().updateActiveWorkflow({ ...workflow, name: 'A newer name' });
  render(<StartCheck workflow={workflow} by={byHand} />);
  await userEvent.click(
    await screen.findByRole('button', { name: 'Hide personal data first' }),
  );
  expect(await screen.findByText(/hides personal data first/)).toBeVisible();
  const saved = await backend.getWorkflow(workflow.id);
  expect(saved?.definition).toMatchObject({
    name: 'A newer name',
    limits: { privacy: { mayLeave: 'hide' } },
  });
  const { workflows, workflowSaveStates } = useAppStore.getState();
  expect(workflows.find((one) => one.id === workflow.id)?.definition).toEqual(
    saved?.definition,
  );
  expect(workflowSaveStates[workflow.id]?.status).not.toBe('error');
});

it('says why hiding could not be set, and keeps the offer', async () => {
  vi.spyOn(backend, 'preflight').mockResolvedValue(finds([offer]));
  render(<PreflightDialog workflow={workflow} by={byHand} onClose={vi.fn()} />);
  await userEvent.click(
    await screen.findByRole('button', { name: 'Hide personal data first' }),
  );
  expect(await screen.findByText(/Save the workflow first/)).toBeVisible();
  expect(screen.getByRole('button', { name: 'Hide personal data first' })).toBeVisible();
});

it('leads to the step and to the page where it can be changed', async () => {
  vi.spyOn(backend, 'preflight').mockResolvedValue(finds([folder, key]));
  const show = vi.fn();
  const close = vi.fn();
  const leave = vi.fn();
  render(
    <PreflightDialog
      workflow={workflow}
      by={byHand}
      onShowNode={show}
      onLeave={leave}
      onClose={close}
    />,
  );
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: /^Open the step/ }));
  expect(show).toHaveBeenCalledWith('read');
  await user.click(screen.getByRole('button', { name: /^Open Keys/ }));
  await waitFor(() => expect(useAppStore.getState().view).toBe('keys'));
  expect(leave).toHaveBeenCalledOnce();
  expect(close).toHaveBeenCalledTimes(2);
});

it('asks before it leaves a form that is not saved', async () => {
  vi.spyOn(backend, 'preflight').mockResolvedValue(finds([key]));
  const leave = vi.fn();
  render(
    <>
      <ConfirmHost />
      <PreflightDialog
        workflow={workflow}
        by={byHand}
        inForm
        unsaved
        onLeave={leave}
        onClose={vi.fn()}
      />
    </>,
  );
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: /^Open Keys/ }));
  await user.click(await screen.findByRole('button', { name: 'Stay' }));
  expect(leave).not.toHaveBeenCalled();
  expect(useAppStore.getState().view).not.toBe('keys');
});

it('names the hosts first and asks them only after a click', async () => {
  vi.spyOn(backend, 'preflight').mockResolvedValue(finds([], ['api.example.com']));
  const connect = vi.spyOn(backend, 'preflightConnect').mockResolvedValue([
    {
      ...service,
      code: 'site-unreachable',
      problem: 'api.example.com does not answer.',
      place: 'step',
      nodeId: 'get',
    },
  ]);
  render(<PreflightDialog workflow={workflow} by={byHand} onClose={vi.fn()} />);
  const part = await screen.findByRole('region', { name: 'Connections' });
  expect(within(part).getByText('api.example.com')).toBeVisible();
  expect(connect).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole('button', { name: 'Check the connections' }));
  expect(await screen.findByText('api.example.com does not answer.')).toBeVisible();
  expect(connect).toHaveBeenCalledWith(workflow, byHand, ['api.example.com']);
});

it('offers a rehearsal with what it costs, and the test only with examples', async () => {
  workflow.nodes.splice(1, 0, {
    id: 'write',
    type: 'agent',
    position: { x: 0, y: 0 },
    config: { agentProfileId: 'claude', prompt: 'Write' },
  });
  vi.spyOn(backend, 'preflight').mockResolvedValue(finds([]));
  const examples = vi.spyOn(backend, 'listExamples').mockResolvedValue([]);
  const { unmount } = render(
    <PreflightDialog workflow={workflow} by={byHand} onClose={vi.fn()} />,
  );
  const part = await screen.findByRole('region', { name: 'Try it safely' });
  expect(part).toHaveTextContent('It asks the real AI, so it can use your plan');
  expect(within(part).queryByRole('button', { name: 'Test on examples' })).toBeNull();
  unmount();

  examples.mockResolvedValue([{ id: 'one' }] as never);
  render(<PreflightDialog workflow={workflow} by={byHand} onClose={vi.fn()} />);
  await userEvent.click(await screen.findByRole('button', { name: 'Test on examples' }));
  await waitFor(() => expect(useAppStore.getState().view).toBe('workflows'));
  expect(useAppStore.getState().pendingIntent).toEqual({ kind: 'examples' });
});

it('says when it could not look, and lets the person try again', async () => {
  const look = vi
    .spyOn(backend, 'preflight')
    .mockRejectedValueOnce(new Error('The database is busy.'))
    .mockResolvedValue(finds([]));
  render(<PreflightDialog workflow={workflow} by={byHand} onClose={vi.fn()} />);
  expect(await screen.findByText(/The database is busy/)).toBeVisible();
  await userEvent.click(screen.getByRole('button', { name: 'Check again' }));
  expect(await screen.findByText('Ready.')).toBeVisible();
  expect(look).toHaveBeenCalledTimes(2);
});

it('opens the list of a start that the Inbox names, until that is solved', async () => {
  await backend.saveWorkflow(workflow);
  const schedule: Schedule = {
    id: 's',
    name: 'Every night',
    workflowId: workflow.id,
    kind: { kind: 'daily', hour: 3, minute: 0 },
    timezone: 'utc',
    enabled: false,
    trusted: true,
    missedPolicy: 'skip',
  };
  await backend.saveSchedule(schedule);
  const told = [
    {
      notificationId: 7,
      automation: 'schedule',
      automationId: 's',
      workflowId: workflow.id,
    },
  ];
  const warnings = vi.spyOn(backend, 'startWarnings').mockResolvedValue(told as never);
  const look = vi.spyOn(backend, 'preflight').mockResolvedValue(finds([folder]));
  const item = {
    id: 7,
    kind: START_CHECK,
    title: '“Every night” has a problem before its next start',
    body: 'The folder is not there.',
    read: false,
    createdAt: new Date().toISOString(),
  };
  useAppStore.setState({ notifications: [item] });
  const { unmount } = render(<InboxView />);
  await userEvent.click(await screen.findByRole('button', { name: 'See why' }));
  expect(await screen.findByText(folder.problem)).toBeVisible();
  expect(look.mock.calls.at(-1)?.[1]).toMatchObject({ kind: 'schedule' });
  unmount();

  warnings.mockResolvedValue([]);
  render(<InboxView />);
  await waitFor(() => expect(warnings).toHaveBeenCalledTimes(2));
  expect(screen.queryByRole('button', { name: 'See why' })).toBeNull();
  expect(TOLD_SETTING).toBe('preflight.told');
});
