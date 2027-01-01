import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';
import { createDefaultProfile } from '../lib/agents';
import * as access from '../lib/backend';
import { __setMockBackendForTests } from '../lib/backend';
import { doTask, isOnce, taskAgain } from '../lib/do-once';
import { taskOf } from '../lib/repeated-work';
import { __forgetTypedForTests } from '../lib/typed-drafts';
import type { RunFiles } from '../lib/outputs';
import type { StoredRun, Workflow } from '../lib/workflow';
import { useAppStore } from '../store';
import { ChangeAnswer } from './ChangeAnswer';

const FILES = ['/home/me/team.txt'];
const ANSWER = 'Hi [Name],\n\nwelcome to the team!';
let backend: ReturnType<typeof __setMockBackendForTests>;
let run: StoredRun;
let workflow: Workflow;
let codex: string;
beforeEach(async () => {
  localStorage.clear();
  vi.restoreAllMocks();
  __forgetTypedForTests();
  backend = __setMockBackendForTests();
  await backend.saveAgentProfile({ ...createDefaultProfile('claude'), name: 'Other' });
  const profile = { ...createDefaultProfile('codex'), name: 'My Codex' };
  codex = (await backend.saveAgentProfile(profile)).id;
  [run, workflow] = await started(await doTask('Write a welcome.', codex, FILES));
  useAppStore.setState({
    workflows: [],
    profiles: await backend.listAgentProfiles(),
    view: 'runs',
    activeRunId: run.id,
  });
});

async function started(id: string): Promise<[StoredRun, Workflow]> {
  const [found, kept] = [await backend.getRun(id), await backend.getRunWorkflow(id)];
  if (!found || !kept) throw new Error('fixture');
  return [found, kept];
}
const field = (): HTMLElement => screen.getByLabelText('What should be different?');
const button = (): HTMLElement =>
  screen.getByRole('button', { name: 'Do it again with this change' });
const show = (answer = ANSWER): ReturnType<typeof render> =>
  render(<ChangeAnswer run={run} workflow={workflow} answer={answer} />);

/** Say what should be different, and get the run that began. */
async function change(words: string): Promise<[StoredRun, Workflow]> {
  const before = useAppStore.getState().activeRunId;
  await userEvent.type(field(), words);
  await userEvent.click(button());
  await waitFor(() => expect(useAppStore.getState().activeRunId).not.toBe(before));
  return started(useAppStore.getState().activeRunId ?? '');
}

it('does the task again with the same AI and files, and opens the new run', async () => {
  show();
  expect(
    screen.getByText(/^My Codex gets your task, this answer and your words\./),
  ).toBeVisible();
  expect(button()).toBeDisabled();
  await userEvent.type(field(), '  ');
  expect(button()).toBeDisabled();
  const [next, definition] = await change('Shorter');
  expect(isOnce(next)).toBe(true);
  expect(next.workflowId).not.toBe(run.workflowId);
  expect(definition.name).toBe(workflow.name);
  const task = taskOf(definition);
  expect(task).toMatchObject({ prompt: 'Write a welcome.\n\nShorter', files: FILES });
  expect(task?.step.config.agentProfileId).toBe(codex);
  expect(task?.step.config.prompt).toContain(ANSWER);
  // The first folder was empty, so it is gone by now.
  expect(task?.step.config.workingDir).toBeUndefined();
  expect(field()).toHaveValue('');
});

const FOLDER = '/home/me/Orchevia/Write a welcome (abc123)';
/** What the computer says about the files of a run. */
const filesOf = (more: Partial<RunFiles>): RunFiles => ({
  folders: [FOLDER],
  files: [],
  truncated: false,
  ...more,
});
/** The AI works and is not ready yet, unless it is told to. */
const end = async (id: string): Promise<void> => {
  await vi.waitFor(
    async () => expect((await backend.getRun(id))?.status).toBe('succeeded'),
    { timeout: 3_000 },
  );
};

