import { describe, expect, it } from 'vitest';
import {
  ASSISTANTS,
  FACTS,
  jobForTask,
  jobSource,
  knowledgeText,
  styleOf,
  suggestedColumns,
  templateAsksAi,
  type AssistantKind,
  type JobColumn,
  type SeenColumn,
} from './assistants';
import { builtinTemplates } from './templates';

const kindOf = (id: string): AssistantKind => {
  const kind = ASSISTANTS.find((one) => one.id === id);
  if (kind === undefined) throw new Error(id);
  return kind;
};
const column = (label: string, optional = false): JobColumn => ({
  name: label.toLowerCase(),
  label,
  column: label,
  optional,
  shape: 'text',
});
const seen = (...names: string[]): SeenColumn[] =>
  names.map((name) => ({ name, first: [], decimals: 'unknown', dates: 'unknown' }));

describe('the catalog', () => {
  it('has seven assistants with three to five jobs that are built-in templates', () => {
    const templates = new Map(builtinTemplates().map((one) => [one.id, one]));
    expect(ASSISTANTS).toHaveLength(7);
    for (const { id, jobs, asks } of ASSISTANTS) {
      expect(jobs.length, id).toBeGreaterThanOrEqual(3);
      expect(jobs.length, id).toBeLessThanOrEqual(5);
      for (const job of jobs) {
        const template = templates.get(job.template);
        expect(template, job.id).toBeDefined();
        expect(template?.samples?.length ?? 0, job.id).toBeGreaterThanOrEqual(2);
      }
      for (const fact of asks) expect(FACTS.some((one) => one.id === fact)).toBe(true);
    }
  });

  it('says where the work comes from and which jobs need no AI', () => {
    const templates = new Map(builtinTemplates().map((one) => [one.id, one]));
    const about = (id: string): [string, boolean] => {
      const template = templates.get(id);
      if (template === undefined) throw new Error(id);
      return [jobSource(template), templateAsksAi(template)];
    };
    expect(about('mail-replies')).toEqual(['mail', true]);
    expect(about('arrivals')).toEqual(['table', false]);
    expect(about('payment-reminders')).toEqual(['table', false]);
    expect(about('payments-match')).toEqual(['table', false]);
    expect(about('low-stock')).toEqual(['table', false]);
    expect(about('delivery-notes')).toEqual(['folder', true]);
    expect(about('job-ad')).toEqual(['person', true]);
  });
});

it('puts what the business knows into one text', () => {
  const business = {
    about: ' We are Harbor House. ',
    facts: { sign: 'Ana', arrival: 'From 3 pm' },
    folder: '/docs',
  };
  expect(knowledgeText(business, ' Dogs may stay. ')).toBe(
    'We are Harbor House.\n\nArrival and departure: From 3 pm\nHow you sign: Ana\n\nDogs may stay.',
  );
  expect(knowledgeText({ about: '', facts: {}, folder: '' }, '')).toBe('');
});

describe('columns', () => {
  it('finds them by their name in five languages, each only once', () => {
    const wanted = [
      column('Invoice'),
      column('Customer'),
      column('Amount'),
      column('Due'),
      column('Paid'),
    ];
    for (const names of [
      ['Rechnungsnummer', 'Kunde', 'Betrag', 'Fällig am', 'Bezahlt'],
      ['Factuurnummer', 'Klant', 'Bedrag', 'Vervaldatum', 'Betaald'],
      ['Numéro de facture', 'Client', 'Montant', 'Échéance', 'Payé'],
      ['Número de factura', 'Cliente', 'Importe', 'Vencimiento', 'Pagado'],
      ['Invoice number', 'Customer', 'Total', 'Due date', 'Paid'],
    ])
      expect(
        wanted.map(({ name }) => suggestedColumns(wanted, seen(...names))[name]),
        names[0],
      ).toEqual(names);
  });

  it('leaves out what it does not know, and keeps an earlier choice', () => {
    expect(suggestedColumns([column('Invoice')], seen('Foo', 'Bar'))).toEqual({});
    const chosen = { ...column('Invoice'), column: 'Foo' };
    expect(suggestedColumns([chosen], seen('Invoice', 'Foo'))).toEqual({
      invoice: 'Foo',
    });
  });

  it('knows how amounts and dates are written only when all agree', () => {
    const one = (
      decimals: SeenColumn['decimals'],
      dates: SeenColumn['dates'],
    ): SeenColumn => ({
      name: 'x',
      first: [],
      decimals,
      dates,
    });
    expect(styleOf([one('comma', 'unknown'), one('unknown', 'dayFirst')])).toEqual({
      decimals: 'comma',
      dates: 'dayFirst',
    });
    expect(styleOf([one('comma', 'dayFirst'), one('point', 'monthFirst')])).toEqual({
      decimals: 'unknown',
      dates: 'unknown',
    });
  });
});

it('offers a job for a task only when the words say so', () => {
  const desk = kindOf('front-desk');
  expect(jobForTask(desk, 'Write an answer to this review')?.id).toBe('review-answers');
  expect(jobForTask(desk, 'Wer kommt morgen, alle Ankünfte und Anreise')?.id).toBe(
    'arrivals',
  );
  expect(jobForTask(desk, 'Write a sign for the pool')).toBeNull();
  expect(jobForTask(desk, '')).toBeNull();
});

it('keeps judgement about people out of recruitment', () => {
  const { limits, never, jobs } = kindOf('recruitment');
  expect(limits).toContain('A person decides.');
  expect(never.join(' ')).toContain('no points, no order and no advice');
  for (const job of jobs)
    expect(`${job.name} ${job.about}`).not.toMatch(/score|rank|best|rate|recommend/i);
});
