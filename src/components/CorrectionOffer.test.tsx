import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';
import { createDefaultProfile } from '../lib/agents';
import { __setMockBackendForTests } from '../lib/backend';
import type { Check } from '../lib/checks';
import type { Correction } from '../lib/corrections';
import type { StoredWorkflow, Workflow, WorkflowNode } from '../lib/workflow';
import { useAppStore } from '../store';
import { ChecksEditor } from './ChecksEditor';
import { ConfirmHost } from './ConfirmDialog';
import { CorrectionOffer } from './CorrectionOffer';

let backend: ReturnType<typeof __setMockBackendForTests>;
let stored: StoredWorkflow;

const step = (
  id: string,
  type: WorkflowNode['type'],
  config: WorkflowNode['config'] = {},
): WorkflowNode => ({ id, type, label: id, position: { x: 0, y: 0 }, config });

const offered = 'Dear Lina, you get 20% off your stay.';
const correction: Correction = {
  key: '3/send',
  nodeId: 'write',
  about: 'You changed the words before they went out.',
  before: offered,
  after: 'Dear Lina, thank you for your booking.',
  note: '',
};

beforeEach(async () => {
  localStorage.clear();
  backend = __setMockBackendForTests();
  const profile = createDefaultProfile('claude');
  await backend.saveAgentProfile(profile);
  const workflow = {
    schemaVersion: 6,
    id: 'reply',
    name: 'Answer a guest',
    inputs: [
      { name: 'mail', label: 'The mail' },
      { name: 'booking', label: 'The booking' },
    ],
    nodes: [
      step('begin', 'start'),
      step('write', 'agent', {
        agentProfileId: profile.id,
        prompt: 'Answer {{input.mail}} with {{input.booking}}.',
      }),
      step('finish', 'end'),
    ],
    edges: [
      { id: 'a', source: 'begin', target: 'write' },
      { id: 'b', source: 'write', target: 'finish' },
    ],
  } as unknown as Workflow;
  stored = await backend.saveWorkflow(workflow);
  useAppStore.setState({
    workflows: [stored],
    workflowSaveStates: {},
    profiles: [profile],
    uiNotices: [],
  });
});

const offer = (all = [correction], status = 'succeeded'): void => {
  render(
    <CorrectionOffer
      run={{ id: 'run-1', workflowId: 'reply', status: status as 'succeeded' }}
      corrections={all}
    />,
  );
};
const button = (name: string | RegExp): HTMLElement =>
  screen.getByRole('button', { name });
const checks = async (): Promise<Check[] | undefined> =>
  (await backend.getWorkflow('reply'))?.definition.nodes[1]?.config.checks;

it('changes nothing with “Just this time”, and does not ask again', async () => {
  offer();
  await userEvent.click(button('Just this time'));
  expect(screen.queryByText(correction.about)).toBeNull();
  expect(await checks()).toBeUndefined();
  offer();
  expect(screen.queryByText(correction.about)).toBeNull();
});

it('makes a check of a correction, and keeps the run as an example', async () => {
  const keep = vi.spyOn(backend, 'keepExample').mockResolvedValue({} as never);
  offer();
  await userEvent.click(button('Make this a check'));
  const dialog = screen.getByRole('dialog', { name: 'Make this a check' });
  expect(
    within(dialog).getByRole('radio', {
      name: /Do not offer a discount that is not confirmed/,
    }),
  ).toBeChecked();
  expect(dialog).toHaveTextContent('It would have stopped what the AI wrote.');
  await userEvent.click(within(dialog).getByRole('button', { name: 'Save the check' }));
  await waitFor(async () =>
    expect(await checks()).toEqual([
      {
        says: 'Do not offer a discount that is not confirmed.',
        test: {
          kind: 'promise',
          never: 'discount',
          confirmedBy: ['{{input.booking}}'],
        },
      },
    ]),
  );
  await waitFor(() => expect(keep).toHaveBeenCalledWith('run-1'));
  expect(screen.queryByText(correction.about)).toBeNull();
  await waitFor(() =>
    expect(useAppStore.getState().uiNotices[0]?.content).toContain(
      'counts from the next run on',
    ),
  );
});

