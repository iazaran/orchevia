/**
 * The evidence of a simulated run, as far as a browser can tell it (mirror of
 * `orchevia-core` `evidence.rs`). It has no Git, no commits and no other
 * devices, and its files never change, so none of that is claimed here.
 */
import type { OutsideAction } from './actions';
import { askedLanguage, AUTOMATIC } from './answer-language';
import { checksIn, type BrokenCheck } from './checks';
import { renderCondition } from './conditions';
import { exactIn } from './exact';
import type {
  Check,
  CheckedAnswer,
  Decision,
  Disagreement,
  AskedFor,
  DoneInstead,
  Evidence,
  OpenThing,
  Statement,
  Subject,
} from './evidence';
import { reportIn } from './fact-check';
import { keepsRecords, readsInvoices } from './file-step';
import type { ToldOfInvoices } from './invoice-step';
import { OPEN_STATUSES, ROUND_NODE, type RunFeedback } from './feedback';
import { readableOutput } from './nested';
import { standsInOf } from './no-answer';
import type { RunFile } from './outputs';
import {
  ANSWERED,
  answersOf,
  ASKING,
  FEEDBACK_CHECK,
  openQuestions,
  roundOf,
} from './questions';
import { recordsKept } from './record-words';
import { LEFT_OUT, resultMetadata } from './run-controls';
import {
  checkerName,
  openPoints,
  opinionPart,
  opinionsIn,
  saidNow,
} from './second-opinion';
import type { FoundKind, PrivateText } from './share-copy';
import { reportedSeverity } from './severity';
import { standingOf } from './standing';
import { digestOf, looksLikeTestCommand, parseTestCounts } from './step-summary';
import { alike } from './values';
import type { StoredNodeResult, StoredRun, Workflow, WorkflowNode } from './workflow';

interface SimulatedRun {
  run: StoredRun;
  workflow: Workflow;
  rows: readonly StoredNodeResult[];
  outside: readonly OutsideAction[];
  feedback: readonly RunFeedback[];
  files: readonly RunFile[];
}

const TALK = new Set([FEEDBACK_CHECK, ASKING, ANSWERED]);
const isOver = (run: StoredRun): boolean =>
  ['succeeded', 'failed', 'cancelled'].includes(run.status);
const line = (text: string, most = 240): string => {
  const first = text.trim().split('\n')[0]?.trim() ?? '';
  return first.length > most ? `${first.slice(0, most).trimEnd()}…` : first;
};

function kindOf(node: WorkflowNode, workflow: Workflow): Check['kind'] | null {
  const command = [node.config.executable ?? '', ...(node.config.args ?? [])].join(' ');
  switch (node.type) {
    case 'command':
      return looksLikeTestCommand(command)
        ? 'tests'
        : workflow.edges.some(
              (edge) => edge.source === node.id && edge.label === 'failure',
            )
          ? 'command'
          : null;
    case 'condition':
      return 'condition';
    case 'data':
      return node.config.data?.changes.some((op) => op.op === 'check') === true
        ? 'facts'
        : null;
    case 'file':
      return keepsRecords(node) ? 'records' : readsInvoices(node) ? 'invoices' : null;
    default:
      return null;
  }
}

/** What a check of invoices looked at (`Invoices` in `evidence/checks.rs`). */
interface Invoices {
  seen: { supplier: string; vat: string; number: string; good: boolean }[];
  retried: boolean;
  round: number;
}

function invoicesOf(rows: readonly StoredNodeResult[], row: StoredNodeResult): Invoices {
  let list: unknown = [];
  try {
    list = (JSON.parse(row.stdout) as { invoices?: unknown }).invoices;
  } catch {
    // It gave no result.
  }
  const seen = (Array.isArray(list) ? list : []).map((one: Record<string, unknown>) => {
    const text = (name: string): string =>
      typeof one[name] === 'string' ? one[name] : '';
    return {
      supplier: alike(text('supplier')),
      vat: text('supplierVat')
        .replace(/[^\p{L}\p{N}]/gu, '')
        .toUpperCase(),
      number: alike(text('number')),
      good: text('result') === 'good',
    };
  });
  const firsts = rows.filter(
    (one) => one.nodeId === row.nodeId && one.id <= row.id && (one.attempt ?? 1) <= 1,
  );
  return { seen, retried: row.status === 'retrying', round: firsts.length };
}

