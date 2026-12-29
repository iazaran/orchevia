import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import * as backends from '../lib/backend';
import { __setMockBackendForTests, type Backend } from '../lib/backend';
import { setLanguage, setWordsForTests } from '../lib/language';
import { useAppStore } from '../store';
import { ConnectedWorkspace, WorkspaceShortcut } from './ConnectedWorkspace';
import { ConfirmHost } from './ConfirmDialog';
import { CURRENT_SCHEMA_VERSION, type Workflow } from '../lib/workflow';
import fixture from '../../crates/core/src/connected/decision.json';

function sample(): Workflow {
  return {
    schemaVersion: CURRENT_SCHEMA_VERSION,
    id: 'flow',
    name: fixture.name,
    inputs: fixture.inputs.map((i) => ({ ...i, required: true })),
    nodes: fixture.steps.map((s) => ({
      id: s.id,
      type: s.kind as 'start' | 'condition' | 'end',
      label: s.label,
      position: { x: s.x, y: s.y },
      config: s.condition
        ? {
            condition: {
              logic: 'and',
              clauses: [
                {
                  left: 'input.' + s.condition.input,
                  op: 'equals',
                  right: s.condition.equals,
                },
              ],
            },
          }
        : {},
    })),
    edges: fixture.edges.map((e, i) => ({
      id: 'e' + String(i),
      source: e.from,
      target: e.to,
      ...(e.when ? { label: e.when } : {}),
    })),
  };
}

async function pairedWorkspace(): Promise<Backend> {
  const backend = __setMockBackendForTests();
  await backend.saveWorkflow(sample());
  await backend.workspaceAction({ type: 'start', name: 'My PC' });
  const { claim } = await backend.workspaceAction({ type: 'sync' });
  await backend.workspaceAction({
    type: 'confirm',
    browserId: '12345678abcdef90',
    account: claim ?? '',
  });
  return backend;
}

beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  localStorage.clear();
});

it.each([null, 'simulation'])(
  'only offers browser sign-in for a configured service (%s)',
  async (endpoint) => {
    const backend = __setMockBackendForTests();
    const view = { ...(await backend.workspaceAction({ type: 'status' })), endpoint };
    vi.spyOn(backend, 'workspaceAction').mockResolvedValue(view);
    render(<ConnectedWorkspace />);
    await screen.findByRole('status', { name: 'Workspace connection' });
    expect(screen.queryByRole('button', { name: 'Sign in with browser' })).toBeNull();
  },
);

it('opens the configured browser sign-in before or during pairing', async () => {
  const backend = __setMockBackendForTests();
  let view = {
    ...(await backend.workspaceAction({ type: 'status' })),
    endpoint: 'https://workspace.example.test',
  };
  const action = vi.spyOn(backend, 'workspaceAction').mockImplementation((request) => {
    if (request.type === 'start') view = { ...view, code: 'ABC123456789' };
    return Promise.resolve(view);
  });
  const user = userEvent.setup();
  const signIn = { name: 'Sign in with browser' };
  render(<ConnectedWorkspace />);
  await user.click(await screen.findByRole('button', signIn));
  expect(action).toHaveBeenCalledWith({ type: 'openSignIn' });
  await user.click(screen.getByRole('button', { name: 'Connect this computer' }));
  await screen.findByText('ABC123456789');
  await user.click(await screen.findByRole('button', signIn));
  expect(
    action.mock.calls.filter(([request]) => request.type === 'openSignIn'),
  ).toHaveLength(2);
  expect(screen.getByText('ABC123456789')).toBeInTheDocument();
});

it('pairs with progress off and distinguishes enabled, paused and suspended sharing', async () => {
  const backend = await pairedWorkspace();
  await useAppStore.getState().refreshWorkflows();
  const user = userEvent.setup();
  render(<ConnectedWorkspace />);
  const progress = await screen.findByRole('status', { name: 'Run progress' });
  expect(progress).toHaveTextContent('Run progress is off');
  await user.selectOptions(screen.getByLabelText('Workflow to share'), 'flow');
  await user.click(screen.getByRole('button', { name: 'Preview sharing' }));
  const watch = await screen.findByRole('checkbox', {
    name: 'Share progress for new runs',
  });
  expect(watch).not.toBeChecked();
  expect(watch).toHaveAccessibleDescription(/started after sharing this version/);
  expect(watch).toHaveAccessibleDescription(/every 5 seconds/);
  await user.click(watch);
  const follow = screen.getByRole('checkbox', { name: 'Keep future edits in sync' });
  expect(follow).toBeChecked();
  await user.click(follow);
  await user.click(screen.getByRole('button', { name: 'Share this version' }));
  const row = await screen.findByRole('group', { name: fixture.name });
  expect(row).toHaveTextContent('Progress on');
  expect(progress).toHaveTextContent('simulated');
  expect(screen.queryByRole('button', { name: 'Review changes' })).toBeNull();
  await user.click(screen.getByRole('button', { name: 'Pause sharing' }));
  expect(row).toHaveTextContent('Progress paused');
  expect(progress).toHaveTextContent('Resume sharing');
  await user.click(screen.getByRole('button', { name: 'Resume sharing' }));
  expect(row).toHaveTextContent('Progress on');
  await backend.saveWorkflow({ ...sample(), name: 'Edited locally' });
  await user.click(screen.getByRole('button', { name: 'Sync now' }));
  // Sync computes the new fingerprint asynchronously after the click.
  await within(row).findByText(/Sharing suspended/);
  expect(progress).toHaveTextContent('Run progress is off');
});