it('keeps no example of a run that did not succeed, and asks one by one', async () => {
  const second = { ...correction, key: '4/send', about: 'You said no to this result.' };
  offer([correction, second], 'failed');
  expect(screen.getByText('One more correction comes after this one.')).toBeVisible();
  await userEvent.click(button('Make this a check'));
  expect(screen.queryByRole('checkbox', { name: /keep this run/ })).toBeNull();
  await userEvent.click(button('Cancel'));
  await userEvent.click(button('Just this time'));
  expect(screen.getByText(second.about)).toBeVisible();
});

it('never makes more checks than a step can have', async () => {
  offer();
  await userEvent.click(button('Make this a check'));
  // Another device adds checks, and this window has not heard of it yet.
  const { definition } = stored;
  const many = Array.from({ length: 20 }, (_, index) => ({
    says: `Rule ${String(index)}`,
    test: { kind: 'told' as const },
  }));
  await backend.saveWorkflow(
    {
      ...definition,
      nodes: definition.nodes.map((node) =>
        node.id === 'write'
          ? { ...node, config: { ...node.config, checks: many } }
          : node,
      ),
    },
    stored.updatedAt,
  );
  await userEvent.click(button('Save the check'));
  expect(await screen.findByText('A step can have at most 20 checks.')).toBeVisible();
  expect(await checks()).toHaveLength(20);
});

it('shows a wrong check instead of saving it', async () => {
  offer();
  await userEvent.click(button('Make this a check'));
  await userEvent.click(screen.getByRole('radio', { name: 'Something else' }));
  await userEvent.click(button('Save the check'));
  expect(screen.getByRole('alert')).toBeVisible();
  expect(await checks()).toBeUndefined();
  await userEvent.type(
    screen.getByRole('textbox', { name: 'The rule, in your words' }),
    'Be kind.',
  );
  await userEvent.click(button('Save the check'));
  await waitFor(async () =>
    expect(await checks()).toEqual([{ says: 'Be kind.', test: { kind: 'told' } }]),
  );
});

it('never puts a check in the place of another one with the same words', async () => {
  const says = 'Do not offer a discount that is not confirmed.';
  const old: Check = { says, test: { kind: 'without', words: ['!'] } };
  const put = async (checks: Check[]): Promise<void> => {
    const now = await backend.getWorkflow('reply');
    if (now === null) throw new Error('no workflow');
    const nodes = now.definition.nodes.map((node) =>
      node.type === 'agent' ? { ...node, config: { ...node.config, checks } } : node,
    );
    stored = await backend.saveWorkflow({ ...now.definition, nodes }, now.updatedAt);
    useAppStore.setState({ workflows: [stored] });
  };
  await put([old]);
  offer();
  await userEvent.click(button('Make this a check'));
  await userEvent.click(button('Save the check'));
  expect(
    await screen.findByText(/already has another check with these words/),
  ).toBeVisible();
  expect(await checks()).toEqual([old]);
  // The words are open to change, and then both count.
  const words = screen.getByRole('textbox', { name: 'The rule, in your words' });
  await userEvent.clear(words);
  await userEvent.type(words, 'Do not promise 20% off.');
  await userEvent.click(button('Save the check'));
  await waitFor(async () => expect(await checks()).toHaveLength(2));
  const [, made] = (await checks()) ?? [];
  expect(made).toMatchObject({ says: 'Do not promise 20% off.' });
  // The same correction once more changes nothing.
  offer([{ ...correction, key: '4/send' }]);
  await put([old, { ...made!, says }].slice(1));
  await userEvent.click(button('Make this a check'));
  await userEvent.click(button('Save the check'));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(await checks()).toHaveLength(1);
});

