import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';
import { createDefaultProfile } from '../lib/agents';
import * as access from '../lib/backend';
import { __setMockBackendForTests } from '../lib/backend';
import { doTask, doTaskAgain, isOnce } from '../lib/do-once';
import { taskOf } from '../lib/repeated-work';
import { __forgetTypedForTests } from '../lib/typed-drafts';
import type { RunFile } from '../lib/outputs';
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

it('works where the files of the first answer are, also after another change', async () => {
  const folder = '/home/me/Orchevia/Write a welcome (abc123)';
  const flyer: RunFile = {
    path: `${folder}/flyer.html`,
    folder,
    relPath: 'flyer.html',
    size: 10,
    modifiedAt: run.startedAt,
    kind: 'text',
  };
  vi.spyOn(backend, 'listChangedFiles').mockResolvedValueOnce({
    folders: [folder],
    files: [flyer],
    truncated: false,
  });
  const { unmount } = show();
  [run, workflow] = await change('A red title');
  expect(taskOf(workflow)?.step.config.workingDir).toBe(folder);
  unmount();
  show('The title is red.');
  const [, third] = await change('And larger');
  const step = taskOf(third)?.step;
  expect(step?.config.workingDir).toBe(folder);
  expect(step?.config.prompt).toContain('The title is red.');
  expect(step?.config.prompt).not.toContain(ANSWER);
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
  await expect(doTaskAgain(run, workflow, ANSWER, 'Shorter')).rejects.toThrow(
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
