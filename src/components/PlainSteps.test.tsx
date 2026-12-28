import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import german from '../languages/de.json';
import french from '../languages/fr.json';
import { __setMockBackendForTests } from '../lib/backend';
import { setWordsForTests } from '../lib/language';
import {
  createEmptyWorkflow,
  type NodeConfig,
  type NodeKind,
  type WorkflowDefaults,
  type WorkflowNode,
} from '../lib/workflow';
import { useAppStore } from '../store';
import { expectNoAxeViolations } from '../test/axe';
import { ConfirmHost } from './ConfirmDialog';
import { createDefaultProfile } from '../lib/agents';
import { KeysView } from './KeysView';
import {
  ListStepEditor,
  MessageStepEditor,
  WaitStepEditor,
  WebStepEditor,
} from './PlainStepEditors';
import { FileStepEditor } from './FileStepEditor';

const EDITORS = {
  http: WebStepEditor,
  data: ListStepEditor,
  wait: WaitStepEditor,
  message: MessageStepEditor,
  file: FileStepEditor,
};

beforeEach(() => {
  localStorage.clear();
});
afterEach(() => {
  setWordsForTests('en', null);
});

/** The editor of one step after a web step, and what it stores. */
function open(
  kind: keyof typeof EDITORS,
  config: NodeConfig = {},
  defaults?: WorkflowDefaults,
): { now: NodeConfig } {
  const stored = { now: config };
  const Editor = EDITORS[kind];
  function Host(): React.JSX.Element {
    const [value, setValue] = useState(config);
    const step = (id: string, type: NodeKind, settings: NodeConfig): WorkflowNode => ({
      id,
      type,
      label: id === 'news' ? 'Read the news' : 'This step',
      position: { x: 0, y: 0 },
      config: settings,
    });
    const node = step('step', kind, value);
    const base = createEmptyWorkflow('Morning');
    return (
      <Editor
        workflow={{
          ...base,
          id: `wf-${kind}`,
          ...(defaults !== undefined && { defaults }),
          nodes: [step('news', 'http', { http: { url: 'https://a.example' } }), node],
        }}
        node={node}
        onChange={(next) => {
          stored.now = next;
          setValue(next);
        }}
      />
    );
  }
  render(
    <>
      <main>
        <Host />
      </main>
      <ConfirmHost />
    </>,
  );
  return stored;
}

it('reads a page with only an address, and shows what later steps get', async () => {
  __setMockBackendForTests();
  const user = userEvent.setup();
  const stored = open('http', { http: { url: '' } });
  expect(screen.getByRole('button', { name: 'Try it now' })).toBeDisabled();
  await user.type(screen.getByLabelText('Web address'), 'news.example.com/today');
  await user.tab();
  expect(stored.now.http).toEqual({ url: 'https://news.example.com/today' });
  await user.selectOptions(
    screen.getByLabelText('What to keep'),
    'The newest entries, as a list',
  );
  await user.click(screen.getByRole('button', { name: 'Try it now' }));
  expect(await screen.findByText(/Three small changes that save time/)).toBeVisible();
  // The usual settings are not stored.
  await user.selectOptions(screen.getByLabelText('What to keep'), 'The text to read');
  expect(stored.now.http).toEqual({ url: 'https://news.example.com/today' });
});

it('asks before it sends something for real', async () => {
  const backend = __setMockBackendForTests();
  const send = vi.spyOn(backend, 'tryWebRequest');
  const user = userEvent.setup();
  const stored = open('http', { http: { url: 'https://api.example.com/tasks' } });
  await user.click(screen.getByRole('radio', { name: 'Send' }));
  expect(stored.now.http?.method).toBe('post');
  await user.click(screen.getByRole('button', { name: 'Try it now' }));
  const dialog = await screen.findByRole('alertdialog');
  expect(dialog).toHaveTextContent('api.example.com');
  await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
  expect(send).not.toHaveBeenCalled();
  await user.click(screen.getByRole('radio', { name: 'Read' }));
  expect(stored.now.http).toEqual({ url: 'https://api.example.com/tasks' });
});

