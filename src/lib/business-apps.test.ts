import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import cases from '../test/business-apps.json';
import {
  appActionChanges,
  appActionGives,
  appActionProblems,
  appActionSaves,
  appActionTitle,
  appDeeds,
  appSetupProblem,
  isOwnApp,
  BUSINESS_APPS,
  knownAction,
  type AppAction,
  type AppConnection,
} from './business-apps';
import {
  changedAppFieldProblem,
  fieldOfRows,
  readAppFields,
  renderAppFields,
  rowsOfField,
} from './business-fields';

const known = (
  app: string,
  action: string,
): NonNullable<ReturnType<typeof knownAction>> => {
  const found = knownAction({ app, action });
  if (found === null) throw new Error(`${app} ${action}`);
  return found;
};

describe('ready actions of business apps', () => {
  it('are called and checked as in the core', () => {
    for (const { action, title, changes, saves, gives } of cases.actions) {
      const one = action;
      expect(appActionTitle(one)).toBe(title);
      expect(appActionChanges(one)).toBe(changes);
      expect(appActionSaves(one)).toBe(saves);
      expect(appActionGives(one).map(({ name }) => name)).toEqual(gives);
    }
    for (const { action, says } of cases.problems)
      expect(appActionProblems(action)).toEqual(says);
  });

  it.each(cases.fields)('reads the fields of $app $action', (one) => {
    const { deed } = known(one.app, one.action);
    const fields = one.fields as unknown as Record<string, string>;
    const read = (): unknown[] =>
      readAppFields(deed, fields).shown.map(({ label, text }) => [label, text]);
    if (one.problem === undefined) expect(read()).toEqual(one.shown);
    else expect(read).toThrow(one.problem);
  });

  it('say what they do, where the key is and what it must be allowed to do', () => {
    for (const app of BUSINESS_APPS) {
      const { kind, steps, allows } = app.signIn;
      if (kind === 'microsoft') expect(allows, app.id).toBeTruthy();
      // The conversations are here already.
      else if (isOwnApp(app)) expect(steps).toEqual([]);
      else expect(steps.length, app.id).toBeGreaterThan(0);
      for (const deed of appDeeds(app)) {
        const title = `${app.id} ${deed.id}`;
        expect(deed.help, title).toMatch(/\.$/);
        expect(deed.needs, title).toMatch(/\.$/);
        // Whole sentences of plain words, ready to be translated.
        expect(`${deed.name} ${deed.help}`, title).not.toMatch(/[—!]| API /);
      }
    }
  });

  it('fill values of earlier steps into the lines without breaking them', () => {
    const { deed } = known('odoo', 'create-invoice-draft');
    const vars = { 'node.a.output': 'Say "hi"', 'node.b.output': '[{"price":"3"}]' };
    const made = renderAppFields(
      deed,
      { customer: '7', lines: '[{"description":"{{node.a.output}}","price":"9.50"}]' },
      vars,
    );
    expect(JSON.parse(made.lines ?? '')).toEqual([
      { description: 'Say "hi"', price: '9.50' },
    ]);
    expect(renderAppFields(deed, { lines: '{{node.b.output}}' }, vars).lines).toBe(
      '[{"price":"3"}]',
    );
    expect(() => renderAppFields(deed, { customer: '{{input.x}}' }, vars)).toThrow(
      'Customer: Missing variables: input.x',
    );
  });

  it('check what a person changes in an approval', () => {
    const { deed } = known('odoo', 'create-invoice-draft');
    const problem = changedAppFieldProblem(
      deed,
      'Line 2, Price without tax, for one',
      'ninety',
    );
    expect(problem).toContain('is not an amount');
    expect(changedAppFieldProblem(deed, 'Customer', '7')).toBeNull();
  });

  it('show the rows of a list as a form, and leave other values alone', () => {
    const lines = known('odoo', 'create-invoice-draft').deed.fields.find(
      ({ name }) => name === 'lines',
    );
    if (lines === undefined) throw new Error('lines');
    expect(rowsOfField(lines, '')).toEqual([{}]);
    expect(rowsOfField(lines, '[{"description":"A","price":3}]')).toEqual([
      { description: 'A', price: '3' },
    ]);
    expect(rowsOfField(lines, '{{node.a.output}}')).toBeNull();
    expect(rowsOfField(lines, '[{"colour":"red"}]')).toBeNull();
    expect(fieldOfRows([{ description: '' }])).toBe('');
    expect(fieldOfRows([{ description: 'A', price: '' }, {}])).toBe(
      '[{"description":"A"},{}]',
    );
  });

  it('say what the computer lacks', () => {
    const action: AppAction = {
      app: 'excel',
      action: 'read-rows',
      account: 'ada@example.com',
      fields: {},
    };
    const account: AppConnection = {
      app: 'microsoft',
      name: 'Ada@example.com',
      settings: {},
      personal: true,
      allowed: [],
    };
    expect(appSetupProblem({ ...action, account: ' ' }, [])).toContain(
      'Choose the connection',
    );
    expect(appSetupProblem(action, [])).toContain('is not on this computer');
    expect(appSetupProblem(action, [account])).toContain('Sign in to allow it');
    const allowed = ['Files.ReadWrite'];
    expect(appSetupProblem(action, [{ ...account, allowed }])).toBeNull();
    const billit: AppConnection = {
      app: 'billit',
      name: 'Shop',
      settings: {},
      personal: false,
      allowed: [],
    };
    const bill = { ...action, app: 'billit', action: 'find-contact', account: 'shop' };
    expect(appSetupProblem(bill, [billit])).toContain('Choose the company');
  });
});

