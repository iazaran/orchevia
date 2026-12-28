import { describe, expect, it } from 'vitest';
import type { AppConnection } from './business-apps';
import { appsOfDraft, draftConnection, withConnections } from './draft-connections';
import { createEmptyWorkflow, type Workflow, type WorkflowNode } from './workflow';

const connection = (app: string, name: string): AppConnection => ({
  app,
  name,
  settings: {},
  personal: false,
  allowed: [],
});
const step = (id: string, app: string, action: string, account = ''): WorkflowNode => ({
  id,
  type: 'http',
  position: { x: 0, y: 0 },
  config: { appAction: { app, action, account, fields: {} } },
});
const draft = (...nodes: WorkflowNode[]): Workflow => ({
  ...createEmptyWorkflow('Orders'),
  nodes,
});
const accounts = (workflow: Workflow): (string | undefined)[] =>
  workflow.nodes.map((node) => node.config.appAction?.account);

describe('the connections of a draft', () => {
  const orders = step('orders', 'odoo', 'list-orders');
  const invoice = step('invoice', 'odoo', 'create-invoice-draft');
  const task = step('task', 'todo', 'add-task');
  const all = draft(orders, invoice, task);

  it('ask once for all steps of an app', () => {
    const apps = appsOfDraft(all, null);
    expect(apps.map(({ app, steps }) => [app.id, steps.length])).toEqual([
      ['odoo', 2],
      ['todo', 1],
    ]);
    expect(apps[0]?.deeds.map(({ id }) => id)).toEqual([
      'list-orders',
      'create-invoice-draft',
    ]);
  });

  it('are filled in only when there is exactly one', () => {
    const shop = connection('odoo', 'Shop');
    const none = new Map<string, string>();
    expect(accounts(withConnections(all, null, [shop], none))).toEqual([
      'Shop',
      'Shop',
      '',
    ]);
    const two = [shop, connection('odoo', 'Studio')];
    expect(accounts(withConnections(all, null, two, none))).toEqual(['', '', '']);
    const chosen = new Map([['odoo', 'Studio']]);
    expect(accounts(withConnections(all, null, two, chosen))).toEqual([
      'Studio',
      'Studio',
      '',
    ]);
    // “Later” is a choice too.
    const [odoo] = appsOfDraft(all, null);
    if (odoo === undefined) throw new Error('No app.');
    expect(draftConnection(odoo.app, [shop], new Map([['odoo', '']]))).toBe('');
    expect(accounts(all)).toEqual(['', '', '']);
  });

  it('leave the steps alone that were there before', () => {
    const base = draft(step('orders', 'odoo', 'list-orders', 'Old shop'));
    const refined = draft(step('orders', 'odoo', 'list-orders', 'Old shop'), invoice);
    const shop = connection('odoo', 'Shop');
    expect(appsOfDraft(refined, base)[0]?.steps.map(({ id }) => id)).toEqual(['invoice']);
    expect(accounts(withConnections(refined, base, [shop], new Map()))).toEqual([
      'Old shop',
      'Shop',
    ]);
  });
});
