import { useEffect, useState } from 'react';
import { locale } from '../lib/language';
import { getBackend } from '../lib/backend';
import { unfinished } from '../lib/dashboard';
import { MAX_FOUND_RUNS, runMatches, type RunFilter } from '../lib/run-search';
import type { StoredRun, StoredWorkflow } from '../lib/workflow';
import type { useAppStore } from '../store';

type Query = Omit<RunFilter, 'limit'>;
const EVERY_RUN: Query = { text: '', status: '', workflowId: '' };
/** The recent runs that the store keeps, and how many each step back adds. */
const PAGE = 100;
/** Wait for a pause in typing before reading the whole history. */
const SETTLE_MS = 200;

const STATUSES: readonly { value: Query['status']; label: string }[] = [
  { value: '', label: 'All statuses' },
  { value: 'active', label: 'Working or waiting' },
  { value: 'succeeded', label: 'Succeeded' },
  { value: 'failed', label: 'Failed' },
  { value: 'cancelled', label: 'Cancelled' },
];

export interface RunSearch {
  query: Query;
  setQuery: (query: Query) => void;
  runs: StoredRun[];
  filtered: boolean;
  /** The answer for this query is still on its way. */
  searching: boolean;
  /** The history could not be read: only the recent runs were searched. */
  recentOnly: boolean;
  /** More runs match than one search returns. */
  capped: boolean;
  showOlder: (() => void) | null;
  /** Read the history again, after runs were removed or on request. */
  refresh: () => void;
}

/**
 * The runs to list. Without a filter these are the recent runs of the store.
 * A filter or a step back reads the whole history from the backend. Until it
 * answers, or when it cannot, the recent runs are filtered here.
 */
export function useRunSearch(
  recent: StoredRun[],
  nameOf: (run: StoredRun) => string,
  connection: ReturnType<typeof useAppStore.getState>['pairedConnection'],
): RunSearch {
  const [query, setQuery] = useState(EVERY_RUN);
  const [limit, setLimit] = useState(PAGE);
  const [reads, setReads] = useState(0);
  const [found, setFound] = useState<{
    key: string;
    limit: number;
    runs: StoredRun[] | null;
  } | null>(null);
  const { text, status, workflowId } = query;
  const filtered = text.trim() !== '' || status !== '' || workflowId !== '';
  const needed = filtered || limit > PAGE;
  const key = JSON.stringify(query);
  // A run that starts, finishes or is deleted can change the answer.
  const changes = recent.map((run) => `${run.id}:${run.status}`).join();
  useEffect(() => {
    if (!needed) return;
    let stale = false;
    const answer = (runs: StoredRun[] | null): void => {
      if (stale) return;
      // What was found before for the same search is more than the recent runs.
      setFound((before) => {
        const known = before?.key === key ? before.runs : null;
        return { key, limit, runs: runs ?? known };
      });
    };
    const timer = setTimeout(() => {
      getBackend()
        .searchRuns({ text, status, workflowId, limit })
        .then(answer, () => {
          // Offline, or an older app on the paired computer.
          answer(null);
        });
    }, SETTLE_MS);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [needed, key, text, status, workflowId, limit, changes, connection, reads]);

  const answered = needed && found?.key === key ? found : null;
  const current = new Map(recent.map((run) => [run.id, run]));
  const runs = !needed
    ? recent
    : answered?.runs
      ? answered.runs.map((run) => current.get(run.id) ?? run)
      : recent.filter((run) => runMatches(run, query, [nameOf(run)]));
  // The recent list does not tell when an older run finishes.
  const older = answered?.runs?.some((run) => !current.has(run.id) && unfinished(run));
  useEffect(() => {
    if (older !== true || connection?.online === false) return;
    const timer = setInterval(
      () => {
        if (!document.hidden) setReads((count) => count + 1);
      },
      connection === null ? 5_000 : 60_000,
    );
    return () => {
      clearInterval(timer);
    };
  }, [older, connection]);
  const complete = needed ? answered?.runs : recent;
  const more = !!complete && complete.length >= limit;
  return {
    query,
    setQuery: (next) => {
      setQuery(next);
      setLimit(PAGE);
    },
    runs,
    filtered,
    searching: needed && answered?.limit !== limit,
    recentOnly: answered !== null && answered.runs === null,
    capped: more && limit >= MAX_FOUND_RUNS,
    showOlder:
      more && limit < MAX_FOUND_RUNS
        ? () => {
            setLimit(limit + PAGE);
          }
        : null,
    refresh: () => {
      setReads((count) => count + 1);
    },
  };
}

export function RunFilters({
  search,
  workflows,
}: {
  search: RunSearch;
  workflows: StoredWorkflow[];
}): React.JSX.Element {
  const { query, setQuery } = search;
  return (
    <div className="run-filters" role="search" aria-label="Find runs">
      <input
        type="search"
        className="input"
        aria-label="Search runs"
        placeholder="Search by workflow, input or run ID"
        value={query.text}
        onChange={(event) => {
          setQuery({ ...query, text: event.target.value });
        }}
      />
      <select
        className="input"
        aria-label="Status"
        value={query.status}
        onChange={(event) => {
          const chosen = STATUSES.find((s) => s.value === event.target.value);
          setQuery({ ...query, status: chosen?.value ?? '' });
        }}
      >
        {STATUSES.map((s) => (
          <option key={s.value} value={s.value}>
            {s.label}
          </option>
        ))}
      </select>
      {(workflows.length > 1 || query.workflowId !== '') && (
        <select
          className="input"
          aria-label="Workflow"
          value={query.workflowId}
          onChange={(event) => {
            setQuery({ ...query, workflowId: event.target.value });
          }}
        >
          <option value="">All workflows</option>
          {query.workflowId !== '' &&
            !workflows.some((w) => w.id === query.workflowId) && (
              <option value={query.workflowId}>Deleted workflow</option>
            )}
          {workflows.map((w) => (
            <option key={w.id} value={w.id}>
              {w.name}
            </option>
          ))}
        </select>
      )}
    </div>
  );
}

/** What the list below the filters does not show, and how to reach it. */
export function RunSearchFooter({ search }: { search: RunSearch }): React.JSX.Element {
  return (
    <>
      {search.filtered && search.runs.length === 0 && (
        <div className="run-search-empty" role="status">
          <p>{search.searching ? 'Searching all runs…' : 'No runs match.'}</p>
          {!search.searching && (
            <button
              className="btn"
              onClick={() => {
                search.setQuery(EVERY_RUN);
              }}
            >
              Clear filters
            </button>
          )}
        </div>
      )}
      {search.showOlder !== null && (
        <button className="btn" disabled={search.searching} onClick={search.showOlder}>
          Show older runs
        </button>
      )}
      {search.capped && (
        <p className="field-hint">
          These are the newest {MAX_FOUND_RUNS.toLocaleString(locale())} matches. Narrow
          the search to see older runs.
        </p>
      )}
      {search.recentOnly && (
        <p className="field-hint" role="status">
          Only recent runs were searched. The full history is on the computer.
        </p>
      )}
    </>
  );
}
