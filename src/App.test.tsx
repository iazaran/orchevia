import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { App } from './App';
import { confirmDialog } from './components/ConfirmDialog';
import { __setMockBackendForTests } from './lib/backend';
import { setUiMode, uiMode } from './lib/ui-mode';
import { useAppStore } from './store';

const heard = vi.hoisted(() => new Map<string, () => void>());
vi.mock('@tauri-apps/api/event', () => ({
  listen: (name: string, answer: () => void) => {
    heard.set(name, answer);
    return Promise.resolve(() => heard.delete(name));
  },
}));

const pristine = useAppStore.getState();

beforeEach(() => {
  localStorage.clear();
  useAppStore.setState(pristine, true);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

it('opens a confirmation above a dialog that is already open', async () => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    },
  );
  __setMockBackendForTests();
  useAppStore.setState({ view: 'runs' });
  render(<App />);
  // A first start opens the first screen, a dialog.
  await screen.findByRole('dialog');
  act(() => {
    void confirmDialog({ title: 'Give full access?', message: 'Sure?' });
  });
  const confirm = await screen.findByRole('alertdialog', { name: 'Give full access?' });
  // The top dialog (last in the document) is the one that handles keys.
  const dialogs = document.querySelectorAll('[aria-modal="true"]');
  expect(dialogs[dialogs.length - 1]).toBe(confirm);
});

it('starts a new person with a sample instead of the setup questions', async () => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    },
  );
  const backend = __setMockBackendForTests();
  const user = userEvent.setup();
  render(<App />);
  await user.click(await screen.findByRole('button', { name: 'Founder, CEO or boss' }));
  // The sample that is there from the start is no work of theirs.
  expect(await backend.listWorkflows()).toHaveLength(1);
  expect(uiMode()).toBe('simple');
  await user.click(screen.getByRole('button', { name: 'Show me what it can do' }));
  await user.click(
    await screen.findByRole('button', { name: 'Look at a folder or this computer' }),
  );
  await user.click(screen.getByRole('button', { name: 'Check this computer' }));
  await screen.findByRole('heading', { name: 'Your first result' }, { timeout: 6000 });
  await user.click(screen.getByRole('button', { name: 'Close' }));
  // Home follows, without the news of a version that is the person's first.
  const setup = await screen.findByRole('region', { name: /Get set up/ });
  expect(within(setup).getByText('Run your first workflow').closest('li')).toHaveClass(
    'done',
  );
  expect(await backend.getSetting('onboarding.completed')).toBe('later');
  expect(screen.queryByRole('heading', { name: /New in Orchevia/ })).toBeNull();
  // The setup questions wait here until the person wants them.
  await user.click(within(setup).getByRole('button', { name: 'Answer setup questions' }));
  expect(await screen.findByRole('dialog', { name: 'Orchevia setup' })).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Skip setup' }));
  await waitFor(() =>
    expect(screen.queryByRole('button', { name: 'Answer setup questions' })).toBeNull(),
  );
}, 12_000);

it('opens neither the first screen nor setup once the first start is over', async () => {
  const backend = __setMockBackendForTests();
  await backend.setSetting('onboarding.completed', '1');
  render(<App />);
  await screen.findByRole('heading', { name: /What do you want done/ });
  await waitFor(() => expect(useAppStore.getState().toolsChecked).toBe(true));
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('opens the command palette with Ctrl+K, never over another dialog', async () => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    },
  );
  const backend = __setMockBackendForTests();
  await backend.setSetting('onboarding.completed', '1');
  useAppStore.setState({ view: 'home' });
  render(<App />);
  await screen.findByRole('heading', { name: /What do you want done/ });
  act(() => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true }));
  });
  const palette = await screen.findByRole('dialog', { name: 'Command palette' });
  expect(palette).toBeInTheDocument();
  // A second press while a dialog is open does nothing more.
  act(() => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true }));
  });
  expect(screen.getAllByRole('dialog', { name: 'Command palette' })).toHaveLength(1);
});

