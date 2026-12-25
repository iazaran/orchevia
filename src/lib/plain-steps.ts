/**
 * Web page or service, Work on a list, Wait and Send a message: what the
 * interface says about them, and what this computer lacks for one.
 */

import type { AlertChannel } from './alerts';
import { appActionTitle, appSetupProblem, type AppConnection } from './business-apps';
import type { DataChange, DataOp } from './data-change';
import type { KeyInfo } from './keys';
import { replyDraftSetupProblem, type OutlookAccount } from './outlook';
import { websiteMissing, websiteText, type WebsiteExportInfo } from './web-export';
import type { WebRequest } from './web-request';
import type { NodeConfig, WorkflowNode } from './workflow';

/** `inbox`, the id of a service, or empty for everything that is on. */
export const messageTarget = (config: Pick<NodeConfig, 'sendTo'>): string =>
  (config.sendTo ?? '').trim();

/** What this computer lacks for a step. Mirrors Rust `missing_setup`. */
export function setupProblem(
  node: WorkflowNode,
  keys: readonly KeyInfo[],
  services: readonly AlertChannel[],
  mailboxes: readonly OutlookAccount[] = [],
  websites: readonly WebsiteExportInfo[] = [],
  apps: readonly AppConnection[] = [],
): string | null {
  if (node.type === 'http' && node.config.appAction !== undefined)
    return appSetupProblem(node.config.appAction, apps);
  if (node.type === 'http' && node.config.website !== undefined) {
    const { exportId, name } = node.config.website;
    // Without a choice, the check of the workflow says so.
    return exportId.trim() === '' || websites.some((one) => one.id === exportId.trim())
      ? null
      : websiteMissing(name);
  }
  if (node.type === 'http') {
    const name = node.config.http?.auth?.key.trim();
    if (name === undefined || keys.some((key) => key.name === name)) return null;
    return `The key '${name}' is not saved on this computer. Add it in Settings under Keys.`;
  }
  if (node.type === 'message') {
    const { draft } = node.config;
    if (draft !== undefined) return replyDraftSetupProblem(draft, mailboxes);
    const to = messageTarget(node.config);
    if (to === '' || to === 'inbox' || services.some((service) => service.id === to))
      return null;
    return 'The service this message goes to is not set up on this computer. Choose another one in the step.';
  }
  return null;
}

/** `1 hour 5 minutes`. Mirrors Rust `wait_text`. */
export function waitText(seconds: number): string {
  const part = (count: number, name: string): string =>
    count > 0 ? `${String(count)} ${name}${count === 1 ? '' : 's'}` : '';
  return [
    part(Math.floor(seconds / 3600), 'hour'),
    part(Math.floor(seconds / 60) % 60, 'minute'),
    part(seconds % 60, 'second'),
  ]
    .filter((text) => text !== '')
    .join(' ');
}

/** The site of an address, for one short line. */
export function siteOf(url: string): string {
  const text = url.trim().replace(/^https?:\/\//i, '');
  if (text.startsWith('{{')) return 'an address from this run';
  return (text.split(/[/?#]/)[0] ?? '').replace(/^www\./, '');
}

/** One line about a web step. */
export function webRequestText(request: WebRequest | undefined): string {
  if (request?.from) return `${request.from.service}: ${request.from.name}`;
  const site = siteOf(request?.url ?? '');
  if (site === '') return 'Reads a web page or service';
  if ((request?.method ?? 'get') !== 'get') return `Sends data to ${site}`;
  return request?.keep === 'entries'
    ? `Reads the newest entries of ${site}`
    : `Reads ${site}`;
}

/** The same for every kind of web step. */
export function webStepText({
  http,
  website,
  appAction,
}: Pick<NodeConfig, 'http' | 'website' | 'appAction'>): string {
  if (appAction !== undefined) return appActionTitle(appAction);
  return website === undefined ? webRequestText(http) : websiteText(website);
}

const CHANGE_TEXT: Record<DataOp['op'], string> = {
  take: 'takes one part',
  keep: 'keeps what matches',
  fields: 'keeps some fields',
  sort: 'sorts them',
  first: 'keeps the first ones',
  unique: 'removes duplicates',
  new: 'keeps only new items',
  total: 'counts or adds up',
  days: 'counts the days to a date',
  calc: 'works out a number',
  match: 'finds the matching entries',
  text: 'writes a text for each',
  pick: 'picks values out of a text',
  check: 'checks the facts in a text',
};
/** The same at the beginning. Every language has both. */
const FIRST_CHANGE: Record<DataOp['op'], string> = {
  take: 'Takes one part',
  keep: 'Keeps what matches',
  fields: 'Keeps some fields',
  sort: 'Sorts them',
  first: 'Keeps the first ones',
  unique: 'Removes duplicates',
  new: 'Keeps only new items',
  total: 'Counts or adds up',
  days: 'Counts the days to a date',
  calc: 'Works out a number',
  match: 'Finds the matching entries',
  text: 'Writes a text for each',
  pick: 'Picks values out of a text',
  check: 'Checks the facts in a text',
};

/** One line about a list step: `Keeps only new items, sorts`. */
export function dataChangeText(change: DataChange | undefined): string {
  const parts = (change?.changes ?? []).map(({ op }, at) =>
    at === 0 ? FIRST_CHANGE[op] : CHANGE_TEXT[op],
  );
  if (parts.length > 0) return parts.join(', ');
  return change?.read === 'text' ? 'Writes a text' : 'Works on a list';
}