/** Two companies can have the same name, and two invoices the name of a file. */
function isSame(one: Invoices['seen'][number], other: Invoices['seen'][number]): boolean {
  const company =
    one.vat === '' || other.vat === ''
      ? one.supplier !== '' && one.supplier === other.supplier
      : one.vat === other.vat;
  return company && one.number !== '' && one.number === other.number;
}

/** Whether a later check looked again at the invoices that were not good. */
function areIn(
  own: Invoices | undefined,
  later: Invoices | undefined,
  sameStep: boolean,
): boolean {
  if (own === undefined || later === undefined) return false;
  if (own.seen.length === 0) return own.retried && sameStep && own.round === later.round;
  const allGood = own.seen.every(({ good }) => good);
  return own.seen
    .filter(({ good }) => allGood || !good)
    .every((one) => later.seen.some((other) => isSame(one, other)));
}

function checksOf({ run, workflow, rows }: SimulatedRun, name: Name): Check[] {
  const all: Check[] = [];
  const practice = run.execution?.options.dryRun === true;
  const last = new Map(rows.map((row) => [row.nodeId, row.id]));
  const invoices = new Map<Check, Invoices>();
  for (const row of rows) {
    const node = workflow.nodes.find((one) => one.id === row.nodeId);
    if (node === undefined || TALK.has(row.status)) continue;
    const base = {
      nodeId: node.id,
      step: name(node.id),
      at: row.finishedAt ?? row.startedAt,
    };
    if (node.type === 'agent') {
      if (practice || row.status === 'skipped') continue;
      (digestOf(row)?.commands ?? []).forEach((command, index) => {
        if (command.test !== true) return;
        all.push({
          ...base,
          key: `${String(row.id)}.${String(index)}`,
          kind: 'tests',
          what: line(command.command),
          outcome:
            command.status === 'succeeded'
              ? 'passed'
              : command.status === 'failed'
                ? 'failed'
                : 'unknown',
          ...(command.exitCode !== undefined && { exitCode: command.exitCode }),
          byAi: true,
        });
      });
      const mark = checksIn(row);
      const tested = [
        ...(mark?.kept ?? []).map((says) => ({ says, why: undefined })),
        ...(mark?.broken ?? []),
      ];
      tested.forEach(({ says, why }, index) =>
        all.push({
          ...base,
          key: `${String(row.id)}~${String(index)}`,
          kind: 'yours',
          what: line(says),
          outcome: why === undefined ? 'passed' : 'failed',
          ...(why !== undefined && { detail: line(why) }),
        }),
      );
      continue;
    }
    const kind = kindOf(node, workflow);
    if (kind === null) continue;
    const about = resultMetadata(row);
    const check: Check = {
      ...base,
      key: String(row.id),
      kind,
      what: line(
        kind === 'condition' && node.config.condition !== undefined
          ? renderCondition(node.config.condition)
          : node.type === 'command'
            ? [node.config.executable ?? '', ...(node.config.args ?? [])].join(' ')
            : '',
      ),
      outcome: row.status === 'succeeded' ? 'passed' : 'failed',
      // Another round can be about another invoice, so the last part decides.
      ...(last.get(node.id) !== row.id && kind !== 'invoices' && { superseded: true }),
    };
    if (row.status === 'skipped') {
      if (kind === 'condition' && row.error !== LEFT_OUT) continue;
      all.push({
        ...check,
        outcome: 'skipped',
        skipped: row.error === LEFT_OUT ? 'leftOut' : 'otherWay',
      });
      continue;
    }
    if (practice || about.simulated === true || about.rehearsed !== undefined) {
      all.push({
        ...check,
        outcome: 'skipped',
        skipped: practice || about.simulated === true ? 'sample' : 'onlyShown',
      });
      continue;
    }
    if (!['succeeded', 'failed', 'retrying'].includes(row.status)) continue;
    if (kind === 'condition')
      check.outcome =
        about.branch === 'true' ? 'yes' : about.branch === 'false' ? 'no' : 'unknown';
    if (kind === 'tests' || kind === 'command') {
      const tests = parseTestCounts(`${row.stdout}\n${row.stderr}`);
      if (row.exitCode !== undefined) check.exitCode = row.exitCode;
      if (tests !== null) {
        check.tests = tests;
        if (tests.failed > 0) check.outcome = 'failed';
      }
      if (check.outcome === 'failed') check.detail = line(row.error ?? row.stderr);
    }
    const report = kind === 'facts' ? reportIn(row.structuredJson) : null;
    if (report !== null) {
      check.detail = report.summary;
      if (!report.pass) check.outcome = 'failed';
    }
    const kept = kind === 'records' ? recordsKept(row) : null;
    if (kept !== null) check.detail = kept.summary;
    if (kind === 'invoices') {
      const told = about.invoicesChecked as ToldOfInvoices | undefined;
      check.detail = line(told?.summary ?? row.error ?? '');
      if ((told?.problems ?? 0) > 0) check.outcome = 'failed';
      invoices.set(check, invoicesOf(rows, row));
    }
    all.push(check);
  }
  if (isOver(run))
    for (const node of workflow.nodes) {
      const kind = kindOf(node, workflow);
      if (kind === null || kind === 'condition' || last.has(node.id)) continue;
      all.push({
        key: `${run.id}/${node.id}`,
        nodeId: node.id,
        step: name(node.id),
        kind,
        what: '',
        outcome: 'skipped',
        skipped: 'notReached',
      });
    }
  all.forEach((check, index) => {
    const later = all
      .slice(index + 1)
      .filter(
        (one) =>
          one.outcome !== 'skipped' &&
          one.kind === check.kind &&
          (check.kind === 'invoices'
            ? areIn(invoices.get(check), invoices.get(one), one.nodeId === check.nodeId)
            : one.nodeId === check.nodeId &&
              (check.kind !== 'yours' || one.what === check.what)),
      )
      .at(-1);
    if (later === undefined) return;
    check.superseded = true;
    if (check.outcome === 'failed' && later.outcome === 'passed' && later.at)
      check.repairedAt = later.at;
  });
  return all;
}

