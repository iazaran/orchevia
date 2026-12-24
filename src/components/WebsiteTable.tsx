// What was read from a website, as text: nothing of it is a link or a picture.
import { useState } from 'react';
import { getBackend } from '../lib/backend';
import { errorMessage } from '../lib/errors';
import { readText, type WebsiteReading } from '../lib/web-export';
import { Modal } from './Modal';
import { Notice } from './Notice';
import './Websites.css';

const SHOWN = 100;

export function WebsiteTable({
  label,
  columns,
  rows,
  leftOut = [],
}: {
  label: string;
  columns: readonly string[];
  rows: readonly (readonly string[])[];
  /** Columns that are shown, but not read. */
  leftOut?: readonly boolean[];
}): React.JSX.Element {
  const look = (at: number): string | undefined =>
    leftOut[at] === true ? 'website-left-out' : undefined;
  return (
    <div
      className="table-wrap website-table"
      role="region"
      aria-label={label}
      tabIndex={0}
    >
      <table>
        <thead>
          <tr>
            {columns.map((name, at) => (
              <th key={at} className={look(at)} dir="auto">
                {name}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, line) => (
            <tr key={line}>
              {columns.map((_, at) => (
                <td dir="auto" key={at} className={look(at)} title={row[at]}>
                  {row[at]}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** What one reading gave, with a way to keep it as a file. */
export function WebsiteResult({
  name,
  reading,
  onClose,
}: {
  name: string;
  reading: WebsiteReading;
  onClose: () => void;
}): React.JSX.Element {
  const [message, setMessage] = useState<[string, 'info' | 'error'] | null>(null);
  const { columns, rows, pages, notes } = reading;

  const save = async (): Promise<void> => {
    try {
      const path = await getBackend().saveWebsiteTable(name, columns, rows);
      if (path !== null) setMessage([`Saved as ${path}`, 'info']);
    } catch (err) {
      setMessage([errorMessage(err), 'error']);
    }
  };

  return (
    <Modal label={name} onClose={onClose} maxWidth={860}>
      <h3 className="modal-title">{name}</h3>
      <div className="modal-body">
        <p>
          {readText(rows.length, pages)}
          {rows.length > SHOWN ? `. These are the first ${String(SHOWN)}.` : '.'}
        </p>
        {notes.map((note) => (
          <Notice key={note} inline variant="warn">
            {note}
          </Notice>
        ))}
        <WebsiteTable
          label="What was read"
          columns={columns}
          rows={rows.slice(0, SHOWN)}
        />
        {message !== null && (
          <Notice inline variant={message[1]}>
            {message[0]}
          </Notice>
        )}
      </div>
      <div className="modal-footer">
        <button
          type="button"
          className="btn btn-primary"
          onClick={() => {
            void save();
          }}
        >
          Save as a table (CSV)
        </button>
        <button type="button" className="btn btn-ghost" onClick={onClose}>
          Close
        </button>
      </div>
    </Modal>
  );
}
