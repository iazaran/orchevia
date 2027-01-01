/**
 * Conversations with the people who write to a business on Slack, WhatsApp,
 * Telegram, Discord or Microsoft Teams (v1.5.0). Mirrors `chats.rs`; what a
 * step does with them is in `business-apps.json` like every other action.
 */
import { businessApp, MESSAGE_APPS, type BusinessApp } from './business-apps';

/** Who answers: a workflow, or the person who took it over. */
export type ChatState = 'open' | 'person';
/** A note is only for the person, such as why they have to answer. */
export type MessageWay = 'in' | 'out' | 'note';

export interface ChatFile {
  name: string;
  kind?: string;
  size?: number;
  from?: string;
  /** Where it is on the computer, once it was fetched. */
  path?: string;
}

/** One conversation, as the list shows it. */
export interface Chat {
  id: string;
  /** The id of the app, such as `telegram`, and the name of the connection. */
  app: string;
  account: string;
  /** The customer. */
  name: string;
  /** The channel or group. Empty for a private conversation. */
  title: string;
  direct: boolean;
  state: ChatState;
  /** Why a person has to answer. */
  reason?: string;
  lastAt: string;
  lastText: string;
  lastWay: MessageWay;
  unread: number;
  /** The number of its newest message, so that a page knows when to read it
   * again. */
  newest?: number;
  /** The person has to answer and has not done so yet. */
  needsYou: boolean;
  /** The run that works on it now, and whether it waits for a yes. */
  runId?: string;
  waits: boolean;
}

export interface ChatMessage {
  id: number;
  way: MessageWay;
  sender: string;
  text: string;
  files: ChatFile[];
  at: string;
  runId?: string;
}

export interface OpenedChat {
  chat: Chat;
  messages: ChatMessage[];
  /** There are older ones than these. */
  more: boolean;
  /** Why an answer cannot go out now, such as the 24 hours of WhatsApp. */
  closed?: string;
}

/** An answer that the person has not sent yet. */
export interface ChatDraft {
  text: string;
  /** A file on this computer. */
  file: string | null;
}

/** How many conversations the list asks for, and how many more each time. */
export const CHATS_AT_ONCE = 200;

/** How the collecting goes for one connection. */
export interface ChatLine {
  app: string;
  account: string;
  problem?: string;
  lookedAt?: string;
}

export interface ChatRoom {
  id: string;
  name: string;
}

/** What the person copies to Meta or Microsoft for a connection. */
export interface ReceiverDoor {
  app: string;
  account: string;
  address: string;
  /** The word that Meta asks for. Empty for Microsoft. */
  word: string;
}

/** The connection that a start reads from. */
export interface MessageSource {
  app: string;
  account: string;
}

export interface ReceiverInfo {
  address: string;
  doors: ReceiverDoor[];
}

/** The ready workflows that start when a message arrives. */
export const MESSAGE_TEMPLATES = [
  'answer-messages',
  'requests-from-messages',
  'reply-when-closed',
] as const;

/** The name of a service for people. */
export const serviceName = (app: string): string => businessApp(app)?.name ?? app;

/** Meta and Microsoft bring messages only to a public address. Mirrors
 * `Service::needs_receiver`. */
export const needsReceiver = (app: BusinessApp): boolean =>
  app.id === 'whatsapp' || app.id === 'teams';

/** Services with channels to choose from. The others have only what wrote. */
export const hasRooms = (app: string): boolean => app === 'slack' || app === 'discord';

/** It takes files from a program. Mirrors `Service::largest_file`. */
export const takesFiles = (app: string): boolean =>
  MESSAGE_APPS.some(
    (one) =>
      one.id === app &&
      one.actions.some(
        ({ id, fields }) =>
          id === 'send-message' && fields.some(({ name }) => name === 'file'),
      ),
  );

/** “Anna Sample in #orders”, or the service when nobody is named. */
export function chatName(chat: Pick<Chat, 'app' | 'name' | 'title'>): string {
  if (chat.name === '') return chat.title === '' ? serviceName(chat.app) : chat.title;
  return chat.title === '' ? chat.name : `${chat.name} · ${chat.title}`;
}

/** How many of them wait for the person. Having looked at one is no answer. */
export const waitingChats = (chats: readonly Chat[]): number =>
  chats.filter(({ needsYou }) => needsYou).length;

/** The link that adds a bot of Discord to a server, with the rights that the
 * actions need (`discord.rs`). Null when the connection does not know its id. */
export function discordInvite(bot: string | undefined): string | null {
  return bot !== undefined && /^\d{15,21}$/.test(bot)
    ? `https://discord.com/oauth2/authorize?client_id=${bot}&scope=bot&permissions=274878008320`
    : null;
}

/** The page where the person makes the token for the receiver, with the rights
 * filled in (`receiver.rs`). */
export const RECEIVER_TOKEN_LINK =
  'https://dash.cloudflare.com/profile/api-tokens?permissionGroupKeys=%5B%7B%22key%22%3A%22workers_scripts%22%2C%22type%22%3A%22edit%22%7D%2C%7B%22key%22%3A%22account_settings%22%2C%22type%22%3A%22read%22%7D%5D&accountId=%2A&zoneId=all&name=Orchevia%20receiver';
