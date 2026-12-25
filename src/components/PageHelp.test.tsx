import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';
import { __setMockBackendForTests } from '../lib/backend';
import { PAGE_HELP } from '../lib/page-help';
import { useAppStore } from '../store';
import { PageHelp } from './PageHelp';

beforeEach(() => {
  __setMockBackendForTests();
  Element.prototype.scrollIntoView = vi.fn();
  useAppStore.setState({ view: 'automations', helpOpen: true, lookout: null });
});

it('names guides and places that exist', () => {
  const pages = readdirSync('src/components')
    .filter((name) => name.endsWith('.tsx') && !name.includes('.test.'))
    .map((name) => readFileSync(join('src/components', name), 'utf8'))
    .join('\n');
  for (const [view, help] of Object.entries(PAGE_HELP)) {
    expect(existsSync(join('docs', help.guide)), help.guide).toBe(true);
    for (const { point } of help.ways)
      if (point !== undefined)
        expect(pages, `${view}: ${point}`).toContain(`data-help="${point}"`);
  }
});

it('explains the open page, and shows the part that it talks about', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  render(
    <button type="button" data-help="automation-schedule">
      + New schedule
    </button>,
  );
  render(<PageHelp />);
  const help = screen.getByRole('dialog', { name: 'Help: Automations' });
  expect(help).toHaveTextContent('What starts by itself');
  // The other place is not on the page now, so nothing promises to show it.
  expect(
    within(help).queryByRole('button', {
      name: 'Show me: Start when something new comes',
    }),
  ).toBeNull();
  await user.click(
    within(help).getByRole('button', { name: 'Show me: Start at a time' }),
  );
  expect(useAppStore.getState().helpOpen).toBe(false);
  act(() => {
    vi.advanceTimersByTime(10);
  });
  const place = screen.getByRole('button', { name: '+ New schedule', hidden: true });
  expect(place).toHaveClass('help-pointed');
  expect(place).toHaveFocus();
  act(() => {
    vi.advanceTimersByTime(4100);
  });
  expect(place).not.toHaveClass('help-pointed');
  vi.useRealTimers();
});

it('starts what it suggests', async () => {
  render(<PageHelp />);
  await userEvent.click(screen.getByRole('button', { name: 'Show what is new' }));
  await vi.waitFor(() =>
    expect(useAppStore.getState().lookout).toEqual({ kind: 'folder' }),
  );
});
