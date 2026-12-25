/**
 * The settings of a **Web page or service**, **Work on a list** or **Read or
 * save a file** step in a file: refuses what the core refuses, and adds the
 * parts a file may leave out. Mirrors how serde reads `WebRequest`,
 * `DataChange` and `FileWork`.
 */

import { NEVER, VERDICTS } from './claims';
import { SOURCE_FROM } from './fact-check';
import { FILE_ACTIONS } from './file-step';
import { INVOICE_FORMS, INVOICE_RULES } from './invoice-step';
import { SHAPES, WRITINGS } from './pick';
import { FIELD_TYPES } from './records';

type Fields = Record<string, unknown>;

const isFields = (value: unknown): value is Fields =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

function fields(value: unknown, name: string): Fields {
  if (!isFields(value)) throw new Error(`Invalid ${name}: expected an object.`);
  return value;
}

function text(of: Fields, name: string, missing?: string): void {
  if (of[name] === undefined && missing !== undefined) of[name] = missing;
  if (typeof of[name] !== 'string')
    throw new Error(`Invalid ${name}: expected a string.`);
}

function choice(
  of: Fields,
  name: string,
  all: readonly string[],
  required = false,
): void {
  if (of[name] === undefined && !required) return;
  if (!all.includes(of[name] as string))
    throw new Error(`Invalid ${name}: expected one of ${all.join(', ')}.`);
}

function list(of: Fields, name: string, required = false): Fields[] {
  if (of[name] === undefined && !required) return [];
  const items = of[name];
  if (!Array.isArray(items)) throw new Error(`Invalid ${name}: expected a list.`);
  return items.map((item) => fields(item, name));
}

function pairs(of: Fields, name: string, required = false): void {
  for (const pair of list(of, name, required)) {
    text(pair, 'name');
    text(pair, 'value', '');
  }
}

function httpShape(http: Fields): void {
  text(http, 'url', '');
  choice(http, 'method', ['get', 'post', 'put', 'patch', 'delete']);
  choice(http, 'keep', ['text', 'links', 'entries', 'raw']);
  pairs(http, 'query');
  pairs(http, 'headers');
  for (const name of ['body', 'auth', 'invoice'])
    if (http[name] === null) Reflect.deleteProperty(http, name);
  if (http.invoice !== undefined) text(http, 'invoice');
  if (http.body !== undefined) {
    const body = fields(http.body, 'body');
    choice(body, 'type', ['json', 'form', 'text'], true);
    if (body.type === 'form') pairs(body, 'fields', true);
    else text(body, 'text');
  }
  if (http.auth !== undefined) {
    const auth = fields(http.auth, 'auth');
    choice(auth, 'type', ['bearer', 'header', 'query', 'basic'], true);
    text(auth, 'key');
    if (auth.type === 'header' || auth.type === 'query') text(auth, 'name');
    if (auth.type === 'basic') text(auth, 'user');
  }
}

function flag(of: Fields, name: string): void {
  if (of[name] !== undefined && typeof of[name] !== 'boolean')
    throw new Error(`Invalid ${name}: expected a boolean.`);
}

function texts(of: Fields, name: string, all?: readonly string[]): void {
  const items = of[name];
  if (items === undefined) return;
  if (!Array.isArray(items)) throw new Error(`Invalid ${name}: expected a list.`);
  for (const item of items as unknown[]) {
    if (typeof item !== 'string')
      throw new Error(`Invalid ${name}: expected a list of texts.`);
    if (all !== undefined && !all.includes(item))
      throw new Error(`Invalid ${name}: expected one of ${all.join(', ')}.`);
  }
}

function checkShape(check: Fields): void {
  if (check.about !== undefined) text(check, 'about');
  if (check.sources === undefined) check.sources = [];
  for (const source of list(check, 'sources', true)) {
    text(source, 'name', '');
    choice(source, 'from', SOURCE_FROM);
    if (source.text !== undefined) text(source, 'text');
    if (source.at !== undefined) text(source, 'at');
    flag(source, 'theirs');
  }
  for (const rule of list(check, 'rules')) {
    text(rule, 'says');
    choice(rule, 'never', NEVER, true);
    texts(rule, 'words');
    flag(rule, 'exceptConfirmed');
    if (rule.source === null) delete rule.source;
    if (rule.source !== undefined) text(rule, 'source');
  }
  texts(check, 'pass', VERDICTS);
}

