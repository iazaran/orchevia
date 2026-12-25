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
import { summarizeStep } from '../lib/step-summary';
import type { StoredRun, Workflow } from '../lib/workflow';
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
  const told = (await backend.listNotifications(10, false)).filter(
    (one) => one.kind === 'message',
  );
  expect(told.map((one) => one.body)).toEqual(['Lina comes at 16:00.']);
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
      '“Welcome guests”: This was decided already, or the run goes on. Load it again to see it as it is now.',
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

/** A comment was posted, its answer got lost, and the person goes on. */
const goOnAfterALostAnswer = async (): Promise<number> => {
  await backend.approveRun(runId, false, undefined, (await exactNow()).id);
  await waitFor(async () => expect((await backend.getRun(runId))?.status).toBe('failed'));
  await backend.saveWorkflow({
    ...workflow,
    nodes: workflow.nodes.map((node) =>
      node.id === 'send'
        ? {
            ...node,
            type: 'github',
            config: {
              workingDir: '/home/you/acme-api',
              githubOp: { op: 'commentIssue', number: 4, body: 'Lina comes at 15:00.' },
            },
          }
        : node,
    ),
  });
  runId = (await backend.runWorkflow('guests', {})).runId;
  await waitFor(async () => expect((await backend.getRun(runId))?.status).toBe('paused'));
  const { id, exact } = await exactNow();
  await backend.approveRun(runId, true, undefined, id, { seen: exact.seen, edits: [] });
  await waitFor(async () =>
    expect((await backend.getRun(runId))?.status).toBe('succeeded'),
  );
  const inside = backend as unknown as { outside: OutsideAction[]; runs: StoredRun[] };
  const line = inside.outside.at(-1)!;
  line.state = 'uncertain';
  line.proof = 'none';
  const run = inside.runs.find((one) => one.id === runId)!;
  run.status = 'failed';
  const rows = await backend.getRunResults(runId);
  rows.at(-1)!.status = 'failed';
  const plan = await backend.previewRecovery(runId);
  runId = (
    await backend.recoverRun(
      runId,
      Object.fromEntries(plan.nodes.map((one) => [one.nodeId, 'replay'])),
      plan.fingerprint,
      'again',
    )
  ).runId;
  await waitFor(async () => expect((await backend.getRun(runId))?.status).toBe('paused'));
  await useAppStore.getState().refreshAll();
  await useAppStore.getState().refreshActiveRuns();
  return line.id;
};

it('says before the yes that an earlier try got no answer, and takes the word of the person', async () => {
  level = 'operate';
  const line = await goOnAfterALostAnswer();
  const user = userEvent.setup();
  render(<InboxView />);
  const card = await screen.findByRole('region', { name: 'What happens after your yes' });
  expect(within(card).getByText(/Nobody can tell whether it is there/)).toBeVisible();
  // A yes would only make the step stop.
  expect(screen.getByRole('button', { name: 'Approve exactly this' })).toBeDisabled();
  expect(screen.getByText(/Say above whether it is there, then decide/)).toBeVisible();
  const { id, exact } = await exactNow();
  await expect(
    backend.approveRun(runId, true, undefined, id, { seen: exact.seen, edits: [] }),
  ).rejects.toThrow('Nobody can tell yet');
  await user.click(within(card).getByRole('button', { name: 'It is there' }));
  await user.click(await screen.findByRole('button', { name: 'Go on' }));
  await waitFor(async () =>
    expect((await backend.getRun(runId))?.status).toBe('succeeded'),
  );
  // It is there once: the line of the first try, and nothing new.
  const all = await backend.listOutsideActions({});
  expect(all.map((one) => [one.id, one.state])).toEqual([[line, 'confirmed']]);
});

it('leaves out a change of something that is there already, and goes on', async () => {
  const line = await goOnAfterALostAnswer();
  const user = userEvent.setup();
  render(<InboxView />);
  const card = await screen.findByRole('region', { name: 'What happens after your yes' });
  await user.click(within(card).getByRole('button', { name: 'Change the text' }));
  const text = within(card).getByRole('textbox', { name: 'Text' });
  await user.clear(text);
  // Even a change that could not go out like this.
  expect(within(card).getByRole('alert')).toHaveTextContent('is empty');
  await user.click(within(card).getByRole('button', { name: 'It is there' }));
  const goOn = await screen.findByRole('button', { name: 'Go on' });
  // The page shows what went out, and not the change.
  expect(within(card).getByText('Lina comes at 15:00.')).toBeVisible();
  expect(within(card).queryByRole('textbox')).toBeNull();
  await waitFor(() => expect(goOn).toBeEnabled());
  await user.click(goOn);
  await waitFor(async () =>
    expect((await backend.getRun(runId))?.status).toBe('succeeded'),
  );
  const all = await backend.listOutsideActions({});
  expect(all.map((one) => [one.id, one.state, one.content])).toEqual([
    [line, 'confirmed', 'Lina comes at 15:00.'],
  ]);
});

