import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';
import execution from '../test/n8n/execution.json';
import pinned from '../test/n8n/pinned.json';
import schedule from '../test/n8n/schedule-http-sheets.json';
import { __setMockBackendForTests, getBackend, type Backend } from '../lib/backend';
import type { ImportReport } from '../lib/import-report';
import { prepareImportText } from '../lib/n8n-import';
import { missingIn, finished } from '../lib/unfinished';
import { useImportReport } from '../lib/useImportReport';
import type { StoredWorkflow } from '../lib/workflow';
import { useAppStore } from '../store';
import { ImportReportDialog } from './ImportReport';
import { decodeAsNew } from './importWorkflow';

let backend: Backend;
beforeEach(() => {
  localStorage.clear();
  backend = __setMockBackendForTests();
  useAppStore.setState({ profiles: [], pendingAutomation: null, view: 'workflows' });
});

const onShow = vi.fn();
function Page({ workflow }: { workflow: StoredWorkflow }): React.JSX.Element | null {
  const { report, show } = useImportReport(workflow.id);
  return report === null ? null : (
    <ImportReportDialog
      workflow={workflow}
      report={report}
      onChange={(next) => show({ workflowId: workflow.id, report: next })}
      onShow={onShow}
      onClose={vi.fn()}
    />
  );
}

async function open(file: unknown, connected = false): Promise<StoredWorkflow> {
  const { json, report } = prepareImportText(JSON.stringify(file));
  const { workflow } = await decodeAsNew(json);
  if (connected)
    workflow.nodes = workflow.nodes.map((node) =>
      missingIn(node) === undefined ? node : finished(node),
    );
  const stored = await backend.saveWorkflow(workflow);
  await backend.saveImportReport(stored.id, report as ImportReport);
  render(<Page workflow={stored} />);
  await screen.findByRole('dialog', { name: 'What came from n8n' });
  return stored;
}

it('shows every line with its step, and keeps what the person has done', async () => {
  const user = userEvent.setup();
  const stored = await open(pinned);
  const nodes = screen.getByRole('region', { name: /^Nodes/ });
  const lines = within(nodes)
    .getAllByRole('listitem')
    .filter((item) => item.classList.contains('import-line'));
  expect(lines.map((line) => line.querySelector('strong')?.textContent)).toEqual([
    'Every morning',
    'Read the news',
    'Newest two',
    'Tell the team',
  ]);
  expect(lines[2]).toHaveTextContent('Works the same');
  expect(lines[3]).toHaveTextContent('You have to connect it again');
  expect(lines[3]).toHaveTextContent('A run stops here until this step is finished.');
  expect(screen.getByText('One step is not finished. A run stops there.')).toBeVisible();

  await user.click(within(nodes).getByRole('button', { name: 'Tell the team' }));
  expect(onShow).toHaveBeenCalledWith('tell_the_team');

  await user.click(screen.getByRole('checkbox', { name: 'Connected: Tell the team' }));
  await waitFor(async () => {
    const kept = await backend.importReport(stored.id);
    expect(kept?.lines.find(({ name }) => name === 'Tell the team')?.done).toBe(true);
  });
  await user.click(screen.getByRole('radio', { name: /Left to do/ }));
  expect(screen.queryByText('Tell the team')).toBeNull();
  expect(screen.queryByText('Newest two')).toBeNull();
  expect(screen.getAllByText('Read the news').length).toBeGreaterThan(0);
});

it('puts a check mark back when it could not be saved', async () => {
  const user = userEvent.setup();
  await open(pinned);
  vi.spyOn(getBackend(), 'saveImportReport').mockRejectedValue(new Error('Disk full.'));
  const mark = screen.getByRole('checkbox', { name: 'Connected: Tell the team' });
  await user.click(mark);
  expect(await screen.findByText('Disk full.')).toBeVisible();
  expect(mark).not.toBeChecked();
});

