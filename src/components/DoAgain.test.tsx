import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';
import { createDefaultProfile } from '../lib/agents';
import { __setMockBackendForTests } from '../lib/backend';
import { doTask, isOnce, timeOf } from '../lib/do-once';
import { scheduleKindOf, taskWorkflow } from '../lib/repeated-work';
import { usesArrival } from '../lib/watch-use';
import type { StoredRun, Workflow } from '../lib/workflow';
import { useAppStore } from '../store';
import { DoAgain } from './DoAgain';

let backend: ReturnType<typeof __setMockBackendForTests>;
let run: StoredRun;
let workflow: Workflow;
let codex: string;
beforeEach(async () => {
  localStorage.clear();
  vi.restoreAllMocks();
  backend = __setMockBackendForTests();
  await backend.saveAgentProfile({ ...createDefaultProfile('claude'), name: 'Other' });
  const profile = await backend.saveAgentProfile({
    ...createDefaultProfile('codex'),
    name: 'My Codex',
  });
  codex = profile.id;
  vi.spyOn(backend, 'roleMapDefault').mockResolvedValue({ generalPurpose: profile.id });
  const id = await doTask(
    'Read https://shop.example/new and write "a post" about it.',
    profile.id,
  );
  const [found, kept] = [await backend.getRun(id), await backend.getRunWorkflow(id)];
  if (!found || !kept) throw new Error('fixture');
  [run, workflow] = [found, kept];
  useAppStore.setState({
    workflows: [],
    profiles: await backend.listAgentProfiles(),
    view: 'runs',
    pendingAutomation: null,
  });
});

const button = (name: string | RegExp): HTMLElement =>
  screen.getByRole('button', { name });

it('keeps a task that was done once, under the same id, and lets it repeat', async () => {
  expect(isOnce(run)).toBe(true);
  render(<DoAgain run={run} workflow={workflow} />);
  const user = userEvent.setup();
  await user.click(button('Let it repeat'));
  expect(screen.getByLabelText('Which AI does it')).toHaveDisplayValue('My Codex');
  expect(screen.getByRole('radio', { name: /^Every day at/ })).toBeChecked();
  await user.click(screen.getByRole('radio', { name: /^Every \w+day at/ }));
  await user.click(button('Create and set the start'));
  await waitFor(() => expect(useAppStore.getState().view).toBe('automations'));
  const pending = useAppStore.getState().pendingAutomation;
  expect(pending).toMatchObject({
    kind: 'schedule',
    schedule: { workflowId: run.workflowId, kind: scheduleKindOf(timeOf(run.startedAt)) },
  });
  // Now it is a workflow like the others, with its run.
  expect((await backend.listWorkflows()).map((w) => w.id)).toContain(run.workflowId);
  expect(screen.queryByRole('button', { name: 'Let it repeat' })).toBeNull();
});

it('does not keep the task of an assistant as one step that misses its values', async () => {
  await backend.setUpAssistant({
    id: 'front-desk',
    jobs: ['guest-replies'],
    business: { about: 'We are Harbor House.', facts: {}, folder: '' },
    extra: '',
    profile: codex,
  });
  const { runId } = await backend.giveAssistantTask('front-desk', 'Write a post.', []);
  const [given, its] = [await backend.getRun(runId), await backend.getRunWorkflow(runId)];
  if (!given || !its) throw new Error('fixture');
  expect(isOnce(given)).toBe(true);
  const { container } = render(<DoAgain run={given} workflow={its} />);
  expect(container).toBeEmptyDOMElement();
});

