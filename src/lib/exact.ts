/**
 * An approval that shows exactly what happens next (mirror of `orchevia-core`
 * `exact.rs`). The yes stands for these words and nothing else. Right before
 * something is sent, the computer looks at everything once more.
 */
import type { OutsideKind } from './actions';
import type { Allow, NotReady, TextCheck } from './fact-check';
import { changedAppValueProblem } from './business-fields';
import { trimLikeRust } from './trim';
import type { StoredNodeResult } from './workflow';

/** How long a yes counts (`VALID_HOURS`). */
export const VALID_HOURS = 24;

export interface ExactField {
  name: string;
  value: string;
}

/** One action as it will happen (Rust `Planned`). */
/** An earlier try whose answer got lost, and what a look says about it (`exact.rs`
 * `Earlier`). */
export interface EarlierTry {
  /** Its line in the record. */
  line: number;
  /** `harmless`: once more changes nothing when it is there already. `atWork`:
   * another run does it right now. */
  found: 'there' | 'notThere' | 'nobodyKnows' | 'harmless' | 'atWork';
  /** Who it was for, when the action has several receivers. */
  target?: string;
  /** Why nobody can tell, in words. */
  why?: string;
  url?: string;
}

/** Whether the step would stop because of it (`Earlier::holds`). */
export const holds = ({ found }: EarlierTry): boolean =>
  found === 'nobodyKnows' || found === 'atWork';

export interface PlannedAction {
  nodeId: string;
  step: string;
  kind: OutsideKind;
  does: string;
  target: string;
  targetUrl?: string;
  /** What must still be the same when it is sent. */
  place: string;
  account?: string;
  title?: string;
  content: string;
  fields?: ExactField[];
  editable: boolean;
  edited?: boolean;
  was?: string;
  /** The words as the step made them, when the person changed them. */
  before?: string;
  json?: boolean;
  /** The most characters that the text can have. */
  most?: number;
  revision?: string;
  standing?: string;
  limits?: string[];
  onlyIf?: string;
  /** An earlier try did it already, so it is not done again. */
  done?: boolean;
  /** The lines in the record of earlier tries with other words. A yes means a
   * second one beside exactly these. */
  second?: number[];
  /** What became of earlier tries that got no answer. */
  earlier?: EarlierTry[];
  /** What is known about the facts in these words. */
  checks?: TextCheck[];
}

export interface ExactSource {
  kind: 'commit' | 'file';
  name: string;
  place: string;
  version: string;
  nodeId: string;
  step: string;
  /** What it is now. `null`: nobody could look. */
  now: string | null;
}

export interface ExactApproval {
  actions: PlannedAction[];
  sources?: ExactSource[];
  /** Steps after the approval that nobody can show exactly. */
  later?: { nodeId: string; step: string; why: string }[];
  /** What runs again when the person wants the new version checked. */
  again?: { nodeIds: string[]; steps: string[]; aiSteps: number };
  /** Why nothing can be approved now. */
  blocked?: string;
  /** Why an earlier yes did not count any more. */
  notice?: string;
  /** Why the words cannot go out as they are. */
  notReady?: NotReady;
  /** A name for all of it, so that a yes is for what the person saw. */
  seen: string;
  decidedAt?: string;
}

/** A changed value. Two values can have one name, so its place counts too. */
export interface ExactFieldEdit extends ExactField {
  /** Its place in the list, from 0. */
  at?: number;
}

/** The words that a person changed in one action. */
export interface ExactEdit {
  nodeId: string;
  title?: string;
  content?: string;
  fields?: ExactFieldEdit[];
}

export interface Reviewed {
  seen: string;
  edits: ExactEdit[];
  /** Facts without a source that may go out this one time. */
  allow?: Allow[];
}

/** What an approval row shows, or null for an ordinary question. */
export function exactIn(row: StoredNodeResult | undefined): ExactApproval | null {
  try {
    const about = JSON.parse(row?.structuredJson ?? '{}') as {
      exact?: ExactApproval | null;
    } | null;
    const exact = about?.exact;
    return exact !== null && exact !== undefined && Array.isArray(exact.actions)
      ? exact
      : null;
  } catch {
    return null;
  }
}

/** What a person typed into the actions, by step; a value by its place. */
export type ExactDraft = Partial<
  Record<
    string,
    { title?: string; content?: string; fields?: Partial<Record<number, string>> }
  >
>;

