/** The checks of the person in the browser copy (twin of `engine/checking.rs`). */
import {
  brokenChecks,
  checksOn,
  givenTo,
  markOf,
  stoppedByCheck,
  type BrokenCheck,
  type Check,
  type ChecksMark,
} from './checks';
import type { AgentProfile } from './agents';
import { withItsRules } from './ai-rules';
import { actsByItself } from './exact-steps';
import { originsOf, OUTSIDE_INPUTS, type Origins } from './outside';
import { canOnlyRead } from './rehearsal';
import { mailsOf, type Mails } from './theirs';
import type { StoredRun, Workflow, WorkflowNode } from './workflow';

/** What somebody else wrote in this run. */
export const originsOfRun = (workflow: Workflow, run: StoredRun | undefined): Origins =>
  originsOf(
    workflow,
    Object.keys(run?.inputs ?? {}).filter((name) => name in OUTSIDE_INPUTS),
    run?.execution?.nested?.made,
  );

/** What comes from a mail in this run, also in one that another started. `values`:
 * those of this moment. */
export const mailsOfRun = (
  workflow: Workflow,
  run: StoredRun | undefined,
  values: Readonly<Record<string, string>>,
): Mails =>
  mailsOf(workflow, run?.execution?.nested?.theirs, {
    values,
    origins: originsOfRun(workflow, run),
    copy: run?.execution?.worktree,
  });

export interface MockJudge {
  mark: (broken: readonly BrokenCheck[]) => ChecksMark;
  broken: (answer: string) => BrokenCheck[];
  /** Not when it sends or changes something by itself. */
  mayAskAgain: boolean;
  /** What the pretend AI writes when it is told what was wrong. */
  again: (answer: string) => string;
}

const LETTERS = /[.*+?^${}()|[\]\\]/g;

/** A pretend AI changes its words just as the checks want them. */
function better(checks: readonly Check[], answer: string): string {
  let text = answer;
  for (const { test } of checks)
    if (test.kind === 'without')
      for (const word of test.words)
        text = text.replace(new RegExp(word.trim().replace(LETTERS, '\\$&'), 'giu'), '');
  for (const { test } of checks)
    if (test.kind === 'atMost')
      text = text.trim().split(/\s+/).slice(0, test.count).join(' ');
  for (const { test } of checks) {
    if (test.kind === 'with') text = [text, ...test.words].join('\n');
    if (test.kind === 'starts') text = `${test.words[0] ?? ''} ${text}`;
  }
  for (const { test } of checks)
    if (test.kind === 'ends') text = `${text}\n${test.words[0] ?? ''}`;
  return text.trim();
}

/** What tests the answers of one step, or null without checks that are on. The
 * `writer` writes a wrong answer once more, when it can be held to reading. */
export function judgeOf(
  workflow: Pick<Workflow, 'defaults'>,
  node: WorkflowNode,
  vars: Readonly<Record<string, string>>,
  mails: Mails,
  writer?: AgentProfile,
): MockJudge | null {
  const checks = checksOn(node);
  if (checks.length === 0) return null;
  const given = givenTo(withItsRules(workflow.defaults, node), vars, mails);
  return {
    mark: (broken) => markOf(checks, broken),
    broken: (answer) => brokenChecks(checks, answer, given),
    mayAskAgain: writer !== undefined && canOnlyRead(writer) && !actsByItself(node),
    again: (answer) => better(checks, answer),
  };
}

/** What a stopped or repeated answer says. */
export const problemOf = (broken: readonly BrokenCheck[], more: boolean): string =>
  `${stoppedByCheck(broken)}${more ? ' The AI writes it once more.' : ''}`;
