/**
 * Ready actions for business apps (v1.2.0): “Create a draft invoice in Odoo”
 * in place of an address and a body. What an app can do is data, which Rust
 * turns into requests; the interface needs only its names, fields and helps.
 * Mirrors `crates/core/src/business.rs` and its `connections.rs`.
 */
import { referencedVariables } from './agents';
import catalog from './business-apps.json';
import { appFieldProblem, MOST } from './business-fields';
import type { WorkflowNode } from './workflow';

export type AppFieldType =
  | 'text'
  | 'long'
  | 'email'
  | 'amount'
  | 'number'
  | 'percent'
  | 'whole'
  | 'date'
  | 'time'
  | 'yesNo'
  | 'choice'
  | 'country'
  | 'currency'
  | 'lines'
  | 'pairs'
  | 'file'
  | 'folder'
  | 'host'
  | 'site';

export interface AppChoice {
  value: string;
  label: string;
  /** Other ways in which a list can write it. */
  also?: string[];
}

export interface AppField {
  name: string;
  label: string;
  help?: string;
  /** Absent: a text on one line. */
  type?: AppFieldType;
  required?: boolean;
  default?: string;
  example?: string;
  /** A host has to be under this one. */
  under?: string;
  /** The app wants the number of a thing, and people know its name. */
  finds?: { with: string; ids: 'number' | 'uuid' | 'hex' | 'code' | 'long' };
  choices?: AppChoice[];
  columns?: AppField[];
}

/** Somebody used it with a real account and looked at the result there. */
export interface AppTested {
  /** The day, such as 2027-02-01. */
  on: string;
  /** The kind of account, such as “a free trial”. */
  account: string;
}

/** Something that a step can do in an app. */
export interface AppDeed {
  id: string;
  name: string;
  help: string;
  /** Other words people look for. */
  words: string;
  /** It changes nothing in the app. */
  reads?: boolean;
  /** Only for the fields of other actions. */
  hidden?: boolean;
  /** Not with a personal Microsoft account. */
  work?: boolean;
  /** What the person has to know before it is done. */
  careful?: string;
  note?: string;
  fields: AppField[];
  /** At least one of these fields is needed. */
  oneOf?: string[];
  /** Present: it gives a list. */
  list?: string;
  /** It puts a file on this computer. */
  file?: { save: string };
  results: Record<string, unknown>;
  /** What the key must be allowed to do. */
  needs: string;
  docs?: string;
  /** Present: tried with a real account, when not the whole app was. */
  tested?: AppTested;
}

export interface BusinessApp {
  id: string;
  name: string;
  about: string;
  words: string;
  docs: string;
  /** The only places its key goes to. Absent: to the address in the settings. */
  hosts?: string[];
  signIn: {
    /** `none`: it is a part of Orchevia, so there is nothing to connect. */
    kind: 'bearer' | 'header' | 'basic' | 'microsoft' | 'sage' | 'none';
    keyLabel: string;
    /** A second secret that the connection can have. */
    second?: { label: string; help: string };
    /** Where the person finds the key. */
    steps: string[];
    link?: string;
    note?: string;
    /** What Microsoft calls the permissions that a step needs. */
    scopes?: string[];
    /** The same in plain words. */
    allows?: string;
  };
  /** What a connection needs besides its key. */
  settings?: AppField[];
  /** `chat`: a service with messages. `chats`: the conversations that Orchevia
   * keeps from all of them. */
  wire?: string;
  /** Present: the key opens a company, or several with `list`. */
  who?: { list?: string };
  /** Present: all its actions were tried with a real account. */
  tested?: AppTested;
  actions: AppDeed[];
}

/** One value that an action gives to the steps after it. */
export interface AppValue {
  name: string;
  label: string;
  type?: AppFieldType;
  example: string;
}

/** What a web step does in a business app. */
export interface AppAction {
  app: string;
  action: string;
  /** The name of the connection. For Microsoft, the address of the account. */
  account: string;
  fields: Record<string, string>;
}

export interface AppCompany {
  id: string;
  name: string;
}

/** A connection as the interface knows it: never its key. */
export interface AppConnection {
  /** `microsoft` for all apps of Microsoft. */
  app: string;
  name: string;
  settings: Record<string, string>;
  company?: AppCompany;
  checkedAt?: string;
  /** What the person has to do before it works again. */
  problem?: string;
  /** The name of its key among the saved ones. */
  keyName?: string;
  /** The mailbox behind an account of Microsoft, and what it allows. */
  mailbox?: string;
  personal: boolean;
  allowed: string[];
}

