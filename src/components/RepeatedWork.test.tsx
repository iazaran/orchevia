import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';
import { createDefaultProfile } from '../lib/agents';
import { __setMockBackendForTests } from '../lib/backend';
import { demoRepeatedWork } from '../lib/repeated-work';
import { createEmptyWorkflow, type StoredRun } from '../lib/workflow';
import { useAppStore } from '../store';
import { RepeatedWork, RepeatedWorkDialog } from './RepeatedWork';

let backend: ReturnType<typeof __setMockBackendForTests>;
beforeEach(async () => {
  localStorage.clear();
  vi.restoreAllMocks();
  backend = __setMockBackendForTests();
  const profile = await backend.saveAgentProfile({
    ...createDefaultProfile('claude'),
    name: 'My Claude',
  });
  useAppStore.setState({
    workflows: await backend.listWorkflows(),
    profiles: [profile],
    runs: [],
    schedules: [],
    watchers: [],
    view: 'home',
    repeatsOpen: false,
    pendingIntent: null,
    pendingAutomation: null,
  });
});

const button = (name: string | RegExp): HTMLElement =>
  screen.getByRole('button', { name });

it('looks only when it is asked to, and can be put away', async () => {
  const find = vi.spyOn(backend, 'findRepeatedWork');
  const { container, unmount } = render(<RepeatedWork />);
  await userEvent.click(button('Look for it'));
  expect(useAppStore.getState().repeatsOpen).toBe(true);
  expect(find).not.toHaveBeenCalled();
  await userEvent.click(button('Dismiss Work you repeat'));
  expect(container).toBeEmptyDOMElement();
  unmount();
  render(<RepeatedWork />);
  expect(screen.queryByRole('button', { name: 'Look for it' })).toBeNull();
});

it('offers to start by itself what the person starts like a clock', async () => {
  const workflow = createEmptyWorkflow('Weekly report');
  const stored = await backend.saveWorkflow(workflow);
  useAppStore.setState({ workflows: [stored] });
  const day = (count: number): string => {
    const date = new Date();
    date.setDate(date.getDate() - count);
    date.setHours(9, 0, 0, 0);
    return date.toISOString();
  };
  const runs = [7, 14, 21, 28].map((count): StoredRun => ({
    id: `run-${String(count)}`,
    workflowId: workflow.id,
    status: 'succeeded',
    startedAt: day(count),
    inputs: {},
  }));
  vi.spyOn(backend, 'searchRuns').mockResolvedValue(runs);
  render(<RepeatedWork />);
  expect(
    await screen.findByText(/You start “Weekly report” yourself every/),
  ).toBeVisible();
  await userEvent.click(button('Let “Weekly report” start by itself'));
  expect(useAppStore.getState()).toMatchObject({
    view: 'automations',
    pendingAutomation: {
      kind: 'schedule',
      schedule: { workflowId: workflow.id, trusted: false },
    },
  });
  await userEvent.click(button('Do not suggest this for “Weekly report”'));
  expect(screen.queryByText(/You start “Weekly report”/)).toBeNull();
});

it('turns a question that comes back into a workflow that asks for what changes', async () => {
  const onClose = vi.fn();
  render(<RepeatedWorkDialog onClose={onClose} />);
  const user = userEvent.setup();
  expect(await screen.findByText(/Compared 184 questions to Claude Code/)).toBeVisible();
  await user.click(button(/^Automate it: Write a friendly reply/));
  expect(screen.getByLabelText('Name')).toHaveValue(
    'Write a friendly reply to this guest review',
  );
  expect(screen.getByLabelText('Which AI does it')).toHaveDisplayValue('My Claude');
  // Nobody is there to paste the review when it starts by itself.
  expect(screen.queryByRole('group', { name: 'When does it start?' })).toBeNull();
  await user.click(button('Create workflow'));
  await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
  const { workflows, activeWorkflowId, view } = useAppStore.getState();
  const created = workflows.find((w) => w.id === activeWorkflowId)?.definition;
  expect(view).toBe('workflows');
  expect(created?.inputs).toMatchObject([{ name: 'text', multiline: true }]);
  expect(created?.nodes[1]?.config.prompt).toContain('{{input.text}}');
});

it('plans the time when nothing changes', async () => {
  render(<RepeatedWorkDialog onClose={vi.fn()} />);
  const user = userEvent.setup();
  await user.click(
    await screen.findByRole('button', { name: /^Automate it: Write the weekly/ }),
  );
  expect(
    within(screen.getByRole('group', { name: 'When does it start?' })).getByRole(
      'radio',
      {
        name: /^By itself, every \w+ around/,
      },
    ),
  ).toBeChecked();
  await user.click(button('Create and set the start'));
  await waitFor(() => expect(useAppStore.getState().view).toBe('automations'));
  expect(useAppStore.getState().pendingAutomation).toMatchObject({ kind: 'schedule' });
});

it('hides what is not wanted, reads an export and says what went wrong', async () => {
  const find = vi.spyOn(backend, 'findRepeatedWork');
  const { unmount } = render(<RepeatedWorkDialog onClose={vi.fn()} />);
  const user = userEvent.setup();
  await user.click(
    await screen.findByRole('button', { name: /^Hide: Write the weekly/ }),
  );
  expect(screen.queryByRole('button', { name: /^Hide: Write the weekly/ })).toBeNull();
  find.mockRejectedValueOnce(new Error('This is not an export of ChatGPT or Claude.'));
  await user.click(screen.getByText('I use ChatGPT or Claude in the browser'));
  await user.click(button('Pick the ZIP file…'));
  expect(await screen.findByText(/This is not an export/)).toBeVisible();
  // No file was picked: what was found before stays.
  find.mockResolvedValueOnce(null);
  await user.click(button('Pick the ZIP file…'));
  await waitFor(() => expect(button('Pick the ZIP file…')).toBeEnabled());
  expect(button(/^Hide: Write a friendly/)).toBeVisible();
  unmount();
  find.mockResolvedValueOnce({
    ...demoRepeatedWork('programs', Date.now()),
    sources: [],
    repeats: [],
  });
  render(<RepeatedWorkDialog onClose={vi.fn()} />);
  expect(await screen.findByText('No questions found')).toBeVisible();
});

it('offers the last answer for always only when all of it is known', async () => {
  const [letter] =
    (await backend.findRepeatedWork('programs'))?.repeats.filter(
      (one) => one.changing.length > 0,
    ) ?? [];
  if (letter === undefined) throw new Error('fixture');
  const cut = letter.changing.map((part) => ({ ...part, cut: true }));
  vi.spyOn(backend, 'findRepeatedWork').mockResolvedValue({
    sources: [{ id: 'claude', name: 'Claude Code', found: true, items: 9 }],
    repeats: [
      letter,
      { ...letter, id: 'cut', text: 'Long one', cut: true, changing: cut },
    ],
  });
  render(<RepeatedWorkDialog onClose={vi.fn()} />);
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: /^Automate it: Long one/ }));
  expect(screen.getByText(/only its beginning is here/)).toBeVisible();
  expect(screen.getByText(/Last time:/)).toHaveTextContent('…”');
  expect(screen.queryByRole('button', { name: /^Always use/ })).toBeNull();
  await user.click(button('Back'));
  await user.click(button(/^Automate it: Write a friendly reply/));
  await user.click(button('Always use the same text'));
  expect(screen.getByLabelText('What the AI should do')).toHaveDisplayValue(
    /the shower was cold/,
  );
});
