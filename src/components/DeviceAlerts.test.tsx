import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';
import type { DeviceAlerts } from '../lib/backend';
import { useAppStore } from '../store';
import { AlertsOffer, AlertsOnDevice } from './DeviceAlerts';

function device(first: Awaited<ReturnType<DeviceAlerts['read']>>): DeviceAlerts {
  return {
    read: vi.fn(() => Promise.resolve(first)),
    turnOn: vi.fn(() => Promise.resolve({ enabled: true })),
    turnOff: vi.fn(() => Promise.resolve({ enabled: false })),
    test: vi.fn(() => Promise.resolve()),
  };
}

beforeEach(() => {
  localStorage.clear();
});

it('turns alerts on and off on this device and sends a sample', async () => {
  const alerts = device({ enabled: false });
  const user = userEvent.setup();
  render(<AlertsOnDevice alerts={alerts} />);
  await user.click(await screen.findByRole('button', { name: 'Turn on alerts' }));
  await user.click(await screen.findByRole('button', { name: 'Send a sample approval' }));
  expect(await screen.findByText(/Open the notification on this device/)).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Turn off' }));
  expect(await screen.findByRole('button', { name: 'Turn on alerts' })).toBeEnabled();
  expect(alerts.turnOff).toHaveBeenCalledOnce();
});

it('says why alerts are not possible, and why the last one did not arrive', async () => {
  const blocked = 'Add Orchevia to your Home Screen first.';
  const { unmount } = render(
    <AlertsOnDevice alerts={device({ enabled: false, blocked })} />,
  );
  expect(await screen.findByText(blocked)).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Turn on alerts' })).toBeNull();
  unmount();
  const alerts = device({ enabled: true, lastError: 'No connection.' });
  vi.mocked(alerts.test).mockRejectedValue(new Error('The computer is offline.'));
  render(<AlertsOnDevice alerts={alerts} />);
  expect(await screen.findByText(/did not arrive. No connection/)).toBeVisible();
  await userEvent.click(screen.getByRole('button', { name: 'Send a sample approval' }));
  expect(await screen.findByText('The computer is offline.')).toBeVisible();
});

it('forgets an old failure once an alert arrived', async () => {
  const user = userEvent.setup();
  render(
    <AlertsOnDevice alerts={device({ enabled: true, lastError: 'No connection.' })} />,
  );
  expect(await screen.findByText(/did not arrive/)).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Send a sample approval' }));
  expect(await screen.findByText(/Open the notification on this device/)).toBeVisible();
  expect(screen.queryByText(/did not arrive/)).toBeNull();
});

it('says when the state could not be read, and reads it again', async () => {
  const alerts = device({ enabled: true });
  vi.mocked(alerts.read).mockRejectedValueOnce(new Error('The computer is busy.'));
  render(<AlertsOnDevice alerts={alerts} />);
  expect(await screen.findByText(/The computer is busy/)).toBeVisible();
  await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
  expect(await screen.findByRole('button', { name: 'Turn off' })).toBeEnabled();
  expect(screen.queryByText(/The computer is busy/)).toBeNull();
});

it('says when it could not read again after the computer was away', async () => {
  const alerts = device({ enabled: true });
  render(<AlertsOnDevice alerts={alerts} />);
  expect(await screen.findByRole('button', { name: 'Turn off' })).toBeEnabled();
  vi.mocked(alerts.read).mockRejectedValueOnce(new Error('The computer is busy.'));
  const connection = (online: boolean): void => {
    act(() => {
      useAppStore.setState({ pairedConnection: { online } });
    });
  };
  connection(false);
  connection(true);
  expect(await screen.findByText(/The computer is busy/)).toBeVisible();
  await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
  await waitFor(() => expect(screen.queryByText(/The computer is busy/)).toBeNull());
  useAppStore.setState({ pairedConnection: null });
});

it('offers alerts once, keeps the sample at hand and stays closed', async () => {
  const user = userEvent.setup();
  const first = render(<AlertsOffer alerts={device({ enabled: false })} />);
  await user.click(await screen.findByRole('button', { name: 'Turn on alerts' }));
  expect(await screen.findByRole('heading', { name: 'Alerts are on' })).toBeVisible();
  expect(screen.getByRole('button', { name: 'Send a sample approval' })).toBeEnabled();
  await user.click(screen.getByRole('button', { name: 'Close the alerts offer' }));
  expect(first.container).toBeEmptyDOMElement();
  first.unmount();
  const second = render(<AlertsOffer alerts={device({ enabled: false })} />);
  expect(second.container).toBeEmptyDOMElement();
});

it('does not offer alerts that are already on', async () => {
  const alerts = device({ enabled: true });
  const { container } = render(<AlertsOffer alerts={alerts} />);
  await vi.waitFor(() => {
    expect(alerts.read).toHaveBeenCalled();
  });
  expect(container).toBeEmptyDOMElement();
});

it('offers alerts only where they can work', async () => {
  const refused = device({ enabled: false, blocked: 'Notifications are blocked.' });
  const { container, unmount } = render(<AlertsOffer alerts={refused} />);
  await vi.waitFor(() => {
    expect(refused.read).toHaveBeenCalled();
  });
  expect(container).toBeEmptyDOMElement();
  unmount();
  const blocked = 'Add Orchevia to your Home Screen first.';
  render(<AlertsOffer alerts={device({ enabled: false, blocked, needsApp: true })} />);
  expect(await screen.findByText(blocked)).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Turn on alerts' })).toBeNull();
});

it('asks the computer once, and again only when it is back', async () => {
  useAppStore.setState({ pairedConnection: null });
  const alerts = device({ enabled: false, elsewhere: 'Office PC' });
  render(<AlertsOnDevice alerts={alerts} />);
  expect(await screen.findByText('Office PC')).toBeVisible();
  window.dispatchEvent(new Event('orchevia-refresh-view'));
  window.dispatchEvent(new Event('orchevia-refresh-view'));
  expect(alerts.read).toHaveBeenCalledOnce();
  const online = (is: boolean): void => {
    act(() => {
      useAppStore.setState({ pairedConnection: { online: is } });
    });
  };
  online(false);
  expect(alerts.read).toHaveBeenCalledOnce();
  online(true);
  expect(alerts.read).toHaveBeenCalledTimes(2);
  useAppStore.setState({ pairedConnection: null });
});

it('leaves the computer alone after the offer was closed', () => {
  localStorage.setItem('orchevia.alerts-offer.v1', 'closed');
  const alerts = device({ enabled: false });
  render(<AlertsOffer alerts={alerts} />);
  expect(alerts.read).not.toHaveBeenCalled();
});