it('flags stale browser progress and clears the warning after a successful sync', async () => {
  const backend = await pairedWorkspace();
  await backend.workspaceAction({
    type: 'share',
    selection: {
      workflowId: 'flow',
      fingerprint: (await backend.workspacePreview('flow')).fingerprint,
      canWatch: true,
      canEdit: false,
      canCheck: false,
    },
  });
  const view = {
    ...(await backend.workspaceAction({ type: 'sync' })),
    endpoint: 'https://workspace.example.test',
  };
  const action = vi.spyOn(backend, 'workspaceAction').mockResolvedValue({
    ...view,
    workspace: { ...view.workspace, lastSync: Date.now() - 60_000 },
  });
  const user = userEvent.setup();
  render(<ConnectedWorkspace />);
  const progress = await screen.findByRole('status', { name: 'Run progress' });
  const connection = screen.getByRole('status', { name: 'Workspace connection' });
  const row = screen.getByRole('group', { name: fixture.name });
  expect(connection).toHaveTextContent('Sync delayed');
  expect(row).toHaveTextContent('Progress delayed');
  expect(progress).toHaveTextContent('older run status');
  // An unchanged computer does not need to send anything for minutes.
  const quiet = {
    ...view,
    upToDateAt: Date.now() - 1_000,
    workspace: { ...view.workspace, lastSync: Date.now() - 500_000 },
  };
  action.mockResolvedValue(quiet);
  await user.click(screen.getByRole('button', { name: 'Sync now' }));
  expect(connection).toHaveTextContent('Connected');
  expect(row).toHaveTextContent('Progress on');
  action.mockResolvedValue({ ...quiet, upToDateAt: Date.now() - 60_000 });
  await user.click(screen.getByRole('button', { name: 'Sync now' }));
  expect(connection).toHaveTextContent('Sync delayed');
  action.mockResolvedValue(view);
  await user.click(screen.getByRole('button', { name: 'Sync now' }));
  expect(connection).toHaveTextContent('Connected');
  expect(row).toHaveTextContent('Progress on');
  expect(progress).toHaveTextContent('about every 5 seconds');
});

it('waits for Reconnect after the credential prompt was closed', async () => {
  const backend = await pairedWorkspace();
  const act = backend.workspaceAction.bind(backend);
  const view = {
    ...(await act({ type: 'status' })),
    endpoint: 'https://workspace.example.test',
  };
  let current: typeof view = {
    ...view,
    connected: false,
    credentialsDeclined: true,
    issue: 'Your OS credential store stayed locked because its prompt was closed.',
  };
  const action = vi.spyOn(backend, 'workspaceAction').mockImplementation((request) => {
    if (request.type === 'resume') current = view;
    return Promise.resolve(current);
  });
  const user = userEvent.setup();
  render(<ConnectedWorkspace />);
  const progress = await screen.findByRole('status', { name: 'Run progress' });
  expect(progress).toHaveTextContent('Choose Reconnect');
  expect(progress).not.toHaveTextContent('Reconnecting automatically');
  expect(screen.getByText(/its prompt was closed/)).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Reconnect' }));
  expect(action).toHaveBeenCalledWith({ type: 'resume' });
  expect(action).not.toHaveBeenCalledWith(expect.objectContaining({ unlock: true }));
  expect(screen.queryByRole('button', { name: 'Reconnect' })).not.toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Sync now' }));
  expect(action).toHaveBeenCalledWith({ type: 'sync', unlock: true });
});

