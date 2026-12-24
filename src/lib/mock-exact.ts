import type { OutlookAccount } from './outlook';
import { draftProblem, type ExactApproval, type Reviewed } from './exact';
import type { OutsideKind } from './actions';
import type { ExactSource, PlannedAction } from './exact';
import { outsideKind } from './exact-steps';
import type { RecordPreview } from './mock-records';
import { mockShownStep } from './mock-rehearsal';
import { dependsOnUnknown, shownReason } from './rehearsal';
import { stepLabel } from './run-report';
import { textHash } from './text-hash';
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

/** What the preview shows before a yes (`engine/exact.rs` `prepare`). */
export function mockExact(
  workflow: Workflow,
  approval: string,
  vars: Record<string, string>,
  file: (node: WorkflowNode) => string,
  app: (node: WorkflowNode) => string | undefined,
  mailboxes: readonly OutlookAccount[] = [],
  sources: ExactSource[] = [],
  records?: (node: WorkflowNode) => RecordPreview | undefined,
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
    if (node.type === 'workflow')
      say('It runs another workflow. That one asks for itself.');
    else if (node.type === 'agent')
      say('An AI does this step, so its words exist only when it runs.');
    else if (node.type === 'command' && shownReason(node, undefined) !== null)
      say('A program does this step. Orchevia cannot see what it does before it runs.');
    else if (kind !== null && uses)
      say('It uses the result of a step that runs only after your yes.');
    else if (kind !== null) {
      try {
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
        exact.actions.push(planned(node, step, kind, what, text, onlyIf));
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
    ...(later.length > 0 && { later }),
    ...(sources.length > 0 && { sources }),
  };
  const old = sources.find((one) => one.now !== null && one.now !== one.version);
  if (old !== undefined) {
    const { name, version, now } = old;
    all.blocked = `${name} has a new commit since it was read: ${version.slice(0, 7)} is now ${(now ?? '').slice(0, 7)}. Nothing is sent for the older version.`;
    all.again = { nodeIds: [old.nodeId], steps: [old.step], aiSteps: 0 };
  }
  return { ...all, seen: textHash(JSON.stringify(all)) };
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
  if (kind === 'app' || (kind === 'web' && node.config.http?.body?.type === 'form'))
    return {
      ...about,
      does: what,
      target: what,
      content: '',
      fields: text.split('\n').flatMap((line) => {
        const at = line.indexOf(': ');
        return at < 1 ? [] : [{ name: line.slice(0, at), value: line.slice(at + 2) }];
      }),
    };
  const target = {
    comment: /(pull request|issue) \S+$/.exec(what)?.[0],
    file: what.replace(/^(Save, over the one before,|Save the file|Add to) /, ''),
    web: what.replace(/^[A-Z]+ /, ''),
  }[kind as 'comment' | 'file' | 'web'];
  return {
    ...about,
    does: what,
    target: target ?? what,
    content: text,
    ...(kind === 'web' && node.config.http?.body === undefined && { editable: false }),
    ...(node.config.http?.body?.type === 'json' && { json: true }),
  };
}

/** The yes of the person, or why it does not count (`exact.rs` `decide`). */
export function mockDecide(
  exact: ExactApproval,
  reviewed: Reviewed | undefined,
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
  const actions = exact.actions.map((action) => {
    const edit = reviewed.edits.find((one) => one.nodeId === action.nodeId);
    if (edit === undefined) return action;
    const typed = {
      ...(edit.title !== undefined && { title: edit.title }),
      ...(edit.content !== undefined && { content: edit.content }),
      ...(edit.fields !== undefined && {
        fields: Object.fromEntries(edit.fields.map(({ name, value }) => [name, value])),
      }),
    };
    const problem = draftProblem(action, { [action.nodeId]: typed });
    if (problem !== null) throw new Error(problem);
    return {
      ...action,
      ...(edit.title !== undefined && { title: edit.title }),
      ...(edit.content !== undefined && { content: edit.content }),
      ...(action.fields !== undefined && {
        fields: action.fields.map(
          (field) => edit.fields?.find((one) => one.name === field.name) ?? field,
        ),
      }),
      edited: true,
    };
  });
  const { notice: _notice, again: _again, ...kept } = exact;
  return { ...kept, actions, decidedAt: new Date().toISOString() };
}
