/**
 * Work alongside me: a workflow prepares suggestions for a while, and they are
 * put beside what the person really did (mirror of `orchevia-core`
 * `alongside.rs`). What counts as the same is in `alongside-judge.ts`.
 */
import type { Act, Change, Untested } from './examples';
import { sameMailbox, type Watcher } from './scheduler';

/** The mark of a run that prepares a suggestion. */
export interface AlongsideRun {
  observationId: string;
  itemId: string;
}

/** The folder with the mails that the person sent, in the watched mailbox. */
export interface SentFolder {
  /** The name at a mail server, the id at Outlook. */
  folder: string;
  name?: string;
}

/** Where to see what the person did. Nothing else is looked at. */
export interface Compare {
  sent?: SentFolder;
  folder?: string;
  table?: string;
}

export type Tell = 'never' | 'end' | 'daily';

/** What the person chooses. */
export interface AlongsidePlan {
  workflowId: string;
  /** Where new things come from. It is never saved as an automation. */
  watcher?: Watcher;
  /** The input that a pasted text goes into. */
  paste?: string;
  inputs: Record<string, string>;
  compare: Compare;
  days: number;
  /** How long after an item no answer means that they did nothing. */
  waitHours: number;
  /** The most questions to an AI in all. */
  maxAttempts: number;
  maxUsd?: number;
  tell: Tell;
}

/** An AI step that will be asked, and who gets its text. */
export interface Asked {
  step: string;
  profile: string;
  service: string;
  place: string;
  /** The text stays on this computer. */
  here: boolean;
}

/** What the person agrees to. */
export interface AlongsideTerms {
  plan: AlongsidePlan;
  workflowName: string;
  reads: string[];
  asks: Asked[];
  /** Other steps that really happen, because they only read. */
  steps: string[];
  /** Among them, those that only read because the person said so. */
  marked: string[];
  held: string[];
  problems: string[];
  notes: string[];
  /** The comparison of this workflow that is there already. The yes says what
   * becomes of exactly this one. */
  before?: Glance;
  fingerprint: string;
}

export type Stage = 'running' | 'changed' | 'limit' | 'comparing' | 'done' | 'stopped';

export type ActKind = 'mail' | 'file' | 'row' | 'app' | 'message' | 'other' | 'result';

export type DeedKind = 'told' | 'mail' | 'file' | 'row';

/** One thing that the person did. */
export interface Deed {
  id: string;
  kind: DeedKind;
  what: string;
  text: string;
  place?: string;
  at: string;
  /** Why its content cannot be compared. */
  unread?: string;
}

export interface Did {
  how: 'found' | 'chosen' | 'said';
  same?: boolean;
  /** Empty: they did nothing. */
  deeds: Deed[];
  at: string;
}

/** One thing that a real run would have sent or changed. */
export interface Suggested {
  kind: ActKind;
  nodeId: string;
  step: string;
  what: string;
  text: string;
  place?: string;
  /** It adds to a file that has more in it. */
  adds?: boolean;
  example?: Act;
}

export interface Suggestion {
  acts: Suggested[];
  /** Messages to the person's own Inbox. */
  told?: Suggested[];
  /** Rows that the table had already. */
  known?: Suggested[];
  text: string;
  untested?: Untested[];
  at: string;
}

export interface AlongsideItem {
  id: string;
  at: string;
  name: string;
  from?: string;
  inputs: Record<string, string>;
  version: number;
  state: 'waiting' | 'working' | 'ready' | 'failed';
  problem?: string;
  runId?: string;
  tries: number;
  suggestion?: Suggestion;
  did?: Did;
  /** What they did that could belong to this item or to another one. */
  may?: Deed[];
  /** What the person said does not belong to it. */
  not?: string[];
  exampleId?: string;
}

/** How an item came out. `alongside-judge.ts` decides it. */
export type Verdict =
  | 'preparing'
  | 'waiting'
  | 'asks'
  | 'open'
  | 'same'
  | 'different'
  | 'omission'
  | 'falseAlarm'
  | 'unclear';

export interface Judged {
  verdict: Verdict;
  why?: string;
  /** `then` is what the person did, `now` what was suggested. */
  changes?: Change[];
  until?: string;
}

