/**
 * Business apps without the app: made-up companies, customers and invoices.
 * Behaves as `orchevia-core` `business.rs` and contacts nobody. A key with
 * `wrong` in it is refused, as an app would refuse it.
 */
import { renderAppFields, readAppFields, readAppField } from './business-fields';
import {
  APP_VALUES,
  appActionGives,
  appActionTitle,
  businessApp,
  connectionNameProblem,
  connectionProblem,
  findConnection,
  hasMessages,
  isMicrosoftApp,
  isOwnApp,
  knownAction,
  MESSAGE_APPS,
  MICROSOFT,
  type AppAction,
  type AppCompany,
  type AppConnection,
  type AppDeed,
  type AppField,
  type AppValue,
  type BusinessApp,
  type NewAppConnection,
  type SavedAppConnection,
  type TriedAppAction,
} from './business-apps';
import type { ExactField, PlannedAction } from './exact';
import type { MockChats } from './mock-chats';
import type { OutlookAccount } from './outlook';
import type { NodeConfig } from './workflow';

export const APP_CONNECTIONS = 'apps.connections';

const COMPANIES: AppCompany[] = [
  { id: '901', name: 'Sample Company' },
  { id: '902', name: 'Sample Holding' },
];
/** What a sample list has under the first entry. */
const SECOND: Record<string, string> = {
  name: 'Paper and Co',
  customer: 'Paper and Co',
  company: 'Paper and Co',
  email: 'hello@example.org',
  city: 'Lille',
};

/** A part of Orchevia is always there. */
const OWN: AppConnection = {
  app: 'conversations',
  name: '',
  settings: {},
  personal: false,
  allowed: [],
};

type Vars = Record<string, string>;
type Row = Record<string, unknown>;

const sameName = (a: string, b: string): boolean =>
  a.trim().toLowerCase() === b.trim().toLowerCase();
const unknownApp = (): Error => new Error('Orchevia does not know this app.');
const appOf = (id: string): BusinessApp => {
  const app = businessApp(id);
  if (app === undefined) throw unknownApp();
  return app;
};

/** The entries of the sample app, named as in the results of the action. */
function records(deed: AppDeed, given: Vars): Row[] {
  const names = appActionValues(deed);
  // Columns that only the person knows, as in a table of Excel.
  if (deed.list !== undefined && names.length === 0)
    return [
      { Day: 'Monday', Hours: 7.5 },
      { Day: 'Tuesday', Hours: 8 },
    ];
  const value = (one: AppValue, row: number): unknown => {
    const text = (row === 1 ? SECOND[one.name] : given[one.name]) ?? one.example;
    const number = one.name === 'id' || one.type === 'amount';
    return number && /^\d+(?:\.\d+)?$/.test(text) ? Number(text) + row : text;
  };
  const row = (at: number): Row =>
    Object.fromEntries(names.map((one) => [one.name, value(one, at)]));
  return deed.list === undefined ? [row(0)] : [row(0), row(1)];
}

const appActionValues = (deed: AppDeed): AppValue[] =>
  APP_VALUES.filter(({ name }) => Object.hasOwn(deed.results, name));

const textOf = (value: unknown): string =>
  typeof value === 'string' ? value : JSON.stringify(value ?? '');

/** The output of a step, as `output` writes it. */
function outputOf(deed: AppDeed, rows: Row[]): string {
  const one = (row: Row): string =>
    `{${Object.entries(row)
      .map(([name, value]) => `${JSON.stringify(name)}: ${JSON.stringify(value)}`)
      .join(', ')}}`;
  if (deed.list === undefined) return rows[0] === undefined ? '{}' : one(rows[0]);
  return rows.length === 0 ? '[]' : `[\n  ${rows.map(one).join(',\n  ')}\n]`;
}

/** Lines for people (`as_text`). */
function asText(deed: AppDeed, rows: Row[]): string {
  const label = (name: string): string =>
    APP_VALUES.find((one) => one.name === name)?.label ?? name;
  const one = (row: Row, between: string): string =>
    Object.entries(row)
      .filter(([name, value]) => name !== 'id' && textOf(value) !== '')
      .map(([name, value]) => `${label(name)}: ${textOf(value)}`)
      .join(between);
  if (deed.list !== undefined) return rows.map((row) => one(row, ', ')).join('\n');
  return rows[0] === undefined ? '' : one(rows[0], '\n');
}

