import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';
import { App } from '../App';
import { __setMockBackendForTests } from '../lib/backend';
import type { StoredRun } from '../lib/workflow';
import { useAppStore } from '../store';
import { expectNoAxeViolations } from '../test/axe';
import { AutomationsView } from './AutomationsView';
import { ConfirmHost } from './ConfirmDialog';
import { HomeView } from './HomeView';
import { InboxView } from './InboxView';
import { Lookout } from './Lookout';

let backend: ReturnType<typeof __setMockBackendForTests>;
const pristine = useAppStore.getState();
const FOLDER = '/home/ana/Downloads';
const SITE = 'https://news.example.com';

beforeEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
  useAppStore.setState(pristine, true);
  backend = __setMockBackendForTests();
  backend.lookouts.demo = false;
});

const button = (name: string | RegExp): HTMLElement =>
  screen.getByRole('button', { name });
/** The sentence that answers the last look. */
const news = (): string => document.querySelector('.lookout-news')?.textContent ?? '';
const names = (label: string): (string | undefined)[] =>
  within(screen.getByRole('list', { name: label }))
    .getAllByRole('listitem')
    .map((item) => item.querySelector('.seen-name')?.textContent);
/** As the app does: the window is there as long as the store says so. */
function Host(): React.JSX.Element {
  const target = useAppStore((s) => s.lookout);
  return (
    <>
      {target && <Lookout key={target.kind} target={target} />}
      <ConfirmHost />
    </>
  );
}
async function openAt(place = FOLDER, kind: 'folder' | 'feed' = 'folder'): Promise<void> {
  useAppStore.getState().setLookout({ kind, place });
  render(<Host />);
  await screen.findByRole('button', { name: 'Look again' });
}
async function lookAgain(): Promise<void> {
  const before = (await backend.listLookouts())[0]?.lookedAt;
  // Two looks in the same millisecond could not be told apart here.
  await act(() => new Promise((resolve) => setTimeout(resolve, 3)));
  await userEvent.click(button('Look again'));
  await waitFor(async () => {
    expect((await backend.listLookouts())[0]?.lookedAt).not.toBe(before);
    expect(button('Look again')).toBeEnabled();
  });
}

it('A1: shows new names in an empty folder without AI or account', async () => {
  useAppStore.getState().setLookout({ kind: 'folder' });
  render(<Host />);
  expect(screen.getByText(/It never opens, moves or changes your files/)).toBeVisible();
  const field = screen.getByLabelText('Folder');
  expect(button('Show what is there')).toBeDisabled();
  await userEvent.type(field, `${FOLDER}{Enter}`);
  expect(await screen.findByText('This folder is empty.')).toBeVisible();
  expect(screen.queryByText(/now knows these files/)).toBeNull();
  expect(screen.getByText(/let Orchevia tell you when something comes/)).toBeVisible();
  // The button that was used is gone: the focus stays in the window.
  const title = screen.getByRole('heading', { name: 'Downloads' });
  expect(title).toHaveFocus();
  // The space beside the title is on the side of the button that closes the
  // window, also when the name is written in the other direction.
  expect(title).not.toHaveAttribute('dir');
  expect(title.querySelector('bdi')).toHaveAttribute('dir', 'auto');

  backend.lookouts.add('folder', FOLDER, 'menu.txt');
  backend.lookouts.add('folder', FOLDER, 'Gäste.csv');
  await lookAgain();
  expect(news()).toMatch(/^2 new files since .+\.$/);
  expect(names('New files')).toEqual(['Gäste.csv', 'menu.txt']);
  expect(await backend.listWatchers()).toEqual([]);
  expect(await backend.listAgentProfiles()).toEqual([]);
});

it('A2: says that nothing is new, and then only what is', async () => {
  backend.lookouts.add('folder', FOLDER, 'menu.txt');
  await openAt();
  expect(news()).toBe('There is 1 file.');
  await lookAgain();
  expect(news()).toMatch(/^Nothing new since .+\.$/);
  backend.lookouts.add('folder', FOLDER, 'plan.txt');
  await lookAgain();
  expect(news()).toMatch(/^1 new file since /);
  expect(names('New files')).toEqual(['plan.txt']);
  await lookAgain();
  expect(news()).toMatch(/^Nothing new since /);
  // It is still said what was new before.
  expect(screen.getByText(/^1 file was new at /)).toBeVisible();
  // A known name with another content.
  backend.lookouts.add('folder', FOLDER, 'menu.txt');
  await lookAgain();
  expect(names('New files')).toEqual(['menu.txt']);
  expect(screen.getByText('New version')).toBeVisible();
});

