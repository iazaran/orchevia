/**
 * AI services that Orchevia talks to by itself, with a saved key or on this
 * computer, so an agent needs no other program (v1.2.0). Mirrors the profile
 * part of `crates/core/src/direct.rs`; both sides read `ai-services.json`.
 */
import { capital } from './capital';
import list from './ai-services.json';
import { fixedHost } from './keys';
import { shown } from './language';

export type AiFileAccess = 'none' | 'read' | 'write';

export interface AiService {
  id: string;
  name: string;
  /** Empty for a service that a person enters the address of. */
  address: string;
  /** Where a person gets a key, or the program for this computer. */
  page: string;
  efforts: string[];
  local?: boolean;
  /** Absent means yes. */
  tools?: boolean;
  /** An agent of another system, and what it speaks. */
  agent?: OutsideSpeech;
  /** Models worth offering before the list is read. */
  suggested?: string[];
}

/** How an agent of another system is spoken to (Rust `Speaks`). */
export type OutsideSpeech = 'a2a' | 'mistral' | 'dify' | 'n8n' | 'flowise' | 'langflow';

/** The AI service of a profile and what its model may do (Rust `Connection`). */
export interface AiConnection {
  service: string;
  address?: string | undefined;
  /** The name of a saved key, never its value. */
  key?: string | undefined;
  files?: AiFileAccess;
  web?: boolean;
  /** Ids of saved apps (MCP servers). */
  apps?: string[];
  /** The only tools that it may use of an app, by its id. An app that is not in
   * here may be used with all its tools, as before v1.3.0. */
  appTools?: Record<string, string[]> | undefined;
  /** For an agent of another system: the person says that it only answers. */
  answersOnly?: boolean | undefined;
  /** The site that an A2A agent takes its messages at, which the person saw. */
  sendsTo?: string | undefined;
}

/** What an agent says about itself before it gets anything (Rust `Card`). */
export interface AgentCard {
  name: string;
  about: string;
  provider: string;
  skills: string[];
  /** `other`: a way to sign in that Orchevia does not have. */
  signIn: 'none' | 'key' | 'other';
  /** The site that the messages go to. */
  sendsTo: string;
}

export interface AiModel {
  id: string;
  name: string;
}

/** An AI program that answers on this computer right now. */
export interface LocalAi {
  service: string;
  name: string;
  models: AiModel[];
}

export const AI_SERVICES = list as readonly AiService[];

// Keep saved connections recognizable, even while waiting for the paired computer.
let expanded = true;
const addedServices = new Set([
  'vercel',
  'deepinfra',
  'scaleway',
  'sambanova',
  'siliconflow',
]);
const earlierServices = AI_SERVICES.filter((one) => !addedServices.has(one.id));
export function setExpandedServicesAvailable(available: boolean): void {
  expanded = available;
}

export const availableServices = (): readonly AiService[] =>
  expanded ? AI_SERVICES : earlierServices;

export function aiService(id: string | undefined): AiService | undefined {
  return AI_SERVICES.find((service) => service.id === id);
}

/** `Anthropic`, without what is in brackets. */
export function serviceName(id: string | undefined): string {
  const service = aiService(id);
  return service?.name.split(' (')[0] ?? 'AI service';
}

/** Whether this is an agent of another system, with tools of its own. */
export const isElsewhere = (connection: AiConnection | undefined): boolean =>
  aiService(connection?.service)?.agent !== undefined;

/** Whether it can do things that Orchevia neither sees nor holds back. */
export const mayAct = (connection: AiConnection | undefined): boolean =>
  isElsewhere(connection) && connection?.answersOnly !== true;

/** A model that may read and write the files of its step, and nothing else. */
export function newConnection(service: AiService): AiConnection {
  return {
    service: service.id,
    files: service.tools === false ? 'none' : 'write',
    web: false,
  };
}

function numbers(host: string): number[] | null {
  const parts = host.split('.').map(Number);
  return parts.length === 4 && parts.every((n) => Number.isInteger(n) && n >= 0)
    ? parts
    : null;
}

/** Mirrors Rust `is_this_computer`. */
export function isThisComputer(host: string): boolean {
  return (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host === '[::1]' ||
    numbers(host)?.[0] === 127
  );
}

/** Mirrors Rust `names_own_network` for the hosts a browser returns. */
function isOwnNetwork(host: string): boolean {
  if (isThisComputer(host)) return true;
  if (['.local', '.internal', '.lan', '.home.arpa'].some((end) => host.endsWith(end)))
    return true;
  const [a = -1, b = -1] = numbers(host) ?? [];
  return (
    a === 0 ||
    a === 10 ||
    (a === 172 && b >= 16 && b < 32) ||
    (a === 192 && b === 168) ||
    (a === 169 && b === 254) ||
    (a === 100 && b >= 64 && b < 128) ||
    /^\[(::|f[cd][0-9a-f]{2}:.*|fe[89ab][0-9a-f]:.*)\]$/.test(host)
  );
}

