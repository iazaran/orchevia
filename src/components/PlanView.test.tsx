import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';
import type { NodeKind, Workflow } from '../lib/workflow';
import { useAppStore } from '../store';
import { ConfirmHost } from './ConfirmDialog';
import { PlanView } from './PlanView';

const node = (id: string, type: NodeKind, y: number): Workflow['nodes'][number] => ({
  id,
  type,
  label: id,
  position: { x: 0, y },
  config: type === 'agent' ? { prompt: `Do ${id}` } : {},
});

/** Read, ask, then answer or pass on, then file. */
const letters: Workflow = {
  schemaVersion: 6,
  id: 'letters',
  name: 'Letters',
  inputs: [{ name: 'mail', label: 'The mail' }],
  nodes: [
    node('start', 'start', 0),
    node('Read', 'agent', 100),
    node('Is it urgent?', 'condition', 200),
    node('Answer', 'agent', 300),
    node('Pass on', 'agent', 300),
    node('File', 'agent', 400),
    node('end', 'end', 500),
  ],
  edges: [
    { id: '1', source: 'start', target: 'Read' },
    { id: '2', source: 'Read', target: 'Is it urgent?' },
    { id: '3', source: 'Is it urgent?', target: 'Answer', label: 'true' },
    { id: '4', source: 'Is it urgent?', target: 'Pass on', label: 'false' },
    { id: '5', source: 'Answer', target: 'File' },
    { id: '6', source: 'Pass on', target: 'File' },
    { id: '7', source: 'File', target: 'end' },
  ],
};

const calls = {
  onSelect: vi.fn(),
  onAdd: vi.fn(),
  onChange: vi.fn<(workflow: Workflow, select: string | null) => void>(),
  onMap: vi.fn(),
};
const show = (
  workflow = letters,
  more: Partial<React.ComponentProps<typeof PlanView>> = {},
): ReturnType<typeof render> =>
  render(
    <>
      <PlanView
        workflow={workflow}
        readOnly={false}
        statuses={{}}
        issues={[]}
        selectedId={null}
        {...calls}
        {...more}
      />
      <ConfirmHost />
    </>,
  );
const changed = (): string[] =>
  (calls.onChange.mock.lastCall?.[0].edges ?? [])
    .map(({ source, target }) => `${source} > ${target}`)
    .sort();

beforeEach(() => {
  vi.clearAllMocks();
  useAppStore.setState({ schedules: [], watchers: [], workflows: [] });
});

it('reads from top to bottom, with both answers under the question', async () => {
  show();
  const plan = screen.getByRole('group', { name: 'Workflow steps' });
  expect(within(plan).getByText('Starts when you press Run')).toBeInTheDocument();
  expect(within(plan).getByText('It asks for: The mail')).toBeInTheDocument();
  const ways = within(plan)
    .getAllByRole('listitem')
    .filter((item) => item.classList.contains('plan-way'));
  expect(ways.map((way) => way.querySelector('.plan-when')?.textContent)).toEqual([
    'If yes',
    'If no',
  ]);
  expect(within(plan).getByText('Then, either way')).toBeInTheDocument();
  expect(within(plan).getByText('Done')).toBeInTheDocument();
  await userEvent.setup().click(screen.getByRole('button', { name: /^4.*Pass on/ }));
  expect(calls.onSelect).toHaveBeenCalledWith('Pass on');
});

it('opens what the workflow asks from its start', async () => {
  show();
  await userEvent.setup().click(screen.getByRole('button', { name: /^Starts when/ }));
  expect(calls.onSelect).toHaveBeenLastCalledWith(null);
});

it('says what starts it by itself', () => {
  useAppStore.setState({
    schedules: [
      { name: 'Every morning', workflowId: 'letters', enabled: true },
      { name: 'Off', workflowId: 'letters', enabled: false },
      { name: 'Another', workflowId: 'x', enabled: true },
      // Its name says nothing new, so it says when.
      {
        name: 'Letters',
        workflowId: 'letters',
        enabled: true,
        kind: { kind: 'interval', everySecs: 900 },
        timezone: 'local',
      },
    ] as never,
  });
  show();
  expect(
    screen.getByText('Starts by itself: Every morning, Every 15 minutes'),
  ).toBeInTheDocument();
});

