import { expect, it } from 'vitest';
import { inboxCount, runsWaiting } from './inbox';
import type { Notification } from './scheduler';
import type { RunStatus, StoredRun } from './workflow';

const run = (id: string, status: RunStatus): StoredRun => ({
  id,
  workflowId: 'w',
  status,
  startedAt: '2027-01-01T10:00:00Z',
});
const entry = (id: number, kind: string, runId?: string, read = false): Notification => ({
  id,
  kind,
  title: 'Something',
  body: '',
  read,
  createdAt: '2027-01-01T10:00:00Z',
  ...(runId !== undefined && { runId }),
});

it('counts a run that waits once, also when its entry was read', () => {
  const runs = [run('a', 'paused'), run('b', 'running')];
  expect(inboxCount([], runs)).toBe(1);
  expect(inboxCount([entry(1, 'approval', 'a')], runs)).toBe(1);
  expect(inboxCount([entry(1, 'approval', 'a', true)], runs)).toBe(1);
  expect(inboxCount([entry(1, 'approval', 'a'), entry(2, 'failure', 'c')], runs)).toBe(2);
});

it('counts an entry of a run that is not known to wait', () => {
  expect(inboxCount([entry(1, 'approval', 'gone'), entry(2, 'message')], [])).toBe(2);
});

it('leaves out a run that only waits for the run it started', () => {
  const parent = {
    ...run('parent', 'paused'),
    execution: { options: {}, childPause: { runId: 'child' } },
  } as unknown as StoredRun;
  expect(runsWaiting([parent, run('child', 'paused')]).map(({ id }) => id)).toEqual([
    'child',
  ]);
});