it('waits for new files in the folder of a task that read files', async () => {
  const files = ['/home/me/Invoices/a.pdf', '/home/me/Invoices/b.PDF'];
  workflow = taskWorkflow({
    name: 'Add them up',
    prompt: 'Add up these invoices.',
    inputs: [],
    profileId: codex,
    id: workflow.id,
    files,
  });
  render(<DoAgain run={run} workflow={workflow} />);
  const user = userEvent.setup();
  await user.click(button('Let it repeat'));
  expect(
    screen.getByRole('radio', {
      name: /^When a file in the folder “Invoices” is new or changed.*only the new or/,
    }),
  ).toBeChecked();
  expect(screen.getByText('It read these files last time.')).toBeVisible();
  await user.click(screen.getByRole('radio', { name: /^Every day at/ }));
  expect(screen.getByText(/^It reads these files each time/)).toBeVisible();
  await user.click(screen.getByRole('radio', { name: /^When a file in the folder/ }));
  await user.click(button('Create and set the start'));
  await waitFor(() => expect(useAppStore.getState().view).toBe('automations'));
  expect(useAppStore.getState().pendingAutomation).toEqual({
    kind: 'watcher',
    workflowId: run.workflowId,
    preset: { kind: 'folderChanged', repoDir: '/home/me/Invoices', pattern: '*.pdf' },
  });
  const kept = (await backend.getWorkflow(run.workflowId))?.definition;
  // The start brings the files, and nobody is asked for the old ones.
  expect(kept?.inputs).toEqual([
    { name: 'filePaths', label: 'Files for it', kind: 'files', required: true },
  ]);
  expect(kept && usesArrival(kept, 'folderChanged')).toBe(true);
});

it('asks at every start for what is different each time', async () => {
  render(<DoAgain run={run} workflow={workflow} />);
  const user = userEvent.setup();
  await user.click(button('Let it repeat'));
  await user.click(button('Ask me for the words I select'));
  expect(screen.getByText(/First select the words/)).toBeVisible();
  await user.click(button('Ask me for “https://shop.example/new”'));
  expect(screen.queryByText(/First select the words/)).toBeNull();
  const field = screen.getByLabelText<HTMLTextAreaElement>('What the AI should do');
  expect(field).toHaveValue('Read {{input.link}} and write "a post" about it.');
  // Nobody is there to ask when it starts by itself.
  expect(screen.queryByRole('radio')).toBeNull();
  const at = field.value.indexOf('write');
  field.setSelectionRange(at, at + 'write'.length);
  await user.click(button('Ask me for the words I select'));
  expect(field).toHaveValue('Read {{input.link}} and {{input.text}} "a post" about it.');
  await user.click(button(/^Always use this one: Text/i));
  await user.click(button('Create workflow'));
  await waitFor(() => expect(useAppStore.getState().view).toBe('workflows'));
  const stored = await backend.getWorkflow(run.workflowId);
  expect(stored?.definition.inputs).toMatchObject([{ name: 'link', required: true }]);
});

it('never replaces a task that another device kept already', async () => {
  render(<DoAgain run={run} workflow={workflow} />);
  const user = userEvent.setup();
  await user.click(button('Let it repeat'));
  const theirs = { ...workflow, name: 'Kept on the phone' };
  await backend.saveWorkflow(theirs, undefined, undefined, 'once');
  await user.click(button('Create and set the start'));
  expect(await screen.findByText(/is kept already/)).toBeVisible();
  expect((await backend.getWorkflow(run.workflowId))?.name).toBe('Kept on the phone');
  // The same answer again is no conflict, such as after a lost connection.
  await backend.saveWorkflow(theirs, undefined, undefined, 'once');
});

it('goes to what can start it, and offers nothing for other runs', async () => {
  const { unmount } = render(<DoAgain run={run} workflow={workflow} />);
  const user = userEvent.setup();
  await user.click(button('Let it repeat'));
  await user.click(screen.getByRole('radio', { name: /^When something happens/ }));
  await user.click(button('Create and set the start'));
  await waitFor(() => expect(useAppStore.getState().view).toBe('automations'));
  expect(useAppStore.getState().pendingAutomation).toEqual({
    kind: 'watcher',
    workflowId: run.workflowId,
  });
  unmount();
  const file = { name: 'Notes', path: '/home/me/notes.json' };
  const { container } = render(
    <DoAgain
      run={{ ...run, workflowId: 'x', execution: { options: {}, file } }}
      workflow={workflow}
    />,
  );
  expect(container).toBeEmptyDOMElement();
});

it('starts a task only once', async () => {
  await expect(backend.doOnce(workflow)).rejects.toThrow('started already');
});