/** What later steps read by name (`named_values`). */
function namedValues(action: AppAction, deed: AppDeed, rows: Row[]): Row {
  const promised = appActionGives(action).map(({ name }) => name);
  const only = rows.length === 1 ? (rows[0] ?? {}) : {};
  return {
    ...Object.fromEntries(
      Object.entries(only).filter(([name]) => promised.includes(name)),
    ),
    // The sample app always gives everything.
    ...(deed.list !== undefined && { count: rows.length, note: '' }),
    text: asText(deed, rows),
  };
}

/** The record that a step with this action leaves. */
export const appAbout = (
  action: AppAction,
  values: Row,
  company: string | null = null,
): { app: Row } => ({
  app: {
    app: action.app,
    action: action.action,
    account: action.account.trim(),
    company,
    values,
  },
});

/** The values of a sample result that a person wrote (`values_of_sample`). */
export function sampleAppValues(action: AppAction, text: string): Row {
  const deed = knownAction(action)?.deed;
  if (deed === undefined) return {};
  let found: unknown;
  try {
    found = JSON.parse(text.trim());
  } catch {
    found = null;
  }
  const row = (value: unknown): Row =>
    value !== null && typeof value === 'object' && !Array.isArray(value)
      ? (value as Row)
      : { value };
  const rows =
    found === null
      ? []
      : Array.isArray(found)
        ? (found as unknown[]).map(row)
        : [row(found)];
  return namedValues(action, deed, rows);
}

/** Every value of a step that was only shown (`note_unknown`). */
export const unknownAppValues = (action: AppAction, answer: string): Row =>
  Object.fromEntries(appActionGives(action).map(({ name }) => [name, answer]));

/** What a rehearsal shows, without the app (`would`). */
export function mockAppWould(
  action: AppAction,
  vars: Vars,
): { what: string; text: string } {
  const deed = knownAction(action)?.deed;
  if (deed === undefined) throw new Error('Choose an app and what to do in it.');
  const texts = renderAppFields(deed, action.fields, vars);
  let lines: string[];
  try {
    lines = readAppFields(deed, texts).shown.map(
      ({ label, text }) => `${label}: ${text}`,
    );
  } catch {
    // A value that only a real run knows cannot be read yet.
    lines = Object.keys(texts)
      .sort()
      .filter((name) => (texts[name] ?? '').trim() !== '')
      .map((name) => {
        const field = deed.fields.find((one) => one.name === name);
        return `${field?.label ?? name}: ${texts[name] ?? ''}`;
      });
  }
  const account = action.account.trim();
  const place = account === '' ? '' : `, with the connection “${account}”`;
  return { what: `${appActionTitle(action)}${place}`, text: lines.join('\n') };
}

/** Whether a text is a number of the app and not a name (`Ids::is`). */
function isAppNumber(ids: NonNullable<AppField['finds']>['ids'], given: string): boolean {
  const text = given.trim();
  const digits = /^[0-9]+$/.test(text);
  const hex = /^[0-9a-fA-F]{32}$/.test(text.replaceAll('-', ''));
  switch (ids) {
    case 'number':
      return digits;
    case 'uuid':
      return hex && text.length === 36;
    case 'hex':
      return hex;
    case 'code':
      return text.includes('_') && /^[A-Z0-9_]+$/.test(text);
    default:
      return (digits && text.length >= 10) || /^[A-Za-z0-9\-_=]{30,}$/.test(text);
  }
}

/** Whether an action asks its app what a name means, before it does anything
 * (`asks_first`). */
export function asksFirst(action: AppAction, vars: Vars): boolean {
  const deed = knownAction(action)?.deed;
  if (deed === undefined) return false;
  const { values } = readAppFields(deed, renderAppFields(deed, action.fields, vars));
  const open = ({ finds }: AppField, value: unknown): boolean => {
    const text = value === undefined || value === null ? '' : textOf(value);
    return text.trim() !== '' && finds !== undefined && !isAppNumber(finds.ids, text);
  };
  return deed.fields.some((field) => {
    const value = values[field.name];
    const rows = Array.isArray(value) ? (value as Row[]) : [];
    return (
      open(field, value) ||
      rows.some((row) =>
        (field.columns ?? []).some((column) => open(column, row[column.name])),
      )
    );
  });
}

/** What a step did, for its result and for the record of what was changed. */
export interface AppWork {
  output: string;
  about: { app: Row };
  /** Null: it only read. */
  line: { target: string; account: string; content: string; externalId: string } | null;
}