it('A3: a pause shows what came and follows the choice, never twice', async () => {
  await openAt();
  await userEvent.click(button('Tell me when something new comes'));
  const toggle = await screen.findByRole('switch', { name: /in Downloads$/ });
  expect(toggle).toBeChecked();
  expect(screen.getByText(/Orchevia looks here every minute/)).toBeVisible();
  expect(screen.getByText(/The computer has to be on with Orchevia open/)).toBeVisible();
  await userEvent.click(toggle);
  expect(await screen.findByText(/^Paused\. Orchevia does not look/)).toBeVisible();

  backend.lookouts.add('folder', FOLDER, 'notes.txt');
  await lookAgain();
  expect(news()).toBe('1 file came while this was paused.');
  await userEvent.click(screen.getByRole('switch', { name: /in Downloads$/ }));
  const question = within(
    await screen.findByRole('dialog', { name: '1 file came while this was paused.' }),
  );
  expect(question.getByText('notes.txt')).toBeVisible();
  expect(question.getByRole('button', { name: 'Start from now' })).toBeEnabled();
  await userEvent.click(question.getByRole('button', { name: 'Tell me about it' }));
  expect(await screen.findByText('It comes to your Inbox now.')).toBeVisible();
  await waitFor(async () => {
    const inbox = await backend.listNotifications();
    expect(inbox.map(({ title, body }) => [title, body])).toEqual([
      ['New in Downloads', 'notes.txt'],
    ]);
  });
  await lookAgain();
  expect(news()).toMatch(/^Nothing new since /);
  expect(await backend.listNotifications()).toHaveLength(1);
});

it('starts from now, or stays paused, when the person says so', async () => {
  await openAt();
  await userEvent.click(button('Tell me when something new comes'));
  const toggle = (): HTMLElement => screen.getByRole('switch', { name: /in Downloads$/ });
  await waitFor(() => expect(toggle()).toBeEnabled());
  await userEvent.click(toggle());
  await waitFor(() => expect(toggle()).not.toBeChecked());
  backend.lookouts.add('folder', FOLDER, 'a.txt');
  backend.lookouts.add('folder', FOLDER, 'b.txt');

  await waitFor(() => expect(toggle()).toBeEnabled());
  await userEvent.click(toggle());
  await userEvent.click(await screen.findByRole('button', { name: 'Keep it paused' }));
  expect(toggle()).not.toBeChecked();
  expect((await backend.listWatchers())[0]?.enabled).toBe(false);

  await userEvent.click(toggle());
  expect(await screen.findByText('2 files came while this was paused.')).toBeVisible();
  await userEvent.click(button('Start from now'));
  await waitFor(() => expect(toggle()).toBeChecked());
  await lookAgain();
  expect(news()).toMatch(/^Nothing new since /);
  expect(await backend.listNotifications()).toEqual([]);
});

it('keeps the new files on the page when somebody wants to be told', async () => {
  await openAt();
  expect(screen.getByText(/Look again later/)).toBeVisible();
  backend.lookouts.add('folder', FOLDER, 'plan.txt');
  await lookAgain();
  const said = news();
  button('Tell me when something new comes').focus();
  await userEvent.keyboard('{Enter}');
  // The button becomes what it did, and the keyboard is on it.
  const toggle = await screen.findByRole('switch', { name: /in Downloads$/ });
  expect(toggle).toBeChecked();
  await waitFor(() => expect(toggle).toHaveFocus());
  expect(screen.queryByRole('button', { name: /^Tell me when/ })).toBeNull();
  expect(names('New files')).toEqual(['plan.txt']);
  expect(news()).toBe(said);
});

