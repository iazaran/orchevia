import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import { __setMockBackendForTests } from '../lib/backend';
import { countsForBudget, parseBudget, type BudgetStatus } from '../lib/budget';
import { emptyUsageSummary } from '../lib/usage';
import { BudgetSection } from './BudgetSection';

const summary = emptyUsageSummary();
const status: BudgetStatus = { month: '2026-12', spentUsd: 42.5, unknownAttempts: 0 };

it('saves a budget, shows how much is used and removes it again', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  const read = vi.spyOn(backend, 'budgetStatus').mockResolvedValue(status);
  const user = userEvent.setup();
  render(<BudgetSection summary={summary} plans={{}} />);
  expect(await screen.findByText('USD 42.50')).toBeVisible();
  expect(screen.getByText(/in December 2026/)).toBeVisible();
  expect(screen.queryByRole('meter')).toBeNull();

  read.mockResolvedValue({
    ...status,
    budget: { monthlyUsd: 50, holdAutomations: false },
    unknownAttempts: 2,
  });
  await user.type(screen.getByLabelText('Budget per month (USD)'), '50');
  await user.click(screen.getByLabelText(/Hold schedules and watchers/));
  await user.click(screen.getByRole('button', { name: 'Save budget' }));
  expect(await backend.getSetting('usage.budget')).toBe(
    '{"monthlyUsd":50,"holdAutomations":false}',
  );
  const meter = await screen.findByRole('meter', { name: 'Budget used this month' });
  expect(meter).toHaveAttribute('aria-valuenow', '85');
  expect(meter).toHaveClass('is-near');
  expect(screen.getByText(/2 AI steps reported no cost/)).toBeVisible();

  read.mockResolvedValue(status);
  await user.click(screen.getByRole('button', { name: 'Remove budget' }));
  await waitFor(() => expect(screen.queryByRole('meter')).toBeNull());
  expect(await backend.getSetting('usage.budget')).toBe('');
});

it('keeps an unsaved amount when the numbers are read again', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  const read = vi.spyOn(backend, 'budgetStatus').mockResolvedValue(status);
  const user = userEvent.setup();
  const { rerender } = render(<BudgetSection summary={summary} plans={{}} />);
  const amount = await screen.findByLabelText('Budget per month (USD)');
  await user.type(amount, '30');
  read.mockResolvedValue({ ...status, spentUsd: 43 });
  rerender(<BudgetSection summary={emptyUsageSummary()} plans={{}} />);
  expect(await screen.findByText('USD 43.00')).toBeVisible();
  expect(amount).toHaveValue(30);
});

it('follows a budget that was changed on another device', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  const budget = { monthlyUsd: 50, holdAutomations: true };
  const read = vi.spyOn(backend, 'budgetStatus').mockResolvedValue({ ...status, budget });
  const { rerender } = render(<BudgetSection summary={summary} plans={{}} />);
  const hold = await screen.findByLabelText(/Hold schedules and watchers/);
  expect(hold).toBeChecked();
  read.mockResolvedValue({
    ...status,
    budget: { monthlyUsd: 60, holdAutomations: false },
  });
  rerender(<BudgetSection summary={emptyUsageSummary()} plans={{}} />);
  await waitFor(() => expect(hold).not.toBeChecked());
  expect(screen.getByLabelText('Budget per month (USD)')).toHaveValue(60);
});

it('stays away when the computer runs an older version', async () => {
  const backend = __setMockBackendForTests();
  const read = vi.spyOn(backend, 'budgetStatus').mockRejectedValue('Unknown command');
  render(<BudgetSection summary={summary} plans={{}} />);
  await waitFor(() => expect(read).toHaveBeenCalled());
  expect(screen.queryByText('Monthly budget')).toBeNull();
});

it('accepts the same budgets as the desktop', () => {
  expect(parseBudget(' ')).toBeNull();
  expect(parseBudget('{"monthlyUsd":25.5,"holdAutomations":false}')).toEqual({
    monthlyUsd: 25.5,
    holdAutomations: false,
  });
  for (const wrong of [
    '25',
    'null',
    '{"monthlyUsd":0,"holdAutomations":false}',
    '{"monthlyUsd":100001,"holdAutomations":false}',
    '{"monthlyUsd":5}',
    '{"monthlyUsd":5,"holdAutomations":true,"more":1}',
  ])
    expect(() => parseBudget(wrong), wrong).toThrow();
  expect(
    countsForBudget({ codex: { billing: 'subscription', monthlyUsd: 20 } }, 'codex'),
  ).toBe(false);
  expect(countsForBudget({ codex: { billing: 'api' } }, 'codex')).toBe(true);
  expect(countsForBudget({}, undefined)).toBe(true);
});

it('counts the same steps as the Usage page in the preview', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  const now = await backend.budgetStatus();
  expect(now).toMatchObject({ spentUsd: 0, unknownAttempts: 0 });
  await backend.setSetting('usage.budget', '{"monthlyUsd":5,"holdAutomations":true}');
  expect((await backend.budgetStatus()).budget?.monthlyUsd).toBe(5);
  await expect(backend.setSetting('usage.budget', '{}')).rejects.toThrow('A budget has');
});