it('tries a check on every example, and names those that it cannot try', async () => {
  const example = (at: number): never =>
    ({ id: `e${String(at)}`, name: `Guest ${String(at)}`, enabled: true }) as never;
  const all = Array.from({ length: 12 }, (_, at) => example(at));
  vi.spyOn(backend, 'listExamples').mockResolvedValue(all);
  let odd = (_at: number): object => ({});
  const start = vi
    .spyOn(backend, 'startTrial')
    .mockImplementation((workflow, _before, ids = []) =>
      Promise.resolve({
        id: 't',
        workflow,
        state: 'done',
        cases: ids.map((exampleId, at) => ({
          exampleId,
          name: exampleId,
          stored: ['write'],
          checked: ['write'],
          ...odd(at),
        })),
      } as never),
    );
  render(
    <ChecksEditor
      workflow={stored.definition}
      node={stored.definition.nodes[1]!}
      onChange={() => {}}
    />,
  );
  await userEvent.click(button('+ Add a check'));
  await userEvent.type(
    screen.getByRole('textbox', { name: 'The rule, in your words' }),
    'No hello.',
  );
  await userEvent.selectOptions(
    screen.getByRole('combobox', { name: 'How Orchevia tests it' }),
    'These words must not be in the answer',
  );
  await userEvent.type(
    screen.getByRole('textbox', { name: 'The words, one in each line' }),
    'Hello',
  );
  // Another step has a check with the same words, and only that one was broken.
  const breaks = (nodeId: string): object => ({
    broken: ['No hello.'],
    brokenIn: [{ nodeId, says: 'No hello.' }],
  });
  odd = (at) => (at < 2 ? breaks(at === 0 ? 'write' : 'sort') : {});
  await userEvent.click(await screen.findByRole('button', { name: /your 12 examples$/ }));
  expect(await screen.findByText(/^1 of 12 results/)).toBeVisible();
  const ids = start.mock.calls[0]?.[2] ?? [];
  const names = (): string[] =>
    within(screen.getByRole('status'))
      .getAllByRole('listitem')
      .map(({ textContent }) => textContent);
  expect(names()).toEqual([ids[0]]);
  expect(start.mock.calls[0]?.[2]).toHaveLength(12);
  // An example without an answer of this step says nothing about the check.
  // An answer of n8n was there, and no check looked at it.
  odd = (at) => (at < 2 ? { ...(at === 0 && { stored: [] }), checked: [] } : {});
  await userEvent.click(button(/your 12 examples$/));
  expect(
    await screen.findByText(
      'None of the 10 right results that it was tried on breaks it.',
    ),
  ).toBeVisible();
  expect(screen.getByText(/^2 examples were not tried/)).toBeVisible();
  expect(names()).toEqual(ids.slice(0, 2));
  odd = () => ({ checked: [] });
  await userEvent.click(button(/your 12 examples$/));
  expect(await screen.findByText(/^It was tried on no example/)).toBeVisible();
  expect(screen.queryByText(/right results? .*it/)).toBeNull();
});

it('says so when the workflow changed and cannot be saved', async () => {
  offer();
  await userEvent.click(button('Make this a check'));
  vi.spyOn(backend, 'saveWorkflow').mockRejectedValue(new Error('Somebody was faster.'));
  await userEvent.click(button('Save the check'));
  expect(await screen.findByText('Somebody was faster.')).toBeVisible();
  // The question stays, so nothing is lost.
  await userEvent.click(button('Cancel'));
  expect(button('Make this a check')).toBeVisible();
});

