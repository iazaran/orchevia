import { beforeEach, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  __setMockBackendForTests,
  usePairedComputer,
  type Backend,
} from '../lib/backend';
import type { AccessLevel } from '../lib/access';
import type { OutsideAction } from '../lib/actions';
import { __forgetDecisionsForTests } from '../lib/decision-drafts';
import type { ExactApproval } from '../lib/exact';
import type { Workflow } from '../lib/workflow';
import { useAppStore } from '../store';
import { InboxView } from './InboxView';
import { RunsView } from './RunsView';
import { SentView } from './SentView';

const workflow: Workflow = {
  schemaVersion: 6,
  id: 'guests',
  name: 'Welcome guests',
  description: '',
  nodes: [
    { id: 'start', type: 'start', label: '', position: { x: 0, y: 0 }, config: {} },
    {
      id: 'ok',
      type: 'approval',
      label: 'Your yes',
      position: { x: 0, y: 1 },
      config: { message: 'Can this go out?', exact: true },
    },
    {
      id: 'send',
      type: 'message',
      label: 'Tell the team',
      position: { x: 0, y: 2 },
      config: {
        subject: 'Guests',
        message: 'Lina comes at 15:00.',
        sendTo: 'inbox',
      },
    },
    { id: 'end', type: 'end', label: '', position: { x: 0, y: 3 }, config: {} },
  ],
  edges: [
    { id: 'a', source: 'start', target: 'ok' },
    { id: 'b', source: 'ok', target: 'send' },
    { id: 'c', source: 'send', target: 'end' },
  ],
} as unknown as Workflow;

let backend: Backend;
let runId: string;
let level: AccessLevel = 'full';

beforeEach(async () => {
  localStorage.clear();
  __forgetDecisionsForTests();
  level = 'full';
  // Another browser than the desktop app; its access is up to each test.
  usePairedComputer({
    get level() {
      return level;
    },
    invoke: () => Promise.reject(new Error('Not used here.')),
    devices: () => undefined,
    recover: () => Promise.resolve(),
    dismiss: () => Promise.resolve(),
    status: () => '',
    subscribe: () => () => undefined,
    email: '',
    device: 'phone',
    scope: 'test',
  });
  backend = __setMockBackendForTests();
  useAppStore.setState({
    runs: [],
    activeRuns: [],
    activeRunId: null,
    runResults: {},
    notifications: [],
    uiNotices: [],
    pairedConnection: null,
    view: 'inbox',
  });
  await backend.saveWorkflow(workflow);
  runId = (await backend.runWorkflow('guests', {})).runId;
  await waitFor(async () => expect((await backend.getRun(runId))?.status).toBe('paused'));
  await useAppStore.getState().refreshAll();
  await useAppStore.getState().refreshActiveRuns();
});

const exactNow = async (): Promise<{ id: number; exact: ExactApproval }> => {
  const row = (await backend.getRunResults(runId)).at(-1)!;
  return {
    id: row.id,
    exact: (JSON.parse(row.structuredJson!) as { exact: ExactApproval }).exact,
  };
};

it('shows the exact message in the Inbox and sends the words that the person wrote', async () => {
  const user = userEvent.setup();
  render(<InboxView />);
  const card = await screen.findByRole('region', { name: 'What happens after your yes' });
  expect(within(card).getByText('Lina comes at 15:00.')).toBeVisible();
  expect(within(card).getByText('Guests')).toBeVisible();
  await user.click(within(card).getByRole('button', { name: 'Change the text' }));
  const text = within(card).getByRole('textbox', { name: 'Text' });
  await user.clear(text);
  // Nothing goes out without words.
  expect(within(card).getByRole('alert')).toHaveTextContent('is empty');
  expect(screen.getByRole('button', { name: 'Approve with my changes' })).toBeDisabled();
  await user.type(text, 'Lina comes at 16:00.');
  await user.click(screen.getByRole('button', { name: 'Approve with my changes' }));
  await waitFor(async () =>
    expect((await backend.getRun(runId))?.status).toBe('succeeded'),
  );
  const sent = await backend.listOutsideActions({ runId });
  expect(sent.map((one) => one.content)).toEqual(['Lina comes at 16:00.']);
  expect((await backend.listNotifications(10, false)).at(0)?.body).toBe(
    'Lina comes at 16:00.',
  );
  await waitFor(() =>
    expect(screen.queryByRole('region', { name: 'Waiting for your answer' })).toBeNull(),
  );
});

