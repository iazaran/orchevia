/**
 * Conversations without the services: made-up people write, and nothing is ever
 * sent. Behaves as `chats.rs` of `orchevia-core`.
 */
import {
  MESSAGE_APPS,
  isOwnApp,
  type AppConnection,
  type AppDeed,
  type BusinessApp,
} from './business-apps';
import {
  needsReceiver,
  serviceName,
  takesFiles,
  type Chat,
  type ChatFile,
  type ChatLine,
  type ChatMessage,
  type ChatRoom,
  type ChatState,
  type MessageWay,
  type OpenedChat,
  type ReceiverInfo,
} from './chats';
import type { ChatRule } from './scheduler';
import { mentions, outsideText } from './watch';

const CHATS = 'chats.list';
const RECEIVER = 'chats.receiver';
/** The conversation of examples and rehearsals. Nothing is sent to it. */
const EXAMPLE = 'example';
const DAY = 24 * 3_600_000;
const MAX_HISTORY = 6_000;
/** The same words as `CLOSED` in `services.rs`. */
const CLOSED =
  'WhatsApp lets a business write freely only within 24 hours after the last message of the customer. Now only a message that Meta approved as a template can go out.';

interface StoredMessage extends ChatMessage {
  /** Empty: no workflow has taken it yet. */
  taken: string;
  mentioned?: boolean;
}

interface StoredChat {
  id: string;
  app: string;
  account: string;
  name: string;
  title: string;
  /** The number of the channel in the service. */
  channel: string;
  direct: boolean;
  state: ChatState;
  reason: string;
  seen: number;
  lastAt: string;
  /** The automation whose workflow worked here last. */
  watcher?: string;
  messages: StoredMessage[];
}

type Row = Record<string, unknown>;

/** What a made-up person writes. */
export interface Arriving {
  app: string;
  account: string;
  name: string;
  text: string;
  /** A channel, such as `#orders`. Absent: a private conversation. */
  title?: string;
  mentioned?: boolean;
  files?: ChatFile[];
}

interface Host {
  get: (key: string) => string | undefined;
  set: (key: string, value: string) => void;
  connections: () => AppConnection[];
  /** The run that works on this conversation now. */
  runOf: (chat: string) => { id: string; waits: boolean } | undefined;
  /** A line in the Inbox. */
  tell: (title: string, body: string, runId?: string) => void;
  now?: () => number;
}

/** What is there when somebody connects a service in the preview. */
const SAMPLES: readonly {
  name: string;
  ago: number;
  state: ChatState;
  reason: string;
  lines: readonly [MessageWay, string][];
}[] = [
  {
    name: 'Anna Sample',
    ago: 25,
    state: 'person',
    reason: 'Wants a refund for an order that is broken.',
    lines: [
      ['in', 'Hello, my lamp arrived today and the glass is broken.'],
      ['out', 'I am sorry to hear that. Can you tell me the number of your order?'],
      ['in', 'It is 4471. I would like my money back, please.'],
      ['note', 'Wants a refund for an order that is broken.'],
    ],
  },
  {
    name: 'Ben Sample',
    ago: 90,
    state: 'open',
    reason: '',
    lines: [
      ['in', 'Are you open on Saturday?'],
      ['out', 'Yes, on Saturday we are open from 10:00 to 16:00.'],
      ['in', 'Great, thank you!'],
    ],
  },
];

/** The hours since somebody answered here, 9999 when nobody did. */
function hoursSince(chat: StoredChat): number {
  const last = chat.messages.filter(({ way }) => way === 'out').at(-1);
  if (last === undefined) return 9999;
  const hours = Math.floor((Date.now() - Date.parse(last.at)) / 3_600_000);
  return Math.min(Math.max(hours, 0), 9999);
}

export class MockChats {
  constructor(private readonly host: Host) {}

  private now(): number {
    return this.host.now?.() ?? Date.now();
  }

  private kept(): StoredChat[] {
    return JSON.parse(this.host.get(CHATS) ?? '[]') as StoredChat[];
  }

  private keep(all: StoredChat[]): void {
    this.host.set(CHATS, JSON.stringify(all));
  }

  private change(id: string, by: (chat: StoredChat) => void): boolean {
    const all = this.kept();
    const chat = all.find((one) => one.id === id);
    if (chat === undefined) return false;
    by(chat);
    this.keep(all);
    return true;
  }

  private nextId(all: readonly StoredChat[]): number {
    return Math.max(0, ...all.flatMap((one) => one.messages.map(({ id }) => id))) + 1;
  }

