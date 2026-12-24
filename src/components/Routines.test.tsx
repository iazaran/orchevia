import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createDefaultProfile } from '../lib/agents';
import { __setMockBackendForTests, getBackend } from '../lib/backend';
import type { Example } from '../lib/examples';
import type { MadeRoutine } from '../lib/routine';
import type { StoredWorkflow, Workflow } from '../lib/workflow';
import { useAppStore } from '../store';
import { expectNoAxeViolations } from '../test/axe';
import { ConfirmHost } from './ConfirmDialog';
import { OpenRoutine } from './OpenRoutine';
import { ShareRoutine } from './ShareRoutine';
import { WorkflowsView } from './WorkflowsView';

vi.mock('./WorkflowCanvas', () => ({ WorkflowCanvas: () => null }));
vi.mock('./NodeInspector', () => ({ NodeInspector: () => null }));

const at = { x: 0, y: 0 };
const flow = (profile: string): Workflow => ({
  schemaVersion: 6,
  id: 'greet',
  name: 'Greet guests',
  inputs: [{ name: 'guest', label: 'Guest', required: true }],
  nodes: [
    { id: 'start', type: 'start', position: at, config: {} },
    {
      id: 'think',
      type: 'agent',
      label: 'Think',
      position: at,
      config: { agentProfileId: profile, prompt: 'Greet {{input.guest}}' },
    },
    {
      id: 'tell',
      type: 'message',
      label: 'Tell',
      position: at,
      config: { message: '{{node.think.output}}', sendTo: 'inbox' },
    },
    { id: 'end', type: 'end', position: at, config: {} },
  ],
  edges: [
    { id: 'a', source: 'start', target: 'think' },
    { id: 'b', source: 'think', target: 'tell' },
    { id: 'c', source: 'tell', target: 'end' },
  ],
});

const click = (name: string | RegExp): void => {
  fireEvent.click(screen.getByRole('button', { name }));
};
const type = (name: string | RegExp, value: string): void => {
  fireEvent.change(screen.getByLabelText(name), { target: { value } });
};

let workflow: StoredWorkflow;
let example: Example;

beforeEach(async () => {
  Element.prototype.scrollIntoView = vi.fn();
  localStorage.clear();
  __setMockBackendForTests();
  const backend = getBackend();
  const profile = await backend.saveAgentProfile({
    ...createDefaultProfile('claude'),
    name: 'Own Claude of Lena',
  });
  workflow = await backend.saveWorkflow(flow(profile.id));
  const { runId } = await backend.runWorkflow('greet', {
    guest: 'Lena Peeters <lena@hotel.be>',
  });
  await vi.waitFor(
    async () => expect((await backend.getRun(runId))?.status).toBe('succeeded'),
    { timeout: 10_000 },
  );
  example = await backend.keepExample(runId);
  useAppStore.setState({
    profiles: await backend.listAgentProfiles(),
    workflows: await backend.listWorkflows(),
    activeWorkflowId: 'greet',
    selectedNodeId: null,
    overlayRunId: null,
    overlayWorkflow: null,
    pendingAutomation: null,
    view: 'workflows',
  });
});

const share = (): void => {
  render(
    <>
      <ShareRoutine workflow={workflow} onClose={vi.fn()} onOpenExamples={vi.fn()} />
      <ConfirmHost />
    </>,
  );
};

/** The file as the page makes it, from a made-up example. */
async function fileOf(change: Partial<Example> = {}): Promise<string> {
  const backend = getBackend();
  const made = await backend.makeUpExample(example.id, 'A made-up guest', [
    { kind: 'person', value: 'Lena Peeters', word: 'Noor Haddad' },
    { kind: 'mail', value: 'lena@hotel.be', word: 'noor@example.com' },
    { kind: 'person', value: 'Lena', word: 'Noor' },
  ]);
  if (Object.keys(change).length > 0) await backend.saveExample({ ...made, ...change });
  const wish = { examples: [made.id], description: '', author: '', license: '' };
  const first = await backend.makeRoutine('greet', { ...wish, decisions: [] });
  const { file } = await backend.makeRoutine('greet', {
    ...wish,
    decisions: first.finds.map(({ value }) => ({ value, keep: true })),
  });
  if (file === null) throw new Error('no file');
  return file;
}

