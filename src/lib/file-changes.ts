/** The files a run changed, and the way back (`undo.rs`). */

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
