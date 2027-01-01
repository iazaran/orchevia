import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createDefaultProfile, PERMISSION_DEFAULT_SETTING } from '../lib/agents';
import { __setMockBackendForTests } from '../lib/backend';
import { setUiMode, uiMode } from '../lib/ui-mode';
import { setLanguage } from '../lib/language';
import {
  EMPTY_PROFILE,
  PERSONAL_SETTING,
  serializePersonalProfile,
} from '../lib/personal';
import { builtinTemplates } from '../lib/templates';
import { WHATS_NEW, WHATS_NEW_SETTING } from '../lib/whats-new';
import type { ToolStatus } from '../lib/workflow';
import { useAppStore } from '../store';
import { FirstResult } from './FirstResult';

const pickFolder = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: pickFolder }));

const pristine = useAppStore.getState();
const tool = (id: string, signedIn: boolean): ToolStatus => ({
  id,
  displayName: id,
  installed: true,
  catalog: { signedIn, models: [] },
});

type Mock = ReturnType<typeof __setMockBackendForTests>;

/** Goes on to the samples that look at a folder or at this computer. */
async function openSamples(): Promise<void> {
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Something else' }));
  await user.click(screen.getByRole('button', { name: 'Show me what it can do' }));
  await user.click(
    await screen.findByRole('button', { name: 'Look at a folder or this computer' }),
  );
}

function setup(state: Partial<typeof pristine> = {}): Mock {
  const backend = __setMockBackendForTests();
  useAppStore.setState({
    tools: [],
    toolsChecked: true,
    builtinTemplates: builtinTemplates(),
    firstResultOpen: true,
    view: 'home',
    ...state,
  });
  return backend;
}

beforeEach(() => {
  localStorage.clear();
  useAppStore.setState(pristine, true);
});
afterEach(() => {
  vi.restoreAllMocks();
  pickFolder.mockReset();
  Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
});

const plan = (): HTMLElement => screen.getByRole('region', { name: 'What will run' });
const names = async (backend: Mock): Promise<string[]> =>
  (await backend.listWorkflows()).map((w) => w.name);