it('counts two taps as one answer, and an answer from elsewhere wins', async () => {
  const user = userEvent.setup();
  render(<InboxView />);
  const approve = await screen.findByRole('button', { name: 'Approve exactly this' });
  await waitFor(() => expect(approve).toBeEnabled());
  // The phone says no while this page still shows the question.
  const { id } = await exactNow();
  await backend.approveRun(runId, false, undefined, id);
  await user.dblClick(approve);
  // The card is gone with the question, so the answer to the tap is a notice.
  await waitFor(() =>
    expect(useAppStore.getState().uiNotices.map((one) => one.content)).toEqual([
      `“Welcome guests”: Run '${runId}' is not paused.`,
    ]),
  );
  expect(await backend.listOutsideActions({ runId })).toEqual([]);
});

it('blocks the yes when the source is not the same any more, and offers a new check', async () => {
  const { id, exact } = await exactNow();
  const stale: ExactApproval = {
    ...exact,
    notice:
      'Pull request 42 has a new commit since you looked at it: aaaaaaa is now bbbbbbb.',
    blocked:
      'Pull request 42 has a new commit since it was read: aaaaaaa is now bbbbbbb.',
    again: { nodeIds: ['read'], steps: ['Read the changes', 'Review'], aiSteps: 1 },
    sources: [
      {
        kind: 'commit',
        name: 'Pull request 42',
        place: 'https://github.com/a/b/pull/42',
        version: 'aaaaaaaaaaaa',
        nodeId: 'read',
        step: 'Read the changes',
        now: 'bbbbbbbbbbbb',
      },
    ],
  };
  vi.spyOn(backend, 'lookAgain').mockResolvedValue(stale);
  const check = vi.spyOn(backend, 'checkNewVersion').mockResolvedValue(undefined);
  const user = userEvent.setup();
  render(<InboxView />);
  expect(
    await screen.findByText(/Your earlier yes does not count any more/),
  ).toBeVisible();
  expect(screen.getByRole('button', { name: 'Approve exactly this' })).toBeDisabled();
  expect(screen.getByText('Changed')).toBeVisible();
  expect(screen.getByText(/One of them asks an AI\./)).toHaveTextContent(
    'This runs again: Read the changes, Review.',
  );
  await user.click(screen.getByRole('button', { name: 'Check the new version' }));
  expect(check).toHaveBeenCalledWith(runId, id);
});

it('lets a browser that may only look see everything and decide nothing', async () => {
  level = 'view';
  const look = vi.spyOn(backend, 'lookAgain');
  render(<InboxView />);
  expect(await screen.findByText('Lina comes at 15:00.')).toBeVisible();
  expect(screen.getByText(/this browser needs more access/)).toBeVisible();
  for (const name of ['Approve exactly this', 'Reject', 'Change the text', 'Look again'])
    expect(screen.queryByRole('button', { name })).toBeNull();
  expect(look).not.toHaveBeenCalled();
});

it('waits with the decision while the computer is offline, and keeps what was typed', async () => {
  const user = userEvent.setup();
  const first = render(<InboxView />);
  await user.type(
    await screen.findByRole('textbox', { name: /^Note/ }),
    'Only for this week',
  );
  first.unmount();
  useAppStore.setState({ pairedConnection: { online: false } });
  render(<InboxView />);
  expect(await screen.findByRole('textbox', { name: /^Note/ })).toHaveValue(
    'Only for this week',
  );
  expect(screen.getByText(/Your computer is offline/)).toBeVisible();
  expect(screen.getByRole('button', { name: 'Approve exactly this' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Reject' })).toBeDisabled();
});

it('shows the same card on the run page', async () => {
  await useAppStore.getState().selectRun(runId);
  render(<RunsView />);
  expect(await screen.findByText('Lina comes at 15:00.')).toBeVisible();
  expect(
    await screen.findByRole('button', { name: 'Approve exactly this' }),
  ).toBeInTheDocument();
});

it('asks about an answer that got lost, and never does it again by itself', async () => {
  const line: OutsideAction = {
    id: 4,
    runId,
    workflowId: 'guests',
    workflowName: 'Welcome guests',
    nodeId: 'send',
    step: 'Tell the team',
    visit: 1,
    part: '',
    kind: 'comment',
    target: 'Pull request 42',
    account: 'alice',
    title: '',
    content: 'Free shipping should include orders of exactly 100.',
    revision: '',
    state: 'uncertain',
    proof: 'none',
    externalId: '',
    url: '',
    problem: '',
    approvalId: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  vi.spyOn(backend, 'listOutsideActions').mockResolvedValue([line]);
  const settle = vi.spyOn(backend, 'settleOutsideAction').mockResolvedValue({
    ...line,
    state: 'confirmed',
    proof: 'person',
  });
  const user = userEvent.setup();
  render(<SentView />);
  expect(await screen.findByText(/It is not done again before that/)).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'It is there' }));
  expect(settle).toHaveBeenCalledWith(4, true);
  expect(await screen.findByText('You looked, and it is there.')).toBeVisible();
  expect(screen.queryByRole('button', { name: 'It is there' })).toBeNull();
  await act(async () => Promise.resolve());
});