type Name = (nodeId: string) => string;

function statementsOf(
  { run, workflow, rows }: SimulatedRun,
  checks: readonly Check[],
  name: Name,
): Statement[] {
  if (run.execution?.options.dryRun === true) return [];
  const ran = checks.filter(
    (one) => one.kind === 'tests' && one.outcome !== 'skipped' && one.superseded !== true,
  );
  return workflow.nodes
    .filter((node) => node.type === 'agent')
    .flatMap((node): Statement[] => {
      const row = rows
        .filter((one) => one.nodeId === node.id && one.status === 'succeeded')
        .at(-1);
      const text = row === undefined ? '' : readableOutput(row).trim();
      if (row === undefined || text === '') return [];
      const good = /\bFAIL\b/.test(text) ? false : /\bPASS\b/.test(text) ? true : null;
      const severity = reportedSeverity(text);
      const claims = text
        .split(/[.!]\s|\n/)
        .map((words) => words.trim())
        .filter((words) =>
          /\btests? (?:all )?(?:pass|passed|ran|run|are green)\b/i.test(words),
        )
        .slice(0, 3);
      return [
        {
          nodeId: node.id,
          step: name(node.id),
          at: row.finishedAt ?? row.startedAt,
          findings: 0,
          words: line(text),
          ...(good !== null && { good }),
          ...(severity !== null && { severity }),
          ...(claims.length > 0 && {
            claims: claims.map((words) => ({
              words,
              beside: ran.slice(0, 5).map((one) => one.key),
            })),
          }),
        },
      ];
    });
}

function disagreementOf(statements: readonly Statement[]): Disagreement[] {
  const sides = statements.filter((one) => one.good !== undefined);
  if (!sides.some((one) => one.good) || sides.every((one) => one.good)) return [];
  return [
    {
      sides: sides.map(({ nodeId, step, good, severity, words }) => ({
        nodeId,
        step,
        words,
        ...(good !== undefined && { good }),
        ...(severity !== undefined && { severity }),
      })),
    },
  ];
}

const letThrough = (rules: readonly BrokenCheck[]): NonNullable<Decision['allowed']> =>
  rules.map(({ says, why }) => ({ words: says, why, note: '' }));