  private shown(chat: StoredChat): Chat {
    const last = chat.messages.filter(({ way }) => way !== 'note').at(-1);
    const run = this.host.runOf(chat.id);
    // What a workflow sent in the meantime is no answer of the person.
    const own = chat.messages.filter(
      ({ way, runId }) => way !== 'out' || runId === undefined,
    );
    return {
      id: chat.id,
      app: chat.app,
      account: chat.account,
      name: chat.name,
      title: chat.title,
      direct: chat.direct,
      state: chat.state,
      ...(chat.reason !== '' && { reason: chat.reason }),
      lastAt: chat.lastAt,
      lastText: last?.text ?? '',
      lastWay: last?.way ?? 'in',
      unread: chat.messages.filter(({ way, id }) => way === 'in' && id > chat.seen)
        .length,
      newest: Math.max(0, ...chat.messages.map(({ id }) => id)),
      needsYou: chat.state === 'person' && own.at(-1)?.way !== 'out',
      ...(run !== undefined && { runId: run.id }),
      waits: run?.waits === true,
    };
  }

  private closed(chat: StoredChat): string {
    if (!chat.app.startsWith('whatsapp')) return '';
    const last = chat.messages.filter(({ way }) => way === 'in').at(-1);
    return last !== undefined && this.now() - Date.parse(last.at) < DAY - 60_000
      ? ''
      : CLOSED;
  }

  /** Those that wait for a person come first, then the last one. With words only
   * those that have them in a name, the service or any message. */
  list(find = ''): Chat[] {
    const words = find.trim().toLowerCase();
    const fits = (text: string): boolean => text.toLowerCase().includes(words);
    return this.kept()
      .filter(
        (chat) =>
          chat.state === 'person' || chat.messages.some(({ way }) => way === 'in'),
      )
      .filter(
        (chat) =>
          fits(`${chat.name} ${chat.title}`) ||
          fits(serviceName(chat.app)) ||
          chat.messages.some(
            ({ way, sender, text }) => way !== 'note' && (fits(sender) || fits(text)),
          ),
      )
      .map((chat) => this.shown(chat))
      .sort(
        (a, b) =>
          Number(b.needsYou) - Number(a.needsYou) || b.lastAt.localeCompare(a.lastAt),
      );
  }

  open(id: string, most: number): OpenedChat | null {
    const chat = this.kept().find((one) => one.id === id);
    if (chat === undefined) return null;
    const closed = this.closed(chat);
    return {
      chat: this.shown(chat),
      messages: chat.messages
        .slice(-most)
        .map(({ taken: _taken, mentioned: _mentioned, ...message }) => message),
      more: chat.messages.length > most,
      ...(closed !== '' && { closed }),
    };
  }

  /** Up to this message, or all of them. */
  seen(id: string, newest = Infinity): void {
    this.change(id, (chat) => {
      const last = Math.max(0, ...chat.messages.map((one) => one.id));
      chat.seen = Math.max(chat.seen, Math.min(newest, last));
    });
  }

  /** Take it over, or give it back. What came meanwhile starts nothing. */
  setState(id: string, state: ChatState, reason = ''): boolean {
    let changed = false;
    this.change(id, (chat) => {
      changed = chat.state !== state || chat.reason !== reason;
      chat.state = state;
      chat.reason = reason;
      for (const message of chat.messages)
        if (message.taken === '') message.taken = 'person';
    });
    return changed;
  }

  delete(id: string): boolean {
    const all = this.kept();
    const rest = all.filter((one) => one.id !== id);
    this.keep(rest);
    return rest.length < all.length;
  }

  private note(
    id: string,
    way: MessageWay,
    text: string,
    files: ChatFile[] = [],
    runId?: string,
  ): number {
    const number = this.nextId(this.kept());
    const at = new Date(this.now()).toISOString();
    this.change(id, (chat) => {
      chat.messages.push({
        id: number,
        way,
        sender: '',
        text,
        files,
        at,
        taken: 'own',
        ...(runId !== undefined && { runId }),
      });
      chat.lastAt = at;
    });
    return number;
  }

