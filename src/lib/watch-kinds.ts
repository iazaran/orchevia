/** How the interface names what can start a workflow (v1.2.0). */
import type { IconName } from '../components/Icon';
import { minWatcherInterval, type Watcher, type WatcherKind } from './scheduler';
import { businessApp } from './business-apps';
import { isOutlookMailbox } from './watch';

interface KindInfo {
  /** After "Start when". */
  title: string;
  /** The same as a sentence of its own. */
  start: string;
  help: string;
  icon: IconName;
  /** The name of a new watcher; the card shows it as its kind. */
  name: string;
  /** How often to look, until the person chooses. */
  every: number;
}

export const KINDS: Readonly<Record<WatcherKind, KindInfo>> = {
  newEntry: {
    title: 'A site has something new',
    start: 'When a site has something new',
    help: 'A blog, news site, podcast or YouTube channel',
    icon: 'megaphone',
    name: 'New on a site',
    every: 900,
  },
  pageChanged: {
    title: 'A page changes',
    start: 'When a page changes',
    help: 'Prices, job offers, dates, a page of your town',
    icon: 'eye',
    name: 'Page changes',
    every: 3600,
  },
  newMail: {
    title: 'A mail arrives',
    start: 'When a mail arrives',
    help: 'Every mail, or only those about invoices or orders',
    icon: 'inbox',
    name: 'New mails',
    every: 300,
  },
  newMessage: {
    title: 'A message arrives',
    start: 'When a message arrives',
    help: 'From a customer on WhatsApp, Telegram, Slack, Discord or Teams',
    icon: 'chat',
    name: 'New messages',
    every: 30,
  },
  folderChanged: {
    title: 'A file arrives',
    start: 'When a file arrives',
    help: 'New or changed files in a folder, such as Downloads',
    icon: 'folder',
    name: 'New files',
    every: 60,
  },
  workflowFinished: {
    title: 'Another workflow is done',
    start: 'When another workflow is done',
    help: 'Go on with its result',
    icon: 'checkCircle',
    name: 'After a workflow',
    every: 60,
  },
  workflowFailed: {
    title: 'Another workflow fails',
    start: 'When another workflow fails',
    help: 'Find out why, or tell somebody',
    icon: 'alert',
    name: 'Failed workflows',
    every: 60,
  },
  reviewRequested: {
    title: 'Somebody asks for my review',
    start: 'When somebody asks for my review',
    help: 'Pull requests that wait for you',
    icon: 'users',
    name: 'Review requests',
    every: 900,
  },
  prUpdated: {
    title: 'A pull request changes',
    start: 'When a pull request changes',
    help: 'New commits in one pull request',
    icon: 'transfer',
    name: 'PR updates',
    every: 900,
  },
  feedback: {
    title: 'A pull request gets feedback',
    start: 'When a pull request gets feedback',
    help: 'New reviews and comments on one pull request',
    icon: 'pen',
    name: 'PR feedback',
    every: 900,
  },
  checksFailed: {
    title: 'Checks fail',
    start: 'When checks fail',
    help: 'On a branch, or on your own pull requests',
    icon: 'pulse',
    name: 'Failed checks',
    every: 900,
  },
  newIssue: {
    title: 'Somebody opens an issue',
    start: 'When somebody opens an issue',
    help: 'All of them, or those with one label',
    icon: 'plus',
    name: 'New issues',
    every: 900,
  },
};

export const KIND_GROUPS: readonly { title: string; kinds: readonly WatcherKind[] }[] = [
  { title: 'Mail and messages', kinds: ['newMail', 'newMessage'] },
  { title: 'Internet', kinds: ['newEntry', 'pageChanged'] },
  {
    title: 'On this computer',
    kinds: ['folderChanged', 'workflowFinished', 'workflowFailed'],
  },
  {
    title: 'GitHub',
    kinds: ['reviewRequested', 'prUpdated', 'feedback', 'checksFailed', 'newIssue'],
  },
];

const INTERVALS = [
  30, 60, 300, 900, 1800, 3600, 10_800, 21_600, 43_200, 86_400, 604_800, 2_592_000,
];

/** `90` as "90 seconds", `3600` as "1 hour". */
export function everyText(seconds: number): string {
  for (const [size, name] of [
    [86_400, 'day'],
    [3600, 'hour'],
    [60, 'minute'],
  ] as const)
    if (seconds >= size && seconds % size === 0) {
      const count = seconds / size;
      return `${String(count)} ${name}${count === 1 ? '' : 's'}`;
    }
  return `${String(seconds)} seconds`;
}

/** The intervals to choose from, with the one that is set now. */
export function intervalChoices(kind: WatcherKind, now: number): number[] {
  const least = minWatcherInterval(kind);
  return [...new Set([...INTERVALS.filter((secs) => secs >= least), now])].sort(
    (a, b) => a - b,
  );
}

/** `blog.example.com` as a person types it, as a full address. */
export function completeAddress(text: string): string {
  const address = text.trim();
  return /^[a-z0-9-]+(\.[a-z0-9-]+)+(:\d+)?([/?#]\S*)?$/i.test(address)
    ? `https://${address}`
    : address;
}

/** Where a watcher looks, for its card. */
export function watchedPlace(
  watcher: Watcher,
  nameOf: (workflowId: string) => string,
  /** The address of a connected Outlook mailbox. */
  addressOf: (account: string) => string | undefined = () => undefined,
): { label: string; text: string } {
  switch (watcher.kind) {
    case 'newEntry':
      return { label: 'Site', text: watcher.address ?? '' };
    case 'pageChanged':
      return { label: 'Page', text: watcher.address ?? '' };
    case 'newMail': {
      const { mailbox } = watcher;
      const outlook = isOutlookMailbox(mailbox);
      const box = outlook ? (addressOf(mailbox.account) ?? 'Outlook') : mailbox?.user;
      // The id of an Outlook folder says nothing to a person.
      const folder =
        outlook && mailbox.folder !== undefined
          ? (mailbox.folderName ?? 'one folder')
          : mailbox?.folder;
      return {
        label: 'Mailbox',
        text: `${box ?? ''}${folder === undefined ? '' : ` · ${folder}`}`,
      };
    }
    case 'newMessage': {
      const { chat } = watcher;
      const app = businessApp(chat?.app ?? '')?.name ?? '';
      const channel = chat?.channelName ?? chat?.channel;
      return {
        label: 'Messages',
        // A connection often has the name of its service.
        text: [...new Set([app, chat?.account, channel])].filter(Boolean).join(' · '),
      };
    }
    case 'folderChanged':
      return { label: 'Folder', text: watcher.repoDir };
    case 'workflowFailed':
    case 'workflowFinished':
      return {
        label: 'After',
        text:
          watcher.afterWorkflow === undefined
            ? 'Any other workflow'
            : nameOf(watcher.afterWorkflow),
      };
    default:
      return {
        label: 'Repo',
        text: `${watcher.repoDir}${
          watcher.prNumber === undefined ? '' : ` #${String(watcher.prNumber)}`
        }`,
      };
  }
}