export interface NewAppConnection {
  app: string;
  name: string;
  settings: Record<string, string>;
  /** Null: the key that is saved stays. */
  key: string | null;
  /** The second secret of an app that can have one. Absent: it stays. */
  second?: string;
}

/** With several companies the person still has to choose one. */
export interface SavedAppConnection {
  connection: AppConnection;
  companies: AppCompany[];
}

/** What a person sees when they try an action. */
export interface TriedAppAction {
  output: string;
  count: number;
  more: boolean;
  values: Record<string, unknown>;
}

const list = catalog as unknown as {
  checked: string;
  values: AppValue[];
  apps: BusinessApp[];
};

export const BUSINESS_APPS: readonly BusinessApp[] = list.apps;
/** The day on which the documentation of the apps was read. */
export const APPS_CHECKED = list.checked;
/** The connections of all apps of Microsoft are one kind. */
export const MICROSOFT = 'microsoft';
/** The address that Sage sends the browser back to. Mirrors `sage.rs`. */
export const SAGE_CALLBACK = 'http://localhost:47813/sage';

/** What every result has besides the values of the app. */
const COUNT: AppValue = { name: 'count', label: 'How many it found', example: '3' };
const NOTE: AppValue = {
  name: 'note',
  label: 'What is missing in the list, if something is',
  example: 'Odoo has more. These are the first 100.',
};
const TEXT: AppValue = {
  name: 'text',
  label: 'The result as a text to read',
  example: 'Name: Bakery Janssens, Email: info@example.com',
};
/** Every name that a result can have. */
export const APP_VALUES: readonly AppValue[] = [...list.values, COUNT, NOTE, TEXT];

export const businessApp = (id: string): BusinessApp | undefined =>
  BUSINESS_APPS.find((app) => app.id === id.trim());

/** Apps with the same sign-in share their connections. */
export const appFamily = (app: BusinessApp): string =>
  app.signIn.kind === 'microsoft' ? MICROSOFT : app.id;

export const isMicrosoftApp = (app: BusinessApp): boolean =>
  app.signIn.kind === 'microsoft';

/** A part of Orchevia, so there is nothing to connect. Mirrors `is_own`. */
export const isOwnApp = (app: BusinessApp): boolean => app.wire === 'chats';
/** It brings and takes messages. Mirrors `has_messages`. */
export const hasMessages = (app: BusinessApp): boolean => app.wire === 'chat';
/** The services that a message can come from. */
export const MESSAGE_APPS: readonly BusinessApp[] = BUSINESS_APPS.filter(hasMessages);

// A paired browser can update before its computer. Only that computer can
// execute a ready action, so offer section reads once it confirms support.
let taskSections = true;
let expanded = true;
let messages = true;
const addedApps = new Set([
  'github',
  'gitlab',
  'airtable',
  'clickup',
  'brevo',
  'clockify',
]);
const earlierApps = BUSINESS_APPS.filter((app) => !addedApps.has(app.id));
const addedActions = new Set(
  BUSINESS_APPS.filter((app) => addedApps.has(app.id)).flatMap((app) => app.actions),
);
export function setExpandedAppsAvailable(available: boolean): void {
  expanded = available;
}

/** A computer with 1.4 has no conversations. */
export function setMessagesAvailable(available: boolean): void {
  messages = available;
}
export const offersMessages = (): boolean => messages;
const aboutMessages = (app: BusinessApp): boolean => isOwnApp(app) || hasMessages(app);
const messageActions = new Set(
  BUSINESS_APPS.filter(aboutMessages).flatMap((app) => app.actions),
);

export const availableApps = (): readonly BusinessApp[] => {
  const apps = expanded ? BUSINESS_APPS : earlierApps;
  return messages ? apps : apps.filter((app) => !aboutMessages(app));
};

export function setTaskSectionsAvailable(available: boolean): void {
  taskSections = available;
}

export const offersDeed = (deed: AppDeed): boolean =>
  deed.hidden !== true &&
  (expanded || !addedActions.has(deed)) &&
  (messages || !messageActions.has(deed)) &&
  (taskSections || (deed.id !== 'list-sections' && deed.id !== 'list-section-tasks'));

/** What a person can choose in an app. */
export const appDeeds = (app: BusinessApp): AppDeed[] => app.actions.filter(offersDeed);

