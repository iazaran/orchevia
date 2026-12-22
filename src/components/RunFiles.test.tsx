import { afterEach, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { __setMockBackendForTests, getBackend } from '../lib/backend';
import { readLocal, writeLocal } from '../lib/storage';
import { MAX_TEXT_BYTES, type RunFile } from '../lib/outputs';
import { createDefaultProfile } from '../lib/agents';
import type { Workflow } from '../lib/workflow';
import { RunFilesPanel } from './RunFiles';

afterEach(() => {
  vi.restoreAllMocks();
});

async function runWritingFiles(
  prompt = 'Write post.md and draw cover.png, then social.csv.',
): Promise<{ runId: string }> {
  const backend = __setMockBackendForTests();
  const profile = await backend.saveAgentProfile(createDefaultProfile('claude'));
  const workflow: Workflow = {
    schemaVersion: 6,
    id: 'wf-files',
    name: 'Launch kit',
    nodes: [
      { id: 'start', type: 'start', position: { x: 0, y: 0 }, config: {} },
      {
        id: 'write',
        type: 'agent',
        label: 'Write the kit',
        position: { x: 0, y: 100 },
        config: {
          agentProfileId: profile.id,
          prompt,
        },
      },
      { id: 'end', type: 'end', position: { x: 0, y: 200 }, config: {} },
    ],
    edges: [
      { id: 'e1', source: 'start', target: 'write' },
      { id: 'e2', source: 'write', target: 'end' },
    ],
  };
  await backend.saveWorkflow(workflow);
  const { runId } = await backend.runWorkflow('wf-files');
  await waitFor(
    async () => {
      expect((await backend.getRun(runId))?.status).toBe('succeeded');
    },
    { timeout: 5000 },
  );
  return { runId };
}

it('lists what a run made and previews documents and images', async () => {
  const { runId } = await runWritingFiles();
  const { getBackend } = await import('../lib/backend');
  const run = await getBackend().getRun(runId);
  if (run === null) throw new Error('run missing');
  render(<RunFilesPanel key={run.id} run={run} refreshKey="1" />);
  const panel = await screen.findByRole('region', { name: 'Run files' });
  expect(within(panel).getByText('3')).toBeInTheDocument();
  expect(
    within(panel).getByText(/~\/Documents\/Orchevia\/Launch kit/),
  ).toBeInTheDocument();
  // The image tile gets a thumbnail.
  await waitFor(() => {
    expect(panel.querySelector('img')).not.toBeNull();
  });
  const user = userEvent.setup();
  await user.click(within(panel).getByRole('button', { name: 'Preview post.md' }));
  const dialog = await screen.findByRole('dialog', { name: 'File post.md' });
  expect(await within(dialog).findByText(/placeholder text/)).toBeInTheDocument();
  expect(within(dialog).getByRole('button', { name: 'Open' })).toBeInTheDocument();
  // Opening needs the desktop app; the reason is shown, not thrown away.
  await user.click(within(dialog).getByRole('button', { name: 'Show in folder' }));
  expect(
    await within(dialog).findByText('Opening files is available in the desktop app.'),
  ).toBeInTheDocument();
  await user.click(within(dialog).getByRole('button', { name: 'Close' }));
  await user.click(within(panel).getByRole('button', { name: 'Preview cover.png' }));
  const image = await screen.findByRole('dialog', { name: 'File cover.png' });
  await waitFor(() => {
    expect(within(image).getByRole('img')).toHaveAttribute(
      'src',
      expect.stringMatching(/^data:image\/svg\+xml;base64,/),
    );
  });
});

it('counts, expands and previews requested files only, including logs, patches and screenshots', async () => {
  const outputs = Array.from({ length: 11 }, (_, i) => `report-${String(i)}.md`);
  const { runId } = await runWritingFiles(
    `Read original.png and inputs/source.csv. Write ${outputs.join(', ')}, requested.log, requested.patch, queue.json and outputs/{{run.id}}/proof.png. Read other.png.`,
  );
  const backend = getBackend();
  const run = await backend.getRun(runId);
  if (run === null) throw new Error('run missing');
  const list = await backend.listRunFiles(runId);
  expect(list.files).toHaveLength(15);
  expect(list.truncated).toBe(false);
  const read = vi.spyOn(backend, 'readRunFile');
  render(<RunFilesPanel key={run.id} run={run} refreshKey="1" />);
  const panel = within(await screen.findByRole('region', { name: 'Run files' }));
  expect(panel.getByText('15')).toBeVisible();
  expect(panel.getAllByRole('button', { name: /^Preview / })).toHaveLength(12);
  const user = userEvent.setup();
  const toggle = panel.getByRole('button', { name: 'Show all outputs' });
  expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await user.click(toggle);
  expect(toggle).toHaveAttribute('aria-expanded', 'true');
  expect(panel.getAllByRole('button', { name: /^Preview / })).toHaveLength(15);
  for (const path of [
    'queue.json',
    'requested.log',
    'requested.patch',
    `outputs/${runId}/proof.png`,
  ]) {
    expect(panel.getByRole('button', { name: `Preview ${path}` })).toBeVisible();
  }
  expect(panel.queryByRole('button', { name: /original|source|other/ })).toBeNull();
  expect(read.mock.calls.every(([, path]) => path.endsWith('proof.png'))).toBe(true);
  await user.click(panel.getByRole('button', { name: 'Preview requested.patch' }));
  const dialog = within(
    await screen.findByRole('dialog', { name: 'File requested.patch' }),
  );
  expect(await dialog.findByText(/placeholder text/)).toBeVisible();
  const save = vi
    .spyOn(backend, 'saveRunFile')
    .mockResolvedValueOnce(null)
    .mockRejectedValueOnce(new Error('File unavailable'))
    .mockResolvedValueOnce('/tmp/copy.patch');
  const action = dialog.getByRole('button', { name: 'Save a copy' });
  await user.click(action);
  expect(dialog.queryByText(/Saved a copy/)).toBeNull();
  await user.click(action);
  expect(await dialog.findByText('File unavailable')).toBeVisible();
  await user.click(action);
  expect(await dialog.findByText('/tmp/copy.patch')).toBeVisible();
  expect(save).toHaveBeenLastCalledWith(
    runId,
    list.files.find((f) => f.relPath === 'requested.patch')?.path,
  );
  await user.keyboard('{Escape}');
  await user.click(panel.getByRole('button', { name: 'Show fewer outputs' }));
  expect(panel.getAllByRole('button', { name: /^Preview / })).toHaveLength(12);
});

it('filters persisted incidental files before thumbnails, read, open or save, and flags missing outputs', async () => {
  const { runId } = await runWritingFiles(
    'Read source.png. Write final.json and missing.log.',
  );
  const key = 'orchevia.mock-backend.v1';
  const saved = JSON.parse(readLocal(key) ?? '{}') as {
    runFiles: [string, (RunFile & { text?: string })[]][];
  };
  const files = saved.runFiles.find(([id]) => id === runId)?.[1];
  const first = files?.find((f) => f.relPath === 'final.json');
  if (!files || !first) throw new Error('no mock file');
  const other = (relPath: string): RunFile => ({
    ...first,
    kind: 'image',
    relPath,
    path: `${first.folder}/${relPath}`,
  });
  files.splice(
    0,
    files.length,
    first,
    other('source.png'),
    other('outputs/clipboard.png'),
    other('nested/repo.git/objects/screenshot.png'),
  );
  writeLocal(key, JSON.stringify(saved));
  const backend = __setMockBackendForTests();
  const run = await backend.getRun(runId);
  if (run === null) throw new Error('run missing');
  const read = vi.spyOn(backend, 'readRunFile');
  const { rerender } = render(<RunFilesPanel key={run.id} run={run} refreshKey="1" />);
  const panel = within(await screen.findByRole('region', { name: 'Run files' }));
  expect(panel.getByText('1')).toBeVisible();
  expect(panel.getByText('missing.log')).toBeVisible();
  expect(panel.getByText(/Requested file unavailable/)).toBeVisible();
  expect(panel.queryByRole('button', { name: 'Show all outputs' })).toBeNull();
  expect(read).not.toHaveBeenCalled();
  // Files inside Git's own storage are never served.
  const path = other('nested/repo.git/objects/screenshot.png').path;
  const refused = 'no longer available';
  await expect(backend.readRunFile(runId, path)).rejects.toThrow(refused);
  await expect(backend.openRunFile(runId, path, true)).rejects.toThrow(refused);
  await expect(backend.saveRunFile(runId, path)).rejects.toThrow(refused);
  // Other changes stay apart from the results and open on demand.
  await userEvent.click(panel.getByText('Other changed files'));
  const list = within(await panel.findByRole('list', { name: 'Other changed files' }));
  expect(list.getAllByRole('button').map((b) => b.getAttribute('aria-label'))).toEqual([
    'Preview outputs/clipboard.png',
    'Preview source.png',
  ]);
  expect(panel.getByText('1')).toBeVisible();
  await userEvent.click(list.getByRole('button', { name: 'Preview source.png' }));
  const dialog = await screen.findByRole('dialog', { name: 'File source.png' });
  await waitFor(() => {
    expect(within(dialog).queryByText('Loading…')).toBeNull();
  });
  expect(within(dialog).queryByText(/no longer available/)).toBeNull();
  // A step that finishes meanwhile refreshes the list and keeps the preview.
  rerender(<RunFilesPanel key={run.id} run={run} refreshKey="2" />);
  expect(screen.getByRole('dialog', { name: 'File source.png' })).toBeVisible();
});

it('downloads the complete original when the browser preview is truncated', async () => {
  const { runId } = await runWritingFiles('Write proof.patch.');
  const key = 'orchevia.mock-backend.v1';
  const saved = JSON.parse(readLocal(key) ?? '{}') as {
    runFiles: [string, (RunFile & { text?: string })[]][];
  };
  const file = saved.runFiles.find(([id]) => id === runId)?.[1][0];
  if (!file) throw new Error('no mock output');
  file.text = 'x'.repeat(MAX_TEXT_BYTES + 10);
  file.size = file.text.length;
  writeLocal(key, JSON.stringify(saved));
  const backend = __setMockBackendForTests();
  const preview = await backend.readRunFile(runId, file.path);
  expect(preview.truncated).toBe(true);
  expect(preview.text).toHaveLength(MAX_TEXT_BYTES);

  const createObjectURL = vi.fn((_blob: Blob) => 'blob:download');
  const revokeObjectURL = vi.fn();
  vi.stubGlobal('URL', { createObjectURL, revokeObjectURL });
  const click = vi
    .spyOn(HTMLAnchorElement.prototype, 'click')
    .mockImplementation(() => {});
  try {
    await expect(backend.saveRunFile(runId, file.path)).resolves.toBe('proof.patch');
    expect(createObjectURL.mock.calls[0]?.[0].size).toBe(file.size);
    expect(click).toHaveBeenCalledTimes(1);
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:download');
  } finally {
    vi.unstubAllGlobals();
  }
});

it('leaves out copies of your own inputs and lock files', async () => {
  const { runId } = await runWritingFiles(
    'Read inputs/sales.csv, refresh package-lock.json, set video.mp4.part, draft.md~ and ~$brief.docx aside and write insights.md.',
  );
  const { getBackend } = await import('../lib/backend');
  const listed = await getBackend().listRunFiles(runId);
  expect(listed.files.map((f) => f.relPath)).toEqual(['insights.md']);
  const run = await getBackend().getRun(runId);
  if (run === null) throw new Error('run missing');
  render(<RunFilesPanel key={run.id} run={run} refreshKey="1" />);
  const panel = await screen.findByRole('region', { name: 'Run files' });
  expect(within(panel).getByText('1')).toBeInTheDocument();
  expect(within(panel).queryByText('sales.csv')).toBeNull();
});

it('keeps a quiet line when a finished run only touched files not worth listing', async () => {
  const { runId } = await runWritingFiles(
    'Read inputs/talk.mp4 and update package-lock.json.',
  );
  const { getBackend } = await import('../lib/backend');
  const run = await getBackend().getRun(runId);
  if (run === null) throw new Error('run missing');
  const changed = vi.spyOn(getBackend(), 'listChangedFiles');
  render(<RunFilesPanel key={run.id} run={run} refreshKey="1" />);
  const line = await screen.findByText('Other changed files');
  expect(screen.queryByRole('region', { name: 'Run files' })).toBeNull();
  // Looking through the folders waits until someone asks.
  expect(changed).not.toHaveBeenCalled();
  await userEvent.click(line);
  expect(await screen.findByText(/No other files changed/)).toBeInTheDocument();
});

it('says so when a finished run’s folders were too large to look through', async () => {
  const { runId } = await runWritingFiles('Read inputs/talk.mp4.');
  const { getBackend } = await import('../lib/backend');
  const backend = getBackend();
  const run = await backend.getRun(runId);
  if (run === null) throw new Error('run missing');
  vi.spyOn(backend, 'listRunFiles').mockResolvedValue({
    folders: ['/home/me/project'],
    files: [],
    truncated: true,
  });
  render(<RunFilesPanel key={run.id} run={run} refreshKey="1" />);
  const panel = await screen.findByRole('region', { name: 'Run files' });
  expect(within(panel).getByText(/too many entries/)).toBeInTheDocument();
});

it('shows nothing for a run that made no files, and refuses other paths', async () => {
  const backend = __setMockBackendForTests();
  const workflow: Workflow = {
    schemaVersion: 6,
    id: 'wf-none',
    name: 'Nothing',
    nodes: [
      { id: 'start', type: 'start', position: { x: 0, y: 0 }, config: {} },
      { id: 'end', type: 'end', position: { x: 0, y: 100 }, config: {} },
    ],
    edges: [{ id: 'e1', source: 'start', target: 'end' }],
  };
  await backend.saveWorkflow(workflow);
  const { runId } = await backend.runWorkflow('wf-none');
  // A finished run that made nothing shows nothing.
  await waitFor(
    async () => {
      expect((await backend.getRun(runId))?.status).toBe('succeeded');
    },
    { timeout: 5000 },
  );
  const run = await backend.getRun(runId);
  if (run === null) throw new Error('run missing');
  const { container } = render(<RunFilesPanel key={run.id} run={run} refreshKey="0" />);
  await waitFor(async () => {
    expect((await backend.listRunFiles(runId)).files).toEqual([]);
  });
  expect(container).toBeEmptyDOMElement();
  await expect(backend.readRunFile(runId, '/etc/passwd')).rejects.toThrow(
    'no longer available',
  );
  await expect(backend.listRunFiles('missing')).rejects.toThrow('Run not found.');
});

it('keeps one open run per workspace folder and same-named files apart', async () => {
  const backend = __setMockBackendForTests();
  const profile = await backend.saveAgentProfile(createDefaultProfile('claude'));
  const workflow: Workflow = {
    schemaVersion: 6,
    id: 'wf-gate',
    name: 'Gate',
    nodes: [
      { id: 'start', type: 'start', position: { x: 0, y: 0 }, config: {} },
      {
        id: 'a',
        type: 'agent',
        position: { x: 0, y: 100 },
        config: { agentProfileId: profile.id, prompt: 'Write report.md' },
      },
      {
        id: 'b',
        type: 'agent',
        position: { x: 0, y: 200 },
        config: {
          agentProfileId: profile.id,
          prompt: 'Write report.md here too',
          workingDir: '/tmp/elsewhere',
        },
      },
      { id: 'wait', type: 'approval', position: { x: 0, y: 300 }, config: {} },
      { id: 'end', type: 'end', position: { x: 0, y: 400 }, config: {} },
    ],
    edges: [
      { id: 'e1', source: 'start', target: 'a' },
      { id: 'e2', source: 'a', target: 'b' },
      { id: 'e3', source: 'b', target: 'wait' },
      { id: 'e4', source: 'wait', target: 'end' },
    ],
  };
  await backend.saveWorkflow(workflow);
  const { runId } = await backend.runWorkflow('wf-gate');
  await waitFor(
    async () => {
      expect((await backend.getRun(runId))?.status).toBe('paused');
    },
    { timeout: 5000 },
  );
  expect((await backend.getRun(runId))?.execution?.workspace).toBe(
    '~/Documents/Orchevia/Gate (wfgate)',
  );
  await expect(backend.runWorkflow('wf-gate')).rejects.toThrow(
    "'Gate' already has a run open in its workspace folder.",
  );
  // A dry run touches no folder.
  await expect(
    backend.runWorkflow('wf-gate', {}, { dryRun: true, fixtures: {} }),
  ).resolves.toBeDefined();
  const listed = await backend.listRunFiles(runId);
  expect(listed.files.map((f) => f.path).sort()).toEqual([
    '/tmp/elsewhere/report.md',
    '~/Documents/Orchevia/Gate (wfgate)/report.md',
  ]);
  expect(listed.folders).toEqual([
    '/tmp/elsewhere',
    '~/Documents/Orchevia/Gate (wfgate)',
  ]);
});

it('recovers in the failed run’s folder once no other run is open there', async () => {
  const backend = __setMockBackendForTests();
  const workflow: Workflow = {
    schemaVersion: 6,
    id: 'wf-recover',
    name: 'Recover',
    nodes: [
      { id: 'start', type: 'start', position: { x: 0, y: 0 }, config: {} },
      {
        id: 'cmd',
        type: 'command',
        position: { x: 0, y: 100 },
        config: { executable: 'echo', args: ['notes.md'] },
      },
      { id: 'gate', type: 'approval', position: { x: 0, y: 200 }, config: {} },
      { id: 'end', type: 'end', position: { x: 0, y: 300 }, config: {} },
    ],
    edges: [
      { id: 'e1', source: 'start', target: 'cmd' },
      { id: 'e2', source: 'cmd', target: 'gate' },
      { id: 'e3', source: 'gate', target: 'end' },
    ],
  };
  await backend.saveWorkflow(workflow);
  const paused = async (id: string): Promise<void> => {
    await waitFor(
      async () => {
        expect((await backend.getRun(id))?.status).toBe('paused');
      },
      { timeout: 5000 },
    );
  };
  const { runId: first } = await backend.runWorkflow('wf-recover');
  await paused(first);
  await backend.approveRun(first, false);
  expect((await backend.getRun(first))?.status).toBe('failed');
  const { runId: second } = await backend.runWorkflow('wf-recover');
  await paused(second);
  const plan = await backend.previewRecovery(first);
  const choices = Object.fromEntries(
    plan.nodes.map((n) => [n.nodeId, n.choices.includes('reuse') ? 'reuse' : 'replay']),
  ) as Record<string, 'reuse' | 'replay'>;
  await expect(
    backend.recoverRun(first, choices, plan.fingerprint, 'req-ws-1'),
  ).rejects.toThrow("'Recover' already has a run open in its workspace folder.");
  await backend.cancelRun(second);
  const { runId: recovered } = await backend.recoverRun(
    first,
    choices,
    plan.fingerprint,
    'req-ws-2',
  );
  expect((await backend.getRun(recovered))?.execution?.workspace).toBe(
    (await backend.getRun(first))?.execution?.workspace,
  );
});

it('leaves Activity next on a waiting run with no files yet and stores choices trimmed', async () => {
  const backend = __setMockBackendForTests();
  const workflow: Workflow = {
    schemaVersion: 6,
    id: 'wf-wait',
    name: 'Wait',
    inputs: [{ name: 'tone', options: ['Friendly', 'Formal'] }],
    nodes: [
      { id: 'start', type: 'start', position: { x: 0, y: 0 }, config: {} },
      { id: 'gate', type: 'approval', position: { x: 0, y: 100 }, config: {} },
      { id: 'end', type: 'end', position: { x: 0, y: 200 }, config: {} },
    ],
    edges: [
      { id: 'e1', source: 'start', target: 'gate' },
      { id: 'e2', source: 'gate', target: 'end' },
    ],
  };
  await backend.saveWorkflow(workflow);
  const { runId } = await backend.runWorkflow('wf-wait', { tone: ' Formal ' });
  await waitFor(
    async () => {
      expect((await backend.getRun(runId))?.status).toBe('paused');
    },
    { timeout: 5000 },
  );
  const run = await backend.getRun(runId);
  if (run === null) throw new Error('run missing');
  expect(run.inputs?.tone).toBe('Formal');
  const list = vi.spyOn(backend, 'listRunFiles');
  const { container } = render(<RunFilesPanel key={run.id} run={run} refreshKey="0" />);
  await waitFor(() => expect(list).toHaveBeenCalledWith(runId));
  expect(container).toBeEmptyDOMElement();
});

it('fills ticket variables from a GitHub issue in the browser preview', async () => {
  const backend = __setMockBackendForTests();
  const profile = await backend.saveAgentProfile(createDefaultProfile('claude'));
  const workflow: Workflow = {
    schemaVersion: 6,
    id: 'wf-issue',
    name: 'Issue',
    defaults: { repoDir: '/repo' },
    inputs: [{ name: 'issueNumber', required: true }],
    nodes: [
      { id: 'start', type: 'start', position: { x: 0, y: 0 }, config: {} },
      {
        id: 'issue',
        type: 'github',
        position: { x: 0, y: 100 },
        config: { githubOp: { op: 'issueDetails', number: 0 } },
      },
      {
        id: 'impl',
        type: 'agent',
        position: { x: 0, y: 200 },
        config: {
          agentProfileId: profile.id,
          prompt: 'Implement {{ticket.key}}: {{ticket.title}}',
        },
      },
      { id: 'end', type: 'end', position: { x: 0, y: 300 }, config: {} },
    ],
    edges: [
      { id: 'e1', source: 'start', target: 'issue' },
      { id: 'e2', source: 'issue', target: 'impl' },
      { id: 'e3', source: 'impl', target: 'end' },
    ],
  };
  await backend.saveWorkflow(workflow);
  const { runId } = await backend.runWorkflow('wf-issue', { issueNumber: '#42' });
  await waitFor(
    async () => {
      expect((await backend.getRun(runId))?.status).toBe('succeeded');
    },
    { timeout: 5000 },
  );
  const rows = await backend.getRunResults(runId);
  expect(rows.find((r) => r.nodeId === 'impl')?.stdout).toContain(
    'Implement #42: Mock issue 42',
  );
});

it('reads an issue number the way the engine does in the browser preview', async () => {
  const backend = __setMockBackendForTests();
  const workflow = (op: 'issueDetails' | 'commentIssue'): Workflow => ({
    schemaVersion: 6,
    id: `wf-${op}`,
    name: op,
    defaults: { repoDir: '/repo' },
    inputs: [{ name: 'issueNumber', required: true }],
    nodes: [
      { id: 'start', type: 'start', position: { x: 0, y: 0 }, config: {} },
      {
        id: 'g',
        type: 'github',
        position: { x: 0, y: 100 },
        config: {
          githubOp:
            op === 'issueDetails'
              ? { op, number: 0 }
              : { op, number: 0, body: 'Fixed in the latest build.' },
        },
      },
      { id: 'end', type: 'end', position: { x: 0, y: 200 }, config: {} },
    ],
    edges: [
      { id: 'e1', source: 'start', target: 'g' },
      { id: 'e2', source: 'g', target: 'end' },
    ],
  });
  const finish = async (
    op: 'issueDetails' | 'commentIssue',
    issueNumber: string,
  ): Promise<{ status: string | undefined; row: string }> => {
    await backend.saveWorkflow(workflow(op));
    const { runId } = await backend.runWorkflow(`wf-${op}`, { issueNumber });
    let status: string | undefined;
    await waitFor(
      async () => {
        status = (await backend.getRun(runId))?.status;
        expect(['succeeded', 'failed']).toContain(status);
      },
      { timeout: 5000 },
    );
    const row = (await backend.getRunResults(runId)).find((r) => r.nodeId === 'g');
    return { status, row: `${row?.stdout ?? ''}${row?.error ?? ''}` };
  };
  // Leading '#' marks, a '+' and zeros read as Rust's u64 parse reads them.
  expect((await finish('issueDetails', ' ##+007 ')).row).toContain('#7 Mock issue 7');
  expect((await finish('commentIssue', '#12')).row).toContain('issue #12');
  const missing = await finish('commentIssue', 'none');
  expect(missing.status).toBe('failed');
  expect(missing.row).toContain('provide inputs.issueNumber');
});

it('bounds concurrent thumbnail reads and cancels the queue on navigation', async () => {
  const backend = __setMockBackendForTests();
  const startedAt = new Date().toISOString();
  const files: RunFile[] = Array.from({ length: 14 }, (_, i) => ({
    folder: '/reports',
    path: '/reports/' + String(i) + '.png',
    relPath: String(i) + '.png',
    kind: 'image',
    size: 32,
    modifiedAt: startedAt,
  }));
  vi.spyOn(backend, 'listRunFiles').mockResolvedValue({
    files,
    folders: ['/reports'],
    truncated: false,
  });
  let resume: () => void = () => undefined;
  const wait = new Promise<void>((resolve) => {
    resume = resolve;
  });
  const read = vi.spyOn(backend, 'readRunFile').mockImplementation(async () => {
    await wait;
    throw new Error('closed');
  });
  const view = render(
    <RunFilesPanel
      run={{ id: 'sample', workflowId: 'w', status: 'succeeded', startedAt }}
      refreshKey="1"
    />,
  );
  await waitFor(() => expect(read).toHaveBeenCalled());
  expect(read).toHaveBeenCalledTimes(2);
  view.unmount();
  resume();
  await wait;
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(read).toHaveBeenCalledTimes(2);
});

it('previews a PDF from a blob the content policy allows, and releases it', async () => {
  const { runId } = await runWritingFiles('Write report.pdf.');
  const backend = getBackend();
  const run = await backend.getRun(runId);
  if (run === null) throw new Error('run missing');
  vi.spyOn(backend, 'readRunFile').mockResolvedValue({
    path: '/runs/report.pdf',
    kind: 'pdf',
    mime: 'application/pdf',
    size: 8,
    base64: btoa('%PDF-1.7'),
    truncated: false,
  });
  // jsdom has no blob URLs.
  const created: Blob[] = [];
  const revoke = vi.fn();
  vi.stubGlobal(
    'URL',
    Object.assign(class extends URL {}, {
      createObjectURL: (blob: Blob) => {
        created.push(blob);
        return 'blob:orchevia/' + String(created.length);
      },
      revokeObjectURL: revoke,
    }),
  );
  try {
    render(<RunFilesPanel key={run.id} run={run} refreshKey="1" />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Preview report.pdf' }));
    const dialog = await screen.findByRole('dialog', { name: 'File report.pdf' });
    await waitFor(() => {
      expect(dialog.querySelector('object')).not.toBeNull();
    });
    const shown = dialog.querySelector('object');
    expect(shown).toHaveAttribute('type', 'application/pdf');
    expect(shown?.getAttribute('data')).toMatch(/^blob:/);
    const blob = created.at(-1);
    expect(blob?.type).toBe('application/pdf');
    expect(blob?.size).toBe(8);
    await user.click(within(dialog).getByRole('button', { name: 'Close' }));
    expect(revoke).toHaveBeenCalledTimes(created.length);
  } finally {
    vi.unstubAllGlobals();
  }
});
