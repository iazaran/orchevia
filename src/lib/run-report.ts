import { andList, shown } from './language';
import { nestedProgress, readableOutput } from './nested';
import { isRecord, resultMetadata, type RunOptions } from './run-controls';
import { parseTestCounts } from './step-summary';
import {
  reachableFrom,
  stepMeta,
  type StoredNodeResult,
  type StoredRun,
  type Workflow,
  type WorkflowNode,
} from './workflow';

/** A step that a rehearsal only showed, and whose answer nobody knows. */
const hasNoAnswer = (row: StoredNodeResult): boolean => {
  const about = resultMetadata(row);
  const shown = about.rehearsed;
  return (isRecord(shown) && shown.unknown === true) || about.unknownAnswer === true;
};

/** Kinds whose output is a routing decision ("true", an approval), never a report. */
const ROUTING = new Set(['start', 'end', 'condition', 'approval']);

/** The steps an End step follows, looking past conditions and approvals. */
export function finalStepIds(workflow: Workflow | null): Set<string> {
  const nodes = new Map((workflow?.nodes ?? []).map((node) => [node.id, node]));
  const edges = workflow?.edges ?? [];
  const finals = new Set<string>();
  const queue = (workflow?.nodes ?? [])
    .filter((node) => node.type === 'end')
    .map((node) => node.id);
  const seen = new Set(queue);
  for (let target = queue.pop(); target !== undefined; target = queue.pop()) {
    for (const edge of edges) {
      const source = nodes.get(edge.source);
      if (edge.target !== target || source === undefined || seen.has(source.id)) continue;
      seen.add(source.id);
      if (ROUTING.has(source.type)) queue.push(source.id);
      else finals.add(source.id);
    }
  }
  return finals;
}

/**
 * The step whose output is the run's report. A workflow's last word is the
 * step that leads to an End node (a "Summary" command, a final review),
 * looking past conditions and approvals on the way, since their output is only
 * a branch taken. Without one that printed anything, the last agent output,
 * then the last output of any working step.
 */
export function reportResult(
  workflow: Workflow | null,
  results: StoredNodeResult[],
  printed?: (row: StoredNodeResult, type: string) => boolean,
): StoredNodeResult | undefined {
  return lastWords(
    workflow,
    results.filter((row) => !hasNoAnswer(row)),
    printed,
  );
}

/** The same row, also when a rehearsal does not know its answer. */
export function lastWords(
  workflow: Workflow | null,
  results: StoredNodeResult[],
  printed: (row: StoredNodeResult, type: string) => boolean = (row) =>
    row.stdout.trim() !== '',
): StoredNodeResult | undefined {
  const nodes = new Map((workflow?.nodes ?? []).map((node) => [node.id, node]));
  const finals = finalStepIds(workflow);
  const withOutput = results
    .filter(
      (row) =>
        printed(row, nodes.get(row.nodeId)?.type ?? '') &&
        row.status !== 'skipped' &&
        !isBookkeeping(row) &&
        row.status !== 'asking' &&
        row.status !== 'answered' &&
        !ROUTING.has(nodes.get(row.nodeId)?.type ?? ''),
    )
    .reverse();
  return (
    withOutput.find((row) => finals.has(row.nodeId)) ??
    withOutput.find((row) => nodes.get(row.nodeId)?.type === 'agent') ??
    withOutput[0]
  );
}

/** The row that a run ended with, also when a rehearsal does not know its answer
 * (`run_report::end`; `src/test/final-result.json` pins both). */
export function endOf(
  workflow: Workflow,
  rows: readonly StoredNodeResult[],
): StoredNodeResult | undefined {
  const finals = finalStepIds(workflow);
  return [...rows]
    .reverse()
    .find(
      ({ nodeId, status, stdout }) =>
        status === 'succeeded' && stdout.trim() !== '' && finals.has(nodeId),
    );
}

/**
 * What a workflow's last AI step is asked to end with (v0.6.0), unless it is a
 * task that is done once, as the engine appends it (`FINAL_RESULT_SECTION` in `prompt.rs`; the shared fixture
 * `src/test/final-result.json` pins both).
 */