/**
 * Whether it was tried with a real account: one action, or all of an app. When
 * not, the interface says so where people choose, connect and use it.
 */
export const isTested = (app: BusinessApp, deed?: AppDeed): boolean =>
  app.tested !== undefined ||
  (deed === undefined ? appDeeds(app) : [deed]).every((one) => one.tested !== undefined);

export function knownAction(
  action: Pick<AppAction, 'app' | 'action'>,
): { app: BusinessApp; deed: AppDeed } | null {
  const app = businessApp(action.app);
  const deed =
    app === undefined
      ? undefined
      : // Already saved steps still need their labels and fields while a
        // paired browser waits for the computer's capabilities.
        app.actions.find((one) => one.hidden !== true && one.id === action.action.trim());
  return app === undefined || deed === undefined ? null : { app, deed };
}

/** It changes something in the app. Unknown actions count as changing. */
export const appActionChanges = (action: AppAction): boolean =>
  knownAction(action)?.deed.reads !== true;

/** What an action does with messages, or null. Mirrors `talk`. */
export function appActionTalk(action: AppAction): 'sends' | 'handsOver' | 'reads' | null {
  const known = knownAction(action);
  if (known === null || !aboutMessages(known.app)) return null;
  if (known.deed.reads === true) return 'reads';
  return known.deed.id === 'hand-over' ? 'handsOver' : 'sends';
}

/** It puts a file on this computer. */
export const appActionSaves = (action: AppAction): boolean =>
  knownAction(action)?.deed.file !== undefined;

/** “Create a draft invoice in Odoo” */
export function appActionTitle(action: AppAction): string {
  const known = knownAction(action);
  if (known === null) return 'An action in an app';
  return isOwnApp(known.app)
    ? known.deed.name
    : `${known.deed.name} in ${known.app.name}`;
}

/** What later steps can use by name. */
export function deedGives(deed: AppDeed): AppValue[] {
  const named = list.values.filter(
    ({ name }) =>
      Object.hasOwn(deed.results, name) || (deed.file !== undefined && name === 'file'),
  );
  return [...named, ...(deed.list === undefined ? [] : [COUNT, NOTE]), TEXT];
}

export function appActionGives(action: AppAction): AppValue[] {
  const known = knownAction(action);
  return known === null ? [] : deedGives(known.deed);
}

const textOf = (value: unknown): string =>
  typeof value === 'string' ? value : value === null ? '' : JSON.stringify(value);

/** `node.X.customer` and the others, as the next steps read them. */
export const appVars = (
  node: string,
  values: Record<string, unknown>,
): Record<string, string> =>
  Object.fromEntries(
    Object.entries(values).map(([name, value]) => [
      `node.${node}.${name}`,
      textOf(value),
    ]),
  );

/** What a step left of these values. Null: it did nothing in an app. */
export function appResult(structuredJson: string | undefined): {
  app: string;
  action: string;
  account: string;
  company: string | null;
  values: Record<string, unknown>;
} | null {
  try {
    const about = JSON.parse(structuredJson ?? '{}') as {
      app?: ReturnType<typeof appResult>;
    } | null;
    return typeof about?.app?.values === 'object' ? about.app : null;
  } catch {
    return null;
  }
}

/** Whether a step has this in its result. Mirrors `gives` in `workflow.rs`. */
export const givesAppValue = (node: WorkflowNode, name: string): boolean =>
  node.type === 'http' &&
  node.config.appAction !== undefined &&
  appActionGives(node.config.appAction).some((value) => value.name === name);

export const appActionReferences = (action: AppAction): string[] =>
  [
    ...new Set(Object.values(action.fields).flatMap((text) => referencedVariables(text))),
  ].sort();

/** A step for an action, with nothing filled in yet. */
export const newAppAction = (
  app: BusinessApp,
  deed: AppDeed,
  account = '',
): AppAction => ({
  app: app.id,
  action: deed.id,
  account,
  fields: {},
});

const MAX_FIELD = 50_000;

/**
 * Why this action cannot be saved, or what to look at. `true`: only a hint.
 * Mirrors `problems` in `business.rs`.
 */