interface Store {
  get: (key: string) => string | undefined;
  set: (key: string, value: string) => void;
  /** Keep the key among the others; null leaves the saved one as it is. */
  saveKey: (name: string, value: string | null, hosts: string[]) => void;
  removeKey: (name: string) => void;
}

interface Prepared extends SavedAppConnection {
  key: string | null;
  hosts: string[];
}

const accountOf = (name: string): string =>
  name === '' ? 'an example, so nothing is sent' : `the connection “${name}”`;

export class MockBusiness {
  private waiting: { made: Prepared; done: (by: boolean) => void } | null = null;
  private ended: Promise<boolean> | null = null;

  constructor(
    private readonly store: Store,
    private readonly mailboxes: () => OutlookAccount[],
    /** How long the made-up person takes in their browser. */
    private readonly takes = 700,
    /** The conversations of the services with messages. */
    private readonly chats?: MockChats,
  ) {}

  private kept(): AppConnection[] {
    return JSON.parse(this.store.get(APP_CONNECTIONS) ?? '[]') as AppConnection[];
  }

  private keep(all: AppConnection[]): void {
    this.store.set(APP_CONNECTIONS, JSON.stringify(all));
  }

  /** Every connection, the accounts of Microsoft too. */
  list(): AppConnection[] {
    return [
      ...this.kept(),
      ...this.mailboxes().map((one) => ({
        app: MICROSOFT,
        name: one.address,
        settings: {},
        checkedAt: one.connectedAt,
        ...(one.problem !== undefined && { problem: one.problem }),
        mailbox: one.id,
        personal: one.personal,
        allowed: one.more ?? [],
      })),
    ];
  }

  private one(appId: string, name: string): AppConnection {
    const found = this.kept().find(
      (one) => one.app === appOf(appId).id && sameName(one.name, name),
    );
    if (found === undefined)
      throw new Error(`The connection “${name.trim()}” is not on this computer.`);
    return found;
  }

  private put(connection: AppConnection): void {
    const others = this.kept().filter(
      (one) => one.app !== connection.app || !sameName(one.name, connection.name),
    );
    this.keep([...others, connection]);
  }

  private prepare(made: NewAppConnection): Prepared {
    const app = appOf(made.app);
    const nameProblem = connectionNameProblem(made.name);
    if (nameProblem !== null) throw new Error(nameProblem);
    const old = this.kept().find(
      (one) => one.app === app.id && sameName(one.name, made.name),
    );
    const settings: Record<string, string> = {};
    for (const field of app.settings ?? []) {
      const typed = (made.settings[field.name] ?? '').trim() || (field.default ?? '');
      const value = readAppField(field, typed);
      if (value !== null) settings[field.name] = textOf(value);
    }
    if (
      app.id === 'odoo' &&
      settings.version === 'old' &&
      (settings.database === undefined || settings.user === undefined)
    )
      throw new Error(
        'Odoo 14 to 18 needs the database and the email that you sign in with.',
      );
    const key = (made.key ?? '').trim();
    if (key === '' && old === undefined)
      throw new Error(`Paste the ${app.signIn.keyLabel}.`);
    if (key === '' && old?.settings.address !== settings.address)
      throw new Error(`With another address, paste the ${app.signIn.keyLabel} again.`);
    if (key.includes('wrong'))
      throw new Error(
        `${app.name} does not accept this key. Check that you copied all of it, and that it was not removed.`,
      );
    const companies = this.companies(app);
    const company =
      companies.length === 1
        ? companies[0]
        : companies.find((one) => one.id === old?.company?.id);
    const word = made.name
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter(Boolean)
      .join('-');
    const keyName =
      old?.keyName ??
      (word === app.id || word === '' ? app.id : `${app.id}-${word}`.slice(0, 34));
    return {
      key: key === '' ? null : key,
      hosts: app.hosts ?? [settings.address ?? ''],
      connection: {
        app: app.id,
        name: old?.name ?? made.name.trim(),
        settings,
        keyName,
        ...(company !== undefined && { company }),
        checkedAt: new Date().toISOString(),
        personal: false,
        allowed: [],
      },
      companies: company === undefined ? companies : [],
    };
  }

  private companies(app: BusinessApp): AppCompany[] {
    if (app.who === undefined) return [];
    return app.who.list === undefined ? COMPANIES.slice(0, 1) : COMPANIES;
  }

  save(made: NewAppConnection): SavedAppConnection {
    const app = appOf(made.app);
    if (isMicrosoftApp(app) || app.signIn.kind === 'sage')
      throw new Error(`${app.name} is connected by signing in.`);
    return this.accept(this.prepare(made));
  }

