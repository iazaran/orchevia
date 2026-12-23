import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { __setMockBackendForTests, type Backend } from '../lib/backend';
import { createEmptyWorkflow, type RunStatus } from '../lib/workflow';
import { useAppStore } from '../store';
import { expectNoAxeViolations } from '../test/axe';
import { ConfirmHost } from './ConfirmDialog';
import { RunsView } from './RunsView';
import { ShareReportDialog, SharedReports } from './SharedReports';

const TEXT = '# Weekly notes\n\n**Private** <b>numbers</b>';
const DAY = 86_400_000;
const pristine = useAppStore.getState();
let backend: Backend;

/** Finished runs with a report, and an open one. */
function seed(stdout = TEXT): void {
  const startedAt = '2026-12-22T09:00:00.000Z';
  const definition = createEmptyWorkflow('Notes');
  definition.nodes.push({
    id: 'write',
    type: 'command',
    position: { x: 0, y: 0 },
    config: {},
  });
  const run = (id: string, status: RunStatus): object => ({
    id,
    workflowId: definition.id,
    status,
    startedAt,
    ...(status === 'paused' ? {} : { finishedAt: startedAt }),
  });
  const ids = ['one', 'two', 'open'];
  localStorage.setItem(
    'orchevia.mock-backend.v1',
    JSON.stringify({
      workflows: [
        {
          id: definition.id,
          name: 'Notes',
          definition,
          createdAt: startedAt,
          updatedAt: startedAt,
        },
      ],
      runs: [run('one', 'succeeded'), run('two', 'succeeded'), run('open', 'paused')],
      runWorkflows: ids.map((id) => [id, definition]),
      results: ids.map((id, index) => [
        id,
        [
          {
            id: index + 1,
            runId: id,
            nodeId: 'write',
            status: 'succeeded',
            attempt: 1,
            stdout,
            stderr: '',
            startedAt,
          },
        ],
      ]),
    }),
  );
  backend = __setMockBackendForTests();
}
async function connect(): Promise<void> {
  await backend.workspaceAction({ type: 'start', name: 'My PC' });
  const { claim } = await backend.workspaceAction({ type: 'sync' });
  await backend.workspaceAction({
    type: 'confirm',
    browserId: '12345678abcdef90',
    account: claim ?? '',
  });
}
const onClose = vi.fn();
function open(): void {
  render(
    <>
      <ShareReportDialog
        runId="one"
        resultId={1}
        title="Notes"
        text={TEXT}
        onClose={onClose}
      />
      <ConfirmHost />
    </>,
  );
}

beforeEach(() => {
  localStorage.clear();
  useAppStore.setState(pristine, true);
  onClose.mockClear();
  seed();
});
afterEach(() => {
  vi.restoreAllMocks();
});