it('sends a change only after the person said that the first one is not there', async () => {
  await goOnAfterALostAnswer();
  const user = userEvent.setup();
  render(<InboxView />);
  const card = await screen.findByRole('region', { name: 'What happens after your yes' });
  await user.click(within(card).getByRole('button', { name: 'Change the text' }));
  const text = within(card).getByRole('textbox', { name: 'Text' });
  await user.clear(text);
  await user.type(text, 'Lina comes at 16:00.');
  await user.click(within(card).getByRole('button', { name: 'It is not there' }));
  const approve = await screen.findByRole('button', { name: 'Approve with my changes' });
  await waitFor(() => expect(approve).toBeEnabled());
  await user.click(approve);
  await waitFor(async () =>
    expect((await backend.getRun(runId))?.status).toBe('succeeded'),
  );
  const [sent] = await backend.listOutsideActions({ runId });
  expect(sent?.content).toBe('Lina comes at 16:00.');
});

it('tells a browser that may only look about the earlier try, without buttons', async () => {
  await goOnAfterALostAnswer();
  level = 'view';
  render(<InboxView />);
  expect(await screen.findByText(/Nobody can tell whether it is there/)).toBeVisible();
  for (const name of ['It is there', 'It is not there', 'Approve exactly this'])
    expect(screen.queryByRole('button', { name })).toBeNull();
});

it('sends it after the person said that it is not there', async () => {
  await goOnAfterALostAnswer();
  const user = userEvent.setup();
  render(<InboxView />);
  await user.click(await screen.findByRole('button', { name: 'It is not there' }));
  const approve = await screen.findByRole('button', { name: 'Approve exactly this' });
  await waitFor(() => expect(approve).toBeEnabled());
  expect(screen.queryByText(/An earlier try did not get an answer/)).toBeNull();
  await user.click(approve);
  await waitFor(async () =>
    expect((await backend.getRun(runId))?.status).toBe('succeeded'),
  );
  const all = await backend.listOutsideActions({});
  expect(all.map((one) => one.state)).toEqual(['confirmed', 'failed']);
});

it('asks nothing when an earlier try did everything already', async () => {
  const line = await goOnAfterALostAnswer();
  await backend.settleOutsideAction(line, true);
  const { id, exact } = await exactNow();
  expect((await backend.lookAgain(runId, id)).actions[0]?.done).toBe(true);
  expect(exact.actions[0]?.done).toBeUndefined();
  await backend.approveRun(runId, false, undefined, id);
  const plan = await backend.previewRecovery(runId);
  const choices = Object.fromEntries(
    plan.nodes.map((one) => [one.nodeId, 'replay' as const]),
  );
  const next = await backend.recoverRun(runId, choices, plan.fingerprint, 'third');
  await waitFor(async () =>
    expect((await backend.getRun(next.runId))?.status).toBe('succeeded'),
  );
  const rows = await backend.getRunResults(next.runId);
  expect(rows.some((row) => row.status === 'paused')).toBe(false);
  const passed = rows.find((row) => row.nodeId === 'ok');
  expect(summarizeStep(passed!, undefined).facts.map((fact) => fact.text)).toContain(
    'Nobody had to answer: an earlier try did this already',
  );
  expect(await backend.listOutsideActions({})).toHaveLength(1);
});

it.each([
  ['there', /it is there\. It is not done a second time/, true],
  ['notThere', /looks once more, and does it only when it is still not there/, true],
  ['harmless', /When it is there already, that changes nothing/, true],
  ['nobodyKnows', /Look there, then say what you see/, false],
  ['atWork', /Another run is doing this right now/, false],
] as const)(
  'says what a look found and what a yes does: %s',
  async (found, words, free) => {
    const { exact } = await exactNow();
    const url = 'https://github.com/a/b/pull/42#issuecomment-1';
    const earlier = [
      { line: 1, found, target: 'Ana', why: 'You are somebody else now.', url },
    ];
    const now = { ...exact, actions: exact.actions.map((one) => ({ ...one, earlier })) };
    vi.spyOn(backend, 'lookAgain').mockResolvedValue(now);
    render(<InboxView />);
    expect(await screen.findByText(words)).toHaveTextContent(
      'Ana: An earlier try did not get an answer.',
    );
    expect(screen.getByText('You are somebody else now.')).toBeVisible();
    expect(screen.getByRole('link', { name: /^Look at/ })).toHaveAttribute('href', url);
    expect(screen.queryAllByRole('button', { name: /^It is/ })).toHaveLength(
      found === 'nobodyKnows' ? 2 : 0,
    );
    const approve = screen.getByRole('button', { name: 'Approve exactly this' });
    if (free) await waitFor(() => expect(approve).toBeEnabled());
    else expect(approve).toBeDisabled();
  },
);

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
