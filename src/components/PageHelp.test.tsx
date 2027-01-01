import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';
import * as access from '../lib/backend';
import { __setMockBackendForTests } from '../lib/backend';
import { setLanguage, setWordsForTests } from '../lib/language';
import { PAGE_HELP } from '../lib/page-help';
import { useAppStore } from '../store';
import { HelpMark } from './HelpMark';
import { PageHelp, pointAt } from './PageHelp';

beforeEach(() => {
  __setMockBackendForTests();
  Element.prototype.scrollIntoView = vi.fn();
  useAppStore.setState({ view: 'automations', helpOpen: true, lookout: null });
});

it('names guides that exist', () => {
  // The parts of the pages are in `PageHelp.places.test.tsx`.
  for (const { guide } of Object.values(PAGE_HELP))
    expect(existsSync(join('docs', guide)), guide).toBe(true);
});

it('takes the part that is drawn, and opens the one that is folded', () => {
  render(
    <>
      <div style={{ display: 'none' }}>
        <button type="button" data-help="automation-new">
          In the menu of a phone
        </button>
      </div>
      <details>
        <summary>More</summary>
        <button type="button" data-help="automation-new">
          In the page
        </button>
      </details>
    </>,
  );
  pointAt('automation-new');
  expect(screen.getByText('In the page')).toHaveClass('help-pointed');
  expect(screen.getByText('In the page').closest('details')).toHaveAttribute('open');
  expect(screen.getByText('In the menu of a phone')).not.toHaveClass('help-pointed');
});

it('promises to show nothing that is not on the page', () => {
  render(<PageHelp />);
  const help = screen.getByRole('dialog', { name: 'Help: Automations' });
  expect(within(help).queryByRole('button', { name: /^Show me/ })).toBeNull();
});

it('explains the open page, and shows the part that it talks about', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  render(
    <button type="button" data-help="automation-new">
      + New automation
    </button>,
  );
  render(<PageHelp />);
  const help = screen.getByRole('dialog', { name: 'Help: Automations' });
  expect(help).toHaveTextContent('What starts by itself');
  expect(
    within(help).getByRole('button', {
      name: 'Show me: Start when something new comes',
    }),
  ).toBeVisible();
  await user.click(
    within(help).getByRole('button', { name: 'Show me: Start at a time' }),
  );
  expect(useAppStore.getState().helpOpen).toBe(false);
  act(() => {
    vi.advanceTimersByTime(10);
  });
  const place = screen.getByRole('button', { name: '+ New automation', hidden: true });
  expect(place).toHaveClass('help-pointed');
  expect(place).toHaveFocus();
  act(() => {
    vi.advanceTimersByTime(4100);
  });
  expect(place).not.toHaveClass('help-pointed');
  vi.useRealTimers();
});

it('starts what it suggests', async () => {
  render(<PageHelp />);
  await userEvent.click(screen.getByRole('button', { name: 'Show what is new' }));
  await vi.waitFor(() =>
    expect(useAppStore.getState().lookout).toEqual({ kind: 'folder' }),
  );
});

it('names the page beside its title, and opens the help of that page', async () => {
  useAppStore.setState({ helpOpen: false });
  render(<HelpMark />);
  await userEvent.click(screen.getByRole('button', { name: 'Help for Automations' }));
  expect(useAppStore.getState().helpOpen).toBe(true);
  act(() => useAppStore.setState({ view: 'runs' }));
  expect(screen.getByRole('button', { name: 'Help for Runs' })).toBeVisible();
});

it('names the page in the language of the person', async () => {
  await setLanguage('de');
  setWordsForTests('de', { 'Help for {0}': 'Hilfe zu {0}', Runs: 'Läufe' });
  useAppStore.setState({ view: 'runs' });
  try {
    render(<HelpMark />);
    expect(screen.getByRole('button', { name: 'Hilfe zu Läufe' })).toHaveAttribute(
      'title',
      'Hilfe zu Läufe',
    );
  } finally {
    setWordsForTests('de', null);
    await setLanguage('en');
  }
});

it('says in a browser what is done on the computer', () => {
  useAppStore.setState({ view: 'keys' });
  const { unmount } = render(<PageHelp />);
  const place = /You add and change keys in Orchevia on your computer/;
  expect(screen.queryByText(place)).toBeNull();
  unmount();
  const browser = vi
    .spyOn(access, 'pairedBrowser')
    .mockReturnValue({} as ReturnType<typeof access.pairedBrowser>);
  render(<PageHelp />);
  expect(screen.getByText(place)).toBeVisible();
  browser.mockRestore();
});

it('promises a browser only what it may do', () => {
  useAppStore.setState({ view: 'conversations' });
  const browser = vi
    .spyOn(access, 'pairedBrowser')
    .mockReturnValue({} as ReturnType<typeof access.pairedBrowser>);
  const runs = vi.spyOn(access, 'mayRun').mockReturnValue(true);
  const answers = (): HTMLElement | null =>
    screen.queryByRole('heading', { name: 'Answer a customer yourself' });
  const { unmount } = render(<PageHelp />);
  expect(screen.getByText(/Here you can read, answer and give/)).toBeVisible();
  expect(answers()).toBeVisible();
  unmount();
  runs.mockReturnValue(false);
  render(<PageHelp />);
  expect(screen.queryByText(/Here you can read, answer and give/)).toBeNull();
  expect(
    screen.getByText(/choose “Run and approve” for it on the computer/),
  ).toBeVisible();
  expect(answers()).toBeNull();
  runs.mockRestore();
  browser.mockRestore();
});
