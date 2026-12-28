/** Tests on past work in the browser copy (twin of `engine/trial.rs`). */
import {
  composeAgentContext,
  referencedVariables,
  renderPromptLenient,
  type AgentProfile,
} from './agents';
import { aiMark, named } from './ai-mark';
import {
  AI_CHANGED,
  ASK_AGAIN,
  exampleName,
  exampleProblem,
  firstLine,
  isFor,
  MAX_CASES,
  MAX_EXAMPLES,
  mayDo,
  openSteps,
  outcomeChanges,
  READ_AGAIN,
  USES_UNTESTED,
  verdictOf,
  type Act,
  type Allowed,
  type Contender,
  type Example,
  type Judged,
  type Outcome,
  type StoredAnswer,
  type Trial,
  type TrialCase,
  type TrialRun,
  type Untested,
  type Work,
} from './examples';
import {
  known,
  dependsOnUnknown,
  noAnswer,
  unknownAnswers,
  type ShownReason,
} from './rehearsal';
import { withItsRules } from './ai-rules';
import { answerLanguageOf } from './answer-language';
import { currentLanguage } from './language';
import { brokenIn, checksIn, checksOn, checksSection, isTested } from './checks';
import { factCheckOf } from './data-change';
import { notGiven } from './fact-check';
import { asksFirst } from './mock-business';
import { judgeOf, mailsOfRun } from './mock-checks';
import { keepsRecords, makesInvoice } from './file-step';
import { recordsDid } from './mock-records';
import { goesTo, targetOf, unknownApp, unknownParts } from './mock-rehearsal';
import { standsInOf } from './no-answer';
import {
  ANSWER_USED,
  beside,
  besideChanges,
  besideUntested,
  besideVerdict,
  NO_ANSWER,
  ONLY_SHOWN,
  UNFINISHED_USED,
  type Beside,
  type Did,
  type FromN8n,
} from './from-n8n';
import type { RoutineHow } from './routine';
import { endOf, reportResult, resultStepIds, stepLabel } from './run-report';
import { aisOf, opinionOn, opinionPart, opinionRounds } from './second-opinion';
import { missingIn, stoppedText } from './unfinished';
import { isRecord, reportedSpend } from './run-controls';
import type { StoredNodeResult, StoredRun, Workflow, WorkflowNode } from './workflow';

type Vars = Record<string, string>;

interface Answered extends ShownRow {
  status: string;
  error?: string;
}

export interface ShownRow {
  answer: string;
  about: Record<string, unknown>;
}

/** What the tests need from the browser copy of the engine. */
export interface TrialHost {
  run(id: string): StoredRun | undefined;
  workflow(runId: string): Workflow | undefined;
  rows(runId: string): StoredNodeResult[];
  /** The workflows that its steps start, as they were then. */
  below(run: StoredRun): Workflow[];
  /** An AI with the settings that a run would use. */
  profile(id: string): AgentProfile | undefined;
  vars(workflow: Workflow, run: StoredRun, rows: StoredNodeResult[]): Vars;
  /** Why the step would only be shown. */
  reason(
    workflow: Workflow,
    run: StoredRun,
    node: WorkflowNode,
    rows: StoredNodeResult[],
  ): ShownReason | null;
  shown(
    workflow: Workflow,
    run: StoredRun,
    node: WorkflowNode,
    rows: StoredNodeResult[],
    why: ShownReason,
    /** What a table has now does not matter for past work. */
    past?: boolean,
  ): ShownRow;
  /** Why nobody can tell what the table of a step held then (`unknown_table`). */
  unknownTable(
    workflow: Workflow,
    run: StoredRun,
    node: WorkflowNode,
    rows: StoredNodeResult[],
  ): 'changed' | 'shared' | null;
  /** Whether a saved answer says nothing about its table now: it stands only after the
   * same steps that write there, in the same order (`is_after_others`). */
  isAfterOthers(
    workflow: Workflow,
    run: StoredRun,
    node: WorkflowNode,
    rows: StoredNodeResult[],
    answers: StoredAnswer[],
    found: StoredAnswer,
  ): boolean;
  /** The words that a person approved for a step. */
  approved(runId: string, nodeId: string): { content: string } | null;
  start(
    workflow: Workflow,
    inputs: Vars,
    trial: TrialRun,
    memory: Example['memory'],
  ): string;
  remove(runId: string): void;
  corrections(runId: string): Set<number>;
  persist(): void;
}

const MANNERS = new Set([
  'agentProfileId',
  'agentRole',
  'askQuestions',
  'checks',
  'contextMaxChars',
  'contextRefs',
  'exact',
  'extendOnOutput',
  'includeMemory',
  'inputRefs',
  'language',
  'maxQuestionRounds',
  'maxSubagents',
  'maxToolCalls',
  'maxVisits',
  'onlyReads',
  'publishes',
  'retry',
  'secondOpinion',
  'sessionGroup',
  'sessionMaxTurns',
  'skipAiRules',
  'staysLocal',
  'timeoutSecs',
]);

const about = (row: StoredNodeResult): Record<string, unknown> => {
  try {
    return JSON.parse(row.structuredJson ?? '{}') as Record<string, unknown>;
  } catch {
    return {};
  }
};

/** What the AI steps of a run took, with the answers of then as they were then. */
function workOf(workflow: Workflow, rows: StoredNodeResult[]): Work {
  const work: Work = { answers: 0, costUsd: 0, unknownCosts: 0, durationMs: 0 };
  // An answer that broke a check cost as much as the one after it. So did the
  // opinions of other AIs. The result after them cost nothing.
  const isWork = (row: StoredNodeResult): boolean =>
    isAnswer(row) ||
    (row.status === 'retrying' && brokenIn(row).length > 0) ||
    (row.status === 'checked' && opinionPart(row) !== null);
  for (const row of rows.filter(isWork)) {
    const said = about(row);
    const node = workflow.nodes.find(({ id }) => id === row.nodeId);
    if (node?.type !== 'agent' || typeof said.rehearsed === 'object') continue;
    if (isAnswer(row)) work.answers++;
    if (opinionPart(row)?.part === 'result' && said.tookMs === undefined) continue;
    work.durationMs +=
      typeof said.tookMs === 'number' ? said.tookMs : (row.durationMs ?? 0);
    const cost = (said.agentUsage as { reported_cost_usd?: unknown } | undefined)
      ?.reported_cost_usd;
    if (typeof cost === 'number' && Number.isFinite(cost) && cost >= 0)
      work.costUsd += cost;
    else work.unknownCosts++;
  }
  return work;
}

interface Held {
  /** The values that nobody knows (`unknownNames`). */
  names?: string[];
  reason?: string;
  unknown?: boolean;
  untested?: string;
  /** Why nobody knows yet whether the step could do it. */
  open?: string;
}
const held = (row: StoredNodeResult): Held | undefined =>
  about(row).rehearsed as Held | undefined;

