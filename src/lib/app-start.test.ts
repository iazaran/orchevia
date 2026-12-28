import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useAppStore } from '../store';
import * as backends from './backend';
import { APP_CHOICES, findAppChoices } from './app-choices';
import { startWithAction, workflowWithAction } from './app-start';
import { setLanguage } from './language';

beforeEach(() => {
  localStorage.clear();
  backends.__setMockBackendForTests();
  useAppStore.setState({ workflows: [], view: 'home', uiNotices: [] });
});
afterEach(() => {
  vi.restoreAllMocks();
});

const first = (words: string): (typeof APP_CHOICES)[number] => {
  const [choice] = findAppChoices(words).choices;
  if (choice === undefined) throw new Error(words);
  return choice;
};

it('makes a workflow of four steps in one line for each action', async () => {
  for (const choice of APP_CHOICES) {
    const { workflow, stepId } = workflowWithAction(choice, []);
    const at = (id: string | undefined): (typeof workflow.nodes)[number] | undefined =>
      workflow.nodes.find((node) => node.id === id);
    const line = [workflow.nodes.find(({ type }) => type === 'start')];
    for (let last = line[0]; last !== undefined;) {
      const out = workflow.edges.filter(({ source }) => source === last?.id);
      expect(out.length).toBeLessThan(2);
      last = at(out[0]?.target);
      if (last !== undefined) line.push(last);
    }
    expect(line.map((node) => node?.type)).toEqual(['start', 'http', 'message', 'end']);
    expect(line[1]).toMatchObject({
      id: stepId,
      label: choice.title,
      config: { appAction: { app: choice.app.id, action: choice.deed.id } },
    });
    // Only the person sees the result, until they choose somebody else.
    expect(line[2]?.config).toEqual({
      message: `{{node.${stepId}.text}}`,
      sendTo: 'inbox',
    });
    // It needs no AI and nothing in it is wrong, except what the person fills in.
    expect(workflow.nodes.some(({ type }) => type === 'agent')).toBe(false);
    for (const issue of await backends.getBackend().validateWorkflow(workflow))
      expect(issue, choice.title).toMatchObject({ nodeId: stepId });
  }
});

it('writes the names in the language of the person', async () => {
  await setLanguage('de');
  try {
    const { workflow, stepId } = workflowWithAction(first('unbezahlte Rechnungen'), []);
    expect(workflow.name).not.toMatch(/unpaid/);
    expect(workflow.nodes.find(({ id }) => id === stepId)?.label).toBe(workflow.name);
  } finally {
    await setLanguage('en');
  }
});

it('gives the second workflow a name of its own', async () => {
  const choice = first('List unpaid invoices in Odoo');
  await startWithAction(choice);
  await startWithAction(choice);
  const names = (await backends.getBackend().listWorkflows()).map(({ name }) => name);
  expect(names).toEqual(
    expect.arrayContaining([
      'List unpaid invoices in Odoo',
      'List unpaid invoices in Odoo (2)',
    ]),
  );
});

it('says so when the workflow cannot be saved, and stays where it was', async () => {
  vi.spyOn(backends.getBackend(), 'saveWorkflow').mockRejectedValue(
    new Error('The disk is full.'),
  );
  await startWithAction(first('List unpaid invoices in Odoo'));
  expect(useAppStore.getState().view).toBe('home');
  expect(JSON.stringify(useAppStore.getState().uiNotices)).toContain('The disk is full.');
});

it('makes nothing for a browser that may not change workflows', async () => {
  vi.spyOn(backends, 'mayEdit').mockReturnValue(false);
  const save = vi.spyOn(backends.getBackend(), 'saveWorkflow');
  await startWithAction(first('List unpaid invoices in Odoo'));
  expect(save).not.toHaveBeenCalled();
});