it('opens an app from the command palette', async () => {
  const backend = __setMockBackendForTests();
  await backend.setSetting('onboarding.completed', '1');
  useAppStore.setState({ view: 'templates', wizardOpen: false });
  render(<App />);
  await screen.findByRole('button', { name: 'Start from scratch' });
  const user = userEvent.setup();
  await user.keyboard('{Control>}k{/Control}');
  await user.type(await screen.findByRole('combobox'), 'moneybird{Enter}');
  expect(
    await screen.findByRole('dialog', { name: 'What should it do in Moneybird?' }),
  ).toBeVisible();
  await user.keyboard('{Escape}');
  expect(useAppStore.getState().appsOpen).toBeNull();
});

it('opens pages with Ctrl+1–5 and Ctrl+, and lists the keys with ?', async () => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    },
  );
  const backend = __setMockBackendForTests();
  await backend.setSetting('onboarding.completed', '1');
  useAppStore.setState({ view: 'home', shortcutsOpen: false });
  render(<App />);
  const goal = await screen.findByLabelText('Describe what you want done');
  const press = (init: KeyboardEventInit, target: EventTarget = document): void => {
    act(() => {
      target.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, ...init }));
    });
  };
  press({ key: '2', ctrlKey: true });
  expect(useAppStore.getState().view).toBe('workflows');
  press({ key: ',', ctrlKey: true });
  expect(useAppStore.getState().view).toBe('settings');
  press({ key: '1', ctrlKey: true });
  expect(useAppStore.getState().view).toBe('home');
  // ? in a text field is just a character.
  press({ key: '?', shiftKey: true }, goal);
  expect(screen.queryByRole('dialog', { name: 'Keyboard shortcuts' })).toBeNull();
  press({ key: '?', shiftKey: true });
  const sheet = await screen.findByRole('dialog', { name: 'Keyboard shortcuts' });
  expect(sheet).toHaveTextContent('Ctrl+1');
  // Page keys wait while a dialog is open.
  press({ key: '3', ctrlKey: true });
  expect(useAppStore.getState().view).toBe('home');
});

it('shows how many runs are running next to Runs in the sidebar', async () => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    },
  );
  const backend = __setMockBackendForTests();
  await backend.setSetting('onboarding.completed', '1');
  useAppStore.setState({ view: 'home' });
  render(<App />);
  await screen.findByRole('heading', { name: /What do you want done/ });
  expect(screen.getByRole('button', { name: 'Runs' })).toBeInTheDocument();
  const startedAt = new Date().toISOString();
  act(() => {
    useAppStore.setState({
      runs: [
        { id: 'a', workflowId: 'w', status: 'running', startedAt },
        { id: 'b', workflowId: 'w', status: 'running', startedAt },
        { id: 'c', workflowId: 'w', status: 'paused', startedAt },
      ],
    });
  });
  const runs = screen.getByRole('button', { name: 'Runs, 2 running' });
  expect(runs.querySelector('.nav-live')).toHaveTextContent('2');
});

it('asks before a quit stops running runs, and can keep them running', async () => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    },
  );
  const backend = __setMockBackendForTests();
  await backend.setSetting('onboarding.completed', '1');
  let ask: ((running: number) => void) | null = null;
  vi.spyOn(backend, 'onQuitRequested').mockImplementation((handler) => {
    ask = handler;
    return () => undefined;
  });
  const quit = vi.spyOn(backend, 'quitApp').mockResolvedValue(undefined);
  const cancel = vi.spyOn(backend, 'cancelQuit');
  useAppStore.setState({ view: 'home' });
  render(<App />);
  await screen.findByRole('heading', { name: /What do you want done/ });
  act(() => {
    ask?.(2);
  });
  const dialog = await screen.findByRole('alertdialog', { name: 'Quit Orchevia?' });
  expect(dialog).toHaveTextContent('2 runs are still running.');
  act(() => {
    (
      [...dialog.querySelectorAll('button')].find((b) =>
        b.textContent.includes('Cancel'),
      ) as HTMLButtonElement
    ).click();
  });
  await vi.waitFor(() => expect(cancel).toHaveBeenCalled());
  expect(quit).not.toHaveBeenCalled();
  act(() => {
    ask?.(1);
  });
  const again = await screen.findByRole('alertdialog', { name: 'Quit Orchevia?' });
  expect(again).toHaveTextContent('1 run is still running.');
  act(() => {
    (
      [...again.querySelectorAll('button')].find(
        (b) => b.textContent === 'Quit and stop runs',
      ) as HTMLButtonElement
    ).click();
  });
  await vi.waitFor(() => expect(quit).toHaveBeenCalled());
});