const isAnswer = (row: StoredNodeResult): boolean =>
  row.status === 'succeeded' || row.status === 'failed';

/** Kinds whose answer comes from outside the run, so an example keeps it. */
const isKept = (type: WorkflowNode['type']): boolean =>
  !['start', 'end', 'approval', 'condition', 'wait', 'message'].includes(type);

const filled = (value: unknown, vars: Vars): unknown =>
  typeof value === 'string'
    ? renderPromptLenient(value, vars)
    : Array.isArray(value)
      ? value.map((one) => filled(one, vars))
      : typeof value === 'object' && value !== null
        ? Object.fromEntries(
            Object.entries(value).map(([name, one]) => [name, filled(one, vars)]),
          )
        : value;

/** A step that changes data and also reads files or mails for it. An optional
 * folder that the run leaves empty is nothing to read. */
function readsMore(node: WorkflowNode, run: StoredRun): boolean {
  const vars = Object.fromEntries(
    Object.entries(run.inputs ?? {}).map(([name, value]) => [`input.${name}`, value]),
  );
  return (factCheckOf(node.config.data)?.sources ?? []).some(
    (source) => (source.from ?? 'text') !== 'text' && !notGiven(source, vars),
  );
}

function uses(node: WorkflowNode, unknown: ReadonlySet<string>): boolean {
  if (node.type !== 'agent') return dependsOnUnknown(node, unknown);
  const names = referencedVariables(node.config.prompt ?? '')
    .filter((name) => name.startsWith('node.') && !unknown.has(known(name)))
    .map((name) => name.split('.')[1] ?? '');
  return [...names, ...(node.config.contextRefs ?? [])].some((id) => unknown.has(id));
}

const short = (example: Example): Example => {
  const { answers = [], memory: _memory, fromN8n, ...rest } = example;
  return structuredClone({
    ...rest,
    ...(fromN8n !== undefined && {
      fromN8n: { steps: fromN8n.steps.map(({ gave: _gave, ...step }) => step) },
    }),
    stored: [...new Set(answers.map(({ nodeId }) => nodeId))],
  });
};

/** The run goes on with what n8n got for this step. */
const wentOnWith = (node: WorkflowNode, text: string): Answered => ({
  status: 'succeeded',
  answer: text,
  about: {
    asked: 'n8n',
    stored: true,
    notDispatched: true,
    ...(node.type === 'condition' && { branch: String(text.trim() === 'true') }),
  },
});

export const untested = (node: WorkflowNode, why: string): Answered => ({
  status: 'succeeded',
  answer: noAnswer(stepLabel(node.id, node.label)),
  about: {
    rehearsed: {
      reason: 'untested',
      what: 'Not tested',
      text: '',
      unknown: true,
      untested: why,
      ...unknownParts(node),
    },
    ...unknownApp(node),
    notDispatched: true,
  },
});

/** Whether an answer is part of what the person accepted then. */
const has = (then: Outcome, answer: string): boolean =>
  answer.trim() !== '' &&
  [then.text, ...then.actions.map(({ text }) => text)].some((text) =>
    text.includes(answer.trim()),
  );

/** Nobody can allow it in such a test. */
const LOOKUP_ELSEWHERE =
  'It first looks up a name in its app, and this test asks no app.';
const FAILED_TOO = 'It failed then too.';
const TABLE_ELSEWHERE =
  'It first looks into a table, and the file has no answer for that.';
const INVOICE_ELSEWHERE = 'It sends an e-invoice, and that file is not here.';
const NOT_SEEN =
  'Orchevia cannot tell which settings of the AI you saw, so it did not ask it. Load the page again and say yes once more.';
const UNKNOWN_TABLE = {
  changed:
    'Its table was changed since that run, so nobody can tell what it would have done then.',
  shared:
    'Another step of the workflow writes in the same table, so nobody can tell what this one would have done then.',
};
const NO_TABLE = 'It first looks into a table, and this test opens none.';
const NO_INVOICE = 'It sends an e-invoice, and this test does not open that file.';

/** The file with the invoice that a web request sends. */
const sentBy = ({ type, config }: WorkflowNode): string =>
  type === 'http' ? (config.http?.invoice ?? '').trim() : '';

/** The same file for every run, as a name (`invoicing::name_of`). */
const invoiceName = (workflow: Workflow, node: WorkflowNode, vars: Vars): string =>
  JSON.stringify([
    node.config.workingDir ?? null,
    workflow.defaults?.repoDir ?? null,
    renderPromptLenient(sentBy(node), { ...vars, 'run.id': 'run' }),
  ]);

/** What later steps use of an answer, besides its text. The rest tells about the
 * computer and the AI that gave it (`keep_needed`; `src/test/shared-answers.json`
 * pins both). */
export function neededOf(structured: Record<string, unknown>): Record<string, unknown> {
  const names = [
    'severity',
    'recordsKept',
    'invoicesChecked',
    'ticket',
    'facts',
    'branch',
    'app',
  ];
  const all = Object.entries(structured).filter(([name]) => names.includes(name));
  return Object.fromEntries(
    all.map(([name, value]) => {
      if (name === 'recordsKept' && isRecord(value)) {
        // The values of the table stay with the person.
        const { stores: _stores, ...kept } = value;
        return [name, kept];
      }
      if (name !== 'app' || !isRecord(value)) return [name, value];
      // Without whose account it was, and of which company.
      const { account: _account, company: _company, ...app } = value;
      return [name, app];
    }),
  );
}

/** With names for all steps that a new test may ask or read (`Allowed::named`). */
function withSteps(
  allowed: Allowed,
  workflow: Workflow,
  examples: readonly Example[],
): Allowed {
  if (allowed.steps !== undefined || !(allowed.ask || allowed.read)) return allowed;
  const all = workflow.nodes.filter((node) => isFor(allowed, node)).map(({ id }) => id);
  return { ...allowed, steps: Object.fromEntries(examples.map(({ id }) => [id, all])) };
}

const pause = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

export class MockTrials {
  examples: Example[] = [];
  trials: Trial[] = [];
  private counter = 1;

  constructor(private readonly host: TrialHost) {}

  private id(kind: string): string {
    return `${kind}-${Date.now().toString(36)}-${String(this.counter++)}`;
  }

  private question(
    workflow: Workflow,
    run: StoredRun,
    node: WorkflowNode,
    rows: StoredNodeResult[],
    /** The answer of then that it is about. */
    then?: StoredNodeResult,
  ): string {
    const wrote = then && standsInOf(then)?.by.id;
    const noted = then && about(then).askedAi;
    const first = this.firstQuestion(
      workflow,
      run,
      node,
      rows,
      wrote,
      typeof noted === 'string' ? noted : undefined,
    );
    const setting = opinionOn(node);
    if (setting === null) return first;
    // Other AIs can lead to another answer.
    const by = setting.by.map(
      (id) => (then && this.checkedBy(run, then, id)) ?? this.markNow(id) ?? null,
    );
    return named(
      JSON.stringify([first, by, opinionRounds(setting), setting.whenOpen ?? 'ask']),
    );
  }

