import { useMemo, useState } from 'react';
import { Segmented } from './Segmented';
import {
  NODE_KIND_META,
  type StoredNodeResult,
  type StoredRun,
  type Workflow,
} from '../lib/workflow';
import { reportedSpend, timelineEntries } from '../lib/run-controls';
import { CLI_COST_EXPLANATION, formatDurationMs } from '../lib/usage';
import { stepLabel, stepStatusText, timelineBarStatus } from '../lib/run-report';

export function RunTimeline({
  run,
  workflow,
  results,
  now,
  controls,
  hasQuestions,
}: {
  run: StoredRun;
  workflow: Workflow;
  results: StoredNodeResult[];
  now?: number;
  controls?: React.ReactNode;
  hasQuestions?: boolean;
}): React.JSX.Element {
  const current =
    now ?? Date.parse(run.finishedAt ?? results.at(-1)?.finishedAt ?? run.startedAt);
  const start = Date.parse(run.startedAt);
  const end = ['running', 'paused'].includes(run.status)
    ? current
    : Date.parse(run.finishedAt ?? '');
  const elapsed =
    Number.isFinite(start) && Number.isFinite(end) && end >= start ? end - start : null;
  const entries = timelineEntries(run, results, current);
  const [mode, setMode] = useState<'activity' | 'timing'>('activity');
  const timing = mode === 'timing';
  const nodes = useMemo(() => new Map(workflow.nodes.map((n) => [n.id, n])), [workflow]);
  const spend = useMemo(
    () => reportedSpend(workflow, results, run.execution?.options.dryRun),
    [workflow, results, run.execution?.options.dryRun],
  );
  const extent = timing
    ? entries.reduce(
        (max, e) => Math.max(max, (e.offsetMs ?? 0) + (e.durationMs ?? 0)),
        Math.max(1, elapsed ?? 0),
      )
    : 1;
  const live = run.status === 'running' || run.status === 'paused';
  const latest = new Map<string, number>();
  for (const entry of entries) latest.set(entry.nodeId, entry.id);
  const active: string[] = [];
  const earlier: number[] = [];
  const skipped: number[] = [];
  const visible: number[] = [];
  entries.forEach((entry, i) => {
    if (live && entry.status === 'running')
      active.push(stepLabel(entry.nodeId, nodes.get(entry.nodeId)?.label));
    if (!timing && entry.status === 'skipped') skipped.push(i);
    else if (
      !timing &&
      latest.get(entry.nodeId) !== entry.id &&
      ['failed', 'retrying', 'succeeded', 'correcting'].includes(entry.status)
    )
      earlier.push(i);
    else visible.push(i);
  });
  const waiting =
    run.execution?.spendPause ||
    run.execution?.usagePause ||
    run.execution?.feedback?.pause;
  const renderRow = (index: number): React.JSX.Element | null => {
    const entry = entries[index];
    if (!entry) return null;
    const row = results[index];
    const node = nodes.get(entry.nodeId);
    const meta = node && NODE_KIND_META[node.type];
    const label = stepLabel(entry.nodeId, node?.label);
    const status =
      entry.status === 'paused' && latest.get(entry.nodeId) !== entry.id
        ? 'waited'
        : stepStatusText(entry.status);
    const time = entry.reused
      ? 'Reused output'
      : entry.durationMs === null
        ? 'Timing unknown'
        : entry.durationMs === 0
          ? '0ms'
          : formatDurationMs(entry.durationMs) +
            (entry.offsetMs === null ? ' (position unknown)' : '');
    return (
      <div
        key={entry.id}
        className={timing ? 'timeline-row' : 'activity-row'}
        style={{ ['--node-accent' as string]: meta?.accent }}
      >
        <a
          href={'#run-result-' + String(entry.id)}
          title={
            label +
            (meta ? ' · ' + meta.label : '') +
            (row
              ? ' · ' + row.startedAt + (row.finishedAt ? ' → ' + row.finishedAt : '')
              : '')
          }
        >
          <span className="timeline-step" aria-hidden="true" title={meta?.label}>
            {index + 1}
          </span>
          <span className="sr-only">Step {index + 1}:</span> {label}
          {entry.attempt > 1 && ' · attempt ' + String(entry.attempt)}
        </a>
        {timing && (
          <div className="timeline-track" aria-hidden="true">
            {entry.offsetMs !== null && entry.durationMs !== null && (
              <span
                className="timeline-bar"
                style={{
                  left: String((entry.offsetMs / extent) * 100) + '%',
                  width: String(Math.max(0.5, (entry.durationMs / extent) * 100)) + '%',
                }}
              />
            )}
          </div>
        )}
        <span className="activity-facts">
          <span className={'activity-state status-' + timelineBarStatus(entry.status)}>
            {status}
          </span>
          <span className="field-hint">{time}</span>
        </span>
      </div>
    );
  };
  return (
    <section className="tool-card run-timeline" aria-label="Run timeline">
      <div className="activity-header">
        <Segmented
          label="Run timeline view"
          size="small"
          value={mode}
          options={[
            { value: 'activity', label: 'Activity' },
            { value: 'timing', label: 'Timing' },
          ]}
          onChange={setMode}
        />
        <span className="field-hint">
          Elapsed:{' '}
          {elapsed === null
            ? 'unknown'
            : elapsed === 0
              ? '0ms'
              : formatDurationMs(elapsed)}
          {timing ? ' · Parallel bars share one time axis.' : ''}
        </span>
        {controls}
      </div>
      {live && (active.length > 0 || run.status === 'paused' || hasQuestions) && (
        <div className="activity-now" aria-live="polite">
          {(hasQuestions || run.execution?.questionsPause) && (
            <a href="#run-questions">Answer questions</a>
          )}
          {run.status === 'paused' && !run.execution?.questionsPause && (
            <a href="#run-actions">{waiting ? 'Review pause' : 'Review approval'}</a>
          )}
          {active.length > 0 && (
            <span>
              {active.length} running · {active.join(' · ')}
            </span>
          )}
        </div>
      )}
      {run.execution?.options.dryRun ? (
        <p className="field-hint">Simulated test — no actual spend.</p>
      ) : spend.reportedAttempts + spend.unknownAttempts > 0 ? (
        <details className="cli-usage-details">
          <summary>CLI usage details</summary>
          <p className="field-hint">{CLI_COST_EXPLANATION}</p>
          <p className="field-hint">
            {spend.reportedAttempts > 0
              ? `API value: USD ${spend.reportedUsd.toFixed(4)}`
              : 'No dollar estimate reported'}{' '}
            · {spend.reportedAttempts} reported attempt
            {spend.reportedAttempts === 1 ? '' : 's'} · {spend.unknownAttempts} attempt
            {spend.unknownAttempts === 1 ? '' : 's'} without a USD report.{' '}
            {spend.unknownAttempts > 0 ? 'Estimate is partial.' : ''}
          </p>
        </details>
      ) : null}
      {entries.length === 0 ? (
        <p className="field-hint">No step timing yet.</p>
      ) : (
        <div className="timeline-rows">
          {visible.map(renderRow)}
          {earlier.length > 0 && (
            <details>
              <summary>
                {earlier.length} earlier attempt{earlier.length > 1 ? 's' : ''}
              </summary>
              {earlier.map(renderRow)}
            </details>
          )}
          {skipped.length > 0 && (
            <details>
              <summary>
                {skipped.length} skipped step{skipped.length > 1 ? 's' : ''}
              </summary>
              {skipped.map(renderRow)}
            </details>
          )}
        </div>
      )}
    </section>
  );
}