it('saves a key from the step, for the site of the step only', async () => {
  const backend = __setMockBackendForTests();
  const user = userEvent.setup();
  const stored = open('http', {
    http: {
      url: 'https://api.example.com/tasks',
      auth: { type: 'bearer', key: '' },
    },
  });
  await user.click(screen.getByRole('button', { name: 'Add a key' }));
  const form = screen.getByRole('dialog', { name: 'Add a key' });
  expect(within(form).getByLabelText('Name')).toHaveValue('example');
  expect(within(form).getByLabelText('Where it may go')).toHaveValue('api.example.com');
  await user.type(within(form).getByLabelText('Key'), 'secret-value-0123456789');
  await user.click(within(form).getByRole('button', { name: 'Save key' }));
  await waitFor(() => {
    expect(stored.now.http?.auth).toEqual({ type: 'bearer', key: 'example' });
  });
  const [key] = await backend.listKeys();
  expect(key).toMatchObject({ hosts: ['api.example.com'], ending: '6789' });
  expect(JSON.stringify(stored.now)).not.toContain('secret-value');
});

it('offers to allow the site when a key may not go there yet', async () => {
  const backend = __setMockBackendForTests();
  await backend.saveKey('shop', 'x'.repeat(20), ['shop.example.com']);
  const user = userEvent.setup();
  open('http', {
    http: { url: 'https://api.example.com/x', auth: { type: 'bearer', key: 'shop' } },
  });
  await user.click(await screen.findByRole('button', { name: 'Allow api.example.com' }));
  await waitFor(() => {
    expect(screen.queryByText(/may not go to/)).toBeNull();
  });
  expect((await backend.listKeys())[0]?.hosts).toEqual([
    'shop.example.com',
    'api.example.com',
  ]);
});

it('works on a list with a preview and no technical words to type', async () => {
  __setMockBackendForTests();
  const user = userEvent.setup();
  const stored = open('data', { data: { source: '', changes: [] } });
  await user.selectOptions(
    screen.getByLabelText('Which list or text'),
    'Write or paste it here',
  );
  await user.click(screen.getByLabelText('The list'));
  await user.paste('title,price\nTea,3\nCake,12\nJam,7');
  expect(screen.getByLabelText('How to read it')).toHaveValue('csv');
  await user.selectOptions(
    screen.getByLabelText('Add a change'),
    'Keep only items that match',
  );
  await user.type(screen.getByLabelText('Field'), 'price');
  await user.selectOptions(screen.getByLabelText('Test'), 'is more than');
  await user.type(screen.getByLabelText('Compare with'), '5');
  expect(screen.getByText(/3 in, 2 out/)).toBeVisible();
  await user.selectOptions(
    screen.getByLabelText('Add a change'),
    'Write a text for each item',
  );
  await user.click(screen.getByRole('button', { name: 'title' }));
  expect(stored.now.data?.changes[1]).toEqual({
    op: 'text',
    template: '{{item.title}}',
  });
  await user.click(
    screen.getByRole('button', { name: 'Remove: Write a text for each item' }),
  );
  await user.selectOptions(
    screen.getByLabelText('How to write the result'),
    'As a table to read',
  );
  expect(screen.getByText(/\| Cake \| 12 \|/)).toBeVisible();
});

