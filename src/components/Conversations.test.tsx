import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it } from 'vitest';
import { __setMockBackendForTests } from '../lib/backend';
import { showsConversations, useAppStore } from '../store';
import { ConfirmHost } from './ConfirmDialog';
import { ConversationsView } from './Conversations';

type Mock = ReturnType<typeof __setMockBackendForTests>;
let backend: Mock;

const letter = (name: string, text: string): string =>
  backend.messageArrives({ app: 'telegram', account: 'Shop', name, text });

/** What stands in the bubbles of the open conversation. */
const said = (): string[] =>
  [...document.querySelectorAll('.chat-text')].map((one) => one.textContent);

const show = async (): Promise<void> => {
  await useAppStore.getState().refreshChats();
  render(
    <>
      <ConversationsView />
      <ConfirmHost />
    </>,
  );
};

beforeEach(async () => {
  Element.prototype.scrollIntoView = () => undefined;
  backend = __setMockBackendForTests();
  for (const chat of await backend.listChats()) await backend.deleteChat(chat.id);
  useAppStore.setState({
    chats: [],
    watchers: [],
    openChat: '',
    automationsCurrent: true,
    view: 'conversations',
  });
});

it('is in the menu for those who use messages, and for nobody else', async () => {
  useAppStore.setState({ view: 'home' });
  expect(showsConversations(useAppStore.getState())).toBe(false);
  letter('Anna', 'Hello');
  await useAppStore.getState().refreshChats();
  expect(showsConversations(useAppStore.getState())).toBe(true);
});

it('puts whoever waits at the top, and lets go after an answer', async () => {
  const user = userEvent.setup();
  const anna = letter('Anna', 'Where is my order?');
  letter('Ben', 'Thank you!');
  await backend.setChatState(anna, 'person');
  await show();
  expect(screen.getByText(/1 waits for you\./)).toBeInTheDocument();
  const rows = within(screen.getByRole('list')).getAllByRole('button');
  expect(rows[0]).toHaveTextContent('Anna');
  await user.click(rows[0]!);
  // Having read it is no answer.
  await screen.findByRole('heading', { name: 'Anna' });
  await waitFor(() => expect(useAppStore.getState().chats[0]?.unread).toBe(0));
  expect(useAppStore.getState().chats[0]?.needsYou).toBe(true);

  await user.type(screen.getByRole('textbox'), 'It arrives tomorrow.');
  await user.click(screen.getByRole('button', { name: 'Send' }));
  await waitFor(() =>
    expect(useAppStore.getState().chats.some(({ needsYou }) => needsYou)).toBe(false),
  );
  expect(screen.queryByText(/waits for you\./)).toBeNull();
  await waitFor(() =>
    expect(said()).toEqual(['Where is my order?', 'It arrives tomorrow.']),
  );
});

it('says that nothing comes in without an automation, and lets choose one', async () => {
  letter('Anna', 'Hello');
  await show();
  expect(screen.getByText(/No automation reads your messages now/)).toBeInTheDocument();
  await userEvent
    .setup()
    .click(screen.getByRole('button', { name: 'Choose what happens' }));
  expect(
    screen.getByRole('dialog', { name: 'What should happen with new messages?' }),
  ).toBeInTheDocument();
});

it('leads to the services that are connected', async () => {
  letter('Anna', 'Hello');
  await show();
  await userEvent
    .setup()
    .click(screen.getByRole('button', { name: /^Connected services/ }));
  expect(useAppStore.getState()).toMatchObject({
    view: 'apps',
    pendingSettingsSection: 'settings-messages',
  });
});

it('keeps the words of a customer as they are, and deletes only after a yes', async () => {
  const user = userEvent.setup();
  const anna = letter('Anna', 'Settings');
  await show();
  act(() => useAppStore.getState().setOpenChat(anna));
  await screen.findByRole('heading', { name: 'Anna' });
  expect(said()).toEqual(['Settings']);
  expect(document.querySelector('.chat-text')).toHaveAttribute('dir', 'auto');
  await user.click(screen.getByRole('button', { name: 'More for this conversation' }));
  await user.click(screen.getByRole('menuitem', { name: 'Delete this conversation' }));
  expect(useAppStore.getState().chats).toHaveLength(1);
  await user.click(await screen.findByRole('button', { name: 'Delete' }));
  await waitFor(() => expect(useAppStore.getState().chats).toEqual([]));
});
