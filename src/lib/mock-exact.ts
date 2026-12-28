import type { OutlookAccount } from './outlook';
import { referencedVariables } from './agents';
import {
  draftProblem,
  holds,
  placeOf,
  plainTitle,
  withDraft,
  wordsOf,
  type ExactApproval,
  type Reviewed,
} from './exact';
import type { OutsideKind } from './actions';
import type { ExactEdit, ExactField, ExactSource, PlannedAction } from './exact';
import { outsideKind } from './exact-steps';
import { makesInvoice } from './file-step';
import type { MockBusiness } from './mock-business';
import type { RecordPreview } from './mock-records';
import {
  compareText,
  openProblems,
  outgoingText,
  whyNot,
  type Allow,
  type Evidence,
  type NotReady,
  type TextCheck,
} from './fact-check';
import { jobPlace, mockShownStep, shownValues } from './mock-rehearsal';
import { templatesOf, variablesIn } from './outside';
import { dependsOnUnknown, shownReason } from './rehearsal';
import { stepLabel } from './run-report';
import { textHash } from './text-hash';
import { missingIn } from './unfinished';
import { findLoopEdges, type Workflow, type WorkflowNode } from './workflow';

/** The steps up to the next approval, with the condition that leads there. */
function stepsAhead(
  workflow: Workflow,
  approval: string,
): { node: WorkflowNode; onlyIf?: string }[] {
  const loops = findLoopEdges(workflow);
  const found: { node: WorkflowNode; onlyIf?: string }[] = [];
  const known = new Set<string>();
  const open: { id: string; onlyIf?: string }[] = [{ id: approval }];
  for (let next = open.shift(); next !== undefined; next = open.shift()) {
    const at = next;
    const from = workflow.nodes.find((node) => node.id === at.id);
    for (const edge of workflow.edges) {
      if (edge.source !== at.id || loops.has(edge.id) || from === undefined) continue;
      const node = workflow.nodes.find((one) => one.id === edge.target);
      const failure = edge.label === 'failure';
      if (
        node === undefined ||
        (at.id === approval && failure) ||
        node.type === 'approval' ||
        node.type === 'end' ||
        known.has(node.id)
      )
        continue;
      known.add(node.id);
      const name = stepLabel(from.id, from.label);
      const onlyIf = failure
        ? `Only when “${name}” fails.`
        : from.type === 'condition'
          ? `Only when “${name}” leads there.`
          : at.onlyIf;
      const when = onlyIf === undefined ? {} : { onlyIf };
      found.push({ node, ...when });
      open.push({ id: node.id, ...when });
    }
  }
  return found;
}

/** A check of this run that came before (`engine/facts.rs` `Known`). */
export interface MockKnown {
  nodeId: string;
  step: string;
  /** The text that the step checked, and where it comes from. */
  draft: string;
  source: string;
  passed: boolean;
  evidence: Evidence;
  name: string;
}

const plain = (text: string): string => text.trim().split(/\s+/).join(' ');
const valueName = (name: string): string => name.replace(/\.output$/, '');

/** The checks that looked at these words, made again (`Facts::on`, `check`). */
function checked(
  node: WorkflowNode,
  action: PlannedAction,
  known: readonly MockKnown[],
): PlannedAction {
  if (known.length === 0) return action;
  const words = outgoingText(action);
  const used = new Set(variablesIn(templatesOf(node)).map(valueName));
  const on = known.filter(
    (one) =>
      (plain(one.draft) !== '' && plain(words).includes(plain(one.draft))) ||
      referencedVariables(one.source).some((name) => used.has(valueName(name))),
  );
  const last = known.at(-1);
  if (on.length === 0)
    return words.trim() === '' || last === undefined
      ? action
      : {
          ...action,
          limits: [
            ...(action.limits ?? []),
            `“${last.step}” did not check these words, because they are not the text that it read.`,
          ],
        };
  return {
    ...action,
    checks: on.map(({ nodeId, step, evidence, name }) => ({
      nodeId,
      step,
      report: compareText(evidence, words),
      ...(evidence.pass.length > 0 && { pass: evidence.pass }),
      evidence: name,
    })),
  };
}

