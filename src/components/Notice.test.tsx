import { useState } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { Notice, useNoticeMessage } from './Notice';
import { Modal } from './Modal';
import { useAppStore } from '../store';

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => vi.useRealTimers());

it('floats messages in the corner without reserving space and expires information after five seconds', async () => {
  const source = render(<Notice>Saved</Notice>);
  const stack = screen.getByRole('region', { name: 'Messages' });
  expect(stack.parentElement).toBe(document.body);
  expect(within(stack).getByText('Saved')).toBeInTheDocument();
  source.unmount();
  await act(() => vi.advanceTimersByTime(4999));
  expect(screen.getByText('Saved')).toBeInTheDocument();
  await act(() => vi.advanceTimersByTime(1));
  expect(screen.getByText('Saved').closest('.notice')).toHaveClass('notice-exiting');
  await act(() => vi.advanceTimersByTime(200));
  expect(screen.queryByText('Saved')).toBeNull();
});

const push = (
  notice: Parameters<ReturnType<typeof useAppStore.getState>['pushUiNotice']>[0],
): void => act(() => useAppStore.getState().pushUiNotice(notice));

/** Time goes on, and a message that ends then has slid out. */
const pass = async (ms: number): Promise<void> => {
  await act(() => vi.advanceTimersByTime(ms - 200));
  await act(() => vi.advanceTimersByTime(200));
};

it('lets every message go by itself, a problem later than news and a long one last', async () => {
  render(<Notice>Saved</Notice>);
  push({ content: 'The folder is not there', variant: 'warn' });
  push({ content: 'The mail could not be sent', variant: 'error' });
  push({ content: 'x'.repeat(300), variant: 'error' });
  await pass(9_800);
  expect(screen.queryByText('Saved')).toBeNull();
  expect(screen.getByText('The folder is not there')).toBeInTheDocument();
  await pass(500);
  expect(screen.queryByText('The folder is not there')).toBeNull();
  expect(screen.getByText('The mail could not be sent')).toBeInTheDocument();
  await pass(5_000);
  expect(screen.queryByText('The mail could not be sent')).toBeNull();
  await pass(3_000);
  expect(screen.queryByText('x'.repeat(300))).toBeNull();
});

it('keeps a message while the pointer or the keyboard is on it', async () => {
  render(<Notice variant="error">No answer</Notice>);
  const message = screen.getByText('No answer').closest('.notice')!;
  fireEvent.pointerEnter(message);
  await act(() => vi.advanceTimersByTime(60_000));
  expect(message).not.toHaveClass('notice-exiting');
  act(() =>
    within(message as HTMLElement)
      .getByRole('button')
      .focus(),
  );
  fireEvent.pointerLeave(message);
  await act(() => vi.advanceTimersByTime(60_000));
  expect(message).not.toHaveClass('notice-exiting');
  act(() =>
    within(message as HTMLElement)
      .getByRole('button')
      .blur(),
  );
  await act(() => vi.advanceTimersByTime(15_000));
  expect(message).toHaveClass('notice-exiting');
});

it('never covers a window: what it says stays in it, and news wait behind it', async () => {
  const view = render(
    <Modal label="Setup">
      <Notice variant="error">Choose a folder first</Notice>
      <button>Go on</button>
    </Modal>,
  );
  const dialog = screen.getByRole('dialog', { name: 'Setup' });
  expect(within(dialog).getByRole('alert')).toHaveTextContent('Choose a folder first');
  expect(screen.queryByRole('region', { name: 'Messages' })).toBeNull();
  push({ content: 'The invoice is done', waits: true });
  expect(screen.queryByText('The invoice is done')).toBeNull();
  push({ content: 'It could not be saved', variant: 'error' });
  const stack = within(dialog).getByRole('region', { name: 'Messages' });
  expect(stack).toHaveClass('in-window');
  expect(stack).toHaveTextContent('It could not be saved');
  // It is about this window, so it stays there as long as it is true.
  await act(() => vi.advanceTimersByTime(60_000));
  expect(within(dialog).getByText('Choose a folder first')).toBeInTheDocument();
  view.unmount();
  expect(screen.getByText('The invoice is done')).toBeInTheDocument();
  expect(screen.getByRole('region', { name: 'Messages' }).parentElement).toBe(
    document.body,
  );
});

it('gives time to press the button of an offer, and lets it be closed', async () => {
  render(<Notice>Saved</Notice>);
  act(() =>
    useAppStore
      .getState()
      .pushUiNotice({ content: <button>Test it</button>, offers: true }),
  );
  await act(() => vi.advanceTimersByTime(20_000));
  const offer = screen.getByRole('button', { name: 'Test it' }).closest('.notice');
  fireEvent.click(
    within(offer as HTMLElement).getByRole('button', { name: 'Dismiss message' }),
  );
  await act(() => vi.advanceTimersByTime(200));
  expect(screen.queryByRole('button', { name: 'Test it' })).toBeNull();
});