async function openFile(file: string): Promise<HTMLElement> {
  render(
    <>
      <WorkflowsView />
      <ConfirmHost />
    </>,
  );
  click('More workflow actions');
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Import / Export' }));
  const input = document.querySelector('input[type="file"]');
  if (!(input instanceof HTMLInputElement)) {
    fireEvent.click(screen.getByRole('radio', { name: 'Import' }));
  }
  const chooser = document.querySelector('input[type="file"]') as HTMLInputElement;
  fireEvent.change(chooser, {
    target: { files: [new File([file], 'greet.orchevia.json')] },
  });
  const page = await screen.findByRole('dialog', { name: 'A workflow from a file' });
  await within(page).findByRole('region', { name: 'What it does' });
  return page;
}

describe('sharing a workflow', () => {
  it('says that a file without a made-up example shows nothing about its work', async () => {
    share();
    expect(await screen.findByText(/There is no made-up example yet/)).toBeVisible();
    // The real one is listed as one that stays.
    expect(screen.getByText(example.name)).toBeVisible();
    click('Test it and look for private details');
    expect(
      await screen.findByText(
        'Nothing was tested. The file shows what the workflow does, and not that it works.',
      ),
    ).toBeVisible();
    expect(screen.getByRole('button', { name: 'Save the file…' })).toBeEnabled();
  });

  it('makes an example up from a real one, shows the file and saves it', async () => {
    const save = vi.spyOn(getBackend(), 'saveTextAs');
    share();
    click(
      await screen
        .findByRole('button', { name: /^Make one up from/ })
        .then((b) => b.getAttribute('aria-label') ?? ''),
    );
    expect(await screen.findByDisplayValue('noor.haddad@example.com')).toBeVisible();
    // The rules missed the name, so the person adds it.
    type('Another word to change', 'Lena Peeters');
    click('Add it');
    expect(screen.getByRole('button', { name: 'Make this example' })).toBeDisabled();
    type(/Lena Peeters becomes$/, 'Noor Haddad');
    type('Another word to change', 'Own Claude of Lena');
    click('Add it');
    type(/Own Claude of Lena becomes$/, 'An AI');
    const make = screen.getByRole('button', { name: 'Make this example' });
    expect(make).toBeDisabled();
    // Nothing of the real person is left in the text that the person reads.
    const reads = screen.getByText('How it reads then').closest('details');
    expect(reads).not.toHaveTextContent('Lena');
    fireEvent.click(screen.getByLabelText(/nothing in it is about a real person/));
    fireEvent.click(make);

    const picked = await screen.findByRole('checkbox', { name: 'A made-up example' });
    expect(picked).toBeChecked();
    // A second one gets a name of its own.
    fireEvent.click(screen.getByText('Examples that stay on this computer'));
    fireEvent.click(screen.getByRole('button', { name: /^Make one up from/ }));
    expect(await screen.findByDisplayValue('A made-up example 2')).toBeVisible();
    click('Back');
    type('What it is good for', 'It greets a guest.');
    click('Test it and look for private details');
    await screen.findByRole('button', { name: /Test it again|Save the file/ });
    if (screen.queryByRole('region', { name: 'Private details in it' }) !== null) {
      expect(screen.queryByRole('button', { name: 'Save the file…' })).toBeNull();
      click('Keep those in the examples: they are made up');
      click('Test it again');
    }
    fireEvent.click(await screen.findByRole('button', { name: 'Save the file…' }));
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    const [name, text] = save.mock.calls[0] ?? [];
    expect(name).toBe('Greet guests.orchevia.json');
    for (const own of ['Lena', 'Peeters', 'hotel.be', 'Own Claude', example.id])
      expect(text).not.toContain(own);
    const { routine } = JSON.parse(text ?? '') as { routine: Record<string, unknown> };
    expect(routine).toMatchObject({
      version: 1,
      description: 'It greets a guest.',
      tests: { examples: 1, same: 1 },
    });
    // The name of the author is never filled in.
    expect(routine.author).toBeUndefined();
  });

  it('takes an example only after a question, and asks again after a change', async () => {
    share();
    fireEvent.click(await screen.findByRole('button', { name: /is made up$/ }));
    const question = await screen.findByRole('alertdialog', {
      name: 'Is everything in it made up?',
    });
    fireEvent.click(within(question).getByRole('button', { name: 'No' }));
    expect((await getBackend().listExamples('greet'))[0]?.invented).not.toBe(true);
    fireEvent.click(screen.getByRole('button', { name: /is made up$/ }));
    fireEvent.click(
      await screen.findByRole('button', { name: 'Yes, all of it is made up' }),
    );
    expect(await screen.findByRole('checkbox', { name: example.name })).toBeChecked();

    click('Test it and look for private details');
    const finds = await screen.findByRole('region', { name: 'Private details in it' });
    expect(within(finds).getAllByText(/lena@hotel\.be/).length).toBeGreaterThan(0);
    expect(screen.getByText('The file waits for your decisions.')).toBeVisible();
    fireEvent.click(within(finds).getByRole('button', { name: 'Replace all' }));
    click('Test it again');
    await screen.findByRole('button', { name: 'Save the file…' });
    // What was tested is no longer what would be saved.
    type('What it is good for', 'Something else.');
    expect(screen.queryByRole('button', { name: 'Save the file…' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Test it again' })).toBeEnabled();
  });

  it('says what to do when an answer is not the one of the workflow now', async () => {
    await fileOf();
    const changed = structuredClone(workflow.definition);
    for (const { config } of changed.nodes)
      if (config.prompt !== undefined) config.prompt += ' Be brief.';
    workflow = await getBackend().saveWorkflow(changed);
    share();
    await screen.findByRole('checkbox', { name: 'A made-up guest' });
    click('Test it and look for private details');
    const again = await screen.findByRole('button', {
      name: /^(?:Test it again|Save the file…)$/,
    });
    if (again.textContent === 'Test it again') {
      click('Keep those in the examples: they are made up');
      click('Test it again');
    }
    const part = await screen.findByRole('region', {
      name: 'The test, as somebody else sees it',
    });
    expect(part).toHaveTextContent('Not tested to the end: 1.');
    expect(part).toHaveTextContent('test the examples again first');
    expect(screen.getByRole('button', { name: 'Open the examples' })).toBeEnabled();
  });

  it('stops for a key and shows only its start', async () => {
    const token = ['ghp', '1234567890abcdefghijABCDEFGHIJ123456'].join('_');
    const other = structuredClone(workflow.definition);
    const [, , tell] = other.nodes;
    if (tell !== undefined) tell.config.message = `Use ${token}`;
    workflow = await getBackend().saveWorkflow(other);
    share();
    click(
      await screen
        .findByText('Test it and look for private details')
        .then((b) => b.textContent),
    );
    expect(
      await screen.findByText(/A password or key stands in the workflow itself/),
    ).toBeVisible();
    expect(document.body.textContent).not.toContain(token);
    expect(screen.queryByRole('button', { name: 'Save the file…' })).toBeNull();
  });

  it('is easy to read with a screen reader', async () => {
    share();
    await screen.findByText(/There is no made-up example yet/);
    await expectNoAxeViolations();
  });
});

describe('a file from somebody else', () => {
  it('only shows the file until each step is chosen', async () => {
    const file = await fileOf();
    const backend = getBackend();
    const before = (await backend.listWorkflows()).length;
    const runs = (await backend.listRuns()).length;
    const calls = (['tryRoutine', 'addRoutine', 'runWorkflow'] as const).map((name) =>
      vi.spyOn(backend, name),
    );
    const page = await openFile(file);
    const inPage = within(page);
    expect(inPage.getByRole('heading', { name: 'Greet guests' })).toBeVisible();
    expect(inPage.getByText('The example gave the expected result.')).toBeVisible();
    expect(inPage.getByText(/It is not a signature/)).toBeVisible();
    expect(inPage.getByRole('button', { name: 'Run it once…' })).toBeDisabled();
    for (const call of calls) expect(call).not.toHaveBeenCalled();

    fireEvent.click(inPage.getByRole('button', { name: 'Try it' }));
    expect(await inPage.findByText('The same result as at the author.')).toBeVisible();
    expect(await backend.listWorkflows()).toHaveLength(before);
    expect(await backend.listRuns()).toHaveLength(runs);

    fireEvent.click(inPage.getByRole('button', { name: 'Add it to my workflows' }));
    const pick = await inPage.findByLabelText(/^The AI for/);
    expect(pick).toHaveValue('');
    expect(await inPage.findByText('1 thing to fix first')).toBeVisible();
    const list = await backend.listWorkflows();
    expect(list).toHaveLength(before + 1);
    const added = list.find(({ id }) => id === useAppStore.getState().activeWorkflowId);
    expect(added?.definition.nodes.map(({ config }) => config.agentProfileId)).toEqual(
      added?.definition.nodes.map(() => undefined),
    );
    expect(await backend.listExamples(added?.id ?? '')).toHaveLength(1);

    const own = useAppStore.getState().profiles[0]?.id ?? '';
    fireEvent.change(pick, { target: { value: own } });
    await waitFor(() => expect(inPage.getByLabelText(/^The AI for/)).toHaveValue(own));
    expect(await backend.listRuns()).toHaveLength(runs);

    fireEvent.click(inPage.getByRole('button', { name: 'Repeat it at a time…' }));
    expect(useAppStore.getState().pendingAutomation).toMatchObject({
      kind: 'schedule',
      schedule: { workflowId: added?.id, trusted: false },
    });
    expect(await backend.listSchedules()).toHaveLength(0);
  });

  it('is easy to read with a screen reader', async () => {
    const stay = vi.fn();
    render(
      <OpenRoutine
        file={await fileOf()}
        added={null}
        onAdd={stay}
        onChange={stay}
        onRun={stay}
        onRepeat={stay}
        onShowNode={stay}
        onClose={stay}
      />,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Try it' }));
    await screen.findByText('The same result as at the author.');
    await expectNoAxeViolations();
    expect(stay).not.toHaveBeenCalled();
  });

  it('says it when the result here is another one', async () => {
    const value = JSON.parse(await fileOf()) as MadeRoutine['opened'] & Workflow;
    const { examples } = (value as unknown as { routine: { examples: Example[] } })
      .routine;
    for (const one of examples) {
      one.expected.text = 'Something else';
      one.expected.actions = [];
    }
    const page = await openFile(JSON.stringify(value));
    fireEvent.click(within(page).getByRole('button', { name: 'Try it' }));
    expect(
      await within(page).findByText('This is not what the author’s computer says.'),
    ).toBeVisible();
    expect(
      within(page).getByText(/0 of 1 examples gave the expected result/),
    ).toBeVisible();
  });

  it('marks what the file does not say about itself', async () => {
    const value = JSON.parse(await fileOf()) as { routine: { reach: unknown } };
    value.routine.reach = { touches: [], keys: [] };
    const page = await openFile(JSON.stringify(value));
    expect(
      within(page).getByText(/The file does not say the same about itself/),
    ).toBeVisible();
    expect(
      within(page).getAllByText(/The author’s list does not say this/),
    ).not.toHaveLength(0);
  });

  it('opens again later from the menu of the workflow', async () => {
    const stored = await getBackend().addRoutine(await fileOf());
    const workflows = await getBackend().listWorkflows();
    act(() => useAppStore.setState({ workflows, activeWorkflowId: stored.id }));
    render(<WorkflowsView />);
    await waitFor(() => {
      if (screen.queryByRole('menuitem', { name: 'What its file says' }) === null)
        click('More workflow actions');
      expect(screen.getByRole('menuitem', { name: 'What its file says' })).toBeVisible();
    });
    fireEvent.click(screen.getByRole('menuitem', { name: 'What its file says' }));
    const page = await screen.findByRole('dialog', { name: 'A workflow from a file' });
    expect(await within(page).findByText('What the file says')).toBeVisible();
    expect(within(page).getByRole('button', { name: 'Run it once…' })).toBeEnabled();
  });

  it('refuses a file that is only a part of one, with a sentence', async () => {
    await expect(getBackend().openRoutine('{"routine": {')).rejects.toThrow(
      'This is no file of Orchevia, or only a part of one.',
    );
  });
});