it('shows exactly what is shared and makes a link for 7 days', async () => {
  await connect();
  const user = userEvent.setup();
  const share = vi.spyOn(backend, 'shareRunReport');
  open();
  const dialog = screen.getByRole('dialog', { name: 'Share report link' });
  expect(dialog).toHaveTextContent(
    'Anyone with the link can read this report. Orchevia cannot.',
  );
  // The text as it is, not a formatted view that could hide something.
  expect(screen.getByRole('region', { name: 'What they will read' }).textContent).toBe(
    TEXT,
  );
  expect(dialog).toHaveTextContent('The name “Notes”');
  const days = screen.getByLabelText('Link works for');
  expect(days).toHaveValue('7');
  expect(within(days).getAllByRole('option')).toHaveLength(3);
  const create = screen.getByRole('button', { name: 'Create link' });
  await waitFor(() => {
    expect(create).toBeEnabled();
  });
  await expectNoAxeViolations();

  await user.click(create);
  const link = await screen.findByLabelText<HTMLInputElement>(/^Link that works until/);
  expect(share).toHaveBeenCalledExactlyOnceWith('one', 1, 7);
  expect(link.value).toMatch(/^https:\/\/[^/]+\/r\/[\w-]{22}#[\w-]{43}$/);
  await waitFor(() => {
    expect(link).toHaveFocus();
  });
  expect(screen.getByText(/The link is ready/)).toBeInTheDocument();
  const { links } = await backend.listSharedReports();
  expect((links[0]?.expiresAt ?? 0) - (links[0]?.createdAt ?? 0)).toBe(7 * DAY);
  await user.click(screen.getByRole('button', { name: 'Copy link' }));
  expect(await navigator.clipboard.readText()).toBe(link.value);
  await expectNoAxeViolations();

  await user.selectOptions(days, '1 day');
  await user.click(screen.getByRole('button', { name: 'Create another link' }));
  await waitFor(() => {
    expect(share).toHaveBeenLastCalledWith('one', 1, 1);
  });
  expect(await screen.findAllByLabelText(/^Link that works until/)).toHaveLength(2);
});

it('lists only the links of this run and deletes one after a question', async () => {
  await connect();
  await backend.shareRunReport('one', 1, 7);
  await backend.shareRunReport('two', 2, 7);
  const user = userEvent.setup();
  open();
  await user.click(await screen.findByRole('button', { name: 'Delete' }));
  const question = await screen.findByRole('alertdialog');
  await user.click(within(question).getByRole('button', { name: 'Cancel' }));
  expect((await backend.listSharedReports()).links).toHaveLength(2);
  await user.click(screen.getByRole('button', { name: 'Delete' }));
  await user.click(await screen.findByRole('button', { name: 'Delete link' }));
  await waitFor(() => {
    expect(screen.queryByLabelText(/^Link that works until/)).toBeNull();
  });
  expect((await backend.listSharedReports()).links.map((l) => l.runId)).toEqual(['two']);
});

it('explains how to connect when no computer is connected', async () => {
  const user = userEvent.setup();
  open();
  expect(
    await screen.findByText(
      /To share a link, connect this computer first in Settings under Connected devices\./,
    ),
  ).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Create link' })).toBeDisabled();
  await expectNoAxeViolations();
  await user.click(screen.getByRole('button', { name: 'Open Connected devices' }));
  expect(useAppStore.getState().view).toBe('settings');
  expect(onClose).toHaveBeenCalledOnce();
});

it('shows why the service made no link and stays usable', async () => {
  await connect();
  vi.spyOn(backend, 'shareRunReport').mockRejectedValue(
    new Error('Report links need a newer workspace service.'),
  );
  const user = userEvent.setup();
  open();
  const create = screen.getByRole('button', { name: 'Create link' });
  await waitFor(() => {
    expect(create).toBeEnabled();
  });
  await user.click(create);
  expect(
    await screen.findByText('Report links need a newer workspace service.'),
  ).toBeInTheDocument();
  expect(create).toBeEnabled();
});

it('keeps the limits of the desktop app in the preview', async () => {
  await expect(backend.shareRunReport('one', 1, 7)).rejects.toThrow(
    'connect this computer first',
  );
  await connect();
  await expect(backend.shareRunReport('one', 1, 2)).rejects.toThrow(
    'Choose 1, 7 or 30 days.',
  );
  await expect(backend.shareRunReport('one', 9, 7)).rejects.toThrow('has no report');
  await expect(backend.shareRunReport('open', 3, 7)).rejects.toThrow('has finished');
  for (let n = 0; n < 20; n++) await backend.shareRunReport('one', 1, 30);
  await expect(backend.shareRunReport('one', 1, 7)).rejects.toThrow('20 active');
  // An expired link makes room and is forgotten with its key.
  const now = Date.now();
  vi.spyOn(Date, 'now').mockReturnValue(now + 31 * DAY);
  expect((await backend.listSharedReports()).links).toEqual([]);
  vi.restoreAllMocks();
  await backend.shareRunReport('one', 1, 7);
  await backend.workspaceAction({ type: 'disconnect' });
  expect((await backend.listSharedReports()).links).toEqual([]);

  localStorage.clear();
  seed('x'.repeat(150_000));
  await connect();
  await expect(backend.shareRunReport('one', 1, 7)).rejects.toThrow('too long');
});

it('lists every link in Settings, and nothing without one', async () => {
  await connect();
  const { container, unmount } = render(<SharedReports />);
  await act(() => Promise.resolve());
  expect(container).toBeEmptyDOMElement();
  unmount();
  await backend.shareRunReport('one', 1, 7);
  await backend.shareRunReport('two', 2, 7);
  render(
    <main>
      <SharedReports />
      <ConfirmHost />
    </main>,
  );
  const card = await screen.findByRole('region', { name: 'Report links' });
  expect(within(card).getAllByText('Notes')).toHaveLength(2);
  await expectNoAxeViolations();
  const user = userEvent.setup();
  await user.click(within(card).getAllByRole('button', { name: 'Delete' })[0]!);
  await user.click(await screen.findByRole('button', { name: 'Delete link' }));
  await waitFor(() => {
    expect(within(card).getAllByText('Notes')).toHaveLength(1);
  });
});

it.each([
  { id: 'open', offered: false },
  { id: 'one', offered: true },
])('offers a link for the report of a finished run only: $id', async (run) => {
  await connect();
  await useAppStore.getState().refreshAll();
  const results = await backend.getRunResults(run.id);
  useAppStore.setState({ activeRunId: run.id, runResults: { [run.id]: results } });
  const user = userEvent.setup();
  render(<RunsView />);
  if (!run.offered) {
    await screen.findByRole('button', { name: 'Approve & continue' });
    expect(screen.queryByRole('button', { name: 'Share report link' })).toBeNull();
    return;
  }
  await user.click(await screen.findByRole('button', { name: 'Share report link' }));
  const dialog = await screen.findByRole('dialog', { name: 'Share report link' });
  expect(within(dialog).getByRole('region').textContent).toBe(TEXT);
  await user.keyboard('{Escape}');
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('says when the links of this computer could not be read', async () => {
  vi.spyOn(backend, 'listSharedReports').mockRejectedValue(new Error('Disk error.'));
  render(<SharedReports />);
  expect(await screen.findByText('Disk error.')).toBeVisible();
});
