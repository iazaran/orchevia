/**
 * What steps do outside Orchevia, and what became of it (mirror of
 * `orchevia-core` `actions.rs`). A line exists before the step sends anything,
 * so that a lost answer leads to a question and never to a second message.
 */
export type OutsideKind =
  | 'comment'
  | 'pullRequest'
  | 'job'
  | 'message'
  | 'web'
  | 'app'
  | 'program'
  | 'file'
  | 'draft';

export type OutsideState = 'pending' | 'confirmed' | 'failed' | 'uncertain';

/** Who says that it happened, or that it did not. */
export type OutsideProof = 'none' | 'answer' | 'found' | 'person' | 'program';

export interface OutsideAction {
  id: number;
  runId: string;
  workflowId: string;
  /** Empty when the workflow is gone. */
  workflowName: string;
  nodeId: string;
  step: string;
  /** Which time the step did it in its run, from 1. */
  visit: number;
  /** One receiver of several. */
  part: string;
  kind: OutsideKind;
  target: string;
  account: string;
  title: string;
  content: string;
  /** The version it is about, such as the commit that was reviewed. */
  revision: string;
  state: OutsideState;
  proof: OutsideProof;
  externalId: string;
  url: string;
  problem: string;
  approvalId: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface WhichActions {
  runId?: string;
  /** Only those that need a look. */
  uncertain?: boolean;
  /** Older than this line. */
  before?: number;
  limit?: number;
}

/** How many lines a page shows before it asks for more. */
export const ACTIONS_PER_PAGE = 50;

const KIND_WORDS: Record<OutsideKind, string> = {
  comment: 'Comment',
  pullRequest: 'Pull request',
  job: 'GitHub job',
  message: 'Message',
  web: 'Web request',
  app: 'App',
  program: 'Program',
  file: 'File',
  draft: 'Draft',
};
export const kindWords = (kind: OutsideKind): string => KIND_WORDS[kind];

export const STATE_WORDS: Record<OutsideState, string> = {
  pending: 'On its way',
  confirmed: 'Done',
  failed: 'Did not happen',
  uncertain: 'Please look',
};

export const STATE_PILL: Record<OutsideState, string> = {
  pending: 'status-running',
  confirmed: 'status-succeeded',
  failed: 'status-failed',
  uncertain: 'status-paused',
};

/** Who says so, in words. Nothing for what nobody knows yet. */
export function proofWords({ state, proof, kind }: OutsideAction): string {
  if (state === 'pending') return 'Waiting for the answer.';
  if (state === 'uncertain') return '';
  switch (proof) {
    case 'answer':
      return kind === 'file'
        ? 'Orchevia wrote it.'
        : state === 'confirmed'
          ? 'The service confirmed it.'
          : 'The service said no.';
    case 'found':
      return state === 'confirmed'
        ? 'The answer got lost, but Orchevia looked and found it there.'
        : 'The answer got lost. Orchevia looked, and it is not there.';
    case 'person':
      return state === 'confirmed'
        ? 'You looked, and it is there.'
        : 'You looked, and it is not there.';
    case 'program':
      return 'Only the program that did it says so.';
    default:
      return '';
  }
}

/** An address that a person can open. */
export const actionUrl = ({ url }: Pick<OutsideAction, 'url'>): string | null =>
  /^https:\/\/[^\s]+$/i.test(url) ? url : null;
