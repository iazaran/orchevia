/** Mirrors `StartProblem` in `crates/core/src/start_problem.rs`. */

export type StartProblemKind = 'damaged' | 'noSpace' | 'noAccess' | 'inUse' | 'other';

export interface AutomaticCopy {
  name: string;
  madeAt: string;
  /** Holds what a restore replaced. Else it was made before an update. */
  beforeRestore: boolean;
}

export interface StartProblem {
  kind: StartProblemKind;
  /** The words of the system, for a report. */
  detail: string;
  version: string;
  /** The file with everything Orchevia stores. */
  database: string;
  copies: AutomaticCopy[];
}

/** The page of the window that opens when the database cannot be opened. */
export const START_PROBLEM_HASH = '#start-problem';

/** What happened and what to do first. */
export const START_PROBLEM_TEXT: Record<StartProblemKind, string> = {
  damaged:
    'The file with your workflows and runs is damaged. A power cut or a fault of the disk can do that. Orchevia has deleted nothing.',
  noSpace:
    'The disk is full, and Orchevia needs some room to work with your data. Your data is still there. Free up some space, then try again.',
  noAccess:
    'Orchevia may not read or change the folder with your data. Check that its disk is connected and that the folder belongs to your account, then try again.',
  inUse:
    'Another program is using the file with your data. Close other copies of Orchevia or restart the computer, then try again.',
  other: 'Something stopped Orchevia from reading your data. Try again first.',
};

/** Whether an older copy can help. It cannot when the file itself is fine. */
export function copiesHelp(kind: StartProblemKind): boolean {
  return kind === 'damaged' || kind === 'other';
}
