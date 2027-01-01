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
import { useMedia } from '../lib/use-media';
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

/** `1250.50 EUR` is `1.250,50 EUR` in German. What is no amount stays as it is. */
const shownAmount = (amount: string): string => {
  const [number = '', currency = ''] = amount.split(' ');
  const value = Number(number);
  if (number === '' || !Number.isFinite(value) || !/^[A-Z]{3}$/.test(currency))
    return amount;
  const written = value.toLocaleString(locale(), {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return `${written} ${currency}`;
};

/** A reminder repeats the amount as the list has it. */
const shownDrafts = ({ drafts, given }: ReminderExample): string =>
  given.reduce(
    (text, { amount }) =>
      amount === '' ? text : text.replaceAll(amount, shownAmount(amount)),
    drafts,
  );

function Given({
  invoices,
  day,
}: {
  invoices: ExampleInvoice[];
  day: string;
}): React.JSX.Element {
  const title = `The invoices on ${shownDay(day, 'numeric')}`;
  const due = (one: ExampleInvoice): string =>
    one.paid ? 'Paid' : one.due === '' ? 'Not given' : shownDay(one.due);
  if (useMedia('(max-width: 480px)'))
    return (
      <details className="example-list">
        <summary>{title}</summary>
        <ul className="example-receipts" aria-label="The made-up invoices">
          {invoices.map((one) => (
            <li key={one.invoice}>
              <strong>{one.customer}</strong>
              <span>{one.invoice}</span>
              <dl>
                <div>
                  <dt>Due</dt>
                  <dd>{due(one)}</dd>
                </div>
                <div>
                  <dt>Amount</dt>
                  <dd>{shownAmount(one.amount)}</dd>
                </div>
              </dl>
            </li>
          ))}
        </ul>
      </details>
    );
  return (
    <div className="field">
      <span className="field-label">{title}</span>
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
                <td>{due(one)}</td>
                <td>{shownAmount(one.amount)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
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

interface ExampleOptions {
  /** Close first-time setup before opening the template editor. */
  beforeUse?: (open: () => void) => void;
}
export function ExampleWindow({
  onClose,
  beforeUse,
}: ExampleOptions & { onClose: () => void }): React.JSX.Element {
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
    const open = (): void => useAppStore.getState().openTemplateSetup(EXAMPLE_TEMPLATE);
    if (beforeUse) beforeUse(open);
    else open();
  };
  return (
    <Modal
      className="invoice-example"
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
            <Given invoices={tried.found.given} day={tried.day} />
            <div className="field">
              <span className="field-label" id="example-drafts">
                The reminders
              </span>
              <pre
                className="example-drafts"
                tabIndex={0}
                aria-labelledby="example-drafts"
              >
                {shownDrafts(tried.found)}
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
export function TryExampleButton({
  disabled,
  ...options
}: ExampleOptions & { disabled?: boolean } = {}): React.JSX.Element {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        className="btn"
        disabled={disabled}
        onClick={() => setOpen(true)}
      >
        Try an example
      </button>
      {open && <ExampleWindow {...options} onClose={() => setOpen(false)} />}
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