it('only offers review for a changed online version of the same shared draft', async () => {
  const backend = await pairedWorkspace();
  await backend.workspaceAction({
    type: 'configure',
    automatic: {
      scope: { workflows: true, runs: true, schedules: false, preferences: false },
      only: ['flow'],
    },
  });
  const view = await backend.workspaceAction({ type: 'sync' });
  const first = view.workspace.drafts[0]!;
  const other = { ...first, id: 'another-computer', revision: 3 };
  view.workspace.drafts.push(other);
  const action = vi.spyOn(backend, 'workspaceAction').mockResolvedValue(view);
  const user = userEvent.setup();
  render(
    <>
      <ConnectedWorkspace />
      <ConfirmHost />
    </>,
  );
  expect(await screen.findAllByRole('button', { name: 'View draft' })).toHaveLength(2);
  expect(screen.queryByRole('button', { name: 'Review changes' })).toBeNull();
  const changed = structuredClone(view);
  changed.workspace.drafts[0] = {
    ...first,
    revision: first.revision + 1,
    graph: { ...first.graph, name: 'Edited online' },
  };
  changed.workspace.links[0]!.conflict = true;
  action.mockResolvedValue(changed);
  await user.click(screen.getByRole('button', { name: 'Sync now' }));
  expect(screen.getAllByRole('button', { name: 'View draft' })).toHaveLength(1);
  await user.click(screen.getByRole('button', { name: 'Review changes' }));
  const dialog = await screen.findByRole('dialog', { name: 'Review online changes' });
  expect(within(dialog).getByText('Last shared from this computer')).toBeInTheDocument();
  expect(within(dialog).getByText('Online version 2')).toBeInTheDocument();
  expect(within(dialog).getByText('Workflow renamed')).toBeInTheDocument();
  expect(within(dialog).getByRole('button', { name: 'Accept changes' })).toBeEnabled();
  expect(
    within(dialog).getByRole('button', { name: 'Save separate local copy' }),
  ).toBeEnabled();
  expect(within(dialog).getByRole('button', { name: 'Reject changes' })).toBeEnabled();
  const advanced = structuredClone(changed);
  advanced.workspace.history = [advanced.workspace.drafts[0]!];
  advanced.workspace.drafts[0] = { ...first, revision: first.revision + 2 };
  await user.click(within(dialog).getByRole('button', { name: 'Reject changes' }));
  action
    .mockRejectedValueOnce(new Error('The online version changed. Compare it again.'))
    .mockResolvedValue(advanced);
  await user.click(
    within(await screen.findByRole('alertdialog')).getByRole('button', {
      name: 'Reject changes',
    }),
  );
  expect(action).toHaveBeenLastCalledWith({ type: 'sync' });
  expect(await within(dialog).findByText(/Reopen the comparison/)).toBeTruthy();
  expect(within(dialog).queryByRole('button', { name: 'Reject changes' })).toBeNull();
  expect(
    within(dialog).getByRole('button', { name: 'Save separate local copy' }),
  ).toBeDisabled();
  expect(
    within(dialog).queryByRole('button', { name: 'Restore this version' }),
  ).toBeNull();
});

it.each(['Accept changes', 'Reject changes', 'Delete online draft'])(
  'reviews a draft from Workflows using %s',
  async (choice) => {
    const backend = await pairedWorkspace();
    await backend.workspaceAction({
      type: 'configure',
      automatic: {
        scope: { workflows: true, runs: true, schedules: false, preferences: false },
        only: ['flow'],
      },
    });
    const view = await backend.workspaceAction({ type: 'sync' });
    const first = view.workspace.drafts[0]!;
    const link = view.workspace.links[0]!;
    const unlinked = choice === 'Delete online draft';
    const draft = {
      ...first,
      id: unlinked ? 'other-device' : first.id,
      revision: first.revision + 1,
      graph: { ...first.graph, name: 'Edited online' },
    };
    if (unlinked) view.workspace.drafts.push(draft);
    else {
      view.workspace.drafts[0] = draft;
      link.conflict = true;
    }
    localStorage.setItem('orchevia.mock-workspace.v1', JSON.stringify(view.workspace));
    const connected = __setMockBackendForTests();
    const action = vi.spyOn(connected, 'workspaceAction');
    const user = userEvent.setup();
    useAppStore.setState({ pendingOnlineDraft: draft.id });
    render(
      <>
        <ConnectedWorkspace />
        <ConfirmHost />
      </>,
    );
    const dialog = await screen.findByRole('dialog', {
      name: unlinked ? 'Online draft' : 'Review online changes',
    });
    if (unlinked) {
      expect(within(dialog).getByText(/No workflow on this computer/)).toBeVisible();
      expect(within(dialog).queryByRole('button', { name: 'Accept changes' })).toBeNull();
    } else {
      expect(
        within(dialog).queryByRole('button', { name: 'Delete online draft' }),
      ).toBeNull();
    }
    const button = within(dialog).getByRole('button', { name: choice });
    await user.click(button);
    if (choice !== 'Accept changes') {
      const confirm = await screen.findByRole('alertdialog');
      await user.click(within(confirm).getByRole('button', { name: 'Cancel' }));
      expect(action).not.toHaveBeenCalledWith(
        expect.objectContaining({ type: unlinked ? 'deleteDraft' : 'rejectVersion' }),
      );
      await user.click(button);
      await user.click(
        within(await screen.findByRole('alertdialog')).getByRole('button', {
          name: choice,
        }),
      );
    }
    expect(
      await screen.findByText(
        /Updated the current workflow|Rejected the changes|Deleted the online draft/,
      ),
    ).toBeVisible();
    const saved = (await connected.workspaceAction({ type: 'status' })).workspace;
    expect(saved.links[0]?.conflict).toBe(false);
    expect(saved.drafts).toHaveLength(1);
    expect(saved.drafts[0]?.revision).toBe(
      unlinked ? 1 : choice === 'Accept changes' ? 2 : 3,
    );
    expect(saved.drafts[0]?.graph.name).toBe(
      choice === 'Accept changes' ? draft.graph.name : first.graph.name,
    );
    const local = (await connected.listWorkflows()).find((w) => w.id === 'flow');
    expect(local?.name).toBe(
      choice === 'Accept changes' ? draft.graph.name : first.graph.name,
    );
    expect(local?.definition.nodes).toEqual(sample().nodes);
    if (choice === 'Reject changes') expect(saved.history?.[0]).toEqual(draft);
  },
);

