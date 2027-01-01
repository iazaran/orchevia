import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as backendModule from '../lib/backend';
import { BUSINESS_APPS } from '../lib/business-apps';
import { matchesTemplateSearch } from '../lib/template-domains';
import { builtinTemplates } from '../lib/templates';
import { useAppStore } from '../store';
import { expectNoAxeViolations } from '../test/axe';
import { TemplatesView } from './TemplatesView';

let backend: ReturnType<typeof backendModule.__setMockBackendForTests>;
let user: UserEvent;

beforeEach(() => {
  localStorage.clear();
  backend = backendModule.__setMockBackendForTests();
  user = userEvent.setup();
  useAppStore.setState({
    view: 'templates',
    builtinTemplates: builtinTemplates(),
    userTemplates: [],
    templateDomain: 'all',
    templateQuery: '',
    templateSetup: null,
    uiNotices: [],
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const connect = async (name: string): Promise<void> => {
  await backend.saveAppConnection({
    app: 'pennylane',
    name,
    settings: {},
    key: 'made-up-key',
  });
};

/** The setup of the template, as another page opens it. */
async function setUp(): Promise<HTMLElement> {
  render(<TemplatesView />);
  act(() => useAppStore.getState().openTemplateSetup('payment-reminders'));
  return screen.findByRole('dialog', {
    name: 'Use template Reminders for Unpaid Invoices',
  });
}
/** The question for the table, with what it is about. */
const ASKED = /^Your invoices(?!”)/;
const source = (window: HTMLElement): HTMLElement =>
  within(window).getByLabelText('Where are your invoices?');
const create = (window: HTMLElement): HTMLElement =>
  within(window).getByRole('button', { name: 'Create and set the start' });

it('starts with a table file, as before', async () => {
  const window = await setUp();
  expect(source(window)).toHaveDisplayValue('A table file');
  expect(within(window).getByText(ASKED)).toBeInTheDocument();
  expect(within(window).getByText(/made-up examples/)).toBeInTheDocument();
  await user.click(create(window));
  await waitFor(async () => {
    const all = await backend.listWorkflows();
    const made = all.find((one) => one.name === 'Reminders for Unpaid Invoices');
    expect(made?.definition.nodes[1]?.type).toBe('file');
    expect(made?.definition.inputs?.[0]?.name).toBe('table');
  });
});

it('offers each app that can list unpaid invoices, and finds the template by its name', () => {
  const template = builtinTemplates().find(({ id }) => id === 'payment-reminders');
  if (template === undefined) throw new Error('fixture');
  const apps = BUSINESS_APPS.filter(({ actions }) =>
    actions.some(({ id }) => id === 'list-unpaid-invoices'),
  );
  expect(template.sources?.map(({ app }) => app)).toEqual(apps.map(({ id }) => id));
  expect(apps).toHaveLength(8);
  for (const { name } of apps) expect(matchesTemplateSearch(template, name)).toBe(true);
  expect(matchesTemplateSearch(template, 'Stripe')).toBe(false);
});

it('offers to connect the app when there is no connection', async () => {
  const window = await setUp();
  await user.selectOptions(source(window), 'Pennylane');
  expect(
    await within(window).findByRole('button', { name: 'Connect Pennylane' }),
  ).toBeInTheDocument();
  // The table is no question any more, and its examples are gone.
  expect(within(window).queryByText(ASKED)).toBeNull();
  expect(within(window).queryByText(/made-up examples/)).toBeNull();
  await user.click(create(window));
  expect(within(window).getByRole('alert')).toHaveTextContent(
    'Choose a connection first.',
  );
  expect(within(window).getByLabelText('Connection to Pennylane')).toHaveFocus();
  expect(await backend.listWorkflows()).toHaveLength(1);
  await expectNoAxeViolations(window);
  await user.selectOptions(source(window), 'A table file');
  expect(within(window).queryByRole('alert')).toBeNull();
});

it('lets the person choose one of several connections', async () => {
  await connect('Bakery');
  await connect('Workshop');
  const window = await setUp();
  await user.selectOptions(source(window), 'Pennylane');
  const connection = await within(window).findByLabelText('Connection to Pennylane');
  // Nobody guesses which one is meant.
  expect(connection).toHaveValue('');
  await user.click(create(window));
  expect(connection).toHaveFocus();
  await user.selectOptions(connection, 'Workshop');
  await user.click(create(window));
  await waitFor(async () => {
    const all = await backend.listWorkflows();
    const made = all.find((one) => one.name === 'Reminders for Unpaid Invoices');
    expect(made?.definition.nodes[1]?.config.appAction).toMatchObject({
      app: 'pennylane',
      action: 'list-unpaid-invoices',
      account: 'Workshop',
    });
    expect(made?.definition.inputs?.map(({ name }) => name)).toEqual([
      'days',
      'greeting',
      'words',
      'sign',
    ]);
    expect(made?.definition.nodes.some(({ type }) => type === 'agent')).toBe(false);
    // The examples have a table, so this workflow gets none.
    expect(await backend.listExamples(made?.id ?? '')).toEqual([]);
  });
});

it('says on a paired phone that apps are connected on the computer', async () => {
  const window = await setUp();
  vi.spyOn(backendModule, 'pairedBrowser').mockReturnValue(
    {} as ReturnType<typeof backendModule.pairedBrowser>,
  );
  await user.selectOptions(source(window), 'Pennylane');
  expect(
    await within(window).findByText(/Connect apps in the desktop app/),
  ).toBeInTheDocument();
  expect(within(window).queryByRole('button', { name: 'Connect Pennylane' })).toBeNull();
});

it('offers no app when the paired computer knows none for it', async () => {
  // An older Orchevia lists its templates without them.
  useAppStore.setState({
    builtinTemplates: builtinTemplates().map(({ sources: _none, ...rest }) => rest),
  });
  const window = await setUp();
  expect(within(window).queryByLabelText('Where are your invoices?')).toBeNull();
  expect(create(window)).toBeEnabled();
});
