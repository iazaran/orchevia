import { expect, it } from 'vitest';
import { activityByDay, localDayStart, type RunStamp } from './dashboard';
import { reliability, reliabilityCsv } from './reliability';
import { timeBack } from './time-back';

const now = new Date(2026, 10, 3, 12).getTime();
const date = (ms: number): string => new Date(ms).toISOString();
const run = (
  status: RunStamp['status'],
  ago: number,
  extra: Partial<RunStamp> = {},
): RunStamp => ({
  workflowId: '=sensitive',
  status,
  startedAt: date(now - ago),
  ...extra,
});

it('ranks the latest failure streak before total failures and measures only known times', () => {
  const stamps = [
    run('succeeded', 9000, { finishedAt: date(now - 7000) }),
    run('succeeded', 12000, { finishedAt: date(now - 13000) }),
    run('failed', 10000),
    run('failed', 5000, { finishedAt: date(now - 1000) }),
    run('paused', 10, { finishedAt: date(now) }),
    run('failed', 1000, { failedRunId: 'private-id', finishedAt: date(now + 1000) }),
    run('cancelled', 0),
    run('succeeded', 100, { practice: true }),
    run('succeeded', 90, { unreadable: true }),
    run('running', 10, { workflowId: 'other' }),
  ];
  const report = reliability(stamps, now, 7);
  expect(report.skipped).toBe(1);
  expect(report.rows).toMatchObject([
    {
      failed: 3,
      succeeded: 2,
      rate: 40,
      active: 1,
      cancelled: 1,
      streak: 2,
      lastFailure: { failedRunId: 'private-id' },
      lastSuccess: date(now - 9000),
      timed: 2,
      medianMs: 3000,
    },
    { rate: null, medianMs: null },
  ]);
  const csv = reliabilityCsv(report);
  expect(csv).not.toMatch(/sensitive|private-id|other/);
  expect(csv.split('\n')[1]).toMatch(/^1,.*?,2,3,40,2,1,1,2,3000,1$/);
  expect(csv.split('\n')[2]).toMatch(/,0,0,,0,1,0,0,,1$/);
});

it('chooses local calendar dates, excluding practice, unreadable and future observations', () => {
  const saved = (n: number): RunStamp =>
    run('succeeded', 0, { startedAt: date(localDayStart(now, n)) });
  const future = run('succeeded', -1);
  const stamps = [
    saved(6),
    saved(7),
    saved(29),
    saved(30),
    future,
    run('failed', 0, { startedAt: 'unreadable' }),
  ];
  expect(reliability(stamps, now, 7).rows[0]?.succeeded).toBe(1);
  expect(reliability(stamps, now, 30).rows[0]?.succeeded).toBe(3);
  expect(activityByDay([future], now, 1)[0]?.succeeded).toBe(0);
  expect(
    timeBack(
      [future, run('succeeded', 0, { unreadable: true })],
      { '=sensitive': 15 },
      now,
    ).minutes,
  ).toBe(0);
});