/** Why an approval is not ready (`Exact::why_not_ready`). */
function whyNotReady(exact: ExactApproval): NotReady | null {
  const checks = exact.actions.flatMap((action) => action.checks ?? []);
  const reasons = checks.flatMap((check) => {
    const why = whyNot(check.report, openProblems(check));
    return why === null ? [] : [{ why, back: check.report.takenBack?.why === why.why }];
  });
  const back = reasons.find((one) => one.back);
  if (back !== undefined) return back.why;
  if (exact.blocked !== undefined) return { why: exact.blocked };
  return reasons[0]?.why ?? null;
}

/** What the preview shows before a yes (`engine/exact.rs` `prepare`). */
export function mockExact(
  workflow: Workflow,
  approval: string,
  vars: Record<string, string>,
  file: (node: WorkflowNode) => string,
  app: (node: WorkflowNode) => string | undefined,
  mailboxes: readonly OutlookAccount[] = [],
  sources: ExactSource[] = [],
  known: readonly MockKnown[] = [],
  records?: (node: WorkflowNode) => RecordPreview | undefined,
  inApp?: (node: WorkflowNode) => ReturnType<MockBusiness['plan']>,
  before: (action: PlannedAction) => Partial<PlannedAction> = () => ({}),
): ExactApproval {
  const exact: ExactApproval = { actions: [], seen: '' };
  const later: NonNullable<ExactApproval['later']> = [];
  const unknown = new Set<string>();
  for (const { node, onlyIf } of stepsAhead(workflow, approval)) {
    const step = stepLabel(node.id, node.label);
    const uses = dependsOnUnknown(node, unknown);
    unknown.add(node.id);
    const kind = outsideKind(node);
    const say = (why: string): void => {
      later.push({ nodeId: node.id, step, why });
    };
    if (missingIn(node) !== undefined)
      say('This step is not finished, so the run stops there.');
    else if (node.type === 'workflow')
      say('It runs another workflow. That one asks for itself.');
    else if (node.type === 'agent')
      say('An AI does this step, so its words exist only when it runs.');
    else if (node.type === 'command' && shownReason(node, undefined) !== null)
      say('A program does this step. Orchevia cannot see what it does before it runs.');
    else if (kind !== null && uses)
      say('It uses the result of a step that runs only after your yes.');
    else if (kind !== null) {
      try {
        if (node.config.appAction !== undefined && inApp !== undefined) {
          exact.actions.push({
            nodeId: node.id,
            step,
            kind,
            ...inApp(node),
            ...(onlyIf !== undefined && { onlyIf }),
          });
          continue;
        }
        const found = records?.(node);
        if (found !== undefined) {
          exact.actions.push(plannedRows(node, step, file(node), found, onlyIf));
          continue;
        }
        const { what, text } = mockShownStep(workflow, node, 'sends', vars, {
          command: '',
          app: app(node),
          mailboxes,
          file: file(node),
        }).about.rehearsed;
        const values = shownValues(node, vars);
        const job = jobPlace(workflow, node, vars);
        const action = {
          ...planned(node, step, kind, what, text, values, onlyIf),
          ...(job !== null && {
            does: job.does,
            target: job.place,
            place: job.place,
            editable: (values ?? []).length > 0,
          }),
          ...(node.config.githubOp?.op === 'pushBranch' && { editable: false }),
        };
        exact.actions.push(checked(node, action, known));
      } catch (error) {
        say('It could not be prepared.');
        exact.blocked ??= `“${step}” cannot be prepared: ${
          error instanceof Error ? error.message : String(error)
        }`;
      }
    }
  }
  const all: ExactApproval = {
    ...exact,
    actions: exact.actions.map((action) => {
      const now = { ...action, ...before(action) };
      if (now.done !== true) return now;
      // Its words went out already, so nobody has to check them now.
      const { checks: _checks, ...rest } = now;
      return rest;
    }),
    ...(later.length > 0 && { later }),
    ...(sources.length > 0 && { sources }),
  };
  const old = sources.find((one) => one.now !== null && one.now !== one.version);
  if (old !== undefined) {
    const { name, version, now } = old;
    all.blocked = `${name} has a new commit since it was read: ${version.slice(0, 7)} is now ${(now ?? '').slice(0, 7)}. Nothing is sent for the older version.`;
    all.again = { nodeIds: [old.nodeId], steps: [old.step], aiSteps: 0 };
  }
  const stopped = known.filter(
    (one) =>
      one.passed &&
      all.actions.some((action) =>
        (action.checks ?? []).some(
          (check) => check.nodeId === one.nodeId && openProblems(check).length > 0,
        ),
      ),
  );
  if (all.again === undefined && stopped.length > 0)
    all.again = {
      nodeIds: stopped.map((one) => one.nodeId),
      steps: stopped.map((one) => one.step),
      aiSteps: 0,
    };
  const notReady = whyNotReady(all);
  if (notReady !== null) all.notReady = notReady;
  const seen = JSON.stringify(all, (key, value: unknown) =>
    key === 'evidence' || key === 'again' ? undefined : value,
  );
  return { ...all, seen: textHash(seen) };
}