it('shares only the explicitly previewed version and saves a separate copy', async () => {
  const backend = __setMockBackendForTests();
  await backend.saveWorkflow(sample());
  const initialCount = (await backend.listWorkflows()).length;
  const original = await backend.workspacePreview('flow');
  expect(original.graph).toEqual(fixture);
  expect(original.eligible).toBe(true);
  await useAppStore.getState().refreshWorkflows();
  const user = userEvent.setup();
  render(
    <>
      <ConnectedWorkspace />
      <ConfirmHost />
    </>,
  );
  const click = async (name: string): Promise<void> => {
    await user.click(await screen.findByRole('button', { name }));
  };
  await click('Connect this computer');
  await click('Simulate entering code');
  expect(await screen.findByRole('radio', { name: 'Sync everything' })).toBeChecked();
  await user.click(screen.getByRole('radio', { name: 'Custom' }));
  for (const box of screen.getAllByRole('checkbox').slice(0, 4)) await user.click(box);
  await click('Confirm pairing');
  await user.selectOptions(await screen.findByLabelText('Workflow to share'), 'flow');
  await click('Preview sharing');
  const send = await screen.findByRole('button', { name: 'Share this version' });
  expect(send).toBeDisabled();
  await user.click(screen.getByLabelText(/Allow fixed-choice/));
  await user.click(send);
  expect(await screen.findByRole('group', { name: fixture.name })).toHaveTextContent(
    'Progress off',
  );
  expect(screen.queryByRole('button', { name: 'Review changes' })).toBeNull();
  // The sync that follows must not take the answer away.
  expect(screen.getByText('Permissions saved on this computer.')).toBeInTheDocument();
  await click('View draft');
  expect(await screen.findByRole('dialog', { name: 'Online draft' })).toBeInTheDocument();
  expect(screen.queryByText('Last shared from this computer')).toBeNull();
  await click('Save separate local copy');
  expect(await screen.findByText(/Saved a separate copy/)).toBeInTheDocument();
  expect(await backend.listWorkflows()).toHaveLength(initialCount + 1);
  expect((await backend.getWorkflow('flow'))?.definition).toEqual(sample());
  await click('Pause sharing');
  const paused = (await backend.workspaceAction({ type: 'status' })).workspace.links;
  expect(paused).toMatchObject([
    { suspended: true, pending: false, grant: { canCheck: false, revision: 1 } },
  ]);
  await click('Resume sharing');
  await click('Preview sharing');
  await user.click(await screen.findByLabelText(/Allow fixed-choice/));
  await click('Share this version');
  const renewed = (await backend.workspaceAction({ type: 'sync' })).workspace;
  expect(renewed.drafts).toMatchObject([{ id: paused[0]?.grant.id, revision: 2 }]);
  await click('Disconnect');
  await user.click(
    within(await screen.findByRole('alertdialog')).getByRole('button', {
      name: 'Disconnect',
    }),
  );
  expect(
    await screen.findByRole('button', { name: 'Connect this computer' }),
  ).toBeEnabled();
  expect(await backend.listWorkflows()).toHaveLength(initialCount + 1);
});
it('requires a local confirmation, a current preview and at least one grant', async () => {
  const backend = __setMockBackendForTests();
  await backend.saveWorkflow(sample());
  const { fingerprint } = await backend.workspacePreview('flow');
  const selection = {
    workflowId: 'flow',
    fingerprint,
    canEdit: true,
    canWatch: false,
    canCheck: false,
  };
  await expect(backend.workspaceAction({ type: 'share', selection })).rejects.toThrow(
    'Connect',
  );
  await backend.workspaceAction({ type: 'start', name: 'My PC' });
  await expect(
    backend.workspaceAction({
      type: 'confirm',
      browserId: '12345678abcdef90',
      account: 'wrong',
    }),
  ).rejects.toThrow('code');
  const { claim } = await backend.workspaceAction({ type: 'sync' });
  await backend.workspaceAction({
    type: 'confirm',
    browserId: '12345678abcdef90',
    account: claim ?? '',
  });
  await expect(
    backend.workspaceAction({
      type: 'share',
      selection: { ...selection, canEdit: false },
    }),
  ).rejects.toThrow('permission');
  await backend.saveWorkflow({ ...sample(), name: 'Changed' });
  await expect(backend.workspaceAction({ type: 'share', selection })).rejects.toThrow(
    'changed',
  );
});
it('omits local files, profile data and prompt text from the shared outline', async () => {
  const backend = __setMockBackendForTests();
  const w = sample();
  w.nodes.push({
    id: 'private',
    type: 'agent',
    config: {
      agentProfileId: 'never-send',
      prompt: 'never-send',
      workingDir: 'never-send',
    },
    position: { x: 2, y: 1 },
  });
  await backend.saveWorkflow(w);
  const result = await backend.workspacePreview('flow');
  expect(result.eligible).toBe(false);
  expect(JSON.stringify(result)).not.toContain('never-send');
});
it('disarms queued checks on resume and allows progress alone for unsupported outlines', async () => {
  const backend = __setMockBackendForTests();
  const workflow = { ...sample(), name: 'risk-assessment-report' };
  await backend.saveWorkflow(workflow);
  await backend.workspaceAction({ type: 'start', name: 'Monitor' });
  const { claim } = await backend.workspaceAction({ type: 'sync' });
  await backend.workspaceAction({
    type: 'confirm',
    browserId: '12345678abcdef90',
    account: claim ?? '',
  });
  await backend.workspaceAction({ type: 'pause' });
  const { fingerprint } = await backend.workspacePreview('flow');
  const selection = {
    workflowId: 'flow',
    fingerprint,
    canCheck: true,
    canEdit: false,
    canWatch: false,
  };
  await backend.workspaceAction({ type: 'share', selection });
  await backend.workspaceAction({ type: 'resume' });
  const { workspace } = await backend.workspaceAction({ type: 'sync' });
  expect(workspace.drafts).toEqual([]);
  expect(workspace.links).toEqual([]);
  const first = workflow.nodes[0];
  if (!first) throw new Error('Missing start');
  first.label = 'x'.repeat(81);
  await backend.saveWorkflow(workflow);
  const p = await backend.workspacePreview('flow');
  expect(p).toMatchObject({
    outlineAvailable: false,
    eligible: false,
    graph: { name: workflow.name, steps: [] },
  });
  const next = {
    ...selection,
    canCheck: false,
    canEdit: true,
    fingerprint: p.fingerprint,
  };
  await expect(
    backend.workspaceAction({ type: 'share', selection: next }),
  ).rejects.toThrow('progress');
  await backend.workspaceAction({
    type: 'share',
    selection: { ...next, canWatch: true, canEdit: false },
  });
  const result = await backend.workspaceAction({ type: 'sync' });
  expect(result.workspace.drafts).toEqual([]);
  expect(result.workspace.links[0]?.grant.canWatch).toBe(true);
});