it('shows a list in the language of the results, not in the one of the app', async () => {
  __setMockBackendForTests();
  setWordsForTests('fr', french);
  const says = german['Nothing fits.'];
  expect(says).not.toBe(french['Nothing fits.']);
  open(
    'data',
    {
      data: {
        source: 'n\nx\nz',
        read: 'csv',
        changes: [
          {
            op: 'match',
            with: 'n,i\nx,1',
            read: 'csv',
            pairs: [{ own: 'n', other: 'n' }],
          },
          { op: 'keep', field: 'why', test: 'is', value: 'Nothing fits.' },
        ],
      },
    },
    { language: 'de' },
  );
  // Until its words are here, it says so.
  const all =
    french[
      'The words of Orchevia are in English here. A run writes them in {0}. Nothing is saved here.'
    ];
  const later = all.slice(0, all.indexOf('{0}')).replace(/\s+/g, ' ').trim();
  expect(screen.getByText(new RegExp(later))).toBeVisible();
  expect(await screen.findByText(new RegExp(says))).toBeVisible();
  expect(screen.queryByText(new RegExp(later))).toBeNull();
});

it('counts days, works out a sum and compares with another list', async () => {
  __setMockBackendForTests();
  const user = userEvent.setup();
  const stored = open('data', {
    data: { source: 'item,price,quantity\nTea,"2,50",4\nCake,3,2', changes: [] },
  });
  const add = (label: string): Promise<void> =>
    user.selectOptions(screen.getByLabelText('Add a change'), label);
  await add('Work out a number');
  await user.type(screen.getByLabelText('First number'), 'price');
  await user.type(screen.getByLabelText('Second number'), 'quantity');
  await user.clear(screen.getByLabelText('Name of the new field'));
  await user.type(screen.getByLabelText('Name of the new field'), 'sum');
  await user.selectOptions(screen.getByLabelText('How many decimals'), '2 decimals');
  expect(stored.now.data?.changes[0]).toEqual({
    op: 'calc',
    left: 'price',
    how: 'times',
    right: 'quantity',
    to: 'sum',
    places: 2,
  });
  await add('Count the days to a date');
  await user.type(screen.getByLabelText('Field with the date'), 'due');
  await user.selectOptions(screen.getByLabelText('Which days to count'), 'since');
  expect(stored.now.data?.changes[1]).toMatchObject({ op: 'days', since: true });
  await add('Find the matching entry of another list');
  await user.selectOptions(
    screen.getByLabelText('The other list'),
    '{{node.news.output}}',
  );
  await user.type(screen.getByLabelText('Own field 1'), 'item');
  await user.type(screen.getByLabelText('Field 1 of the other list'), 'name');
  await user.click(screen.getByRole('button', { name: 'Compare one more field' }));
  await user.selectOptions(screen.getByLabelText('How field 2 has to fit'), 'amount');
  expect(stored.now.data?.changes[2]).toEqual({
    op: 'match',
    with: '{{node.news.output}}',
    pairs: [
      { own: 'item', other: 'name' },
      { own: '', other: '', how: 'amount' },
    ],
  });
  await expectNoAxeViolations(document.body);
});

it('starts again with items it has already seen', async () => {
  const backend = __setMockBackendForTests();
  vi.spyOn(backend, 'seenItems').mockResolvedValue(12);
  const forget = vi.spyOn(backend, 'forgetItems').mockResolvedValue(12);
  const user = userEvent.setup();
  open('data', { data: { source: 'a', changes: [{ op: 'new' }] } });
  expect(await screen.findByText(/It has seen 12 items/)).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Start again' }));
  await user.click(
    within(await screen.findByRole('alertdialog')).getByRole('button', {
      name: 'Start again',
    }),
  );
  expect(forget).toHaveBeenCalledWith('wf-data', 'step');
  expect(await screen.findByText(/It has seen nothing yet/)).toBeVisible();
});

it('waits for a time in the unit a person thinks in', async () => {
  const user = userEvent.setup();
  const stored = open('wait', { waitSecs: 7200 });
  expect(screen.getByLabelText('How long')).toHaveValue(2);
  expect(screen.getByLabelText('How long: unit')).toHaveValue('hours');
  await user.selectOptions(screen.getByLabelText('How long: unit'), 'minutes');
  expect(stored.now.waitSecs).toBe(120);
});