/** The rows for a table. A value is corrected where the entries wait. */
const plannedRows = (
  node: WorkflowNode,
  step: string,
  place: string,
  found: RecordPreview,
  onlyIf: string | undefined,
): PlannedAction => ({
  nodeId: node.id,
  step,
  kind: 'file',
  does: found.does,
  target: place,
  place,
  content: found.content,
  editable: false,
  revision: found.revision,
  limits: found.notes,
  ...(onlyIf !== undefined && { onlyIf }),
});

function planned(
  node: WorkflowNode,
  step: string,
  kind: OutsideKind,
  what: string,
  text: string,
  values: ExactField[] | undefined,
  onlyIf: string | undefined,
): PlannedAction {
  const message = /^Send “([\s\S]*)” to ([\s\S]*)$/.exec(what);
  const about = {
    nodeId: node.id,
    step,
    kind,
    place: what,
    editable: true,
    ...(onlyIf !== undefined && { onlyIf }),
  };
  if (kind === 'message' && message !== null)
    return {
      ...about,
      does: 'Send a message',
      target: message[2] ?? '',
      title: message[1] ?? '',
      content: text,
      most: 3500,
    };
  if (kind === 'draft')
    return {
      ...about,
      does: 'Write a reply draft. Nothing is sent',
      target: / into (.*)\. Nothing is sent$/.exec(what)?.[1] ?? what,
      content: text,
      most: 50_000,
    };
  if (values !== undefined)
    return { ...about, does: what, target: what, content: '', fields: values };
  const target = {
    comment: /(pull request|issue) \S+$/.exec(what)?.[0],
    file: what.replace(
      /^(Save, over the one before,|Save the file|Save the e-invoice as|Add to) /,
      '',
    ),
    web: what.replace(/^(?:Send the e-invoice .* with )?[A-Z]+ /, ''),
  }[kind as 'comment' | 'file' | 'web'];
  return {
    ...about,
    does: what,
    target: target ?? what,
    content: text,
    ...(((kind === 'web' && node.config.http?.body === undefined) ||
      // An e-invoice was checked as it is.
      node.config.http?.invoice !== undefined ||
      makesInvoice(node)) && { editable: false }),
    ...(node.config.http?.body?.type === 'json' && { json: true }),
  };
}

/** Gives back what a check compared its text with. */
export type KeptEvidence = (check: TextCheck) => Evidence | undefined;

/** Put in the words of the person, and check them (`exact.rs` `change`). */
export function mockChange(
  action: PlannedAction,
  edit: ExactEdit,
  kept: KeptEvidence,
): PlannedAction {
  const typed = {
    ...(edit.title !== undefined && { title: edit.title }),
    ...(edit.content !== undefined && { content: edit.content }),
    ...(edit.fields !== undefined && {
      fields: Object.fromEntries(
        edit.fields.map((field) => [placeOf(action, field), field.value]),
      ),
    }),
  };
  const draft = { [action.nodeId]: typed };
  const problem = draftProblem(action, draft);
  if (problem !== null) throw new Error(problem);
  const { title, ...rest } = withDraft(action, draft);
  const same = title === undefined || plainTitle(title) === action.title;
  const words: PlannedAction = {
    ...rest,
    ...(title !== undefined && { title: same ? action.title : plainTitle(title) }),
  };
  const changed = (['title', 'content', 'fields'] as const).some(
    (part) => JSON.stringify(words[part]) !== JSON.stringify(action[part]),
  );
  if (!changed) return action;
  const now: PlannedAction = {
    ...words,
    edited: true,
    before: action.before ?? wordsOf(action),
  };
  if (action.checks === undefined) return now;
  const goesOut = outgoingText(now);
  return {
    ...now,
    checks: action.checks.map((check) => {
      const evidence = kept(check);
      if (evidence === undefined)
        throw new Error(
          `The sources of “${check.step}” are not kept any more. Look again, then decide.`,
        );
      const { allowed: _allowed, ...rest } = check;
      return { ...rest, report: compareText(evidence, goesOut) };
    }),
  };
}

