import type { ExactDraft } from './exact';

export type FactNotes = Partial<Record<string, Partial<Record<string, string>>>>;

/** What a person typed at a question and did not send yet. */
export interface DecisionDraft {
  note: string;
  words: ExactDraft;
  /** Why facts without a source may go out: by the step, then by the check and
   * the fact (`noteKey`). */
  allow?: FactNotes;
}

/** The most questions whose texts are kept, oldest first out. */
const KEPT = 50;
const drafts = new Map<string, DecisionDraft>();
const looks = new Map<string, number>();

const keyOf = (runId: string, rowId: number): string => `${runId}/${String(rowId)}`;

/** Kept while the window is open, so that leaving the page loses nothing. */
export const draftOf = (runId: string, rowId: number): DecisionDraft =>
  drafts.get(keyOf(runId, rowId)) ?? { note: '', words: {} };

export function keepDraft(runId: string, rowId: number, draft: DecisionDraft): void {
  const key = keyOf(runId, rowId);
  drafts.delete(key);
  if (
    draft.note !== '' ||
    Object.keys(draft.words).length > 0 ||
    Object.keys(draft.allow ?? {}).length > 0
  )
    drafts.set(key, draft);
  const [oldest] = drafts.keys();
  if (drafts.size > KEPT && oldest !== undefined) drafts.delete(oldest);
}

/** How long a look at the sources is good enough for opening the page again. */
export const LOOK_AGAIN_MS = 60_000;

/** Whether it is time to look again, and remember that somebody does. */
export function shouldLook(runId: string, rowId: number, now: number): boolean {
  const key = keyOf(runId, rowId);
  const last = looks.get(key);
  if (last !== undefined && now - last < LOOK_AGAIN_MS) return false;
  looks.set(key, now);
  return true;
}

export function __forgetDecisionsForTests(): void {
  drafts.clear();
  looks.clear();
}
