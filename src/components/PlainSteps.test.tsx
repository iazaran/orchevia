import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';
import { __setMockBackendForTests } from '../lib/backend';
import {
  createEmptyWorkflow,
  type NodeConfig,
  type NodeKind,
  type WorkflowNode,
} from '../lib/workflow';
import { useAppStore } from '../store';
import { ConfirmHost } from './ConfirmDialog';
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

/** The editor of one step after a web step, and what it stores. */
function open(kind: keyof typeof EDITORS, config: NodeConfig = {}): { now: NodeConfig } {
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
      <Host />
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
  await user.selectOptions(screen.getByLabelText('Which list'), 'Write or paste it here');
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

it('sends a message to one service, or leads to where one is added', async () => {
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
  await user.click(
    await screen.findByRole('button', { name: 'Add a service in Automations' }),
  );
  expect(useAppStore.getState().view).toBe('automations');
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
