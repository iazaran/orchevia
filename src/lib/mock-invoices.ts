/**
 * E-invoices in the browser preview. Only the app can read and make them, so
 * the preview shows what the app says about two made-up ones, and says so.
 * A test in `crates/core/src/einvoice/attempt.rs` keeps `mock-invoices.json`
 * the same as the app.
 */

import examples from './mock-invoices.json';
import {
  invoicesOf,
  ownProblems,
  toldOfInvoices,
  type InvoiceWork,
  type ToldOfInvoices,
  type TriedInvoice,
  type TriedNew,
} from './invoice-step';
import { readsInvoices, makesInvoice } from './file-step';
import type { WorkflowNode } from './workflow';

/** Stands in the file that a real run would write. */
export const NOT_MADE =
  '<!-- The app on your computer writes the e-invoice here. This preview does not make one. -->';

const nameOf = (path: string): string => path.split(/[\\/]/).at(-1) ?? path;

/** What a step would say about these files: each has the made-up invoice. */
export function mockChecked(paths: readonly string[]): string {
  const [example = {}] = invoicesOf(examples.read.result);
  const invoices = paths.map((path, at) => ({
    ...example,
    source: nameOf(path),
    file: path,
    number: at === 0 ? example.number : `${String(example.number)}-${String(at + 1)}`,
  }));
  return JSON.stringify({ invoices }, null, 2);
}

/** What the app and later steps know about such a step (`invoicesChecked`). */
export const checkedAbout = (
  told: ToldOfInvoices,
): { invoicesChecked: ToldOfInvoices } => ({
  invoicesChecked: told,
});

/** The same for a sample result in a dry run (`note_sample`). */
export const sampleChecked = (
  node: WorkflowNode,
  stdout: string,
): { invoicesChecked?: ToldOfInvoices } =>
  readsInvoices(node)
    ? checkedAbout(toldOfInvoices(stdout))
    : makesInvoice(node)
      ? checkedAbout({ summary: '', problems: 0, details: '' })
      : {};

/** What **Try it** shows in the preview. */
export const mockTryInvoice = (): TriedInvoice => examples.read;

export function mockTryNew(work: InvoiceWork, text: string): TriedNew {
  const problem = ownProblems(work)[0];
  if (problem !== undefined) throw new Error(problem);
  if (text.trim() === '') throw new Error(NO_DATA);
  return examples.made;
}

export const NO_DATA =
  'There is no data for the invoice. Give it as JSON, or as a table whose first line has the names of the columns.';

/** The values of the invoice that a web request sends, from the made-up one. */
export function mockLetter(): { title: string; vars: Record<string, string> } {
  const { title, ...values }: Record<string, string> = examples.sent;
  const { xml } = examples.made;
  const bytes = Array.from(new TextEncoder().encode(xml), (one) =>
    String.fromCharCode(one),
  );
  const all = { ...values, xml, base64: btoa(bytes.join('')) };
  return {
    title,
    vars: Object.fromEntries(
      Object.entries(all).map(([name, value]) => [`invoice.${name}`, value]),
    ),
  };
}