  /** An AI as it is set now (`mark_of`). */
  private markNow(id: string): string | undefined {
    const profile = this.host.profile(id);
    return profile && aiMark(profile).askedAi;
  }

  /** The other AI that checked an answer, as it was set then. */
  private checkedBy(
    run: StoredRun,
    result: StoredNodeResult,
    id: string,
  ): string | undefined {
    const marks = this.opinionsBefore(run, result).map((row) => about(row).secondOpinion);
    const own = marks.filter(isRecord).find((mark) => mark.by === id);
    return typeof own?.askedAi === 'string' ? own.askedAi : undefined;
  }

  /** The same for the AI that writes the answer, whoever checks it. `writer` is
   * not always the one that the step names. */
  firstQuestion(
    workflow: Workflow,
    run: StoredRun,
    node: WorkflowNode,
    rows: StoredNodeResult[],
    writer?: string,
    noted?: string,
  ): string {
    const vars = { ...this.host.vars(workflow, run, rows), 'run.id': 'run' };
    const config = Object.fromEntries(
      Object.entries(node.config).filter(([name]) => !MANNERS.has(name)),
    );
    const own = writer ?? node.config.agentProfileId ?? '';
    const ai = noted ?? (node.type === 'agent' ? this.markNow(own) : undefined);
    // What the step leaves empty comes from the workflow, such as the branch.
    const target = ['git', 'github'].includes(node.type)
      ? this.targetOf(workflow, run, node, rows)
      : undefined;
    // An answer can be tested against the other checks as it is.
    const told = checksOn(node).filter((check) => !isTested(check));
    const language =
      node.type === 'agent' ? answerLanguageOf(workflow.defaults, node) : undefined;
    // A change anywhere below can change what comes out.
    const below = node.type === 'workflow' ? [...this.host.below(run)] : [];
    below.sort((one, other) => (one.id < other.id ? -1 : 1));
    const asked = new Set(
      below.flatMap(({ nodes }) =>
        nodes
          .filter(({ type }) => type === 'agent')
          .flatMap((one) => [
            ...(one.config.agentProfileId === undefined
              ? []
              : [one.config.agentProfileId]),
            // Those that check an answer can change it too.
            ...(opinionOn(one)?.by ?? []),
          ]),
      ),
    );
    // Nobody notes here which one stood in for another, so all of them count.
    const second = (id: string): string | undefined =>
      this.host.profile(id)?.secondChoice;
    const ais = new Set([...asked].flatMap((id) => [id, second(id) ?? id]));
    return named(
      JSON.stringify([
        node.type,
        filled(config, vars),
        workflow.defaults?.repoDir,
        ai,
        ...(target === undefined ? [] : [{ target }]),
        ...(node.type === 'agent'
          ? [
              this.told(run, withItsRules(workflow.defaults, node), rows, vars),
              resultStepIds(workflow).has(node.id),
            ]
          : []),
        ...(told.length > 0 ? [checksSection(told)] : []),
        ...(language === undefined ? [] : [{ language }]),
        ...(below.length > 0
          ? [below, [...ais].sort().map((id) => [id, second(id), this.markNow(id)])]
          : []),
      ]),
    );
  }

  /** What an AI gets beside its settings: the texts of other steps and what
   * earlier runs did. */
  private told(
    run: StoredRun,
    node: WorkflowNode,
    rows: StoredNodeResult[],
    vars: Vars,
  ): unknown {
    const { prompt = '', contextRefs = [], contextMaxChars, includeMemory } = node.config;
    const asked = renderPromptLenient(prompt, vars);
    const memory = includeMemory === false ? undefined : run.execution?.memory?.text;
    try {
      const whole = composeAgentContext(asked, contextRefs, contextMaxChars, rows);
      return [whole, memory ?? null];
    } catch {
      return [asked, memory ?? null];
    }
  }

  /** What a step would have to open to say what it would do (`rehearse::opens`). */
  private opens(
    workflow: Workflow,
    run: StoredRun,
    node: WorkflowNode,
    rows: StoredNodeResult[],
    found: StoredAnswer | undefined,
    answers: readonly StoredAnswer[],
  ): 'table' | 'invoice' | null {
    if (keepsRecords(node))
      return isRecord(found?.result.structured?.recordsKept) ? null : 'table';
    if (sentBy(node) === '') return null;
    const file = invoiceName(workflow, node, this.host.vars(workflow, run, rows));
    const kept = answers.map(({ result }) => result.structured?.invoiceSent);
    return kept.some((one) => isRecord(one) && one.file === file) ? null : 'invoice';
  }

  /** A message that could not go out then, when this is the same one. The run went
   * the other way after it, and so does the test. */
  private failedThen(
    answers: readonly StoredAnswer[],
    node: WorkflowNode,
    rows: StoredNodeResult[],
    asked: string,
    portable: boolean,
  ): StoredAnswer | undefined {
    const visit = rows.filter((row) => row.nodeId === node.id && isAnswer(row)).length;
    const found = answers.filter(({ nodeId }) => nodeId === node.id)[visit];
    const same = portable || found?.asked === asked;
    return same && found?.result.status === 'failed' ? found : undefined;
  }

  /** Why an AI may not get the texts now, right before it is asked. */
  changed(run: StoredRun, profile: AgentProfile): string | null {
    const allowed = run.execution?.trial?.allowed;
    if (allowed === undefined) return null;
    return allowed.ais?.[profile.id] === aiMark(profile).askedAi ? null : AI_CHANGED;
  }

  /** Refuse a yes to ask an AI that does not say with which settings the person saw
   * it (`Allowed::check_seen`). */
  private checkSeen({ ask, steps, ais }: Allowed, workflow: Workflow): void {
    const named = steps && new Set(Object.values(steps).flat());
    const asked = workflow.nodes.filter(({ id }) => named?.has(id) ?? true);
    const isUnknown = (id: string): boolean =>
      ais?.[id] === undefined && this.markNow(id) !== undefined;
    if (ask && asked.flatMap(aisOf).some(isUnknown)) throw new Error(NOT_SEEN);
  }

