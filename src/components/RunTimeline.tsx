import { useMemo } from 'react';
import { decimals, shown, t } from '../lib/language';
import {
  NODE_KIND_META,
  type StoredNodeResult,
  type StoredRun,
  type Workflow,
} from '../lib/workflow';
import { heldBy } from '../lib/nested';
import {
  reportedSpend,
  supersededByCorrections,
  timelineEntries,
} from '../lib/run-controls';
import { planOf } from '../lib/plan';
import { CLI_COST_EXPLANATION, formatDurationMs } from '../lib/usage';
import {
  looksAgain,
  rowLabel,
  stepName,
  stepNumbers,
  stepStatusText,
  timelineBarStatus,
  waitsBelow,
} from '../lib/run-report';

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
  const nodes = useMemo(() => new Map(workflow.nodes.map((n) => [n.id, n])), [workflow]);
  const planned = useMemo(() => planOf(workflow).numbers, [workflow]);
  const numbers = stepNumbers(results, workflow, planned);
  const spend = useMemo(
    () => reportedSpend(workflow, results, run.execution?.options.dryRun),
    [workflow, results, run.execution?.options.dryRun],
  );
  const extent = entries.reduce(
    (max, e) => Math.max(max, (e.offsetMs ?? 0) + (e.durationMs ?? 0)),
    Math.max(1, elapsed ?? 0),
  );
  const live = run.status === 'running' || run.status === 'paused';
  const latest = new Map<string, number>();
  for (const entry of entries) latest.set(entry.nodeId, entry.id);
  const askedAgain = supersededByCorrections(results);
  const active: string[] = [];
  const held = new Set(
    results
      .filter((row) => waitsBelow(row, run.status === 'paused'))
      .map((row) => row.id),
  );
  for (const entry of entries) {
    if (live && entry.status === 'running' && !held.has(entry.id))
      active.push(stepName(entry.nodeId, nodes.get(entry.nodeId)));
  }
  const waiting =
    run.execution?.spendPause ||
    run.execution?.usagePause ||
    run.execution?.feedback?.pause;
  const renderRow = (index: number): React.JSX.Element | null => {
    const entry = entries[index];
    if (!entry) return null;
    const number = numbers.get(entry.id);
    const row = results[index];
    const node = nodes.get(entry.nodeId);
    const meta = node && NODE_KIND_META[node.type];
    const stepLabel = row ? rowLabel(row, node) : stepName(entry.nodeId, node);
    const status =
      entry.status === 'paused' &&
      (latest.get(entry.nodeId) !== entry.id ||
        (askedAgain.get(entry.nodeId) ?? 0) > entry.id)
        ? 'waited'
        : held.has(entry.id)
          ? 'waiting'
          : row && looksAgain(row)
            ? 'started'
            : stepStatusText(entry.status);
    const time = entry.reused
      ? 'Taken from the run before'
      : entry.durationMs === null
        ? 'Timing unknown'
        : entry.durationMs === 0
          ? '0ms'
          : entry.offsetMs === null
            ? `${formatDurationMs(entry.durationMs)} (position unknown)`
            : formatDurationMs(entry.durationMs);
    return (
      <div
        key={entry.id}
        className="timeline-row"
        style={{ ['--node-accent' as string]: meta?.accent }}
      >
        <a
          href={'#run-result-' + String(entry.id)}
          title={
            // Ready, so that a name is not taken for a word of the app.
            t('{0}{1}{2}', [
              stepLabel,
              meta && shown(meta.label) !== stepLabel ? ' · ' + shown(meta.label) : '',
              row
                ? ' · ' + row.startedAt + (row.finishedAt ? ' → ' + row.finishedAt : '')
                : '',
            ])
          }
        >
          <span className="timeline-step" aria-hidden="true" title={meta?.label}>
            {number ?? '·'}
          </span>
          {number !== undefined && <span className="sr-only">Step {number}:</span>}{' '}
          {stepLabel}
          {entry.attempt > 1 && ' · attempt ' + String(entry.attempt)}
        </a>
        <div className="timeline-track" aria-hidden="true">
          {entry.offsetMs !== null && entry.durationMs !== null && (
            <span
              className="timeline-bar"
              style={{
                insetInlineStart: String((entry.offsetMs / extent) * 100) + '%',
                width: String(Math.max(0.5, (entry.durationMs / extent) * 100)) + '%',
              }}
            />
          )}
        </div>
        <span className="activity-facts">
          <span
            className={
              'activity-state status-' +
              (held.has(entry.id) ? 'paused' : timelineBarStatus(entry.status))
            }
          >
            {status}
          </span>
          <span className="field-hint">{time}</span>
        </span>
      </div>
    );
  };
  // Two bars that share a moment.
  const spans = entries.flatMap(({ offsetMs, durationMs }) =>
    offsetMs === null || !durationMs ? [] : [[offsetMs, offsetMs + durationMs] as const],
  );
  const together = spans.some(([start, end], at) =>
    spans.slice(at + 1).some(([from, to]) => from < end && start < to),
  );
  return (
    <section className="tool-card run-timeline" aria-label="Run timeline">
      <div className="activity-header">
        <strong>Timing</strong>
        <span className="field-hint">
          Elapsed:{' '}
          {elapsed === null
            ? 'unknown'
            : elapsed === 0
              ? '0ms'
              : formatDurationMs(elapsed)}
          {together && ' · Bars that overlap ran at the same time.'}
        </span>
        {controls}
      </div>
      {live && (active.length > 0 || run.status === 'paused' || hasQuestions) && (
        <div className="activity-now" aria-live="polite">
          {(hasQuestions || run.execution?.questionsPause) && (
            <a href="#run-questions">Answer questions</a>
          )}
          {run.status === 'paused' && !run.execution?.questionsPause && (
            <a href="#run-actions">
              {heldBy(run) !== null
                ? 'A run it started waits for you'
                : waiting
                  ? 'Review pause'
                  : 'Review approval'}
            </a>
          )}
          {active.length > 0 && (
            <span>
              {active.length} running · {active.join(' · ')}
            </span>
          )}
        </div>
      )}
      {run.execution?.options.dryRun ? (
        <p className="field-hint">A dry run costs nothing.</p>
      ) : spend.reportedAttempts + spend.unknownAttempts > 0 ? (
        <details className="cli-usage-details">
          <summary>What the AI used</summary>
          <p className="field-hint">{CLI_COST_EXPLANATION}</p>
          <p className="field-hint">
            {spend.reportedAttempts > 0
              ? `API value: USD ${decimals(spend.reportedUsd, 4)}`
              : 'The AI gave no value'}{' '}
            · {spend.reportedAttempts} reported attempt
            {spend.reportedAttempts === 1 ? '' : 's'} · {spend.unknownAttempts} attempt
            {spend.unknownAttempts === 1 ? '' : 's'} without a USD report.{' '}
            {spend.unknownAttempts > 0 ? 'Estimate is partial.' : ''}
          </p>
        </details>
      ) : null}
      {workflow.nodes.some((node) => node.type === 'workflow') && (
        <p className="field-hint">
          Runs started by a step show their own AI attempts and cost.
        </p>
      )}
      {entries.length === 0 ? (
        <p className="field-hint">No step timing yet.</p>
      ) : (
        <div className="timeline-rows">{entries.map((_, index) => renderRow(index))}</div>
      )}
    </section>
  );
}