export const FINAL_RESULT_SECTION =
  "\n\nYour reply is this workflow's result, read first in Orchevia's Runs page. Unless the instructions above ask for an exact output format, end your reply with a short summary for a busy reader under a `## Result` heading, in Markdown: a first line in bold that states the outcome; at most five short bullet points with what matters (decisions, numbers, risks, next steps); a Markdown table when you compare options or list items that share fields (dates, prices, owners, scores); and the names of requested deliverables. Show each item’s outcome, labeled evidence link and next action. Mark unconfirmed submissions or approvals explicitly. Keep private working paths out of the summary. Keep that section under 200 words; the full work belongs in your files or above it.";

/**
 * The AI steps whose reply is the run's result, asked for a short `## Result`
 * section: Agent steps leading to an End node, looking past conditions and
 * approvals, that no other working step follows directly (one that loops back,
 * as a retry does, doesn't count; after a condition or an approval the run may
 * end with this reply), and whose output no other step reads (a context or
 * input reference, or `node.<id>` anywhere in its configuration). Mirrors
 * `result_step_ids` in `workflow.rs`.
 */
export function resultStepIds(workflow: Workflow): Set<string> {
  const nodes = new Map(workflow.nodes.map((node) => [node.id, node]));
  const finals = new Set<string>();
  const queue = workflow.nodes
    .filter((node) => node.type === 'end')
    .map((node) => node.id);
  const seen = new Set(queue);
  for (let target = queue.pop(); target !== undefined; target = queue.pop()) {
    for (const edge of workflow.edges) {
      const source = nodes.get(edge.source);
      if (edge.target !== target || source === undefined || seen.has(source.id)) continue;
      seen.add(source.id);
      if (ROUTING.has(source.type)) queue.push(source.id);
      else if (source.type === 'agent') finals.add(source.id);
    }
  }
  for (const id of finals)
    if (outputIsRead(workflow, id) || workFollows(workflow, nodes, id)) finals.delete(id);
  return finals;
}

/** Mirror of Rust `work_follows`: a working step follows `id` directly. */
function workFollows(
  workflow: Workflow,
  nodes: Map<string, Workflow['nodes'][number]>,
  id: string,
): boolean {
  return workflow.edges.some((edge) => {
    if (edge.source !== id) return false;
    const type = nodes.get(edge.target)?.type;
    const working =
      type !== undefined &&
      type !== 'end' &&
      type !== 'condition' &&
      type !== 'approval' &&
      type !== 'start';
    return working && edge.target !== id && !reachableFrom(workflow, edge.target).has(id);
  });
}

function outputIsRead(workflow: Workflow, id: string): boolean {
  const needle = `node.${id}`;
  return workflow.nodes.some((node) => {
    if (node.id === id) return false;
    if (node.config.contextRefs?.includes(id) === true) return true;
    if (node.config.inputRefs?.includes(id) === true) return true;
    const text = JSON.stringify(node.config);
    for (let at = text.indexOf(needle); at !== -1; at = text.indexOf(needle, at + 1)) {
      if (!/[A-Za-z0-9_-]/.test(text.charAt(at + needle.length))) return true;
    }
    return false;
  });
}

/** Asked for as `Result`. An AI that writes in another language may translate it. */
const RESULT_HEADING =
  /^#{1,3}[ \t]+(?:Result|R[ée]sultat|Resultaat|Ergebnis|Resultado)[ \t]*:?[ \t]*$/i;

/** The lines of a reply and the one with its last `## Result` heading, or -1. */
function resultAt(text: string): { lines: string[]; last: number } {
  const lines = text.split(/\r?\n/);
  let last = -1;
  let fence: string | null = null;
  lines.forEach((line, index) => {
    // A heading inside a fenced code block is code, not the result.
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (marker !== undefined) {
      if (fence === null) fence = marker;
      else if (marker[0] === fence[0] && marker.length >= fence.length) fence = null;
      return;
    }
    if (fence === null && RESULT_HEADING.test(line)) last = index;
  });
  return { lines, last };
}