it('never replaces a newer look with what a setting knew when it was saved', async () => {
  backend.lookouts.add('folder', FOLDER, 'menu.txt');
  await openAt();
  const real = backend.repeatLookout.bind(backend);
  let store = (): void => undefined;
  vi.spyOn(backend, 'repeatLookout').mockImplementation(async (kind, place) => {
    await new Promise<void>((resolve) => (store = resolve));
    return real(kind, place);
  });
  await userEvent.click(button('Tell me when something new comes'));
  // Looking now could end with the setting of before.
  expect(button('Look again')).toBeDisabled();
  // Another place can be opened, and it stays open.
  await userEvent.click(button('Choose another folder'));
  await userEvent.clear(screen.getByLabelText('Folder'));
  await userEvent.type(screen.getByLabelText('Folder'), '/home/ana/Letters{Enter}');
  expect(await screen.findByRole('heading', { name: 'Letters' })).toBeVisible();
  await act(async () => {
    store();
    await new Promise((resolve) => setTimeout(resolve, 5));
  });
  expect(screen.getByRole('heading', { name: 'Letters' })).toBeVisible();
  expect(button('Tell me when something new comes')).toBeEnabled();
  expect(button('Look again')).toBeEnabled();
});

it('adds a saved setting to the newest look at the same place', async () => {
  backend.lookouts.add('folder', FOLDER, 'menu.txt');
  await openAt();
  const real = backend.repeatLookout.bind(backend);
  let store = (): void => undefined;
  vi.spyOn(backend, 'repeatLookout').mockImplementation(async (kind, place) => {
    await new Promise<void>((resolve) => (store = resolve));
    return real(kind, place);
  });
  await userEvent.click(button('Tell me when something new comes'));
  await userEvent.click(button('Choose another folder'));
  backend.lookouts.add('folder', FOLDER, 'plan.txt');
  await userEvent.type(screen.getByLabelText('Folder'), `${FOLDER}{Enter}`);
  expect(await screen.findByText(/^1 new file since /)).toBeVisible();
  await act(async () => {
    store();
    await new Promise((resolve) => setTimeout(resolve, 5));
  });
  expect(await screen.findByRole('switch', { name: /in Downloads$/ })).toBeChecked();
  expect(news()).toMatch(/^1 new file since /);
  expect(names('New files')).toEqual(['plan.txt']);
});

it('tells who watches an empty folder what happens next', async () => {
  await openAt();
  await userEvent.click(button('Tell me when something new comes'));
  await screen.findByRole('switch', { name: /in Downloads$/ });
  expect(news()).toBe('This folder is empty.');
  expect(screen.getByText('Orchevia tells you when something comes.')).toBeVisible();
});

it('makes one automation, also after a double click', async () => {
  await openAt();
  await userEvent.dblClick(button('Tell me when something new comes'));
  await screen.findByRole('switch', { name: /in Downloads$/ });
  expect(await backend.listWatchers()).toHaveLength(1);
  await userEvent.click(button('Open its workflow'));
  expect(useAppStore.getState()).toMatchObject({ view: 'workflows', lookout: null });
});

it('shows headlines with their links, and opens one after asking', async () => {
  backend.lookouts.demo = true;
  useAppStore.getState().setLookout({ kind: 'feed' });
  render(<Host />);
  await userEvent.type(
    screen.getByLabelText('Address of a website or feed'),
    'news.example.com{Enter}',
  );
  expect(await screen.findByText('There are 3 headlines.')).toBeVisible();
  const open = vi.spyOn(backend, 'openLink').mockResolvedValue();
  await userEvent.click(screen.getByRole('link', { name: /station square/ }));
  expect(open).not.toHaveBeenCalled();
  await userEvent.click(button('Open in browser'));
  expect(open).toHaveBeenCalledWith('https://news.example.com/news/3');
  await lookAgain();
  expect(news()).toMatch(/^1 new headline since /);
  expect(screen.getByText(/Orchevia then looks every 15 minutes/)).toBeVisible();
});

it('says why a place does not answer, and keeps what it knows', async () => {
  backend.lookouts.add('folder', FOLDER, 'menu.txt');
  await openAt();
  backend.lookouts.broken.set(FOLDER, 'Orchevia cannot find the folder Downloads.');
  await userEvent.click(button('Look again'));
  expect(await screen.findByRole('alert')).toHaveTextContent('cannot find the folder');
  backend.lookouts.broken.clear();
  await lookAgain();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(news()).toMatch(/^Nothing new since /);
});

it('lists the places from before and forgets one', async () => {
  await backend.lookForNew('folder', FOLDER);
  await backend.lookForNew('folder', '/home/ana/Scans');
  await backend.lookForNew('feed', SITE);
  useAppStore.getState().setLookout({ kind: 'folder' });
  render(<Host />);
  expect(await screen.findByText('Scans')).toBeVisible();
  expect(screen.queryByText('news.example.com')).toBeNull();
  await userEvent.click(button("Take 'Scans' off this list"));
  await waitFor(() => expect(screen.queryByText('Scans')).toBeNull());
  await userEvent.click(button(/^Downloads/));
  expect(await screen.findByText(/^Nothing new since /)).toBeVisible();
});

