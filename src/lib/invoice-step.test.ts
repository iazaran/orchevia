import { describe, expect, it } from 'vitest';
import shared from '../test/invoice-step.json';
import example from './invoice-example.json';
import made from './mock-invoices.json';
import { fileProblems, fileReferences, type FileWork } from './file-step';
import {
  listedFiles,
  OWN_FIELDS,
  ownProblems,
  toldOfInvoices,
  type InvoiceWork,
} from './invoice-step';

// `invoices_engine_tests.rs` reads the same cases.
describe('e-invoices in a File step', () => {
  it('judges the settings like the app', () => {
    for (const [work, problems] of shared.settings)
      expect(fileProblems(work as unknown as FileWork)).toEqual(problems);
  });

  it('finds the values that a step uses', () => {
    for (const [work, names] of shared.references)
      expect(fileReferences(work as unknown as FileWork)).toEqual(names);
  });

  it('says the same about a result', () => {
    for (const { result, told } of shared.told)
      expect(toldOfInvoices(JSON.stringify(result))).toEqual(told);
    expect(toldOfInvoices('no JSON').summary).toBe('There is no e-invoice to read.');
  });

  it('cuts long details at the end of a line', () => {
    const toCheck = Array.from(
      { length: 900 },
      (_, at) => `Line ${String(at)} is wrong 🙂.`,
    );
    const { details, problems } = toldOfInvoices(
      JSON.stringify({ invoices: [{ source: 'a.xml', result: 'wrong', toCheck }] }),
    );
    expect(problems).toBe(900);
    expect(Array.from(details).length).toBeLessThanOrEqual(20_002);
    expect(details).toMatch(/is wrong 🙂\.\n…$/u);
  });

  it('takes a list of files, and nothing else for one', () => {
    for (const [value, paths] of shared.lists)
      expect(listedFiles(value as string)).toEqual(paths);
  });

  it('has an example that the app makes into an invoice', () => {
    expect(ownProblems({ own: example.own } satisfies InvoiceWork)).toEqual([]);
    for (const name of Object.keys(example.own))
      expect(OWN_FIELDS.map((field) => field.name)).toContain(name);
    expect(made.made.title).toBe('2027-001 to Atelier Noord BV, 121.00 EUR');
    expect(toldOfInvoices(made.read.result)).toEqual(made.read.told);
  });
});