export type ItemView = AlongsideItem & Judged;

export interface Observation {
  id: string;
  workflowId: string;
  plan: AlongsidePlan;
  digest: string;
  /** Rises when the person goes on with a changed workflow. */
  version: number;
  acts: ActKind[];
  stage: Stage;
  startedAt: string;
  until: string;
  endedAt?: string;
  trouble?: { what: string; since: string };
  /** Times in which nobody looked. */
  gaps?: { from: string; to: string }[];
  attempts: number;
  costUsd: number;
  unknownCost: number;
  lookedAt?: string;
  comparedAt?: string;
  /** What the person did that belongs to no item yet. */
  loose?: Deed[];
  leftOut?: string[];
  toldAt?: string;
  endedWhy?: string;
  /** The automation that the person made of it. */
  turnedOn?: string;
}

export interface Counts {
  items: number;
  preparing: number;
  waiting: number;
  asks: number;
  open: number;
  same: number;
  different: number;
  omission: number;
  falseAlarm: number;
  unclear: number;
  /** Items from before the workflow changed. They are in none of the others. */
  earlier: number;
}

/** One comparison in short. */
export interface Glance {
  observation: Observation;
  workflowName: string;
  counts: Counts;
}

export interface AlongsideView extends Glance {
  /** The newest first. */
  items: ItemView[];
}

/** The window that is open about it. */
export type AlongsideTarget =
  | {
      kind: 'begin';
      workflowId: string;
      /** What is known already of the place with new things. */
      watcher?: Partial<Watcher> & Pick<Watcher, 'kind'>;
      /** The input for pasted texts. */
      paste?: string;
    }
  /** Go on with the comparison of before, or with a changed workflow. */
  | { kind: 'again'; workflowId: string; id: string }
  | { kind: 'see'; id: string };

/** What the person says about one item. */
export type Say =
  | { say: 'same' }
  | { say: 'different'; text: string }
  | { say: 'nothing' }
  | { say: 'this'; deed: string }
  | { say: 'noneOfThese' }
  | { say: 'undo' };

export const DEFAULT_DAYS = 7;
export const MAX_DAYS = 31;
export const DEFAULT_WAIT_HOURS = 48;
export const MAX_WAIT_HOURS = 24 * 14;
export const MAX_ATTEMPTS = 5_000;
export const MAX_ITEMS = 500;
export const MAX_TEXT = 100_000;

/** It still looks at something. */
export const isOpen = (stage: Stage): boolean => stage !== 'done' && stage !== 'stopped';

export function countItems(items: readonly ItemView[], version: number): Counts {
  const counts: Counts = {
    items: 0,
    preparing: 0,
    waiting: 0,
    asks: 0,
    open: 0,
    same: 0,
    different: 0,
    omission: 0,
    falseAlarm: 0,
    unclear: 0,
    earlier: 0,
  };
  for (const item of items)
    if (item.version === version) {
      counts.items += 1;
      counts[item.verdict] += 1;
    } else counts.earlier += 1;
  return counts;
}

/** Where it would have done something else than the person. */
export const otherwise = (counts: Counts): number =>
  counts.different + counts.omission + counts.falseAlarm;

export const compared = (counts: Counts): number => counts.same + otherwise(counts);

/** Those that wait for a word of the person. */
export const needsYou = (counts: Counts): number =>
  counts.asks + counts.open + counts.unclear;

/** Whether the automation looks where the comparison looked. */
export function samePlace(before: Watcher | undefined, now: Watcher): boolean {
  const place = (one: Watcher): string =>
    JSON.stringify([
      one.kind,
      one.repoDir.trim(),
      (one.pattern ?? '').trim(),
      (one.address ?? '').trim(),
      (one.words ?? '').trim(),
    ]);
  return (
    before !== undefined &&
    place(before) === place(now) &&
    sameMailbox(before.mailbox, now.mailbox)
  );
}

/** Whether the automation can work with what came during the comparison. */
export const countsAsNew = (before: Watcher | undefined, now: Watcher): boolean =>
  ['folderChanged', 'newEntry'].includes(now.kind) && samePlace(before, now);