it('keeps selected outlines up to date and honors an explicit opt-out', async () => {
  const backend = await pairedWorkspace();
  await backend.workspaceAction({
    type: 'configure',
    automatic: {
      scope: { workflows: true, runs: true, schedules: false, preferences: false },
      only: ['flow'],
    },
  });
  const first = await backend.workspaceAction({ type: 'sync' });
  const id = first.workspace.links[0]?.grant.id;
  expect(first.workspace.drafts[0]).toMatchObject({ id, revision: 1 });
  await backend.saveWorkflow({ ...sample(), name: 'After edit' });
  const second = await backend.workspaceAction({ type: 'sync' });
  expect(second.workspace.drafts[0]).toMatchObject({
    id,
    revision: 2,
    graph: { name: 'After edit' },
  });
  expect(second.workspace.links[0]?.grant.canCheck).toBe(false);
  await backend.workspaceAction({ type: 'unshare', workflowId: 'flow' });
  expect((await backend.workspaceAction({ type: 'sync' })).workspace.links).toHaveLength(
    0,
  );
  await backend.workspaceAction({ type: 'follow', workflowId: 'flow' });
  const resumed = await backend.workspaceAction({ type: 'sync' });
  expect(resumed.workspace.drafts).toHaveLength(1);
  expect(resumed.workspace.drafts[0]).toMatchObject({ id, revision: 3 });
});

