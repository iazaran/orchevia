import { comparisonJson, type StoredWorkflow, type Workflow } from './workflow';

/** The most changes of one workflow that can be undone. */
export const MAX_UNDO_STEPS = 100;

/** What undo and redo return to, nearest last. Kept in memory only. */
export interface UndoSteps {
  past: readonly Workflow[];
  future: readonly Workflow[];
}

const same = (a: Workflow | undefined, b: Workflow | undefined): boolean =>
  a === b || comparisonJson(a) === comparisonJson(b);

/**
 * Remember the workflow before a change. `continues` is true while the person
 * keeps typing in one field: the step from before the first letter stays.
 */
export function recordStep(
  steps: UndoSteps | undefined,
  before: Workflow,
  after: Workflow,
  continues: boolean,
): UndoSteps {
  const past = steps?.past ?? [];
  if (continues && past.length > 0) return { past, future: [] };
  if (JSON.stringify(before) === JSON.stringify(after))
    return steps ?? { past, future: [] };
  return { past: [...past, before].slice(-MAX_UNDO_STEPS), future: [] };
}

/** One step back or forward from `current`, or null when there is none. */
export function takeStep(
  steps: UndoSteps,
  current: Workflow,
  direction: 'undo' | 'redo',
): { steps: UndoSteps; workflow: Workflow } | null {
  const from = [...(direction === 'undo' ? steps.past : steps.future)];
  const to = direction === 'undo' ? steps.future : steps.past;
  let workflow = from.pop();
  // Typing a letter and deleting it again leaves a step that changes nothing.
  while (workflow !== undefined && same(workflow, current)) workflow = from.pop();
  if (workflow === undefined) return null;
  const reached = [...to, current];
  return {
    workflow,
    steps:
      direction === 'undo'
        ? { past: from, future: reached }
        : { past: reached, future: from },
  };
}

/**
 * The steps that are still valid after the list of workflows was read again.
 * A version saved somewhere else ends them: undoing past it would silently
 * overwrite that version.
 */
export function validSteps(
  all: Record<string, UndoSteps>,
  before: readonly StoredWorkflow[],
  after: readonly StoredWorkflow[],
): Record<string, UndoSteps> {
  return Object.fromEntries(
    Object.entries(all).filter(([id]) => {
      const old = before.find((w) => w.id === id);
      const next = after.find((w) => w.id === id);
      return (
        old !== undefined &&
        next !== undefined &&
        (old.updatedAt === next.updatedAt || same(old.definition, next.definition))
      );
    }),
  );
}