const PLACES = ['after', 'part', 'between', 'word', 'line', 'field', 'all'] as const;
const READ_AS = ['auto', 'json', 'csv', 'lines', 'text'] as const;

function wholeNumber(of: Fields, name: string): void {
  const value = of[name];
  if (value === null) Reflect.deleteProperty(of, name);
  else if (
    value !== undefined &&
    (typeof value !== 'number' || !Number.isInteger(value) || value < 0)
  )
    throw new Error(`Invalid ${name}: expected an unsigned integer.`);
}

function pickShape(picks: Fields): void {
  if (picks.values === undefined) picks.values = [];
  for (const pick of list(picks, 'values', true)) {
    text(pick, 'name', '');
    if (pick.from === undefined) pick.from = { place: 'after', text: '' };
    const from = fields(pick.from, 'from');
    choice(from, 'place', PLACES, true);
    choice(pick, 'shape', SHAPES);
    choice(pick, 'write', WRITINGS);
    texts(pick, 'known');
    flag(pick, 'optional');
    flag(pick, 'expected');
    if (pick.lead !== undefined) text(pick, 'lead');
  }
  choice(picks, 'decimals', ['unknown', 'comma', 'point']);
  choice(picks, 'dates', ['unknown', 'dayFirst', 'monthFirst']);
  if (picks.usual === null) delete picks.usual;
  texts(picks, 'usual');
  flag(picks, 'strict');
}

function dataShape(data: Fields): void {
  text(data, 'source', '');
  choice(data, 'read', READ_AS);
  choice(data, 'write', ['auto', 'csv', 'table', 'lines']);
  if (data.changes === undefined) data.changes = [];
  for (const change of list(data, 'changes', true)) {
    switch (change.op) {
      case 'take':
        text(change, 'path');
        break;
      case 'keep':
        text(change, 'field', '');
        text(change, 'value', '');
        if (change.exact !== undefined && typeof change.exact !== 'boolean')
          throw new Error('Invalid exact: expected a boolean.');
        choice(
          change,
          'test',
          [
            'is',
            'isNot',
            'contains',
            'notContains',
            'greater',
            'less',
            'atLeast',
            'atMost',
            'empty',
            'notEmpty',
          ],
          true,
        );
        break;
      case 'fields':
        for (const field of list(change, 'fields', true)) {
          text(field, 'from');
          text(field, 'to', '');
        }
        break;
      case 'sort':
        text(change, 'field', '');
        if (change.descending !== undefined && typeof change.descending !== 'boolean')
          throw new Error('Invalid descending: expected a boolean.');
        break;
      case 'first': {
        const count = change.count;
        if (typeof count !== 'number' || !Number.isInteger(count) || count < 0)
          throw new Error('Invalid count: expected an unsigned integer.');
        break;
      }
      case 'unique':
      case 'new':
        text(change, 'field', '');
        break;
      case 'total':
        choice(change, 'what', ['count', 'sum', 'average', 'smallest', 'largest'], true);
        text(change, 'field', '');
        text(change, 'by', '');
        wholeNumber(change, 'places');
        break;
      case 'days':
        text(change, 'field');
        text(change, 'to');
        flag(change, 'since');
        break;
      case 'calc':
        for (const name of ['to', 'left', 'right']) text(change, name);
        choice(change, 'how', ['plus', 'minus', 'times'], true);
        wholeNumber(change, 'places');
        break;
      case 'match':
        text(change, 'with');
        choice(change, 'read', READ_AS);
        for (const pair of list(change, 'pairs', true)) {
          text(pair, 'own');
          text(pair, 'other');
          choice(pair, 'how', ['same', 'amount', 'inside', 'has']);
        }
        for (const field of list(change, 'take')) {
          text(field, 'from');
          if (field.to !== undefined) text(field, 'to');
        }
        break;
      case 'pick':
        pickShape(change);
        break;
      case 'text':
        text(change, 'template');
        if (change.empty !== undefined) text(change, 'empty');
        break;
      case 'check':
        checkShape(change);
        break;
      default:
        throw new Error('Unknown change of a list.');
    }
  }
}

