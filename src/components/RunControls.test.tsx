import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { StartRunDialog, UsageContinueDialog, UsageLimitsDialog } from './RunControls';
import { __setMockBackendForTests } from '../lib/backend';
import { createEmptyWorkflow } from '../lib/workflow';
import { createDefaultProfile } from '../lib/agents';
import { useAppStore } from '../store';
import { ConfirmHost } from './ConfirmDialog';
import { CHANGED_MEANWHILE } from '../lib/save-step';
import { setUiMode } from '../lib/ui-mode';

it('keeps the full workflow name in the title when switching run modes with no inputs', async () => {
  const name = 'Review ' + 'a very long workflow name '.repeat(8).trim();
  render(
    <StartRunDialog
      workflow={createEmptyWorkflow(name)}
      initialMode="live"
      onStart={vi.fn()}
      onClose={vi.fn()}
    />,
  );
  const dialog = await screen.findByRole('dialog', { name: 'Start run · ' + name });
  const heading = screen.getByRole('heading', { name: 'Start run · ' + name });
  expect(screen.getByTitle(name)).toBeVisible();
  expect(heading).not.toHaveAccessibleDescription();
  fireEvent.click(screen.getByRole('button', { name: /^Dry run/ }));
  expect(dialog).toHaveAccessibleName('Dry run · ' + name);
  expect(screen.getByRole('heading', { name: 'Dry run · ' + name })).toBeVisible();
});

