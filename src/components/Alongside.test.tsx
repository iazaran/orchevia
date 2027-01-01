import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AlongsidePlan } from '../lib/alongside';
import * as access from '../lib/backend';
import { __setMockBackendForTests } from '../lib/backend';
import type { Notification } from '../lib/scheduler';
import type { Workflow } from '../lib/workflow';
import { useAppStore } from '../store';
import { expectNoAxeViolations } from '../test/axe';
import { AlongsideCard, AlongsideWindow } from './Alongside';
import { AutomationsView } from './AutomationsView';
import { ConfirmHost } from './ConfirmDialog';
import { InboxView } from './InboxView';

let backend: ReturnType<typeof __setMockBackendForTests>;
const pristine = useAppStore.getState();
const at = { x: 0, y: 0 };

const FILES: Workflow = {
  schemaVersion: 6,
  id: 'files',
  name: 'File the invoices',
  inputs: [{ name: 'fileNames', label: 'Files' }],
  nodes: [
    { id: 'start', type: 'start', label: 'Start', position: at, config: {} },
    {
      id: 'save',
      type: 'file',
      label: 'Write the note',
      position: at,
      config: {
        file: {
          action: 'save',
          path: '/work/done/{{input.fileNames}}.txt',
          text: 'Received: {{input.fileNames}}',
        },
      },
    },
    { id: 'end', type: 'end', label: 'End', position: at, config: {} },
  ],
  edges: [
    { id: 'a', source: 'start', target: 'save' },
    { id: 'b', source: 'save', target: 'end' },
  ],
};
const PLAN: AlongsidePlan = {
  workflowId: 'files',
  watcher: {
    id: 'alongside',
    name: 'New files',
    workflowId: 'files',
    kind: 'folderChanged',
    repoDir: '/work/in',
    checkIntervalSecs: 60,
    enabled: false,
    inputs: {},
  },
  inputs: {},
  compare: {},
  days: 7,
  waitHours: 48,
  maxAttempts: 50,
  tell: 'end',
};

beforeEach(async () => {
  localStorage.clear();
  vi.restoreAllMocks();
  useAppStore.setState(pristine, true);
  backend = __setMockBackendForTests();
  backend.alongside.demo = false;
  await backend.saveWorkflow(FILES);
  await act(() => useAppStore.getState().refreshWorkflows());
});

const button = (name: string | RegExp): HTMLElement =>
  screen.getByRole('button', { name });
/** As the app does: the window is there as long as the store says so. */
function Host({ page }: { page?: React.JSX.Element }): React.JSX.Element {
  const target = useAppStore((s) => s.alongside);
  return (
    <>
      {page}
      {target && <AlongsideWindow key={target.kind} target={target} />}
      <ConfirmHost />
    </>
  );
}
async function begin(plan = PLAN): Promise<string> {
  const terms = await backend.alongsideTerms(plan);
  expect(terms.problems).toEqual([]);
  const { observation } = await backend.startAlongside(
    terms.plan,
    terms.fingerprint,
    false,
  );
  return observation.id;
}
/** New files, until there is a suggestion for each. */
async function arrive(id: string, ...names: string[]): Promise<void> {
  for (const name of names) backend.alongside.arrive('files', { name });
  await vi.waitFor(async () => {
    const { items = [] } = (await backend.getAlongside(id)) ?? {};
    expect(items.map(({ state }) => state)).toEqual(names.map(() => 'ready'));
  });
}
async function see(id: string, page?: React.JSX.Element): Promise<void> {
  await act(() => useAppStore.getState().refreshObservations());
  useAppStore.getState().setAlongside({ kind: 'see', id });
  render(<Host {...(page && { page })} />);
  await screen.findByRole('heading', { name: /^Alongside you: / });
}
const openItem = (name: string): Promise<void> => userEvent.click(screen.getByText(name));
const outside = async (): Promise<number> =>
  (await backend.listOutsideActions({})).length;