  /** A step of a test that is over, or `null` when it is really done now. */
  answer(
    workflow: Workflow,
    run: StoredRun,
    node: WorkflowNode,
    rows: StoredNodeResult[],
    why: ShownReason | null,
  ): Answered | null {
    const trial = run.execution?.trial;
    if (trial === undefined || node.type === 'start' || node.type === 'end') return null;
    const show = (reason: ShownReason, past = false): Answered => ({
      status: node.type === 'approval' ? 'approved' : 'succeeded',
      ...this.host.shown(workflow, run, node, rows, reason, past),
    });
    if (node.type === 'condition') return why === null ? null : show(why);
    const example = this.examples.find(({ id }) => id === trial.exampleId);
    const answers = example?.answers ?? [];
    const asked = this.question(workflow, run, node, rows);
    if (!isKept(node.type)) {
      const portable = trial.portable === true;
      const failed = this.failedThen(answers, node, rows, asked, portable);
      return failed === undefined ? show(why ?? 'sends') : this.stored(failed, asked);
    }
    if (example?.fromN8n !== undefined && node.type !== 'data')
      return this.answerOfN8n(example.fromN8n, node, rows, why, (reason) => {
        const opens = this.opens(workflow, run, node, rows, undefined, []);
        if (opens !== null)
          return untested(node, opens === 'table' ? NO_TABLE : NO_INVOICE);
        return this.gave(example.fromN8n, node, rows) === null
          ? this.withLookup(workflow, run, node, rows, show(reason), LOOKUP_ELSEWHERE)
          : show(reason);
      });
    // The questions of a file belong to another computer.
    const visit = rows.filter((row) =>
      trial.portable === true ? row.nodeId === node.id : about(row).asked === asked,
    ).length;
    let found = answers.filter((one) =>
      trial.portable === true ? one.nodeId === node.id : one.asked === asked,
    )[visit];
    if (why !== null && why !== 'depends' && why !== 'program') {
      // It did not work then, so the steps after it took the other way.
      if (found?.result.status === 'failed')
        return this.host.isAfterOthers(workflow, run, node, rows, answers, found)
          ? untested(node, UNKNOWN_TABLE.shared)
          : this.stored(found, asked);
      // A step that just confirms what it did says the same as last time, about
      // the same thing.
      const target = this.targetOf(workflow, run, node, rows);
      if (found === undefined && target !== undefined)
        found = [...answers]
          .reverse()
          .find(
            (one) =>
              one.nodeId === node.id &&
              one.result.status === 'succeeded' &&
              one.target === target,
          );
      const may = mayDo(trial.allowed, 'read', trial.exampleId, node.id);
      const opens =
        may && trial.portable !== true
          ? null
          : this.opens(workflow, run, node, rows, found, answers);
      if (trial.portable === true && sentBy(node) !== '')
        return untested(node, INVOICE_ELSEWHERE);
      if (opens !== null)
        return untested(node, trial.portable === true ? TABLE_ELSEWHERE : READ_AGAIN);
      if (
        found !== undefined &&
        this.host.isAfterOthers(workflow, run, node, rows, answers, found)
      )
        return untested(node, UNKNOWN_TABLE.shared);
      const told = isRecord(found?.result.structured?.recordsKept);
      const unknown =
        keepsRecords(node) && !told
          ? this.host.unknownTable(workflow, run, node, rows)
          : null;
      if (unknown !== null) return untested(node, UNKNOWN_TABLE[unknown]);
      // What the step told then counts, whatever became of its table.
      const shown = show(why, told);
      if (found === undefined) {
        const reason = trial.portable === true ? LOOKUP_ELSEWHERE : READ_AGAIN;
        return may && trial.portable !== true
          ? shown
          : this.withLookup(workflow, run, node, rows, shown, reason);
      }
      const {
        recordsKept: kept,
        invoicesChecked: checked,
        app,
      } = found.result.structured ?? {};
      // Only the app can make an e-invoice of other data, and tell about it.
      const isOther = makesInvoice(node) && found.asked !== asked;
      if (isOther && trial.portable !== true) return shown;
      // The answer of then has its values, so none of them is unknown.
      const { names: _names, ...words } = shown.about.rehearsed as Held;
      const rehearsed = { ...words, unknown: false };
      return {
        ...shown,
        answer: found.result.stdout ?? '',
        about: {
          ...shown.about,
          ...(isRecord(kept) && { recordsKept: kept }),
          ...(isRecord(checked) && { invoicesChecked: checked }),
          ...(isRecord(app) && { app }),
          rehearsed,
          asked,
          stored: true,
        },
      };
    }
    if (found !== undefined) {
      const text = found.result.stdout ?? '';
      const vars = this.host.vars(workflow, run, rows);
      const judge =
        found.result.status === 'succeeded'
          ? judgeOf(workflow, node, vars, mailsOfRun(workflow, run, vars))
          : null;
      const broken = judge?.broken(text) ?? [];
      // An answer that the person corrected then may break a check. The AI
      // writes another one with it, which nobody has seen yet.
      if (broken.length === 0 || (example !== undefined && has(example.expected, text)))
        return this.stored(found, asked, judge?.mark(broken));
    }
    const left = this.leftOut(run, workflow, node, rows, why, trial);
    if (left === null) return null;
    if (trial.portable !== true || left === USES_UNTESTED) return untested(node, left);
    return untested(
      node,
      node.type === 'agent'
        ? 'The file has no saved answer of the AI for it.'
        : 'It reads something else, and the file has no saved answer for it.',
    );
  }

  /** Undefined for a step whose answer says more than that it is done. */
  private targetOf(
    workflow: Workflow,
    run: StoredRun,
    node: WorkflowNode,
    rows: StoredNodeResult[],
  ): string | undefined {
    if (!['file', 'git', 'github'].includes(node.type)) return undefined;
    try {
      return targetOf(workflow, node, {
        ...this.host.vars(workflow, run, rows),
        // Every run has another one.
        'run.id': 'run',
      });
    } catch {
      return undefined;
    }
  }

  /** The answer of then, for the same question. */
  private stored(found: StoredAnswer, asked: string, checks?: unknown): Answered {
    const { checks: _then, ...structured } = found.result.structured ?? {};
    const { status } = found.result;
    return {
      status,
      answer: found.result.stdout ?? '',
      ...(status === 'failed' && {
        error: `${FAILED_TOO} ${found.problem ?? ''}`.trim(),
      }),
      about: {
        ...structured,
        ...(checks !== undefined && { checks }),
        asked,
        stored: true,
        notDispatched: true,
      },
    };
  }

  /** A shown step that would ask its app first what a name means. */
  private withLookup(
    workflow: Workflow,
    run: StoredRun,
    node: WorkflowNode,
    rows: StoredNodeResult[],
    shown: Answered,
    why: string,
  ): Answered {
    const action = node.config.appAction;
    if (action === undefined || uses(node, unknownAnswers(workflow, rows))) return shown;
    if (!asksFirst(action, this.host.vars(workflow, run, rows))) return shown;
    const rehearsed = { ...(shown.about.rehearsed as object), open: why };
    return { ...shown, about: { ...shown.about, rehearsed } };
  }

