import { queries, render, screen, waitFor, within } from '@testing-library/react';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { __setMockBackendForTests, type Backend } from '../lib/backend';
import type { Watcher } from '../lib/scheduler';
import { createEmptyWorkflow, type StoredWorkflow, type Workflow } from '../lib/workflow';
import { useAppStore } from '../store';
import { AutomationsView } from './AutomationsView';

let backend: Backend;
let user: UserEvent;

const dialog = (): ReturnType<typeof within<typeof queries>> =>
  within(screen.getByRole('dialog', { name: 'Automation editor' }));

/** A workflow with one AI step. */
async function addWorkflow(name: string, prompt = 'Sum it up.'): Promise<StoredWorkflow> {
  const workflow = createEmptyWorkflow(name);
  const start = workflow.nodes.find((node) => node.type === 'start');
  workflow.nodes.push({
    id: 'sum',
    type: 'agent',
    label: 'Sum up',
    position: { x: 0, y: 0 },
    config: { prompt },
  });
  workflow.edges.push({ id: 'e', source: start?.id ?? '', target: 'sum' });
  return backend.saveWorkflow(workflow);
}

async function open(
  workflows: StoredWorkflow[],
  watchers: Watcher[] = [],
): Promise<void> {
  useAppStore.setState({ workflows, schedules: [], watchers, notifications: [] });
  render(<AutomationsView />);
  const name = watchers.length === 0 ? '+ New automation' : 'Edit';
  await user.click(screen.getAllByRole('button', { name })[0]!);
}

const save = async (): Promise<Watcher | undefined> => {
  const button = dialog().getByRole('button', { name: 'Save automation' });
  await waitFor(() => expect(button).toBeEnabled());
  await user.click(button);
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  return (await backend.listWatchers())[0];
};

beforeEach(() => {
  localStorage.clear();
  backend = __setMockBackendForTests();
  user = userEvent.setup();
});