describe('the yes', () => {
  it('names everything first, and nothing begins before it', async () => {
    useAppStore.getState().setAlongside({ kind: 'begin', workflowId: 'files' });
    render(<Host />);
    expect(await screen.findByText(/It sends and changes nothing/)).toBeVisible();
    // The workflow reads names of files, so that is chosen. No place of the
    // person is.
    expect(button(/^A folder/)).toHaveAttribute('aria-pressed', 'true');
    for (const box of screen.getAllByRole('checkbox')) expect(box).not.toBeChecked();
    await userEvent.click(button('See what you agree to'));
    expect(await screen.findByRole('alert')).toHaveTextContent(/folder/i);

    await userEvent.type(screen.getByLabelText('Folder to watch'), '/work/in');
    await userEvent.click(screen.getByLabelText('In the files that I save in a folder'));
    await userEvent.type(screen.getByLabelText('Folder with your results'), '/work/done');
    await userEvent.click(button('See what you agree to'));
    const reads = await screen.findByText(
      /new and changed files in the folder \/work\/in/i,
    );
    expect(reads).toBeVisible();
    expect(screen.getByText(/in the folder \/work\/done, to see what/)).toBeVisible();
    expect(screen.getByText(/^No AI/)).toBeVisible();
    expect(screen.getByText(/“Write the note”/)).toBeVisible();
    expect(screen.getByText(/ends by itself after a week/)).toBeVisible();
    expect(screen.getByText(/no permission to act/)).toBeVisible();
    await expectNoAxeViolations(document.body);
    expect(await backend.listAlongside()).toEqual([]);

    await userEvent.click(button('Yes, work alongside me'));
    expect(await screen.findByText('Nothing new came yet')).toBeVisible();
    const [glance] = await backend.listAlongside();
    expect(glance?.observation).toMatchObject({
      stage: 'running',
      plan: { compare: { folder: '/work/done' }, days: 7 },
    });
    // It is no automation.
    expect(await backend.listWatchers()).toEqual([]);
  });

  it('shows the terms anew when something changed after they were read', async () => {
    useAppStore.getState().setAlongside({
      kind: 'begin',
      workflowId: 'files',
      watcher: { kind: 'folderChanged', repoDir: '/work/in' },
    });
    render(<Host />);
    await userEvent.click(await screen.findByRole('button', { name: /See what you/ }));
    await screen.findByText(/ends by itself/);
    const [save] = FILES.nodes.filter(({ id }) => id === 'save');
    await backend.saveWorkflow({
      ...FILES,
      nodes: FILES.nodes.map((node) =>
        node === save ? { ...node, label: 'Write another note' } : node,
      ),
    });
    await userEvent.click(button('Yes, work alongside me'));
    expect(await screen.findByText(/changed meanwhile/)).toBeVisible();
    expect(await screen.findByText(/“Write another note”/)).toBeVisible();
    expect(await backend.listAlongside()).toEqual([]);
  });

  it('names a comparison that began on another device before it deletes that', async () => {
    useAppStore.getState().setAlongside({
      kind: 'begin',
      workflowId: 'files',
      watcher: { kind: 'folderChanged', repoDir: '/work/in' },
    });
    render(<Host />);
    await userEvent.click(await screen.findByRole('button', { name: /See what you/ }));
    await screen.findByText(/ends by itself/);
    expect(screen.queryByText('There is a comparison from before')).toBeNull();
    const id = await begin();
    await arrive(id, 'anna.pdf');
    await userEvent.click(button('Yes, work alongside me'));
    expect(await screen.findByText(/changed meanwhile/)).toBeVisible();
    expect(await screen.findByText('There is a comparison from before')).toBeVisible();
    expect(screen.getByRole('radio', { name: /^Go on with it/ })).toBeChecked();
    await userEvent.click(button('Yes, work alongside me'));
    expect(await screen.findByText('anna.pdf')).toBeVisible();
    expect(await backend.listAlongside()).toMatchObject([{ observation: { id } }]);
  });

  it('is only for somebody with full access', async () => {
    vi.spyOn(access, 'mayEdit').mockReturnValue(false);
    useAppStore.getState().setAlongside({ kind: 'begin', workflowId: 'files' });
    expect(useAppStore.getState().alongside).toBeNull();
    const id = await begin();
    useAppStore.getState().setAlongside({ kind: 'see', id });
    expect(useAppStore.getState().alongside).toEqual({ kind: 'see', id });
  });
});