it('lets a person add, change, turn off and remove a check', async () => {
  let now: Check[] = [];
  function Host(): React.JSX.Element {
    const [workflow, setWorkflow] = useState(stored.definition);
    const node = workflow.nodes[1]!;
    return (
      <>
        <ChecksEditor
          workflow={workflow}
          node={node}
          onChange={(next) => {
            now = next;
            setWorkflow({
              ...workflow,
              nodes: workflow.nodes.map((one) =>
                one.id === node.id
                  ? { ...one, config: { ...one.config, checks: next } }
                  : one,
              ),
            });
          }}
        />
        <ConfirmHost />
      </>
    );
  }
  render(<Host />);
  await userEvent.click(button('+ Add a check'));
  await userEvent.type(
    screen.getByRole('textbox', { name: 'The rule, in your words' }),
    'Not cheap.',
  );
  await userEvent.selectOptions(
    screen.getByRole('combobox', { name: 'How Orchevia tests it' }),
    'These words must not be in the answer',
  );
  await userEvent.type(
    screen.getByRole('textbox', { name: 'The words, one in each line' }),
    'cheap',
  );
  await userEvent.type(
    screen.getByRole('textbox', { name: 'Exceptions (optional)' }),
    'VIP',
  );
  await userEvent.click(button('Save the check'));
  const check = {
    says: 'Not cheap.',
    test: { kind: 'without', words: ['cheap'] },
    unless: ['VIP'],
  };
  await waitFor(() => expect(now).toEqual([check]));
  await userEvent.click(screen.getByRole('switch', { name: /Use the check/ }));
  expect(now).toEqual([{ ...check, off: true }]);
  expect(screen.getByText('Turned off. It does not count now.')).toBeVisible();
  await userEvent.click(button('Change the check “Not cheap.”'));
  const says = screen.getByRole('textbox', { name: 'The rule, in your words' });
  await userEvent.clear(says);
  await userEvent.type(says, 'No cheap words.');
  await userEvent.click(button('Save the check'));
  await waitFor(() => expect(now[0]?.says).toBe('No cheap words.'));
  await userEvent.click(button('Remove the check “No cheap words.”'));
  await userEvent.click(await screen.findByRole('button', { name: 'Remove' }));
  await waitFor(() => expect(now).toEqual([]));
});

it('tries a check on the results that were called right', async () => {
  const { runId } = await backend.runWorkflow('reply', { mail: 'Hi', booking: '12' });
  await waitFor(
    async () => expect((await backend.getRun(runId))?.status).toBe('succeeded'),
    { timeout: 5000 },
  );
  await backend.keepExample(runId);
  render(
    <ChecksEditor
      workflow={stored.definition}
      node={stored.definition.nodes[1]!}
      onChange={() => {}}
    />,
  );
  await userEvent.click(button('+ Add a check'));
  await userEvent.type(
    screen.getByRole('textbox', { name: 'The rule, in your words' }),
    'No hello.',
  );
  await userEvent.selectOptions(
    screen.getByRole('combobox', { name: 'How Orchevia tests it' }),
    'These words must not be in the answer',
  );
  const words = screen.getByRole('textbox', { name: 'The words, one in each line' });
  await userEvent.type(words, 'Hello');
  await userEvent.click(await screen.findByRole('button', { name: /your example$/ }));
  expect(
    await screen.findByText(
      /1 of 1 results that you called right would break it/,
      {},
      {
        timeout: 5000,
      },
    ),
  ).toBeVisible();
  // Another word is another check, so the old answer does not count for it.
  await userEvent.clear(words);
  await userEvent.type(words, 'cheap');
  expect(screen.queryByText(/would break it/)).toBeNull();
  await userEvent.click(button(/your example$/));
  expect(
    await screen.findByText('No right result breaks it.', {}, { timeout: 5000 }),
  ).toBeVisible();
});

/** The workflow with another task, other questions or more steps. */
async function changeWorkflow(change: (workflow: Workflow) => Workflow): Promise<void> {
  const now = await backend.getWorkflow('reply');
  if (now === null) throw new Error('no workflow');
  stored = await backend.saveWorkflow(change(now.definition), now.updatedAt);
  useAppStore.setState({ workflows: [stored] });
}

