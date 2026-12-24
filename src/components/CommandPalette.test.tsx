import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { CommandPalette } from './CommandPalette';
import { __setMockBackendForTests } from '../lib/backend';
import { useAppStore } from '../store';

beforeEach(() => {
  localStorage.clear();
  __setMockBackendForTests();
  Element.prototype.scrollIntoView = vi.fn();
  useAppStore.setState({ view: 'runs', homeTask: '', pendingIntent: null });
});
afterEach(() => {
  useAppStore.setState({ homeTask: '', pendingIntent: null });
});

it('puts a typed task in the box of Home, where its AI is named first', () => {
  const close = vi.fn();
  render(<CommandPalette onClose={close} onOpenWizard={vi.fn()} />);
  fireEvent.change(screen.getByRole('combobox'), {
    target: { value: ' Answer the last mail of the guest ' },
  });
  fireEvent.click(
    screen.getByRole('option', {
      name: /Do it now: “Answer the last mail of the guest”/,
    }),
  );
  expect(close).toHaveBeenCalledOnce();
  expect(useAppStore.getState().homeTask).toBe('Answer the last mail of the guest');
  expect(useAppStore.getState().view).toBe('home');
  // Nothing starts from the search itself.
  expect(useAppStore.getState().pendingIntent).toBeNull();
});

it('drafts a workflow from the same text', () => {
  render(<CommandPalette onClose={vi.fn()} onOpenWizard={vi.fn()} />);
  fireEvent.change(screen.getByRole('combobox'), {
    target: { value: 'Collect the news of my town' },
  });
  fireEvent.click(screen.getByRole('option', { name: /Draft a workflow/ }));
  expect(useAppStore.getState().pendingIntent).toEqual({
    kind: 'generate',
    goal: 'Collect the news of my town',
  });
  expect(useAppStore.getState().view).toBe('workflows');
});