describe('the comparison', () => {
  it('takes one tap for what cannot be seen', async () => {
    const id = await begin();
    await arrive(id, 'anna.pdf', 'ben.pdf', 'cleo.pdf');
    await see(id);
    expect(await screen.findByText('Nothing is compared yet.')).toBeVisible();
    expect(screen.getByText(/3 items need a word from you/)).toBeVisible();

    await openItem('anna.pdf');
    expect(screen.getByText('Received: anna.pdf')).toBeVisible();
    await userEvent.click(button('I did the same'));
    expect(await screen.findByText(/In the one case so far/)).toBeVisible();
    await openItem('anna.pdf');

    await openItem('ben.pdf');
    await userEvent.click(button('I did it differently'));
    const field = screen.getByLabelText(/What did you do\?/);
    expect(field).toHaveFocus();
    await userEvent.type(field, 'Paid at once');
    await userEvent.click(button('Save'));
    expect(await screen.findByText('Paid at once')).toBeVisible();
    // Their version is the right one of the example.
    await userEvent.click(button('Keep as an example'));
    expect(await screen.findByText(/^Kept as an example/)).toBeVisible();
    const [example] = await backend.listExamples('files');
    expect(JSON.stringify(example?.expected)).toContain('Paid at once');
    await openItem('ben.pdf');

    await openItem('cleo.pdf');
    await userEvent.click(button('I did nothing'));
    expect(
      await screen.findByText('In 2 of 3 cases it would have done something else.'),
    ).toBeVisible();
    await userEvent.click(button('False alarms (1)'));
    expect(screen.queryByText('ben.pdf')).toBeNull();
    // An answer can be taken back.
    await userEvent.click(button('Take my answer back'));
    expect(await screen.findByText(/1 item needs a word from you/)).toBeVisible();
    await expectNoAxeViolations(document.body);
    expect(await outside()).toBe(0);
  });

  it('shows the difference to a file that was found', async () => {
    const id = await begin({ ...PLAN, compare: { folder: '/work/results' } });
    await arrive(id, 'anna.pdf');
    const [item] = (await backend.getAlongside(id))?.items ?? [];
    backend.alongside.found(item?.id ?? '', {
      kind: 'file',
      what: 'You saved anna.pdf.txt',
      text: 'Received and paid',
      place: '/work/results/anna.pdf.txt',
    });
    await see(id);
    await openItem('anna.pdf');
    expect(screen.getByText('Received and paid')).toBeVisible();
    expect(screen.getByText('Received: anna.pdf')).toBeVisible();
    await userEvent.click(button('For me it is the same'));
    expect(await screen.findByText(/would have done the same as you/)).toBeVisible();
  });

  it('stops and keeps it, and deletes it only after a question', async () => {
    const id = await begin();
    await arrive(id, 'anna.pdf');
    await see(id);
    await userEvent.click(button('Stop'));
    expect(await screen.findByText(/It stopped today\./)).toBeVisible();
    expect(screen.getByText('anna.pdf')).toBeVisible();
    await userEvent.click(button('Delete all of it'));
    const ask = await screen.findByRole('alertdialog', {
      name: 'Delete this comparison?',
    });
    expect(await backend.listAlongside()).toHaveLength(1);
    await userEvent.click(within(ask).getByRole('button', { name: 'Delete all of it' }));
    await waitFor(() => expect(useAppStore.getState().alongside).toBeNull());
    expect(await backend.listAlongside()).toEqual([]);
  });

  it('asks whether it goes on when the workflow is another one', async () => {
    const id = await begin();
    await arrive(id, 'anna.pdf');
    await backend.saveWorkflow({
      ...FILES,
      nodes: FILES.nodes.map((node) =>
        node.id === 'save' ? { ...node, label: 'Write it down' } : node,
      ),
    });
    await act(() => useAppStore.getState().refreshWorkflows());
    await see(id);
    await userEvent.click(await screen.findByRole('button', { name: /Look at it/ }));
    expect(await screen.findByText(/“Write it down”/)).toBeVisible();
    expect(await screen.findByRole('radio', { name: /^Go on with it/ })).toBeChecked();
    await userEvent.click(button('Yes, work alongside me'));
    await openItem(await screen.findByText('anna.pdf').then(() => 'anna.pdf'));
    expect(screen.getByText(/before you changed the workflow\. It counts/)).toBeVisible();
    const [glance] = await backend.listAlongside();
    expect(glance).toMatchObject({
      observation: { id, version: 2, stage: 'running' },
      counts: { items: 0, earlier: 1 },
    });
  });

  it('takes pasted texts', async () => {
    const { watcher: _none, ...rest } = PLAN;
    const id = await begin({ ...rest, paste: 'fileNames' });
    await see(id);
    await userEvent.type(screen.getByLabelText('Paste a new text'), 'dora.pdf');
    await userEvent.click(button('Prepare a suggestion'));
    expect(await screen.findByText('dora.pdf')).toBeVisible();
    expect(screen.getByLabelText('Paste a new text')).toHaveValue('');
  });

  it('lets somebody who may only view look, and nothing else', async () => {
    const id = await begin();
    await arrive(id, 'anna.pdf');
    vi.spyOn(access, 'mayEdit').mockReturnValue(false);
    vi.spyOn(access, 'mayRun').mockReturnValue(false);
    await see(id);
    await openItem('anna.pdf');
    const footer = document.querySelector<HTMLElement>('.modal-footer');
    expect(within(footer ?? document.body).getAllByRole('button')).toHaveLength(1);
    expect(screen.queryByRole('button', { name: /^I did/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /example/ })).toBeNull();
  });
});

