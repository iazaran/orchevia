/**
 * Approvals that learn: after some approvals in a row, Orchevia offers to go
 * on by itself the next times (mirror of `orchevia-core` `standing.rs`).
 */
import { textHash } from './text-hash';
import { comparisonJson, type StoredNodeResult, type Workflow } from './workflow';

/** Approvals in a row, without a note, before it is offered (`ASKED`). */
export const ASKED = 3;
/** How often it goes on by itself before it asks again (`TIMES`). */
export const TIMES = 10;
/** The setting that holds them, in the preview too. */
export const STANDING_SETTING = 'approvals.standing';

/** Why it asks again before the person said so. */
export type StandingEnd = 'used' | 'changed' | 'more' | 'wrong';

/** What a yes stands for, kept with the question (Rust `Asked`). */
export interface Asked {
  /** The workflow with those that it runs, and the values it started with. */
  does: string;
  /** The rights of its AI steps, its apps, and the keys that it uses. */
  with: string;
}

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
    'The workflow, or what it was started with, is not the same as when you let it go on by itself. So you are asked again.',
  more: 'An AI, a key, an app or a receiver of its messages changed since you let it go on by itself. So you are asked again.',
  wrong:
    'A run that went on by itself did not end well, or you put its files back. So you are asked again.',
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

/** The mark that a question and its answer have. */
export function askedIn(row: StoredNodeResult | undefined): Asked | null {
  try {
    const about = JSON.parse(row?.structuredJson ?? '{}') as { asked?: Asked | null };
    return about.asked ?? null;
  } catch {
    return null;
  }
}

export const sameQuestion = (a: Asked | null, b: Asked | null): boolean =>
  a !== null && b !== null && a.does === b.does && a.with === b.with;

/**
 * What a yes stands for now. Labels and places do not count, and a name only
 * when a step can write it.
 */
export const askedOf = (
  workflows: readonly Workflow[],
  inputs: Readonly<Record<string, string>>,
  rights: unknown,
  /** The step that started this run, and what a yes stands for above it. */
  above?: { nodeId: string; asked: Asked | null },
): Asked => {
  const start = above === undefined ? null : [above.nodeId, above.asked?.does ?? null];
  return {
    does: textHash(comparisonJson([workflows.map(plain), inputs, start]) ?? ''),
    with: textHash(comparisonJson([rights, above?.asked?.with ?? null]) ?? ''),
  };
};

function plain({ name, ...workflow }: Workflow): unknown {
  const nodes = workflow.nodes.map(
    ({ label: _label, position: _position, ...node }) => node,
  );
  const rest = { ...workflow, nodes };
  return JSON.stringify(rest).includes('workflow.name') ? { ...rest, name } : rest;
}