it('submits dry-run fixtures and declared inputs without spend or attempt controls', async () => {
  const workflow = createEmptyWorkflow('Fixture test');
  workflow.inputs = [{ name: 'item', required: true, default: 'example' }];
  workflow.nodes.splice(1, 0, {
    id: 'a',
    type: 'command',
    position: { x: 0, y: 0 },
    config: { executable: 'forbidden' },
  });
  const start = vi.fn().mockResolvedValue(undefined);
  render(
    <StartRunDialog
      workflow={workflow}
      initialMode="dry"
      onStart={start}
      onClose={() => undefined}
    />,
  );
  fireEvent.change(screen.getByLabelText('Results of the steps (JSON)'), {
    target: { value: '{"a":[{"status":"succeeded","stdout":"done"}]}' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Start dry run' }));
  await waitFor(() =>
    expect(start).toHaveBeenCalledWith(
      { item: 'example' },
      { dryRun: true, fixtures: { a: [{ status: 'succeeded', stdout: 'done' }] } },
    ),
  );
  expect(screen.queryByLabelText('AI attempts, at most')).not.toBeInTheDocument();
  expect(screen.queryByLabelText(/Spend limit USD/)).not.toBeInTheDocument();
});

it('rejects malformed fixture JSON before submission', async () => {
  const start = vi.fn();
  render(
    <StartRunDialog
      workflow={createEmptyWorkflow('Bad')}
      initialMode="dry"
      onStart={start}
      onClose={() => undefined}
    />,
  );
  fireEvent.change(screen.getByLabelText('Results of the steps (JSON)'), {
    target: { value: '[]' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Start dry run' }));
  await waitFor(() =>
    expect(screen.getByText(/must be one JSON object/)).toBeInTheDocument(),
  );
  expect(start).not.toHaveBeenCalled();
});

it('asks again when an older computer drops a setting while the window is open', async () => {
  const { defaults: _none, ...workflow } = createEmptyWorkflow('Letters');
  const start = vi.fn().mockResolvedValue(undefined);
  const dialog = (language?: string): React.JSX.Element => (
    <StartRunDialog
      workflow={
        language === undefined ? workflow : { ...workflow, defaults: { language } }
      }
      onStart={start}
      onClose={() => undefined}
    />
  );
  const { rerender } = render(dialog('nl'));
  rerender(dialog());
  fireEvent.click(screen.getByRole('button', { name: 'Start run' }));
  expect(
    await screen.findByText(/^The workflow changed in the meantime\./),
  ).toBeVisible();
  expect(start).not.toHaveBeenCalled();
  // They saw it now.
  fireEvent.click(screen.getByRole('button', { name: 'Start run' }));
  await waitFor(() => expect(start).toHaveBeenCalledOnce());
});

it('tells only once that an older computer dropped a setting', async () => {
  const { defaults: _none, ...workflow } = createEmptyWorkflow('Letters');
  const start = vi.fn().mockRejectedValueOnce(new Error(CHANGED_MEANWHILE));
  const dialog = (language?: string): React.JSX.Element => (
    <StartRunDialog
      workflow={
        language === undefined ? workflow : { ...workflow, defaults: { language } }
      }
      onStart={start}
      onClose={() => undefined}
    />
  );
  const { rerender } = render(dialog('nl'));
  // The page saves first, and refuses because of what came back.
  fireEvent.click(screen.getByRole('button', { name: 'Start run' }));
  expect(await screen.findByText(CHANGED_MEANWHILE)).toBeVisible();
  rerender(dialog());
  start.mockResolvedValue(undefined);
  fireEvent.click(screen.getByRole('button', { name: 'Start run' }));
  await waitFor(() => expect(start).toHaveBeenCalledTimes(2));
});

it('begins with the questions in the simple view', async () => {
  setUiMode('simple');
  const workflow = createEmptyWorkflow('Letters');
  workflow.inputs = [{ name: 'guest', required: true }];
  const dialog = (
    more: Partial<Parameters<typeof StartRunDialog>[0]>,
  ): React.JSX.Element => (
    <StartRunDialog
      workflow={workflow}
      onStart={vi.fn()}
      onClose={() => undefined}
      {...more}
    />
  );
  const { unmount } = render(dialog({}));
  await screen.findByRole('dialog');
  // A dry run is for developers: it waits with the other things few people need.
  const ways = screen.getByText('More ways to run').closest('details');
  expect(ways).not.toHaveAttribute('open');
  expect(ways).toContainElement(screen.getByText('Dry run'));
  const more = screen.getByText('Memory and limits (optional)').closest('details');
  expect(more).not.toHaveAttribute('open');
  expect(more).toContainElement(screen.getByLabelText('Memory (optional)'));
  expect(more).toContainElement(screen.getByLabelText('AI attempts, at most'));
  unmount();
  // What is in use stays in view, and who asks for a dry run gets it.
  const kept = { ...workflow, defaults: { memory: 'Guests' } };
  const second = render(dialog({ workflow: kept }));
  await screen.findByRole('dialog');
  expect(screen.getByLabelText('Memory (optional)').closest('details')).toHaveAttribute(
    'open',
  );
  second.unmount();
  render(dialog({ initialMode: 'dry' }));
  await screen.findByRole('dialog');
  expect(screen.getByRole('button', { name: /^Dry run/ })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  // Another window changes the view: what was chosen stays chosen.
  act(() => setUiMode('advanced'));
  act(() => setUiMode('simple'));
  expect(screen.getByRole('button', { name: /^Dry run/ })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  act(() => setUiMode('advanced'));
});

it('counts the answers that are missing before it says Ready', async () => {
  __setMockBackendForTests();
  const workflow = createEmptyWorkflow('Letters');
  workflow.inputs = [
    { name: 'guest', label: 'Guest', required: true },
    { name: 'day', label: 'Day', required: true },
    { name: 'note', label: 'Note' },
  ];
  render(<StartRunDialog workflow={workflow} onStart={vi.fn()} onClose={vi.fn()} />);
  const field = (name: RegExp): HTMLElement => screen.getByRole('textbox', { name });
  expect(await screen.findByText('2 answers are missing')).toBeVisible();
  fireEvent.change(field(/^Guest/), { target: { value: 'Noor' } });
  expect(screen.getByText('1 answer is missing')).toBeVisible();
  expect(screen.queryByText('Ready')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Go to the answer' }));
  expect(field(/^Day/)).toHaveFocus();
  fireEvent.change(field(/^Day/), { target: { value: 'Monday' } });
  expect(await screen.findByText('Ready')).toBeVisible();
});

it('keeps a dry run when another window turns on the simple view', async () => {
  const start = vi.fn().mockResolvedValue(undefined);
  render(
    <StartRunDialog
      workflow={createEmptyWorkflow('Letters')}
      onStart={start}
      onClose={() => undefined}
    />,
  );
  await screen.findByRole('dialog');
  fireEvent.click(screen.getByRole('button', { name: /^Dry run/ }));
  act(() => setUiMode('simple'));
  fireEvent.click(screen.getByRole('button', { name: 'Start dry run' }));
  await waitFor(() => expect(start).toHaveBeenCalled());
  expect(start.mock.calls[0]?.[1]).toMatchObject({ dryRun: true });
  act(() => setUiMode('advanced'));
});

it('requires declared inputs and reports the saved attempt budget as the default', async () => {
  const workflow = createEmptyWorkflow('Live limits');
  workflow.inputs = [{ name: 'ticket', required: true }];
  workflow.limits = { maxAgentAttempts: 7 };
  const start = vi.fn().mockResolvedValue(undefined);
  render(
    <StartRunDialog
      workflow={workflow}
      initialMode="live"
      onStart={start}
      onClose={() => undefined}
    />,
  );
  // Required input blocks the start.
  fireEvent.click(screen.getByRole('button', { name: 'Start run' }));
  await waitFor(() =>
    expect(screen.getByText('“ticket” needs an answer.')).toBeInTheDocument(),
  );
  expect(start).not.toHaveBeenCalled();
  // It goes to the empty field, and the message leaves with the first letter.
  await waitFor(() => expect(screen.getByLabelText('ticket (required)')).toHaveFocus());
  fireEvent.change(screen.getByLabelText('ticket (required)'), {
    target: { value: 'DEV-1' },
  });
  expect(screen.queryByText('“ticket” needs an answer.')).toBeNull();
  // The saved budget is visible as the inherited placeholder.
  expect(screen.getByLabelText('AI attempts, at most')).toHaveAttribute(
    'placeholder',
    'As saved: 7',
  );
  // Blank inherits: no override is sent.
  fireEvent.click(screen.getByRole('button', { name: 'Start run' }));
  await waitFor(() => expect(start).toHaveBeenCalledWith({ ticket: 'DEV-1' }, {}));
});

it('sends explicit limit overrides and can clear saved limits for one run', async () => {
  const workflow = createEmptyWorkflow('Override');
  workflow.limits = { maxAgentAttempts: 7, spendLimitUsd: 5 };
  const start = vi.fn().mockResolvedValue(undefined);
  render(
    <StartRunDialog
      workflow={workflow}
      initialMode="live"
      onStart={start}
      onClose={() => undefined}
    />,
  );
  fireEvent.change(screen.getByLabelText('AI attempts, at most'), {
    target: { value: '3' },
  });
  fireEvent.click(screen.getByText(/Leave out the saved limits/));
  fireEvent.click(screen.getByRole('button', { name: 'Start run' }));
  await waitFor(() =>
    expect(start).toHaveBeenCalledWith(
      {},
      { maxAgentAttempts: 3, ignoreSavedLimits: true },
    ),
  );
});

it('shows the most AI attempts a live run can make, with its limit', async () => {
  const profile = createDefaultProfile('claude');
  useAppStore.setState({ profiles: [profile], agentPermissionDefault: 'fullAccess' });
  const workflow = createEmptyWorkflow('Attempts');
  workflow.limits = { maxAgentAttempts: 5 };
  workflow.nodes.push({
    id: 'a',
    type: 'agent',
    position: { x: 0, y: 0 },
    config: { agentProfileId: profile.id, prompt: 'Work', maxVisits: 8 },
  });
  render(
    <StartRunDialog
      workflow={workflow}
      initialMode="live"
      onStart={vi.fn()}
      onClose={vi.fn()}
    />,
  );
  expect(await screen.findByText('Up to 8 AI attempts')).toBeInTheDocument();
  expect(screen.getByText(/pauses the run after 5/)).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('AI attempts, at most'), {
    target: { value: '3' },
  });
  expect(screen.getByText(/pauses the run after 3/)).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('AI attempts, at most'), {
    target: { value: '' },
  });
  fireEvent.click(screen.getByText(/Leave out the saved limits/));
  expect(screen.queryByText(/pauses the run after/)).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: /^Dry run/ }));
  expect(screen.queryByText('Up to 8 AI attempts')).toBeNull();
});

it('prevents duplicate starts while the first start is still busy', async () => {
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  const start = vi.fn().mockImplementation(() => pending);
  const close = vi.fn();
  render(
    <StartRunDialog
      workflow={createEmptyWorkflow('Duplicate')}
      initialMode="live"
      onStart={start}
      onClose={close}
    />,
  );
  const button = screen.getByRole('button', { name: 'Start run' });
  fireEvent.click(button);
  fireEvent.click(button);
  expect(button).toBeDisabled();
  // Start follows the setup check; the second click never queues another.
  await waitFor(() => expect(start).toHaveBeenCalledTimes(1));
  expect(button).toBeDisabled();
  release();
  await waitFor(() => expect(close).toHaveBeenCalled());
  expect(start).toHaveBeenCalledTimes(1);
});

it.each(['start', 'save', 'continue'] as const)(
  'keeps the %s dialog open when X or Escape is used during a pending mutation',
  async (action) => {
    const backend = __setMockBackendForTests();
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    const mutate = vi.fn().mockImplementation(() => pending);
    const close = vi.fn();
    const workflow = createEmptyWorkflow('Busy');
    if (action === 'start') {
      render(
        <StartRunDialog
          workflow={workflow}
          initialMode="live"
          onStart={mutate}
          onClose={close}
        />,
      );
    } else if (action === 'save') {
      render(<UsageLimitsDialog workflow={workflow} onSave={mutate} onClose={close} />);
    } else {
      vi.spyOn(backend, 'continueUsageRun').mockImplementation(mutate);
      render(
        <UsageContinueDialog
          runId="run-busy"
          pause={{ id: 1, consumedAttempts: 1, limitAttempts: 1 }}
          onContinued={() => Promise.resolve()}
          onClose={close}
        />,
      );
    }
    fireEvent.click(
      screen.getByRole('button', {
        name:
          action === 'start'
            ? 'Start run'
            : action === 'save'
              ? 'Save limits'
              : 'Continue run',
      }),
    );
    await waitFor(() => expect(mutate).toHaveBeenCalledTimes(1));
    const dismiss = screen.getByRole('button', { name: 'Close' });
    fireEvent.click(dismiss);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(close).not.toHaveBeenCalled();
    expect(dismiss).toBeDisabled();
    release();
    await waitFor(() => expect(close).toHaveBeenCalledTimes(1));
  },
);

it('rejects negative and non-numeric overrides without starting', async () => {
  const start = vi.fn();
  render(
    <StartRunDialog
      workflow={createEmptyWorkflow('Negative')}
      initialMode="live"
      onStart={start}
      onClose={() => undefined}
    />,
  );
  fireEvent.change(screen.getByLabelText('Helpers of the AI (advice to the AI)'), {
    target: { value: '-4' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Start run' }));
  await waitFor(() =>
    expect(
      screen.getByText('The number of helpers must be a whole number of at least 1.'),
    ).toBeInTheDocument(),
  );
  expect(start).not.toHaveBeenCalled();
});

it('rejects out-of-range overrides without starting', async () => {
  const start = vi.fn();
  render(
    <StartRunDialog
      workflow={createEmptyWorkflow('Range')}
      initialMode="live"
      onStart={start}
      onClose={() => undefined}
    />,
  );
  fireEvent.change(screen.getByLabelText('AI attempts, at most'), {
    target: { value: '0' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Start run' }));
  await waitFor(() =>
    expect(
      screen.getByText('Agent attempt limit must be a whole number of at least 1.'),
    ).toBeInTheDocument(),
  );
  expect(start).not.toHaveBeenCalled();
});

it('cancel closes the form without starting or saving overrides', () => {
  const start = vi.fn();
  const close = vi.fn();
  render(
    <StartRunDialog
      workflow={createEmptyWorkflow('Cancel')}
      initialMode="live"
      onStart={start}
      onClose={close}
    />,
  );
  fireEvent.change(screen.getByLabelText('AI attempts, at most'), {
    target: { value: '9' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(close).toHaveBeenCalled();
  expect(start).not.toHaveBeenCalled();
});

it('saves workflow limits and clears them when every field is empty', async () => {
  const workflow = createEmptyWorkflow('Saved limits');
  const save = vi.fn().mockResolvedValue(undefined);
  const { rerender } = render(
    <UsageLimitsDialog workflow={workflow} onClose={() => undefined} onSave={save} />,
  );
  fireEvent.change(screen.getByLabelText('AI attempts in one run, at most'), {
    target: { value: '12' },
  });
  fireEvent.change(screen.getByLabelText(/API value of one run/), {
    target: { value: '2.5' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Save limits' }));
  await waitFor(() =>
    expect(save).toHaveBeenCalledWith({ maxAgentAttempts: 12, spendLimitUsd: 2.5 }),
  );
  rerender(
    <UsageLimitsDialog
      workflow={{ ...workflow, limits: { maxAgentAttempts: 12 } }}
      onClose={() => undefined}
      onSave={save}
    />,
  );
  fireEvent.change(screen.getByLabelText('AI attempts in one run, at most'), {
    target: { value: '' },
  });
  fireEvent.change(screen.getByLabelText(/API value of one run/), {
    target: { value: '' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Save limits' }));
  await waitFor(() => expect(save).toHaveBeenCalledWith(undefined));
});

it('saves the feedback correction-round limit and refuses one out of range', async () => {
  const workflow = createEmptyWorkflow('Rounds');
  const save = vi.fn().mockResolvedValue(undefined);
  render(
    <UsageLimitsDialog workflow={workflow} onClose={() => undefined} onSave={save} />,
  );
  const rounds = screen.getByLabelText('Rounds of corrections in one run');
  fireEvent.change(rounds, { target: { value: '9' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save limits' }));
  expect(
    await screen.findByText(/Correction round limit must not exceed 5/),
  ).toBeInTheDocument();
  expect(save).not.toHaveBeenCalled();
  fireEvent.change(rounds, { target: { value: '3' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save limits' }));
  await waitFor(() => expect(save).toHaveBeenCalledWith({ maxCorrectionRounds: 3 }));
});

it('shows declared tools the profile lacks before a live run and adds them', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  const profile = {
    ...createDefaultProfile('claude'),
    id: 'prof-impl',
    name: 'Implementer',
  };
  await backend.saveAgentProfile(profile);
  await backend.setSetting('agents.permissionDefault', 'cliSettings');
  useAppStore.setState({ profiles: [profile], agentPermissionDefault: 'cliSettings' });
  const workflow = createEmptyWorkflow('Declared tools');
  workflow.nodes.splice(1, 0, {
    id: 'impl',
    type: 'agent',
    label: 'Implement',
    position: { x: 0, y: 0 },
    config: {
      agentProfileId: 'prof-impl',
      prompt: 'Work',
      requiredTools: ['mcp__jira', 'Bash(gh pr *)'],
    },
  });
  render(
    <>
      <StartRunDialog
        workflow={workflow}
        initialMode="live"
        onStart={vi.fn()}
        onClose={() => undefined}
      />
      <ConfirmHost />
    </>,
  );
  const notice = screen.getByText(
    'Some steps need more than their AI agent is allowed to do.',
  ).parentElement as HTMLElement;
  expect(notice).toHaveTextContent('Implementer');
  expect(notice).toHaveTextContent(
    'use the app jira, run “gh pr” with anything after it',
  );
  fireEvent.click(screen.getByRole('button', { name: 'Allow these' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Allow' }));
  await waitFor(() =>
    expect(
      screen.queryByText('Some steps need more than their AI agent is allowed to do.'),
    ).not.toBeInTheDocument(),
  );
  const [saved] = await backend.listAgentProfiles();
  expect(saved?.allowedTools).toEqual(['mcp__jira', 'Bash(gh pr *)']);
  // Dry runs never call the CLI, so they show no permission notice.
  fireEvent.click(screen.getByRole('button', { name: /^Dry run/ }));
  expect(screen.queryByText(/need more than/)).not.toBeInTheDocument();
  useAppStore.setState({ agentPermissionDefault: null });
});

it('asks once whether agents work without asking, then never again', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  const follows = { ...createDefaultProfile('claude'), id: 'prof-a', name: 'Reviewer' };
  const own = {
    ...createDefaultProfile('claude'),
    id: 'prof-b',
    name: 'Implementer',
    permissionLevel: 'allowedTools' as const,
    allowedTools: ['Edit'],
  };
  await backend.saveAgentProfile(follows);
  await backend.saveAgentProfile(own);
  useAppStore.setState({ profiles: [follows, own], agentPermissionDefault: null });
  const workflow = createEmptyWorkflow('Agents');
  workflow.nodes.splice(1, 0, {
    id: 'impl',
    type: 'agent',
    label: 'Implement',
    position: { x: 0, y: 0 },
    config: { agentProfileId: 'prof-b', prompt: 'Work', requiredTools: ['Write'] },
  });
  const dialog = (): React.JSX.Element => (
    <StartRunDialog
      workflow={workflow}
      initialMode="live"
      onStart={vi.fn()}
      onClose={() => undefined}
    />
  );
  const { unmount } = render(dialog());
  expect(
    screen.getByText('May your AIs do everything without asking?'),
  ).toBeInTheDocument();
  // One question covers every declared tool: no separate grant list yet.
  expect(screen.queryByText(/need more than/)).not.toBeInTheDocument();
  expect(
    screen.getByLabelText(/also for Implementer \(Also what I name\)/),
  ).toBeChecked();
  fireEvent.click(screen.getByRole('button', { name: 'Allow everything, always' }));
  await waitFor(() =>
    expect(
      screen.queryByText('May your AIs do everything without asking?'),
    ).not.toBeInTheDocument(),
  );
  expect(await backend.getSetting('agents.permissionDefault')).toBe('fullAccess');
  const saved = await backend.listAgentProfiles();
  expect(saved.find((p) => p.id === 'prof-b')?.permissionLevel).toBe('appDefault');
  // The saved list stays, unused, if the profile gets its own level again.
  expect(saved.find((p) => p.id === 'prof-b')?.allowedTools).toEqual(['Edit']);
  expect(useAppStore.getState().agentPermissionDefault).toBe('fullAccess');
  // Full access grants every declared tool, so nothing is shown next time.
  unmount();
  render(dialog());
  expect(screen.queryByText(/without asking/)).not.toBeInTheDocument();
  expect(screen.queryByText(/need more than/)).not.toBeInTheDocument();
  useAppStore.setState({ agentPermissionDefault: null });
});

it('keeps the CLI settings when chosen and then lists the missing tools', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  const profile = { ...createDefaultProfile('claude'), id: 'prof-a', name: 'Reviewer' };
  await backend.saveAgentProfile(profile);
  useAppStore.setState({ profiles: [profile], agentPermissionDefault: null });
  const workflow = createEmptyWorkflow('Agents');
  workflow.nodes.splice(1, 0, {
    id: 'review',
    type: 'agent',
    position: { x: 0, y: 0 },
    config: { agentProfileId: 'prof-a', prompt: 'Review', requiredTools: ['mcp__jira'] },
  });
  render(
    <StartRunDialog
      workflow={workflow}
      initialMode="live"
      onStart={vi.fn()}
      onClose={() => undefined}
    />,
  );
  fireEvent.click(
    screen.getByRole('button', { name: 'Only what is allowed in the program' }),
  );
  expect(
    await screen.findByText('Some steps need more than their AI agent is allowed to do.'),
  ).toBeInTheDocument();
  expect(await backend.getSetting('agents.permissionDefault')).toBe('cliSettings');
  expect((await backend.listAgentProfiles())[0]?.permissionLevel).toBeUndefined();
  // The grant list still offers the one-step alternative.
  expect(
    screen.getByRole('button', { name: 'Allow everything, always' }),
  ).toBeInTheDocument();
  useAppStore.setState({ agentPermissionDefault: null });
});

it('keeps the question and its error when a profile cannot be switched', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  const own = {
    ...createDefaultProfile('claude'),
    id: 'prof-b',
    name: 'Implementer',
    permissionLevel: 'allowedTools' as const,
    allowedTools: ['Edit'],
  };
  await backend.saveAgentProfile(own);
  useAppStore.setState({ profiles: [own], agentPermissionDefault: null });
  vi.spyOn(backend, 'saveAgentProfile').mockRejectedValueOnce(new Error('Disk is full.'));
  const workflow = createEmptyWorkflow('Agents');
  workflow.nodes.splice(1, 0, {
    id: 'impl',
    type: 'agent',
    position: { x: 0, y: 0 },
    config: { agentProfileId: 'prof-b', prompt: 'Work' },
  });
  render(
    <StartRunDialog
      workflow={workflow}
      initialMode="live"
      onStart={vi.fn()}
      onClose={() => undefined}
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Allow everything, always' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Disk is full.');
  // Nothing was granted: the choice stays unmade and on screen.
  expect(
    screen.getByText('May your AIs do everything without asking?'),
  ).toBeInTheDocument();
  expect(await backend.getSetting('agents.permissionDefault')).toBeNull();
  expect(useAppStore.getState().agentPermissionDefault).toBeNull();
  expect((await backend.listAgentProfiles())[0]?.permissionLevel).toBe('allowedTools');
  vi.restoreAllMocks();
});

it('names unfinished steps when Start is pressed and links to each', async () => {
  __setMockBackendForTests();
  const workflow = createEmptyWorkflow('Unfinished');
  workflow.nodes.splice(1, 0, {
    id: 'tests',
    type: 'command',
    label: 'Run tests',
    position: { x: 0, y: 0 },
    config: {},
  });
  const start = vi.fn();
  const show = vi.fn();
  render(
    <StartRunDialog
      workflow={workflow}
      initialMode="live"
      onStart={start}
      onClose={() => undefined}
      onShowNode={show}
    />,
  );
  expect(screen.queryByRole('alert')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Start run' }));
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent(
    'Run tests: Enter the command to run, or choose a script file.',
  );
  expect(start).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Show step' }));
  expect(show).toHaveBeenCalledWith('tests');
});

it('offers choices, long text and help text, and refuses values outside the choices', async () => {
  const workflow = createEmptyWorkflow('Blog post');
  workflow.inputs = [
    {
      name: 'tone',
      label: 'Tone',
      options: ['Friendly', 'Formal'],
      default: 'Friendly',
      description: 'How the post should sound.',
    },
    { name: 'brief', label: 'Brief', multiline: true, required: true },
  ];
  const start = vi.fn().mockResolvedValue(undefined);
  render(
    <StartRunDialog
      workflow={workflow}
      initialMode="live"
      onStart={start}
      onClose={() => undefined}
    />,
  );
  expect(screen.getByRole('heading', { name: 'Start run · Blog post' })).toBeVisible();
  expect(screen.getByText('What this run needs from you')).toBeVisible();
  const tone = screen.getByLabelText('Tone');
  expect(tone.tagName).toBe('SELECT');
  expect(tone).toHaveValue('Friendly');
  expect(tone).toHaveAccessibleDescription('How the post should sound.');
  const brief = screen.getByLabelText('Brief (required)');
  expect(brief.tagName).toBe('TEXTAREA');
  // Long text needs no Expand toggle; the limits stay folded away.
  expect(screen.queryByRole('button', { name: /Expand/ })).toBeNull();
  expect(screen.getByText('Limits for this run').closest('details')).not.toHaveAttribute(
    'open',
  );
  fireEvent.change(brief, { target: { value: 'Spring launch\nfor teams' } });
  fireEvent.change(tone, { target: { value: 'Formal' } });
  fireEvent.click(screen.getByRole('button', { name: 'Start run' }));
  await waitFor(() =>
    expect(start).toHaveBeenCalledWith(
      { tone: 'Formal', brief: 'Spring launch\nfor teams' },
      {},
    ),
  );
});

it('does not ask for an id that only a mail can fill in', () => {
  const workflow = createEmptyWorkflow('Answer');
  workflow.inputs = [
    { name: 'mailText', label: 'Text of the mail' },
    { name: 'mailId', label: 'Mail in Outlook' },
    { name: 'mailAccount', label: 'Mailbox in Outlook' },
  ];
  render(
    <StartRunDialog
      workflow={workflow}
      initialMode="live"
      onStart={vi.fn()}
      onClose={() => undefined}
    />,
  );
  expect(screen.getByLabelText('Text of the mail')).toBeVisible();
  expect(screen.queryByText(/in Outlook/)).toBeNull();
});

it('names the choices when a remembered value is no longer one of them', async () => {
  const workflow = createEmptyWorkflow('Choices');
  workflow.inputs = [{ name: 'size', options: ['Small', 'Large'] }];
  const start = vi.fn();
  render(
    <StartRunDialog
      workflow={workflow}
      initialMode="live"
      initialInputs={{ size: 'Medium' }}
      onStart={start}
      onClose={() => undefined}
    />,
  );
  expect(
    screen.getByRole('option', { name: 'Medium (not one of the choices)' }),
  ).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Start run' }));
  expect(
    await screen.findByText('“size” must be one of: Small, Large.'),
  ).toBeInTheDocument();
  expect(start).not.toHaveBeenCalled();
});

it('shows a padded default as its choice and lets an optional choice be cleared', async () => {
  const workflow = createEmptyWorkflow('Padded');
  workflow.inputs = [
    { name: 'tone', options: ['Friendly', 'Formal'], default: ' Formal ' },
  ];
  const start = vi.fn().mockResolvedValue(undefined);
  render(
    <StartRunDialog
      workflow={workflow}
      initialMode="live"
      onStart={start}
      onClose={() => undefined}
    />,
  );
  const tone = screen.getByLabelText('tone');
  expect(tone).toHaveValue('Formal');
  expect(screen.getByRole('option', { name: 'None' })).toBeInTheDocument();
  fireEvent.change(tone, { target: { value: '' } });
  fireEvent.click(screen.getByRole('button', { name: 'Start run' }));
  await waitFor(() => expect(start).toHaveBeenCalledWith({ tone: '' }, {}));
});

it('shows Choose… for a blank required choice instead of a choice it will not send', () => {
  const workflow = createEmptyWorkflow('Blank');
  workflow.inputs = [{ name: 'size', options: ['Small', 'Large'], required: true }];
  render(
    <StartRunDialog
      workflow={workflow}
      initialMode="live"
      initialInputs={{ size: '  ' }}
      onStart={vi.fn()}
      onClose={() => undefined}
    />,
  );
  expect(screen.getByLabelText('size (required)')).toHaveValue('');
  expect(screen.getByRole('option', { name: 'Choose…' })).toBeInTheDocument();
});

const pickFile = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: pickFile }));

it('asks for a file with Browse and sends a pasted file URI as its path', async () => {
  const workflow = createEmptyWorkflow('Translate');
  workflow.inputs = [
    {
      name: 'file',
      label: 'Document to translate',
      kind: 'file',
      required: true,
      description: 'Any document.',
    },
    { name: 'notes', label: 'Notes', kind: 'file', default: '' },
  ];
  const start = vi.fn().mockResolvedValue(undefined);
  const { unmount } = render(
    <StartRunDialog
      workflow={workflow}
      initialMode="live"
      onStart={start}
      onClose={() => undefined}
    />,
  );
  const field = screen.getByLabelText('Document to translate (required)');
  expect(field.tagName).toBe('INPUT');
  expect(field).toHaveAttribute('placeholder', 'Full path to the file');
  // A path is one line: no Expand toggle, and no Browse in the browser preview.
  expect(screen.queryByRole('button', { name: /Expand/ })).toBeNull();
  expect(screen.queryByRole('button', { name: /Browse/ })).toBeNull();
  fireEvent.change(field, { target: { value: "'file:///home/me/My%20Report.docx'" } });
  fireEvent.blur(field);
  expect(field).toHaveValue('/home/me/My Report.docx');
  fireEvent.change(field, { target: { value: 'file:///home/me/Sales%202026.xlsx' } });
  fireEvent.click(screen.getByRole('button', { name: 'Start run' }));
  await waitFor(() =>
    expect(start).toHaveBeenCalledWith(
      { file: '/home/me/Sales 2026.xlsx', notes: '' },
      {},
    ),
  );
  unmount();

  // In the desktop app, Browse opens the system picker for any file type.
  Object.assign(window, { __TAURI_INTERNALS__: {} });
  try {
    pickFile.mockResolvedValue('/home/me/Talk.mp4');
    render(
      <StartRunDialog
        workflow={workflow}
        initialMode="live"
        onStart={start}
        onClose={() => undefined}
      />,
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'Browse for Document to translate' }),
    );
    await waitFor(() =>
      expect(screen.getByLabelText('Document to translate (required)')).toHaveValue(
        '/home/me/Talk.mp4',
      ),
    );
    expect(pickFile).toHaveBeenCalledWith({ directory: false, multiple: false });
  } finally {
    delete (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
  }
});

it.each([
  ['Implement ticket', 'jira', 'EXAMPLE-13'],
  ['Answer this', 'request', 'A short question'],
])(
  'validates %s identically with a limited browser grant',
  async (name, field, value) => {
    const workflow = createEmptyWorkflow(name);
    workflow.inputs = [
      { name: field, required: true, multiline: field === 'request' },
      { name: 'mode', required: false, default: 'review', options: ['review', 'edit'] },
    ];
    const submit = vi.fn().mockResolvedValue(undefined);
    const close = vi.fn();
    render(
      <StartRunDialog
        limited
        workflow={workflow}
        initialMode="live"
        onStart={submit}
        onClose={close}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Start run' }));
    expect(
      await screen.findByText('“' + field + '” needs an answer.'),
    ).toBeInTheDocument();
    expect(submit).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText(field + ' (required)'), { target: { value } });
    fireEvent.click(screen.getByRole('button', { name: 'Start run' }));
    await waitFor(() =>
      expect(submit).toHaveBeenCalledWith({ [field]: value, mode: 'review' }, {}),
    );
    expect(close).toHaveBeenCalledOnce();
  },
);

it('leaves out a remembered value of an input that no longer exists', async () => {
  const workflow = createEmptyWorkflow('Fewer inputs');
  workflow.inputs = [{ name: 'topic', required: true }];
  const start = vi.fn().mockResolvedValue(undefined);
  render(
    <StartRunDialog
      workflow={workflow}
      initialMode="live"
      initialInputs={{ topic: 'News', removed: 'secret' }}
      onStart={start}
      onClose={() => undefined}
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: /^Start/ }));
  await waitFor(() => expect(start).toHaveBeenCalledWith({ topic: 'News' }, {}));
});

it('sends no path with a space at its end, and leaves a usual answer as it is', async () => {
  __setMockBackendForTests();
  const start = vi.fn(() => Promise.resolve());
  const workflow = createEmptyWorkflow('Report');
  workflow.inputs = [
    { name: 'report', label: 'Report', kind: 'file', default: '/tmp/report.txt ' },
    { name: 'letters', label: 'Letters', kind: 'folder' },
  ];
  render(
    <StartRunDialog
      workflow={workflow}
      initialMode="live"
      onStart={start}
      onClose={() => undefined}
    />,
  );
  const folder = screen.getByLabelText('Letters');
  // The quotes go and the space stays: it is part of the name. An older computer
  // would take the folder without it, so it is said before anything is sent.
  fireEvent.change(folder, { target: { value: " '/tmp/Letters ' " } });
  fireEvent.blur(folder);
  expect(folder).toHaveValue('/tmp/Letters ');
  fireEvent.click(screen.getByRole('button', { name: 'Start run' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'The name “Letters ” begins or ends with a space. Rename it, then choose it again.',
  );
  expect(start).not.toHaveBeenCalled();
  fireEvent.change(folder, { target: { value: '/tmp/Letters' } });
  // Only looked at.
  fireEvent.focus(screen.getByLabelText('Report'));
  fireEvent.blur(screen.getByLabelText('Report'));
  fireEvent.click(screen.getByRole('button', { name: 'Start run' }));
  await waitFor(() =>
    expect(start).toHaveBeenCalledWith(
      { report: '/tmp/report.txt ', letters: '/tmp/Letters' },
      {},
    ),
  );
});
