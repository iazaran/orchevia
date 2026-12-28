import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { __setMockBackendForTests } from '../lib/backend';
import { OLDER_COMPUTER } from '../lib/lookout';
import { builtinTemplates } from '../lib/templates';
import type { StoredRun } from '../lib/workflow';
import { useAppStore } from '../store';
import { expectNoAxeViolations } from '../test/axe';
import { TryExampleOffer } from './TryExample';

let backend: ReturnType<typeof __setMockBackendForTests>;
let user: UserEvent;

beforeEach(() => {
  localStorage.clear();
  backend = __setMockBackendForTests();
  user = userEvent.setup();
  useAppStore.setState({
    view: 'home',
    runs: [],
    runsCurrent: true,
    loading: false,
    builtinTemplates: builtinTemplates(),
    templateSetup: null,
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const open = async (): Promise<HTMLElement> => {
  await user.click(screen.getByRole('button', { name: 'Try an example' }));
  return screen.findByRole('dialog', { name: 'Example with made-up invoices' });
};

it('shows a real result of made-up invoices, and leaves nothing behind', async () => {
  const before = {
    workflows: await backend.listWorkflows(),
    runs: await backend.listRuns(),
    inbox: await backend.listNotifications(),
  };
  const started = vi.spyOn(backend, 'runWorkflow');
  render(<TryExampleOffer />);
  // Trying it a second time is the same as the first time.
  for (let time = 0; time < 2; time++) {
    const window = await open();
    expect(window).toHaveTextContent('The people, the companies and the amounts are');
    const result = await within(window).findByText('2 reminders are ready.');
    expect(result.closest('[role=status]')).toHaveTextContent(
      '2 reminders are ready.1 invoice needs a due date.Nothing was sent.',
    );
    expect(within(window).getAllByRole('row')).toHaveLength(6);
    expect(within(window).getByLabelText('The reminders')).toHaveTextContent(
      'Dear Ada Lind,',
    );
    await expectNoAxeViolations(window);
    await user.click(within(window).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  }
  expect(started).not.toHaveBeenCalled();
  expect({
    workflows: await backend.listWorkflows(),
    runs: await backend.listRuns(),
    inbox: await backend.listNotifications(),
  }).toEqual(before);
});

it('goes on to the setup with own invoices', async () => {
  render(<TryExampleOffer />);
  const window = await open();
  await user.click(
    within(window).getByRole('button', { name: 'Use it with your own invoices' }),
  );
  expect(useAppStore.getState().view).toBe('templates');
  expect(useAppStore.getState().templateSetup).toBe('payment-reminders');
});

it('goes away with the first run of the person, not with a practice run', () => {
  const run = {
    id: 'one',
    workflowId: 'w',
    status: 'succeeded',
    startedAt: '2026-12-14T09:00:00Z',
  } as StoredRun;
  const { container, rerender } = render(<TryExampleOffer />);
  expect(container).not.toBeEmptyDOMElement();
  useAppStore.setState({
    runs: [{ ...run, execution: { options: { rehearsal: true } } }],
  });
  rerender(<TryExampleOffer />);
  expect(container).not.toBeEmptyDOMElement();
  useAppStore.setState({ runs: [run] });
  rerender(<TryExampleOffer />);
  expect(container).toBeEmptyDOMElement();
  // Runs that are not known yet can be there.
  useAppStore.setState({ runs: [], runsCurrent: false });
  rerender(<TryExampleOffer />);
  expect(container).toBeEmptyDOMElement();
});

it('says what to do when the paired computer is too old for it', async () => {
  vi.spyOn(backend, 'tryTemplateSample').mockRejectedValue(
    new Error('This action requires the desktop app.'),
  );
  render(<TryExampleOffer />);
  const window = await open();
  await waitFor(() => expect(window).toHaveTextContent(OLDER_COMPUTER));
});