it('opens pairing from Home and keeps the account and sync state in the sidebar', async ({
  onTestFinished,
}) => {
  const originalScroll = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    'scrollIntoView',
  );
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
    configurable: true,
    value: vi.fn(),
  });
  onTestFinished(() => {
    if (originalScroll)
      Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', originalScroll);
    else Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
  });
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe(): void {}
      disconnect(): void {}
    },
  );
  const backend = __setMockBackendForTests();
  await backend.setSetting('onboarding.completed', '1');
  const actOnWorkspace = backend.workspaceAction.bind(backend);
  const actions = vi
    .spyOn(backend, 'workspaceAction')
    .mockImplementation(async (request) => ({
      ...(await actOnWorkspace(request)),
      endpoint: 'https://workspace.example.test',
    }));
  useAppStore.setState({ view: 'home', shortcutsOpen: false });
  const user = userEvent.setup();
  render(<App />);
  const sidebar = within(await screen.findByRole('navigation', { name: 'Primary' }));
  const home = within(screen.getByRole('main'));
  await user.click(await home.findByRole('button', { name: 'Sign in & sync' }));
  expect(actions.mock.calls.every(([a]) => a.type === 'status')).toBe(true);
  const devices = await home.findByRole('region', { name: 'Connected devices' });
  expect(devices).toHaveFocus();
  await user.click(within(devices).getByText('How to pair this computer'));
  const guide = await home.findByRole('list', { name: 'How to pair' });
  expect(guide).toHaveTextContent('Request pairing');
  expect(guide).toHaveTextContent('Confirm pairing');
  await user.click(await home.findByRole('button', { name: 'Connect this computer' }));
  await sidebar.findByText('Pairing');
  const { code } = await actOnWorkspace({ type: 'status' });
  expect(sidebar.queryByText(code ?? '')).toBeNull();
  // The camera of a phone opens the same pairing with the code filled in.
  expect(home.getByRole('img', { name: /Pairing link/ })).toBeVisible();
  await user.click(home.getByRole('button', { name: 'Copy code' }));
  expect(await navigator.clipboard.readText()).toBe(code);
  await user.click(await home.findByRole('button', { name: 'Check pairing' }));
  const confirm = await home.findByRole('button', { name: 'Confirm pairing' });
  expect(confirm).toBeDisabled();
  await user.click(home.getByRole('checkbox', { name: /These numbers match/ }));
  // Nothing about access is chosen for the person.
  expect(confirm).toBeDisabled();
  expect(home.queryByRole('checkbox', { name: 'Share encrypted reports' })).toBeNull();
  await user.click(home.getByRole('radio', { name: /Follow progress/ }));
  expect(
    home.getByRole('checkbox', { name: 'Share encrypted reports' }),
  ).not.toBeChecked();
  await user.click(confirm);
  const account = (await actOnWorkspace({ type: 'status' })).workspace.account;
  await sidebar.findByText(account);
  expect(
    home.getByRole('button', { name: 'Open workspace in browser' }),
  ).toBeInTheDocument();
  expect(home.queryByRole('list', { name: 'How to pair' })).toBeNull();
  await user.click(await home.findByRole('button', { name: 'Pause sharing' }));
  await user.click(sidebar.getByRole('button', { name: 'Home' }));
  expect(await home.findByText(account)).toBeInTheDocument();
  await user.click(sidebar.getByRole('button', { name: /Sync paused/ }));
  expect(await home.findByRole('button', { name: 'Resume sharing' })).toBeInTheDocument();
});

