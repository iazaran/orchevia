// Tables with entries that wait, in the Inbox and on the page of a run (v1.2.0).
import { useEffect, useState } from 'react';
import { getBackend } from '../lib/backend';
import { errorMessage } from '../lib/errors';
import { olderComputer } from '../lib/lookout';
import { tableName } from '../lib/record-table';
import type { RecordsWaiting } from '../lib/record-review';
import { recordsKept, waitingWords } from '../lib/record-words';
import { formatRelative, formatTime } from '../lib/time';
import type { StoredNodeResult } from '../lib/workflow';
import { useAppStore } from '../store';
import './RecordsView.css';

/** The tables with entries that wait. `null`: nobody knows yet. `late`: the last look
 * got no answer. */
export function useWaitingRecords(version: string): {
  tables: RecordsWaiting[] | null;
  late: boolean;
} {
  const [tables, setTables] = useState<RecordsWaiting[] | null>(null);
  const [late, setLate] = useState(false);
  const connection = useAppStore((s) => s.pairedConnection);
  useEffect(() => {
    let alive = true;
    getBackend()
      .listWaitingRecords()
      .then((found) => {
        if (!alive) return;
        setTables(found);
        setLate(false);
      })
      .catch((err: unknown) => {
        if (!alive) return;
        // An older app on the computer has no such tables.
        if (olderComputer(errorMessage(err))) setTables([]);
        else setLate(true);
      });
    return () => {
      alive = false;
    };
  }, [version, connection]);
  return { tables, late };
}

/** The section of the Inbox. */
export function WaitingRecords({
  tables,
}: {
  tables: RecordsWaiting[] | null;
}): React.JSX.Element | null {
  const openRecords = useAppStore((s) => s.openRecords);
  if (tables === null || tables.length === 0) return null;
  return (
    <section className="waiting-list" aria-label="Entries for your tables">
      <h2>Entries for your tables</h2>
      {tables.map((one) => (
        <div key={one.place} className="waiting-run waiting-other">
          <span>
            <strong dir="auto">{one.name}</strong>{' '}
            <span className="records-count">{waitingWords(one.count)}</span>
            <span className="field-hint records-about">
              <span dir="auto">{one.workflowName}</span>{' '}
              <time dateTime={one.since} title={formatTime(one.since)}>
                {formatRelative(one.since)}
              </time>
            </span>
          </span>
          <button
            type="button"
            className="btn btn-primary"
            aria-label={`Look at the entries for ${one.name}`}
            onClick={() => openRecords(one.place)}
          >
            Look at them
          </button>
        </div>
      ))}
    </section>
  );
}

/** What a run did with its records, with the way to those that wait. */
export function RunRecords({
  results,
}: {
  results: readonly StoredNodeResult[];
}): React.JSX.Element | null {
  const kept = new Map<string, string>();
  for (const row of results) {
    const about = recordsKept(row);
    // A rehearsal and a dry run have no table.
    if (about !== null && about.place !== '') kept.set(about.place, about.summary);
  }
  if (kept.size === 0) return null;
  return <KeptRecords kept={kept} version={String(results.at(-1)?.id ?? 0)} />;
}

function KeptRecords({
  kept,
  version,
}: {
  kept: ReadonlyMap<string, string>;
  version: string;
}): React.JSX.Element {
  const { tables } = useWaitingRecords(version);
  const openRecords = useAppStore((s) => s.openRecords);
  return (
    <ul className="run-records" aria-label="Records of this run">
      {[...kept].map(([place, summary]) => {
        const name = tableName(place);
        const count = tables?.find((one) => one.place === place)?.count ?? 0;
        return (
          <li key={place}>
            <span>
              <strong dir="auto">{name}</strong> <span>{summary}</span>
            </span>
            <button
              type="button"
              className={count > 0 ? 'btn btn-primary' : 'btn btn-ghost'}
              aria-label={
                count > 0
                  ? `Look at the entries for ${name}`
                  : `See what was decided for ${name}`
              }
              onClick={() => openRecords(place)}
            >
              {count > 0 ? waitingWords(count) : 'See what was decided'}
            </button>
          </li>
        );
      })}
    </ul>
  );
}