describe('starting when something happens', () => {
  it('asks what happens first, then only what that needs', async () => {
    await open([await addWorkflow('Digest', '{{input.entryTitle}}')]);
    expect(
      dialog().getByRole('heading', { name: 'What should start the workflow?' }),
    ).toBeInTheDocument();
    await user.click(dialog().getByRole('button', { name: /A site has something new/ }));
    expect(dialog().queryByLabelText('Folder to watch')).toBeNull();
    const address = dialog().getByLabelText('Address of the site or channel');
    await user.type(address, 'blog.example.com');
    await user.type(dialog().getByLabelText(/^Only with one/), 'three');
    // Typed without https://, as people do.
    expect(address).toHaveValue('https://blog.example.com');
    await user.click(dialog().getByRole('button', { name: 'Try it now' }));
    expect(
      await dialog().findByText(/Found 3 entries, 1 with your words/),
    ).toBeInTheDocument();
    expect(dialog().getByText('Sample entry three')).toBeInTheDocument();
    // An answer to another question is gone.
    await user.type(dialog().getByLabelText(/^Only with one/), '!');
    expect(dialog().queryByText('Sample entry three')).toBeNull();
    await user.click(dialog().getByRole('checkbox', { name: /newest one/ }));
    expect(await save()).toMatchObject({
      kind: 'newEntry',
      name: 'New on a site',
      address: 'https://blog.example.com',
      words: 'three!',
      startWithNewest: true,
      repoDir: '',
      enabled: true,
      checkIntervalSecs: 900,
    });
    expect(await screen.findByText('A site has something new')).toBeInTheDocument();
    expect(screen.getByText('15 minutes')).toBeInTheDocument();
  });

  it('finds the mail server of an address', async () => {
    await open([await addWorkflow('Bills', '{{input.mailText}}')]);
    await user.click(dialog().getByRole('button', { name: /A mail arrives/ }));
    await user.type(dialog().getByLabelText('Your email address'), 'ana@gmail.com');
    expect(dialog().getByText(/Gmail \(imap\.gmail\.com\)/)).toBeInTheDocument();
    expect(dialog().getByText(/2-Step Verification/)).toBeInTheDocument();
    expect(dialog().queryByLabelText('Server for incoming mail')).toBeNull();
    await user.click(dialog().getByRole('button', { name: 'Add a password' }));
    const adding = within(screen.getByRole('dialog', { name: 'Add a password' }));
    expect(adding.getByLabelText('Where it may go')).toHaveValue('imap.gmail.com');
    await user.type(adding.getByLabelText('Password'), 'abcd efgh ijkl mnop');
    await user.click(adding.getByRole('button', { name: 'Save password' }));
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Add a password' })).toBeNull(),
    );
    await user.click(dialog().getByRole('button', { name: 'Try it now' }));
    expect(await dialog().findByText(/does not sign in/)).toBeInTheDocument();
    expect(await save()).toMatchObject({
      kind: 'newMail',
      mailbox: { host: 'imap.gmail.com', user: 'ana@gmail.com', key: 'mail' },
      checkIntervalSecs: 300,
    });
    expect(await screen.findByText('ana@gmail.com')).toBeInTheDocument();
  });

  it('asks for the server of an own domain, and says who cannot be read', async () => {
    await open([await addWorkflow('Bills', '{{input.mailText}}')]);
    await user.click(dialog().getByRole('button', { name: /A mail arrives/ }));
    const address = dialog().getByLabelText('Your email address');
    await user.type(address, 'me@hotel.example');
    await user.type(dialog().getByLabelText('Server for incoming mail'), 'mail.hotel');
    await user.clear(address);
    await user.type(address, 'me@outlook.com');
    // What the person wrote about the server stays.
    expect(dialog().getByLabelText('Server for incoming mail')).toHaveValue('mail.hotel');
    expect(dialog().getByText(/no longer let programs sign in/)).toBeInTheDocument();
    expect(dialog().queryByLabelText('Password for programs')).toBeNull();
    const button = dialog().getByRole('button', { name: 'Save automation' });
    await waitFor(() => expect(button).toBeEnabled());
    await user.click(button);
    expect(await dialog().findByRole('alert')).toHaveTextContent(/Outlook/);
  });

  it('gives what arrives to a workflow that does not read it', async () => {
    await open([await addWorkflow('Digest')]);
    await user.click(dialog().getByRole('button', { name: /A page changes/ }));
    expect(dialog().getByText(/every run would do the same/)).toBeInTheDocument();
    await user.click(
      dialog().getByRole('button', { name: 'Give it to the step “Sum up”' }),
    );
    expect(await dialog().findByText(/Added to the end of the task/)).toBeInTheDocument();
    const [stored] = await backend.listWorkflows();
    const step = stored?.definition.nodes.find((node) => node.id === 'sum');
    expect(step?.config.prompt).toBe(
      'Sum it up.\n\nPage: {{input.pageUrl}}\nNew text: {{input.pageChanges}}',
    );
    expect(stored?.definition.inputs?.map((input) => input.name)).toEqual([
      'pageUrl',
      'pageChanges',
    ]);
  });

  it('lets the steps of a workflow without an AI pick what arrives', async () => {
    const made = await addWorkflow('Table');
    const plain: Workflow = {
      ...made.definition,
      nodes: made.definition.nodes.map((node) =>
        node.id === 'sum'
          ? {
              ...node,
              type: 'http',
              config: { file: { action: 'record', path: 'a.csv' } },
            }
          : node,
      ),
    };
    await open([await backend.saveWorkflow(plain)]);
    await user.click(dialog().getByRole('button', { name: /A page changes/ }));
    await user.click(dialog().getByRole('button', { name: 'Let its steps use it' }));
    expect(
      await dialog().findByText(/Open the workflow, choose the step/),
    ).toHaveTextContent(/pick it under “Insert a result or input”: Page, New text\./);
    const [stored] = await backend.listWorkflows();
    expect(stored?.definition.inputs?.map(({ name }) => name)).toEqual([
      'pageUrl',
      'pageChanges',
    ]);
  });

  it('says so when the workflow learned to read it on another device', async () => {
    const made = await addWorkflow('Digest');
    await open([made]);
    await user.click(dialog().getByRole('button', { name: /A page changes/ }));
    const other = {
      ...made.definition,
      nodes: made.definition.nodes.map((node) =>
        node.id === 'sum'
          ? { ...node, config: { ...node.config, prompt: 'Read {{input.pageChanges}}' } }
          : node,
      ),
      inputs: [{ name: 'pageChanges', label: 'New text', required: true }],
    };
    await backend.saveWorkflow(other);
    await user.click(
      dialog().getByRole('button', { name: 'Give it to the step “Sum up”' }),
    );
    expect(await dialog().findByText(/nothing was added here/)).toBeVisible();
    expect(dialog().queryByText(/Added to the end/)).toBeNull();
    expect((await backend.getWorkflow(made.id))?.definition).toEqual(other);
  });

  it('never changes another step than the one that the button names', async () => {
    const made = await addWorkflow('Digest');
    await open([made]);
    await user.click(dialog().getByRole('button', { name: /A page changes/ }));
    // Another device put another AI step in its place.
    const other = {
      ...made.definition,
      nodes: made.definition.nodes.map((node) =>
        node.id === 'sum' ? { ...node, id: 'new', label: 'Translate' } : node,
      ),
      edges: made.definition.edges.map((edge) => ({
        ...edge,
        source: edge.source === 'sum' ? 'new' : edge.source,
        target: edge.target === 'sum' ? 'new' : edge.target,
      })),
    };
    await backend.saveWorkflow(other);
    await user.click(
      dialog().getByRole('button', { name: 'Give it to the step “Sum up”' }),
    );
    expect(await dialog().findByText(/This step was changed elsewhere/)).toBeVisible();
    expect((await backend.getWorkflow(made.id))?.definition).toEqual(other);
    expect(
      await dialog().findByRole('button', { name: 'Give it to the step “Translate”' }),
    ).toBeVisible();
  });

  it('continues after another workflow, but never after itself', async () => {
    const [first, second] = [await addWorkflow('First'), await addWorkflow('Second')];
    await open([first, second]);
    await user.click(dialog().getByRole('button', { name: /Another workflow is done/ }));
    // With two workflows, the person says which one starts.
    expect(dialog().getByLabelText('Workflow to run')).toHaveValue('');
    await user.selectOptions(dialog().getByLabelText('Workflow to run'), 'First');
    const which = dialog().getByLabelText('Which workflow?');
    expect(within(which).queryByRole('option', { name: 'First' })).toBeNull();
    await user.selectOptions(which, 'Second');
    await user.selectOptions(dialog().getByLabelText('Workflow to run'), 'Second');
    expect(which).toHaveValue('');
    await user.selectOptions(which, 'First');
    expect(await save()).toMatchObject({
      kind: 'workflowFinished',
      workflowId: second.id,
      afterWorkflow: first.id,
      checkIntervalSecs: 60,
    });
    expect(await screen.findByText('After')).toBeInTheDocument();
  });

  it('sets up a folder in plain words and shows it on the card', async () => {
    await open([await addWorkflow('Sort files', '{{input.filePaths}}')]);
    await user.click(dialog().getByRole('button', { name: /A file arrives/ }));
    expect(dialog().getByLabelText('Name')).toHaveValue('New files');
    await user.clear(dialog().getByLabelText('Name'));
    await user.type(dialog().getByLabelText('Name'), 'Downloads');
    expect(dialog().getByLabelText('Look every')).toHaveDisplayValue('1 minute');
    expect(dialog().getByText(/only records what is already there/)).toBeInTheDocument();
    await user.type(dialog().getByLabelText('File names (optional)'), 'docs/*.pdf');
    await user.click(dialog().getByRole('button', { name: 'Save automation' }));
    expect(dialog().getByText(/A folder to watch is required/)).toBeInTheDocument();
    await user.type(dialog().getByLabelText('Folder to watch'), '/home/ana/Downloads');
    expect(dialog().getByText(/without folders/)).toBeInTheDocument();
    await user.clear(dialog().getByLabelText('File names (optional)'));
    await user.type(dialog().getByLabelText('File names (optional)'), '*.pdf');
    expect(await save()).toMatchObject({
      kind: 'folderChanged',
      pattern: '*.pdf',
      checkIntervalSecs: 60,
    });
    expect(await screen.findByText('/home/ana/Downloads')).toBeInTheDocument();
    expect(screen.getByText('*.pdf')).toBeInTheDocument();
  });

  it('changes what starts an existing watcher and keeps its name', async () => {
    const stored = await addWorkflow('Triage');
    const watcher = await backend.saveWatcher({
      id: 'files',
      name: 'Files',
      workflowId: stored.id,
      enabled: false,
      repoDir: '/in',
      kind: 'folderChanged',
      checkIntervalSecs: 30,
    });
    await open([stored], [watcher]);
    await user.click(dialog().getByRole('button', { name: 'Change' }));
    await user.click(dialog().getByRole('button', { name: /opens an issue/ }));
    expect(dialog().getByLabelText('Name')).toHaveValue('Files');
    expect(dialog().getByLabelText('Label (optional)')).toBeInTheDocument();
    expect(dialog().getByLabelText('Look every')).toHaveDisplayValue('15 minutes');
    await user.click(dialog().getByRole('button', { name: 'Change' }));
    await user.click(dialog().getByRole('button', { name: /Checks fail/ }));
    await user.type(dialog().getByLabelText('Branch (optional)'), 'main');
    // A folder with files is not a repository.
    const folder = dialog().getByLabelText('Folder of the repository');
    expect(folder).toHaveValue('');
    await user.type(folder, '/repo');
    expect(await save()).toMatchObject({
      kind: 'checksFailed',
      branch: 'main',
      repoDir: '/repo',
    });
    expect(await screen.findByText('main')).toBeInTheDocument();
  });

  it('moves a new workflow to the folder that its first start gets', async () => {
    const made = await addWorkflow('Bills', '{{input.filePath}}');
    const workflow = await backend.saveWorkflow({
      ...made.definition,
      defaults: { repoDir: '/first', branch: 'main' },
    });
    const begin = (repoDir: string): void =>
      useAppStore.setState({
        workflows: [workflow],
        schedules: [],
        watchers: [],
        notifications: [],
        pendingAutomation: {
          kind: 'watcher',
          workflowId: workflow.id,
          preset: { kind: 'folderChanged', repoDir },
        },
      });
    const folders = async (): Promise<unknown[]> => [
      (await backend.listWatchers()).map(({ repoDir }) => repoDir),
      (await backend.getWorkflow(workflow.id))?.definition.defaults,
    ];
    begin('/first');
    const { unmount } = render(<AutomationsView />);
    expect(dialog().getByText('The workflow works in this folder too.')).toBeVisible();
    const folder = dialog().getByLabelText('Folder to watch');
    await user.clear(folder);
    await user.type(folder, '/second');
    await save();
    expect(await folders()).toEqual([
      ['/second'],
      { repoDir: '/second', branch: 'main' },
    ]);
    unmount();
    // A folder of its own stays its own.
    begin('/elsewhere');
    render(<AutomationsView />);
    expect(dialog().queryByText('The workflow works in this folder too.')).toBeNull();
    await user.click(dialog().getByRole('button', { name: 'Cancel' }));
  });

  it('keeps what another device changed, and the folder when no watcher comes', async () => {
    const made = await addWorkflow('Bills', '{{input.filePath}}');
    const workflow = await backend.saveWorkflow({
      ...made.definition,
      defaults: { repoDir: '/first', branch: 'main' },
    });
    useAppStore.setState({
      workflows: [workflow],
      schedules: [],
      watchers: [],
      notifications: [],
      pendingAutomation: {
        kind: 'watcher',
        workflowId: workflow.id,
        preset: { kind: 'folderChanged', repoDir: '/first' },
      },
    });
    render(<AutomationsView />);
    const folder = dialog().getByLabelText('Folder to watch');
    await user.clear(folder);
    await user.type(folder, '/second');
    const other = { ...workflow.definition, description: 'Changed on the phone' };
    await backend.saveWorkflow(other);
    const refused = vi
      .spyOn(backend, 'saveWatcher')
      .mockRejectedValueOnce(new Error('The disk is full.'));
    await waitFor(() =>
      expect(dialog().getByRole('button', { name: 'Save automation' })).toBeEnabled(),
    );
    await user.click(dialog().getByRole('button', { name: 'Save automation' }));
    expect(await dialog().findByText('The disk is full.')).toBeVisible();
    const now = async (): Promise<unknown> =>
      (await backend.getWorkflow(workflow.id))?.definition;
    expect(await now()).toEqual(other);
    refused.mockRestore();
    await save();
    expect(await now()).toEqual({
      ...other,
      defaults: { repoDir: '/second', branch: 'main' },
    });
  });

  it.each(['/second', '/first'])(
    'says so when another device gave the workflow another folder than %s',
    async (chosen) => {
      const made = await addWorkflow('Bills', '{{input.filePath}}');
      const workflow = await backend.saveWorkflow({
        ...made.definition,
        defaults: { repoDir: '/first', branch: 'main' },
      });
      useAppStore.setState({
        workflows: [workflow],
        schedules: [],
        watchers: [],
        notifications: [],
        pendingAutomation: {
          kind: 'watcher',
          workflowId: workflow.id,
          preset: { kind: 'folderChanged', repoDir: '/first' },
        },
      });
      render(<AutomationsView />);
      const folder = dialog().getByLabelText('Folder to watch');
      await user.clear(folder);
      await user.type(folder, chosen);
      const defaults = { repoDir: '/third', branch: 'main' };
      await backend.saveWorkflow({ ...workflow.definition, defaults });
      const button = dialog().getByRole('button', { name: 'Save automation' });
      await waitFor(() => expect(button).toBeEnabled());
      await user.click(button);
      expect(
        await dialog().findByText(/The workflow now works in \/third\./),
      ).toBeVisible();
      expect((await backend.getWorkflow(workflow.id))?.definition.defaults).toEqual(
        defaults,
      );
      expect(await backend.listWatchers()).toHaveLength(0);
      // Whoever has read it can keep two folders.
      expect(await save()).toMatchObject({ repoDir: chosen });
    },
  );

  it('never saves the files of mails where a repository was', async () => {
    const stored = await addWorkflow('Triage', '{{input.mailText}}');
    const watcher = await backend.saveWatcher({
      id: 'issues',
      name: 'Issues',
      workflowId: stored.id,
      enabled: false,
      repoDir: '/repo',
      kind: 'newIssue',
      checkIntervalSecs: 900,
    });
    await open([stored], [watcher]);
    await user.click(dialog().getByRole('button', { name: 'Change' }));
    await user.click(dialog().getByRole('button', { name: /A mail arrives/ }));
    expect(dialog().getByLabelText('Save attached files in (optional)')).toHaveValue('');
    // A server of one's own can have user names without an address.
    await user.type(dialog().getByLabelText('Your email address'), 'alice');
    await user.click(dialog().getByRole('button', { name: 'Use another server' }));
    expect(dialog().getByLabelText('Server for incoming mail')).toBeInTheDocument();
  });

  it('offers to start with the newest one only before the first check', async () => {
    const stored = await addWorkflow('Digest', '{{input.entryTitle}}');
    const watcher = await backend.saveWatcher({
      id: 'blog',
      name: 'Blog',
      workflowId: stored.id,
      enabled: true,
      repoDir: '',
      kind: 'newEntry',
      address: 'https://blog.example.com',
      checkIntervalSecs: 900,
      lastCheckedAt: '2026-10-05T13:21:24Z',
    });
    await open([stored], [{ ...watcher, lastCheckedAt: '2026-10-05T13:21:24Z' }]);
    const offer = /Also start once now/;
    expect(dialog().queryByLabelText(offer)).toBeNull();
    // Another site is looked at for the first time.
    await user.type(dialog().getByLabelText('Address of the site or channel'), '/new');
    expect(dialog().getByLabelText(offer)).toBeInTheDocument();
  });

  it('refuses a path with a space at its end, also while it is switched off', async () => {
    const stored = await addWorkflow('Digest', '{{input.filePath}} {{input.list}}');
    const workflow = await backend.saveWorkflow(
      { ...stored.definition, inputs: [{ name: 'list', kind: 'file' }] },
      stored.updatedAt,
    );
    await open([workflow]);
    await user.click(dialog().getByRole('button', { name: /A file arrives/ }));
    await user.type(dialog().getByLabelText('Folder to watch'), '/home/ana/Downloads');
    await user.type(dialog().getByLabelText('list'), "'/home/ana/list.txt '");
    const enabled = dialog().queryByRole('checkbox', { name: /starts by itself/ });
    if (enabled) await user.click(enabled);
    const button = dialog().getByRole('button', { name: 'Save automation' });
    await waitFor(() => expect(button).toBeEnabled());
    await user.click(button);
    expect(await dialog().findByRole('alert')).toHaveTextContent(
      'The name “list.txt ” begins or ends with a space.',
    );
    expect(await backend.listWatchers()).toEqual([]);
  });

  it('shows a problem of saving in the form', async () => {
    await open([await addWorkflow('Digest', '{{input.entryTitle}}')]);
    backend.saveWatcher = () => Promise.reject(new Error('The disk is full.'));
    await user.click(dialog().getByRole('button', { name: /A site has something new/ }));
    await user.type(
      dialog().getByLabelText('Address of the site or channel'),
      'blog.example.com',
    );
    const button = dialog().getByRole('button', { name: 'Save automation' });
    await waitFor(() => expect(button).toBeEnabled());
    await user.click(button);
    expect(await dialog().findByRole('alert')).toHaveTextContent('The disk is full.');
    expect(button).toBeEnabled();
  });
});