  /** A step of an example from n8n. Nothing is asked for it, whatever the person
   * allows: the answer of n8n goes on, or the step is untested. */
  private answerOfN8n(
    from: FromN8n,
    node: WorkflowNode,
    rows: StoredNodeResult[],
    why: ShownReason | null,
    show: (reason: ShownReason) => Answered,
  ): Answered {
    const known = this.gave(from, node, rows);
    if (why !== null && why !== 'depends' && why !== 'program') {
      const shown = show(why);
      const { untested: open } = (shown.about.rehearsed ?? {}) as Held;
      if (known === null || open !== undefined) return shown;
      const rehearsed = { ...(shown.about.rehearsed as object), unknown: false };
      return {
        ...shown,
        answer: known,
        about: { ...shown.about, rehearsed, asked: 'n8n', stored: true },
      };
    }
    if (known !== null) return wentOnWith(node, known);
    const reason = from.steps.find(({ nodeId }) => nodeId === node.id)?.why ?? '';
    return untested(node, reason === '' ? NO_ANSWER : reason);
  }

  /** What n8n got for a step, once: a step that comes again is another question. */
  private gave(
    from: FromN8n | undefined,
    node: WorkflowNode,
    rows: StoredNodeResult[],
  ): string | null {
    if (from === undefined || rows.some(({ nodeId }) => nodeId === node.id)) return null;
    return from.steps.find(({ nodeId }) => nodeId === node.id)?.gave ?? null;
  }

  /** For a step that is not finished: the answer of n8n, when the test has it.
   * Without one the run stops there, as every other run does. */
  knownAnswer(
    run: StoredRun,
    node: WorkflowNode,
    rows: StoredNodeResult[],
  ): Answered | null {
    const id = run.execution?.trial?.exampleId;
    const from = this.examples.find((one) => one.id === id)?.fromN8n;
    const known = from === undefined ? null : this.gave(from, node, rows);
    return known === null ? null : wentOnWith(node, known);
  }

  private besideN8n(
    from: FromN8n,
    workflow: Workflow,
    run: StoredRun | undefined,
    outcome: Outcome,
  ): Beside {
    const rows = run === undefined ? [] : this.host.rows(run.id);
    const stopped = (outcome.problem ?? '') !== '';
    const did = (id: string): Did => {
      const node = workflow.nodes.find((one) => one.id === id);
      if (node === undefined) return 'gone';
      const row = [...rows].reverse().find(({ nodeId }) => nodeId === id);
      if (row === undefined || row.status === 'skipped' || row.status === 'cancelled')
        return stopped ? 'stopped' : 'nothing';
      const shown = held(row);
      const why = shown?.untested ?? shown?.open;
      if (why !== undefined) return { untested: why };
      if (about(row).stored === true)
        return {
          untested: missingIn(node) === undefined ? ANSWER_USED : UNFINISHED_USED,
        };
      if (row.status === 'failed')
        return missingIn(node) === undefined
          ? 'stopped'
          : { untested: stoppedText(node) };
      if (shown?.reason === 'depends') return { untested: USES_UNTESTED };
      if (shown?.unknown === true) return { untested: ONLY_SHOWN };
      if (node.type === 'approval') return { untested: 'A test does not ask you.' };
      if (node.type === 'wait') return { untested: 'A test does not wait.' };
      return { gave: row.stdout };
    };
    // Of several ways that end, the one that every run report shows counts,
    // whatever n8n ended with (`run_report::end`).
    const last = endOf(workflow, rows);
    const seen = beside(from, did, stopped ? undefined : last?.nodeId);
    const more = besideUntested(seen, outcome);
    if (more.length > 0) outcome.untested = [...(outcome.untested ?? []), ...more];
    return seen;
  }

  private leftOut(
    run: StoredRun,
    workflow: Workflow,
    node: WorkflowNode,
    rows: StoredNodeResult[],
    why: ShownReason | null,
    { allowed, exampleId }: TrialRun,
  ): string | null {
    if (uses(node, unknownAnswers(workflow, rows))) return USES_UNTESTED;
    if (node.type === 'data' && !readsMore(node, run)) return null;
    if (node.type === 'workflow')
      return 'It runs another workflow. Test that one with its own examples.';
    if (node.type === 'agent') {
      if (why !== null) return 'This AI cannot be kept from changing things.';
      if (!mayDo(allowed, 'ask', exampleId, node.id)) return ASK_AGAIN;
      const ais = aisOf(node).flatMap((id) => this.host.profile(id) ?? []);
      return ais.map((ai) => this.changed(run, ai)).find((why) => why !== null) ?? null;
    }
    return mayDo(allowed, 'read', exampleId, node.id) ? null : READ_AGAIN;
  }

  /** Goes through the rows of a run with the values that each step had. */
  look(run: StoredRun): { answers: StoredAnswer[]; outcome: Outcome } {
    const workflow = this.host.workflow(run.id);
    if (workflow === undefined) throw new Error('The workflow of this run is gone.');
    const rows = this.host
      .rows(run.id)
      .filter((row) => !['checked', 'asking', 'answered'].includes(row.status));
    const corrections = this.host.corrections(run.id);
    const answers: StoredAnswer[] = [];
    const untested: Untested[] = [];
    // What a message says is worked out anew each time. That it could not go out
    // is not, and then each visit of its step counts.
    const failed = new Set(
      rows.filter(({ status }) => status === 'failed').map(({ nodeId }) => nodeId),
    );
    let actions: Act[] = [];
    rows.forEach((row, at) => {
      const node = workflow.nodes.find(({ id }) => id === row.nodeId);
      if (node === undefined) return;
      const before = rows.slice(0, at);
      const next = rows.slice(at + 1).find((one) => one.nodeId === node.id);
      const again = next !== undefined && (next.attempt ?? 1) > (row.attempt ?? 1);
      const over = again || (next !== undefined && corrections.has(next.id));
      const step = stepLabel(node.id, node.label);
      const why = held(row)?.untested;
      if (why !== undefined) {
        untested.push({ nodeId: node.id, step, why });
        return;
      }
      if (
        held(row)?.reason === 'depends' ||
        uses(node, unknownAnswers(workflow, before))
      ) {
        untested.push({ nodeId: node.id, step, why: USES_UNTESTED });
        return;
      }
      // Its words are known, and whether its app takes them is not.
      const open = held(row)?.open;
      if (open !== undefined) untested.push({ nodeId: node.id, step, why: open });
      if (!isAnswer(row) || node.type === 'start' || node.type === 'end') return;
      if (
        (isKept(node.type) || (node.type === 'message' && failed.has(node.id))) &&
        !again &&
        held(row)?.unknown !== true &&
        !corrections.has(row.id)
      ) {
        const {
          rehearsed: _rehearsed,
          asked: _asked,
          stored: _stored,
          notDispatched: _none,
          exact: _exact,
          // It says what an AI was asked then. Now none is asked.
          language: _language,
          ...structured
        } = about(row);
        const target = this.targetOf(workflow, run, node, before);
        const problem = (row.error ?? '').replace(FAILED_TOO, '').trim();
        answers.push({
          nodeId: node.id,
          asked: this.question(workflow, run, node, before, row),
          ...(target !== undefined && { target }),
          ...(row.status === 'failed' && problem !== '' && { problem }),
          result: {
            status: row.status,
            stdout: row.stdout,
            stderr: row.stderr,
            ...(row.exitCode === undefined ? {} : { exitCode: row.exitCode }),
            structured:
              node.type === 'agent'
                ? { tookMs: this.tookThen(run, row), ...structured }
                : {
                    ...structured,
                    ...(sentBy(node) !== '' &&
                      row.status === 'succeeded' &&
                      run.execution?.trial === undefined && {
                        invoiceSent: {
                          file: invoiceName(
                            workflow,
                            node,
                            this.host.vars(workflow, run, before),
                          ),
                        },
                      }),
                  },
          },
        });
      }
      // A step that is not finished only took the answer of n8n.
      if (over || row.status !== 'succeeded' || missingIn(node) !== undefined) return;
      const act = this.act(workflow, run, node, before);
      if (act === null) return;
      const kept = about(row).recordsKept;
      if (corrections.has(row.id))
        actions = actions.filter(({ nodeId }) => nodeId !== node.id);
      actions.push({
        nodeId: node.id,
        step,
        ...act,
        ...(isRecord(kept) && { stored: recordsDid(kept) }),
      });
    });
    const outcome: Outcome = {
      text: reportResult(workflow, rows)?.stdout ?? '',
      actions,
    };
    if (untested.length > 0) outcome.untested = untested;
    if (run.status === 'failed') {
      const all = [...rows].reverse().filter((row) => row.status === 'failed');
      // The row of the run itself says only which step it was.
      const last =
        all.find((row) => workflow.nodes.some(({ id }) => id === row.nodeId)) ?? all[0];
      const node = workflow.nodes.find(({ id }) => id === last?.nodeId);
      outcome.problem =
        last === undefined || node === undefined
          ? (last?.error ?? 'The run failed.')
          : `“${stepLabel(node.id, node.label)}”: ${last.error ?? 'It failed.'}`;
    } else if (run.status !== 'succeeded')
      outcome.problem = 'The run did not come to its end.';
    return { answers, outcome };
  }