/** An action with what the person typed. What is done has its words already, so
 * a change from before that is about nothing any more. */
export function withDraft(action: PlannedAction, draft: ExactDraft): PlannedAction {
  const typed = draft[action.nodeId];
  if (typed === undefined || action.done === true) return action;
  return {
    ...action,
    ...(typed.title !== undefined && { title: typed.title }),
    content: typed.content ?? action.content,
    ...(action.fields !== undefined && {
      fields: action.fields.map((field, at) => ({
        ...field,
        value: typed.fields?.[at] ?? field.value,
      })),
    }),
  };
}

/** The words as one text: the content, or every value with its name. */
export const wordsOf = ({ content, fields = [] }: PlannedAction): string =>
  fields.length === 0
    ? content
    : fields.map(({ name, value }) => `${name}: ${value}`).join('\n');

/** A title as it goes out: one line, with one space between its words. */
export const plainTitle = (title: string): string =>
  trimLikeRust(title).replace(/\p{White_Space}+/gu, ' ');

/** Only what differs from what was shown. */
export function editsOf(exact: ExactApproval, draft: ExactDraft): ExactEdit[] {
  return exact.actions.flatMap((action) => {
    const now = withDraft(action, draft);
    const fields = (now.fields ?? []).flatMap(({ name, value }, at) =>
      value === action.fields?.[at]?.value ? [] : [{ name, value, at }],
    );
    const edit: ExactEdit = {
      nodeId: action.nodeId,
      ...(now.title !== undefined &&
        now.title !== action.title &&
        plainTitle(now.title) !== action.title && { title: now.title }),
      ...(now.content !== action.content && { content: now.content }),
      ...(fields.length > 0 && { fields }),
    };
    return Object.keys(edit).length > 1 ? [edit] : [];
  });
}

/** Which value a change is for, or why nobody can tell (`exact.rs` `place_of`). */
export function placeOf(action: PlannedAction, edit: ExactFieldEdit): number {
  const { name } = edit;
  const same = (action.fields ?? []).flatMap((field, at) =>
    field.name === name ? [at] : [],
  );
  const at = edit.at ?? same[0];
  if (at === undefined || same.length === 0)
    throw new Error(`“${action.step}” has no value ${name}.`);
  if (!same.includes(at))
    throw new Error(
      'What will be sent changed since you opened this. Look at it again, then decide.',
    );
  if (edit.at === undefined && same.length > 1)
    throw new Error(
      `“${action.step}” has more than one value “${name}”, and this version of the page does not say which one you changed. Update Orchevia here, or decide on the computer.`,
    );
  return at;
}

/** Services refuse or cut a longer title of a message. */
export const MAX_MESSAGE_TITLE = 150;

/** Why the words cannot go out like this, or null (`exact.rs` `change`). */
export function draftProblem(action: PlannedAction, draft: ExactDraft): string | null {
  const now = withDraft(action, draft);
  const most = Math.min(action.most ?? 100_000, 100_000);
  if (now.content !== action.content) {
    if (now.content.trim() === '')
      return `The text for “${action.step}” is empty. Write what to send, or reject it.`;
    if (Array.from(now.content).length > most)
      return `The text for “${action.step}” is too long. It can have ${String(most)} characters.`;
    if (action.json === true) {
      try {
        JSON.parse(now.content);
      } catch {
        return `The text for “${action.step}” is not valid JSON any more. Check the quotes and brackets.`;
      }
    }
  }
  if (now.title !== undefined && now.title !== action.title) {
    if (now.title.trim() === '') return `The title for “${action.step}” is empty.`;
    const longest = action.kind === 'message' ? MAX_MESSAGE_TITLE : most;
    if (Array.from(now.title).length > longest)
      return `The title for “${action.step}” is too long. It can have ${String(longest)} characters.`;
  }
  for (const [at, { name, value }] of (now.fields ?? []).entries()) {
    if (value === action.fields?.[at]?.value) continue;
    const problem = changedAppValueProblem(action.place, name, value);
    if (problem !== null) return `“${action.step}”: ${problem}`;
  }
  return null;
}

export const shortVersion = (source: Pick<ExactSource, 'kind' | 'version'>): string =>
  source.kind === 'commit' ? source.version.slice(0, 7) : '';

/** What became of something that was read, in words. */
export function sourceState(source: ExactSource): 'same' | 'changed' | 'unknown' {
  if (source.now === null) return 'unknown';
  return source.now === source.version ? 'same' : 'changed';
}