it('asks for the work alone, keeps the chosen view and offers a no-AI result', async () => {
  const backend = setup();
  setUiMode('simple');
  const user = userEvent.setup();
  render(<FirstResult />);
  // The view is no question here. It is chosen in the sidebar.
  expect(
    await screen.findByRole('button', { name: 'Hotel or guest house' }),
  ).toBeVisible();
  expect(screen.queryByRole('radio', { name: 'Simple' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'CTO or tech lead' })).toBeNull();
  await user.click(screen.getByRole('button', { name: 'Developer' }));
  await user.click(screen.getByRole('button', { name: 'Try an example' }));
  expect(await screen.findByText('2 reminders are ready.')).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Close the example' }));
  expect(await backend.getSetting('onboarding.completed')).toBeNull();
  expect(await backend.listRuns()).toEqual([]);
  expect(screen.getByRole('button', { name: 'Developer' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  const expand = screen.getByRole('button', { name: 'Show all kinds of work' });
  await user.click(expand);
  expect(expand).toHaveFocus();
  expect(expand).toHaveAttribute('aria-expanded', 'true');
  await user.click(screen.getByRole('button', { name: 'CTO or tech lead' }));
  await user.click(screen.getByRole('button', { name: 'Show me what it can do' }));
  await screen.findByRole('heading', { name: 'Try it with a real task' });
  expect(uiMode()).toBe('simple');
});

it('opens a template from the welcome example only after the user asks', async () => {
  const backend = setup();
  setUiMode('simple');
  const user = userEvent.setup();
  render(<FirstResult />);
  await user.click(await screen.findByRole('button', { name: 'Sales' }));
  await user.click(screen.getByRole('button', { name: 'Try an example' }));
  await user.click(
    await screen.findByRole('button', { name: 'Use it with your own invoices' }),
  );
  await waitFor(() => expect(useAppStore.getState().firstResultOpen).toBe(false));
  expect(await backend.getSetting('onboarding.completed')).toBe('later');
  expect(useAppStore.getState().templateSetup).toBeTruthy();
  expect(await backend.getSetting(PERSONAL_SETTING)).toBe(
    serializePersonalProfile({ ...EMPTY_PROFILE, roles: ['sales'] }),
  );
  expect(await backend.listRuns()).toEqual([]);
});

it('runs nothing and saves nothing before the click', async () => {
  const backend = setup({ tools: [tool('claude', true)] });
  const before = await names(backend);
  render(<FirstResult />);
  await openSamples();
  expect(plan()).toHaveTextContent('Explain a Project');
  expect(plan()).toHaveTextContent('Claude Code, one AI step');
  expect(plan()).toHaveTextContent('your own plan');
  expect(plan()).toHaveTextContent('cannot change your files');
  // The preview has no system picker: the folder is typed.
  expect(screen.getByRole('button', { name: 'Explain this project' })).toBeDisabled();
  await userEvent.type(screen.getByLabelText('Folder to explain'), 'shop');
  expect(screen.getByText('Use the full path of the folder.')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Explain this project' })).toBeDisabled();
  expect(await names(backend)).toEqual(before);
  expect(await backend.listAgentProfiles()).toEqual([]);
  expect(await backend.listRuns()).toEqual([]);
  expect(await backend.getSetting('onboarding.completed')).toBeNull();
});

it('explains a folder with the signed-in tool and shows the result here', async () => {
  const backend = setup({ tools: [tool('claude', false), tool('codex', true)] });
  render(<FirstResult />);
  await openSamples();
  const user = userEvent.setup();
  // The signed-in tool is chosen; the other one says what is known about it.
  expect(screen.getByRole('radio', { name: 'Codex (signed in)' })).toBeChecked();
  expect(
    screen.getByRole('radio', { name: 'Claude Code (sign-in not confirmed)' }),
  ).not.toBeChecked();
  await user.type(screen.getByLabelText('Folder to explain'), '/home/me/shop');
  await user.click(screen.getByRole('button', { name: 'Explain this project' }));
  expect(await screen.findByRole('heading', { name: 'Working on it' })).toHaveFocus();
  expect(
    await screen.findByRole('heading', { name: 'Your first result' }, { timeout: 4000 }),
  ).toBeInTheDocument();
  expect(screen.getByText(/finished in the browser mock/)).toBeInTheDocument();

  // An ordinary workflow, its helper and its run.
  const stored = (await backend.listWorkflows()).find(
    (w) => w.name === 'Explain a Project',
  );
  expect(stored?.definition.defaults?.repoDir).toBe('/home/me/shop');
  const [helper, ...others] = await backend.listAgentProfiles();
  expect(others).toEqual([]);
  expect(helper?.extraArgs).toEqual(['--sandbox', 'read-only']);
  expect(
    stored?.definition.nodes.find((n) => n.type === 'agent')?.config.agentProfileId,
  ).toBe(helper?.id);
  expect((await backend.listRuns())[0]?.workflowId).toBe(stored?.id);

  // The first start is over; every other setup choice stays unset.
  expect(await backend.getSetting('onboarding.completed')).toBe('later');
  expect(await backend.getSetting(WHATS_NEW_SETTING)).toBe(WHATS_NEW.version);
  for (const key of [PERMISSION_DEFAULT_SETTING, 'notifications.os'])
    expect(await backend.getSetting(key)).toBeNull();

  await user.click(screen.getByRole('button', { name: 'Change this workflow' }));
  const state = useAppStore.getState();
  expect([state.firstResultOpen, state.view, state.activeWorkflowId]).toEqual([
    false,
    'workflows',
    stored?.id,
  ]);
});

it('asks for the folder with the click that runs the sample', async () => {
  Reflect.set(window, '__TAURI_INTERNALS__', {});
  const backend = setup({ tools: [tool('claude', true)] });
  const run = vi.spyOn(backend, 'runWorkflow');
  render(<FirstResult />);
  await openSamples();
  const user = userEvent.setup();
  // Closing the picker runs nothing.
  pickFolder.mockResolvedValueOnce(null);
  await user.click(screen.getByRole('button', { name: 'Choose a folder and run' }));
  await waitFor(() => expect(pickFolder).toHaveBeenCalledTimes(1));
  expect(run).not.toHaveBeenCalled();
  pickFolder.mockResolvedValueOnce('/home/me/shop');
  await user.click(
    await screen.findByRole('button', { name: 'Choose a folder and run' }),
  );
  await waitFor(() => expect(run).toHaveBeenCalledTimes(1));
  const stored = (await backend.listWorkflows()).find(
    (w) => w.name === 'Explain a Project',
  );
  expect(stored?.definition.defaults?.repoDir).toBe('/home/me/shop');
});

it('reports what changed in a Git project without AI', async () => {
  const backend = setup();
  const branch = vi.spyOn(backend, 'gitCurrentBranch').mockResolvedValue('main');
  render(<FirstResult />);
  await openSamples();
  const user = userEvent.setup();
  expect(screen.queryByRole('radio')).toBeNull();
  expect(plan()).toHaveTextContent('Check This Computer');
  await user.type(screen.getByLabelText('Git project (optional)'), '/home/me/shop');
  const start = await screen.findByRole('button', { name: 'Show what changed' });
  await waitFor(() => expect(start).toBeEnabled());
  // Looked at once typing stopped, not for every letter.
  expect(branch.mock.calls).toEqual([['/home/me/shop']]);
  expect(plan()).toHaveTextContent('No AI and no cost');
  expect(plan()).toHaveTextContent('/home/me/shop');
  await user.click(start);
  await screen.findByRole('heading', { name: 'Your first result' }, { timeout: 8000 });
  expect(await names(backend)).toContain('What Changed in a Project');
  expect(await backend.listAgentProfiles()).toEqual([]);

  // The other next step opens the box for the person's own words.
  await user.click(screen.getByRole('button', { name: 'Describe your own work' }));
  expect(useAppStore.getState().pendingIntent).toMatchObject({
    kind: 'generate',
    goal: '',
  });
  expect(useAppStore.getState().firstResultOpen).toBe(false);
}, 12_000);

it('checks this computer when there is no AI tool and no Git project', async () => {
  const backend = setup();
  render(<FirstResult />);
  await openSamples();
  const user = userEvent.setup();
  await user.type(screen.getByLabelText('Git project (optional)'), '/home/me/notes');
  expect(await screen.findByText(/No Git history was found/)).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Check this computer' }));
  await waitFor(async () => expect(await backend.listRuns()).toHaveLength(1));
  const stored = (await backend.listWorkflows()).find(
    (w) => w.name === 'Check This Computer',
  );
  expect(stored?.definition.defaults?.repoDir).toBeUndefined();
});

it('waits for detection before it says what runs, unless AI is ruled out', async () => {
  setup({ toolsChecked: false, tools: [] });
  const { rerender } = render(<FirstResult />);
  await openSamples();
  expect(screen.getByText('Looking for your AI tools…')).toBeInTheDocument();
  expect(screen.queryByRole('region', { name: 'What will run' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Run a sample' })).toBeDisabled();
  useAppStore.setState({ toolsChecked: true, tools: [tool('claude', false)] });
  rerender(<FirstResult />);
  // Not signed in: the sample runs without AI until the person says otherwise.
  expect(await screen.findByRole('radio', { name: 'No AI' })).toBeChecked();
  const user = userEvent.setup();
  await user.click(
    screen.getByRole('radio', { name: 'Claude Code (sign-in not confirmed)' }),
  );
  expect(plan()).toHaveTextContent('Explain a Project');
});

it('says why a sample failed and tries again without a second copy', async () => {
  const backend = setup({ tools: [tool('claude', true)] });
  const run = backend.runWorkflow.bind(backend);
  vi.spyOn(backend, 'runWorkflow').mockImplementation(async (...args) => {
    const started = await run(...args);
    await backend.deleteAgentProfile((await backend.listAgentProfiles())[0]?.id ?? '');
    return started;
  });
  render(<FirstResult />);
  await openSamples();
  const user = userEvent.setup();
  await user.type(screen.getByLabelText('Folder to explain'), '/home/me/shop');
  await user.click(screen.getByRole('button', { name: 'Explain this project' }));
  await screen.findByRole('heading', { name: 'It did not finish' }, { timeout: 4000 });
  const dialog = screen.getByRole('dialog', { name: 'First result' });
  expect(dialog).toHaveTextContent('If you are not signed in: Open claude');
  await user.click(screen.getByRole('button', { name: 'Choose again' }));
  expect(
    screen.getByRole('heading', { name: 'Look at a folder or this computer' }),
  ).toHaveFocus();
  expect(screen.getByLabelText('Folder to explain')).toHaveValue('/home/me/shop');
  await user.click(screen.getByRole('button', { name: 'Explain this project' }));
  await waitFor(async () => expect(await backend.listRuns()).toHaveLength(2));
  expect(
    (await names(backend)).filter((name) => name === 'Explain a Project'),
  ).toHaveLength(1);
  await screen.findByRole('heading', { name: 'It did not finish' }, { timeout: 4000 });
  await user.click(screen.getByRole('button', { name: 'Use a sample without AI' }));
  expect(screen.getByRole('radio', { name: 'No AI' })).toBeChecked();
}, 15_000);

it('stops a run on request', async () => {
  const backend = setup();
  render(<FirstResult />);
  await openSamples();
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Check this computer' }));
  await user.click(await screen.findByRole('button', { name: 'Stop' }));
  await screen.findByRole('heading', { name: 'You stopped it' }, { timeout: 4000 });
  expect((await backend.listRuns())[0]?.status).toBe('cancelled');
});

it('stays open with the reason when the sample cannot start', async () => {
  const backend = setup();
  vi.spyOn(backend, 'runWorkflow').mockRejectedValue(new Error('Runs are off.'));
  render(<FirstResult />);
  await openSamples();
  await userEvent.click(screen.getByRole('button', { name: 'Check this computer' }));
  expect(await screen.findByText('Runs are off.')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Check this computer' })).toBeEnabled();
  // Nothing ran yet, so the next start still offers it.
  expect(await backend.getSetting('onboarding.completed')).toBeNull();
});

it('leads to the setup questions, or closes for good', async () => {
  const backend = setup();
  const { unmount } = render(<FirstResult />);
  await openSamples();
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Answer setup questions' }));
  expect(useAppStore.getState().wizardOpen).toBe(true);
  expect(useAppStore.getState().firstResultOpen).toBe(false);
  expect(await backend.getSetting('onboarding.completed')).toBeNull();
  unmount();

  useAppStore.setState({ firstResultOpen: true, wizardOpen: false });
  render(<FirstResult />);
  const dialog = screen.getByRole('dialog', { name: 'First result' });
  // The answer from before is known, so the tasks open at once.
  await user.click(await within(dialog).findByRole('button', { name: 'Skip' }));
  await waitFor(() => expect(useAppStore.getState().firstResultOpen).toBe(false));
  expect(await backend.getSetting('onboarding.completed')).toBe('later');
  expect(await backend.listRuns()).toEqual([]);
});

it('asks for the work first and does a real task from it', async () => {
  const backend = setup({ tools: [tool('claude', true)] });
  render(<FirstResult />);
  const user = userEvent.setup();
  const next = await screen.findByRole('button', { name: 'Show me what it can do' });
  // Without an answer it says what is missing, and goes there.
  await user.click(next);
  expect(screen.getByRole('alert')).toHaveTextContent('Choose at least one kind of work');
  expect(screen.getByRole('button', { name: 'Office or administration' })).toHaveFocus();
  await user.click(screen.getByRole('button', { name: 'Salon, shop or restaurant' }));
  expect(screen.queryByRole('alert')).toBeNull();
  expect(await backend.getSetting(PERSONAL_SETTING)).toBeNull();
  await user.click(next);
  expect(
    await screen.findByRole('heading', { name: 'Try it with a real task' }),
  ).toHaveFocus();
  expect(JSON.parse((await backend.getSetting(PERSONAL_SETTING)) ?? '')).toMatchObject({
    roles: ['localBusiness'],
  });
  const text = screen.getByRole('textbox', { name: 'What the AI should do' });
  expect(text).toHaveTextContent('The soup was wonderful');
  await user.click(screen.getByRole('radio', { name: 'Answer a customer' }));
  expect(text).toHaveTextContent('Do you have the blue vase in large');
  expect(await backend.listRuns()).toEqual([]);

  await user.click(screen.getByRole('button', { name: 'Do it now' }));
  await screen.findByRole('heading', { name: 'Your first result' }, { timeout: 8000 });
  expect(screen.getByText(/to keep it as a workflow or to let it repeat/)).toBeVisible();
  // It leaves no workflow, and its helper can only read.
  expect(await names(backend)).not.toContain('Answer a customer');
  const [helper] = await backend.listAgentProfiles();
  expect(helper?.extraArgs).toContain('--strict-mcp-config');
  expect(await backend.getSetting('onboarding.completed')).toBe('later');
  await user.click(screen.getByRole('button', { name: 'Try another one' }));
  expect(screen.getByRole('radio', { name: 'Answer a review' })).toBeInTheDocument();
}, 15_000);

it('keeps what the person wrote while they look around', async () => {
  const backend = setup({ tools: [tool('claude', true)] });
  await backend.setSetting(
    PERSONAL_SETTING,
    serializePersonalProfile({ ...EMPTY_PROFILE, roles: ['localBusiness'] }),
  );
  render(<FirstResult />);
  const user = userEvent.setup();
  const box = (): HTMLElement =>
    screen.getByRole('textbox', { name: 'What the AI should do' });
  await screen.findByRole('heading', { name: 'Try it with a real task' });
  await user.clear(box());
  await user.type(box(), 'Answer my own guest');
  await user.click(screen.getByRole('radio', { name: 'Answer a customer' }));
  expect(box()).toHaveTextContent('Do you have the blue vase in large');
  await user.click(
    screen.getByRole('button', { name: 'Look at a folder or this computer' }),
  );
  await user.click(screen.getByRole('button', { name: 'Back' }));
  // The page is the one that was open, and each task has its own text.
  expect(screen.getByRole('radio', { name: 'Answer a customer' })).toBeChecked();
  await user.click(screen.getByRole('radio', { name: 'Answer a review' }));
  expect(box()).toHaveValue('Answer my own guest');
});

it('keeps what the person wrote while they connect an AI', async () => {
  const backend = setup({ tools: [] });
  await backend.setSetting(
    PERSONAL_SETTING,
    serializePersonalProfile({ ...EMPTY_PROFILE, roles: ['localBusiness'] }),
  );
  render(<FirstResult />);
  const user = userEvent.setup();
  const name = 'What the AI should do';
  await user.clear(await screen.findByRole('textbox', { name }));
  await user.type(screen.getByRole('textbox', { name }), 'Answer my own guest');
  await user.click(screen.getByRole('button', { name: 'Connect an AI' }));
  expect(useAppStore.getState()).toMatchObject({
    connectAiOpen: true,
    firstResultOpen: true,
  });
  expect(screen.getByRole('textbox', { name })).toHaveValue('Answer my own guest');

  // One that could change something does the task on Home, where its limits are shown.
  act(() => useAppStore.setState({ profiles: [createDefaultProfile('direct')] }));
  await user.click(screen.getByRole('button', { name: 'Go on at Home' }));
  await waitFor(() => expect(useAppStore.getState().firstResultOpen).toBe(false));
  expect(useAppStore.getState().homeTask).toBe('Answer my own guest');
});

it('begins with a text in the language of the person', async () => {
  const backend = setup({ tools: [tool('claude', true)] });
  await backend.setSetting(
    PERSONAL_SETTING,
    serializePersonalProfile({ ...EMPTY_PROFILE, roles: ['localBusiness'] }),
  );
  await setLanguage('nl');
  try {
    render(<FirstResult />);
    const box = await screen.findByRole('textbox');
    expect((box as HTMLTextAreaElement).value).toContain('De soep was heerlijk');
    expect((box as HTMLTextAreaElement).value).not.toMatch(/The soup|Write a/);
  } finally {
    await setLanguage('en');
  }
});

it('says it when the run was deleted meanwhile', async () => {
  const backend = setup();
  vi.spyOn(backend, 'getRun').mockResolvedValue(null);
  render(<FirstResult />);
  await openSamples();
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Check this computer' }));
  await screen.findByRole('heading', { name: 'It is not there any more' });
  expect(screen.queryByRole('progressbar')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Open in Runs' })).toBeNull();
  await user.click(screen.getByRole('button', { name: 'Choose again' }));
  expect(screen.getByRole('button', { name: 'Check this computer' })).toBeEnabled();
});

it('refuses a folder whose name could mean another one', async () => {
  setup({ tools: [tool('claude', true)] });
  render(<FirstResult />);
  await openSamples();
  await userEvent.type(screen.getByLabelText('Folder to explain'), '/home/me/shop ');
  expect(screen.getByText(/“shop ” begins or ends with a space/)).toBeVisible();
  expect(screen.getByRole('button', { name: 'Explain this project' })).toBeDisabled();
});

it('offers a way to an AI, and what works without one', async () => {
  setup();
  render(<FirstResult />);
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Sales' }));
  await user.click(screen.getByRole('button', { name: 'Show me what it can do' }));
  expect(
    await screen.findByRole('button', { name: 'Watch it catch a mistake' }),
  ).toBeEnabled();
  expect(screen.queryByRole('button', { name: 'Do it now' })).toBeNull();
  await user.click(screen.getByRole('button', { name: 'Connect an AI' }));
  expect(useAppStore.getState()).toMatchObject({
    connectAiOpen: true,
    firstResultOpen: true,
    wizardOpen: false,
  });
});