it('sends a message to one service, and adds one in place', async () => {
  const backend = __setMockBackendForTests();
  const user = userEvent.setup();
  const stored = open('message', { message: '' });
  await user.selectOptions(
    screen.getByLabelText('Insert a result or input…'),
    'Result: Read the news',
  );
  expect(stored.now.message).toBe('{{node.news.output}}');
  await user.selectOptions(
    screen.getByLabelText('Send it to'),
    'Only my Inbox in Orchevia',
  );
  expect(stored.now.sendTo).toBe('inbox');
  await user.selectOptions(
    screen.getByLabelText('Send it to'),
    'My Inbox and every service I turned on',
  );
  expect(stored.now).toEqual({ message: '{{node.news.output}}' });
  const { view } = useAppStore.getState();
  await user.click(await screen.findByRole('button', { name: 'Add a service' }));
  expect(
    await screen.findByRole('dialog', { name: 'Add a service for alerts' }),
  ).toBeVisible();
  expect(useAppStore.getState().view).toBe(view);
  await user.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(screen.getByRole('button', { name: 'Add a service' })).toHaveFocus();
  expect(stored.now.sendTo).toBeUndefined();
  expect(await backend.listAlertChannels()).toEqual([]);
});

it('explains keys in Settings, says who uses one and warns before deleting', async () => {
  const backend = __setMockBackendForTests();
  await backend.saveKey('weather', 'y'.repeat(20), ['api.example.com']);
  const wf = createEmptyWorkflow('Forecast');
  wf.nodes.push({
    id: 'read',
    type: 'http',
    position: { x: 0, y: 0 },
    config: {
      http: {
        url: 'https://api.example.com',
        auth: { type: 'query', key: 'weather', name: 'appid' },
      },
    },
  });
  useAppStore.setState({
    workflows: [
      { id: wf.id, name: wf.name, definition: wf, createdAt: '', updatedAt: '' },
    ],
  });
  const user = userEvent.setup();
  render(
    <>
      <KeysView />
      <ConfirmHost />
    </>,
  );
  expect(screen.getByText(/A key is like a password/)).toBeVisible();
  expect(await screen.findByText('Used by Forecast')).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Delete weather' }));
  const dialog = await screen.findByRole('alertdialog');
  expect(dialog).toHaveTextContent('Forecast');
  await user.click(within(dialog).getByRole('button', { name: 'Delete' }));
  expect(await screen.findByText(/No keys yet/)).toBeVisible();
});

it('names the AI that uses a key, before somebody deletes the key', async () => {
  const backend = __setMockBackendForTests();
  await backend.saveKey('my-ai', 'secret-value', ['ai.example.com']);
  const profile = createDefaultProfile('direct');
  useAppStore.setState({
    profiles: [
      { ...profile, name: 'Helper', connection: { service: 'other', key: 'my-ai' } },
    ],
  });
  render(<KeysView />);
  expect(await screen.findByText('Used by Helper (AI)')).toBeVisible();
});