export function appActionProblems(action: AppAction): [boolean, string][] {
  const app = businessApp(action.app);
  if (app === undefined)
    return [
      [
        false,
        'Choose an app. If this workflow comes from a newer Orchevia, update Orchevia first.',
      ],
    ];
  const deed = knownAction(action)?.deed;
  if (deed === undefined)
    return [
      [
        false,
        `Choose what to do in ${app.name}. If this workflow comes from a newer Orchevia, update Orchevia first.`,
      ],
    ];
  const out: [boolean, string][] = [];
  if (isOwnApp(app)) {
    // It has no connection: the conversation says which one it is.
  } else if (action.account.trim() === '')
    out.push([true, `Choose the connection to ${app.name} before you run this.`]);
  else if (action.account.includes('{{'))
    out.push([
      false,
      'The connection must be chosen in the step. It cannot come from another step.',
    ]);
  // Rust keeps the fields in the order of their names.
  for (const name of Object.keys(action.fields).sort()) {
    const ofList = name === MOST && deed.list !== undefined;
    if (!ofList && !deed.fields.some((field) => field.name === name))
      out.push([false, `“${deed.name}” has no field “${name}”. Remove it.`]);
    else if (Array.from(action.fields[name] ?? '').length > MAX_FIELD)
      out.push([false, `The field “${name}” is too long.`]);
  }
  const typed = (name: string): string => (action.fields[name] ?? '').trim();
  for (const field of deed.fields) {
    const text = typed(field.name) || (field.default ?? '');
    if (text === '') {
      if (field.required === true) out.push([false, `Fill in “${field.label}”.`]);
    } else if (!text.includes('{{') && !text.includes('{today}')) {
      // Values of other steps are read when the step runs.
      const problem = appFieldProblem(field, text);
      if (problem !== null) out.push([false, problem]);
    }
  }
  const oneOf = deed.oneOf ?? [];
  if (oneOf.length > 0 && oneOf.every((name) => typed(name) === ''))
    out.push([
      false,
      `Fill in at least one of these: ${oneOf
        .map((name) => deed.fields.find((field) => field.name === name))
        .filter((field) => field !== undefined)
        .map((field) => `“${field.label}”`)
        .join(', ')}.`,
    ]);
  return out;
}

// -- Connections ------------------------------------------------------------------

const same = (a: string, b: string): boolean =>
  a.trim().toLowerCase() === b.trim().toLowerCase();

export const findConnection = (
  connections: readonly AppConnection[],
  app: BusinessApp,
  name: string,
): AppConnection | undefined =>
  connections.find((one) => one.app === appFamily(app) && same(one.name, name));

/** What a Microsoft account does not allow yet. */
export const lacksPermission = (app: BusinessApp, connection: AppConnection): string[] =>
  (app.signIn.scopes ?? []).filter((scope) => !connection.allowed.includes(scope));

/** Why a step with this connection cannot start. Mirrors `missing`. */
export function connectionProblem(
  app: BusinessApp,
  name: string,
  connections: readonly AppConnection[],
): string | null {
  const found = findConnection(connections, app, name);
  if (found === undefined)
    return `The connection “${name.trim()}” to ${app.name} is not on this computer. Choose another one in the step, or connect it again.`;
  if (found.problem !== undefined && found.problem !== '')
    return `${found.name}: ${found.problem}`;
  if (lacksPermission(app, found).length > 0)
    return `${found.name} may not use ${app.name} yet. Open the step and choose “Sign in to allow it”.`;
  if (app.who?.list !== undefined && found.company === undefined)
    return `Choose the company of the connection “${found.name}” to ${app.name} in Settings under Apps.`;
  return null;
}

/** What this computer lacks for the action, before a run starts. */
export function appSetupProblem(
  action: AppAction,
  connections: readonly AppConnection[],
): string | null {
  const known = knownAction(action);
  // An unknown action is a problem of the workflow, and its check says so.
  if (known === null) return null;
  if (isOwnApp(known.app))
    return connections.some((one) => MESSAGE_APPS.some((app) => app.id === one.app))
      ? null
      : 'Connect Slack, WhatsApp, Telegram, Discord or Teams in Settings under Apps first.';
  return action.account.trim() === ''
    ? `Choose the connection to ${known.app.name} in the step.`
    : connectionProblem(known.app, action.account, connections);
}

export function connectionNameProblem(name: string): string | null {
  if (name.trim() === '') return 'Give the connection a name.';
  return Array.from(name.trim()).length > 60 || /[\p{Cc}{}]/u.test(name.trim())
    ? 'The name of a connection has up to 60 letters on one line.'
    : null;
}

/** “Bakery Janssens BV”, or the name when the app told no company. */
export const connectionLabel = (one: AppConnection): string =>
  one.company === undefined || same(one.company.name, one.name)
    ? one.name
    : `${one.name} (${one.company.name})`;
