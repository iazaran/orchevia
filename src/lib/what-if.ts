/** "What if": a model of a process that can be changed without risk. Mirrors
 * the types of `crates/core/src/what_if.rs`. */
import type { Between, Change } from './what-if-change';
import type { NodeKind, Workflow } from './workflow';

export type { Between, Change } from './what-if-change';

/** What the person can type about a step. Times in milliseconds, shares from 0
 * to 1, costs in USD. */
export type What = 'took' | 'wait' | 'fails' | 'yes' | 'cost' | 'items';

export interface Assumed extends Between {
  workflowId: string;
  stepId: string;
  what: What;
}

export interface WhatIfRequest {
  workflowId: string;
  /** The workflow as it is in the editor, when that is not saved. */
  edited?: Workflow;
  changes: Change[];
  assumed: Assumed[];
  /** How many pieces of work come in, typed by the person. */
  perWeek?: Between;
  /** How many minutes a person works on one decision. */
  minutes?: Between;
}

/** Where most of the possible worlds lie. */
export interface Range extends Between {
  mid: number;
}

/** What was seen: half of them took at most `typical`, nine of ten `slow`. */
export interface Usual {
  typical: number;
  slow: number;
  count: number;
}

export interface Count {
  yes: number;
  of: number;
}

export interface OtherAi {
  profileId: string;
  runs: number;
  tests: number;
  took: Usual | null;
  cost: Usual | null;
}

export interface StepView {
  workflowId: string;
  /** The name of the workflow, for a step of one that another runs. */
  within?: string;
  stepId: string;
  label: string;
  kind: NodeKind;
  profileId?: string;
  runs: number;
  /** Runs in which its settings were different from now. */
  older: number;
  took?: Usual;
  fails?: Count;
  failsAgain?: Count;
  yes?: Count;
  cost?: Usual;
  unknownCosts: number;
  asked?: Count;
  wait?: Usual;
  rejected?: Count;
  items?: Usual;
  maxAttempts: number;
  /** For steps that send or change something outside: a person looks before. */
  looked?: boolean;
  others?: OtherAi[];
  missing?: What[];
  runIds: string[];
}

export interface ProcessView {
  workflowId: string;
  name: string;
  runs: number;
  finished: number;
  failed: number;
  stopped: number;
  open: number;
  since?: string;
  /** Pieces of work in the days that were looked at. */
  pieces: number;
  days: number;
  enough: boolean;
  /** Why the next piece of work starts when the one before is over. */
  inTurn?: 'folder' | 'automation';
  limited?: Count;
  entries?: { waiting: number; wait?: Usual };
  steps: StepView[];
}

export interface Waiting {
  kind: 'start' | 'approval' | 'answer' | 'limit';
  workflowId: string;
  stepId: string;
  label: string;
  ms: Range;
  /** How many pieces stand here at any moment. */
  pieces?: Range;
  come: Range;
}

export interface StepRef {
  workflowId: string;
  stepId: string;
  label: string;
}

export interface Side {
  typicalMs?: Range;
  slowMs?: Range;
  workMs?: Range;
  waitMs?: Range;
  decisions: Range;
  personMinutes?: Range;
  personHours?: Range;
  costUsd?: Range;
  monthUsd?: Range;
  /** Not every price is known, so the costs can be too high or too low. */
  costsPartly: boolean;
  usesAi: boolean;
  perWeek?: Range;
  fails: Range;
  rejected: Range;
  waiting: Waiting[];
  failsAt: (StepRef & { share: Range })[];
  goesOut: (StepRef & { looked: boolean })[];
  /** Whether more comes in than can be done. */
  grows: 'no' | 'maybe' | 'yes';
  missing: (StepRef & { what: What })[];
}

export type Verdict = 'less' | 'more' | 'same' | 'unclear';

export interface Shift extends Range {
  verdict: Verdict;
}

export interface Difference {
  typicalMs?: Shift;
  slowMs?: Shift;
  waitMs?: Shift;
  costUsd?: Shift;
  monthUsd?: Shift;
  fails?: Shift;
  decisions?: Shift;
  personHours?: Shift;
}

export type NoteKind =
  | 'againUnknown'
  | 'answersUnknown'
  | 'ruleUnknown'
  | 'approvalUnknown'
  | 'nobodyLooks'
  | 'sameFiles'
  | 'changed';

export interface WhatIfNote {
  kind: NoteKind;
  stepId: string;
  label: string;
}

export interface WhatIf {
  view: ProcessView;
  before: Side;
  after?: Side;
  difference?: Difference;
  /** The workflow with the changes that the editor can take over. */
  workflow?: Workflow;
  notes: WhatIfNote[];
}

/** From here on the runs say something. */
export const ENOUGH_RUNS = 5;
