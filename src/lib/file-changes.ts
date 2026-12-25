/** The files a run changed, and the way back (`undo.rs`). */

import { formatTime } from './time';

/** `0` turns it off. */
export const UNDO_SETTING = 'undo.files';
export const UNDO_DAYS = 14;

export interface FileChange {
  path: string;
  folder: string;
  relPath: string;
  kind: 'changed' | 'new' | 'deleted';
  /**
   * `later`: something else changed it too. `noCopy`: too large to copy.
   * `undone`: the person put it back. `own`: and changed it since.
   */
  state: 'ready' | 'later' | 'noCopy' | 'undone' | 'own';
  /** Which version the list shows. Another one is not touched. */
  seen: string;
  /** Putting it back would undo the work of this run too, so it stays. */
  other?: OtherRun;
  /** What another run changed since cannot be read, so it stays too. */
  unread?: boolean;
}

/** Another run that changed the same file, for example with rows of its own. */
export interface OtherRun {
  runId: string;
  /** The workflow that ran. */
  name: string;
  at: string;
  /** It changed the file only after this run, so it can be put back first. */
  isLater: boolean;
}

/** Whether the person can choose to put it back. */
export const canGoBack = ({ state, other, unread }: FileChange): boolean =>
  state !== 'noCopy' && other === undefined && unread !== true;

export const UNREAD =
  'Something else changed it too. What another run changed cannot be read, so nobody knows whether its work would be lost. That is why it stays.';

/** Why a file stays that another run changed too. */
export function whyItStays({ name, at, isLater }: OtherRun): string {
  const [day, by] = [formatTime(at), name.trim()];
  if (by === '')
    return isLater
      ? `Another run changed it too, on ${day}. That would be lost, so it stays. Undo that run first, or take out by hand what this run wrote.`
      : `Another run changed it at the same time, on ${day}. That would be lost, so it stays. Take out by hand what this run wrote.`;
  return isLater
    ? `“${by}” changed it too, on ${day}. That would be lost, so it stays. Undo that run first, or take out by hand what this run wrote.`
    : `“${by}” changed it at the same time, on ${day}. That would be lost, so it stays. Take out by hand what this run wrote.`;
}

export type ChosenFile = Pick<FileChange, 'path' | 'seen'>;

export interface RunChanges {
  files: FileChange[];
  /** Some files of the folders were not looked at. */
  partial: boolean;
  /** The run went to another Git branch or commit. */
  branchMoved: boolean;
  keptUntil?: string;
  /** What the last try could not do. */
  problems: { relPath: string; problem: string }[];
  /** Files that the last try wrote beside those that the person changed. */
  saved: string[];
}

export const NO_CHANGES: RunChanges = {
  files: [],
  partial: false,
  branchMoved: false,
  problems: [],
  saved: [],
};

export const countFiles = (count: number): string =>
  count === 1 ? '1 file' : `${String(count)} files`;

/** “2 changed, 1 new, 1 deleted” */
export function changesInWords(files: readonly FileChange[]): string {
  return (['changed', 'new', 'deleted'] as const)
    .map((kind) => [files.filter((file) => file.kind === kind).length, kind] as const)
    .filter(([count]) => count > 0)
    .map(([count, kind]) => `${String(count)} ${kind}`)
    .join(', ');
}
