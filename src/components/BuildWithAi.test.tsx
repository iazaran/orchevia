import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';
import { __setMockBackendForTests } from '../lib/backend';
import { startInText, USUAL_STARTS, type BuildStart } from '../lib/build-start';
import { toggleSentence } from '../lib/build-words';
import { readStartWishes, withStartWish } from '../lib/start-wishes';
import { useAppStore } from '../store';
import { BuildHelp, BuildOffer, StartField, StartOffer } from './BuildWithAi';

beforeEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
  __setMockBackendForTests();
  useAppStore.setState({
    view: 'home',
    pendingIntent: null,
    pendingAutomation: null,
    startWishes: {},
    schedules: [],
    watchers: [],
  });
});

const button = (name: string | RegExp): HTMLElement =>
  screen.getByRole('button', { name });

it('leads from ready workflows to the builder, with the words that were typed', async () => {
  render(<BuildOffer goal="prepare a speech" />);
  await userEvent.click(button('Build with AI'));
  expect(useAppStore.getState()).toMatchObject({
    view: 'workflows',
    pendingIntent: { kind: 'generate', goal: 'prepare a speech' },
  });
});

function Help({ first = '' }: { first?: string }): React.JSX.Element {
  const [goal, setGoal] = useState(first);
  return (
    <>
      <output>{goal}</output>
      <BuildHelp goal={goal} disabled={false} onGoal={setGoal} />
    </>
  );
}

it('helps with the words: an idea first, then sentences that go in and out', async () => {
  render(<Help />);
  const ideas = within(screen.getByRole('group', { name: 'Ideas for your work' }));
  const [idea] = ideas.getAllByRole('button');
  if (!idea) throw new Error('no idea');
  const words = idea.textContent;
  await userEvent.click(idea);
  const text = screen.getByRole('status');
  expect(text).toHaveTextContent(words);
  const ask = button('Ask me before it sends');
  expect(ask).toHaveAttribute('aria-pressed', 'false');
  await userEvent.click(ask);
  expect(text).toHaveTextContent(`${words}. Ask me before anything is sent.`);
  expect(ask).toHaveAttribute('aria-pressed', 'true');
  await userEvent.click(ask);
  expect(text).not.toHaveTextContent('Ask me before anything is sent.');
});

it('adds a sentence once and takes out only that sentence', () => {
  const both = toggleSentence(toggleSentence('Sort my mails', 'One.'), 'Two.');
  expect(both).toBe('Sort my mails. One. Two.');
  expect(toggleSentence(both, 'One.')).toBe('Sort my mails. Two.');
  expect(toggleSentence('', 'One.')).toBe('One.');
});

function Start({ words }: { words: string }): React.JSX.Element {
  const [pick, setPick] = useState<BuildStart | null>(null);
  return (
    <StartField start={pick ?? startInText(words)} disabled={false} onStart={setPick} />
  );
}

it('reads the start from the words, and the choice of the person wins', async () => {
  const { rerender } = render(<Start words="Plan my week" />);
  const field = screen.getByLabelText('When does it start?');
  expect(field).toHaveDisplayValue('When you press Run');
  rerender(<Start words="Every Tuesday at 7:30, plan my week" />);
  expect(field).toHaveDisplayValue(/Tuesday at 7:30/);
  expect(screen.getByText(/nothing\s+starts by itself before that/)).toBeVisible();
  await userEvent.selectOptions(field, 'mail');
  rerender(<Start words="Every day, plan my week" />);
  expect(field).toHaveValue('mail');
});

const workflow = { id: 'wf-1', name: 'Week plan' };
const wish = (start: BuildStart | undefined): void => {
  if (!start) throw new Error('no start');
  act(() => useAppStore.getState().setStartWish(workflow.id, start));
};

it('offers the wanted start as a filled-in form, and starts nothing itself', async () => {
  render(<StartOffer workflow={workflow} />);
  expect(screen.queryByRole('button')).toBeNull();
  wish(USUAL_STARTS['weekly']);
  await userEvent.click(button('Set up the start'));
  expect(useAppStore.getState()).toMatchObject({
    view: 'automations',
    schedules: [],
    pendingAutomation: {
      kind: 'schedule',
      schedule: { workflowId: 'wf-1', kind: { kind: 'weekly', weekday: 'mon', hour: 8 } },
    },
  });
});

it('offers a watcher for a mail, and is quiet after a no', async () => {
  render(<StartOffer workflow={workflow} />);
  wish(USUAL_STARTS['mail']);
  await userEvent.click(button('Set up the start'));
  expect(useAppStore.getState().pendingAutomation).toMatchObject({
    kind: 'watcher',
    workflowId: 'wf-1',
    preset: { kind: 'newMail' },
  });
  await userEvent.click(button('Start it by hand only'));
  await waitFor(() => expect(screen.queryByText(/It should start/)).toBeNull());
  expect(readStartWishes()).toEqual({});
});

it('keeps the wanted starts on this screen, and only valid ones', () => {
  const weekly = USUAL_STARTS['weekly'];
  if (!weekly) throw new Error('no start');
  let wishes = withStartWish({}, 'a', weekly);
  expect(readStartWishes()).toEqual({ a: weekly });
  wishes = withStartWish(wishes, 'a', { kind: 'hand' });
  expect(wishes).toEqual({});
  for (let i = 0; i < 25; i += 1) wishes = withStartWish(wishes, `w${String(i)}`, weekly);
  expect(Object.keys(wishes)).toHaveLength(20);
  expect(wishes).not.toHaveProperty('w4');
  localStorage.setItem(
    'orchevia.startWishes.v1',
    JSON.stringify({
      a: { kind: 'times', rhythm: { days: ['mon'], hour: 99, minute: 0 } },
      b: { kind: 'other' },
      c: { kind: 'files' },
    }),
  );
  expect(readStartWishes()).toEqual({ c: { kind: 'files' } });
  localStorage.setItem('orchevia.startWishes.v1', '{');
  expect(readStartWishes()).toEqual({});
});
