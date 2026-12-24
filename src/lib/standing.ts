/**
 * Approvals that learn: after some approvals in a row, Orchevia offers to go
 * on by itself the next times (mirror of `orchevia-core` `standing.rs`).
 */
import { sameContent, type StoredNodeResult, type Workflow } from './workflow';

/** Approvals in a row, without a note, before it is offered (`ASKED`). */
export const ASKED = 3;
/** How often it goes on by itself before it asks again (`TIMES`). */
export const TIMES = 10;
/** The setting that holds them, in the preview too. */
export const STANDING_SETTING = 'approvals.standing';

/** Why it asks again before the person said so. */
export type StandingEnd = 'used' | 'changed' | 'more' | 'wrong';

/** An approval that goes on by itself for now. */
export interface Standing {
  nodeId: string;
  /** How often it still does. */
  left: number;
  since: string;
}

/** What the person did before with the approval that waits (Rust `Habit`). */
export interface ApprovalHabit {
  nodeId: string;
  /** Approved in a row, without a note, with the workflow as it is. */
  inARow: number;
  /** Whether saying yes now is enough to let it go on by itself. */
  offered: boolean;
  times: number;
  ended?: StandingEnd;
}

export const ENDED_TEXT: Record<StandingEnd, string> = {
  used: `This went on by itself ${String(TIMES)} times. Have a look again.`,
  changed:
    'The workflow changed since you let it go on by itself, so you are asked again.',
  more: 'A step may do more than when you let it go on by itself, so you are asked again.',
  wrong:
    'The last run that went on by itself did not end well, or you put its files back. So you are asked again.',
};

/** The mark on an approval that went on by itself. */
export function standingOf(row: StoredNodeResult): Standing | null {
  if (row.status !== 'approved') return null;
  try {
    const about = JSON.parse(row.structuredJson ?? '{}') as { standing?: Standing };
    const { standing } = about;
    return standing !== undefined && typeof standing.left === 'number' ? standing : null;
  } catch {
    return null;
  }
}

export const timesText = (count: number): string =>
  count === 1 ? '1 more time' : `${String(count)} more times`;

/** Whether two workflows do the same: names and places do not count. */
export const doesTheSame = (a: readonly Workflow[], b: readonly Workflow[]): boolean =>
  sameContent(a.map(plain), b.map(plain));

const plain = (workflow: Workflow): unknown => ({
  ...workflow,
  name: '',
  nodes: workflow.nodes.map(({ label: _label, position: _position, ...node }) => node),
});