const renamed = (workflow: Workflow): Workflow => ({
  ...workflow,
  inputs: [
    { name: 'theMail', label: 'The mail' },
    { name: 'booking', label: 'The booking' },
  ],
  nodes: workflow.nodes.map((node) =>
    node.id === 'write'
      ? {
          ...node,
          config: {
            ...node.config,
            prompt: 'Write for the guest. {{input.theMail}} {{input.booking}}',
          },
        }
      : node,
  ),
});

it('never offers the mail of the guest as a proof, and says why', async () => {
  await changeWorkflow(renamed);
  offer();
  await userEvent.click(button('Make this a check'));
  await userEvent.click(button('Change the details'));
  const mail = screen.getByRole('checkbox', { name: /^Input: The mail/ });
  expect(mail).not.toBeChecked();
  expect(
    screen.getByText(
      'It was left out, because its name says that somebody else wrote it.',
    ),
  ).toBeVisible();
  expect(screen.getByRole('checkbox', { name: 'Input: The booking' })).toBeChecked();
  // The person decides, and reads what that means.
  await userEvent.click(mail);
  expect(screen.getByText(/^Somebody else may have written this/)).toBeVisible();
  await userEvent.click(mail);
  await userEvent.click(button('Save the check'));
  await waitFor(async () =>
    expect((await checks())?.[0]?.test).toMatchObject({
      confirmedBy: ['{{input.booking}}'],
    }),
  );
});

it('tells about a saved check that takes the words of the guest as a proof', async () => {
  await changeWorkflow(renamed);
  const check = (...confirmedBy: string[]): Check => ({
    says: 'No discounts.',
    test: { kind: 'promise', never: 'discount', confirmedBy },
  });
  const show = (one: Check): (() => void) => {
    const node = stored.definition.nodes[1]!;
    return render(
      <ChecksEditor
        workflow={stored.definition}
        node={{ ...node, config: { ...node.config, checks: [one] } }}
        onChange={() => {}}
      />,
    ).unmount;
  };
  const close = show(check('{{input.booking}}', '{{input.theMail}}'));
  expect(screen.getByText(/Somebody else may have written “The mail”/)).toBeVisible();
  close();
  show(check('{{input.booking}}'));
  expect(screen.queryByText(/Somebody else may have written/)).toBeNull();
});

it('asks which step wrote the words when nothing says it', async () => {
  await changeWorkflow((workflow) => ({
    ...workflow,
    nodes: workflow.nodes.flatMap((node) =>
      node.id === 'write' ? [node, { ...node, id: 'deep', label: 'Deep look' }] : [node],
    ),
    edges: [
      { id: 'a', source: 'begin', target: 'write' },
      { id: 'b', source: 'write', target: 'deep' },
      { id: 'c', source: 'deep', target: 'finish' },
    ],
  }));
  const one = (nodeId: string): NonNullable<Correction['mayBe']>[number] => ({
    nodeId,
    before: offered,
    after: correction.after,
  });
  offer([{ ...correction, mayBe: [one('write'), one('deep')] }]);
  expect(button('Make this a check')).toBeDisabled();
  const question = screen.getByRole('group', { name: 'Which step is this about?' });
  await userEvent.click(within(question).getByRole('radio', { name: 'Deep look' }));
  expect(screen.getByText(/Then “Deep look” gets a check/)).toBeVisible();
  await userEvent.click(button('Make this a check'));
  await userEvent.click(button('Save the check'));
  await waitFor(async () => {
    const nodes = (await backend.getWorkflow('reply'))?.definition.nodes ?? [];
    expect(nodes.map(({ id, config }) => [id, config.checks?.length])).toEqual([
      ['begin', undefined],
      ['write', undefined],
      ['deep', 1],
      ['finish', undefined],
    ]);
  });
});