/**
 * The short result a final AI step ended its reply with: the text under its
 * last `## Result` heading, or null when it wrote none (or left it empty).
 */
export function resultSection(text: string): string | null {
  const { lines, last } = resultAt(text);
  if (last === -1) return null;
  const body = lines
    .slice(last + 1)
    .join('\n')
    .trim();
  return body === '' ? null : body;
}

/** A text above the short result that is not longer than this is shown with
 * it: the message or the answer that somebody asked for. */
export const SHORT_TEXT = 1_500;

/**
 * What the page of a run shows in place of the whole reply: its short result,
 * or null when the whole reply is short enough to be read there.
 */
export function shortResult(text: string): string | null {
  const { lines, last } = resultAt(text);
  const above = lines.slice(0, Math.max(last, 0)).join('\n').trim();
  return above !== '' && above.length <= SHORT_TEXT ? null : resultSection(text);
}

const VERDICT = /^(?:PASS|FAIL)$/i;

/** Stands in every report of a dry run, in the app or outside it
 * (`DRY_RUN_NOTE` in `run_report.rs`; `src/test/final-result.json` pins both). */
export const DRY_RUN_NOTE = '**Dry run. These results are simulated.**';
/** The same for a rehearsal (`REHEARSAL_NOTE`). */
export const REHEARSAL_NOTE = '**Rehearsal. Nothing was sent or changed.**';

/** What a report of this run starts with, or null for a real run. */
export const practiceNote = (options: RunOptions | undefined): string | null =>
  options?.dryRun === true
    ? DRY_RUN_NOTE
    : options?.rehearsal === true
      ? REHEARSAL_NOTE
      : null;

/** How the items of a list went, for a step that runs a workflow for each. */
function itemCounts(row: StoredNodeResult): string | null {
  const progress = nestedProgress(row);
  if (progress?.items === undefined || row.status === 'skipped') return null;
  const total = progress.items.length;
  const count = (status: string): number =>
    progress.results.filter((result) => result.status === status).length;
  const failed = count('failed');
  const rest = total - count('succeeded') - failed;
  return [
    `${String(count('succeeded'))} of ${String(total)} ${total === 1 ? 'item' : 'items'} succeeded`,
    ...(failed > 0 ? [`${String(failed)} failed`] : []),
    ...(rest > 0 ? [`${String(rest)} not run`] : []),
  ].join(', ');
}

/**
 * How each step ended, as a Markdown table built from the recorded results
 * alone: no AI writes or checks it. A step that ran more than once shows its
 * last result. Labels are code, so nothing in them becomes a link.
 */
export function stepOutcomeReport(
  workflow: Workflow,
  results: StoredNodeResult[],
  note: string | null,
): string | null {
  const nodes = new Map(workflow.nodes.map((node) => [node.id, node]));
  const latest = new Map<string, StoredNodeResult>();
  for (const row of results) {
    const type = nodes.get(row.nodeId)?.type;
    if (type === undefined || type === 'start' || type === 'end' || isBookkeeping(row))
      continue;
    latest.set(row.nodeId, row);
  }
  if (latest.size === 0) return null;
  const rows = [...latest].map(([id, row]) => {
    const node = nodes.get(id);
    const label = stepName(id, node)
      .replace(/\s+/g, ' ')
      .replaceAll('`', '’')
      .replaceAll('|', '\\|');
    const shown = isRecord(resultMetadata(row).rehearsed);
    const ran = row.status !== 'skipped' && note !== DRY_RUN_NOTE && !shown;
    const tests =
      ran && node?.type === 'command'
        ? parseTestCounts(`${row.stdout}\n${row.stderr}`)
        : null;
    const said = ran && VERDICT.test(row.stdout.trim()) ? row.stdout.trim() : null;
    const items = node?.type === 'workflow' ? itemCounts(row) : null;
    const detail =
      tests === null
        ? (items ?? said)
        : `${String(tests.passed)} passed, ${String(tests.failed)} failed, ${String(tests.skipped)} skipped`;
    const outcome = shown ? 'only shown' : stepStatusText(row.status);
    return `| \`${label}\` | ${detail === null ? outcome : `${outcome} · ${detail}`} |`;
  });
  return [
    note ?? '**How each step ended, from the run’s own records**',
    '',
    '| Step | Outcome |',
    '| --- | --- |',
    ...rows,
  ].join('\n');
}