it('works where the first answer was written, also after another change', async () => {
  // Nothing is listed: the only file there is a hidden one.
  const look = vi.spyOn(backend, 'listRunFiles');
  look.mockResolvedValue(filesOf({ taskFolder: FOLDER }));
  const { unmount } = show();
  [run, workflow] = await change('A red title');
  expect(taskOf(workflow)?.step.config.workingDir).toBe(FOLDER);
  await end(run.id);
  unmount();
  const second = show('The title is red.');
  const [third, definition] = await change('And larger');
  const step = taskOf(definition)?.step;
  expect(step?.config.workingDir).toBe(FOLDER);
  expect(step?.config.prompt).toContain('The title is red.');
  expect(step?.config.prompt).not.toContain(ANSWER);
  await end(third.id);
  second.unmount();
  // Somebody deleted the folder meanwhile, so the task gets a new one.
  look.mockResolvedValue(filesOf({ taskFolder: null }));
  show('The title is red.');
  const [, fourth] = await change('In bold');
  expect(taskOf(fourth)?.step.config.workingDir).toBeUndefined();
});

it('finds the folder by its files on a computer with an older version', async () => {
  const flyer = {
    path: `${FOLDER}/flyer.html`,
    folder: FOLDER,
    relPath: 'flyer.html',
    size: 10,
    modifiedAt: run.startedAt,
    kind: 'text' as const,
  };
  vi.spyOn(backend, 'listRunFiles').mockResolvedValue(filesOf({}));
  vi.spyOn(backend, 'listChangedFiles').mockResolvedValue(filesOf({ files: [flyer] }));
  show();
  const [, next] = await change('A red title');
  expect(taskOf(next)?.step.config.workingDir).toBe(FOLDER);
});

it('waits for another change of the same answer, which works in the same folder', async () => {
  vi.spyOn(backend, 'listRunFiles').mockResolvedValue(filesOf({ taskFolder: FOLDER }));
  const { unmount } = show();
  const [second] = await change('A red title');
  unmount();
  show();
  await userEvent.type(field(), 'In French');
  await userEvent.click(button());
  expect(
    await screen.findByText(/already has a run open in its workspace/),
  ).toBeVisible();
  expect(field()).toHaveValue('In French');
  expect((await backend.listRuns()).map(({ id }) => id)).toEqual([second.id, run.id]);
  await end(second.id);
  await userEvent.click(button());
  await waitFor(async () => expect(await backend.listRuns()).toHaveLength(3));
});

it('says what another device let the AI do meanwhile, before it starts', async () => {
  show();
  expect(screen.queryByText(/full access/)).toBeNull();
  await userEvent.type(field(), 'Shorter');
  const [profile] = (await backend.listAgentProfiles()).filter(({ id }) => id === codex);
  if (!profile) throw new Error('fixture');
  await backend.saveAgentProfile({
    ...profile,
    permissionLevel: 'fullAccess',
    workingDirMode: 'profile',
    workingDir: '/home/me/shop',
  });
  // Also when the list of AIs was loaded again behind the page.
  useAppStore.setState({ profiles: await backend.listAgentProfiles() });
  await userEvent.click(button());
  expect(
    await screen.findByText(/^My Codex just changed: the folder, what it may do\./),
  ).toBeVisible();
  expect(
    screen.getByText(/The AI works with full access to this computer/),
  ).toBeVisible();
  expect(await backend.listRuns()).toHaveLength(1);
  expect(field()).toHaveValue('Shorter');
  await userEvent.click(button());
  await waitFor(async () => expect(await backend.listRuns()).toHaveLength(2));
});

it('looks at the AI last, when the files of the answer are found', async () => {
  show();
  await userEvent.type(field(), 'Shorter');
  const files = await backend.listRunFiles(run.id);
  let found = (_: typeof files): void => {};
  vi.spyOn(backend, 'listRunFiles').mockReturnValue(
    new Promise((resolve) => {
      found = resolve;
    }),
  );
  await userEvent.click(button());
  const [profile] = (await backend.listAgentProfiles()).filter(({ id }) => id === codex);
  if (!profile) throw new Error('fixture');
  await backend.saveAgentProfile({ ...profile, permissionLevel: 'fullAccess' });
  found(files);
  expect(
    await screen.findByText(/^My Codex just changed: what it may do\./),
  ).toBeVisible();
  expect(await backend.listRuns()).toHaveLength(1);
});

it('keeps newer words that were typed while the first ones were on their way', async () => {
  const { unmount } = show();
  await userEvent.type(field(), 'Shorter');
  const start = backend.doOnce.bind(backend);
  let go = (): void => {};
  const started = vi.spyOn(backend, 'doOnce').mockImplementation(async (wanted) => {
    await new Promise<void>((resolve) => {
      go = resolve;
    });
    return start(wanted);
  });
  await userEvent.click(button());
  await waitFor(() => expect(started).toHaveBeenCalled());
  unmount();
  show();
  await userEvent.clear(field());
  await userEvent.type(field(), 'In French');
  go();
  await waitFor(async () => expect(await backend.listRuns()).toHaveLength(2));
  await waitFor(() => expect(useAppStore.getState().activeRunId).not.toBe(run.id));
  expect(field()).toHaveValue('In French');
});

