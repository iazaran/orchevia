/** Nodes of n8n that write a message into a chat. */
import { field, inside, shortType, textOf, type N8nFileNode } from './n8n-file';

interface Chat {
  /** What the node must do to be a message. Others delete, invite or upload. */
  resources: string[];
  operations: string[];
  /** Where n8n keeps the text that it sent, in what the service answers. */
  fields: string[];
  /** The parameters that say who gets it. */
  places: string[];
}

export const CHAT = new Map<string, Chat>([
  [
    'slack',
    {
      resources: ['', 'message'],
      operations: ['', 'post'],
      fields: ['message.text', 'text'],
      places: ['channelId', 'user', 'channel'],
    },
  ],
  [
    'discord',
    {
      resources: ['', 'message'],
      operations: ['', 'send'],
      fields: ['content'],
      places: ['channelId', 'userId'],
    },
  ],
  [
    'telegram',
    {
      resources: ['', 'message'],
      operations: ['', 'sendMessage'],
      fields: ['result.text', 'text'],
      places: ['chatId'],
    },
  ],
  [
    'mattermost',
    {
      resources: ['', 'message'],
      operations: ['', 'post'],
      fields: ['message'],
      places: ['channelId'],
    },
  ],
  [
    'microsoftTeams',
    {
      resources: ['', 'channelMessage', 'chatMessage'],
      operations: ['', 'create'],
      fields: ['body.content'],
      places: ['channelId', 'chatId'],
    },
  ],
]);

const raw = ({ parameters: p }: N8nFileNode): string =>
  textOf(p.text) || textOf(p.content) || textOf(p.message);

export function isChatMessage(node: N8nFileNode): boolean {
  const chat = CHAT.get(shortType(node.type));
  return (
    chat !== undefined &&
    chat.resources.includes(textOf(node.parameters.resource)) &&
    chat.operations.includes(textOf(node.parameters.operation)) &&
    raw(node) !== ''
  );
}

/** The text of the message, and what n8n sends besides it. */
export function chatText(node: N8nFileNode): { text: string; notes: string[] } {
  const p = node.parameters;
  const short = shortType(node.type);
  const notes: string[] = [];
  if (
    (short === 'slack' &&
      node.version >= 2 &&
      inside(p, 'otherOptions', 'includeLinkToWorkflow') !== false) ||
    (short === 'telegram' &&
      inside(p, 'additionalFields', 'appendAttribution') !== false) ||
    (short === 'microsoftTeams' &&
      inside(p, 'options', 'includeLinkToWorkflow') !== false)
  )
    notes.push(
      'n8n adds a line to the message that says that it comes from n8n. Orchevia does not.',
    );
  const kind = textOf(p.messageType);
  if (
    (kind !== '' && kind !== 'text') ||
    ['attachments', 'embeds', 'files'].some((name) => field(p, name) !== undefined)
  )
    notes.push('n8n sends blocks, pictures or files too. Orchevia sends only the text.');
  return { text: raw(node), notes };
}

/** Who got it in n8n, as the file names it. */
export function chatPlace(node: N8nFileNode): string {
  for (const name of CHAT.get(shortType(node.type))?.places ?? []) {
    const value = node.parameters[name];
    const place =
      textOf(field(value, 'cachedResultName')) ||
      textOf(field(value, 'value')) ||
      textOf(value);
    if (place !== '' && !place.startsWith('=')) return place;
  }
  return '';
}

/** The line that n8n adds to a message, which the report names. */
export const withoutOrigin = (text: string): string =>
  text
    .replace(/\n+_?Automated with this <[^>\n]{0,500}\|n8n workflow>_?\s*$/, '')
    .replace(/\n+_?This message was sent automatically with _?\[?n8n[^\n]{0,500}$/, '');
