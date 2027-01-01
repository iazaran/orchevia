import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as access from '../lib/backend';
import { __setMockBackendForTests } from '../lib/backend';
import { CHATS_AT_ONCE } from '../lib/chats';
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
    chatsMost: CHATS_AT_ONCE,
    chatDrafts: {},
    uiNotices: [],
    watchers: [],
    openChat: '',
    automationsCurrent: true,
    view: 'conversations',
  });
});

afterEach(() => {
  vi.restoreAllMocks();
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

const open = async (id: string, name: string): Promise<void> => {
  act(() => useAppStore.getState().setOpenChat(id));
  await screen.findByRole('heading', { name });
};
const answer = (): HTMLElement => screen.getByRole('textbox', { name: 'Your answer' });

it('keeps what is written but not sent, in every conversation', async () => {
  const user = userEvent.setup();
  const anna = letter('Anna', 'Where is my order?');
  const ben = letter('Ben', 'Are you open?');
  await show();
  await open(anna, 'Anna');
  await user.type(answer(), 'I look for it');
  await open(ben, 'Ben');
  expect(answer()).toHaveValue('');
  await user.type(answer(), 'Yes');
  await open(anna, 'Anna');
  expect(answer()).toHaveValue('I look for it');

  // What is written while an answer goes out is the next one.
  let goes = (): void => undefined;
  const send = backend.answerChat.bind(backend);
  vi.spyOn(backend, 'answerChat').mockImplementationOnce(async (...given) => {
    await new Promise<void>((done) => {
      goes = done;
    });
    return send(...given);
  });
  await user.click(screen.getByRole('button', { name: 'Send' }));
  expect(screen.getByRole('button', { name: 'Sending…' })).toBeDisabled();
  await user.type(answer(), 'It is in the shop.');
  act(() => goes());
  await waitFor(() => expect(said()).toEqual(['Where is my order?', 'I look for it']));
  expect(answer()).toHaveValue('It is in the shop.');
  await open(ben, 'Ben');
  expect(answer()).toHaveValue('Yes');
});

it('gives an answer back that could not go out, also on another page', async () => {
  const user = userEvent.setup();
  const anna = letter('Anna', 'Where is my order?');
  const ben = letter('Ben', 'Are you open?');
  await show();
  await open(anna, 'Anna');
  let fails = (): void => undefined;
  vi.spyOn(backend, 'answerChat').mockImplementation(
    () =>
      new Promise((_done, failed) => {
        fails = () => failed(new Error('Telegram did not answer.'));
      }),
  );
  await user.type(answer(), 'I look for it');
  await user.click(screen.getByRole('button', { name: 'Send' }));
  await user.type(answer(), 'One moment');
  act(() => fails());
  expect(await screen.findByText('Telegram did not answer.')).toBeInTheDocument();
  expect(answer()).toHaveValue('I look for it\nOne moment');

  await user.click(screen.getByRole('button', { name: 'Send' }));
  await open(ben, 'Ben');
  act(() => fails());
  await waitFor(() =>
    expect(useAppStore.getState().uiNotices.map(({ content }) => content)).toEqual([
      'There is a problem with your answer to Anna: Telegram did not answer.',
    ]),
  );
  await open(anna, 'Anna');
  expect(answer()).toHaveValue('I look for it\nOne moment');
});

it('counts as read only what stood on the page', async () => {
  const anna = letter('Anna', 'Hello');
  await show();
  const read = backend.openChat.bind(backend);
  const seen = vi.spyOn(backend, 'chatSeen');
  vi.spyOn(backend, 'openChat').mockImplementationOnce(async (...given) => {
    const found = await read(...given);
    // It arrives after the page was read, and before the page says so.
    letter('Anna', 'Is anybody there?');
    return found;
  });
  await open(anna, 'Anna');
  await waitFor(() => expect(said()).toEqual(['Hello', 'Is anybody there?']));
  await waitFor(() => expect(useAppStore.getState().chats[0]?.unread).toBe(0));
  const upTo = seen.mock.calls.map(([, newest]) => newest ?? 0);
  expect(upTo).toHaveLength(2);
  expect(upTo[1]).toBeGreaterThan(upTo[0] ?? 0);
});

it('leads back to the list, or tries again, when a conversation cannot be read', async () => {
  const user = userEvent.setup();
  const anna = letter('Anna', 'Hello');
  await show();
  const read = vi
    .spyOn(backend, 'openChat')
    .mockRejectedValue(new Error('The computer does not answer.'));
  act(() => useAppStore.getState().setOpenChat(anna));
  // Also while it is not there yet, the phone has a way back.
  expect(
    screen.getByRole('button', { name: 'Back to the conversations' }),
  ).toBeInTheDocument();
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'The computer does not answer.',
  );
  await user.click(screen.getByRole('button', { name: 'Back to the conversations' }));
  expect(useAppStore.getState().openChat).toBe('');

  act(() => useAppStore.getState().setOpenChat(anna));
  await screen.findByRole('alert');
  read.mockRestore();
  await user.click(screen.getByRole('button', { name: 'Try again' }));
  expect(await screen.findByRole('heading', { name: 'Anna' })).toBeInTheDocument();
  expect(said()).toEqual(['Hello']);
});

it('finds and shows also those who are not in the first part of the list', async () => {
  const user = userEvent.setup();
  letter('Zoe', 'The blue LAMP is broken');
  letter('Zoe', 'Hello?');
  for (let guest = 1; guest <= 8; guest += 1) letter(`Guest ${String(guest)}`, 'Hi');
  // Times of the same moment would leave the order open.
  const kept = backend.listChats.bind(backend);
  vi.spyOn(backend, 'listChats').mockImplementation(async (most, find) => {
    const all = await kept(undefined, find);
    const zoe = all.filter(({ name }) => name === 'Zoe');
    return [...all.filter(({ name }) => name !== 'Zoe'), ...zoe].slice(0, most);
  });
  useAppStore.setState({ chatsMost: 8 });
  await show();
  const names = (): (string | null)[] =>
    [...document.querySelectorAll('.chat-row strong')].map((one) => one.textContent);
  expect(names()).toHaveLength(8);
  expect(names()).not.toContain('Zoe');
  // A word of an earlier message, in the letters of the person.
  const search = screen.getByRole('searchbox', { name: 'Search conversations' });
  await user.type(search, 'lamp');
  expect(screen.getByText('Searching…')).toBeInTheDocument();
  await waitFor(() => expect(names()).toEqual(['Zoe']));
  await user.clear(search);
  await user.type(search, 'nothing of that');
  expect(await screen.findByText('No conversation fits.')).toBeInTheDocument();
  await user.clear(search);
  await user.click(screen.getByRole('button', { name: 'Show more conversations' }));
  await waitFor(() => expect(names()).toHaveLength(9));
  expect(screen.queryByRole('button', { name: 'Show more conversations' })).toBeNull();
});

it('shows a browser that may only look nothing to press, and marks nothing as read', async () => {
  const anna = letter('Anna', 'Hello');
  vi.spyOn(access, 'mayRun').mockReturnValue(false);
  const seen = vi.spyOn(backend, 'chatSeen');
  await show();
  await open(anna, 'Anna');
  expect(screen.queryByRole('textbox', { name: 'Your answer' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'I answer myself' })).toBeNull();
  expect(seen).not.toHaveBeenCalled();
});