it('offers an older pairing automatic permissions on Home without a trip to Settings', async () => {
  const backend = await pairedWorkspace();
  await useAppStore.getState().refreshWorkflows();
  const act = backend.workspaceAction.bind(backend);
  const view = await act({ type: 'status' });
  useAppStore.setState({
    view: 'home',
    workspaceSummary: {
      legacyDevice: view.workspace.deviceId,
      account: view.workspace.account,
      status: 'Connected',
      connected: true,
      lastSync: null,
    },
  });
  vi.spyOn(backend, 'workspaceAction').mockImplementation(async (request) => ({
    ...(await act(request)),
    endpoint: 'https://workspace.example.test',
  }));
  const user = userEvent.setup();
  render(<WorkspaceShortcut home />);
  await user.click(screen.getByRole('button', { name: 'Set up automatic sync' }));
  expect(screen.getByRole('radio', { name: 'Sync everything' })).toBeChecked();
  await user.click(screen.getByRole('button', { name: 'Keep in sync' }));
  await vi.waitFor(() =>
    expect(useAppStore.getState().workspaceSummary?.legacyDevice).toBeUndefined(),
  );
  expect((await act({ type: 'status' })).workspace.automatic?.scope.runs).toBe(true);
  expect(useAppStore.getState().view).toBe('home');
});
it('says the state of the connection in the language of the reader', async () => {
  await setLanguage('de');
  setWordsForTests('de', {
    Connected: 'Verbunden',
    Home: 'Start',
    'Account & sync · {0} · {1}': 'Konto · {0} · {1}',
  });
  // The name of the computer is of the person, also when it is a word of the app.
  vi.spyOn(backends, 'pairedBrowser').mockReturnValue({
    status: () => 'Connected',
    subscribe: () => () => undefined,
    email: 'owner@example.test',
    device: 'Home',
    scope: 'test',
    devices: vi.fn(),
    invoke: vi.fn(),
    recover: vi.fn(),
    dismiss: vi.fn(),
  });
  try {
    render(<WorkspaceShortcut />);
    const entry = screen.getByRole('button', { name: 'Konto · Home · Verbunden' });
    expect(entry).toHaveTextContent('Verbunden · Home');
  } finally {
    setWordsForTests('de', null);
    await setLanguage('en');
  }
});
it('keeps the account apart from the state of the connection', async () => {
  await pairedWorkspace();
  render(<WorkspaceShortcut />);
  const account = await screen.findByText(/@/);
  // A line of its own, shortened when it is long.
  expect(account).toHaveClass('nav-device');
  expect(account.previousElementSibling).toHaveTextContent(/^\S.*\S$/);
});
it('closes the sheet of a phone itself, and then opens the account', async () => {
  const backend = await pairedWorkspace();
  const act = backend.workspaceAction.bind(backend);
  vi.spyOn(backend, 'workspaceAction').mockImplementation(async (request) => ({
    ...(await act(request)),
    endpoint: 'https://workspace.example.test',
  }));
  useAppStore.setState({ view: 'home' });
  const order: string[] = [];
  const user = userEvent.setup();
  const local = render(
    <WorkspaceShortcut onOpen={() => order.push(useAppStore.getState().view)} />,
  );
  await user.click(await screen.findByRole('button'));
  expect(order).toEqual(['home']);
  expect(useAppStore.getState().view).toBe('settings');
  local.unmount();
  vi.spyOn(backends, 'pairedBrowser').mockReturnValue({
    status: () => 'Connected',
    subscribe: () => () => undefined,
    email: 'owner@example.test',
    device: 'Home',
    scope: 'test',
    devices: () => order.push('devices'),
    invoke: vi.fn(),
    recover: vi.fn(),
    dismiss: vi.fn(),
  });
  render(<WorkspaceShortcut onOpen={() => order.push('closed')} />);
  await user.click(screen.getByRole('button'));
  expect(order).toEqual(['home', 'closed', 'devices']);
});
it('replaces a followed override when the workflow returns to automatic sync', async () => {
  const backend = await pairedWorkspace();
  await backend.workspaceAction({
    type: 'configure',
    automatic: {
      scope: { workflows: false, runs: true, schedules: false, preferences: false },
      only: null,
    },
  });
  const { fingerprint } = await backend.workspacePreview('flow');
  await backend.workspaceAction({
    type: 'share',
    follow: true,
    selection: {
      workflowId: 'flow',
      fingerprint,
      canEdit: true,
      canWatch: true,
      canCheck: false,
    },
  });
  await backend.workspaceAction({ type: 'follow', workflowId: 'flow' });
  const { workspace } = await backend.workspaceAction({ type: 'sync' });
  expect(workspace.followed).toEqual({});
  expect(workspace.links[0]?.grant).toMatchObject({ canEdit: false, canWatch: true });
});