  /** By hand: the conversation then belongs to the person. */
  answer(id: string, text: string, file: string | null): void {
    const chat = this.kept().find((one) => one.id === id);
    if (chat === undefined) throw new Error('This conversation is not there any more.');
    const closed = this.closed(chat);
    if (closed !== '') throw new Error(closed);
    if (text.trim() === '' && (file ?? '') === '')
      throw new Error('Write an answer first.');
    if ((file ?? '') !== '' && !takesFiles(chat.app))
      throw new Error(
        `${serviceName(chat.app)} takes no files from a program. Put the file online and write its address into the message.`,
      );
    const name = file?.split('/').at(-1) ?? '';
    this.note(id, 'out', text.trim(), name === '' ? [] : [{ name, path: file ?? '' }]);
    this.setState(id, 'person');
    this.seen(id);
  }

  lines(): ChatLine[] {
    return this.messageConnections().map(({ app, name }) => ({
      app,
      account: name,
      lookedAt: new Date(this.now()).toISOString(),
    }));
  }

  private messageConnections(): AppConnection[] {
    return this.host
      .connections()
      .filter((one) => MESSAGE_APPS.some(({ id }) => id === one.app));
  }

  rooms(app: string, account: string): ChatRoom[] {
    const known = this.kept()
      .filter((chat) => chat.app === app && chat.account === account && !chat.direct)
      .map((chat) => ({ id: chat.channel, name: chat.title }));
    const own =
      app === 'slack' || app === 'discord'
        ? [
            { id: 'C0SAMPLE1', name: '#orders' },
            { id: 'C0SAMPLE2', name: '#support' },
          ]
        : [];
    return [...own, ...known.filter((one) => !own.some(({ id }) => id === one.id))].sort(
      (a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()),
    );
  }

  /** Two sample people, so that there is something to look at. */
  connected(app: string, account: string): void {
    const all = this.kept();
    // One set of made-up customers is enough to see how it works.
    if (all.length > 0) return;
    SAMPLES.forEach((sample, at) => {
      const last = this.now() - sample.ago * 60_000;
      const from = this.nextId(all);
      all.push({
        id: this.newId(),
        app,
        account,
        name: sample.name,
        title: '',
        channel: `sample-${String(at + 1)}`,
        direct: true,
        state: sample.state,
        reason: sample.reason,
        seen: sample.state === 'person' ? 0 : from + 9,
        lastAt: new Date(last).toISOString(),
        messages: sample.lines.map(([way, text], place) => ({
          id: from + place,
          way,
          sender: way === 'in' ? sample.name : '',
          text,
          files: [],
          at: new Date(
            last - (sample.lines.length - 1 - place) * 4 * 60_000,
          ).toISOString(),
          taken: 'none',
        })),
      });
    });
    this.keep(all);
  }

  /** The connection is gone, and its conversations go with it. */
  forget(app: string, account: string): void {
    this.keep(this.kept().filter((chat) => chat.app !== app || chat.account !== account));
  }

  private newId(): string {
    return `c${crypto.randomUUID().replaceAll('-', '').slice(0, 20)}`;
  }

  /** Somebody writes. Returns the conversation. */
  arrive(letter: Arriving): string {
    const all = this.kept();
    const title = letter.title ?? '';
    let chat = all.find(
      (one) =>
        one.app === letter.app &&
        one.account === letter.account &&
        one.name === letter.name &&
        one.title === title,
    );
    const at = new Date(this.now()).toISOString();
    const number = this.nextId(all);
    if (chat === undefined) {
      const room = this.rooms(letter.app, letter.account).find(
        (one) => one.name === title,
      );
      chat = {
        id: this.newId(),
        app: letter.app,
        account: letter.account,
        name: letter.name,
        title,
        channel: room?.id ?? (title === '' ? `person-${letter.name}` : title),
        direct: title === '',
        state: 'open',
        reason: '',
        seen: 0,
        lastAt: at,
        messages: [],
      };
      all.push(chat);
    }
    const person = chat.state === 'person';
    const unseen = chat.messages.some(({ id, way }) => way === 'in' && id > chat.seen);
    chat.messages.push({
      id: number,
      way: 'in',
      sender: letter.name,
      text: letter.text,
      files: letter.files ?? [],
      at,
      taken: person ? 'person' : '',
      ...(letter.mentioned === true && { mentioned: true }),
    });
    chat.lastAt = at;
    this.keep(all);
    if (person && !unseen)
      this.host.tell(
        `New message from ${letter.name} on ${serviceName(letter.app)}`,
        letter.text || 'A file',
      );
    return chat.id;
  }

