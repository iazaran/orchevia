import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it } from 'vitest';
import { __setMockBackendForTests } from '../lib/backend';
import { useAppStore } from '../store';
import { GeneralSettings } from './SettingsView';
import { UpdateBanner, UpdatesSection } from './Updates';
import { ConfirmHost } from './ConfirmDialog';

const newer = {
  current: '0.1.20',
  latest: {
    version: '0.2.0',
    url: 'https://github.com/iazaran/orchevia/releases/tag/v0.2.0',
    assets: [] as { name: string; url: string }[],
  },
  updateAvailable: true,
  checkedAt: '2026-11-01T10:00:00Z',
};

beforeEach(() => {
  localStorage.clear();
  useAppStore.setState({ updateCheck: null, updateError: null, updateChecking: false });
});

it('shows a newer release until the user hides that version', async () => {
  const backend = __setMockBackendForTests();
  useAppStore.setState({ updateCheck: newer });
  const user = userEvent.setup();
  const { unmount } = render(<UpdateBanner />);
  expect(await screen.findByText('Orchevia 0.2.0 is ready.')).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Hide this update notice' }));
  expect(screen.queryByText('Orchevia 0.2.0 is ready.')).toBeNull();
  await waitFor(async () => {
    expect(await backend.getSetting('updates.dismissedVersion')).toBe('0.2.0');
  });
  unmount();
  render(<UpdateBanner />);
  // Still hidden after a restart; a later release would show again.
  await waitFor(() => expect(screen.queryByText(/is ready/)).toBeNull());
});

it('stays quiet when up to date', async () => {
  __setMockBackendForTests();
  useAppStore.setState({ updateCheck: { ...newer, updateAvailable: false } });
  render(<UpdateBanner />);
  await waitFor(() => expect(screen.queryByText(/is ready/)).toBeNull());
});

it('lets the user turn automatic checks off and see the result', async () => {
  const backend = __setMockBackendForTests();
  useAppStore.setState({ updateCheck: newer });
  const user = userEvent.setup();
  render(<UpdatesSection />);
  const toggle = screen.getByRole('switch', { name: 'Check for updates automatically' });
  await waitFor(() => expect(toggle).toHaveAttribute('aria-checked', 'true'));
  await user.click(toggle);
  await waitFor(async () => {
    expect(await backend.getSetting('updates.check')).toBe('0');
  });
  expect(screen.getByRole('status')).toHaveTextContent('Orchevia 0.2.0 is available');
  expect(screen.getByRole('button', { name: "What's new" })).toBeInTheDocument();
});

it('installs in place only after confirmation and shows why it could not', async () => {
  const backend = __setMockBackendForTests();
  backend.desktopInfo = () =>
    Promise.resolve({
      platform: 'linux',
      arch: 'x86_64',
      installKind: 'appimage',
      inPlaceUpdates: true,
    });
  const installs: string[] = [];
  backend.installUpdate = (version) => {
    installs.push(version);
    return Promise.reject(
      new Error(
        'Finish or cancel the 1 running workflow first: restarting would stop it.',
      ),
    );
  };
  const manifest = {
    name: 'latest.json',
    url: 'https://github.com/iazaran/orchevia/releases/download/v0.2.0/latest.json',
  };
  useAppStore.setState({
    updateCheck: { ...newer, latest: { ...newer.latest, assets: [manifest] } },
  });
  const user = userEvent.setup();
  render(
    <>
      <UpdatesSection />
      <ConfirmHost />
    </>,
  );
  const button = await screen.findByRole('button', { name: 'Install and restart' });
  expect(
    screen.getByText(/Install and restart downloads the signed update/),
  ).toBeVisible();
  await user.click(button);
  await user.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(installs).toEqual([]);
  await user.click(button);
  const dialog = await screen.findByRole('alertdialog', {
    name: 'Install Orchevia 0.2.0?',
  });
  await user.click(within(dialog).getByRole('button', { name: 'Install and restart' }));
  expect(await screen.findByText(/running workflow first/)).toBeInTheDocument();
  expect(installs).toEqual(['0.2.0']);
  expect(screen.getByRole('button', { name: 'Install and restart' })).toBeEnabled();
});

it('keeps the download path for copies that cannot update themselves', async () => {
  __setMockBackendForTests();
  useAppStore.setState({ updateCheck: newer });
  render(<UpdatesSection />);
  await screen.findByText(/Orchevia 0.2.0 is available/);
  expect(screen.queryByRole('button', { name: 'Install and restart' })).toBeNull();
});

