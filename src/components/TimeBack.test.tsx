import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';
import { __setMockBackendForTests } from '../lib/backend';
import { BY_HAND_SETTING } from '../lib/time-back';
import { createEmptyWorkflow } from '../lib/workflow';
import { useAppStore } from '../store';
import { TimeBack } from './TimeBack';

let backend: ReturnType<typeof __setMockBackendForTests>;
beforeEach(() => {
  localStorage.clear();
  backend = __setMockBackendForTests();
  const at = new Date().toISOString();
  useAppStore.setState({
    workflows: ['Weekly report', 'Guest mails', 'Never ran'].map((name) => {
      const definition = { ...createEmptyWorkflow(name), id: name };
      return { id: name, name, definition, createdAt: at, updatedAt: at };
    }),
  });
});

const now = Date.now();
const stamps = ['Guest mails', 'Weekly report', 'Guest mails', 'A one-time task'].map(
  (workflowId) => ({
    workflowId,
    status: 'succeeded' as const,
    startedAt: new Date(now).toISOString(),
  }),
);

it('counts what the person says a run takes by hand', async () => {
  await backend.setSetting(BY_HAND_SETTING, '{"deleted":60}');
  render(<TimeBack stamps={stamps} now={now} />);
  const tile = screen.getByRole('button', { name: /Time given back/ });
  expect(tile).toHaveTextContent('Say how long your work takes by hand');
  const user = userEvent.setup();
  await user.click(tile);
  const dialog = within(screen.getByRole('dialog', { name: 'Time given back' }));
  await waitFor(() =>
    expect(dialog.getByLabelText('By hand: Guest mails')).toBeEnabled(),
  );
  // The one that ran most is first. What did not run is not asked about.
  expect(dialog.getAllByRole('combobox').map((one) => one.ariaLabel)).toEqual([
    'By hand: Guest mails',
    'By hand: Weekly report',
  ]);
  await user.selectOptions(dialog.getByLabelText('By hand: Guest mails'), '20 min');
  expect(dialog.getByRole('status')).toHaveTextContent('40 min given back');
  await user.selectOptions(dialog.getByLabelText('By hand: Weekly report'), '2 h');
  await waitFor(async () =>
    expect(await backend.getSetting(BY_HAND_SETTING)).toBe(
      '{"Guest mails":20,"Weekly report":120}',
    ),
  );
  await user.click(dialog.getByRole('button', { name: 'Done' }));
  expect(tile).toHaveTextContent('2h 40m3 runs in 30 days');
  // It is there again the next time, also for a value that the form does not offer.
  await backend.setSetting(BY_HAND_SETTING, '{"Never ran":7}');
  render(<TimeBack stamps={[]} now={now} />);
  await user.click(screen.getAllByRole('button', { name: /Time given back/ })[1]!);
  await waitFor(() =>
    expect(screen.getByLabelText('By hand: Never ran')).toHaveDisplayValue('7 min'),
  );
  expect(screen.getByRole('status')).toHaveTextContent('Nothing counted yet');
  await user.selectOptions(screen.getByLabelText('By hand: Never ran'), 'Do not count');
  await waitFor(async () => expect(await backend.getSetting(BY_HAND_SETTING)).toBe('{}'));
});

it('keeps the answers that another device gave in the meantime', async () => {
  render(<TimeBack stamps={stamps} now={now} />);
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: /Time given back/ }));
  const mails = screen.getByLabelText('By hand: Guest mails');
  await waitFor(() => expect(mails).toBeEnabled());
  await backend.setSetting(BY_HAND_SETTING, '{"Never ran":45,"Weekly report":60}');
  await user.selectOptions(mails, '20 min');
  await waitFor(async () =>
    expect(JSON.parse((await backend.getSetting(BY_HAND_SETTING)) ?? '')).toEqual({
      'Never ran': 45,
      'Weekly report': 60,
      'Guest mails': 20,
    }),
  );
});

it('changes nothing before it knows the earlier answers', async () => {
  vi.spyOn(backend, 'getSetting').mockRejectedValue(new Error('No connection.'));
  render(<TimeBack stamps={stamps} now={now} />);
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: /Time given back/ }));
  expect(await screen.findByText(/could not read your earlier answers/)).toBeVisible();
  expect(screen.getByLabelText('By hand: Guest mails')).toBeDisabled();
});

it('says when an answer was not saved', async () => {
  vi.spyOn(backend, 'setSetting').mockRejectedValue(new Error('The disk is full.'));
  render(<TimeBack stamps={stamps} now={now} />);
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: /Time given back/ }));
  await waitFor(() =>
    expect(screen.getByLabelText('By hand: Guest mails')).toBeEnabled(),
  );
  await user.selectOptions(screen.getByLabelText('By hand: Guest mails'), '20 min');
  expect(await screen.findByText('The disk is full.')).toBeVisible();
  expect(screen.getByLabelText('By hand: Guest mails')).toHaveDisplayValue(
    'Do not count',
  );
});
