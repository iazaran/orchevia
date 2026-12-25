import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { CatchDemos } from './CatchDemos';
import { CatchDemosWindow } from './CatchDemosWindow';
import { useAppStore } from '../store';

afterEach(cleanup);
const press = (name: string): void => {
  fireEvent.click(screen.getByRole('button', { name }));
};

it('stops a comment about old code, and finds a comment whose answer was lost', () => {
  render(<CatchDemos first="review" />);
  expect(screen.getByText('An order of 100 pays for shipping')).toBeTruthy();
  fireEvent.click(screen.getByLabelText(/Somebody corrects the code/));
  press('Approve and post');
  expect(screen.getByRole('status').textContent).toContain('Nothing was posted.');
  press('Check the new code');
  expect(screen.getByText('An order of 100 ships for free')).toBeTruthy();
  expect(screen.getByRole('status').textContent).toContain('nothing to post');

  press('Start again');
  fireEvent.click(screen.getByLabelText(/The connection breaks/));
  press('Approve and post');
  expect(screen.getByRole('status').textContent).toContain('Did the comment arrive?');
  press('Look on the page');
  expect(screen.getByRole('status').textContent).toContain('Nothing was sent twice');
  expect(screen.getByText(/Comments on the page/).textContent).toContain('1');
});

it('keeps a second invoice out, and lets the person decide about the rest', () => {
  render(<CatchDemos first="invoices" />);
  fireEvent.click(screen.getByLabelText(/open in another program/));
  press('Fill the table');
  expect(screen.getByRole('status').textContent).toContain('nothing was written');
  press('Close it there, and go on');
  expect(screen.getByRole('status').textContent).toContain('3 added');
  expect(screen.getAllByRole('row')).toHaveLength(4);
  press('Send the same mail again');
  expect(screen.getAllByRole('row')).toHaveLength(4);
  const [missing] = within(screen.getByLabelText('Waiting for you')).getAllByRole(
    'listitem',
  );
  expect(missing?.textContent).toContain('INV-8');
  const add = screen.getByRole<HTMLButtonElement>('button', { name: 'Add it' });
  expect(add.disabled).toBe(true);
  fireEvent.change(screen.getByLabelText('Total on the invoice'), {
    target: { value: '80' },
  });
  press('Add it');
  press('Replace the old row');
  expect(screen.getAllByRole('row')).toHaveLength(5);
  expect(screen.getByText('EUR 135.00')).toBeTruthy();
  expect(screen.queryByLabelText('Waiting for you')).toBeNull();
});

it('holds a reply back until every promise has a source', () => {
  render(<CatchDemos />);
  const use = screen.getByRole<HTMLButtonElement>('button', { name: 'Use this answer' });
  expect(use.disabled).toBe(true);
  expect(screen.getByText('“20%”')).toBeTruthy();
  press('Correct it for me');
  expect(use.disabled).toBe(false);
  fireEvent.click(screen.getByLabelText(/raise the price of breakfast/));
  expect(use.disabled).toBe(true);
  press('Correct it for me');
  press('Use this answer');
  expect(screen.getByRole('status').textContent).toContain('your drafts');
});

it('gives the keyboard to what came of a button that goes', () => {
  render(<CatchDemos first="review" />);
  const push = (name: string): void => {
    screen.getByRole('button', { name }).focus();
    press(name);
  };
  fireEvent.click(screen.getByLabelText(/The connection breaks/));
  push('Approve and post');
  expect(screen.getByRole('status')).toHaveFocus();
  push('Look on the page');
  expect(screen.getByRole('status')).toHaveFocus();
  // This button stays, and keeps it.
  push('Start again');
  expect(screen.getByRole('button', { name: 'Start again' })).toHaveFocus();

  fireEvent.click(screen.getByRole('radio', { name: /invoices/i }));
  push('Fill the table');
  expect(screen.getByRole('button', { name: 'Send the same mail again' })).toHaveFocus();
  screen.getByRole('button', { name: 'Leave it out' }).focus();
  press('Leave it out');
  expect(screen.getByRole('status')).toHaveFocus();
});

it('goes from a demo to its ready-made workflow', () => {
  const setView = vi.fn();
  useAppStore.setState({ demo: 'invoices', setView });
  render(<CatchDemosWindow first="invoices" />);
  press('Use this workflow');
  expect(setView).toHaveBeenCalledWith('templates');
  expect(useAppStore.getState().demo).toBeNull();
});
