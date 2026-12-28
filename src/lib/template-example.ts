// The example that somebody can try before anything is set up: reminders for
// made-up invoices, with fixed rules (v1.3.0).
import { tableRows } from './alongside-judge';

/** The template whose first made-up example is shown. */
export const EXAMPLE_TEMPLATE = 'payment-reminders';

/** Mirrors `Tried` in `templates/samples.rs`. */
export interface TriedSample {
  /** What the example has in it, in a few words. */
  name: string;
  /** The day on which it takes place, such as `2026-12-14`. */
  day: string;
  /** What each step of the template gave, by its id. */
  results: Record<string, string>;
}

export interface ExampleInvoice {
  invoice: string;
  customer: string;
  amount: string;
  due: string;
  paid: boolean;
}

export interface ReminderExample {
  given: ExampleInvoice[];
  /** The reminders as one text. */
  drafts: string;
  ready: number;
  noDueDay: number;
}

/** Each row of a table, asked by the name of a column. */
function rowsOf(text = ''): ((name: string) => string)[] {
  const { names, rows } = tableRows(text);
  return rows.map((row) => (name) => row[names.indexOf(name)] ?? '');
}

/** What the steps of the template made of the invoices. */
export function reminderExample({ results }: TriedSample): ReminderExample {
  return {
    given: rowsOf(results.table).map((cell) => ({
      invoice: cell('Invoice'),
      customer: cell('Customer'),
      amount: cell('Amount'),
      due: cell('Due'),
      paid: cell('Paid') === 'yes',
    })),
    drafts: results.drafts ?? '',
    ready: rowsOf(results.due).length,
    noDueDay: rowsOf(results.rows).filter((cell) => cell('due') === '').length,
  };
}