describe('turning it on', () => {
  async function turnOn(): Promise<string> {
    const id = await begin();
    await arrive(id, 'anna.pdf');
    const [item] = (await backend.getAlongside(id))?.items ?? [];
    await backend.answerAlongside(id, item?.id ?? '', { say: 'nothing' });
    await act(() => useAppStore.getState().refreshAutomations());
    await see(id, <AutomationsView />);
    await userEvent.click(button('Turn it on…'));
    const ask = await screen.findByRole('alertdialog', {
      name: /^Turn “File the invoices”/,
    });
    expect(ask).toHaveTextContent('it would have done something else');
    expect(ask).toHaveTextContent('gave it no permission');
    expect(await backend.listWatchers()).toEqual([]);
    await userEvent.click(within(ask).getByRole('button', { name: 'Open the form' }));
    // The normal form, with the place that it looked at.
    expect(await screen.findByLabelText('Folder to watch')).toHaveValue('/work/in');
    expect(await backend.listWatchers()).toEqual([]);
    const save = button('Save automation');
    await waitFor(() => expect(save).toBeEnabled());
    await userEvent.click(save);
    return id;
  }

  it('is a step of its own, and what came meanwhile is done', async () => {
    const id = await turnOn();
    await screen.findByRole('dialog', { name: 'What came during the comparison' });
    // Until there is an answer, it works with nothing.
    expect(await backend.listWatchers()).toMatchObject([{ enabled: false }]);
    await userEvent.click(button('They are done'));
    expect(await screen.findByText(/works with what comes from now on/)).toBeVisible();
    const [watcher] = await backend.listWatchers();
    expect(watcher).toMatchObject({ enabled: true, repoDir: '/work/in' });
    const seen = await backend.getAlongside(id);
    expect(seen?.observation).toMatchObject({ stage: 'stopped', turnedOn: watcher?.id });
    expect(await screen.findByText(/You turned it on/)).toBeVisible();
  });

  it('works with what came meanwhile only when the person says so', async () => {
    await turnOn();
    await screen.findByRole('dialog', { name: 'What came during the comparison' });
    const work = vi.spyOn(backend, 'handOverAlongside');
    await userEvent.click(button('Work with them now'));
    expect(await screen.findByText(/It works now with what came/)).toBeVisible();
    expect(work).toHaveBeenCalledWith(expect.any(String), expect.any(String), true);
    expect(await backend.listWatchers()).toMatchObject([{ enabled: true }]);
  });

  it('stays off when it cannot be turned on, and nobody is stuck in the question', async () => {
    await turnOn();
    await screen.findByRole('dialog', { name: 'What came during the comparison' });
    vi.spyOn(backend, 'handOverAlongside').mockRejectedValue(
      new Error('Allow it first.'),
    );
    await userEvent.click(button('They are done'));
    expect(await screen.findByText('Allow it first.')).toBeVisible();
    await userEvent.keyboard('{Escape}');
    expect(await screen.findByText(/It is off\.$/)).toBeVisible();
    expect(screen.queryByRole('dialog', { name: /^What came during/ })).toBeNull();
    expect(await backend.listWatchers()).toMatchObject([{ enabled: false }]);
  });
});

