// What a step says about e-invoices, in its editor and on the page of a run (v1.2.0).
import { invoicesOf } from '../lib/invoice-step';
import { resultMetadata } from '../lib/run-controls';
import type { StoredNodeResult } from '../lib/workflow';
import './InvoiceSettings.css';

const FIELDS: readonly { name: string; label: string }[] = [
  { name: 'customer', label: 'Customer' },
  { name: 'date', label: 'Date' },
  { name: 'due', label: 'Pay until' },
  { name: 'order', label: 'Order' },
  { name: 'net', label: 'Without VAT' },
  { name: 'vat', label: 'VAT' },
  { name: 'amount', label: 'With VAT' },
  { name: 'toPay', label: 'To pay' },
  { name: 'account', label: 'Bank account' },
  { name: 'form', label: 'Kind of file' },
];
const SUMS = new Set(['net', 'vat', 'amount', 'toPay']);

const RESULTS: Record<string, { label: string; look: string }> = {
  good: { label: 'Everything fits', look: 'status-succeeded' },
  look: { label: 'Needs a look', look: 'status-paused' },
  wrong: { label: 'Breaks a rule', look: 'status-failed' },
  unread: { label: 'Not read', look: 'status-failed' },
};

export function InvoiceCard({
  invoice,
}: {
  invoice: Readonly<Record<string, unknown>>;
}): React.JSX.Element {
  const word = (name: string): string => {
    const value = invoice[name];
    return typeof value === 'string' ? value : '';
  };
  const result = RESULTS[word('result')];
  const toCheck = Array.isArray(invoice.toCheck)
    ? invoice.toCheck.filter((text: unknown) => typeof text === 'string')
    : [];
  const title = [word('supplier'), word('number')].filter((part) => part !== '');
  return (
    <li>
      <div className="invoice-head">
        {result !== undefined && (
          <span className={`status-pill ${result.look}`}>{result.label}</span>
        )}
        <strong dir="auto">
          {title.length > 0 ? title.join(', ') : word('source') || 'An e-invoice'}
        </strong>
        {word('kind') === 'credit note' && <span>Credit note</span>}
      </div>
      <dl className="invoice-values">
        {FIELDS.map(({ name, label }) => {
          const value = word(name);
          return (
            value !== '' && (
              <div key={name}>
                <dt>{label}</dt>
                <dd>
                  <bdi>{SUMS.has(name) ? `${value} ${word('currency')}` : value}</bdi>
                </dd>
              </div>
            )
          );
        })}
      </dl>
      {toCheck.length > 0 && (
        <ul className="invoice-says" aria-label="What to look at">
          {toCheck.map((says, at) => (
            <li key={at} dir="auto">
              {says}
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

/** What a run found in its e-invoices, the ones to look at first. */
export function RunInvoices({
  results,
}: {
  results: readonly StoredNodeResult[];
}): React.JSX.Element | null {
  // The last time that each step ran counts.
  const steps = new Map<string, StoredNodeResult>();
  for (const row of results)
    if (row.status === 'succeeded' && toldIn(row) !== '') steps.set(row.nodeId, row);
  if (steps.size === 0) return null;
  return (
    <div className="run-invoices">
      {[...steps].map(([nodeId, row]) => {
        const all = invoicesOf(row.stdout);
        const rank = (one: Record<string, unknown>): number =>
          one.result === 'good' ? 1 : 0;
        const sorted = [...all].sort((a, b) => rank(a) - rank(b));
        const told = toldIn(row);
        return sorted.length === 0 ? (
          <p key={nodeId} dir="auto">
            {told}
          </p>
        ) : (
          <details key={nodeId}>
            <summary dir="auto">{told}</summary>
            <ul className="invoice-cards" aria-label="E-invoices of this run">
              {sorted.slice(0, MOST_SHOWN).map((one, at) => (
                <InvoiceCard key={at} invoice={one} />
              ))}
            </ul>
            {sorted.length > MOST_SHOWN && (
              <p className="field-hint">
                {`These are ${String(MOST_SHOWN)} of ${String(sorted.length)}. The result of the step has all of them.`}
              </p>
            )}
          </details>
        );
      })}
    </div>
  );
}

const MOST_SHOWN = 50;

/** The sentence about them, which only such a step has. */
function toldIn(row: StoredNodeResult): string {
  const about = resultMetadata(row).invoicesChecked;
  if (typeof about !== 'object' || about === null) return '';
  const { summary } = about as { summary?: unknown };
  return typeof summary === 'string' ? summary : '';
}