  /** The time of an answer, with everything that other AIs said about it. */
  private tookThen(run: StoredRun, result: StoredNodeResult): number {
    if (opinionPart(result)?.part !== 'result') return result.durationMs ?? 0;
    return this.opinionsBefore(run, result).reduce(
      (sum, row) => sum + (row.durationMs ?? 0),
      0,
    );
  }

  /** What was asked for a result, in the visit of its step that ends with it. */
  private opinionsBefore(run: StoredRun, result: StoredNodeResult): StoredNodeResult[] {
    const own = this.host
      .rows(run.id)
      .filter((row) => row.nodeId === result.nodeId && row.id < result.id);
    const before = own.filter(isAnswer).at(-1)?.id ?? 0;
    return own
      .filter((row) => row.id > before && row.status === 'checked')
      .filter((row) => opinionPart(row) !== null);
  }

  private act(
    workflow: Workflow,
    run: StoredRun,
    node: WorkflowNode,
    before: StoredNodeResult[],
  ): { what: string; text: string; to: string } | null {
    if (['agent', 'approval', 'condition', 'data', 'ticket', 'wait'].includes(node.type))
      return null;
    if (
      node.type !== 'workflow' &&
      this.host.reason(workflow, run, node, before) === null
    )
      return null;
    try {
      const { about: shown } = this.host.shown(
        workflow,
        run,
        node,
        before,
        'sends',
        true,
      );
      const { what, text } = shown.rehearsed as { what: string; text: string };
      const words = this.host.approved(run.id, node.id);
      const vars = { ...this.host.vars(workflow, run, before), 'run.id': 'run' };
      return { what, text: words?.content ?? text, to: goesTo(workflow, node, vars) };
    } catch {
      return null;
    }
  }

  // -- Examples ----------------------------------------------------------------

  list(workflowId: string): Example[] {
    return this.examples.filter((one) => one.workflowId === workflowId).map(short);
  }

  keep(runId: string): Example {
    const run = this.host.run(runId);
    if (run === undefined) throw new Error('This run is not there any more.');
    const known = this.examples.find((one) => one.runId === runId);
    if (known !== undefined) return short(known);
    if (
      run.execution?.options.rehearsal === true ||
      run.execution?.options.dryRun === true
    )
      throw new Error(
        'Only a real run can become an example. This one was a rehearsal or a dry run.',
      );
    if (run.status !== 'succeeded' && run.status !== 'failed')
      throw new Error('Wait until this run is over.');
    const { answers, outcome } = this.look(run);
    const inputs = run.inputs ?? {};
    const first = exampleName(this.host.workflow(runId), inputs);
    const day = new Date(run.startedAt);
    const two = (part: number): string => String(part).padStart(2, '0');
    const name =
      first ??
      (outcome.actions[0] === undefined
        ? undefined
        : firstLine(outcome.actions[0].what)) ??
      `Run of ${String(day.getFullYear())}-${two(day.getMonth() + 1)}-${two(day.getDate())} ${two(day.getHours())}:${two(day.getMinutes())}`;
    return this.save({
      id: '',
      workflowId: run.workflowId,
      name,
      inputs: { ...inputs },
      at: run.startedAt,
      zone: -day.getTimezoneOffset(),
      language: run.execution?.language ?? currentLanguage().language,
      answers,
      ...(run.execution?.memory === undefined ? {} : { memory: run.execution.memory }),
      expected: outcome,
      enabled: true,
      runId,
    });
  }

  save(given: Example): Example {
    const problem = exampleProblem(given.name);
    if (problem !== null) throw new Error(problem);
    const now = new Date().toISOString();
    const { stored: _stored, ...rest } = structuredClone(given);
    const example: Example = { ...rest, name: rest.name.trim(), updatedAt: now };
    const at = this.examples.findIndex((one) => one.id === example.id && one.id !== '');
    const old = this.examples[at];
    if (old === undefined) {
      const own = this.examples.filter((one) => one.workflowId === example.workflowId);
      if (own.length >= MAX_EXAMPLES)
        throw new Error(
          `A workflow has at most ${String(MAX_EXAMPLES)} examples. Delete one first.`,
        );
      if (example.id === '') example.id = this.id('example');
      example.createdAt = now;
      this.examples.push(example);
    } else {
      example.workflowId = old.workflowId;
      if (old.createdAt !== undefined) example.createdAt = old.createdAt;
      if (old.runId !== undefined) example.runId = old.runId;
      const same = JSON.stringify(example.inputs) === JSON.stringify(old.inputs);
      if ((example.answers ?? []).length === 0 && same) {
        if (old.answers !== undefined) example.answers = old.answers;
        if (old.memory !== undefined) example.memory = old.memory;
      }
      // A list does not show what n8n gave, and other values make it an example
      // like any other.
      if (example.fromN8n !== undefined) {
        if (old.fromN8n !== undefined && same) example.fromN8n = old.fromN8n;
        else delete example.fromN8n;
      }
      this.examples[at] = example;
    }
    this.host.persist();
    return short(example);
  }

