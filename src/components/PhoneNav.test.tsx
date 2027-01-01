import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';
import { __setMockBackendForTests } from '../lib/backend';
import { uiMode } from '../lib/ui-mode';
import { PhoneNav } from './PhoneNav';

beforeEach(() => {
  localStorage.clear();
  __setMockBackendForTests();
});

it('names the everyday pages and counts what runs and waits', async () => {
  const onView = vi.fn();
  render(
    <PhoneNav view="records" onView={onView} onSearch={vi.fn()} running={2} inbox={3} />,
  );
  const bar = screen.getByRole('navigation', { name: 'Primary' });
  expect(
    within(bar)
      .getAllByRole('button')
      .map((button) => button.getAttribute('aria-label') ?? button.textContent),
  ).toEqual(['Home', 'Workflows', 'Runs, 2 running', 'Inbox, 3 to look at', 'More']);
  // The entries for the tables belong to the inbox.
  expect(within(bar).getByRole('button', { current: 'page' })).toHaveAccessibleName(
    'Inbox, 3 to look at',
  );
  await userEvent
    .setup()
    .click(within(bar).getByRole('button', { name: 'Runs, 2 running' }));
  expect(onView).toHaveBeenCalledWith('runs');
});

it('keeps what was sent and changed with the runs, as on the computer', async () => {
  render(
    <PhoneNav view="sent" onView={vi.fn()} onSearch={vi.fn()} running={0} inbox={0} />,
  );
  expect(screen.getByRole('button', { current: 'page' })).toHaveTextContent('Runs');
  await userEvent.setup().click(screen.getByRole('button', { name: 'More' }));
  expect(screen.queryByRole('button', { name: /^Sent and changed/ })).toBeNull();
});

it('puts the conversations into the bar for those who have some', async () => {
  const onView = vi.fn();
  render(
    <PhoneNav
      view="home"
      onView={onView}
      onSearch={vi.fn()}
      running={0}
      inbox={0}
      talks
      waiting={2}
    />,
  );
  const user = userEvent.setup();
  expect(screen.queryByRole('button', { name: 'Workflows' })).toBeNull();
  await user.click(
    screen.getByRole('button', { name: 'Conversations, 2 waiting for you' }),
  );
  expect(onView).toHaveBeenCalledWith('conversations');
  await user.click(screen.getByRole('button', { name: 'More' }));
  await user.click(screen.getByRole('button', { name: /^Workflows/ }));
  expect(onView).toHaveBeenCalledWith('workflows');
});

it('has the other pages, the search and the choice of the view under More', async () => {
  const onView = vi.fn();
  const onSearch = vi.fn();
  render(
    <PhoneNav view="agents" onView={onView} onSearch={onSearch} running={0} inbox={0} />,
  );
  const user = userEvent.setup();
  const more = screen.getByRole('button', { name: 'More' });
  expect(more).toHaveAttribute('aria-current', 'page');
  await user.click(more);
  const sheet = screen.getByRole('dialog', { name: 'More' });
  expect(within(sheet).getByRole('button', { name: /^Settings/ })).toHaveAttribute(
    'aria-current',
    'page',
  );
  await user.click(within(sheet).getByRole('radio', { name: 'Simple' }));
  expect(uiMode()).toBe('simple');
  await user.click(within(sheet).getByRole('button', { name: /^Automations/ }));
  expect(onView).toHaveBeenCalledWith('automations');
  expect(screen.queryByRole('dialog')).toBeNull();
  await user.click(more);
  await user.click(screen.getByRole('button', { name: /^Search/ }));
  expect(onSearch).toHaveBeenCalled();
});