/**
 * Whether the step outcomes belong in the report of a finished run: `only`
 * when no step wrote text a person would read, `first` when the last text is
 * from before the final action, which it cannot confirm.
 */
export function outcomePlace(
  output: StoredNodeResult | undefined,
  workflow: Workflow,
  results: StoredNodeResult[],
): 'hide' | 'first' | 'only' {
  if (output === undefined) return 'only';
  const types = new Map(workflow.nodes.map((node) => [node.id, node.type]));
  const text = output.stdout;
  if (
    rawReport(text) ||
    VERDICT.test(text.trim()) ||
    (types.get(output.nodeId) === 'command' &&
      parseTestCounts(`${text}\n${output.stderr}`) !== null)
  )
    return 'only';
  const quietAfter = results
    .slice(results.findIndex((row) => row.id === output.id) + 1)
    .some((row) => {
      const type = types.get(row.nodeId);
      return (
        type !== undefined &&
        !ROUTING.has(type) &&
        !isBookkeeping(row) &&
        row.status !== 'skipped'
      );
    });
  return quietAfter ? 'first' : 'hide';
}

/** One part of a full report. */
export interface ReportPart {
  heading?: string;
  text: string;
  /** Written by Orchevia; the rest is what a step printed. */
  own: boolean;
}

export interface RunReport {
  /** The step whose output the report has. */
  row: StoredNodeResult | undefined;
  place: ReturnType<typeof outcomePlace>;
  /** Whether it lists how each step ended. */
  outcomes: boolean;
  /** Never empty. */
  parts: ReportPart[];
}

/** Whether a command printed the log of a known test runner, in any stream. */
const isTestLog = (row: StoredNodeResult, type: string | undefined): boolean =>
  type === 'command' && parseTestCounts(`${row.stdout}\n${row.stderr}`) !== null;

/**
 * The full report of a finished run, or null when there is nothing to report.
 * What the page shows, what Copy gives and what is saved all come from here.
 */
export function runReport(
  workflow: Workflow | null,
  results: StoredNodeResult[],
  run: { succeeded: boolean; note: string | null },
): RunReport | null {
  // Some test runners write everything to stderr.
  const row = reportResult(
    workflow,
    results,
    (r, type) => r.stdout.trim() !== '' || isTestLog(r, type),
  );
  const node = workflow?.nodes.find((n) => n.id === row?.nodeId);
  const output = row && { ...row, stdout: readableOutput(row) };
  // A run that ended well gets a report even when its last step stayed quiet:
  // how each step ended.
  const place =
    run.succeeded && workflow !== null ? outcomePlace(output, workflow, results) : 'hide';
  const table =
    workflow !== null && place !== 'hide'
      ? stepOutcomeReport(workflow, results, run.note)
      : null;
  const parts: ReportPart[] = [];
  if (table !== null) parts.push({ text: table, own: true });
  else if (run.note !== null && output !== undefined)
    parts.push({ text: run.note, own: true });
  if (output !== undefined) {
    const label = stepName(output.nodeId, node);
    if (output.stdout.trim() !== '')
      parts.push({
        ...(table === null ? {} : { heading: label }),
        text: output.stdout,
        own: false,
      });
    if (output.stderr.trim() !== '' && isTestLog(output, node?.type))
      parts.push({ heading: `${label} · stderr`, text: output.stderr, own: false });
  }
  return parts.length === 0 ? null : { row, place, outcomes: table !== null, parts };
}

/** The full report as one Markdown text. */
export const reportMarkdown = ({ parts }: RunReport): string =>
  parts
    .map(({ heading, text }) =>
      heading === undefined ? text : `## ${heading}\n\n${text}`,
    )
    .join('\n\n');

/** What a report link holds: what the step printed, marked when nothing of it
 * was real. */
