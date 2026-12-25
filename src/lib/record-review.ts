/**
 * Entries of a table that wait for a person, as the core gives them
 * (`crates/core/src/record_review.rs`).
 */

import type {
  Entry,
  FieldType,
  RecordDifference,
  RecordField,
  RecordOutcome,
  RecordProblem,
  Typed,
} from './records';

/** A table with entries that wait (`Waiting`). */
export interface RecordsWaiting {
  place: string;
  name: string;
  workflowName: string;
  count: number;
  since: string;
}

export type RecordState = 'waiting' | 'added' | 'same' | 'replaced' | 'kept' | 'skipped';

/** What a person can do with an entry (`Do`). */
export type RecordDo = 'add' | 'replace' | 'keep' | 'skip' | 'save' | 'reopen';

export interface RecordValue {
  field: string;
  type: FieldType;
  /** As it goes into the table, or as it came when it is unclear. */
  text: string;
  clear: boolean;
  /** A person typed it. */
  typed?: boolean;
}

/** An entry beside the table as it is now (`Entered`). */
export interface RecordEntry {
  id: number;
  revision: number;
  runId: string;
  workflowId: string;
  workflowName: string;
  /** The step that keeps the table. Two of them can have the same name. */
  nodeId: string;
  step: string;
  createdAt: string;
  title: string;
  outcome: RecordOutcome;
  values: RecordValue[];
  /** Everything that the step before said about it. */
  came: Entry;
  problems: RecordProblem[];
  differences: RecordDifference[];
  /** The row of the table that has this record, as it stands there. */
  oldRow?: string;
  /** The row as it would be written. */
  newRow?: string;
  /** An entry before it that has the same record. */
  twin?: number;
  can: RecordDo[];
  /** What a decision compares: the rows as the person saw them. */
  seen: string;
}

export interface RecordSettled {
  id: number;
  revision: number;
  title: string;
  state: RecordState;
  decidedAt: string;
  runId: string;
}

/** The entries of one table (`Review`). */
export interface RecordReview {
  place: string;
  name: string;
  fields: RecordField[];
  /** The first line of the table. */
  head: string;
  rows: number;
  /** Why nothing can be written now. */
  problem?: string;
  openElsewhere: boolean;
  /** How many wait. The list has the first ones. */
  waiting: number;
  entries: RecordEntry[];
  settled: RecordSettled[];
}

/** What a correction changes, before it is saved (`Checked`). */
export interface RecordCheck {
  entry: RecordEntry;
  others: RecordEffect[];
}

export interface RecordEffect {
  id: number;
  title: string;
  before: RecordOutcome;
  after: RecordOutcome;
}

export interface RecordDecision {
  id: number;
  revision: number;
  do: RecordDo;
  values?: Typed;
  seen: string;
}

export interface RecordDecided {
  id: number;
  /** Why it was not done. Then nothing changed. */
  problem?: string;
}