/** Let through what the person wrote a reason for, one after the other. */
function letThrough(actions: readonly PlannedAction[], allow: Allow): PlannedAction[] {
  const found = actions
    .filter(({ nodeId }) => nodeId === allow.nodeId)
    .flatMap(({ checks = [] }) => checks)
    // An older page does not say which check it is.
    .filter(({ nodeId }) => (allow.check ?? '') === '' || allow.check === nodeId)
    .flatMap((check) =>
      openProblems(check)
        .filter(({ key }) => key === allow.key)
        .slice(0, 1)
        .map((problem) => ({ check, problem })),
    );
  const [one, other] = found;
  if (one === undefined)
    throw new Error(
      'You allowed something that this text does not say. Look at it again.',
    );
  const { check, problem } = one;
  if (other !== undefined)
    throw new Error(
      `Several checks stop “${problem.words}”, and each one needs its own reason. Load this page again, then decide.`,
    );
  const note = allow.note.trim();
  if (note === '')
    throw new Error(
      `Write why “${problem.words}” may go out although it is not supported.`,
    );
  return actions.map((action) => ({
    ...action,
    ...(action.checks !== undefined && {
      checks: action.checks.map((own) =>
        own === check
          ? { ...check, allowed: [...(check.allowed ?? []), { ...problem, note }] }
          : own,
      ),
    }),
  }));
}

/** The yes of the person, or why it does not count (`exact.rs` `decide`). */
export function mockDecide(
  exact: ExactApproval,
  reviewed: Reviewed | undefined,
  kept: KeptEvidence = () => undefined,
): ExactApproval {
  if (reviewed === undefined)
    throw new Error(
      'This approval shows the exact text that is sent, and this version of the page cannot show it. Update Orchevia here, or decide on the computer.',
    );
  if (reviewed.seen !== exact.seen)
    throw new Error(
      'What will be sent changed since you opened this. Look at it again, then decide.',
    );
  if (exact.blocked !== undefined) throw new Error(exact.blocked);
  for (const { step, earlier = [] } of exact.actions) {
    if (earlier.some((one) => one.found === 'atWork'))
      throw new Error(
        `Another run is doing “${step}” right now. Wait until it is finished, then look again.`,
      );
    if (earlier.some(holds))
      throw new Error(
        `Nobody can tell yet whether an earlier try already did “${step}”. Say whether it is there, then look again.`,
      );
  }
  // The person typed it before somebody saw that this is there already.
  const isDone = (nodeId: string): boolean =>
    exact.actions.some((one) => one.nodeId === nodeId && one.done === true);
  const edits = reviewed.edits.filter((one) => !isDone(one.nodeId));
  if (edits.some(({ nodeId }) => !exact.actions.some((one) => one.nodeId === nodeId)))
    throw new Error('One of the changed texts belongs to no action of this approval.');
  let actions = exact.actions.map((action) => {
    const edit = edits.find((one) => one.nodeId === action.nodeId);
    return edit === undefined ? action : mockChange(action, edit, kept);
  });
  for (const allow of (reviewed.allow ?? []).filter((one) => !isDone(one.nodeId)))
    actions = letThrough(actions, allow);
  for (const { step, checks = [], done } of actions)
    for (const check of done === true ? [] : checks) {
      const open = whyNot(check.report, openProblems(check));
      if (open !== null)
        throw new Error(
          `The text for “${step}” is not ready. ${open.why} Change the words, or allow it this one time and write why.`,
        );
    }
  const { notice: _notice, again: _again, notReady: _notReady, ...rest } = exact;
  return { ...rest, actions, decidedAt: new Date().toISOString() };
}
