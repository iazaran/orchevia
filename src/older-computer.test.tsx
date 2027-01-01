import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { StartField } from './components/BuildWithAi';
import { CommandPalette } from './components/CommandPalette';
import { KindChoice } from './components/WatcherEditor';
import { __setMockBackendForTests } from './lib/backend';
import { startInText } from './lib/build-start';
import { setMessagesAvailable } from './lib/business-apps';
import { useAppStore, viewAllowed } from './store';

/** A browser with this version works with a computer that has 1.4.3, which knows no
 * conversations. Nothing may lead to them. */
const pristine = useAppStore.getState();

beforeEach(() => {
  __setMockBackendForTests();
  useAppStore.setState(pristine, true);
});
afterEach(() => {
  setMessagesAvailable(true);
});

const entries = (): (string | undefined)[] =>
  ['conversations', 'whatsapp messages'].map((words) => {
    const { unmount } = render(
      <CommandPalette onClose={vi.fn()} onOpenWizard={vi.fn()} />,
    );
    fireEvent.change(screen.getByRole('combobox'), { target: { value: words } });
    const names = screen.getAllByRole('option').map((one) => one.textContent);
    unmount();
    return names.find((name) => /^(Conversations|Messages)/.test(name));
  });
const starts = (): string[] => {
  const { unmount } = render(
    <>
      <KindChoice onPick={vi.fn()} />
      <StartField start={{ kind: 'hand' }} disabled={false} onStart={vi.fn()} />
    </>,
  );
  const names = [...screen.getAllByRole('button'), ...screen.getAllByRole('option')].map(
    (one) => one.textContent,
  );
  unmount();
  return names.filter((name) => /a message arrives/i.test(name));
};

it('offers messages with a computer that knows them', () => {
  expect(viewAllowed('conversations')).toBe(true);
  expect(entries()).toEqual([
    expect.stringContaining('Conversations'),
    expect.stringContaining('Messages'),
  ]);
  expect(starts()).toHaveLength(2);
  expect(startInText('When a customer writes on Telegram, answer').kind).toBe('message');
});

it('offers none with an older computer, and says why where a way leads there', () => {
  setMessagesAvailable(false);
  expect(viewAllowed('conversations')).toBe(false);
  expect(entries()).toEqual([undefined, undefined]);
  expect(starts()).toEqual([]);
  expect(startInText('When a customer writes on Telegram, answer').kind).toBe('hand');

  const { setView, setPendingAutomation } = useAppStore.getState();
  setView('conversations');
  setPendingAutomation({
    kind: 'watcher',
    workflowId: 'w1',
    preset: { kind: 'newMessage' },
  });
  const now = useAppStore.getState();
  expect(now.view).not.toBe('conversations');
  expect(now.pendingAutomation).toBeNull();
  expect(new Set(now.uiNotices.map(({ content }) => content))).toEqual(
    new Set(['Conversations need a newer Orchevia on your computer. Update it there.']),
  );
  // Other starts go on as before.
  setPendingAutomation({
    kind: 'watcher',
    workflowId: 'w1',
    preset: { kind: 'newMail' },
  });
  expect(useAppStore.getState().pendingAutomation).not.toBeNull();
});
