import type { OutsideAction } from './actions';
import { MAX_NESTED_DEPTH } from './nested';
import { currentResults } from './run-controls';
import type { StoredNodeResult, StoredRun } from './workflow';

/** A line of the record, as the preview keeps it. */
export interface MockLine extends OutsideAction {
  /** Those that the line belongs to, when a run above them keeps it. */
  family?: string;
}

/** The runs that do one and the same work (`Family` in `actions.rs`). */
export interface Family {
  /** The same for all of them. */
  name: string;
  /** The run and those that it goes on from, newest first. */
  own: string[];
  /** Every other one that goes on from one of them. */
  others: string[];
  /** The runs whose steps started one of these, the nearest first. */
  above: string[];
}

/** What is known of the runs. */
export interface Known {
  runs: readonly StoredRun[];
  rowsOf: (runId: string) => readonly StoredNodeResult[];
}

/** Which time a step does its work now, from 1, or did it before this row. */
export function timeOf(
  { rowsOf }: Known,
  runId: string,
  nodeId: string,
  before = Infinity,
): number {
  const rows = currentResults(rowsOf(runId).filter((row) => row.id < before));
  return (
    rows.filter((row) => row.nodeId === nodeId && row.status === 'succeeded').length + 1
  );
}

/** `family_of` in `actions.rs`. */
export function familyOf(known: Known, runId: string, depth = 0): Family {
  const { runs } = known;
  const byId = new Map(runs.map((run) => [run.id, run]));
  const own = new Set<string>();
  let name = runId;
  for (let id: string | undefined = runId; id !== undefined && !own.has(id);) {
    own.add(id);
    name = id;
    id = byId.get(id)?.execution?.recoveredFrom;
  }
  const others = new Set([name]);
  // A set also gives what is added while it is read.
  for (const id of others)
    for (const run of runs) if (run.execution?.recoveredFrom === id) others.add(run.id);
  others.delete(name);

  const slotOf = (id: string): NonNullable<StoredRun['execution']>['nested'] =>
    byId.get(id)?.execution?.nested;
  const child = [...own].find((id) => slotOf(id) !== undefined);
  const slot = child === undefined ? undefined : slotOf(child);
  let above: string[] = [];
  if (child !== undefined && slot !== undefined && depth <= MAX_NESTED_DEPTH) {
    const parents = familyOf(known, slot.parentRunId, depth + 1);
    const visit = timeOf(known, slot.parentRunId, slot.nodeId, slot.resultId);
    const { workflowId } = byId.get(child) ?? {};
    // The same step started them for the same item.
    for (const [ids, to] of [
      [parents.own, own],
      [parents.others, others],
    ] as const)
      for (const parent of ids)
        for (const run of runs) {
          const one = run.execution?.nested;
          if (
            one?.parentRunId === parent &&
            one.nodeId === slot.nodeId &&
            one.index === slot.index &&
            one.item === slot.item &&
            run.workflowId === workflowId &&
            timeOf(known, parent, one.nodeId, one.resultId) === visit
          )
            to.add(run.id);
        }
    name = JSON.stringify([
      parents.name,
      slot.nodeId,
      visit,
      slot.index,
      slot.item ?? '',
    ]);
    above = [...parents.own, ...parents.others, ...parents.above];
  }
  return {
    name,
    own: [...own],
    others: [...others].filter((id) => !own.has(id)),
    above,
  };
}

/** What the step did before at the same time of its run, newest first: in this
 * run and in every other one of its family (`earlier_in`). */
export function earlierIn(
  known: Known,
  lines: readonly MockLine[],
  runId: string,
  nodeId: string,
): MockLine[] {
  const family = familyOf(known, runId);
  const ours = new Set([...family.own, ...family.others]);
  const visit = timeOf(known, runId, nodeId);
  return lines
    .filter(
      (one) =>
        one.nodeId === nodeId &&
        one.visit === visit &&
        one.state !== 'failed' &&
        (one.family === undefined ? ours.has(one.runId) : one.family === family.name),
    )
    .sort((a, b) => b.id - a.id);
}

/** The lines without these runs: each one leaves what it did to another one of
 * its family, or to a run above it. The last one takes it along (`hand_over`). */
export function handOver(
  known: Known,
  lines: readonly MockLine[],
  gone: ReadonlySet<string>,
): MockLine[] {
  const there = new Set(known.runs.map((run) => run.id).filter((id) => !gone.has(id)));
  return lines.flatMap((line) => {
    if (!gone.has(line.runId)) return [line];
    const family = familyOf(known, line.runId);
    const heir = [...family.own, ...family.others].find((id) => there.has(id));
    if (heir !== undefined) return [{ ...line, runId: heir }];
    const above = family.above.find((id) => there.has(id));
    if (above === undefined) return [];
    return [{ ...line, runId: above, family: line.family ?? family.name }];
  });
}
