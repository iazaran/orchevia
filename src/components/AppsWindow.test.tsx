import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';
import { __setMockBackendForTests, getBackend } from '../lib/backend';
import { useAppStore } from '../store';
import { expectNoAxeViolations } from '../test/axe';
import { AppsWindow } from './AppsWindow';

beforeEach(() => {
  localStorage.clear();
  Element.prototype.scrollIntoView = vi.fn();
  __setMockBackendForTests();
  useAppStore.setState({
    workflows: [],
    view: 'home',
    appsOpen: '',
    pendingAppSearch: null,
  });
});

it('goes from the list to an app and to a workflow with its action', async () => {
  const user = userEvent.setup();
  const run = vi.spyOn(getBackend(), 'runWorkflow');
  render(
    <main>
      <AppsWindow app="" />
    </main>,
  );
  expect(screen.getByText(/nothing runs yet/)).toBeVisible();
  expect(screen.getByText(/None was tested with a real account yet/)).toBeVisible();
  await expectNoAxeViolations();
  await user.click(screen.getByRole('button', { name: /^Moneybird/ }));
  await user.click(screen.getByRole('button', { name: /^List unpaid invoices/ }));
  await waitFor(() => expect(useAppStore.getState().view).toBe('workflows'));
  expect(useAppStore.getState().appsOpen).toBeNull();
  expect((await getBackend().listWorkflows()).map(({ name }) => name)).toContain(
    'List unpaid invoices in Moneybird',
  );
  expect(run).not.toHaveBeenCalled();
});

it('opens with one app, and looks for another product in the settings', async () => {
  const user = userEvent.setup();
  render(<AppsWindow app="odoo" />);
  expect(
    screen.getByRole('dialog', { name: 'What should it do in Odoo?' }),
  ).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'All apps' }));
  await user.type(screen.getByLabelText('What should it do?'), 'Google Calendar');
  expect(screen.getByRole('status')).toHaveTextContent(
    'There is no ready action for Google Calendar.',
  );
  expect(screen.queryByText(/Outlook calendar/)).toBeNull();
  await user.click(screen.getByRole('button', { name: 'Look for Google Calendar' }));
  expect(useAppStore.getState()).toMatchObject({
    appsOpen: null,
    view: 'apps',
    pendingAppSearch: 'Google Calendar',
  });
});