it('keeps everyday pages in the sidebar and the rest under Settings', async () => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    },
  );
  const backend = __setMockBackendForTests();
  await backend.setSetting('onboarding.completed', '1');
  setUiMode('advanced');
  useAppStore.setState({ view: 'home', shortcutsOpen: false });
  render(<App />);
  await screen.findByRole('heading', { name: /What do you want done/ });
  const sidebar = screen.getByRole('navigation', { name: 'Primary' });
  expect(screen.queryByText('Sign in & sync')).toBeNull();
  for (const name of ['Home', 'Workflows', 'Templates', 'Runs', 'Automations'])
    expect(within(sidebar).getByRole('button', { name })).toBeInTheDocument();
  for (const name of ['Agents', 'Apps', 'Tools & folders', 'Playbooks', 'Usage & costs'])
    expect(within(sidebar).queryByRole('button', { name })).toBeNull();
  const user = userEvent.setup();
  await user.click(within(sidebar).getByRole('button', { name: 'Settings' }));
  // The help says which page it is about, and follows the page.
  expect(
    within(sidebar).getByRole('button', { name: 'Help for Settings' }),
  ).toHaveTextContent('HelpFor Settings');
  // Settings is laid out like Templates: the page header, then its tabs.
  expect(screen.getByRole('heading', { level: 1, name: 'Settings' })).toBeInTheDocument();
  const settings = screen.getByRole('navigation', { name: 'Settings sections' });
  expect(
    within(settings)
      .getAllByRole('button')
      .map((tab) => tab.textContent),
  ).toEqual([
    'General',
    'AI agents',
    'Apps',
    'Keys',
    'Websites',
    'Tools & folders',
    'Playbooks',
    'Memory',
    'Usage & costs',
  ]);
  // What people look for most comes first on General, and the version near the end.
  const cards = screen
    .getAllByRole('heading', { level: 2 })
    .map((heading) => heading.textContent);
  expect(cards.slice(0, 4)).toEqual(['General', 'Language', 'Appearance', 'Your work']);
  expect(cards.findIndex((name) => /^Orchevia \d/.test(name))).toBeGreaterThan(4);
  // The arrow keys go through the pages, and round.
  within(settings).getByRole('button', { name: 'General' }).focus();
  await user.keyboard('{ArrowDown}');
  expect(within(settings).getByRole('button', { name: 'AI agents' })).toHaveFocus();
  await user.keyboard('{ArrowUp}{ArrowUp}');
  expect(within(settings).getByRole('button', { name: 'Usage & costs' })).toHaveFocus();
  await user.keyboard('{Home}');
  expect(within(settings).getByRole('button', { name: 'General' })).toHaveFocus();
  await user.click(within(settings).getByRole('button', { name: 'AI agents' }));
  expect(
    await screen.findByRole('heading', { level: 2, name: 'What your AIs may do' }),
  ).toBeInTheDocument();
  // Every Settings page keeps the gear marked as the current place.
  expect(within(sidebar).getByRole('button', { name: 'Settings' })).toHaveAttribute(
    'aria-current',
    'page',
  );
  // Each page draws its own header, so look the tabs up again.
  const tabs = screen.getByRole('navigation', { name: 'Settings sections' });
  expect(within(tabs).getByRole('button', { name: 'AI agents' })).toHaveAttribute(
    'aria-current',
    'page',
  );
  // A section change remounts the whole view. Move into that section so
  // Tab reaches the first action, and Escape restores its opener.
  within(tabs).getByRole('button', { name: 'Apps' }).focus();
  await user.keyboard('{Enter}');
  expect(await screen.findByRole('heading', { level: 2, name: 'Apps' })).toHaveFocus();
  await user.tab();
  expect(document.activeElement).toHaveAccessibleName('Help for Apps');
  await user.tab();
  const add = screen.getByRole('button', { name: '+ Add an app' });
  expect(add).toHaveFocus();
  await user.keyboard('{Enter}');
  expect(await screen.findByRole('dialog', { name: 'App' })).toBeInTheDocument();
  await user.keyboard('{Escape}');
  expect(add).toHaveFocus();
  await user.click(screen.getByRole('button', { name: 'General' }));
  await user.click(screen.getByRole('button', { name: 'Personalize' }));
  expect(useAppStore.getState().wizardOpen).toBe(true);
  expect(
    await screen.findByRole('heading', { name: 'Make Orchevia yours' }),
  ).toBeInTheDocument();
});

it('keeps the sidebar count without a separate running strip on other pages', async () => {
  const backend = __setMockBackendForTests();
  await backend.setSetting('onboarding.completed', '1');
  useAppStore.setState({ view: 'templates', wizardOpen: false });
  render(<App />);
  await screen.findByRole('button', { name: 'Start from scratch' });
  const first = {
    id: 'a',
    workflowId: 'First',
    status: 'running',
    startedAt: new Date().toISOString(),
  } as const;
  const second = { ...first, id: 'b', workflowId: 'Second' };
  act(() => {
    useAppStore.setState({ runs: [first], activeRuns: [first] });
  });
  expect(screen.getByRole('button', { name: 'Runs, 1 running' })).toBeVisible();
  expect(document.querySelector('.running-shortcut')).toBeNull();
  act(() => {
    useAppStore.setState({ activeRuns: [first, second] });
  });
  expect(screen.getByRole('button', { name: 'Runs, 2 running' })).toBeVisible();
  expect(document.querySelector('.running-shortcut')).toBeNull();
});