function decisionsOf({ rows, feedback, outside }: SimulatedRun, name: Name): Decision[] {
  const all: Decision[] = [];
  for (const row of rows) {
    const at = row.finishedAt ?? row.startedAt;
    const step = name(row.nodeId);
    const passed = checksIn(row)?.letPass;
    if (passed !== undefined)
      all.push({
        kind: 'letPass',
        step,
        at,
        // Without `before` the rules are those that stopped the words of the AI.
        allowed: letThrough(passed.before ?? passed.rules),
        ...(passed.before !== undefined &&
          passed.rules.length > 0 && { broken: letThrough(passed.rules) }),
        ...(passed.edited && { result: 'edited' }),
        device: passed.browser == null ? {} : { browser: passed.browser },
      });
    if (row.status === 'approved' || row.status === 'rejected') {
      if (resultMetadata(row).simulated === true) continue;
      const actions = exactIn(row)?.actions ?? [];
      const changed = actions.filter((one) => one.edited === true).map((one) => one.does);
      all.push({
        kind: standingOf(row) !== null ? 'byItself' : row.status,
        step,
        at,
        ...(row.stdout.trim() !== '' && { words: row.stdout.trim() }),
        ...(changed.length > 0 && { changedWords: changed }),
      });
    } else if (row.status === ANSWERED) {
      const asked = resultMetadata(row).questionsResultId;
      const round = rows.find((one) => one.id === asked);
      const questions = round === undefined ? null : roundOf(round);
      // The points of other AIs stand beside their answer.
      const short = round !== undefined && opinionPart(round) !== null;
      const answers = answersOf(row) ?? [];
      all.push({
        kind: 'answered',
        step,
        at,
        answers: (questions?.items ?? []).map(({ id, question }) => {
          const answer = answers.find((one) => one.id === id);
          return {
            question: short ? (question.split('\n')[0] ?? question) : question,
            answer: [...(answer?.choices ?? []), answer?.text ?? '']
              .filter((part) => part.trim() !== '')
              .join(', '),
          };
        }),
      });
    } else if (row.status === 'skipped' && row.error === LEFT_OUT)
      all.push({ kind: 'leftOut', step, at });
  }
  for (const item of feedback)
    all.push({
      kind: 'feedback',
      step: name(item.nodeId),
      at: item.createdAt,
      words: item.text,
      result: item.status,
    });
  for (const one of outside)
    if (one.proof === 'person')
      all.push({
        kind: 'looked',
        step: one.step,
        at: one.updatedAt,
        words: one.target,
        result: one.state === 'confirmed' ? 'sent' : 'notSent',
      });
  return all.sort((a, b) => a.at.localeCompare(b.at));
}

/** Mirrors `evidence/opinions.rs`. */
function opinionsOf({ run, workflow, rows }: SimulatedRun, name: Name): CheckedAnswer[] {
  if (run.execution?.options.dryRun === true) return [];
  return workflow.nodes.flatMap((node): CheckedAnswer[] => {
    const own = rows.filter((row) => row.nodeId === node.id && row.status !== 'checked');
    const last = own.at(-1);
    const waits =
      last?.status === ASKING && opinionPart(last)?.part === 'asks' && !isOver(run);
    const row = waits ? last : own.filter((one) => !TALK.has(one.status)).at(-1);
    const said = row === undefined ? null : opinionsIn(row);
    if (row === undefined || said === null) return [];
    return [
      {
        ...said,
        nodeId: node.id,
        step: name(node.id),
        at: row.finishedAt ?? row.startedAt,
        ...(waits && { waits }),
        ...(row.status === 'failed' && { failed: true }),
        ...(resultMetadata(row).reusedFrom !== undefined && { earlier: true }),
      },
    ];
  });
}

/** Each step once, as it was done last. */
function insteadOf({ workflow, rows }: SimulatedRun, name: Name): DoneInstead[] {
  return workflow.nodes.flatMap(({ id }): DoneInstead[] => {
    const row = rows
      .filter((one) => one.nodeId === id && one.status === 'succeeded')
      .at(-1);
    const mark = row === undefined ? null : standsInOf(row);
    if (row === undefined || mark === null) return [];
    const { why, first, by } = mark;
    const at = row.finishedAt ?? row.startedAt;
    return [{ step: name(id), at, why, first: first.name, by: by.name }];
  });
}

/** Each step once, when it had a text to answer or a language of its own. */
function languagesOf({ workflow, rows }: SimulatedRun, name: Name): AskedFor[] {
  return workflow.nodes.flatMap(({ id }): AskedFor[] => {
    const row = rows
      .filter((one) => one.nodeId === id && one.status === 'succeeded')
      .at(-1);
    const asked = row === undefined ? null : askedLanguage(resultMetadata(row));
    if (row === undefined || asked === null) return [];
    if (asked.wanted === AUTOMATIC && !asked.found && !asked.unclear) return [];
    return [{ step: name(id), at: row.finishedAt ?? row.startedAt, ...asked }];
  });
}

