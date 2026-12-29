import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';
import { levelAllows, type AccessLevel } from './lib/access';
import {
  __setMockBackendForTests,
  getBackend,
  mayRefresh,
  usePairedComputer as pairWith,
  type PairedBrowser,
} from './lib/backend';
import { RunFilesPanel } from './components/RunFiles';
import liveReads from './lib/live-reads.json';
import commands from './lib/paired-commands.json';
import { createEmptyWorkflow } from './lib/workflow';
import { useAppStore, viewAllowed, type View } from './store';

const kinds = commands as Record<string, string>;
const PAGES: View[] = [
  'home',
  'advisor',
  'assistants',
  'workflows',
  'runs',
  'automations',
  'inbox',
  'sent',
  'records',
  'settings',
  'usage',
];
const START = /^(▶ Run|Run(?! time)|Dry run|Rehearse|Cancel run|Approve|Reject|Mark)\b/;
const CHANGE =
  /^(\+|New|Create|Save|Edit|Delete|Remove|Import|Generate|Refine|Remember|Clear finished|Personalize|Run setup|Draft|Browse templates|Set budget|Restore|Undo|Redo|Quit|Show what is new|Collect|Tell me)\b/;

/** A paired browser of the web app; its level changes between tests. */
const browser: PairedBrowser = {
  email: 'me@example.com',
  device: 'Office PC',
  scope: 'a',
  invoke: () => Promise.reject(new Error('The mock backend answers instead.')),
  devices: () => undefined,
  recover: () => Promise.resolve(),
  dismiss: () => Promise.resolve(),
  status: () => 'Connected',
  subscribe: () => () => undefined,
};

/** Calls that the computer would refuse at the level under test. */
let refused: string[] = [];

/** The mock backend, with a note of every call this browser may not make. */
function watch(level: AccessLevel): void {
  note(
    (command) => !levelAllows(level, command),
    (command) => refused.push(command),
  );
}

/** Tell about the calls of the page that `counts` names. */
function note(
  counts: (command: string) => boolean,
  tell: (command: string) => void,
): void {
  const backend = getBackend();
  for (
    let proto = Object.getPrototypeOf(backend) as object;
    proto !== Object.prototype;
    proto = Object.getPrototypeOf(proto) as object
  )
    for (const name of Object.getOwnPropertyNames(proto)) {
      const command = name.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);
      if (kinds[command] === undefined || !counts(command)) continue;
      const target = backend as unknown as Record<
        string,
        (...args: unknown[]) => unknown
      >;
      const real = target[name]?.bind(backend);
      if (real === undefined) continue;
      target[name] = (...args) => {
        tell(command);
        return real(...args);
      };
    }
}

function actions(): string[] {
  return screen
    .queryAllByRole('button')
    .filter((button) => !(button as HTMLButtonElement).matches(':disabled'))
    .map((button) => button.getAttribute('aria-label') ?? button.textContent);
}

