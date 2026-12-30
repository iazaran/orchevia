import { describe, expect, it } from 'vitest';
import { APP_CHOICES, appStep, choiceTitle, findAppChoices } from './app-choices';
import {
  knownAction,
  setTaskSectionsAvailable,
  type AppConnection,
} from './business-apps';
import { insertStep, stepPlaces } from './add-step';
import { findChoices, materialAt, stepOf } from './step-choices';
import { LANGUAGES, setLanguage } from './language';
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
    ['GitHub pull requests', 'github/list-pulls'],
    ['GitLab merge requests', 'gitlab/list-merges'],
    ['ClickUp tasks', 'clickup/list-tasks'],
    ['Airtable records', 'airtable/list-records'],
    ['Clockify projects', 'clockify/list-projects'],
    ['Brevo contacts', 'brevo/list-contacts'],
    ['Todoist tasks', 'todoist/list-tasks'],
    ['Todoist sections', 'todoist/list-sections'],
    ['Asana section tasks', 'asana/list-section-tasks'],
    ['Asana sections', 'asana/list-sections'],
    ['Asana Abschnitte', 'asana/list-sections'],
    ['Todoist secciones', 'todoist/list-sections'],
    ['Todoist section tasks', 'todoist/list-section-tasks'],
    ['Projets Asana', 'asana/list-projects'],
    ['Taken in Todoist', 'todoist/list-tasks'],
    ['Asana Aufgaben', 'asana/list-tasks'],
    ['Tareas en Todoist', 'todoist/list-tasks'],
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

  it('waits for the paired computer to support section actions', () => {
    try {
      setTaskSectionsAvailable(false);
      for (const app of ['asana', 'todoist']) {
        expect(ids(app)).toContain(app + '/list-tasks');
        expect(ids(app + ' sections')).not.toContain(app + '/list-sections');
        const saved = { app, action: 'list-section-tasks' };
        const before = knownAction(saved);
        expect(before?.deed.reads).toBe(true);
        setTaskSectionsAvailable(true);
        expect(knownAction(saved)).toEqual(before);
        expect(ids(app + ' section tasks')).toContain(app + '/list-section-tasks');
        setTaskSectionsAvailable(false);
        expect(ids(app + ' section tasks')).not.toContain(app + '/list-section-tasks');
      }
    } finally {
      setTaskSectionsAvailable(true);
    }
    expect(ids('Asana sections')).toContain('asana/list-sections');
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

  it.each([
    'Who owes me money?',
    'Qui me doit de l’argent ?',
    'Wie moet mij nog betalen?',
    'Wer schuldet mir Geld?',
    '¿Quién me debe dinero?',
  ])('leads “%s” to the unpaid invoices', (question) => {
    const { choices, known } = findAppChoices(question);
    expect(known).toBe(true);
    for (const { deed, weak } of choices.slice(0, 5)) {
      expect(deed.id).toBe('list-unpaid-invoices');
      expect(weak).toBeUndefined();
    }
  });

  it('starts with the apps of the country whose language it is', () => {
    expect(ids('Wer schuldet mir Geld?')[0]).toBe('lexware/list-unpaid-invoices');
    expect(ids('Qui me doit de l’argent ?')[0]).toBe('pennylane/list-unpaid-invoices');
    // An app that is connected is still the first.
    expect(ids('Wer schuldet mir Geld?', [connection('odoo', 'Shop')])[0]).toBe(
      'odoo/list-unpaid-invoices',
    );
  });

  it.each([
    ['MS Excel', 'excel'],
    ['To Do', 'todo'],
    ['Hub Spot', 'hubspot'],
    ['odoo.com', 'odoo'],
    ['lexoffice', 'lexware'],
    ['One Drive', 'onedrive'],
    ['outlook agenda', 'calendar'],
  ])('knows “%s”', (name, app) => {
    const found = findAppChoices(name).choices;
    expect(found.length).toBeGreaterThan(0);
    expect(new Set(found.map((choice) => choice.app.id))).toEqual(new Set([app]));
  });

  it('lets an app that is named win', () => {
    const { choices, named } = findAppChoices('Add a row to Excel');
    expect(choices[0]?.id).toBe('excel/add-row');
    expect(named.map((app) => app.id)).toEqual(['excel']);
    const other = [connection('moneybird', 'Shop')];
    expect(ids('unpaid invoices in Odoo', other)).toEqual(['odoo/list-unpaid-invoices']);
  });

  it.each([
    ['Google Drive', 'Google Drive'],
    ['google drive files', 'Google Drive'],
    ['Google Calendar', 'Google Calendar'],
    ['Termin im Google Kalender', 'Google Calendar'],
    ['Google Sheets', 'Google Sheets'],
    ['Sheets', 'Google Sheets'],
    ['Add a row to Google Sheets', 'Google Sheets'],
    ['Google Workspace', 'Google Workspace'],
    ['List invoices in Xero', 'Xero'],
    ['Put the invoice in Google Drive', 'Google Drive'],
  ])('offers no other product for “%s”', (query, name) => {
    const { choices, others, known } = findAppChoices(query);
    expect(choices).toEqual([]);
    expect(known).toBe(false);
    expect(others.map((other) => other.name)).toEqual([name]);
  });

  it('still finds the part of a sentence that is about something else', () => {
    const { choices, others } = findAppChoices('Copy a row from Google Sheets to Excel');
    expect(choices.map((choice) => choice.app.id)).toEqual(['excel', 'excel']);
    expect(others.map((other) => other.name)).toEqual(['Google Sheets']);
  });

  it('fills in what the words say, and only that', () => {
    const fields = (query: string): Record<string, string> => {
      const [choice] = findAppChoices(query).choices;
      if (choice === undefined) throw new Error('nothing found');
      return appStep(choice, []).config.appAction.fields;
    };
    expect(fields('overdue invoices in Odoo')).toEqual({ overdue: 'yes' });
    for (const others of [
      'Odoo invoices that are not overdue',
      "Odoo invoices that aren't overdue yet",
      'factures Odoo qui ne sont pas en retard',
      'Odoo Rechnungen, die noch nicht überfällig sind',
      'Odoo facturen die niet te laat zijn',
      'facturas de Odoo no vencidas',
    ])
      expect(fields(others), others).toEqual({});
    expect(fields('overdue invoices in Odoo that are not paid')).toEqual({
      overdue: 'yes',
    });
    expect(fields('unpaid invoices in Odoo')).toEqual({});
    expect(fields('unpaid invoices in Stripe')).toEqual({ status: 'open' });
    expect(fields('gewonnen deals in Pipedrive')).toEqual({ status: 'won' });
    expect(fields('add a supplier in Sage')).toEqual({ kind: 'VENDOR' });
  });

  it('finds both parts of a sentence that wants two things', () => {
    expect(
      ids('Every morning read unpaid invoices in Odoo and add them to Excel'),
    ).toEqual(['odoo/list-unpaid-invoices', 'excel/read-rows', 'excel/add-row']);
    expect(ids('Add a task for each unpaid invoice').slice(0, 3)).toContain(
      'todo/add-task',
    );
  });

  it('marks a match that is only by the way', () => {
    const { choices, known } = findAppChoices('Write a post about our customers');
    expect(known).toBe(false);
    expect(choices.every(({ weak }) => weak === true)).toBe(true);
    expect(findAppChoices('unpaid invoices').choices[0]?.weak).toBeUndefined();
  });

  it('puts the action first whose title was typed, in every language', async () => {
    try {
      for (const { id: language } of LANGUAGES) {
        await setLanguage(language);
        for (const choice of APP_CHOICES)
          for (const typed of [choice.title, choiceTitle(choice)]) {
            const { choices, known, exact } = findAppChoices(typed);
            expect([choices[0]?.id, known, exact], typed).toEqual([
              choice.id,
              true,
              true,
            ]);
            expect(choices[0]?.weak, typed).toBeUndefined();
          }
      }
    } finally {
      await setLanguage('en');
    }
  });
});

it('keeps saved labels but offers only actions a paired computer understands', async () => {
  const apps = await import('./business-apps');
  const ai = await import('./ai-services');
  try {
    apps.setExpandedAppsAvailable(false);
    ai.setExpandedServicesAvailable(false);
    expect(apps.availableApps().map((app) => app.id)).not.toContain('github');
    expect(ids('GitHub')).toEqual([]);
    expect(findAppChoices('Airtable').others[0]?.setup).toBe('airtable');
    expect(findAppChoices('ClickUp').others[0]?.setup).toBe('clickup');
    expect(ids('Asana tasks')).toContain('asana/list-tasks');
    expect(knownAction({ app: 'github', action: 'list-pulls' })?.deed.reads).toBe(true);
    expect(ai.availableServices().map((one) => one.id)).not.toContain('vercel');
    expect(ai.availableServices().map((one) => one.id)).toContain('openai');
  } finally {
    apps.setExpandedAppsAvailable(true);
    ai.setExpandedServicesAvailable(true);
  }
  expect(findAppChoices('Airtable').others).toEqual([]);
  expect(ids('GitHub')).toContain('github/list-pulls');
  expect(ai.availableServices().map((one) => one.id)).toContain('vercel');
});