it('offers no in-place install for a release without a signed manifest', async () => {
  const backend = __setMockBackendForTests();
  backend.desktopInfo = () =>
    Promise.resolve({
      platform: 'macos',
      arch: 'arm64',
      installKind: 'app',
      inPlaceUpdates: true,
    });
  useAppStore.setState({ updateCheck: newer });
  render(<UpdatesSection />);
  // The copy could update itself, but this release has nothing signed to install.
  expect(await screen.findByText(/Quit Orchevia, open/)).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Install and restart' })).toBeNull();
});

it('offers Windows only a release that has its installer', async () => {
  const backend = __setMockBackendForTests();
  const setup = 'Orchevia-windows-x86_64-setup.exe';
  let asked = 0;
  backend.desktopInfo = () => {
    asked += 1;
    return Promise.resolve({
      platform: 'windows',
      arch: 'x86_64',
      installKind: 'setup',
      inPlaceUpdates: false,
    });
  };
  const announced: string[] = [];
  backend.recordUpdateNotice = (version) => {
    announced.push(version);
    return Promise.resolve(false);
  };
  backend.checkForUpdate = () => Promise.resolve(newer);
  await useAppStore.getState().checkForUpdates(true);
  expect(announced).toEqual([]);
  const view = render(
    <>
      <UpdateBanner />
      <GeneralSettings theme="system" setTheme={() => undefined} />
    </>,
  );
  expect(await screen.findByText(/no installer for Windows yet/)).toBeVisible();
  expect(screen.getByText(/0\.2\.0 is published/)).toBeVisible();
  expect(screen.queryByText(/is available/)).toBeNull();
  expect(screen.getByRole('button', { name: 'All releases' })).toBeVisible();
  expect(screen.queryByText(/is ready/)).toBeNull();
  expect(screen.queryByText(/Quit Orchevia/)).toBeNull();
  expect(asked).toBeGreaterThan(1);
  view.unmount();

  const url = `https://github.com/iazaran/orchevia/releases/download/v0.2.0/${setup}`;
  const assets = [{ name: setup, url }];
  backend.checkForUpdate = () =>
    Promise.resolve({ ...newer, latest: { ...newer.latest, assets } });
  await useAppStore.getState().checkForUpdates(true);
  expect(announced).toEqual(['0.2.0']);
  render(
    <>
      <UpdateBanner />
      <UpdatesSection />
    </>,
  );
  expect(await screen.findByText('Orchevia 0.2.0 is ready.')).toBeVisible();
  expect(await screen.findByRole('button', { name: `Download ${setup}` })).toBeVisible();
});

it('installs on Windows when the release has the signed update for it', async () => {
  const backend = __setMockBackendForTests();
  backend.desktopInfo = () =>
    Promise.resolve({
      platform: 'windows',
      arch: 'x86_64',
      installKind: 'setup',
      inPlaceUpdates: true,
    });
  const link = 'https://github.com/iazaran/orchevia/releases/download/v0.2.0';
  const asset = (name: string): { name: string; url: string } => ({
    name,
    url: `${link}/${name}`,
  });
  const setup = asset('Orchevia-windows-x86_64-setup.exe');
  const release = (...assets: { name: string; url: string }[]): void => {
    useAppStore.setState({
      updateCheck: { ...newer, latest: { ...newer.latest, assets } },
    });
  };
  // The list of the other systems says nothing about Windows.
  release(asset('latest.json'), setup);
  const view = render(<UpdatesSection />);
  expect(await screen.findByText(/Quit Orchevia, then open/)).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Install and restart' })).toBeNull();
  view.unmount();

  release(asset('latest.json'), setup, asset('latest-windows.json'));
  render(<UpdatesSection />);
  expect(
    await screen.findByRole('button', { name: 'Install and restart' }),
  ).toBeVisible();
  expect(screen.queryByText(/Quit Orchevia, then open/)).toBeNull();
  expect(screen.getByRole('button', { name: `Download ${setup.name}` })).toBeVisible();
});

it('opens Settings → General at its Updates section from the banner', async () => {
  __setMockBackendForTests();
  useAppStore.setState({
    updateCheck: newer,
    view: 'home',
    pendingSettingsSection: null,
  });
  const user = userEvent.setup();
  render(<UpdateBanner />);
  await user.click(await screen.findByRole('button', { name: 'How to update' }));
  expect(useAppStore.getState()).toMatchObject({
    view: 'settings',
    pendingSettingsSection: 'settings-updates',
  });
});
