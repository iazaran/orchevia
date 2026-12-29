import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createDefaultProfile, helpersOf } from '../lib/agents';
import { __setMockBackendForTests } from '../lib/backend';
import { setUiMode } from '../lib/ui-mode';
import { createEmptyWorkflow } from '../lib/workflow';
import { useAppStore } from '../store';
import { MenuButton, type MenuItem } from './Menu';
import { MoreSettings } from './MoreSettings';
import { OneAi } from './OneAi';
import { SettingsHeader } from './SettingsView';
import { StepPicker } from './StepPicker';

beforeEach(() => {
  __setMockBackendForTests();
  act(() => setUiMode('simple'));
});
afterEach(() => {
  act(() => setUiMode('advanced'));
});

const names = (role: string): string[] =>
  screen.getAllByRole(role).map((item) => item.textContent.trim());

it('keeps a menu short, and shows everything on request', async () => {
  const chosen = vi.fn();
  const items: MenuItem[] = [
    { id: 'a', label: 'History', onSelect: chosen },
    { id: 'b', label: 'Edit as JSON', rare: true, onSelect: chosen },
    { id: 'c', label: 'Delete', danger: true, onSelect: chosen },
  ];
  render(<MenuButton label="More" items={items} />);
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'More' }));
  expect(names('menuitem')).toEqual(['History', 'Show all', 'Delete']);
  await user.click(screen.getByRole('menuitem', { name: 'Show all' }));
  expect(names('menuitem')).toEqual(['History', 'Edit as JSON', 'Delete']);
  await vi.waitFor(() =>
    expect(screen.getByRole('menuitem', { name: 'Edit as JSON' })).toHaveFocus(),
  );
  // It is short again the next time, and long from the start in the other view.
  await user.keyboard('{Escape}');
  await user.click(screen.getByRole('button', { name: 'More' }));
  expect(names('menuitem')).toContain('Show all');
  await user.keyboard('{Escape}');
  act(() => setUiMode('advanced'));
  await user.click(screen.getByRole('button', { name: 'More' }));
  expect(names('menuitem')).toEqual(['History', 'Edit as JSON', 'Delete']);
});

it('names what is set while it is hidden', () => {
  render(
    <MoreSettings changed={['time limit']}>
      <p>Everything else</p>
    </MoreSettings>,
  );
  expect(screen.getByText(/set: time limit/)).toBeVisible();
  expect(screen.getByText('Everything else')).not.toBeVisible();
  act(() => setUiMode('advanced'));
  expect(screen.getByText('Everything else')).toBeVisible();
});

it('keeps the same settings in the same order across views', () => {
  const { rerender } = render(<SettingsHeader current="settings" />);
  const tabs = (): string[] =>
    within(screen.getByRole('navigation', { name: 'Settings sections' }))
      .getAllByRole('button')
      .map((tab) => tab.textContent);
  const sections = [
    'General',
    'AI agents',
    'Apps',
    'Keys',
    'Websites',
    'Tools & folders',
    'Playbooks',
    'Memory',
    'Usage & costs',
  ];
  expect(tabs()).toEqual(sections);
  rerender(<SettingsHeader current="keys" />);
  expect(screen.getByRole('button', { name: 'Keys' })).toHaveAttribute(
    'aria-current',
    'page',
  );
  act(() => setUiMode('advanced'));
  expect(tabs()).toEqual(sections);
});

it('keeps the steps for developers apart, but finds them', async () => {
  render(
    <StepPicker
      workflow={createEmptyWorkflow('Mine')}
      start={{}}
      profileId={null}
      onAdd={vi.fn()}
      onClose={vi.fn()}
    />,
  );
  const git = (): HTMLElement | null =>
    screen.queryByRole('button', { name: /Look at or change a Git folder/ });
  expect(git()).toBeNull();
  const user = userEvent.setup();
  await user.type(screen.getByRole('searchbox'), 'git folder');
  expect(git()).not.toBeNull();
  await user.clear(screen.getByRole('searchbox'));
  expect(git()).toBeNull();
  await user.click(screen.getByRole('button', { name: /Show the steps for developers/ }));
  expect(git()).not.toBeNull();
});

it('asks for one AI and gives each kind of step its best helper', async () => {
  const claude = createDefaultProfile('claude');
  const profiles = [
    { ...claude, id: 'c1', role: 'generalPurpose' },
    { ...claude, id: 'c2', role: 'fastReview' },
    { ...createDefaultProfile('codex'), id: 'x1', role: 'deepReview' },
  ];
  expect(helpersOf('Claude Code', ['fastReview', 'analysis'], profiles)).toEqual({
    fastReview: 'c2',
    analysis: 'c1',
  });
  const choose = vi.fn();
  render(
    <OneAi
      roles={['fastReview', 'analysis']}
      steps={3}
      profiles={profiles}
      chosen={{ fastReview: 'c2', analysis: 'x1' }}
      disabled={false}
      onChoose={choose}
      onEach={vi.fn()}
    />,
  );
  const which = screen.getByRole('combobox', { name: 'It does the 3 AI steps' });
  expect(which).toHaveDisplayValue('Claude Code and Codex');
  await userEvent.selectOptions(which, 'Codex');
  expect(choose).toHaveBeenCalledWith({ fastReview: 'x1', analysis: 'x1' });
  act(() => useAppStore.setState({ view: 'home' }));
});