it('switches nothing on, and opens the form with the time of n8n', async () => {
  const user = userEvent.setup();
  const stored = await open(schedule);
  const starts = screen.getByRole('region', { name: 'How it can start by itself' });
  expect(starts).toHaveTextContent('Every weekday at 7:30 AM');
  expect(starts).toHaveTextContent('Time zone: Europe/Brussels');
  expect(within(starts).getByText('Off')).toBeVisible();
  expect(starts).toHaveTextContent('Finish the steps first.');
  await user.click(within(starts).getByRole('button', { name: 'Set it up…' }));
  expect(await backend.listSchedules()).toEqual([]);
  expect(useAppStore.getState().view).toBe('automations');
  expect(useAppStore.getState().pendingAutomation).toMatchObject({
    kind: 'schedule',
    schedule: { workflowId: stored.id, timezone: 'Europe/Brussels' },
  });
});

const choose = async (value: unknown): Promise<void> => {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  await userEvent.upload(
    screen.getByLabelText('Saved run of n8n'),
    new File([text], 'run.json', { type: 'application/json' }),
  );
};

it('compares with a saved run, step by step and at the end', async () => {
  const user = userEvent.setup();
  const stored = await open(pinned, true);
  expect(screen.getByText('Every step is finished.')).toBeVisible();
  const part = screen.getByRole('region', { name: 'Compare with n8n' });
  expect(within(part).queryByRole('button', { name: 'Compare with n8n' })).toBeNull();
  await choose(execution);
  expect(await within(part).findByText('n8n run 231 of 2026-12-21')).toBeVisible();
  await user.click(within(part).getByRole('button', { name: 'Compare with n8n' }));
  const list = await within(part).findByRole('list', {
    name: 'Compared with n8n, step by step',
    hidden: true,
  });
  const lines = [...list.children].map((item) => item.textContent);
  expect(lines[0]).toMatch(/^Read the newsNot tested.*answer of n8n was used/);
  expect(lines[1]).toMatch(/^Newest twoSame/);
  expect(lines[2]).toMatch(/^Tell the teamSame/);
  expect(lines[3]).toMatch(/^The end resultSame/);
  expect((await backend.listExamples(stored.id)).map((one) => one.enabled)).toEqual([
    true,
  ]);
});

it('shows both values where Orchevia does something else', async () => {
  const user = userEvent.setup();
  await open(pinned, true);
  const other = structuredClone(execution);
  const [sent] = other.data.resultData.runData['Tell the team'];
  sent!.data.main[0]![0]!.json.message.text = 'Another text';
  await choose(other);
  await user.click(await screen.findByRole('button', { name: 'Compare with n8n' }));
  const list = await screen.findByRole('list', {
    name: 'Compared with n8n, step by step',
    hidden: true,
  });
  const end = [...list.children][3];
  expect(end).toHaveTextContent('Different');
  expect(end).toHaveTextContent(/n8nAnother text/);
  expect(end).toHaveTextContent(/OrcheviaNew oven: https:\/\/news.example\/1/);
});

it('says why a file cannot be used', async () => {
  await open(pinned);
  await choose('{"nodes": 5}');
  expect(await screen.findByText(/This is not a saved run of n8n/)).toBeVisible();
  await choose({ ...execution, status: 'running' });
  expect(await screen.findByText(/This run was not over in n8n/)).toBeVisible();
});

it('saves the report as a file', async () => {
  const user = userEvent.setup();
  await open(pinned);
  const save = vi
    .spyOn(getBackend(), 'saveTextAs')
    .mockResolvedValue('/home/me/News-import.md');
  await user.click(screen.getByRole('button', { name: 'Save as a file…' }));
  expect(
    await screen.findByText('Saved the report to /home/me/News-import.md.'),
  ).toBeVisible();
  expect(save).toHaveBeenCalledWith(
    'News for the team-import.md',
    expect.stringContaining('# Import of “News for the team” from n8n'),
  );
});

it('has no report for a workflow that was made here', async () => {
  const [sample] = await backend.listWorkflows();
  render(<Page workflow={sample!} />);
  await act(() => Promise.resolve());
  expect(screen.queryByRole('dialog')).toBeNull();
});