beforeEach(async () => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    },
  );
  browser.level = 'full';
  refused = [];
  pairWith(browser);
  const backend = __setMockBackendForTests();
  const workflow = createEmptyWorkflow('Nightly checks');
  const [start, end] = workflow.nodes;
  if (start === undefined || end === undefined) throw new Error('No steps');
  workflow.nodes.push({
    id: 'ok',
    type: 'approval',
    label: 'Release?',
    position: { x: 0, y: 100 },
    config: { prompt: 'Release it?' },
  });
  workflow.edges = [
    { id: 'a', source: start.id, target: 'ok' },
    { id: 'b', source: 'ok', target: end.id },
  ];
  await backend.saveWorkflow(workflow);
  // One run that waits for a decision, and one that was cancelled.
  const { runId: done } = await backend.runWorkflow(workflow.id);
  await vi.waitFor(async () => {
    expect((await backend.getRun(done))?.status).toBe('paused');
  });
  await backend.cancelRun(done);
  const { runId: waiting } = await backend.runWorkflow(workflow.id);
  await vi.waitFor(async () => {
    expect((await backend.getRun(waiting))?.status).toBe('paused');
  });
  await backend.saveSchedule({
    id: 'night',
    name: 'Every night',
    workflowId: workflow.id,
    kind: { kind: 'daily', hour: 2, minute: 0 },
    enabled: true,
    trusted: false,
    missedPolicy: 'skip',
    timezone: 'UTC',
  });
  await backend.saveWatcher({
    id: 'prs',
    name: 'Pull requests',
    workflowId: workflow.id,
    kind: 'reviewRequested',
    repoDir: '/home/me/project',
    enabled: false,
    checkIntervalSecs: 900,
  });
  useAppStore.setState({ view: 'home', uiNotices: [], activeWorkflowId: null });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('starts a new paired browser in Simple even with past runs and remembers its choice', async () => {
  localStorage.clear();
  await getBackend().setSetting('onboarding.completed', '1');
  browser.level = 'view';
  watch('view');
  const user = userEvent.setup();
  const first = render(<App />);
  expect(await screen.findByRole('radio', { name: 'Simple' })).toBeChecked();
  expect(screen.getByRole('heading', { name: 'Needs you' })).toBeVisible();
  expect(
    screen.queryByRole('heading', { name: 'What could Orchevia do for you?' }),
  ).toBeNull();
  for (const name of ['Simple', 'Advanced']) {
    await user.click(screen.getByRole('radio', { name }));
    expect(await screen.findByRole('region', { name: 'Usage this month' })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Browse templates' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Draft a workflow/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Teach by example' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Answer setup questions' })).toBeNull();
  }
  first.unmount();
  render(<App />);
  expect(await screen.findByRole('radio', { name: 'Advanced' })).toBeChecked();
  expect(browser.level).toBe('view');
  expect(refused).toEqual([]);
  localStorage.clear();
});

// A question over the live channel costs nothing. Every other one is stored by
// the service first, and an open page would use up the day in about an hour.
it.each<View>([...PAGES, 'agents', 'apps', 'keys', 'templates', 'memory', 'runMemory'])(
  'asks again by itself only over the live channel: %s',
  async (view) => {
    // A window on top holds every refresh back.
    await getBackend().setSetting('onboarding.completed', '1');
    // Keep the polling check away from day and month changes, which refresh reports.
    vi.useFakeTimers({ shouldAdvanceTime: true, now: new Date(2026, 11, 15, 12) });
    try {
      let asked = new Set<string>();
      note(
        (command) => kinds[command] !== 'live' && kinds[command] !== 'local',
        (command) => asked.add(command),
      );
      render(<App />);
      act(() => useAppStore.getState().setView(view));
      await act(() => vi.advanceTimersByTimeAsync(20_000));
      asked = new Set();
      for (let round = 0; round < 3; round += 1) {
        act(() => void window.dispatchEvent(new Event('orchevia-workspace-changed')));
        await act(() => vi.advanceTimersByTimeAsync(40_000));
      }
      expect([...asked]).toContain('list_agent_profiles');
      expect([...asked].filter((command) => !liveReads.includes(command))).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  },
);

it('refreshes the Home reporting window once at local midnight', async () => {
  await getBackend().setSetting('onboarding.completed', '1');
  vi.useFakeTimers({ shouldAdvanceTime: true, now: new Date(2026, 11, 15, 23, 59) });
  try {
    const reads: string[] = [];
    note(
      (command) => kinds[command] === 'read' && !liveReads.includes(command),
      (command) => reads.push(command),
    );
    render(<App />);
    await act(() => vi.advanceTimersByTimeAsync(20_000));
    reads.length = 0;
    await act(() => vi.advanceTimersByTimeAsync(20_000));
    expect(reads).toEqual([]);
    await act(() => vi.advanceTimersByTimeAsync(40_000));
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(reads).toEqual(['run_stamps']);
  } finally {
    vi.useRealTimers();
  }
});

describe.each(['view', 'operate'] as const)('a browser with access "%s"', (level) => {
  it('does not look for new files or headlines on the computer', () => {
    browser.level = level;
    useAppStore.getState().setLookout({ kind: 'folder' });
    expect(useAppStore.getState().lookout).toBeNull();
  });

  it('sees every page it may use, without actions it may not take', async () => {
    browser.level = level;
    watch(level);
    render(<App />);
    const menu = await screen.findByRole('navigation', { name: 'Primary' });
    expect(within(menu).queryByRole('button', { name: 'Templates' })).toBeNull();
    // The setup wizard is for the computer.
    expect(screen.queryByRole('dialog')).toBeNull();
    for (const view of PAGES) {
      act(() => {
        useAppStore.getState().setView(view);
      });
      await waitFor(() => expect(screen.queryAllByText('Loading…')).toHaveLength(0), {
        timeout: 5000,
      });
      if (view === 'workflows') {
        const id = useAppStore
          .getState()
          .workflows.find((item) => item.name === 'Nightly checks')?.id;
        act(() => {
          useAppStore.getState().selectWorkflow(id ?? null);
          useAppStore.getState().selectNode('ok');
        });
        // The settings of a step are there to read.
        expect(
          await screen.findByLabelText('Name', {}, { timeout: 10_000 }),
        ).toBeDisabled();
      }
      if (view === 'automations')
        expect(screen.getByRole('button', { name: 'Account & sync' })).toBeEnabled();
      if (view === 'settings') {
        expect(await screen.findByRole('button', { name: 'Check now' })).toBeDisabled();
        expect(screen.queryByRole('button', { name: /diagnostics bundle/ })).toBeNull();
      }
      if (view === 'runs') {
        await act(() =>
          useAppStore.getState().selectRun(useAppStore.getState().runs[0]?.id ?? ''),
        );
        const approve = screen.queryByRole('button', { name: 'Approve & continue' });
        if (level === 'view') expect(approve).toBeNull();
        else expect(approve).toBeEnabled();
      }
      const offered = actions();
      expect(offered.length, view).toBeGreaterThan(5);
      expect(
        offered.filter((name) => CHANGE.test(name)),
        view,
      ).toEqual([]);
      if (level === 'view')
        expect(
          offered.filter((name) => START.test(name)),
          view,
        ).toEqual([]);
      for (const control of screen.queryAllByRole('switch'))
        expect(control, view).toBeDisabled();
    }
    expect(refused).toEqual([]);
  }, 30_000);

  it('is told why when a shortcut leads to a page it may not use', async () => {
    browser.level = level;
    render(<App />);
    expect(viewAllowed('templates')).toBe(false);
    act(() => {
      useAppStore.getState().setView('templates');
    });
    expect(useAppStore.getState().view).toBe('home');
    expect(
      await screen.findByText(/access of this browser does not include this/),
    ).toBeVisible();
  });
});

it('shows a run-and-approve browser how to run a workflow, but not how to change it', async () => {
  browser.level = 'operate';
  watch('operate');
  const user = userEvent.setup();
  render(<App />);
  act(() => {
    useAppStore.getState().setView('workflows');
  });
  expect(await screen.findByRole('button', { name: '▶ Run' })).toBeEnabled();
  await user.click(screen.getByRole('button', { name: 'More workflow actions' }));
  expect(screen.getByRole('menuitem', { name: 'Check before running' })).toBeVisible();
  expect(screen.queryByRole('button', { name: /Generate/ })).toBeNull();
  expect(screen.getAllByRole('menuitem').map((item) => item.textContent.trim())).toEqual([
    'Run options…',
    'Check before running',
    'What it can touch',
    'History',
  ]);
  // It shows what the computer finds in the saved workflow, without ways to change it.
  await user.click(screen.getByRole('menuitem', { name: 'Check before running' }));
  const list = await screen.findByRole('dialog', { name: 'Check before running' });
  expect(
    await within(list).findByText(/^(Ready|\d+ things? to fix first)/),
  ).toBeVisible();
  expect(
    within(list)
      .getAllByRole('button')
      .map((button) => button.textContent),
  ).toEqual(['✕', 'Check again', 'Close']);
  expect(refused).toEqual([]);
});

it('lets a person close the note about access, except in Settings', async () => {
  browser.level = 'view';
  const user = userEvent.setup();
  const { unmount } = render(<App />);
  const note = /shows everything here, but does not start or change/;
  const close = { name: 'Close the note about access' };
  expect(await screen.findByText(note)).toBeVisible();
  await user.click(screen.getByRole('button', close));
  expect(screen.queryByText(note)).toBeNull();
  act(() => {
    useAppStore.getState().setView('settings');
  });
  expect(await screen.findByText(note)).toBeVisible();
  expect(screen.queryByRole('button', close)).toBeNull();
  unmount();
  // Another level is news again.
  browser.level = 'operate';
  useAppStore.setState({ view: 'home' });
  render(<App />);
  expect(await screen.findByText(/starts, cancels and approves runs, but/)).toBeVisible();
});

it('keeps every action for a browser with full control', async () => {
  render(<App />);
  act(() => {
    useAppStore.getState().setView('automations');
  });
  expect(await screen.findByRole('button', { name: '+ New schedule' })).toBeEnabled();
  expect(screen.queryByText(/Give it more access on the computer/)).toBeNull();
});

it('offers a copy of a file, and more only with full control', async () => {
  const run = (await getBackend().listRuns(10)).find((r) => r.status === 'cancelled');
  if (run === undefined) throw new Error('No run');
  const file = {
    path: '/work/report.md',
    relPath: 'report.md',
    folder: '/work',
    kind: 'text' as const,
    size: 8,
    modifiedAt: run.startedAt,
  };
  vi.spyOn(getBackend(), 'listRunFiles').mockResolvedValue({
    folders: ['/work'],
    files: [file],
    truncated: false,
    missing: [],
  });
  vi.spyOn(getBackend(), 'readRunFile').mockResolvedValue({
    ...file,
    mime: 'text/markdown',
    text: '# Report',
    truncated: false,
  });
  const user = userEvent.setup();
  for (const level of ['view', 'operate', 'full'] as const) {
    browser.level = level;
    render(<RunFilesPanel key={level} run={run} refreshKey="1" />);
    await user.click(await screen.findByRole('button', { name: /report\.md/ }));
    expect(await screen.findByRole('button', { name: 'Save a copy' })).toBeEnabled();
    const onComputer = screen.queryAllByRole('button', { name: /on computer/ });
    expect(onComputer.length > 0, level).toBe(level === 'full');
    // Files that changed meanwhile can belong to somebody else.
    const changes = screen.queryByText('Other changed files');
    expect(changes !== null, level).toBe(level !== 'view');
    cleanup();
  }
});

it('looks less often when little is left, and never on a hidden page', () => {
  const now = Date.now();
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  expect(mayRefresh(now)).toBe(true);
  // The computer's own window rests too while nobody can see it.
  hidden.mockReturnValue(true);
  expect(mayRefresh(0)).toBe(false);
  hidden.mockReturnValue(false);
  pairWith({ ...browser, refreshDelayMs: () => 60_000 });
  expect(mayRefresh(now)).toBe(false);
  expect(mayRefresh(now - 60_001)).toBe(true);
  hidden.mockReturnValue(true);
  expect(mayRefresh(0)).toBe(false);
  hidden.mockRestore();
});

it('shows a view-only browser what the advisor found, but lets it look nowhere', async () => {
  const look = { source: 'folder', path: '/home/demo/Documents' } as const;
  await getBackend().lookWithAdvisor(look, true);
  browser.level = 'view';
  watch('view');
  render(<App />);
  act(() => {
    useAppStore.getState().setView('advisor');
  });
  const found = await screen.findByRole('article', { name: 'Invoice … Mill.pdf' });
  expect(found).toHaveTextContent('How this is calculated');
  expect(screen.getByRole('button', { name: 'Report for others' })).toBeEnabled();
  const offered = actions().join('|');
  for (const name of [
    'A folder',
    'A mailbox',
    'Use this',
    'Your numbers',
    'Forget',
    'Show what was seen',
  ])
    expect(offered).not.toContain(name);
  expect(refused).toEqual([]);
});

it('keeps the questions to an AI on the computer, also with full control', async () => {
  browser.level = 'full';
  render(<App />);
  act(() => {
    useAppStore.getState().setView('advisor');
  });
  expect(await screen.findByRole('button', { name: /^A folder/ })).toBeEnabled();
  expect(screen.queryByRole('button', { name: /^Your questions to an AI/ })).toBeNull();
});