  remove(id: string): boolean {
    const left = this.examples.filter((one) => one.id !== id);
    const gone = left.length < this.examples.length;
    this.examples = left;
    this.host.persist();
    return gone;
  }

  forget(workflowId: string): void {
    this.examples = this.examples.filter((one) => one.workflowId !== workflowId);
    this.trials = this.trials.filter((one) => one.workflowId !== workflowId);
  }

  // -- Tests ---------------------------------------------------------------------

  of(workflowId: string): Trial[] {
    return structuredClone(this.trials.filter((one) => one.workflowId === workflowId));
  }

  get(id: string): Trial | null {
    return structuredClone(this.trials.find((one) => one.id === id) ?? null);
  }

  start(
    workflow: Workflow,
    before: Workflow | null,
    ids: string[],
    allowed: Allowed,
    contender?: Contender,
  ): Trial {
    const letters = Array.from(contender?.name.trim() ?? '-').length;
    if (letters === 0 || letters > 200)
      throw new Error('Give each AI of the comparison a name.');
    const chosen = this.examples.filter(
      (one) =>
        one.workflowId === workflow.id &&
        (ids.length === 0 ? one.enabled : ids.includes(one.id)),
    );
    if (chosen.length === 0)
      throw new Error(
        'This workflow has no example yet. Open a run that went well and choose “Keep as an example”.',
      );
    if (chosen.length > MAX_CASES)
      throw new Error(
        `One test goes through at most ${String(MAX_CASES)} examples. Turn some off.`,
      );
    this.checkSeen(allowed, workflow);
    const trial: Trial = {
      id: this.id('trial'),
      workflowId: workflow.id,
      workflow: structuredClone(workflow),
      ...(before === null ? {} : { before: structuredClone(before) }),
      allowed: withSteps(allowed, workflow, chosen),
      ...(contender === undefined ? {} : { contender: { ...contender } }),
      state: 'running',
      cases: chosen.map((one) => ({
        exampleId: one.id,
        name: one.name,
        then: structuredClone(one.expected),
        changes: [],
        stored: [],
        asked: [],
        costUsd: 0,
        unknownCosts: 0,
        durationMs: 0,
      })),
      createdAt: new Date().toISOString(),
    };
    this.trials = [trial, ...this.trials].slice(0, 30);
    void this.go(trial);
    return structuredClone(trial);
  }

  allow(id: string, allowed: Allowed): Trial {
    const trial = this.wanted(id);
    if (trial.state === 'running') throw new Error('This test still runs.');
    this.checkSeen(allowed, trial.workflow);
    const { ais } = allowed;
    // The yes of before was about an AI as it was then. Only the steps that the
    // new one names may ask it as it is now.
    const known = trial.allowed.ais ?? {};
    const others = Object.entries(ais ?? {})
      .filter(([id, mark]) => known[id] !== undefined && known[id] !== mark)
      .map(([id]) => id);
    const another = (id: string): boolean =>
      trial.workflow.nodes.some(
        (node) => node.id === id && aisOf(node).some((ai) => others.includes(ai)),
      );
    const steps = Object.fromEntries(
      Object.entries(trial.allowed.steps ?? {}).map(([example, ids]) => [
        example,
        ids.filter((id) => !another(id)),
      ]),
    );
    // Without names it is about what is open now, and nothing else.
    const more = allowed.steps ?? openSteps(trial, allowed);
    for (const [example, ids] of Object.entries(more))
      steps[example] = [...new Set([...(steps[example] ?? []), ...ids])];
    trial.allowed = {
      ask: trial.allowed.ask || allowed.ask,
      read: trial.allowed.read || allowed.read,
      steps,
      ais: { ...known, ...ais },
    };
    trial.state = 'running';
    trial.round = (trial.round ?? 0) + 1;
    delete trial.finishedAt;
    for (const one of trial.cases) {
      const open = one.verdict === undefined || (one.now?.untested ?? []).length > 0;
      if (!open) continue;
      if (one.runId !== undefined) this.host.remove(one.runId);
      delete one.verdict;
      delete one.runId;
      delete one.now;
    }
    void this.go(trial);
    return structuredClone(trial);
  }

  stop(id: string): Trial | null {
    const trial = this.trials.find((one) => one.id === id);
    if (trial === undefined) return null;
    if (trial.state === 'running') trial.state = 'stopped';
    this.host.persist();
    return structuredClone(trial);
  }

  private wanted(id: string): Trial {
    const trial = this.trials.find((one) => one.id === id);
    if (trial === undefined) throw new Error('This test is gone.');
    return trial;
  }

  judge(id: string, exampleId: string, judged: Judged | null): Trial {
    const trial = this.wanted(id);
    for (const one of trial.cases.filter((c) => c.exampleId === exampleId)) {
      if (judged === null) delete one.judged;
      else one.judged = judged;
    }
    this.host.persist();
    return structuredClone(trial);
  }

  accept(id: string, exampleId: string): Example {
    const now = this.trials
      .find((one) => one.id === id)
      ?.cases.find((one) => one.exampleId === exampleId)?.now;
    const example = this.examples.find((one) => one.id === exampleId);
    if (now === undefined || example === undefined)
      throw new Error('This test or its example is gone.');
    if ((now.untested ?? []).length > 0 || (now.problem ?? '') !== '')
      throw new Error(
        'Only a result that was tested to its end can become the right one.',
      );
    // From now on it is about this workflow, and not about n8n.
    const { fromN8n: _from, ...own } = example;
    return this.save({ ...own, expected: structuredClone(now) });
  }

  private async go(trial: Trial): Promise<void> {
    const { round } = trial;
    // The person stopped it and let it go on: then others are at work.
    const late = (): boolean => trial.round !== round;
    await pause(0);
    for (const one of trial.cases) {
      if (trial.state !== 'running' || late()) break;
      if (one.verdict !== undefined) continue;
      const example = this.examples.find(({ id }) => id === one.exampleId);
      if (example === undefined) {
        one.now = { text: '', actions: [], problem: 'This example was deleted.' };
        one.verdict = 'broken';
      } else await this.compare(trial, one, example);
      this.host.persist();
    }
    if (late()) return;
    // `stop` can have changed it meanwhile.
    if (this.trials.find(({ id }) => id === trial.id)?.state === 'running')
      trial.state = 'done';
    trial.finishedAt = new Date().toISOString();
    this.host.persist();
  }

  /** The checks of the person that a test broke, with their steps. */
  private brokenIn(run: StoredRun | undefined): { nodeId: string; says: string }[] {
    const rows = run === undefined ? [] : this.host.rows(run.id);
    const all = rows
      .filter((row) => row.status !== 'retrying')
      .flatMap((row) => brokenIn(row).map(({ says }) => ({ nodeId: row.nodeId, says })));
    return all.filter(
      (one, at) =>
        all.findIndex(
          ({ nodeId, says }) => nodeId === one.nodeId && says === one.says,
        ) === at,
    );
  }

