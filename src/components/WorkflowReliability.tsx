import { useMemo, useState } from 'react';
import { getBackend } from '../lib/backend';
import type { RunStamp } from '../lib/dashboard';
import { errorMessage } from '../lib/errors';
import { reliability, reliabilityCsv, type WindowDays } from '../lib/reliability';
import { formatTime } from '../lib/time';
import { formatDurationMs } from '../lib/usage';
import { Notice } from './Notice';

interface Props {
  updating: boolean;
  refresh: () => Promise<{ stamps: RunStamp[]; now: number } | null>;
  stamps: RunStamp[];
  now: number;
  workflowName: (id: string) => string;
  openRun: (id: string) => void;
}

function Report({
  updating,
  refresh,
  stamps,
  now,
  workflowName,
  openRun,
}: Props): React.JSX.Element {
  const [days, setDays] = useState<WindowDays>(7);
  const [limit, setLimit] = useState(5);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const report = useMemo(() => reliability(stamps, now, days), [stamps, now, days]);
  const save = async (): Promise<void> => {
    setSaving(true);
    setError('');
    try {
      // A different device can remove an old run without changing the recent
      // list. Use the same fresh snapshot for this file and the displayed rows.
      const snapshot = await refresh();
      if (!snapshot) {
        setError('Run history changed. Check the report and save it again.');
        return;
      }
      const latest = reliability(snapshot.stamps, snapshot.now, days);
      if (latest.rows.length === 0) return;
      await getBackend().saveTextAs('orchevia-workflows.csv', reliabilityCsv(latest));
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className="reliability-report">
      <div className="row">
        <select
          className="input"
          aria-label="Report period"
          disabled={saving}
          value={days}
          onChange={(event) => {
            setDays(event.target.value === '7' ? 7 : 30);
            setLimit(5);
            setError('');
          }}
        >
          <option value="7">Last 7 days</option>
          <option value="30">Last 30 days</option>
        </select>
        <span
          className="field-hint"
          title={formatTime(new Date(report.from).toISOString())}
        >
          Saved runs by start time, including today. Practice and child runs stay out.
        </span>
      </div>
      {updating && <p role="status">Waiting for current run history.</p>}
      {report.skipped > 0 && (
        <p role="status">Unreadable runs left out: {report.skipped}</p>
      )}
      {report.rows.length === 0 ? (
        report.skipped === 0 && !updating && <p>No real runs in this period.</p>
      ) : (
        <>
          <p className="field-hint">
            Only successes and failures count toward the rate and streak. Times include
            waiting for approval.
          </p>
          <ol>
            {report.rows.slice(0, limit).map((row, index) => {
              const failed = row.lastFailure;
              const failureId = failed?.failedRunId;
              return (
                <li key={row.workflowId}>
                  <div className="row">
                    <strong>
                      <span className="muted">#{String(index + 1)} </span>
                      <bdi>{workflowName(row.workflowId)}</bdi>
                    </strong>
                    {row.streak > 0 && (
                      <span className="status-pill status-failed">
                        Failures in a row: {row.streak}
                      </span>
                    )}
                    {row.rate !== null && <span>Success rate: {row.rate}%</span>}
                  </div>
                  <div className="row">
                    <span>Succeeded: {row.succeeded}</span>
                    <span>Failed: {row.failed}</span>
                    {row.active > 0 && <span>Working or waiting: {row.active}</span>}
                    {row.cancelled > 0 && <span>Cancelled: {row.cancelled}</span>}
                  </div>
                  <div className="row field-hint">
                    {row.finished > 0 && (
                      <span>
                        Median time:{' '}
                        {row.medianMs === null
                          ? '—'
                          : row.medianMs < 1000
                            ? String(row.medianMs) + ' ms'
                            : formatDurationMs(row.medianMs)}{' '}
                        ({row.timed}/{row.finished})
                      </span>
                    )}
                    {row.lastSuccess && (
                      <span>Last success: {formatTime(row.lastSuccess)}</span>
                    )}
                    {failed && <span>Last failure: {formatTime(failed.startedAt)}</span>}
                    {failureId && (
                      <button className="btn" onClick={() => openRun(failureId)}>
                        Open last failure
                      </button>
                    )}
                  </div>
                </li>
              );
            })}
          </ol>
          {limit < report.rows.length && (
            <button className="btn btn-ghost" onClick={() => setLimit(limit + 10)}>
              Show more workflows
            </button>
          )}
          <div className="row">
            <button
              className="btn"
              disabled={saving || updating}
              onClick={() => void save()}
            >
              Save report as CSV
            </button>
            <span className="field-hint">
              All rows use the numbers shown here. Names and run contents stay out of the
              file.
            </span>
          </div>
          {error && (
            <Notice variant="error" onDismiss={() => setError('')}>
              {error}
            </Notice>
          )}
        </>
      )}
    </div>
  );
}

export function WorkflowReliability(props: Props): React.JSX.Element {
  const [open, setOpen] = useState(false);
  return (
    <details
      className="home-card workflow-reliability"
      onToggle={(e) => setOpen(e.currentTarget.open)}
    >
      <summary>Workflow reliability</summary>
      {open && <Report {...props} />}
    </details>
  );
}