it('does not start with an AI that is gone or that cannot open the files', async () => {
  const note = vi.spyOn(useAppStore.getState(), 'pushUiNotice');
  const { unmount } = show();
  await userEvent.type(field(), 'Shorter');
  const [profile] = (await backend.listAgentProfiles()).filter(({ id }) => id === codex);
  if (!profile) throw new Error('fixture');
  const service = { ...profile, adapter: 'direct' as const };
  const list = vi.spyOn(backend, 'listAgentProfiles').mockResolvedValue([service]);
  useAppStore.setState({ profiles: [service] });
  unmount();
  const again = show();
  await userEvent.click(button());
  expect(
    await screen.findByText(/^My Codex cannot open files, so this task did not start/),
  ).toBeVisible();
  list.mockResolvedValue([]);
  await userEvent.click(button());
  await waitFor(() => expect(again.container).toBeEmptyDOMElement());
  expect(note.mock.calls[0]?.[0].text).toBe("The AI 'My Codex' is not there any more.");
  expect(await backend.listRuns()).toHaveLength(1);
});

it('keeps the words when it cannot start, or when another run is shown', async () => {
  vi.spyOn(backend, 'doOnce').mockRejectedValueOnce(new Error('The AI is not there.'));
  const { unmount } = show();
  await userEvent.type(field(), 'Shorter{Control>}{Enter}{/Control}');
  expect(await screen.findByText('The AI is not there.')).toBeVisible();
  expect(useAppStore.getState().activeRunId).toBe(run.id);
  unmount();
  show();
  expect(field()).toHaveValue('Shorter');
});

it('says when the AI gets only the beginning of a long answer', () => {
  show('word '.repeat(5000));
  expect(screen.getByText(/the beginning of this long answer/)).toBeVisible();
});

it('is not there below the task of an assistant, which has steps and values of its own', async () => {
  await backend.setUpAssistant({
    id: 'front-desk',
    jobs: ['guest-replies'],
    business: { about: 'We are Harbor House.', facts: {}, folder: '' },
    extra: '',
    profile: codex,
  });
  const given = await backend.giveAssistantTask('front-desk', 'Write a welcome.', FILES);
  [run, workflow] = await started(given.runId);
  expect(isOnce(run)).toBe(true);
  const { container } = show();
  expect(container).toBeEmptyDOMElement();
  const before = (await backend.listRuns()).length;
  await expect(taskAgain(run, workflow, ANSWER, 'Shorter')).rejects.toThrow(
    'no task that can be done again',
  );
  expect(await backend.listRuns()).toHaveLength(before);
});

it('is only there where a task can be done again', async () => {
  const nothing = (ui: React.JSX.Element): void => {
    const { container, unmount } = render(ui);
    expect(container).toBeEmptyDOMElement();
    unmount();
  };
  const file = { name: 'Notes', path: '/home/me/notes.json' };
  const fromFile = { ...run, execution: { options: {}, file } };
  nothing(<ChangeAnswer run={fromFile} workflow={workflow} answer={ANSWER} />);
  nothing(<ChangeAnswer run={run} workflow={null} answer={ANSWER} />);
  nothing(<ChangeAnswer run={run} workflow={workflow} answer=" " />);
  // Who may start a workflow, but not change one, cannot start a new task.
  const edit = vi.spyOn(access, 'mayEdit').mockReturnValue(false);
  nothing(<ChangeAnswer run={run} workflow={workflow} answer={ANSWER} />);
  edit.mockRestore();
  // A task that was kept is changed as a workflow.
  await backend.saveWorkflow(workflow, undefined, undefined, 'once');
  useAppStore.setState({ workflows: await backend.listWorkflows() });
  nothing(<ChangeAnswer run={run} workflow={workflow} answer={ANSWER} />);
  // Its AI is gone.
  useAppStore.setState({ workflows: [], profiles: [] });
  nothing(<ChangeAnswer run={run} workflow={workflow} answer={ANSWER} />);
});