  /** The same by their words. */
  private brokenBy(run: StoredRun | undefined): string[] {
    return [...new Set(this.brokenIn(run).map(({ says }) => says))];
  }

  private async compare(trial: Trial, one: TrialCase, example: Example): Promise<void> {
    const { round } = trial;
    if (trial.before !== undefined && one.was === undefined) {
      const free = { ask: false, read: false };
      const old = await this.through('', trial.before, example, free);
      one.before = old.outcome;
      one.was =
        example.fromN8n === undefined
          ? verdictOf(
              old.outcome,
              outcomeChanges(example.expected, old.outcome),
              this.brokenBy(old.run),
            )
          : besideVerdict(
              this.besideN8n(example.fromN8n, trial.before, old.run, old.outcome),
              old.outcome,
            );
      if (old.run !== undefined) this.host.remove(old.run.id);
    }
    const { workflow } = trial;
    const { run, outcome } = await this.through(
      trial.id,
      workflow,
      example,
      // What n8n did is all that such an example compares with.
      example.fromN8n === undefined ? trial.allowed : { ask: false, read: false },
    );
    if (trial.round !== round) {
      if (run !== undefined) this.host.remove(run.id);
      return;
    }
    one.now = outcome;
    if (example.fromN8n === undefined) {
      one.changes = outcomeChanges(example.expected, outcome);
      const broken = this.brokenBy(run);
      if (broken.length > 0) {
        one.broken = broken;
        one.brokenIn = this.brokenIn(run);
      }
      one.verdict = verdictOf(outcome, one.changes, broken);
    } else {
      const seen = this.besideN8n(example.fromN8n, workflow, run, outcome);
      one.n8n = seen;
      one.changes = besideChanges(seen);
      one.verdict = besideVerdict(seen, outcome);
    }
    if (run === undefined) return;
    one.runId = run.id;
    const rows = this.host.rows(run.id);
    one.stored = rows.filter((row) => about(row).stored === true).map((r) => r.nodeId);
    one.checked = rows
      .filter((row) => row.status === 'succeeded' && checksIn(row) !== null)
      .map((row) => row.nodeId);
    one.asked = rows
      .filter((row) => {
        const node = workflow.nodes.find(({ id }) => id === row.nodeId);
        return (
          node !== undefined &&
          isKept(node.type) &&
          (node.type !== 'data' || readsMore(node, run)) &&
          isAnswer(row) &&
          about(row).stored !== true &&
          held(row) === undefined
        );
      })
      .map((row) => row.nodeId);
    const spend = reportedSpend(workflow, rows);
    one.costUsd = spend.reportedUsd;
    one.unknownCosts = spend.unknownAttempts;
    one.work = workOf(workflow, rows);
    if (one.asked.length > 0) {
      const known = (example.answers ??= []);
      for (const answer of this.look(run).answers)
        if (!known.some(({ asked }) => asked === answer.asked)) known.push(answer);
    }
  }

  /** An example with its saved answers alone. It leaves no run behind. */
  async free(
    workflow: Workflow,
    example: Example,
    portable: boolean,
  ): Promise<{
    outcome: Outcome;
    answers: StoredAnswer[];
    steps: { step: string; how: RoutineHow; why?: string }[];
    /** The checks of the workflow that a saved answer breaks, by their words. */
    broken: string[];
    /** What each step gave. */
    results: Record<string, string>;
  }> {
    this.examples.push(example);
    try {
      const none = { ask: false, read: false };
      const { run, outcome } = await this.through('', workflow, example, none, portable);
      if (run === undefined) throw new Error(outcome.problem);
      const rows = this.host.rows(run.id);
      const answers = this.look(run)
        .answers.filter(({ nodeId }) => {
          const node = workflow.nodes.find(({ id }) => id === nodeId);
          return node !== undefined && (node.type !== 'data' || readsMore(node, run));
        })
        .map((one) => ({
          ...one,
          result: {
            ...one.result,
            structured: neededOf(one.result.structured ?? {}),
          },
          ...((example.answers ?? []).some(
            (old) =>
              old.fresh === true &&
              old.nodeId === one.nodeId &&
              old.result.stdout === one.result.stdout,
          ) && { fresh: true }),
        }));
      const steps = rows.flatMap(
        (row): { step: string; how: RoutineHow; why?: string }[] => {
          const node = workflow.nodes.find(({ id }) => id === row.nodeId);
          if (node === undefined || node.type === 'start' || node.type === 'end')
            return [];
          if (row.status === 'skipped' || row.status === 'cancelled') return [];
          const shown = held(row);
          const fresh = answers.some(
            (one) => one.nodeId === node.id && one.fresh === true,
          );
          const why =
            shown?.untested ??
            shown?.open ??
            (shown?.reason === 'depends'
              ? USES_UNTESTED
              : missingIn(node) === undefined
                ? undefined
                : stoppedText(node));
          if (why !== undefined) return [{ step: node.id, how: 'not', why }];
          const how: RoutineHow =
            node.type === 'approval' || node.type === 'wait'
              ? 'passed'
              : shown !== undefined
                ? 'held'
                : about(row).stored !== true
                  ? 'worked'
                  : fresh
                    ? 'fresh'
                    : 'saved';
          return [{ step: node.id, how }];
        },
      );
      const broken = this.brokenBy(run);
      this.host.remove(run.id);
      const results = Object.fromEntries(rows.map((row) => [row.nodeId, row.stdout]));
      return { outcome, answers, steps, broken, results };
    } finally {
      this.examples = this.examples.filter((one) => one !== example);
      // The run saved everything, with this example in it.
      this.host.persist();
    }
  }

  private async through(
    trialId: string,
    workflow: Workflow,
    example: Example,
    allowed: Allowed,
    portable = false,
  ): Promise<{ run?: StoredRun; outcome: Outcome }> {
    try {
      const id = this.host.start(
        workflow,
        example.inputs,
        {
          trialId,
          exampleId: example.id,
          allowed,
          at: example.at,
          ...(example.zone !== undefined && { zone: example.zone }),
          ...(example.language !== undefined && { language: example.language }),
          ...(example.runId === undefined ? {} : { fromRun: example.runId }),
          ...(portable && { portable }),
        },
        example.memory,
      );
      let run = this.host.run(id);
      while (run?.status === 'running') {
        await pause(10);
        run = this.host.run(id);
      }
      if (run === undefined) throw new Error('The run of this test is gone.');
      return { run, outcome: this.look(run).outcome };
    } catch (error) {
      const problem = error instanceof Error ? error.message : String(error);
      return { outcome: { text: '', actions: [], problem } };
    }
  }
}