/** Serde takes `null` for a part that may be left out. */
function yesOrNo(of: Fields, name: string): void {
  if (of[name] !== undefined && typeof of[name] !== 'boolean')
    throw new Error(`Invalid ${name}: expected a boolean.`);
}

function recordShape(records: Fields): void {
  if (records.fields === undefined) records.fields = [];
  for (const field of list(records, 'fields', true)) {
    text(field, 'name', '');
    if (field.type === undefined) field.type = 'text';
    choice(field, 'type', FIELD_TYPES, true);
    for (const name of ['required', 'key']) yesOrNo(field, name);
    for (const name of ['min', 'max'])
      if (field[name] === null) Reflect.deleteProperty(field, name);
      else if (field[name] !== undefined) text(field, name);
  }
  choice(records, 'decimals', ['unknown', 'comma', 'point']);
  choice(records, 'dates', ['unknown', 'dayFirst', 'monthFirst']);
  yesOrNo(records, 'ask');
}

function invoiceShape(invoice: Fields): void {
  choice(invoice, 'rules', INVOICE_RULES);
  choice(invoice, 'form', INVOICE_FORMS);
  if (invoice.earlier !== undefined) text(invoice, 'earlier');
  if (invoice.own === undefined) return;
  const own = fields(invoice.own, 'own');
  for (const name of Object.keys(own)) text(own, name);
}

function fileShape(file: Fields): void {
  choice(file, 'action', FILE_ACTIONS);
  file.action ??= 'read';
  text(file, 'path', '');
  if (file.text === null) delete file.text;
  if (file.text !== undefined) text(file, 'text');
  yesOrNo(file, 'replace');
  if (file.records === null) delete file.records;
  if (file.records !== undefined) recordShape(fields(file.records, 'records'));
  if (file.invoice === null) delete file.invoice;
  if (file.invoice !== undefined) invoiceShape(fields(file.invoice, 'invoice'));
}

function draftShape(draft: Fields): void {
  text(draft, 'account', '');
  text(draft, 'replyTo', '');
  if (draft.all !== undefined && typeof draft.all !== 'boolean')
    throw new Error('Invalid all: expected a boolean.');
}

function websiteShape(website: Fields): void {
  text(website, 'exportId', '');
  text(website, 'name', '');
  if (website.shape === null) delete website.shape;
  if (website.shape !== undefined) choice(website, 'shape', ['csv', 'json']);
}

function appActionShape(action: Fields): void {
  for (const name of ['app', 'action', 'account']) text(action, name, '');
  if (action.fields === undefined) action.fields = {};
  const all = fields(action.fields, 'fields');
  for (const name of Object.keys(all)) text(all, name);
}

/** Check and complete `http`, `website`, `appAction`, `data`, `file` and
 * `draft` of a step's settings, in place. */
export function plainStepShape(config: Fields): void {
  for (const name of ['http', 'website', 'appAction', 'data', 'file', 'draft'])
    if (config[name] === null) Reflect.deleteProperty(config, name);
  if (config.http !== undefined) httpShape(fields(config.http, 'http'));
  if (config.website !== undefined) websiteShape(fields(config.website, 'website'));
  if (config.appAction !== undefined)
    appActionShape(fields(config.appAction, 'appAction'));
  if (config.data !== undefined) dataShape(fields(config.data, 'data'));
  if (config.file !== undefined) fileShape(fields(config.file, 'file'));
  if (config.draft !== undefined) draftShape(fields(config.draft, 'draft'));
}

/** The same for every step of a file. */
export function plainStepShapes(nodes: readonly unknown[]): void {
  for (const node of nodes)
    if (isFields(node) && isFields(node.config)) plainStepShape(node.config);
}