export const sharedReportText = (stdout: string, note: string | null): string =>
  note !== null && stdout.trim() !== '' ? `${note}\n\n${stdout}` : stdout;

export interface ReportField {
  key: string;
  value: string;
}

const LABELLED = /^([A-Za-z][\w .()/&+-]{0,39}?):(?:\s+(.*))?$/;
const ASSIGNED = /^([A-Z][A-Z0-9_]{1,39})=(.*)$/;

/**
 * Leading `Key: value` (or `KEY=value`) lines, as summaries and status
 * steps print them, so they can be shown as a two-column list. Indented
 * lines under a key continue its value (a list of commits under
 * `Commits:`). Everything from the first other line on stays as text. Fewer
 * than two fields is ordinary prose and is left alone.
 */
export function reportFields(text: string): { fields: ReportField[]; rest: string } {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const fields: ReportField[] = [];
  let index = 0;
  while (index < lines.length && (lines[index] ?? '').trim() === '') index++;
  while (index < lines.length) {
    const line = lines[index] ?? '';
    // A key is followed by whitespace or the line end, so "https://…" is not one.
    const match = /^\s/.test(line) ? null : (LABELLED.exec(line) ?? ASSIGNED.exec(line));
    if (match === null) break;
    const continued: string[] = [];
    index++;
    while (index < lines.length && /^\s+\S/.test(lines[index] ?? '')) {
      continued.push((lines[index] ?? '').trim());
      index++;
    }
    const value = [(match[2] ?? '').trim(), ...continued]
      .filter((part, at) => part !== '' || at > 0)
      .join('\n');
    fields.push({ key: (match[1] ?? '').trim(), value });
  }
  if (fields.length < 2) return { fields: [], rest: text };
  return { fields, rest: lines.slice(index).join('\n').trim() };
}

/**
 * Rows the engine writes about a step rather than as one: guard pauses,
 * feedback rounds (`__feedback`) and feedback checks (`checked`).
 */
export function isBookkeeping(row: StoredNodeResult): boolean {
  return row.nodeId.startsWith('__') || row.status === 'checked';
}

/**
 * The number of the step of each row, by the id of the row. It is the number
 * that the plan of the workflow shows, so a step that asked, waited or worked
 * again keeps its own. What the plan does not know comes after it, in the order
 * of the run. The start, the end and what the engine writes itself have none.
 */
export function stepNumbers(
  results: readonly StoredNodeResult[],
  workflow: Pick<Workflow, 'nodes'> | null,
  planned: ReadonlyMap<string, number> = new Map(),
): ReadonlyMap<number, number> {
  const types = new Map(workflow?.nodes.map(({ id, type }) => [id, type]));
  const numbers = new Map(planned);
  const rows = new Map<number, number>();
  for (const { id, nodeId } of results) {
    const type = types.get(nodeId);
    if (type === 'start' || type === 'end') continue;
    if (type === undefined && Object.hasOwn(ENGINE_ROWS, nodeId)) continue;
    const number = numbers.get(nodeId) ?? Math.max(0, ...numbers.values()) + 1;
    numbers.set(nodeId, number);
    rows.set(id, number);
  }
  return rows;
}

/**
 * How many recorded rows ended in each outcome. The run header uses
 * `runProgress` instead whenever the run's workflow is known, so it counts the
 * same steps as the progress bar; this is the fallback without one.
 */
export function stepCounts(
  results: StoredNodeResult[],
  /** Node ids to leave out, such as Start and End. */
  exclude: ReadonlySet<string> = new Set(),
): {
  total: number;
  skipped: number;
  failed: number;
  rejected: number;
  cancelled: number;
} {
  // Each step once, by its latest row: a loop or a retry is not a new step.
  const latest = new Map<string, string>();
  for (const row of results)
    if (!isBookkeeping(row) && !exclude.has(row.nodeId))
      latest.set(row.nodeId, row.status);
  const count = (status: string): number =>
    [...latest.values()].filter((value) => value === status).length;
  return {
    total: latest.size,
    skipped: count('skipped'),
    failed: count('failed'),
    rejected: count('rejected'),
    cancelled: count('cancelled'),
  };
}

