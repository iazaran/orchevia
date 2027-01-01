import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';
import { __setMockBackendForTests } from '../lib/backend';
import { setUiMode, uiMode } from '../lib/ui-mode';
import { useAppStore } from '../store';
import { ModeSwitch } from './ModeSwitch';

beforeEach(() => {
  localStorage.clear();
  __setMockBackendForTests();
  act(() => setUiMode('advanced'));
  useAppStore.setState({ uiNotices: [] });
});

it('says once what changed, and where the rest went', async () => {
  const user = userEvent.setup();
  render(<ModeSwitch />);
  expect(useAppStore.getState().uiNotices).toHaveLength(0);
  await user.click(screen.getByRole('radio', { name: 'Simple' }));
  expect(uiMode()).toBe('simple');
  expect(await screen.findByText('Simple is on.')).toBeVisible();
  expect(screen.getByText(/Technical options/)).toBeVisible();
  // The other way replaces the message, so the two never stand together.
  await user.click(screen.getByRole('radio', { name: 'Advanced' }));
  expect(await screen.findByText('Advanced is on.')).toBeVisible();
  expect(screen.queryByText('Simple is on.')).toBeNull();
  // It covers a part of the page, so it goes away like other news.
  expect(useAppStore.getState().uiNotices[0]).not.toHaveProperty('offers');
});

it('opens the list of all differences', async () => {
  const user = userEvent.setup();
  const backend = __setMockBackendForTests();
  const open = vi.spyOn(backend, 'openExternalUrl').mockResolvedValue(undefined);
  render(<ModeSwitch />);
  await user.click(screen.getByRole('radio', { name: 'Simple' }));
  await user.click(await screen.findByRole('button', { name: 'See all differences' }));
  expect(open).toHaveBeenCalledWith(expect.stringContaining('#simple-and-advanced'));
});
