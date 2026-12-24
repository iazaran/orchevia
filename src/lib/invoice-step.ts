/**
 * What a File step does with e-invoices, and what a web request says about the
 * one that it sends. The app reads, checks and makes them in Rust
 * (`crates/core/src/einvoice`); `src/test/invoice-step.json` pins what both share.
 */

/** Which rules count when it reads: `auto` takes those of Peppol only for an
 * invoice that says that it follows them. */
export type InvoiceRules = 'auto' | 'peppol';
/** The kind of file that it makes. */
export type InvoiceForm = 'peppol' | 'cii';

export const INVOICE_RULES: readonly InvoiceRules[] = ['auto', 'peppol'];
export const INVOICE_FORMS: readonly InvoiceForm[] = ['peppol', 'cii'];

export interface InvoiceWork {
  rules?: InvoiceRules;
  /** The table with the invoices of before, to notice a new bank account. */
  earlier?: string;
  form?: InvoiceForm;
  /** What is the same on each invoice that it makes (`OWN_FIELDS`). */
  own?: Record<string, string>;
}

/** The person's own company, as fields of a form. */
export const OWN_FIELDS: readonly { name: string; label: string; example: string }[] = [
  { name: 'supplier', label: 'Name of your company', example: 'Molenbos Print BV' },
  { name: 'supplierVat', label: 'VAT number', example: 'BE0123456749' },
  { name: 'supplierCompanyNumber', label: 'Company number', example: '0123456749' },
  { name: 'supplierStreet', label: 'Street and number', example: 'Molenbosstraat 12' },
  { name: 'supplierPostcode', label: 'Postcode', example: '9000' },
  { name: 'supplierCity', label: 'City', example: 'Gent' },
  { name: 'supplierCountry', label: 'Country, in two letters', example: 'BE' },
  { name: 'supplierPeppol', label: 'Peppol address', example: '0208:0123456749' },
  { name: 'supplierContact', label: 'Name of a contact person', example: '' },
  { name: 'supplierEmail', label: 'Email', example: 'invoices@example.com' },
  { name: 'supplierPhone', label: 'Phone', example: '' },
  { name: 'account', label: 'Bank account (IBAN)', example: 'BE21 0012 3456 7803' },
  { name: 'currency', label: 'Currency, in three letters', example: 'EUR' },
  { name: 'terms', label: 'Payment terms', example: 'Within 30 days' },
];

/** What such a step tells besides its result (`INVOICE_VALUES`). */
export const INVOICE_VALUES: readonly string[] = ['summary', 'problems', 'details'];

/** What a web request can say about the invoice that it sends (`SEND_VALUES`). */
export const SEND_VALUES: readonly string[] = [
  'xml',
  'base64',
  'number',
  'sender',
  'receiver',
  'process',
  'documentType',
  'fingerprint',
];

/** What is wrong with the values that are the same on each invoice. */
export function ownProblems(work: InvoiceWork): string[] {
  const own = work.own ?? {};
  return Object.keys(own)
    .sort()
    .flatMap((name) => {
      if (!OWN_FIELDS.some((field) => field.name === name))
        return [
          `“${name}” cannot stand in the step. Put it into the data of the invoice.`,
        ];
      return own[name]?.includes('{{') === true
        ? [
            `Write “${name}” as it stands on your invoices. A value of the run belongs into the data.`,
          ]
        : [];
    });
}

/** The files that a value names, when it is a list of them (`listed`). */
export function listedFiles(value: string): string[] | null {
  if (!value.trim().startsWith('[')) return null;
  let list: unknown;
  try {
    list = JSON.parse(value);
  } catch {
    return null;
  }
  if (!Array.isArray(list)) return null;
  const paths = list.map((one: unknown) =>
    typeof one === 'object' && one !== null ? (one as { path?: unknown }).path : one,
  );
  return paths.every((path) => typeof path === 'string') ? paths : null;
}

export interface ToldOfInvoices {
  summary: string;
  /** How many things there are to look at. */
  problems: number;
  details: string;
}