/** Readable names for the rows the engine records for its own guards. */
const ENGINE_ROWS: Record<string, string> = {
  __spend_guard: 'Spend guard',
  __usage_guard: 'Usage guard',
  __feedback: 'Feedback round',
  __feedback_guard: 'Feedback pause',
  run: 'End of the run',
};

/** A step's display name: its label, a guard's name, or the node id. */
export function stepLabel(nodeId: string, label: string | undefined): string {
  return label ?? ENGINE_ROWS[nodeId] ?? nodeId;
}

/** The name of a step on the page: its own, else what it does. An id only when
 * the workflow does not have the step any more. What the person wrote stays as
 * it is, so only the words of the app are translated here. */
export function stepName(nodeId: string, step: WorkflowNode | undefined): string {
  if (step !== undefined) return step.label?.trim() || shown(stepMeta(step).label);
  return Object.hasOwn(ENGINE_ROWS, nodeId)
    ? shown(stepLabel(nodeId, undefined))
    : nodeId;
}

/** The names of steps in a sentence: “Write” and “Check”. */
export const stepNames = (steps: readonly WorkflowNode[]): string =>
  andList(steps.map((step) => `“${stepName(step.id, step)}”`));

/** Whether a round of corrections only looks again at something that changed. */
export const looksAgain = (row: StoredNodeResult): boolean => {
  const round = resultMetadata(row).feedbackRound;
  return isRecord(round) && round.reason === 'newVersion';
};

/** The name of a row in a run. */
export const rowLabel = (
  row: StoredNodeResult,
  step: WorkflowNode | undefined,
): string =>
  looksAgain(row) ? shown('Check of the new version') : stepName(row.nodeId, step);

/** A step status in words; the engine's own names read as they are. */
export function stepStatusText(status: string): string {
  switch (status) {
    case 'asking':
      return 'asked you';
    case 'answered':
      return 'you answered';
    case 'guardContinued':
      return 'continued';
    case 'guardPaused':
      return 'paused';
    default:
      return status;
  }
}

/**
 * What sending answers did: the step goes on with them, or, while the run is
 * paused for something else (an approval, a limit), they wait for it.
 */
export function answersSentText(
  run: Pick<StoredRun, 'status' | 'execution'>,
  step: string,
): string {
  return run.status === 'paused' && run.execution?.questionsPause === undefined
    ? `Answers saved. ${step} uses them once the run continues.`
    : `Answers sent. ${step} continues with them.`;
}

/** The status text and dot keep their semantic color independently of node type. */
export function timelineBarStatus(status: string): string {
  switch (status) {
    case 'approved':
    case 'guardContinued':
      return 'succeeded';
    case 'rejected':
      return 'failed';
    case 'guardPaused':
    case 'retrying':
    case 'correcting':
    case 'asking':
      return 'paused';
    case 'answered':
      return 'succeeded';
    case 'skipped':
    case 'checked':
      return 'cancelled';
    default:
      return status;
  }
}

/**
 * Whether a step that runs a workflow waits: with the run it started, which
 * waits for the person, or between two items when its own run is `paused`.
 */
export function waitsBelow(row: StoredNodeResult, paused: boolean): boolean {
  if (row.status !== 'running') return false;
  const progress = nestedProgress(row);
  return progress !== null && (paused || progress.results.at(-1)?.status === 'paused');
}

export interface RunProgress {
  /** Working steps in the workflow (every step but Start and End). */
  total: number;
  done: number;
  failed: number;
  /** Turned down at an approval. */
  rejected: number;
  /** Stopped by a cancel while running. */
  cancelled: number;
  skipped: number;
  /** Labels of the steps running now; more than one means parallel work. */
  running: string[];
  /** Labels of the steps waiting for a decision. */
  waiting: string[];
  /** Steps that have not finished yet and are not running. */
  toGo: number;
}

/** How far a run is, in words. */
export const stepsDone = (done: number, total: number): string =>
  total === 1
    ? `${String(done)} of 1 step done`
    : `${String(done)} of ${String(total)} steps done`;

