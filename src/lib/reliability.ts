import { localDay, localDayStart, type RunStamp } from './dashboard';
import { csvText } from './web-export';

export type WindowDays = 7 | 30;

interface Outcomes {
  workflowId: string;
  succeeded: number;
  failed: number;
  active: number;
  cancelled: number;
  streak: number;
  lastSuccess: string | null;
  lastFailure: RunStamp | null;
  durations: number[];
}

interface Report {
  from: number;
  now: number;
  skipped: number;
  rows: (Omit<Outcomes, 'durations'> & {
    finished: number;
    rate: number | null;
    medianMs: number | null;
    timed: number;
  })[];
}

function median(times: number[]): number | null {
  times.sort((a, b) => a - b);
  const middle = Math.floor(times.length / 2);
  const right = times[middle];
  if (right === undefined) return null;
  return times.length % 2 === 0 ? ((times[middle - 1] ?? right) + right) / 2 : right;
}

/** The same saved, top-level runs as Home. The backend omits child and test runs.
 * Streaks use start order among completed runs, also when two overlap. */
export function reliability(
  stamps: readonly RunStamp[],
  now: number,
  days: WindowDays,
): Report {
  const from = localDayStart(now, days - 1);
  const byWorkflow = new Map<string, Outcomes>();
  let skipped = 0;
  const ordered = stamps
    .map((run) => ({ run, start: Date.parse(run.startedAt) }))
    .filter(({ start }) => start >= from && start <= now)
    .sort((a, b) => b.start - a.start);
  for (const { run, start } of ordered) {
    if (run.unreadable) {
      skipped++;
      continue;
    }
    if (run.practice) continue;
    const row: Outcomes = byWorkflow.get(run.workflowId) ?? {
      workflowId: run.workflowId,
      succeeded: 0,
      failed: 0,
      active: 0,
      cancelled: 0,
      streak: 0,
      lastSuccess: null,
      lastFailure: null,
      durations: [],
    };
    byWorkflow.set(run.workflowId, row);
    if (run.status === 'failed' || run.status === 'succeeded') {
      const end = Date.parse(run.finishedAt ?? '');
      if (end >= start && end <= now) row.durations.push(end - start);
      if (run.status === 'failed') {
        row.failed++;
        row.lastFailure ??= run;
        if (row.lastSuccess === null) row.streak++;
      } else {
        row.succeeded++;
        row.lastSuccess ??= run.startedAt;
      }
    } else if (run.status === 'cancelled') row.cancelled++;
    else row.active++;
  }
  const rows = Array.from(byWorkflow.values(), ({ durations, ...row }) => {
    const finished = row.succeeded + row.failed;
    return {
      ...row,
      finished,
      rate: finished === 0 ? null : Math.round((100 * row.succeeded) / finished),
      timed: durations.length,
      medianMs: median(durations),
    };
  });
  rows.sort(
    (a, b) => b.streak - a.streak || b.failed - a.failed || b.finished - a.finished,
  );
  return { from, now, skipped, rows };
}

/** Keep the same row numbers as the screen. No user text, ids, inputs or results. */
export function reliabilityCsv(report: Report): string {
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return csvText(
    [
      'workflow_number',
      'from_local',
      'through_local',
      'time_zone',
      'succeeded',
      'failed',
      'success_percent',
      'consecutive_failures',
      'working_or_waiting',
      'cancelled',
      'timed',
      'median_ms',
      'skipped_in_window',
    ],
    report.rows.map((row, index) => [
      String(index + 1),
      localDay(report.from),
      localDay(report.now),
      zone,
      String(row.succeeded),
      String(row.failed),
      String(row.rate ?? ''),
      String(row.streak),
      String(row.active),
      String(row.cancelled),
      String(row.timed),
      String(row.medianMs ?? ''),
      String(report.skipped),
    ]),
  );
}