/** Where the questions go, or why the address cannot be used. */
export function connectionAddress(
  connection: AiConnection,
): { address: string } | { problem: string } {
  const service = aiService(connection.service);
  if (service === undefined) return { problem: 'Choose an AI service.' };
  const own = connection.address?.trim() ?? '';
  const open = service.local === true || service.address === '';
  const address = open && own !== '' ? own : service.address;
  if (address === '') return { problem: 'Enter the address of the AI service.' };
  let url: URL;
  try {
    url = new URL(address);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error();
  } catch {
    return {
      problem:
        'Enter the full address of the AI service, such as https://ai.example.com/v1.',
    };
  }
  if (url.username !== '' || url.password !== '' || url.search !== '')
    return {
      problem: 'The address of the AI service must not hold a password or a key.',
    };
  if (url.protocol === 'http:' && !isThisComputer(url.hostname)) {
    if ((connection.key ?? '').trim() !== '')
      return { problem: 'A key is only sent to an address that starts with https://.' };
    if (!isOwnNetwork(url.hostname))
      return { problem: 'An address outside your own network must start with https://.' };
  }
  return { address: address.replace(/\/+$/, '') };
}

/** Whether the questions stay on this computer. Unknown addresses do not. */
export function staysHere(connection: AiConnection): boolean {
  const found = connectionAddress({ ...connection, key: undefined });
  return 'address' in found && isThisComputer(new URL(found.address).hostname);
}

/** The site a key goes to, for the check of where the key may go. */
export function connectionHost(connection: AiConnection): string | null {
  const found = connectionAddress({ ...connection, key: undefined });
  return 'address' in found ? fixedHost(found.address) : null;
}

/** What keeps a profile with this connection from being saved. */
export function connectionProblems(
  connection: AiConnection,
  model: string | undefined,
  effort: string | undefined,
): string[] {
  const service = aiService(connection.service);
  if (service === undefined) return ['Choose an AI service.'];
  const name = serviceName(service.id);
  const problems: string[] = [];
  const address = connectionAddress(connection);
  if ('problem' in address) problems.push(address.problem);
  if (
    (connection.key ?? '').trim() === '' &&
    service.local !== true &&
    service.address !== ''
  )
    problems.push(`${name} needs a key.`);
  const named = (model ?? '').trim() !== '';
  if (service.agent === undefined && !named) problems.push('Choose a model.');
  if (service.agent === 'mistral' && !named) problems.push('Choose an agent.');
  if (service.agent === 'a2a' && (connection.sendsTo ?? '').trim() === '')
    problems.push('Look this agent up first, to see where it takes its messages.');
  if (effort !== undefined && !service.efforts.includes(effort))
    problems.push(`${name} does not know this effort.`);
  const uses =
    (connection.files ?? 'none') !== 'none' ||
    connection.web === true ||
    (connection.apps ?? []).length > 0;
  if (uses && service.tools === false)
    problems.push(`${name} cannot use files, web pages or apps. Turn them off.`);
  if ((connection.apps ?? []).some((id) => connection.appTools?.[id]?.length === 0))
    problems.push('Choose at least one tool of each app, or allow all its tools.');
  return problems;
}

/** Whether the model can only answer. */
export function connectionOnlyAnswers(connection: AiConnection | undefined): boolean {
  return (
    connection !== undefined &&
    !mayAct(connection) &&
    (connection.files ?? 'none') === 'none' &&
    connection.web !== true &&
    (connection.apps ?? []).length === 0
  );
}

/** What the model may do, in a few words. */
export function connectionAccess(connection: AiConnection): string {
  if (mayAct(connection)) return 'Can change things in its own system';
  const may = [
    connection.files === 'write'
      ? 'reads and changes files'
      : connection.files === 'read'
        ? 'reads files'
        : null,
    connection.web === true ? 'reads web pages' : null,
    (connection.apps ?? []).length > 0 ? 'uses the chosen apps' : null,
  ].filter((part): part is string => part !== null);
  return may.length === 0
    ? 'Only answers'
    : capital(may.map((part) => shown(part)).join(', '));
}

/** One line instead of a command (Rust `Connection::shown`). */
export function connectionShown(connection: AiConnection, model: string): string {
  if (isElsewhere(connection)) {
    const found = connectionAddress(connection);
    const host =
      'address' in found
        ? new URL(found.address).hostname
        : serviceName(connection.service);
    return `Ask ${model.trim() || 'the agent'} at ${host}. ${
      mayAct(connection)
        ? 'It works in its own system and can change things there.'
        : 'It only answers.'
    }`;
  }
  const may = [
    connection.files === 'write'
      ? 'read and change files'
      : connection.files === 'read'
        ? 'read files'
        : null,
    connection.web === true ? 'read web pages' : null,
    (connection.apps ?? []).length > 0 ? 'use the chosen apps' : null,
  ].filter((part): part is string => part !== null);
  return `Ask ${model} at ${serviceName(connection.service)}. It can ${
    may.length === 0 ? 'only write its answer' : may.join(', ')
  }.`;
}