  /** What waits for a watcher with this rule: the inputs of its run, and the
   * function that says which run took them. */
  waiting(
    rule: ChatRule,
    words: string | undefined,
    watcher: string,
  ): { inputs: Record<string, string>; took: (run: string) => void }[] {
    return this.kept().flatMap((chat) => {
      const news = chat.messages.filter(({ taken }) => taken === '');
      if (
        news.length === 0 ||
        chat.app !== rule.app ||
        chat.account !== rule.account ||
        this.host.runOf(chat.id) !== undefined
      )
        return [];
      // What follows is for the automation that answered last.
      const known = chat.watcher === watcher;
      const named = news.some(({ mentioned }) => mentioned === true);
      const place =
        rule.channel !== undefined
          ? chat.channel === rule.channel && (rule.from === 'all' || named || known)
          : rule.from === 'all' ||
            chat.direct ||
            (rule.from === 'mentions' && (named || known));
      if (!place || !(known || news.some(({ text }) => mentions(text, words)))) return [];
      const first = news[0]?.id ?? 0;
      const files = news.flatMap((one) => one.files.map(({ path }) => path ?? ''));
      const text = news.map((one) => one.text.trim()).filter(Boolean);
      return [
        {
          inputs: {
            chatId: chat.id,
            chatApp: serviceName(chat.app),
            chatFrom: outsideText(chat.name || chat.title) || '(unknown sender)',
            chatText: outsideText(text.join('\n')) || '(only files)',
            chatHistory:
              outsideText(this.history(chat, first)) || '(this is the first message)',
            chatFiles: JSON.stringify(files.filter((path) => path !== '')),
            chatLastAnswer: String(hoursSince(chat)),
          },
          took: (run: string) => {
            this.change(chat.id, (one) => {
              one.watcher = watcher;
              for (const message of one.messages)
                if (message.taken === '') {
                  message.taken = `run:${run}`;
                  message.runId = run;
                }
            });
          },
        },
      ];
    });
  }

  /** What was written before, the oldest first (`chat_history`). */
  private history(chat: StoredChat, before: number): string {
    const lines: string[] = [];
    let length = 0;
    for (const message of [...chat.messages].reverse()) {
      if (message.way === 'note' || message.id >= before) continue;
      const who = message.way === 'in' ? message.sender || 'Customer' : 'We';
      const line = `${message.at.slice(0, 16).replace('T', ' ')} ${who}: ${message.text}`;
      length += line.length;
      if (length > MAX_HISTORY) break;
      lines.unshift(line);
    }
    return lines.join('\n');
  }

  // -- The app step ------------------------------------------------------------------

  /** Where a step goes: who gets it, and how it is called in an approval. */
  goes(
    app: BusinessApp,
    deed: AppDeed,
    account: string,
    values: Readonly<Record<string, string>>,
  ): { id: string; name: string; service: string; account: string; does: string } {
    const named = (
      id: string,
      service: string,
      name: string,
      with_: string,
    ): ReturnType<MockChats['goes']> => ({
      id,
      name,
      service,
      account: with_,
      does:
        deed.id === 'answer'
          ? `Answer ${name} on ${service}`
          : deed.id === 'hand-over'
            ? `Hand the conversation with ${name} over to a person`
            : `${deed.name} to ${name} on ${service}`,
    });
    if (!isOwnApp(app)) {
      const to = (values.to ?? '').trim();
      const known = this.kept().find(
        (chat) =>
          chat.app === app.id &&
          chat.account === account &&
          (chat.id === to || chat.name.toLowerCase() === to.toLowerCase()),
      );
      if (
        app.id.startsWith('whatsapp') &&
        deed.id === 'send-message' &&
        (known === undefined || this.closed(known) !== '')
      )
        throw new Error(CLOSED);
      return named(known?.id ?? '', app.name, known?.name ?? to, account);
    }
    const id = (values.conversation ?? '').trim();
    if (id === EXAMPLE) return named(id, 'Conversations', 'an example', '');
    const chat = this.kept().find((one) => one.id === id);
    if (chat === undefined)
      throw new Error(
        'This conversation is not on this computer. Start the workflow with “A message arrives”, or choose one that you find under Conversations.',
      );
    const name = chat.title === '' ? chat.name : `${chat.name} in ${chat.title}`;
    return named(id, serviceName(chat.app), name, chat.account);
  }

  /** The text with the words about the AI, on the first answer (`say_first`). */
  wording(id: string, text: string, notice: string): string {
    const chat = this.kept().find((one) => one.id === id);
    const first = !(
      chat?.messages.some(({ way, runId }) => way === 'out' && runId) ?? false
    );
    return !first || notice.trim() === '' || text.trimStart().startsWith(notice.trim())
      ? text
      : `${notice.trim()}\n\n${text.trim()}`;
  }