it('follows only the new permissions chosen for one workflow across edits and restarts', async () => {
  const backend = await pairedWorkspace();
  const p = await backend.workspacePreview('flow');
  await backend.workspaceAction({
    type: 'share',
    follow: true,
    selection: {
      workflowId: 'flow',
      fingerprint: p.fingerprint,
      canWatch: true,
      canEdit: false,
      canCheck: false,
    },
  });
  await backend.saveWorkflow({ ...sample(), name: 'Changed name' });
  const next = await backend.workspaceAction({ type: 'sync' });
  expect(next.workspace.links[0]).toMatchObject({
    suspended: false,
    grant: { canEdit: false, canWatch: true, canCheck: false },
    graph: { name: 'Changed name', steps: [] },
  });
  expect(next.workspace.drafts).toHaveLength(0);
  expect(
    (await __setMockBackendForTests().workspaceAction({ type: 'status' })).connected,
  ).toBe(true);
  await backend.workspaceAction({ type: 'pause' });
  expect(
    (await __setMockBackendForTests().workspaceAction({ type: 'status' })).connected,
  ).toBe(false);
});

it('keeps selected web starts and reports after reopening without enabling management', async () => {
  const backend = __setMockBackendForTests();
  const w = await backend.saveWorkflow(sample());
  await backend.saveWorkflow({ ...sample(), id: 'unselected', name: 'Another workflow' });
  await backend.workspaceAction({ type: 'start', name: 'Desktop' });
  const pending = await backend.workspaceAction({ type: 'sync' });
  const request = {
    type: 'confirm' as const,
    account: pending.claim ?? '',
    browserId: pending.verification ?? '',
    starts: [{ workflowId: w.id, updatedAt: w.updatedAt }],
    reports: true,
    automatic: {
      scope: { workflows: true, runs: true, schedules: true, preferences: false },
      only: null,
    },
  };
  await expect(
    backend.workspaceAction({ ...request, browserId: 'wrong' }),
  ).rejects.toThrow('pairing');
  await backend.workspaceAction(request);
  await backend.workspaceAction({ type: 'sync' });
  await backend.workspaceAction({ type: 'pause' });
  await backend.workspaceAction({ type: 'resume' });
  const restored = __setMockBackendForTests();
  const status = await restored.workspaceAction({ type: 'status' });
  expect(Object.keys(status.workspace.starts ?? {})).toEqual(['flow']);
  expect(status.workspace.reports).toBe(true);
  expect(status.controlUntil).toBeFalsy();
  expect(status).not.toHaveProperty('reportKey');
  const changed = sample();
  changed.nodes[1]!.label = 'Renamed';
  await restored.saveWorkflow(changed);
  const renamed = await restored.workspaceAction({ type: 'sync' });
  expect(renamed.workspace.starts).toHaveProperty('flow');
  expect(
    renamed.workspace.links.find((l) => l.localId === 'flow')?.graph.steps[1]?.label,
  ).toBe('Renamed');
  await restored.workspaceAction({
    type: 'reports',
    device: status.workspace.deviceId,
    enabled: false,
  });
  const off = await restored.workspaceAction({
    type: 'startAccess',
    device: status.workspace.deviceId,
    choice: request.starts[0]!,
    enabled: false,
  });
  expect(off.workspace.starts).toEqual({});
  expect(off.workspace.reportSalt).toBeNull();
});

it('separates new browser admission from current access and report sharing', async () => {
  const backend = await pairedWorkspace();
  const view = await backend.workspaceAction({ type: 'status' });
  view.workspace.accountAccess = 'epoch';
  view.workspace.reports = true;
  view.members = {
    accepting: true,
    browsers: [
      {
        id: 'phone1234567890',
        paired: false,
        kind: 'mobile',
        created: Date.now(),
        level: 'full',
        code: '0123456789abcdef',
      },
    ],
  };
  const action = vi.spyOn(backend, 'workspaceAction').mockImplementation((change) => {
    if (change.type === 'acceptBrowsers' && view.members)
      view.members.accepting = change.enabled;
    return Promise.resolve({ ...view });
  });
  render(<ConnectedWorkspace />);
  expect(await screen.findByRole('heading', { name: 'Browser access' })).toBeVisible();
  expect(screen.getByText('Approved browsers (1)')).toBeVisible();
  expect(screen.getByText('Phone or tablet')).toBeVisible();
  expect(screen.getByText('phone1234567')).toBeVisible();
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Pause new browsers' }));
  expect(action).toHaveBeenCalledWith({
    type: 'acceptBrowsers',
    grant: 'epoch',
    enabled: false,
  });
  expect(await screen.findByRole('button', { name: 'Allow new browsers' })).toBeVisible();
  expect(screen.getByRole('button', { name: /^Revoke browser/ })).toBeVisible();
  expect(screen.getByText('Encrypted reports · On')).toBeVisible();
  expect(screen.getByRole('button', { name: 'Change sync permissions' })).toBeVisible();
});