/**
 * Where a run stands, from each step's latest result. A step a loop or a
 * correction runs again counts once, by its latest result. `paused` says that
 * the run itself waits.
 */
export function runProgress(
  workflow: Workflow,
  results: StoredNodeResult[],
  paused = false,
): RunProgress {
  const work = new Map(
    workflow.nodes
      .filter((node) => node.type !== 'start' && node.type !== 'end')
      .map((node) => [node.id, stepName(node.id, node)]),
  );
  const latest = new Map<string, string>();
  const running: string[] = [];
  for (const row of results) {
    // A correction round reruns its steps: their earlier results no longer
    // count as done.
    if (row.nodeId === '__feedback' && row.status === 'correcting') {
      try {
        const data: unknown = JSON.parse(row.structuredJson ?? '{}');
        const round =
          typeof data === 'object' && data !== null
            ? (data as { feedbackRound?: { roots?: unknown; affected?: unknown } })
                .feedbackRound
            : undefined;
        // A skipped step stays skipped unless its route changes, and then the
        // engine records it again (feedback_engine_tests: "stays skipped").
        // Until that new row arrives it counts as finished: the marker does
        // not say which skips the round will reopen.
        for (const ids of [round?.roots, round?.affected])
          if (Array.isArray(ids))
            for (const id of ids)
              if (typeof id === 'string' && latest.get(id) !== 'skipped')
                latest.delete(id);
      } catch {
        // A malformed marker changes nothing.
      }
      continue;
    }
    if (!work.has(row.nodeId) || isBookkeeping(row)) continue;
    latest.set(row.nodeId, waitsBelow(row, paused) ? 'paused' : row.status);
  }
  const count = (statuses: string[]): number =>
    [...latest.values()].filter((status) => statuses.includes(status)).length;
  for (const [id, status] of latest) {
    if (status === 'running' || status === 'retrying') running.push(work.get(id) ?? id);
  }
  // A step that asked the person waits for them like an approval does.
  const waiting = [...latest]
    .filter(([, status]) => status === 'paused' || status === 'asking')
    .map(([id]) => work.get(id) ?? id);
  const done = count(['succeeded', 'approved']);
  const failed = count(['failed']);
  const rejected = count(['rejected']);
  const cancelled = count(['cancelled']);
  const skipped = count(['skipped']);
  return {
    total: work.size,
    done,
    failed,
    rejected,
    cancelled,
    skipped,
    running,
    waiting,
    toGo: Math.max(
      0,
      work.size -
        done -
        failed -
        rejected -
        cancelled -
        skipped -
        running.length -
        waiting.length,
    ),
  };
}

/** Do not interpret machine-readable payloads, stack traces or long logs. */
export function rawReport(text: string): boolean {
  return (
    text.length > 60000 ||
    /^(?:\{|\[\s*(?:[{["\]\d-]|true\b|false\b|null\b)|<\?xml|#!|diff --git |Traceback )/.test(
      text.trimStart(),
    )
  );
}

/** Hide repeated links and standalone local evidence lines only on the
 * overview. The full report and exports always use the recorded output. */
export function reportPreview(text: string): string {
  if (rawReport(text) || /^\s*(?:\x60{3}|~~~)/m.test(text)) return text;
  const seen = new Set<string>();
  const kept = text
    .split(/\r?\n/)
    .filter((line) => {
      const content = line.trim();
      if (
        /^(?:[-*] )?(?:local (?:evidence|path)|evidence(?: file)?|scratch|output|work(?:ing)? (?:file|dir(?:ectory)?|path)):\s*\x60?(?:\/|~\/|file:\/\/|[a-z]:\\)/i.test(
          content,
        )
      )
        return false;
      if (!/^https?:\/\/\S+$/i.test(content)) return true;
      if (seen.has(content)) return false;
      seen.add(content);
      return true;
    })
    .join('\n');
  return kept.trim() === '' && text.trim() !== ''
    ? 'Open the full report for local file details.'
    : kept;
}