function openOpinions(opinions: readonly CheckedAnswer[]): OpenThing[] {
  return opinions
    .filter((one) => one.waits !== true)
    .flatMap((one): OpenThing[] => {
      const open = one.decided === undefined ? openPoints(one) : [];
      const missing = one.by.filter(({ state }) => state !== 'checked');
      return [
        ...open.map((point): OpenThing => {
          const said = saidNow(point);
          return {
            kind: 'opinion',
            step: one.step,
            words: line(said.words),
            note: `${checkerName(one, point.by)}: ${line(said.why ?? '')}`,
          };
        }),
        ...(missing.length === 0
          ? []
          : [
              {
                kind: 'notChecked' as const,
                step: one.step,
                words: missing.map((by) => by.name).join(', '),
                count: missing.length,
              },
            ]),
      ];
    });
}

function openOf(
  { run, workflow, rows, outside, feedback }: SimulatedRun,
  checks: readonly Check[],
  statements: readonly Statement[],
  disagreements: readonly Disagreement[],
  name: Name,
): OpenThing[] {
  const all: OpenThing[] = [];
  const over = isOver(run);
  for (const one of outside) {
    const unknown = one.state === 'uncertain' || (one.state === 'pending' && over);
    if (!unknown && one.state !== 'failed') continue;
    all.push({
      kind: unknown ? 'unknown' : 'notSent',
      step: one.step,
      words: one.target,
      ...(one.problem !== '' && { note: one.problem }),
    });
  }
  const latest = new Map<string, StoredNodeResult>();
  for (const row of rows) if (!TALK.has(row.status)) latest.set(row.nodeId, row);
  for (const row of latest.values()) {
    const waiting = recordsKept(row)?.toReview ?? 0;
    if (waiting > 0)
      all.push({ kind: 'entries', step: name(row.nodeId), count: waiting });
  }
  if (!over)
    for (const id of openQuestions([...rows]))
      all.push({ kind: 'questions', step: name(id) });
  for (const row of latest.values()) {
    if (row.nodeId === ROUND_NODE || !workflow.nodes.some((one) => one.id === row.nodeId))
      continue;
    if (row.status === 'paused' && run.status === 'paused')
      all.push({ kind: 'approval', step: name(row.nodeId) });
    const told = checks.some(
      (check) =>
        check.key === String(row.id) ||
        (check.outcome === 'failed' && check.key.startsWith(`${String(row.id)}~`)),
    );
    if ((row.status === 'failed' || row.status === 'cancelled') && !told)
      all.push({
        kind: 'step',
        step: name(row.nodeId),
        ...(row.error !== undefined && { note: line(row.error) }),
      });
  }
  for (const check of checks) {
    if (check.superseded === true) continue;
    const skipped = check.skipped === 'leftOut' || check.skipped === 'notReached';
    if (skipped || (check.outcome === 'failed' && check.kind !== 'facts'))
      all.push({
        kind: skipped ? 'checkSkipped' : 'checkFailed',
        step: check.step,
        ...(check.what !== '' && { words: check.what }),
        ...(check.detail !== undefined && check.detail !== '' && { note: check.detail }),
      });
  }
  for (const row of latest.values()) {
    // Words that the person wrote are not those that broke the check, but they
    // can break one themselves.
    const passed = checksIn(row)?.letPass;
    if (passed !== undefined && (!passed.edited || passed.before !== undefined))
      for (const { says, why } of passed.rules)
        all.push({ kind: 'allowed', step: name(row.nodeId), words: `${says} ${why}` });
  }
  for (const item of feedback)
    if (
      OPEN_STATUSES.includes(item.status) ||
      ['needs-attention', 'not-processed', 'late'].includes(item.status)
    )
      all.push({
        kind: 'feedback',
        step: name(item.nodeId),
        words: line(item.text),
        ...(item.decision !== '' && { note: item.decision }),
      });
  for (const one of statements) {
    const claim = one.claims?.find(({ beside }) => beside.length === 0);
    if (claim !== undefined)
      all.push({ kind: 'claim', step: one.step, words: claim.words });
  }
  for (const { sides } of disagreements)
    all.push({ kind: 'disagreement', words: sides.map(({ step }) => step).join(', ') });
  return all;
}