it('reflects desktop sidebar and theme changes without writing them back on refresh', async () => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    },
  );
  const backend = __setMockBackendForTests();
  await backend.setSetting('onboarding.completed', '1');
  await backend.setSetting('ui.theme', 'dark');
  await backend.setSetting('ui.sidebarCollapsed', '1');
  useAppStore.setState({ view: 'home', workspaceSummary: null });
  render(<App />);
  await screen.findByRole('button', { name: 'Expand sidebar' });
  await backend.setSetting('ui.sidebarCollapsed', '0');
  await backend.setSetting('ui.theme', 'light');
  const write = vi.spyOn(backend, 'setSetting');
  act(() => {
    window.dispatchEvent(new Event('orchevia-refresh-view'));
  });
  await screen.findByRole('button', { name: 'Collapse sidebar' });
  await waitFor(() =>
    expect(document.documentElement.getAttribute('data-theme')).toBe('light'),
  );
  expect(write).not.toHaveBeenCalledWith('ui.theme', 'light');
  expect(write).not.toHaveBeenCalledWith('ui.sidebarCollapsed', '0');
  document.documentElement.removeAttribute('data-theme');
  write.mockRestore();
});

it('goes on with notifications while the window is hidden, and shows ended runs at once when it is seen again', async () => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    },
  );
  const backend = __setMockBackendForTests();
  await backend.setSetting('onboarding.completed', '1');
  useAppStore.setState({ view: 'agents' });
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  const visibility = vi.spyOn(document, 'visibilityState', 'get');
  vi.useFakeTimers();
  try {
    render(<App />);
    await act(() => vi.advanceTimersByTimeAsync(1000));
    const told = vi.spyOn(backend, 'listNotifications');
    const listed = vi.spyOn(backend, 'listRuns');
    hidden.mockReturnValue(true);
    visibility.mockReturnValue('hidden');
    await act(() => vi.advanceTimersByTimeAsync(20_000));
    expect(told.mock.calls.length).toBeGreaterThanOrEqual(4);
    expect(listed).not.toHaveBeenCalled();
    hidden.mockReturnValue(false);
    visibility.mockReturnValue('visible');
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(listed).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
    hidden.mockRestore();
    visibility.mockRestore();
  }
});

it('reads what a browser changed while the window was hidden, once it is seen again', async () => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    },
  );
  const backend = __setMockBackendForTests();
  await backend.setSetting('onboarding.completed', '1');
  useAppStore.setState({ view: 'agents' });
  Object.assign(window, { __TAURI_INTERNALS__: {} });
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  try {
    render(<App />);
    await waitFor(() => expect(heard.has('orchevia://workspace-changed')).toBe(true));
    await waitFor(() => expect(document.querySelector('[aria-modal="true"]')).toBeNull());
    const read = vi.spyOn(backend, 'listWorkflows');
    const seen = (): void => {
      act(() => void document.dispatchEvent(new Event('visibilitychange')));
    };
    // Nothing changed, so nothing is read again.
    seen();
    expect(read).not.toHaveBeenCalled();
    hidden.mockReturnValue(true);
    act(() => heard.get('orchevia://workspace-changed')?.());
    expect(read).not.toHaveBeenCalled();
    hidden.mockReturnValue(false);
    seen();
    expect(read).toHaveBeenCalledTimes(1);
    seen();
    expect(read).toHaveBeenCalledTimes(1);
    act(() => {
      void confirmDialog({ title: 'Stay here?', message: 'An edit can arrive now.' });
    });
    const cancel = await screen.findByRole('button', { name: 'Cancel' });
    act(() => {
      heard.get('orchevia://workspace-changed')?.();
      heard.get('orchevia://workspace-changed')?.();
    });
    expect(read).toHaveBeenCalledTimes(1);
    await userEvent.setup().click(cancel);
    await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
  } finally {
    Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
    hidden.mockRestore();
  }
});