it('saves a result as a file in the folder of the workflow, or in another one', async () => {
  __setMockBackendForTests();
  const user = userEvent.setup();
  const stored = open('file', {
    file: { action: 'save', path: 'Result {{run.date}}.md', text: '' },
  });
  expect(
    await screen.findByText(/For example: Result \d{4}-\d\d-\d\d\.md/),
  ).toBeVisible();
  await user.selectOptions(
    screen.getByLabelText('Insert a result or input…'),
    'Result: Read the news',
  );
  // A folder can be typed with every sign of it, also the one between folders.
  await user.type(screen.getByLabelText('Folder'), '~/Notes/');
  expect(screen.getByLabelText('Folder')).toHaveValue('~/Notes/');
  await user.type(screen.getByLabelText('Folder'), 'News');
  const name = screen.getByLabelText('Name of the file');
  expect(name).toHaveValue('Result {{run.date}}.md');
  await user.selectOptions(
    screen.getByLabelText('Put a date, result or input in the name…'),
    'Result: Read the news',
  );
  expect(stored.now.file).toEqual({
    action: 'save',
    path: '~/Notes/News/Result {{run.date}} {{node.news.output}}.md',
    text: '{{node.news.output}}',
  });
  // A name leads to no other folder.
  await user.clear(name);
  await user.type(name, 'a/b.csv');
  expect(name).toHaveValue('a-b.csv');
  expect(screen.getByText(/Ask the AI step before for JSON/)).toBeVisible();
  await user.selectOptions(
    screen.getByLabelText('If there is a file with this name'),
    'Save over it',
  );
  expect(stored.now.file?.replace).toBe(true);
  // Only a new file can be saved over an old one.
  await user.selectOptions(
    screen.getByLabelText('What to do'),
    'Add to a file or a table',
  );
  expect(stored.now.file).toEqual({
    action: 'add',
    path: '~/Notes/News/a-b.csv',
    text: '{{node.news.output}}',
  });
  await user.selectOptions(screen.getByLabelText('What to do'), 'Read a file');
  expect(screen.getByLabelText('The file')).toHaveValue('~/Notes/News/a-b.csv');
  expect(screen.queryByLabelText('What to add')).toBeNull();
});

it('sets up a table of records, and shows how a text would be read', async () => {
  __setMockBackendForTests();
  const user = userEvent.setup();
  const stored = open('file', {
    file: { action: 'add', path: 'Invoices.csv', text: '{{node.news.output}}' },
  });
  await user.selectOptions(
    screen.getByLabelText('What to do'),
    'Keep records in a table',
  );
  await user.selectOptions(
    screen.getByLabelText('Start with the fields for'),
    'Invoices',
  );
  expect(stored.now.file?.records?.fields.map(({ name }) => name)).toEqual([
    'Source',
    'Supplier',
    'Number',
    'Date',
    'Amount',
    'Currency',
    'Due',
  ]);
  expect(screen.queryByLabelText('Start with the fields for')).toBeNull();
  // What tells records apart is always needed.
  const number = within(screen.getByRole('group', { name: 'Number' }));
  expect(number.getByLabelText('Every entry must have it')).toBeDisabled();
  await user.click(screen.getByRole('button', { name: 'Remove: Due' }));
  const amount = within(screen.getByRole('group', { name: 'Amount' }));
  await user.click(amount.getByText('Ask me when it is unusual'));
  await user.type(amount.getByLabelText('More than'), '1000');
  expect(stored.now.file?.records?.fields[4]).toEqual({
    name: 'Amount',
    type: 'amount',
    required: true,
    max: '1000',
  });

  // `1,250` can be two amounts, until somebody says how the source writes it.
  const sample = screen.getByLabelText('Try it with a text');
  await user.clear(sample);
  await user.click(sample);
  await user.paste(
    '[{"supplier": "Blue Harbor", "number": "INV-7", "date": "2026-12-10", "amount": "EUR 1,250"}]',
  );
  const list = (): HTMLElement =>
    within(sample.closest('.field') as HTMLElement).getByRole('list');
  expect(list()).toHaveTextContent('Not clear');
  await user.selectOptions(
    screen.getByLabelText('How the entries write numbers'),
    '1.250,50 with a comma before the cents',
  );
  expect(list()).toHaveTextContent('New');
  expect(list()).toHaveTextContent('EUR');
  await user.selectOptions(
    screen.getByLabelText('How the entries write numbers'),
    '1,250.50 with a point before the cents',
  );
  expect(list()).toHaveTextContent('Unusual');
  expect(list()).toHaveTextContent('more than 1000, the limit that you set');
  await expectNoAxeViolations();

  // The other actions do not keep the fields.
  await user.selectOptions(
    screen.getByLabelText('What to do'),
    'Add to a file or a table',
  );
  expect(stored.now.file).toEqual({
    action: 'add',
    path: 'Invoices.csv',
    text: '{{node.news.output}}',
  });
  // Many controls and one look at all of them.
}, 30_000);
