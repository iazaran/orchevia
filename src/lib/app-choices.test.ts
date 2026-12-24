import { describe, expect, it } from 'vitest';
import { APP_CHOICES, appStep, findAppChoices } from './app-choices';
import type { AppConnection } from './business-apps';
import { insertStep, stepPlaces } from './add-step';
import { findChoices, materialAt, stepOf } from './step-choices';
import { createEmptyWorkflow } from './workflow';

const connection = (app: string, name: string): AppConnection => ({
  app,
  name,
  settings: {},
  personal: false,
  allowed: [],
});
const ids = (query: string, connections: AppConnection[] = []): string[] =>
  findAppChoices(query, connections).choices.map((choice) => choice.id);

describe('actions of business apps by the words people use', () => {
  it.each([
    ['draft invoice odoo', 'odoo/create-invoice-draft'],
    ['create a draft invoice in pennylane', 'pennylane/create-invoice-draft'],
    ['booking', 'calendar/list-events'],
    ['appointment', 'calendar/add-event'],
    ['add a row to excel', 'excel/add-row'],
    ['deal hubspot', 'hubspot/list-deals'],
    ['reminder', 'todo/add-task'],
    ['klant', 'moneybird/add-customer'],
  ])('finds “%s”', (query, id) => {
    expect(ids(query)).toContain(id);
  });

  it('finds customers and invoices in every app that has them', () => {
    const apps = (query: string): Set<string> =>
      new Set(findAppChoices(query).choices.map((choice) => choice.app.id));
    for (const app of ['odoo', 'pennylane', 'billit', 'lexware', 'stripe', 'holded']) {
      expect(apps('customer')).toContain(app);
      expect(apps('invoice')).toContain(app);
    }
  });

  it('shows connected apps first and gives their step the connection', () => {
    expect(ids('draft invoice')[0]).toMatch(/^odoo\//);
    const shop = connection('moneybird', 'Shop');
    const [first] = findAppChoices('draft invoice', [shop]).choices;
    if (first === undefined) throw new Error('nothing found');
    expect(first.app.id).toBe('moneybird');
    expect(appStep(first, [shop])).toEqual({
      kind: 'http',
      label: 'Create a draft invoice in Moneybird',
      config: {
        appAction: {
          app: 'moneybird',
          action: 'create-invoice-draft',
          account: 'Shop',
          fields: {},
        },
      },
    });
    // With two, the person chooses.
    const two = appStep(first, [shop, connection('moneybird', 'Studio')]);
    expect(two.config.appAction.account).toBe('');
  });

  it('keeps reading and changing apart, and never offers a hidden one', () => {
    const all = findAppChoices('', []).choices;
    expect(all).toHaveLength(APP_CHOICES.length);
    const reads = findAppChoices('', [], 'reads').choices;
    const changes = findAppChoices('', [], 'changes').choices;
    expect(reads.every(({ deed }) => deed.reads === true)).toBe(true);
    expect(changes.some(({ deed }) => deed.reads === true)).toBe(false);
    expect(reads.length + changes.length).toBe(all.length);
    expect(all.map((choice) => choice.id)).not.toContain('moneybird/list-taxes');
  });

  it('goes into a message as lines to read, and into other steps as a list', () => {
    const empty = createEmptyWorkflow('New');
    const [choice] = findAppChoices('unpaid invoices odoo').choices;
    if (choice === undefined) throw new Error('nothing found');
    const at = { x: 0, y: 0 };
    const { workflow, id } = insertStep(
      empty,
      appStep(choice, []),
      stepPlaces(empty)[0] ?? null,
      at,
    );
    const place = stepPlaces(workflow).find((one) => one.after === id) ?? null;
    const material = materialAt(workflow, place);
    expect(material.text).toBe(`{{node.${id}.output}}`);
    const tell = findChoices('tell me').choices[0];
    if (tell === undefined) throw new Error('nothing found');
    expect(stepOf(tell, material, null).config.message).toBe(`{{node.${id}.text}}`);
  });

  it('knows how well the words fit, beside the other steps', () => {
    expect(findAppChoices('draft invoice odoo')).toMatchObject({ found: 3, known: true });
    expect(findChoices('draft invoice odoo').known).toBe(false);
    expect(findAppChoices('translate').choices).toEqual([]);
  });
});