  private accept({ key, hosts, connection, companies }: Prepared): SavedAppConnection {
    this.store.saveKey(connection.keyName ?? '', key, hosts);
    this.put(connection);
    if (MESSAGE_APPS.some(({ id }) => id === connection.app))
      this.chats?.connected(connection.app, connection.name);
    return { connection, companies };
  }

  check(appId: string, name: string): SavedAppConnection {
    const app = appOf(appId);
    const { problem: _problem, ...old } = this.one(appId, name);
    const connection = { ...old, checkedAt: new Date().toISOString() };
    this.put(connection);
    return {
      connection,
      companies: connection.company === undefined ? this.companies(app) : [],
    };
  }

  choose(appId: string, name: string, company: string): AppConnection {
    const chosen = this.companies(appOf(appId)).find((one) => one.id === company);
    if (chosen === undefined)
      throw new Error('The key does not open this company any more.');
    const connection = { ...this.one(appId, name), company: chosen };
    this.put(connection);
    return connection;
  }

  remove(appId: string, name: string): void {
    const gone = this.one(appId, name);
    this.store.removeKey(gone.keyName ?? '');
    this.chats?.forget(gone.app, gone.name);
    this.keep(
      this.kept().filter((one) => one.app !== gone.app || one.name !== gone.name),
    );
  }

  /** Empty in place of the page of the app: the preview contacts nobody. */
  begin(made: NewAppConnection): string {
    const app = appOf(made.app);
    if (app.signIn.kind !== 'sage')
      throw new Error(`${app.name} is connected with a key.`);
    const saved = this.prepare(made);
    this.cancel();
    this.ended = new Promise((resolve) => {
      const timer = setTimeout(() => resolve(true), this.takes);
      this.waiting = {
        made: saved,
        done: (by) => {
          clearTimeout(timer);
          resolve(by);
        },
      };
    });
    return '';
  }

  /** Null when it was cancelled. */
  async finish(): Promise<SavedAppConnection | null> {
    const mine = this.waiting;
    if (mine === null || this.ended === null) throw new Error('No sign-in is going on.');
    const signedIn = await this.ended;
    if (this.waiting === mine) this.waiting = null;
    if (!signedIn) return null;
    return this.accept(mine.made);
  }

  cancel(): void {
    this.waiting?.done(false);
    this.waiting = null;
  }

  try(action: AppAction, vars: Vars): TriedAppAction {
    const known = knownAction(action);
    if (known === null) throw new Error('Choose an app and what to do in it.');
    if (known.deed.reads !== true || known.deed.file !== undefined)
      throw new Error(
        'This changes something, so it is not tried from here. Use Rehearse instead: it shows what would happen.',
      );
    const read = this.read(action, vars);
    const { deed } = read;
    const rows = this.talked(read, '') ?? read.rows;
    return {
      output: outputOf(deed, rows),
      count: rows.length,
      more: false,
      values: namedValues(action, deed, rows),
    };
  }

  private read(
    action: AppAction,
    vars: Vars,
    approved?: readonly ExactField[],
  ): {
    app: BusinessApp;
    deed: AppDeed;
    connection: AppConnection;
    rows: Row[];
    /** What goes into each field, by its name. */
    texts: Record<string, string>;
    most: number;
    fields: ExactField[];
  } {
    const known = knownAction(action);
    if (known === null) throw new Error('Choose an app and what to do in it.');
    const { app, deed } = known;
    const all = this.list();
    const own = isOwnApp(app);
    const problem = own ? null : connectionProblem(app, action.account, all);
    const connection = own ? OWN : findConnection(all, app, action.account);
    if (problem !== null || connection === undefined) throw new Error(problem ?? '');
    const given = readAppFields(deed, renderAppFields(deed, action.fields, vars));
    const texts = Object.fromEntries(
      given.shown
        .filter((one) => one.at === undefined)
        .map((one) => [
          one.field,
          approved?.find(({ name }) => name === one.label)?.value ?? one.text,
        ]),
    );
    return {
      app,
      deed,
      connection,
      rows:
        this.chats !== undefined && (own || hasMessages(app))
          ? []
          : records(deed, texts).slice(0, given.most),
      texts,
      most: given.most,
      fields: given.shown.map((one) => ({
        name: one.label,
        value: approved?.find(({ name }) => name === one.label)?.value ?? one.text,
      })),
    };
  }

