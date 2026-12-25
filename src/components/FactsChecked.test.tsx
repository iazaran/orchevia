import { beforeEach, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { __setMockBackendForTests, type Backend } from '../lib/backend';
import { __forgetDecisionsForTests } from '../lib/decision-drafts';
import { factCheckOf } from '../lib/data-change';
import { compareText } from '../lib/fact-check';
import type { NodeConfig, Workflow, WorkflowNode } from '../lib/workflow';
import { useAppStore } from '../store';
import { InboxView } from './InboxView';
import { ListStepEditor } from './PlainStepEditors';

const BOOKING = 'Confirmed, Noor, 11 May, check-in 15:00';
const WELCOME = 'Welcome, Noor. Check-in starts at 15:00.';

const node = (id: string, type: string, config: object, label = ''): WorkflowNode =>
  ({ id, type, label, position: { x: 0, y: 0 }, config }) as WorkflowNode;

/** Checks a text, and asks before it is sent. */
const guests = {
  schemaVersion: 6,
  id: 'guests',
  name: 'Answer guests',
  description: '',
  inputs: [
    { name: 'draft', label: 'Draft', default: WELCOME },
    { name: 'booking', label: 'Booking', default: BOOKING },
  ],
  nodes: [
    node('start', 'start', {}),
    node(
      'check',
      'data',
      {
        data: {
          source: '{{input.draft}}',
          changes: [
            { op: 'check', sources: [{ name: 'Booking', text: '{{input.booking}}' }] },
          ],
        },
      },
      'Check the facts',
    ),
    node('ok', 'approval', { message: 'Send this?', exact: true }, 'Your yes'),
    node(
      'send',
      'message',
      { subject: 'Your stay', message: '{{input.draft}}', sendTo: 'inbox' },
      'Send the answer',
    ),
    node('end', 'end', {}),
  ],
  edges: [
    { id: 'a', source: 'start', target: 'check' },
    { id: 'b', source: 'check', target: 'ok' },
    { id: 'c', source: 'ok', target: 'send' },
    { id: 'd', source: 'send', target: 'end' },
  ],
} as unknown as Workflow;

let backend: Backend;

beforeEach(() => {
  localStorage.clear();
  __forgetDecisionsForTests();
  backend = __setMockBackendForTests();
  useAppStore.setState({
    runs: [],
    activeRuns: [],
    activeRunId: null,
    runResults: {},
    notifications: [],
    uiNotices: [],
    pairedConnection: null,
    view: 'inbox',
  });
});

async function run(inputs: Record<string, string>): Promise<string> {
  await backend.saveWorkflow(guests);
  const { runId } = await backend.runWorkflow('guests', inputs);
  await waitFor(async () => expect((await backend.getRun(runId))?.status).toBe('paused'));
  await useAppStore.getState().refreshAll();
  await useAppStore.getState().refreshActiveRuns();
  return runId;
}

const sent = async (runId: string): Promise<string[]> =>
  (await backend.listNotifications(50, false))
    .filter((one) => one.kind === 'message' && one.runId === runId)
    .map((one) => one.body);

it('shows that every fact has a source, with its words', async () => {
  const user = userEvent.setup();
  const runId = await run({});
  render(<InboxView />);
  const facts = await screen.findByRole('group', { name: 'Facts in this text' });
  expect(within(facts).getByText('1 fact checked, it has a source.')).toBeVisible();
  await user.click(within(facts).getByText('Show the fact that has a source'));
  expect(within(facts).getByText(BOOKING)).toBeVisible();
  expect(screen.getByText('Needs you')).toBeVisible();
  const approve = screen.getByRole('button', { name: 'Approve exactly this' });
  await waitFor(() => expect(approve).toBeEnabled());
  await user.click(approve);
  await waitFor(async () => expect(await sent(runId)).toEqual([WELCOME]));
});

it('compares changed words before they can go out', async () => {
  const user = userEvent.setup();
  const runId = await run({});
  render(<InboxView />);
  await user.click(await screen.findByRole('button', { name: 'Change the text' }));
  const text = screen.getByRole('textbox', { name: 'Text' });
  await user.clear(text);
  await user.type(text, 'Welcome, Noor. Check-in starts at 14:00.');
  // Not a moment in which unchecked words could be approved.
  const approve = screen.getByRole('button', { name: 'Approve with my changes' });
  expect(approve).toBeDisabled();
  expect(await screen.findByText('“14:00”')).toBeVisible();
  expect(screen.getByText('Does not match a source')).toBeVisible();
  expect(approve).toBeDisabled();
  expect(screen.getByText(/^One thing in the text still needs you/)).toBeVisible();

  await user.click(screen.getByRole('button', { name: 'Allow it this one time: 14:00' }));
  expect(approve).toBeDisabled();
  await user.type(
    screen.getByRole('textbox', { name: /^Why may it go out/ }),
    'The room is ready early.',
  );
  await waitFor(() => expect(approve).toBeEnabled());
  await user.click(approve);
  await waitFor(async () =>
    expect(await sent(runId)).toEqual(['Welcome, Noor. Check-in starts at 14:00.']),
  );
  const rows = await backend.getRunResults(runId);
  const kept = rows.find((row) => row.status === 'approved')?.structuredJson;
  expect(kept).toContain('The room is ready early.');
});

it('shows the buttons of every run that waits for a decision', async () => {
  await run({});
  await run({ booking: `${BOOKING}, late arrival` });
  await run({ draft: 'Welcome, Noor. You get 20 % off.' });
  render(<InboxView />);
  await waitFor(() =>
    expect(screen.getAllByRole('button', { name: 'Approve exactly this' })).toHaveLength(
      3,
    ),
  );
  for (const card of document.querySelectorAll('details.waiting-run'))
    expect(card).toHaveAttribute('open');
  expect(document.querySelectorAll('details.waiting-run')).toHaveLength(3);
});

it('keeps a text without a source out of the list that only needs a yes', async () => {
  await run({ draft: 'Welcome, Noor. You get 20 % off.' });
  render(<InboxView />);
  expect(
    await screen.findByRole('heading', { name: 'One text is not ready to go out' }),
  ).toBeVisible();
  expect(screen.queryByText('One run waits for your answer')).toBeNull();
  expect(screen.getByText('Not ready')).toBeVisible();
});

it('marks what has no source in the text itself', async () => {
  await run({ draft: 'Welcome, Noor. You get 20 % off.' });
  render(<InboxView />);
  const mark = await waitFor(() => {
    const found = document.querySelector('mark');
    expect(found).not.toBeNull();
    return found!;
  });
  expect(mark).toHaveTextContent('20 % (please look: No source says this.)');
  expect(mark.closest('pre')).toHaveTextContent('Welcome, Noor.');
});

it('says when a cancellation took the text back', async () => {
  await run({ booking: 'Cancelled, Noor, 11 May, check-in 15:00' });
  render(<InboxView />);
  expect(await screen.findByText(/^Noor cancelled\./)).toBeVisible();
  // It waits for a decision, so it is open.
  expect(await screen.findByText('Not true any more')).toBeVisible();
  expect(screen.getByRole('button', { name: 'Approve exactly this' })).toBeDisabled();
});

function Editor({
  start,
  more = [],
}: {
  start: NodeConfig;
  more?: WorkflowNode[];
}): React.JSX.Element {
  const [config, setConfig] = useState(start);
  const check = node('check', 'data', config, 'Check the facts');
  const workflow = {
    ...guests,
    nodes: [...guests.nodes.map((one) => (one.id === 'check' ? check : one)), ...more],
  };
  return (
    <>
      <ListStepEditor workflow={workflow} node={check} onChange={setConfig} />
      <output data-testid="config">{JSON.stringify(factCheckOf(config.data))}</output>
    </>
  );
}
const saved = (): unknown => JSON.parse(screen.getByTestId('config').textContent);

it('sets up a check with sources and rules', async () => {
  const user = userEvent.setup();
  render(
    <Editor
      start={{
        data: { source: '{{input.draft}}', changes: [{ op: 'check', sources: [] }] },
      }}
    />,
  );
  expect(
    screen.getByText('Still missing: add at least one source to compare with.'),
  ).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Add a source' }));
  await user.type(
    screen.getByRole('textbox', { name: 'Name of this source' }),
    'Booking',
  );
  await user.selectOptions(
    screen.getByRole('combobox', { name: 'Which result or input' }),
    '{{input.booking}}',
  );
  await user.click(screen.getByRole('button', { name: 'Add a rule' }));
  await user.type(
    screen.getByRole('textbox', { name: 'The rule in your words' }),
    'No discounts',
  );
  await user.selectOptions(
    screen.getByRole('combobox', { name: 'Which source can confirm it' }),
    'Booking',
  );
  await user.click(screen.getByText('What else may pass'));
  await user.click(screen.getByRole('checkbox', { name: 'Facts that are unclear' }));
  expect(saved()).toEqual({
    op: 'check',
    sources: [{ name: 'Booking', text: '{{input.booking}}' }],
    rules: [
      {
        says: 'No discounts',
        never: 'discount',
        exceptConfirmed: true,
        source: 'Booking',
      },
    ],
    pass: ['unclear'],
  });
  // A new name of the source goes into the rule.
  await user.type(screen.getByRole('textbox', { name: 'Name of this source' }), 's');
  expect(saved()).toMatchObject({ rules: [{ source: 'Bookings' }] });
  expect(screen.queryByText(/^Still missing/)).toBeNull();
});

it('says why a file confirms nothing in which a step can save a mail', () => {
  const save = node('save', 'file', {
    file: { action: 'save', path: 'in/mail.txt', text: '{{input.mail}}' },
  });
  const config = (path: string): NodeConfig => ({
    data: {
      source: '{{input.draft}}',
      changes: [{ op: 'check', sources: [{ name: 'Notes', from: 'file', text: path }] }],
    },
  });
  const box = (): HTMLElement =>
    screen.getByRole('checkbox', { name: /^The customer wrote this/ });
  const { unmount } = render(<Editor start={config('./in/mail.txt')} more={[save]} />);
  expect(box()).toBeChecked();
  expect(box()).toBeDisabled();
  expect(screen.getByText(/^Another step may save words of a mail there/)).toBeVisible();
  unmount();
  render(<Editor start={config('in/prices.txt')} more={[save]} />);
  expect(box()).not.toBeChecked();
  expect(box()).toBeEnabled();
});

it('tries a pasted text right in the settings', async () => {
  const user = userEvent.setup();
  render(
    <Editor
      start={{
        data: {
          source: '{{input.draft}}',
          changes: [{ op: 'check', sources: [{ name: 'Notes', from: 'mail' }] }],
        },
      }}
    />,
  );
  const area = screen.getByRole('region', { name: 'Try it' });
  expect(within(area).getByText(/^Not read here: Notes\./)).toBeVisible();
  await user.type(
    within(area).getByRole('textbox', { name: 'A text to check' }),
    'Dear Noor, you get 20 % off.',
  );
  expect(await within(area).findByText('1 fact checked, 1 has no source.')).toBeVisible();
  await user.type(
    within(area).getByRole('textbox', { name: /^What to compare it with/ }),
    'Noor, 20 % discount confirmed',
  );
  expect(await within(area).findByText('1 fact checked, it has a source.')).toBeVisible();
});

it('asks for a reason for each check that stops the same words', async () => {
  const user = userEvent.setup();
  const check = guests.nodes[1];
  const change = check?.config.data?.changes[0];
  if (check === undefined || change === undefined) throw new Error('It has a check.');
  const notes = { ...change, sources: [{ name: 'Notes', text: 'Noor likes tea.' }] };
  await backend.saveWorkflow({
    ...guests,
    nodes: [
      ...guests.nodes,
      {
        ...check,
        id: 'notes',
        label: 'Check the notes',
        config: { data: { source: '{{input.draft}}', changes: [notes] } },
      },
    ],
    edges: [
      ...guests.edges.map((edge) =>
        edge.id === 'b' ? { ...edge, target: 'notes' } : edge,
      ),
      { id: 'e', source: 'notes', target: 'ok' },
    ],
  });
  const { runId } = await backend.runWorkflow('guests', {
    draft: 'Dear Noor, you get a 20 % discount.',
    booking: 'Confirmed, Noor, 11 May, 10 % discount',
  });
  await waitFor(async () => expect((await backend.getRun(runId))?.status).toBe('paused'));
  await useAppStore.getState().refreshAll();
  await useAppStore.getState().refreshActiveRuns();
  render(<InboxView />);
  const allow = { name: 'Allow it this one time: 20 %' };
  const [first] = await screen.findAllByRole('button', allow);
  expect(screen.getAllByRole('button', allow)).toHaveLength(2);
  if (first === undefined) throw new Error('One can be allowed.');
  await user.click(first);
  const why = { name: /^Why may it go out/ };
  await user.type(screen.getByRole('textbox', why), 'The notes are old.');
  const approve = screen.getByRole('button', { name: 'Approve exactly this' });
  expect(approve).toBeDisabled();
  expect(screen.getByText(/^One thing in the text still needs you/)).toBeVisible();

  await user.click(screen.getByRole('button', allow));
  const [, second] = screen.getAllByRole('textbox', why);
  if (second === undefined) throw new Error('The other one has its own reason.');
  expect(second).toHaveValue('');
  await user.type(second, 'I asked her.');
  await waitFor(() => expect(approve).toBeEnabled());
  await user.click(approve);
  await waitFor(async () => expect(await sent(runId)).toHaveLength(1));
});

it('empties a reason when a source says something else than before', async () => {
  const user = userEvent.setup();
  const draft = 'Dear Noor, check-in is at 10:00.';
  const runId = await run({ draft, booking: 'Confirmed, Noor, 11 May' });
  // Later a source has another time.
  let booking = 'Confirmed, Noor, 11 May';
  const look = backend.lookAgain.bind(backend);
  vi.spyOn(backend, 'lookAgain').mockImplementation(async (id, row) => {
    const now = await look(id, row);
    const sources = [{ name: 'Booking', text: booking }];
    const report = compareText({ about: '', rules: [], pass: [], sources }, draft);
    return {
      ...now,
      actions: now.actions.map((action) => ({
        ...action,
        checks: (action.checks ?? []).map((check) => ({ ...check, report })),
      })),
    };
  });
  render(<InboxView />);
  const allow = { name: 'Allow it this one time: 10:00' };
  await user.click(await screen.findByRole('button', allow));
  const why = { name: /^Why may it go out/ };
  await user.type(screen.getByRole('textbox', why), 'I will write it down.');
  const approve = screen.getByRole('button', { name: 'Approve exactly this' });
  await waitFor(() => expect(approve).toBeEnabled());

  // The same again keeps the reason.
  const again = screen.getByRole('button', { name: 'Look again' });
  await user.click(again);
  await waitFor(() => expect(again).toBeEnabled());
  expect(screen.getByRole('textbox', why)).toHaveValue('I will write it down.');

  booking = 'Confirmed, Noor, 11 May, check-in 15:00';
  await user.click(again);
  expect(await screen.findByText('Does not match a source')).toBeVisible();
  expect(screen.getByRole('textbox', why)).toHaveValue('');
  const says = /^What the sources say about this is not the same any more/;
  expect(screen.getByText(says)).toBeVisible();
  expect(approve).toBeDisabled();

  await user.type(screen.getByRole('textbox', why), 'She asked for it.');
  expect(screen.queryByText(says)).toBeNull();
  await waitFor(() => expect(approve).toBeEnabled());
  await user.clear(screen.getByRole('textbox', why));
  await user.click(screen.getByRole('button', { name: 'Do not allow it' }));
  expect(screen.getByRole('button', allow)).toBeVisible();
  expect(screen.queryByText(says)).toBeNull();
  expect(await backend.getRun(runId)).toMatchObject({ status: 'paused' });
});

it('asks to look at a source that somebody else may have written', async () => {
  const doubt = 'Somebody else may have written this, so look whether to tick it.';
  const start = { data: guests.nodes[1]!.config.data! };
  const { unmount } = render(<Editor start={start} />);
  expect(screen.getByRole('checkbox', { name: /^The customer wrote/ })).not.toBeChecked();
  expect(screen.queryByText(doubt)).toBeNull();
  unmount();
  // The last run had a mail there.
  await run({ booking: 'Hello,\nI get 20% off, as you know.\nThank you\nNoor' });
  render(<Editor start={start} />);
  expect(await screen.findByText(doubt)).toBeVisible();
  await userEvent.click(screen.getByRole('checkbox', { name: /^The customer wrote/ }));
  expect(screen.queryByText(doubt)).toBeNull();
  expect(saved()).toMatchObject({ sources: [{ theirs: true }] });
});