  /** What a step gives: one record, or a list. It changes only what is here. */
  act(
    app: BusinessApp,
    deed: AppDeed,
    account: string,
    values: Readonly<Record<string, string>>,
    runId: string,
  ): Row[] {
    const time = (at: string): string => at.slice(0, 16).replace('T', ' ');
    if (deed.id === 'list-conversations') {
      const state = values.state ?? 'all';
      return this.list()
        .filter(
          (chat) =>
            (isOwnApp(app) || (chat.app === app.id && chat.account === account)) &&
            (isOwnApp(app) && state !== 'all' ? chat.state === state : true),
        )
        .map((chat) => ({
          name: chat.title === '' ? chat.name : `${chat.name} in ${chat.title}`,
          ...(isOwnApp(app) && { kind: serviceName(chat.app) }),
          date: time(chat.lastAt),
          state: chat.state === 'person' ? 'waits for a person' : 'open',
          message: chat.lastText,
          conversation: chat.id,
        }));
    }
    const goes = this.goes(app, deed, account, values);
    if (deed.id === 'read-conversation')
      return (this.open(goes.id, 1_000)?.messages ?? [])
        .filter(({ way }) => way !== 'note')
        .map((one) => ({
          name: one.way === 'in' ? one.sender : 'We',
          date: time(one.at),
          message: one.text,
        }));
    if (deed.id === 'hand-over') {
      const reason = (values.reason ?? '').trim();
      if (goes.id !== EXAMPLE && this.setState(goes.id, 'person', reason)) {
        this.note(goes.id, 'note', reason || 'Handed over to you', [], runId);
        this.host.tell(
          `${goes.service}, ${goes.name} waits for you`,
          reason || 'Handed over to you',
          runId,
        );
      }
      return [{ name: goes.name, conversation: goes.id }];
    }
    // Nothing is sent to the conversation of an example.
    if (goes.id === EXAMPLE) return [{ name: goes.name, conversation: goes.id }];
    const chat = this.kept().find((one) => one.id === goes.id);
    if (chat !== undefined) {
      const closed = deed.id === 'answer' ? this.closed(chat) : '';
      if (closed !== '') throw new Error(closed);
      const own = chat.messages.some((one) => one.way === 'note' && one.runId === runId);
      if (chat.state === 'person' && !own)
        throw new Error(
          `You answer ${goes.name} yourself now, so the workflow sent nothing. Give it back under Conversations first if it should.`,
        );
    }
    const text =
      deed.id === 'send-template'
        ? `[${values.template ?? ''}] ${(values.values ?? '').split('\n').join(', ')}`
        : (values.text ?? '');
    const file = (values.file ?? '').split('/').at(-1) ?? '';
    const number =
      goes.id === ''
        ? 1
        : this.note(
            goes.id,
            'out',
            text.trim(),
            file === '' ? [] : [{ name: file }],
            runId,
          );
    return [
      {
        id: `sample-${String(number)}`,
        name: goes.name,
        ...(goes.id !== '' && { conversation: goes.id }),
      },
    ];
  }

  // -- The receiver ------------------------------------------------------------------

  receiver(): ReceiverInfo | null {
    const address = this.host.get(RECEIVER) ?? '';
    if (address === '') return null;
    return {
      address,
      doors: this.messageConnections()
        .filter(({ app }) =>
          MESSAGE_APPS.some((one) => one.id === app && needsReceiver(one)),
        )
        .map(({ app, name }, at) => ({
          app,
          account: name,
          address: `${address}/in/sample-${String(at + 1)}`,
          word: app === 'whatsapp' ? 'sample-word' : '',
        })),
    };
  }

  /** The preview contacts nobody: the address leads nowhere. */
  setUp(token: string): ReceiverInfo {
    if (token.trim() === '') throw new Error('Paste the token of Cloudflare.');
    if (token.includes('wrong'))
      throw new Error(
        'Cloudflare does not accept this token. Make a new one with the button and copy all of it.',
      );
    this.host.set(RECEIVER, 'https://orchevia-receiver.sample.workers.dev');
    const made = this.receiver();
    if (made === null) throw new Error('The receiver could not be saved.');
    return made;
  }

  checkReceiver(): number {
    if (this.receiver() === null) throw new Error('There is no receiver yet.');
    return 0;
  }

  removeReceiver(): void {
    this.host.set(RECEIVER, '');
  }
}