it('adds a step between two lines and behind both answers', async () => {
  show();
  const user = userEvent.setup();
  await user.click(
    screen.getByRole('button', {
      name: 'Add a step. Between “Read” and “Is it urgent?”',
    }),
  );
  expect(calls.onAdd).toHaveBeenLastCalledWith({ gap: { edges: ['2'] } });
  await user.click(
    screen.getByRole('button', { name: 'Add a step. After all ways of “Is it urgent?”' }),
  );
  expect(calls.onAdd).toHaveBeenLastCalledWith({
    gap: { edges: ['5', '6'], fork: 'Is it urgent?' },
  });
});

it('moves, copies and deletes from the menu of a step', async () => {
  const line: Workflow = {
    ...letters,
    nodes: letters.nodes.filter(({ id }) =>
      ['start', 'Read', 'Answer', 'end'].includes(id),
    ),
    edges: [
      { id: '1', source: 'start', target: 'Read' },
      { id: '2', source: 'Read', target: 'Answer' },
      { id: '3', source: 'Answer', target: 'end' },
    ],
  };
  show(line);
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Change “Read”' }));
  const up = screen.getByRole('menuitem', { name: 'Move up' });
  expect(up).toBeDisabled();
  expect(up).toHaveAttribute('title', 'It is the first one here');
  await user.click(screen.getByRole('menuitem', { name: 'Move down' }));
  expect(changed()).toEqual(['Answer > Read', 'Read > end', 'start > Answer']);

  await user.click(screen.getByRole('button', { name: 'Change “Read”' }));
  await user.click(screen.getByRole('menuitem', { name: 'Make a copy' }));
  expect(calls.onChange.mock.lastCall?.[0].nodes).toHaveLength(5);

  await user.click(screen.getByRole('button', { name: 'Change “Read”' }));
  await user.click(screen.getByRole('menuitem', { name: 'Add what to do if it fails' }));
  expect(calls.onAdd).toHaveBeenLastCalledWith({
    gap: { edges: [], place: 'Read:failure' },
  });

  await user.click(screen.getByRole('button', { name: 'Change “Read”' }));
  await user.click(screen.getByRole('menuitem', { name: 'Delete' }));
  expect(changed()).toEqual(['Answer > end', 'start > Answer']);
});

it('asks before the steps under a question go with it', async () => {
  show();
  const user = userEvent.setup();
  const remove = async (): Promise<HTMLElement> => {
    await user.click(screen.getByRole('button', { name: 'Change “Is it urgent?”' }));
    await user.click(screen.getByRole('menuitem', { name: 'Delete' }));
    return screen.findByRole('alertdialog', { name: 'Delete “Is it urgent?”?' });
  };
  let asked = await remove();
  expect(asked).toHaveTextContent(
    '2 more steps go too, because nothing else leads to them.',
  );
  expect(asked).toHaveTextContent(/File|Answer/);
  await user.click(within(asked).getByRole('button', { name: 'Cancel' }));
  expect(calls.onChange).not.toHaveBeenCalled();
  asked = await remove();
  await user.click(within(asked).getByRole('button', { name: 'Delete' }));
  await act(() => Promise.resolve());
  expect(changed()).toEqual(['File > end', 'Read > File', 'start > Read']);
});

it('shows how far a run is, and changes nothing there', () => {
  show(letters, { readOnly: true, statuses: { Read: 'succeeded', Answer: 'failed' } });
  expect(screen.getByRole('button', { name: /^1.*Read/ })).toHaveTextContent('Succeeded');
  expect(screen.queryByRole('button', { name: /^Add a step/ })).toBeNull();
  expect(screen.queryByRole('button', { name: /^Change/ })).toBeNull();
});

