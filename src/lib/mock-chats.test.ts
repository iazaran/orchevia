import { beforeEach, expect, it } from 'vitest';
import { __setMockBackendForTests } from './backend';

/** The preview behaves as the core (`chats/tests`), so the screens are tested with the truth. */
type Mock = ReturnType<typeof __setMockBackendForTests>;
let backend: Mock;
const letter = (name: string, text: string, more = {}): string =>
  backend.messageArrives({ app: 'telegram', account: 'Shop', name, text, ...more });

beforeEach(async () => {
  backend = __setMockBackendForTests();
  for (const chat of await backend.listChats()) await backend.deleteChat(chat.id);
});

it('keeps one conversation for each person, with every message', async () => {
  const anna = letter('Anna', 'Hello');
  expect(letter('Anna', 'Are you open?')).toBe(anna);
  expect(letter('Ben', 'Hi')).not.toBe(anna);
  const opened = await backend.openChat(anna, 50);
  expect(opened?.messages.map(({ text }) => text)).toEqual(['Hello', 'Are you open?']);
  expect(opened?.chat).toMatchObject({ unread: 2, state: 'open', needsYou: false });
  await backend.chatSeen(anna);
  expect((await backend.openChat(anna, 50))?.chat.unread).toBe(0);
  // Only the newest ones.
  expect((await backend.openChat(anna, 1))?.messages).toHaveLength(1);
  expect(await backend.openChat('c0', 50)).toBeNull();
});

it('finds a conversation by a name, the service or a word of any message', async () => {
  const anna = letter('Anna', 'Ist die ÜBERGABE fertig?');
  letter('Anna', 'Danke');
  letter('Ben', 'Hi', { title: '#orders' });
  const found = async (words: string): Promise<string[]> =>
    (await backend.listChats(undefined, words)).map(({ name }) => name);
  expect(await found(' übergabe ')).toEqual(['Anna']);
  expect(await found('#ORDERS')).toEqual(['Ben']);
  expect((await found('telegram')).sort()).toEqual(['Anna', 'Ben']);
  expect(await found('100%')).toEqual([]);
  expect(await backend.listChats(1)).toHaveLength(1);
  // What a note says is only for the person.
  await backend.setChatState(anna, 'person');
  expect(await found('handed over')).toEqual([]);
});

it('counts as seen only what the page showed', async () => {
  const anna = letter('Anna', 'Hello');
  const shown = (await backend.openChat(anna, 50))?.messages.at(-1)?.id ?? 0;
  letter('Anna', 'One more thing');
  await backend.chatSeen(anna, shown);
  const now = async (): Promise<[number, number | undefined]> => {
    const [chat] = await backend.listChats();
    return [chat?.unread ?? 0, chat?.newest];
  };
  expect(await now()).toEqual([1, shown + 1]);
  await backend.chatSeen(anna, shown + 1);
  // A late word about an older one changes nothing, and nobody can see ahead.
  await backend.chatSeen(anna, shown);
  expect((await now())[0]).toBe(0);
  await backend.chatSeen(anna, 9_999);
  letter('Anna', 'And another');
  expect((await now())[0]).toBe(1);
});

it('puts who needs a person first, until an answer by hand', async () => {
  const anna = letter('Anna', 'I want my money back');
  letter('Ben', 'Are you open?');
  await backend.setChatState(anna, 'person');
  const needs = async (): Promise<(string | boolean)[][]> =>
    (await backend.listChats()).map(({ name, needsYou }) => [name, needsYou]);
  expect(await needs()).toEqual([
    ['Anna', true],
    ['Ben', false],
  ]);
  await backend.chatSeen(anna);
  expect((await needs())[0]).toEqual(['Anna', true]);
  await backend.answerChat(anna, 'Here it is.', null);
  expect((await needs()).every(([, needsYou]) => needsYou === false)).toBe(true);
  letter('Anna', 'Thank you, one more question');
  expect((await needs())[0]).toEqual(['Anna', true]);
});

it('makes a conversation mine with my first answer, and gives it back when I say so', async () => {
  const anna = letter('Anna', 'Hello');
  await backend.answerChat(anna, 'Hello Anna', null);
  expect((await backend.listChats())[0]).toMatchObject({
    state: 'person',
    lastWay: 'out',
  });
  expect(await backend.setChatState(anna, 'open')).toBe(true);
  expect((await backend.listChats())[0]?.state).toBe('open');
  expect(await backend.setChatState('c0', 'open')).toBe(false);
  await expect(backend.answerChat(anna, '  ', null)).rejects.toThrow(
    'Write an answer first.',
  );
  expect(await backend.deleteChat(anna)).toBe(true);
  expect(await backend.listChats()).toEqual([]);
});