  /** What a step with messages gives. Undefined: it is another app. */
  private talked(
    { app, deed, connection, texts, most }: ReturnType<MockBusiness['read']>,
    runId: string,
  ): Row[] | undefined {
    if (this.chats === undefined || !(isOwnApp(app) || hasMessages(app)))
      return undefined;
    const rows = this.chats.act(app, deed, connection.name, texts, runId);
    return deed.list === undefined ? rows : rows.slice(0, most);
  }

  /** What an exact approval shows (`plan` in `business_step.rs`). */
  plan(
    config: NodeConfig,
    vars: Vars,
  ): Pick<
    PlannedAction,
    'does' | 'target' | 'place' | 'account' | 'fields' | 'editable' | 'content' | 'limits'
  > {
    const action = config.appAction;
    if (action === undefined) throw new Error('Choose an app and what to do in it.');
    const read = this.read(action, vars);
    const { app, deed, connection } = read;
    const limits = [deed.careful, deed.note].filter((text) => text !== undefined);
    if (this.chats !== undefined && (isOwnApp(app) || hasMessages(app))) {
      const goes = this.chats.goes(app, deed, connection.name, read.texts);
      // The number of the conversation says nothing to a person, and the words
      // about the AI stand in the message.
      const hidden = isOwnApp(app)
        ? deed.fields
            .filter(({ name }) => name === 'conversation' || name === 'notice')
            .map(({ label }) => label)
        : [];
      const label = deed.fields.find(({ name }) => name === 'text')?.label;
      const fields = read.fields
        .filter(({ name }) => !hidden.includes(name))
        .map((one) =>
          one.name === label && deed.id === 'answer'
            ? {
                ...one,
                value:
                  this.chats?.wording(goes.id, one.value, read.texts.notice ?? '') ??
                  one.value,
              }
            : one,
        );
      return {
        does: goes.does,
        target: goes.name === '' ? goes.service : `${goes.service}, ${goes.name}`,
        place: [app.id, deed.id, connection.name, goes.id || goes.name, ''].join('|'),
        account: accountOf(goes.account),
        content: '',
        fields,
        editable: fields.length > 0,
        ...(limits.length > 0 && { limits }),
      };
    }
    const { fields } = read;
    return {
      does: appActionTitle(action),
      target: targetOf(app, connection),
      place: [app.id, deed.id, connection.name, connection.company?.id ?? '', ''].join(
        '|',
      ),
      account: `the connection “${connection.name}”`,
      content: '',
      fields,
      editable: fields.length > 0,
      ...(limits.length > 0 && { limits }),
    };
  }

  /** What a step gives and changes. */
  run(
    action: AppAction,
    vars: Vars,
    approved?: readonly ExactField[],
    runId = '',
  ): AppWork {
    const read = this.read(action, vars, approved);
    const { app, deed, connection, fields } = read;
    if (this.chats !== undefined && (isOwnApp(app) || hasMessages(app))) {
      const goes =
        deed.reads === true
          ? null
          : this.chats.goes(app, deed, connection.name, read.texts);
      if (deed.id === 'answer' && approved === undefined && goes !== null)
        read.texts.text = this.chats.wording(
          goes.id,
          read.texts.text ?? '',
          read.texts.notice ?? '',
        );
      const rows = this.talked(read, runId) ?? [];
      return {
        output: outputOf(deed, rows),
        about: appAbout(action, namedValues(action, deed, rows)),
        line:
          goes === null || deed.id === 'hand-over'
            ? null
            : {
                target: `${goes.service}, ${goes.name}`,
                account: accountOf(goes.account),
                content: read.texts.text ?? read.texts.template ?? '',
                externalId: textOf(rows[0]?.id),
              },
      };
    }
    const { rows } = read;
    if (deed.file !== undefined)
      throw new Error('The preview cannot save files of an app on this computer.');
    const changes = deed.reads !== true;
    return {
      output: outputOf(deed, rows),
      about: appAbout(
        action,
        namedValues(action, deed, rows),
        connection.company?.name ?? null,
      ),
      line: changes
        ? {
            target: targetOf(app, connection),
            account: `the connection “${connection.name}”`,
            content: fields.map(({ name, value }) => `${name}: ${value}`).join('\n'),
            externalId: textOf(rows[0]?.id),
          }
        : null,
    };
  }
}

const targetOf = (app: BusinessApp, connection: AppConnection): string =>
  connection.company === undefined ? app.name : `${app.name}, ${connection.company.name}`;