/** What **Try it** shows of an invoice that was read. */
export interface TriedInvoice {
  /** What the step would give on, as JSON. */
  result: string;
  told: ToldOfInvoices;
}

/** The same for one that was made. Nothing is saved. */
export interface TriedNew {
  title: string;
  xml: string;
  notes: string[];
}

/** Said wherever the browser preview shows an e-invoice. */
export const ONLY_IN_APP =
  'This preview cannot read e-invoices. It shows a made-up one instead. The app on your computer reads yours.';

const MAX_DETAILS = 20_000;

/** Reads the result of a step. Mirrors `told`. */
export function toldOfInvoices(result: string): ToldOfInvoices {
  const all = invoicesOf(result);
  const word = (one: Record<string, unknown>, name: string): string => {
    const value = one[name];
    return typeof value === 'string' ? value.trim() : '';
  };
  const problems = (one: Record<string, unknown>): string[] =>
    Array.isArray(one.toCheck)
      ? one.toCheck.filter((text: unknown) => typeof text === 'string')
      : [];
  const title = (one: Record<string, unknown>): string => {
    const source = word(one, 'source');
    if (word(one, 'kind') === '') return source;
    const kind = word(one, 'kind') === 'credit note' ? 'Credit note' : 'Invoice';
    const number = word(one, 'number') || source;
    const supplier = word(one, 'supplier');
    return supplier === '' ? `${kind} ${number}` : `${kind} ${number} from ${supplier}`;
  };
  const parts = all.flatMap((one) => {
    const says = problems(one);
    if (says.length === 0) return [];
    const source = word(one, 'kind') === '' ? '' : ` (${word(one, 'source')})`;
    return [`${title(one)}${source}\n${says.map((text) => `- ${text}`).join('\n')}`];
  });
  let details = parts.join('\n\n');
  const letters = details.length > MAX_DETAILS ? Array.from(details) : [];
  if (letters.length > MAX_DETAILS) {
    const short = letters.slice(0, MAX_DETAILS).join('');
    const end = short.lastIndexOf('\n');
    details = `${end < 0 ? short : short.slice(0, end)}\n…`;
  }
  const [first] = all;
  let summary = 'There is no e-invoice to read.';
  if (first !== undefined && all.length === 1) {
    const sum = `${word(first, 'amount')} ${word(first, 'currency')}`.trim();
    const name = sum === '' ? title(first) : `${title(first)}, ${sum}`;
    const count = problems(first).length;
    summary =
      word(first, 'result') === 'unread'
        ? `${name} could not be read as an e-invoice.`
        : count === 0
          ? `${name}: everything fits.`
          : count === 1
            ? `${name}: 1 thing to look at.`
            : `${name}: ${String(count)} things to look at.`;
  } else if (all.length > 1) {
    const count = (result: string, one: string, more: string): string[] => {
      const same = all.filter((invoice) => word(invoice, 'result') === result).length;
      return same === 0 ? [] : [same === 1 ? `1 ${one}` : `${String(same)} ${more}`];
    };
    const counts = [
      ...count('good', 'is good', 'are good'),
      ...count('look', 'needs a look', 'need a look'),
      ...count('wrong', 'is wrong', 'are wrong'),
      ...count(
        'unread',
        'could not be read as an e-invoice',
        'could not be read as e-invoices',
      ),
    ];
    summary = `${String(all.length)} files: ${counts.join(', ')}.`;
  }
  return {
    summary,
    problems: all.reduce((sum, one) => sum + problems(one).length, 0),
    details,
  };
}

/** The invoices in the result of a step. */
export function invoicesOf(result: string): Record<string, unknown>[] {
  try {
    const { invoices } = JSON.parse(result) as { invoices?: unknown };
    return Array.isArray(invoices)
      ? invoices.map((one: unknown) =>
          typeof one === 'object' && one !== null ? (one as Record<string, unknown>) : {},
        )
      : [];
  } catch {
    return [];
  }
}