it('begins to count when a message below the others comes into sight', async () => {
  const watched = new Map<Element, (ratio: number, height: number) => void>();
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(
        private readonly tell: (
          entries: { intersectionRatio: number; intersectionRect: { height: number } }[],
        ) => void,
      ) {}
      observe(element: Element): void {
        watched.set(element, (intersectionRatio, height) =>
          act(() => this.tell([{ intersectionRatio, intersectionRect: { height } }])),
        );
      }
      disconnect(): void {}
    },
  );
  render(<Notice variant="warn">The folder is not there</Notice>);
  push({ content: 'The mail could not be sent', variant: 'error' });
  const see = (text: string, ratio: number, height = 40): void =>
    watched.get(screen.getByText(text).closest('.notice')!)?.(ratio, height);
  see('The folder is not there', 1);
  see('The mail could not be sent', 0.1, 4);
  await pass(10_200);
  expect(screen.queryByText('The folder is not there')).toBeNull();
  // Nobody could read the other one yet.
  await pass(60_000);
  expect(screen.getByText('The mail could not be sent')).toBeInTheDocument();
  see('The mail could not be sent', 1);
  await pass(14_800);
  expect(screen.getByText('The mail could not be sent')).toBeInTheDocument();
  await pass(400);
  expect(screen.queryByText('The mail could not be sent')).toBeNull();
  // A long one in a small window counts when a good part of it is there.
  push({ content: 'It is done' });
  see('It is done', 0.3, 90);
  await pass(5_200);
  expect(screen.queryByText('It is done')).toBeNull();
  vi.unstubAllGlobals();
});

it('stacks warnings and errors, each with its own time and its own button', async () => {
  const source = render(
    <>
      <Notice variant="warn">Needs setup</Notice>
      <Notice variant="error">Failed to save</Notice>
    </>,
  );
  source.unmount();
  await pass(9_500);
  const stack = screen.getByRole('region', { name: 'Messages' });
  for (const text of ['Needs setup', 'Failed to save'])
    expect(within(stack).getByText(text).closest('.notice')).not.toHaveClass(
      'notice-exiting',
    );
  fireEvent.click(
    within(screen.getByText('Needs setup').closest('.notice') as HTMLElement).getByRole(
      'button',
      { name: 'Dismiss message' },
    ),
  );
  await act(() => vi.advanceTimersByTime(200));
  expect(screen.queryByText('Needs setup')).toBeNull();
  // Closing one neither takes the other nor gives it more time.
  await pass(5_100);
  expect(screen.getByText('Failed to save').closest('.notice')).not.toHaveClass(
    'notice-exiting',
  );
  await pass(500);
  expect(screen.queryByText('Failed to save')).toBeNull();
});

it('does not replay or restart a notification on unrelated rerenders', async () => {
  const source = render(
    <Notice>
      <span>Imported template</span>
    </Notice>,
  );
  await act(() => vi.advanceTimersByTime(3000));
  source.rerender(
    <Notice>
      <span>Imported template</span>
    </Notice>,
  );
  expect(screen.getAllByText('Imported template')).toHaveLength(1);
  await act(() => vi.advanceTimersByTime(2000));
  await act(() => vi.advanceTimersByTime(200));
  expect(screen.queryByText('Imported template')).toBeNull();
  source.rerender(
    <Notice>
      <span>Imported template</span>
    </Notice>,
  );
  expect(screen.queryByText('Imported template')).toBeNull();
  source.rerender(
    <Notice>
      <span>New message</span>
    </Notice>,
  );
  expect(screen.getByText('New message')).toBeInTheDocument();
});