it('keeps reports independent and restores limited choices without rearming temporary actions', async () => {
  const backend = await pairedWorkspace();
  const view = await backend.workspaceAction({ type: 'status' });
  const { workspace } = view;
  workspace.inputAccess = 'previous';
  workspace.workspaceAccess = 'legacy';
  workspace.reports = true;
  workspace.starts = { flow: ['outline', 'hash'] };
  const original = backend.workspaceAction.bind(backend);
  vi.spyOn(backend, 'workspaceAction').mockImplementation(async (action) => {
    if (action.type === 'browserAccess' && action.full && !action.enabled)
      workspace.workspaceAccess = null;
    if (
      action.type === 'status' ||
      action.type === 'sync' ||
      action.type === 'browserAccess'
    )
      return { ...view, controlsAvailable: true, accountBrowsers: true };
    return original(action);
  });
  render(
    <>
      <ConnectedWorkspace />
      <ConfirmHost />
    </>,
  );
  const user = userEvent.setup();
  const revoke = await screen.findByRole('button', { name: 'Revoke full workspace' });
  expect(screen.getByText('Encrypted reports · On')).toBeVisible();
  expect(screen.queryByText(/Remote controls ·/)).toBeNull();
  expect(screen.queryByText(/Temporary actions ·/)).toBeNull();
  expect(screen.queryByText(/Run inputs and options ·/)).toBeNull();
  await user.click(screen.getByRole('button', { name: 'Include other browsers' }));
  expect(await screen.findByText(/discards its queued edits/)).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Cancel' }));
  await user.click(revoke);
  await user.click(await screen.findByRole('button', { name: 'Revoke access' }));
  expect(await screen.findByText('Run inputs and options · On')).toBeVisible();
  expect(screen.getByText(/Remote controls ·/)).toHaveTextContent('1 allowed');
  expect(screen.getByText('Temporary actions · Off')).toBeInTheDocument();
  expect(screen.getByText('Encrypted reports · On')).toBeVisible();
});
it('gives a paired phone what the person chose while pairing', async () => {
  const backend = __setMockBackendForTests();
  const act = backend.workspaceAction.bind(backend);
  const actions = vi
    .spyOn(backend, 'workspaceAction')
    .mockImplementation(async (request) => {
      // A real sync takes a moment. A routine look at the status falls into it.
      if (request.type === 'sync' || request.type === 'confirm')
        await new Promise((resolve) => setTimeout(resolve, 60));
      return act(request);
    });
  useAppStore.setState({ view: 'settings' });
  const user = userEvent.setup();
  render(
    <>
      <WorkspaceShortcut />
      <ConnectedWorkspace />
      <ConfirmHost />
    </>,
  );
  await user.click(await screen.findByRole('button', { name: 'Connect this computer' }));
  await user.click(await screen.findByRole('button', { name: 'Simulate entering code' }));
  const confirm = await screen.findByRole('button', { name: 'Confirm pairing' });
  expect(confirm).toBeDisabled();
  await user.click(screen.getByRole('radio', { name: /Run and approve/ }));
  expect(screen.getByText(/The paired browser gets “Run and approve” now/)).toBeVisible();
  // More than progress needs every category, so the answer no longer counts.
  await user.click(screen.getByRole('radio', { name: 'Custom' }));
  await user.click(screen.getByRole('checkbox', { name: 'Theme and sidebar layout' }));
  expect(screen.getByRole('radio', { name: /Run and approve/ })).toBeDisabled();
  expect(screen.getByRole('radio', { name: /Follow progress/ })).toBeChecked();
  await user.click(screen.getByRole('radio', { name: 'Sync everything' }));
  await user.click(confirm);
  await screen.findByText(/Full workspace · On/);
  const granted = actions.mock.calls.flatMap(([a]) =>
    a.type === 'browserAccess' ? [a] : [],
  );
  expect(granted).toMatchObject([{ full: true, enabled: true, level: 'operate' }]);
  // Hidden choices for limited sharing are not sent along.
  const paired = actions.mock.calls.find(([a]) => a.type === 'confirm');
  expect(paired?.[0]).toMatchObject({ starts: [], reports: false });
});