export function simulatedEvidence(from: SimulatedRun): Evidence {
  const { run, workflow, outside, files } = from;
  const name: Name = (id) => {
    const label = workflow.nodes.find((node) => node.id === id)?.label?.trim() ?? '';
    return label === '' ? id : label;
  };
  const checks = checksOf(from, name);
  const statements = statementsOf(from, checks, name);
  const disagreements = disagreementOf(statements);
  const opinions = opinionsOf(from, name);
  const instead = insteadOf(from, name);
  const languages = languagesOf(from, name);
  const open = [
    ...openOf(from, checks, statements, disagreements, name),
    ...openOpinions(opinions),
  ];
  const about = files.map(({ path, relPath, size, modifiedAt }): Subject => ({
    kind: 'file',
    how: 'new',
    name: relPath,
    place: path,
    size,
    at: modifiedAt,
    now: 'same',
  }));
  const standing = checks.filter((check) => check.superseded !== true);
  const options = run.execution?.options;
  return {
    runId: run.id,
    workflowName: workflow.name,
    status: run.status,
    startedAt: run.startedAt,
    ...(run.finishedAt !== undefined && { finishedAt: run.finishedAt }),
    ...(run.execution?.trial !== undefined
      ? { practice: 'pastWork' as const }
      : options?.dryRun === true
        ? { practice: 'dryRun' as const }
        : options?.rehearsal === true
          ? { practice: 'rehearsal' as const }
          : {}),
    counts: {
      ran: standing.filter((check) => check.outcome !== 'skipped').length,
      failed: standing.filter((check) => check.outcome === 'failed').length,
      skipped: standing.filter((check) => check.outcome === 'skipped').length,
      repaired: checks.filter((check) => check.repairedAt !== undefined).length,
      outdated: 0,
      open: open.length,
    },
    about,
    checks,
    statements,
    disagreements,
    ...(opinions.length > 0 && { opinions }),
    ...(instead.length > 0 && { instead }),
    ...(languages.length > 0 && { languages }),
    decisions: decisionsOf(from, name),
    outside: outside.map((one) => ({
      id: one.id,
      step: one.step,
      kind: one.kind,
      target: one.target,
      state: one.state,
      proof: one.proof,
      at: one.updatedAt,
      ...(one.account !== '' && { account: one.account }),
      ...(one.title !== '' && { title: one.title }),
      ...(one.externalId !== '' && { externalId: one.externalId }),
      ...(one.url !== '' && { url: one.url }),
      ...(one.problem !== '' && { problem: one.problem }),
    })),
    open,
    lookedAt: new Date().toISOString(),
    canAsk: false,
    leftOut: 0,
    hidden: 0,
  };
}

/** The plainest rules of `redact.rs`, enough to try the preview. */
const RULES: [FoundKind, RegExp][] = [
  ['secret', /\b(?:gh[opusr]_|github_pat_|sk-|xox[abpr]-|AKIA)[\w-]{8,}/g],
  ['link', /\bhttps?:\/\/[^\s"'<>)`]*[^\s"'<>)`.,;:!?]/g],
  ['mail', /[\w.+-]+@[\w-]+(?:\.[\w-]+)*\.\p{L}{2,}/gu],
  ['folder', /(?:~|\/(?:home|Users|tmp|var|work))(?:\/[^/\s"'`]+)*(?=\/[^/\s"'`]*)/g],
  ['phone', /\+\d[\d ()./-]{6,20}\d/g],
  ['amount', /[€$£] ?\d[\d.,]*\d|\b\d+(?:[.,]\d+)? ?(?:EUR|USD|GBP)\b/g],
  ['person', /\b(?:Dear|Hi|Hello|Beste|Bonjour|Hola|Liebe[r]?) (\p{Lu}[\p{L}’'-]+)/gu],
];

export function simulatedPrivateText(
  text: string,
  known: readonly PrivateText[],
): PrivateText[] {
  const all: (PrivateText & { at: number })[] = [];
  const add = (kind: FoundKind, value: string, at: number): void => {
    if (!all.some((one) => one.value === value)) all.push({ kind, value, at });
  };
  for (const { kind, value } of known) {
    const at = text.indexOf(value);
    if (at >= 0) add(kind, value, at);
  }
  for (const [kind, rule] of RULES)
    for (const match of text.matchAll(rule)) add(kind, match[1] ?? match[0], match.index);
  return all.sort((a, b) => a.at - b.at).map(({ kind, value }) => ({ kind, value }));
}
