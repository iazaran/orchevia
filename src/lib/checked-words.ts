/** The facts in words that somebody is changing before a yes (v1.2.0). */
import { useEffect, useState } from 'react';
import { getBackend } from './backend';
import type { FactNotes } from './decision-drafts';
import { errorMessage } from './errors';
import {
  draftProblem,
  editsOf,
  type ExactApproval,
  type ExactDraft,
  type PlannedAction,
} from './exact';
import { noteKey, openProblems, type Allow, type TextCheck } from './fact-check';

/** How long to wait after the last key. */
const PAUSE_MS = 400;

interface Compared {
  /** The words and the sources that this is about. */
  of: string;
  checks?: TextCheck[];
  problem?: string;
}

export interface WordsChecked {
  checks?: TextCheck[];
  problem?: string;
}

/**
 * For each action the result of its checks for the words as they are now.
 * Changed words are compared again; until then there is no result.
 */
export function useCheckedWords(
  runId: string,
  approvalId: number,
  exact: ExactApproval | null,
  draft: ExactDraft,
  /** Another look at the sources is a reason to compare again. */
  looks: number,
): (action: PlannedAction) => WordsChecked {
  const [compared, setCompared] = useState<Partial<Record<string, Compared>>>({});
  const edits = exact === null ? [] : editsOf(exact, draft);
  const wanted = (exact?.actions ?? []).flatMap((action) => {
    const edit = edits.find((one) => one.nodeId === action.nodeId);
    if (edit === undefined || action.checks === undefined) return [];
    if (draftProblem(action, draft) !== null) return [];
    const from = action.checks.map((check) => check.evidence);
    return [{ edit, of: JSON.stringify([edit, from, looks]) }];
  });
  const open = JSON.stringify(
    wanted.filter(({ edit, of }) => compared[edit.nodeId]?.of !== of),
  );
  useEffect(() => {
    const left = JSON.parse(open) as typeof wanted;
    if (left.length === 0) return;
    let alive = true;
    const timer = setTimeout(() => {
      for (const { edit, of } of left)
        getBackend()
          .checkWords(runId, approvalId, edit)
          .then(
            (checks): Compared => ({ of, checks }),
            (err: unknown): Compared => ({ of, problem: errorMessage(err) }),
          )
          .then((found) => {
            if (alive) setCompared((all) => ({ ...all, [edit.nodeId]: found }));
          })
          .catch(() => undefined);
    }, PAUSE_MS);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [open, runId, approvalId]);
  return (action) => {
    if (!edits.some((one) => one.nodeId === action.nodeId))
      return action.checks === undefined ? {} : { checks: action.checks };
    const want = wanted.find((one) => one.edit.nodeId === action.nodeId);
    const found = compared[action.nodeId];
    if (want === undefined || found?.of !== want.of) return {};
    const { checks, problem } = found;
    return {
      ...(checks !== undefined && { checks }),
      ...(problem !== undefined && { problem }),
    };
  };
}

export interface FactsAnswer {
  /** Facts that may go out this one time, with the reason. */
  allow: Allow[];
  /** How many still need a change or a reason. */
  open: number;
  /** Words that are not compared yet. */
  waiting: boolean;
}

/** What the answer says about the facts, and what is still missing. */
export function answerFacts(
  exact: ExactApproval,
  checked: (action: PlannedAction) => WordsChecked,
  notes: FactNotes,
): FactsAnswer {
  const answer: FactsAnswer = { allow: [], open: 0, waiting: false };
  for (const action of exact.actions) {
    if (action.checks === undefined || action.done === true) continue;
    const { checks } = checked(action);
    if (checks === undefined) answer.waiting = true;
    for (const check of checks ?? [])
      for (const { key } of openProblems(check)) {
        const note = (notes[action.nodeId]?.[noteKey(check, key)] ?? '').trim();
        if (note === '') answer.open += 1;
        else answer.allow.push({ nodeId: action.nodeId, check: check.nodeId, key, note });
      }
  }
  return answer;
}