it('publishes repeated action errors after dismissal and while a prior one is visible', async () => {
  function Action(): React.JSX.Element {
    const [message, setMessage, variant, eventId] = useNoticeMessage('error');
    return (
      <>
        <button onClick={() => setMessage('Choose a project')}>Create</button>
        {message !== null && (
          <Notice variant={variant} eventId={eventId}>
            {message}
          </Notice>
        )}
      </>
    );
  }
  render(<Action />);
  fireEvent.click(screen.getByRole('button', { name: 'Create' }));
  fireEvent.click(screen.getByRole('button', { name: 'Dismiss message' }));
  await act(() => vi.advanceTimersByTime(200));
  expect(screen.queryByText('Choose a project')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Create' }));
  const dismiss = screen.getByRole('button', { name: 'Dismiss message' });
  const text = screen.getByText('Choose a project');
  dismiss.focus();
  fireEvent.click(screen.getByRole('button', { name: 'Create' }));
  // Only the text is replaced, so the live region announces it again.
  expect(screen.getByText('Choose a project')).not.toBe(text);
  expect(screen.getByText('Choose a project')).toHaveClass('notice-repeated');
  // The repeat updates the visible message in place (v0.3.2): one copy, and a
  // focused Dismiss button keeps its focus while a failing action repeats.
  expect(screen.getAllByText('Choose a project')).toHaveLength(1);
  expect(screen.getByRole('button', { name: 'Dismiss message' })).toBe(dismiss);
  expect(dismiss).toHaveFocus();
});

it('restarts the lifetime of a repeated message pushed as plain text', async () => {
  // Direct publishers (a failed save, an agent preview error) pass a string.
  act(() => useAppStore.getState().pushUiNotice({ content: 'Saved' }));
  await act(() => vi.advanceTimersByTime(4000));
  act(() => useAppStore.getState().pushUiNotice({ content: 'Saved' }));
  expect(screen.getAllByText('Saved')).toHaveLength(1);
  expect(useAppStore.getState().uiNotices.map((n) => n.revision ?? 0)).toEqual([1]);
  await act(() => vi.advanceTimersByTime(4000));
  expect(screen.getAllByText('Saved')).toHaveLength(1);
  // Five seconds after the repeat it leaves, then slides out.
  await act(() => vi.advanceTimersByTime(1000));
  await act(() => vi.advanceTimersByTime(250));
  expect(screen.queryByText('Saved')).toBeNull();
});

it('keeps different messages stacked while replacing an identical one', () => {
  const source = render(
    <>
      <Notice variant="warn" eventId={1}>
        No saved project knowledge yet.
      </Notice>
      <Notice variant="error">Failed to save</Notice>
    </>,
  );
  source.rerender(
    <>
      <Notice variant="warn" eventId={2}>
        No saved project knowledge yet.
      </Notice>
      <Notice variant="error">Failed to save</Notice>
    </>,
  );
  const stack = screen.getByRole('region', { name: 'Messages' });
  expect(within(stack).getAllByText('No saved project knowledge yet.')).toHaveLength(1);
  expect(within(stack).getByText('Failed to save')).toBeInTheDocument();
  // The same text as a different severity is a different message.
  source.rerender(
    <>
      <Notice variant="error" eventId={3}>
        No saved project knowledge yet.
      </Notice>
      <Notice variant="error">Failed to save</Notice>
    </>,
  );
  expect(within(stack).getAllByText('No saved project knowledge yet.')).toHaveLength(2);
});

it('removes an exiting notice when its slide finishes and dismisses only once', async () => {
  const dismiss = vi.fn();
  render(<Notice onDismiss={dismiss}>Saved once</Notice>);
  await act(() => vi.advanceTimersByTime(5000));
  const notice = screen.getByText('Saved once').closest('.notice') as HTMLElement;
  // React detects the prefixed animation event in jsdom; exercise both surfaces.
  for (const type of ['animationend', 'webkitAnimationEnd']) {
    const event = new Event(type, { bubbles: true });
    Object.defineProperty(event, 'animationName', { value: 'notice-exit' });
    fireEvent(notice, event);
  }
  expect(screen.queryByText('Saved once')).toBeNull();
  expect(dismiss).toHaveBeenCalledTimes(1);
  await act(() => vi.advanceTimersByTime(1000));
  expect(dismiss).toHaveBeenCalledTimes(1);
});

it("keeps an owner's message when the same message comes back after a remount", () => {
  // fail → clear → fail again: the second <Notice> instance updates the visible
  // message, and the first, unmounted instance must not clear the owner.
  function Owner(): React.JSX.Element {
    const [error, setError] = useState<string | null>(null);
    return (
      <>
        <button onClick={() => setError('Boom')}>Fail</button>
        <button onClick={() => setError(null)}>Clear</button>
        <span data-testid="owner">{error ?? 'none'}</span>
        {error !== null && (
          <Notice variant="error" onDismiss={() => setError(null)}>
            {error}
          </Notice>
        )}
      </>
    );
  }
  render(<Owner />);
  fireEvent.click(screen.getByRole('button', { name: 'Fail' }));
  fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
  fireEvent.click(screen.getByRole('button', { name: 'Fail' }));
  expect(screen.getByTestId('owner')).toHaveTextContent('Boom');
  const stack = screen.getByRole('region', { name: 'Messages' });
  expect(within(stack).getAllByText('Boom')).toHaveLength(1);
});

it('stays calm when the computer only has an older version', async () => {
  const { computerMessage } = await import('../lib/lookout');
  render(
    <Notice inline variant="error">
      {computerMessage(new Error('This action requires the desktop app.'))}
    </Notice>,
  );
  const said = screen.getByRole('status');
  expect(said).toHaveTextContent('The computer has an older version of Orchevia.');
  expect(said).not.toHaveClass('error');
});

it('stays calm about an older version in every language', async () => {
  const { computerMessage, OLDER_COMPUTER } = await import('../lib/lookout');
  const { setLanguage, setWordsForTests, shown } = await import('../lib/language');
  await setLanguage('de');
  setWordsForTests('de', { [OLDER_COMPUTER]: 'Der Computer hat eine ältere Version.' });
  try {
    const error = computerMessage(new Error('This action requires the desktop app.'));
    render(
      <Notice inline variant="error">
        {shown(error)}
      </Notice>,
    );
    const said = screen.getByRole('status');
    expect(said).toHaveTextContent('Der Computer hat eine ältere Version.');
    expect(said).not.toHaveClass('error');
  } finally {
    setWordsForTests('de', null);
    await setLanguage('en');
  }
});