describe('a time on the clock of New York', () => {
  const before = process.env.TZ;
  beforeAll(() => {
    process.env.TZ = 'America/New_York';
  });
  afterAll(() => {
    if (before === undefined) delete process.env.TZ;
    else process.env.TZ = before;
  });
  const start = (text: string): string | undefined =>
    readAppFields(known('calendar', 'add-event').deed, {
      title: 'Call',
      start: text,
      end: '2026-11-01 05:00',
    }).shown.find((one) => one.field === 'start')?.text;

  // The same cases as in `business/tests/mod.rs`.
  it.each([
    ['2026-11-01T01:30:00-04:00', '2026-11-01 01:30:00-04:00'],
    ['2026-11-01T01:30:00-05:00', '2026-11-01 01:30:00-05:00'],
    ['2026-11-01T06:30:00Z', '2026-11-01 01:30:00-05:00'],
    ['2026-11-01 00:30', '2026-11-01 00:30'],
    ['2026-11-01 02:30', '2026-11-01 02:30'],
    ['2026-12-28T14:00:00+01:00', '2026-12-28 08:00'],
  ])('reads %s', (text, shown) => {
    expect(new Date('2026-12-28T12:00:00Z').getHours()).toBe(7);
    expect(start(text)).toBe(shown);
    expect(start(shown)).toBe(shown);
  });

  it('asks which one it is when the clock shows it twice', () => {
    expect(() => start('2026-11-01 01:30')).toThrow(
      'Start: the clock shows this time twice on that day, because it is set back. Write 2026-11-01 01:30:00-04:00 for the first one or 2026-11-01 01:30:00-05:00 for the second one.',
    );
    expect(() => start('2026-03-08 02:30')).toThrow(
      'the clock skips this time on that day',
    );
  });
});

it('the guide names every app and every action', () => {
  const guide = readFileSync('docs/business-apps.md', 'utf8').split('\n');
  for (const app of BUSINESS_APPS) {
    const row = guide.find((line) => line.startsWith(`| [${app.name}](`)) ?? '';
    const [, , reads = '', changes = ''] = row.split('|').map((cell) => cell.trim());
    const names = (reading: boolean): string =>
      appDeeds(app)
        .filter((deed) => (deed.reads === true) === reading)
        .map((deed) => deed.name)
        .join('; ');
    expect([app.id, reads, changes]).toEqual([app.id, names(true), names(false)]);
  }
});