describe('where it is seen', () => {
  it('has one line on the page of its workflow and in the list of automations', async () => {
    const id = await begin();
    await arrive(id, 'anna.pdf');
    await act(() => useAppStore.getState().refreshObservations());
    const { unmount } = render(<AlongsideCard workflowId="files" />);
    expect(screen.getByText(/^Working alongside you until /)).toHaveTextContent(
      '1 suggestion, 0 compared.',
    );
    await userEvent.click(button('Compare: File the invoices'));
    expect(useAppStore.getState().alongside).toEqual({ kind: 'see', id });
    unmount();
    render(<AlongsideCard workflowId="another" />);
    expect(screen.queryByText(/Working alongside/)).toBeNull();
    render(<AutomationsView />);
    expect(await screen.findByText('Working alongside you (1)')).toBeVisible();
  });

  it('is offered in the form of a new watcher', async () => {
    useAppStore.getState().setPendingAutomation({
      kind: 'watcher',
      workflowId: 'files',
      preset: { kind: 'folderChanged', repoDir: '/work/in' },
    });
    render(<AutomationsView />);
    await userEvent.click(
      await screen.findByRole('button', { name: 'Work alongside me' }),
    );
    expect(useAppStore.getState().alongside).toMatchObject({
      kind: 'begin',
      workflowId: 'files',
      watcher: { kind: 'folderChanged', repoDir: '/work/in' },
    });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('is quiet: its line waits in the Inbox and does not pop up', async () => {
    const note = (id: number, kind: string): Notification => ({
      id,
      kind,
      title: kind,
      body: 'The comparison is ready.',
      read: false,
      createdAt: new Date().toISOString(),
    });
    const list = vi.spyOn(backend, 'listNotifications').mockResolvedValue([]);
    await useAppStore.getState().refreshNotifications();
    list.mockResolvedValue([note(2, 'failure'), note(1, 'alongside')]);
    await useAppStore.getState().refreshNotifications();
    expect(useAppStore.getState().notifications).toHaveLength(2);
    expect(useAppStore.getState().uiNotices.map(({ content }) => content)).toEqual([
      'failure: The comparison is ready.',
    ]);
  });

  it('opens from its line in the Inbox', async () => {
    const id = await begin();
    await act(() => useAppStore.getState().refreshObservations());
    useAppStore.setState({
      notifications: [
        {
          id: 1,
          kind: 'alongside',
          title: 'Alongside you: File the invoices',
          body: 'The comparison is ready. 1 item: 1 the same.',
          read: false,
          createdAt: new Date().toISOString(),
        },
      ],
    });
    render(<InboxView />);
    await userEvent.click(button('Compare'));
    expect(useAppStore.getState().alongside).toEqual({ kind: 'see', id });
  });
});
