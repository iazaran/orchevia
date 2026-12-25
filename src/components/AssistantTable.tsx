// The table that a job reads, and which column is what.
import { useEffect, useRef, useState } from 'react';
import {
  styleOf,
  suggestedColumns,
  type Assistants,
  type JobTable,
  type SeenColumn,
} from '../lib/assistants';
import { getBackend } from '../lib/backend';
import { errorMessage } from '../lib/errors';
import type { Shape } from '../lib/pick';
import type { DayOrder, Decimals } from '../lib/values';
import { DirPicker } from './DirPicker';
import { Modal } from './Modal';
import { Notice } from './Notice';

export function AssistantTableWindow({
  job,
  workflowId,
  table,
  feedName,
  onSaved,
  onClose,
}: {
  /** The name of the job. */
  job: string;
  workflowId: string;
  table: JobTable;
  /** The job that writes such a table. */
  feedName: string | undefined;
  onSaved: (all: Assistants) => void;
  onClose: () => void;
}): React.JSX.Element {
  const [path, setPath] = useState(table.path);
  const [seen, setSeen] = useState<SeenColumn[] | null>(null);
  const [columns, setColumns] = useState<Record<string, string>>({});
  const [decimals, setDecimals] = useState<Decimals>(table.decimals);
  const [dates, setDates] = useState<DayOrder>(table.dates);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const asked = useRef(0);

  const look = (from: string): void => {
    // Only the answer about the last file counts.
    const ask = ++asked.current;
    setBusy(true);
    setError(null);
    getBackend()
      .lookAtTable(from)
      .then((found) => {
        if (ask !== asked.current) return;
        const suggested = suggestedColumns(table.columns, found);
        const used = found.filter(({ name }) => Object.values(suggested).includes(name));
        const style = styleOf(used);
        setSeen(found);
        setColumns(suggested);
        setDecimals(from === table.path ? table.decimals : style.decimals);
        setDates(from === table.path ? table.dates : style.dates);
      })
      .catch((err: unknown) => {
        if (ask !== asked.current) return;
        setSeen(null);
        setError(errorMessage(err));
      })
      .finally(() => {
        if (ask === asked.current) setBusy(false);
      });
  };
  // The table of before shows at once.
  const first = useRef(look);
  useEffect(() => {
    if (table.path !== '') first.current(table.path);
  }, [table.path]);
  const choose = (next: string): void => {
    setPath(next);
    setSeen(null);
    setError(null);
  };
  const holds = (shape: Shape): boolean =>
    table.columns.some((one) => one.shape === shape && (columns[one.name] ?? '') !== '');
  const missing = table.columns.filter(
    ({ name, optional }) => !optional && (columns[name] ?? '') === '',
  );
  const save = (): void => {
    if (missing.length > 0) {
      setError(
        `Choose the column for ${missing.map(({ label }) => `“${label}”`).join(', ')}.`,
      );
      return;
    }
    setBusy(true);
    setError(null);
    getBackend()
      .chooseAssistantTable({
        workflowId,
        input: table.input,
        path,
        columns,
        decimals,
        dates,
      })
      .then(onSaved)
      .catch((err: unknown) => {
        setError(errorMessage(err));
        setBusy(false);
      });
  };
  return (
    <Modal
      label={`${table.label}: ${job}`}
      maxWidth={680}
      className="assistant-window"
      onClose={onClose}
    >
      <h2 className="modal-title">{table.label}</h2>
      <div className="modal-body assistant-form">
        <p className="field-hint">
          A .csv or .tsv file, such as an export from your program or your bank. Save an
          Excel file as CSV first. Orchevia only reads it.
        </p>
        <DirPicker
          id="assistant-table"
          label="File"
          example="table.csv"
          pick="file"
          value={path}
          onChange={choose}
          onPicked={(picked) => {
            choose(picked);
            look(picked);
          }}
        />
        <div className="assistant-buttons">
          {seen === null && (
            <button
              type="button"
              className="btn"
              disabled={busy || path.trim() === ''}
              onClick={() => look(path)}
            >
              {busy ? 'Looking…' : 'Look at its columns'}
            </button>
          )}
          {table.feed !== undefined && table.feed !== path && (
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={() => {
                const feed = table.feed ?? '';
                choose(feed);
                look(feed);
              }}
            >
              Use the table of “{feedName}”
            </button>
          )}
        </div>
        {seen !== null && (
          <>
            <fieldset className="assistant-columns">
              <legend className="field-label">Which column is what?</legend>
              <p className="field-hint">
                Orchevia found these by their names. Look at each one before you save.
              </p>
              {table.columns.map(({ name, label, optional }) => {
                const value = columns[name] ?? '';
                const first = seen.find((one) => one.name === value)?.first ?? [];
                return (
                  <div className="field" key={name}>
                    <label className="field-label" htmlFor={`column-${name}`}>
                      {label}
                      {optional ? ' (optional)' : ''}
                    </label>
                    <select
                      id={`column-${name}`}
                      className="input"
                      value={value}
                      aria-describedby={`column-${name}-first`}
                      onChange={(e) => setColumns({ ...columns, [name]: e.target.value })}
                    >
                      <option value="">
                        {optional ? 'My table has none' : 'Choose…'}
                      </option>
                      {seen.map((one) => (
                        <option key={one.name} value={one.name}>
                          {one.name}
                        </option>
                      ))}
                    </select>
                    <span className="field-hint" id={`column-${name}-first`} dir="auto">
                      {value === ''
                        ? ''
                        : first.length === 0
                          ? 'Empty in the first rows'
                          : first.join(' · ')}
                    </span>
                  </div>
                );
              })}
            </fieldset>
            <div className="assistant-columns">
              {(holds('number') || holds('money')) && (
                <div className="field">
                  <label className="field-label" htmlFor="table-decimals">
                    How amounts are written
                  </label>
                  <select
                    id="table-decimals"
                    className="input"
                    value={decimals}
                    onChange={(e) => setDecimals(e.target.value as Decimals)}
                  >
                    <option value="unknown">Not sure</option>
                    <option value="point">1,250.50</option>
                    <option value="comma">1.250,50</option>
                  </select>
                </div>
              )}
              {holds('date') && (
                <div className="field">
                  <label className="field-label" htmlFor="table-dates">
                    How dates are written
                  </label>
                  <select
                    id="table-dates"
                    className="input"
                    value={dates}
                    onChange={(e) => setDates(e.target.value as DayOrder)}
                  >
                    <option value="unknown">Not sure</option>
                    <option value="dayFirst">31/12/2026 with the day first</option>
                    <option value="monthFirst">12/31/2026 with the month first</option>
                  </select>
                </div>
              )}
            </div>
            {holds('date') && (
              <p className="field-hint">
                With “Not sure”, a date such as 03/04/2026 goes to the list that needs a
                look. Orchevia does not guess.
              </p>
            )}
          </>
        )}
      </div>
      <div className="modal-footer">
        {error !== null && (
          <Notice inline variant="error">
            {error}
          </Notice>
        )}
        <button type="button" className="btn" onClick={onClose}>
          Cancel
        </button>
        <button
          type="button"
          className="btn btn-primary"
          disabled={busy || seen === null}
          onClick={save}
        >
          Use this table
        </button>
      </div>
    </Modal>
  );
}
