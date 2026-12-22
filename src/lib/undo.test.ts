import { describe, expect, it } from 'vitest';
import { MAX_UNDO_STEPS, recordStep, takeStep, validSteps, type UndoSteps } from './undo';
import { createEmptyWorkflow, type StoredWorkflow, type Workflow } from './workflow';

const base = createEmptyWorkflow('Start');
const named = (name: string): Workflow => ({ ...base, name });
const names = (steps: readonly Workflow[]): string[] => steps.map((w) => w.name);

/** Applies changes one after another; a leading "+" continues typing. */
function change(...edits: string[]): { steps: UndoSteps; current: Workflow } {
  let steps: UndoSteps | undefined;
  let current = named('Start');
  for (const edit of edits) {
    const next = named(edit.replace(/^\+/, ''));
    steps = recordStep(steps, current, next, edit.startsWith('+'));
    current = next;
  }
  return { steps: steps ?? { past: [], future: [] }, current };
}

describe('undo steps', () => {
  it('goes back and forward one change at a time', () => {
    const { steps, current } = change('a', 'b');
    const first = takeStep(steps, current, 'undo');
    expect(first?.workflow.name).toBe('a');
    const second = first && takeStep(first.steps, first.workflow, 'undo');
    expect(second?.workflow.name).toBe('Start');
    expect(second && takeStep(second.steps, second.workflow, 'undo')).toBeNull();
    const again = second && takeStep(second.steps, second.workflow, 'redo');
    expect(again?.workflow.name).toBe('a');
    expect(names(again?.steps.future ?? [])).toEqual(['b']);
  });

  it('counts typing in one field as one change', () => {
    const { steps } = change('a', 'h', '+he', '+hello', 'b');
    expect(names(steps.past)).toEqual(['Start', 'a', 'hello']);
  });

  it('ignores an edit that changes nothing and typing that was taken back', () => {
    const { steps, current } = change('a', 'a', 'x', '+a');
    expect(names(steps.past)).toEqual(['Start', 'a']);
    expect(takeStep(steps, current, 'undo')?.workflow.name).toBe('Start');
  });

  it('forgets what was undone once something else changes', () => {
    const { steps, current } = change('a', 'b');
    const back = takeStep(steps, current, 'undo');
    expect(back).not.toBeNull();
    if (back)
      expect(recordStep(back.steps, back.workflow, named('c'), false).future).toEqual([]);
  });

  it('keeps a fixed number of changes, newest first', () => {
    const edits = Array.from({ length: MAX_UNDO_STEPS + 5 }, (_, i) => `v${String(i)}`);
    const { steps } = change(...edits);
    expect(steps.past).toHaveLength(MAX_UNDO_STEPS);
    expect(steps.past[0]?.name).toBe('v4');
  });

  it('ends when another version was saved, not when the same one was read again', () => {
    const stored = (name: string, updatedAt: string): StoredWorkflow => ({
      id: base.id,
      name,
      definition: named(name),
      createdAt: '',
      updatedAt,
    });
    const all = { [base.id]: change('a').steps };
    const kept = (next: StoredWorkflow[]): string[] =>
      Object.keys(validSteps(all, [stored('a', '1')], next));
    expect(kept([stored('a', '1')])).toEqual([base.id]);
    expect(kept([stored('a', '2')])).toEqual([base.id]);
    expect(kept([stored('elsewhere', '2')])).toEqual([]);
    expect(kept([])).toEqual([]);
  });
});
