/**
 * An approval that shows exactly what happens next (mirror of `orchevia-core`
 * `exact.rs`). The yes stands for these words and nothing else. Right before
 * something is sent, the computer looks at everything once more.
 */
import type { OutsideKind } from './actions';
import type { Allow, NotReady, TextCheck } from './fact-check';
import { changedAppValueProblem } from './business-fields';
import type { StoredNodeResult } from './workflow';

/** How long a yes counts (`VALID_HOURS`). */
export const VALID_HOURS = 24;

export interface ExactField {
  name: string;
  value: string;
}

/** One action as it will happen (Rust `Planned`). */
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

/** The words that a person changed in one action. */
export interface ExactEdit {
  nodeId: string;
  title?: string;
  content?: string;
  fields?: ExactField[];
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

/** What a person typed into the actions, by step. */
export type ExactDraft = Partial<
  Record<string, { title?: string; content?: string; fields?: Record<string, string> }>
>;

/** An action with what the person typed. */
export function withDraft(action: PlannedAction, draft: ExactDraft): PlannedAction {
  const typed = draft[action.nodeId];
  if (typed === undefined) return action;
  return {
    ...action,
    ...(typed.title !== undefined && { title: typed.title }),
    content: typed.content ?? action.content,
    ...(action.fields !== undefined && {
      fields: action.fields.map((field) => ({
        ...field,
        value: typed.fields?.[field.name] ?? field.value,
      })),
    }),
  };
}

/** The words as one text: the content, or every value with its name. */
export const wordsOf = ({ content, fields = [] }: PlannedAction): string =>
  fields.length === 0
    ? content
    : fields.map(({ name, value }) => `${name}: ${value}`).join('\n');

/** Only what differs from what was shown. */
export function editsOf(exact: ExactApproval, draft: ExactDraft): ExactEdit[] {
  return exact.actions.flatMap((action) => {
    const now = withDraft(action, draft);
    const fields = (now.fields ?? []).filter(
      (field, index) => field.value !== action.fields?.[index]?.value,
    );
    const edit: ExactEdit = {
      nodeId: action.nodeId,
      ...(now.title !== action.title && now.title !== undefined && { title: now.title }),
      ...(now.content !== action.content && { content: now.content }),
      ...(fields.length > 0 && { fields }),
    };
    return Object.keys(edit).length > 1 ? [edit] : [];
  });
}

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
  if (now.title !== action.title && (now.title ?? '').trim() === '')
    return `The title for “${action.step}” is empty.`;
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
