import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi, type MockInstance } from 'vitest';
import { __setMockBackendForTests, type Backend } from '../lib/backend';
import type { AlertChannel } from '../lib/alerts';
import { useAppStore } from '../store';
import { ALERTS_CARD, AlertChannels } from './AlertChannels';
import { ConfirmHost } from './ConfirmDialog';

const phone: AlertChannel = {
  id: 'c1',
  kind: 'ntfy',
  name: 'My phone',
  enabled: true,
  target: 'ntfy.sh',
};

interface Opened {
  user: ReturnType<typeof userEvent.setup>;
  save: MockInstance<Backend['saveAlertChannel']>;
  test: MockInstance<Backend['testAlertChannel']>;
  remove: MockInstance<Backend['deleteAlertChannel']>;
  onMessage: ReturnType<typeof vi.fn>;
}

function open(channels: AlertChannel[]): Opened {
  const backend = __setMockBackendForTests();
  vi.spyOn(backend, 'listAlertChannels').mockResolvedValue(channels);
  const save = vi
    .spyOn(backend, 'saveAlertChannel')
    .mockImplementation((channel) =>
      Promise.resolve({ ...channel, id: channel.id || 'new' }),
    );
  const test = vi.spyOn(backend, 'testAlertChannel').mockResolvedValue();
  const remove = vi.spyOn(backend, 'deleteAlertChannel').mockResolvedValue();
  const onMessage = vi.fn();
  render(
    <>
      <ConfirmHost />
      <AlertChannels onMessage={onMessage} />
    </>,
  );
  return { user: userEvent.setup(), save, test, remove, onMessage };
}

it('adds a phone with an address nobody guesses and sends a test', async () => {
  const { user, save, test, onMessage } = open([]);
  await user.click(screen.getByRole('button', { name: 'Add a service' }));
  const address = screen.getByLabelText<HTMLInputElement>('Address').value;
  expect(address).toMatch(/^https:\/\/ntfy\.sh\/orchevia-[0-9a-f]{20}$/);
  await user.click(screen.getByRole('button', { name: 'Save and send a test' }));
  expect(save).toHaveBeenCalledWith(
    expect.objectContaining({ id: '', kind: 'ntfy', name: 'Phone (ntfy app)' }),
    { type: 'url', url: address },
  );
  await waitFor(() => expect(test).toHaveBeenCalledWith('new'));
  await waitFor(() =>
    expect(onMessage).toHaveBeenLastCalledWith('Sent a test to Phone (ntfy app).'),
  );
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('keeps the form open when the address is refused', async () => {
  const { user, save, test } = open([]);
  save.mockRejectedValue('Paste the incoming webhook address from Slack.');
  await user.click(screen.getByRole('button', { name: 'Add a service' }));
  await user.selectOptions(screen.getByLabelText('Where'), 'Slack');
  await user.type(screen.getByLabelText('Address'), 'https://example.com/a');
  await user.click(screen.getByRole('button', { name: 'Save and send a test' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('from Slack');
  expect(test).not.toHaveBeenCalled();
});

it('asks for the mail server only for email', async () => {
  const { user, save } = open([]);
  await user.click(screen.getByRole('button', { name: 'Add a service' }));
  await user.selectOptions(screen.getByLabelText('Where'), 'Email');
  expect(screen.queryByLabelText('Address')).toBeNull();
  await user.type(screen.getByLabelText('Send to'), 'me@example.com');
  await user.type(screen.getByLabelText('Send from'), 'me@example.com');
  await user.type(screen.getByLabelText('Mail server (SMTP)'), 'smtp.example.com');
  await user.type(screen.getByLabelText('User name'), 'me');
  await user.type(screen.getByLabelText('Password or app password'), 'app');
  await user.click(screen.getByRole('button', { name: 'Save and send a test' }));
  expect(save.mock.calls[0]?.[1]).toEqual({
    type: 'email',
    host: 'smtp.example.com',
    port: 587,
    user: 'me',
    password: 'app',
    from: 'me@example.com',
    to: 'me@example.com',
  });
});

it('never shows a stored address and keeps it on other changes', async () => {
  const { user, save, test, remove } = open([
    { ...phone, lastError: 'The service could not be reached.' },
  ]);
  expect(await screen.findByText(/did not arrive/)).toHaveTextContent('be reached');
  await user.click(screen.getByRole('button', { name: 'Edit My phone' }));
  expect(screen.queryByLabelText('Address')).toBeNull();
  const name = screen.getByLabelText('Name (optional)');
  await user.clear(name);
  await user.type(name, 'Tablet');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  expect(save).toHaveBeenLastCalledWith(
    expect.objectContaining({ id: 'c1', name: 'Tablet' }),
    null,
  );
  expect(test).not.toHaveBeenCalled();

  await user.click(screen.getByRole('switch', { name: 'Send alerts to My phone' }));
  expect(save).toHaveBeenLastCalledWith(
    expect.objectContaining({ id: 'c1', enabled: false }),
    null,
  );
  await user.click(screen.getByRole('button', { name: 'Remove My phone' }));
  const buttons = await screen.findAllByRole('button', { name: 'Remove' });
  await user.click(buttons.at(-1) as HTMLElement);
  await waitFor(() => expect(remove).toHaveBeenCalledWith('c1'));
});

it('stays open until the credential store answers', async () => {
  const { user, save, test } = open([]);
  let finish: (channel: AlertChannel) => void = () => {};
  save.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  await user.click(screen.getByRole('button', { name: 'Add a service' }));
  await user.click(screen.getByRole('button', { name: 'Save and send a test' }));
  expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
  await user.keyboard('{Escape}');
  expect(screen.getByRole('dialog')).toBeInTheDocument();
  finish(phone);
  await waitFor(() => expect(test).toHaveBeenCalledWith('c1'));
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('gets the focus when another page leads to it', async () => {
  open([phone]);
  expect(await screen.findByText('My phone')).toBeVisible();
  const title = screen.getByRole('heading', { name: 'Alerts on your phone and in chat' });
  expect(title).not.toHaveFocus();
  act(() => useAppStore.getState().setPendingSettingsSection(ALERTS_CARD));
  expect(title).toHaveFocus();
  expect(useAppStore.getState().pendingSettingsSection).toBeNull();
});