it('names what is missing at its step and lists what is not connected', () => {
  show(
    { ...letters, edges: letters.edges.slice(0, 2) },
    {
      issues: [
        { code: 'x', nodeId: 'Read', message: 'Choose an AI.', severity: 'error' },
        { code: 'y', message: 'It never ends.', severity: 'warning' },
      ],
    },
  );
  expect(screen.getByRole('button', { name: /^1.*Read/ })).toHaveTextContent(
    'Choose an AI.',
  );
  expect(screen.getByText('It never ends.')).toBeInTheDocument();
  const loose = screen.getByRole('region', { name: 'Steps that are not connected' });
  expect(within(loose).getByRole('button', { name: /^–.*Answer/ })).toBeInTheDocument();
});

it('begins with one clear button in an empty workflow', async () => {
  show({
    ...letters,
    nodes: [node('start', 'start', 0), node('end', 'end', 100)],
    edges: [{ id: '1', source: 'start', target: 'end' }],
  });
  await userEvent
    .setup()
    .click(screen.getByRole('button', { name: 'Add the first step' }));
  expect(calls.onAdd).toHaveBeenCalledWith({ nodeId: 'start' });
});

const round: Workflow = {
  ...letters,
  nodes: [
    node('start', 'start', 0),
    node('Good?', 'condition', 100),
    node('Fix', 'agent', 200),
    node('end', 'end', 300),
  ],
  edges: [
    { id: '1', source: 'start', target: 'Good?' },
    { id: '2', source: 'Good?', target: 'end', label: 'true' },
    { id: '3', source: 'Good?', target: 'Fix', label: 'false' },
    { id: '4', source: 'Fix', target: 'Good?' },
  ],
};

it('asks before a step goes that alone led back', async () => {
  show(round);
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Change “Fix”' }));
  await user.click(screen.getByRole('menuitem', { name: 'Delete' }));
  const asked = await screen.findByRole('alertdialog', { name: 'Delete “Fix”?' });
  expect(asked).toHaveTextContent(
    'The way back to “Good?” goes too. The run does not go back from here any more.',
  );
  expect(calls.onChange).not.toHaveBeenCalled();
});

it('deletes with the keyboard as the menu does', async () => {
  show(letters, { selectedId: 'File' });
  const user = userEvent.setup();
  // The step with the focus goes, not another one that is still chosen.
  screen.getByRole('button', { name: /^3.*Answer/ }).focus();
  await user.keyboard('{Delete}');
  expect(changed()).toContain('Is it urgent? > File');
  expect(calls.onChange.mock.lastCall?.[0].nodes.map(({ id }) => id)).not.toContain(
    'Answer',
  );
  calls.onChange.mockClear();
  // A question takes its steps with it, so it asks first.
  screen.getByRole('button', { name: /^2.*Is it urgent/ }).focus();
  await user.keyboard('{Backspace}');
  const asked = await screen.findByRole('alertdialog');
  await user.keyboard('{Delete}');
  expect(calls.onChange).not.toHaveBeenCalled();
  await user.click(within(asked).getByRole('button', { name: 'Cancel' }));
  // The start stays, and so does everything when somebody types elsewhere.
  screen.getByRole('button', { name: /Starts when/ }).focus();
  await user.keyboard('{Delete}');
  render(<input aria-label="Somewhere else" />);
  await user.click(screen.getByLabelText('Somewhere else'));
  await user.keyboard('{Delete}');
  expect(calls.onChange).not.toHaveBeenCalled();
});

it('tells the two answers of a question apart when both lead to the same step', () => {
  show({
    ...round,
    nodes: round.nodes.filter(({ id }) => id !== 'Fix'),
    edges: [
      { id: '1', source: 'start', target: 'Good?' },
      { id: '2', source: 'Good?', target: 'end', label: 'true' },
      { id: '3', source: 'Good?', target: 'end', label: 'false' },
    ],
  });
  for (const answer of ['yes', 'no'])
    expect(
      screen.getByRole('button', {
        name: `Add a step. Between “Good?” and “end”, if ${answer}`,
      }),
    ).toBeInTheDocument();
});
