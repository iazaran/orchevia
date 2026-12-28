// Something to try before anything is set up (v1.3.0): Orchevia goes through
// made-up invoices with fixed rules. It needs no AI, no app and no account, and
// nothing of it stays.
import { useEffect, useState } from 'react';
import { getBackend, mayEdit } from '../lib/backend';
import { locale } from '../lib/language';
import { computerMessage } from '../lib/lookout';
import { isPractice } from '../lib/run-controls';
import {
  EXAMPLE_TEMPLATE,
  reminderExample,
  type ExampleInvoice,
  type ReminderExample,
} from '../lib/template-example';
import { useAppStore } from '../store';
import { Modal } from './Modal';
import { Notice } from './Notice';
import './CatchDemos.css';
import './TryExample.css';

const shownDay = (day: string, year?: 'numeric'): string =>
  new Date(`${day}T12:00:00Z`).toLocaleDateString(locale(), {
    day: 'numeric',
    month: year === undefined ? 'short' : 'long',
    ...(year !== undefined && { year }),
    timeZone: 'UTC',
  });

function Given({ invoices }: { invoices: ExampleInvoice[] }): React.JSX.Element {
  return (
    <div className="demo-table example-given">
      <table>
        <caption className="sr-only">The made-up invoices</caption>
        <thead>
          <tr>
            <th scope="col">Invoice</th>
            <th scope="col">Customer</th>
            <th scope="col">Due</th>
            <th scope="col">Amount</th>
          </tr>
        </thead>
        <tbody>
          {invoices.map((one) => (
            <tr key={one.invoice}>
              <td>{one.invoice}</td>
              <td>{one.customer}</td>
              <td>
                {one.paid ? 'Paid' : one.due === '' ? 'Not given' : shownDay(one.due)}
              </td>
              <td>{one.amount}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Result({
  found: { ready, noDueDay },
}: {
  found: ReminderExample;
}): React.JSX.Element {
  return (
    <div className="demo-outcome" role="status">
      <ul className="example-result">
        <li>
          {ready === 1 ? '1 reminder is ready.' : `${String(ready)} reminders are ready.`}
        </li>
        <li>
          {noDueDay === 1
            ? '1 invoice needs a due date.'
            : `${String(noDueDay)} invoices need a due date.`}
        </li>
        <li>Nothing was sent.</li>
      </ul>
    </div>
  );
}

export function ExampleWindow({ onClose }: { onClose: () => void }): React.JSX.Element {
  const [tried, setTried] = useState<{ day: string; found: ReminderExample } | null>(
    null,
  );
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    getBackend()
      .tryTemplateSample(EXAMPLE_TEMPLATE)
      .then((one) => {
        if (alive) setTried({ day: one.day, found: reminderExample(one) });
      })
      .catch((err: unknown) => {
        if (alive) setError(computerMessage(err));
      });
    return () => {
      alive = false;
    };
  }, []);
  const use = (): void => {
    onClose();
    useAppStore.getState().openTemplateSetup(EXAMPLE_TEMPLATE);
  };
  return (
    <Modal
      label="Example with made-up invoices"
      onClose={onClose}
      onBackdrop={onClose}
      closeLabel="Close the example"
    >
      <h3 className="modal-title">Example with made-up invoices</h3>
      <div className="modal-body demo-stage">
        <p>
          The people, the companies and the amounts are made up. Orchevia looks for late
          invoices with fixed rules, on your computer. It asks no AI and no app, and it
          keeps nothing of this example.
        </p>
        {tried === null && error === null && (
          <p className="field-hint" role="status">
            Going through the invoices…
          </p>
        )}
        {tried !== null && (
          <>
            <Result found={tried.found} />
            <div className="field">
              <span className="field-label">
                {`The invoices on ${shownDay(tried.day, 'numeric')}`}
              </span>
              <Given invoices={tried.found.given} />
            </div>
            <div className="field">
              <span className="field-label" id="example-drafts">
                The reminders
              </span>
              <pre
                className="example-drafts"
                tabIndex={0}
                aria-labelledby="example-drafts"
              >
                {tried.found.drafts}
              </pre>
              <span className="field-hint">
                An invoice that is paid, or late for less than a week, gets no reminder.
                You can change this and every word.
              </span>
            </div>
          </>
        )}
      </div>
      <div className="modal-footer">
        {error !== null && (
          <Notice inline variant="error">
            {error}
          </Notice>
        )}
        <button type="button" className="btn btn-ghost" onClick={onClose}>
          Close
        </button>
        <button type="button" className="btn btn-primary" onClick={use}>
          Use it with your own invoices
        </button>
      </div>
    </Modal>
  );
}

/** The button alone, as on the page Templates. */
export function TryExampleButton(): React.JSX.Element {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="btn" onClick={() => setOpen(true)}>
        Try an example
      </button>
      {open && <ExampleWindow onClose={() => setOpen(false)} />}
    </>
  );
}

/** On Home, until the person has a run of their own. */
export function TryExampleOffer(): React.JSX.Element | null {
  const runs = useAppStore((s) => s.runs);
  const known = useAppStore((s) => s.runsCurrent && !s.loading);
  if (!mayEdit() || !known || runs.some((run) => !isPractice(run))) return null;
  return (
    <section className="home-card example-offer" aria-label="Try an example">
      <p>
        See what a workflow does. It finds late invoices in a made-up list and writes the
        reminders. You need no AI and no account.
      </p>
      <TryExampleButton />
    </section>
  );
}