it('asks the same question in Automations', async () => {
  await backend.lookForNew('feed', SITE);
  const { watcherId } = await backend.repeatLookout('feed', SITE);
  const [watcher] = await backend.listWatchers();
  if (watcher === undefined) throw new Error('fixture');
  await backend.saveWatcher({ ...watcher, enabled: false });
  backend.lookouts.add('feed', SITE, 'Late trains');
  await useAppStore.getState().refreshAll();
  render(<AutomationsView />);
  expect(screen.getByText(/^Nothing is lost in a pause\./)).toBeVisible();
  const toggle = screen.getByRole('switch', { name: /^Run automation/ });
  await userEvent.click(toggle);
  expect(await screen.findByText('1 headline came while this was paused.')).toBeVisible();
  await userEvent.click(button('Tell me about it'));
  await waitFor(() => expect(toggle).toBeChecked());
  await waitFor(async () => {
    expect((await backend.listNotifications())[0]?.body).toBe('Late trains');
  });

  // Nothing came: it goes on without a question.
  const now = (await backend.listWatchers()).find((one) => one.id === watcherId);
  if (now === undefined) throw new Error('fixture');
  await userEvent.click(toggle);
  await waitFor(() => expect(toggle).not.toBeChecked());
  await userEvent.click(toggle);
  await waitFor(() => expect(toggle).toBeChecked());
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('resumes on a computer with an older version as before', async () => {
  await backend.lookForNew('folder', FOLDER);
  await backend.repeatLookout('folder', FOLDER);
  const [watcher] = await backend.listWatchers();
  if (watcher === undefined) throw new Error('fixture');
  await backend.saveWatcher({ ...watcher, enabled: false });
  await useAppStore.getState().refreshAll();
  vi.spyOn(backend, 'missedByWatcher').mockRejectedValue(
    new Error('This action requires the desktop app.'),
  );
  render(<AutomationsView />);
  await userEvent.click(screen.getByRole('switch', { name: /^Run automation/ }));
  await waitFor(async () => {
    expect((await backend.listWatchers())[0]?.enabled).toBe(true);
  });
});

it('keeps the lines of a message and opens only whole addresses', async () => {
  await backend.lookForNew('feed', SITE);
  useAppStore.setState({
    notifications: [
      {
        id: 1,
        kind: 'message',
        title: 'New in news.example.com',
        body: 'Late <b>trains</b>\nhttps://a.example/1\njavascript:alert(1)',
        createdAt: new Date().toISOString(),
        read: false,
      },
    ],
  });
  render(<InboxView />);
  expect(screen.getByText('Late <b>trains</b>')).toBeVisible();
  expect(screen.getAllByRole('link').map((link) => link.textContent)).toEqual([
    'https://a.example/1',
  ]);
});

it('is on Home for people who start, and in the search later', async () => {
  await backend.setSetting('onboarding.completed', '1');
  render(<App />);
  const card = await screen.findByRole('button', { name: /^Collect new headlines/ });
  await userEvent.click(card);
  expect(screen.getByRole('dialog', { name: 'Collect new headlines' })).toBeVisible();
  await userEvent.keyboard('{Escape}');
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  await userEvent.keyboard('{Control>}k{/Control}');
  await userEvent.type(await screen.findByRole('combobox'), 'new in a folder{Enter}');
  expect(
    await screen.findByRole('dialog', { name: 'Show what is new in a folder' }),
  ).toBeVisible();
});

it('leaves the Home of people who already work with Orchevia alone', async () => {
  const [workflow] = await backend.listWorkflows();
  const run = (number: number): StoredRun => ({
    id: `run-${String(number)}`,
    workflowId: workflow?.id ?? '',
    status: 'succeeded',
    startedAt: new Date().toISOString(),
    inputs: {},
  });
  useAppStore.setState({ runs: [run(1)] });
  const { rerender } = render(<HomeView />);
  expect(button(/^Collect new headlines/)).toBeVisible();
  act(() => {
    useAppStore.setState({ runs: Array.from({ length: 10 }, (_, n) => run(n)) });
  });
  rerender(<HomeView />);
  expect(screen.queryByRole('button', { name: /^Collect new headlines/ })).toBeNull();
});

it('starts from the first screen, which is over then', async () => {
  render(<App />);
  const offer = await screen.findByRole('dialog', { name: 'First result' });
  await userEvent.click(
    await within(offer).findByRole('button', { name: 'Something else' }),
  );
  await userEvent.click(
    within(offer).getByRole('button', { name: 'Show me what it can do' }),
  );
  await userEvent.click(
    await within(offer).findByRole('button', { name: 'Show what is new in a folder' }),
  );
  expect(
    await screen.findByRole('dialog', { name: 'Show what is new in a folder' }),
  ).toBeVisible();
  expect(screen.queryByRole('dialog', { name: 'First result' })).toBeNull();
  expect(await backend.getSetting('onboarding.completed')).toBe('later');
});

it('has no accessibility problems in any part', async () => {
  backend.lookouts.demo = true;
  await openAt();
  await expectNoAxeViolations();
  await lookAgain();
  await userEvent.click(button('Tell me when something new comes'));
  const toggle = await screen.findByRole('switch', { name: /in Downloads$/ });
  await waitFor(() => expect(toggle).toBeEnabled());
  await expectNoAxeViolations();
  await userEvent.click(toggle);
  await waitFor(() => expect(toggle).not.toBeChecked());
  await waitFor(() => expect(toggle).toBeEnabled());
  await userEvent.click(toggle);
  await screen.findByRole('button', { name: 'Start from now' });
  await expectNoAxeViolations();
});

it('never resumes a changed watcher with the answer for the old one', async () => {
  await backend.lookForNew('feed', SITE);
  await backend.repeatLookout('feed', SITE);
  const [watcher] = await backend.listWatchers();
  if (!watcher) throw new Error('fixture');
  const paused = await backend.saveWatcher({ ...watcher, enabled: false });
  backend.lookouts.add('feed', SITE, 'Late trains');
  await useAppStore.getState().refreshAll();
  render(<AutomationsView />);
  await userEvent.click(screen.getByRole('switch', { name: /^Run automation/ }));
  await screen.findByText('1 headline came while this was paused.');
  await backend.saveWatcher({ ...paused, name: 'Different request' });
  const resume = vi.spyOn(backend, 'resumeWatcher');
  await userEvent.click(button('Tell me about it'));
  expect(
    await screen.findByText('This automation was changed meanwhile. Try again.'),
  ).toBeVisible();
  expect(resume).not.toHaveBeenCalled();
  expect((await backend.listWatchers())[0]?.enabled).toBe(false);
});

it.each(['resumed', 'deleted'])(
  'updates a stale repeat after it was %s on another screen',
  async (action) => {
    await openAt();
    await userEvent.click(button('Tell me when something new comes'));
    const toggle = await screen.findByRole('switch', { name: /in Downloads$/ });
    await userEvent.click(toggle);
    await screen.findByText(/^Paused\. Orchevia does not look/);
    const [paused] = await backend.listWatchers();
    if (!paused) throw new Error('fixture');
    if (action === 'deleted') await backend.deleteWatcher(paused.id);
    else await backend.saveWatcher({ ...paused, enabled: true });
    const resume = vi.spyOn(backend, 'resumeWatcher');
    await userEvent.click(toggle);
    if (action === 'deleted') {
      expect(await screen.findByText('This automation was deleted.')).toBeVisible();
      expect(button('Tell me when something new comes')).toBeEnabled();
    } else {
      await waitFor(() => expect(toggle).toBeChecked());
      expect(screen.queryByText(/changed meanwhile/)).toBeNull();
    }
    expect(resume).not.toHaveBeenCalled();
  },
);

it('pauses when a check just finished, without losing its result', async () => {
  await backend.lookForNew('feed', SITE);
  await backend.repeatLookout('feed', SITE);
  const [checked] = await backend.listWatchers();
  if (!checked) throw new Error('fixture');
  const before = {
    ...checked,
    lastCheckedAt: '2025-03-10T09:00:00Z',
    lastResult: 'earlier check',
    more: !checked.more,
  };
  const paused = await backend.saveWatcher({ ...before, enabled: false }, before);
  expect(paused.enabled).toBe(false);
  expect(paused.lastCheckedAt).toBe(checked.lastCheckedAt);
  expect(paused.lastResult).toBe(checked.lastResult);
  await expect(backend.saveWatcher({ ...before, enabled: true }, before)).rejects.toThrow(
    /changed meanwhile/,
  );
});
