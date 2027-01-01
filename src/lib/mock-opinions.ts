/**
 * Other AIs check the answer of an AI step in the browser copy (twin of
 * `engine/opinion.rs`). The flow and every rule are the real ones; only the AIs
 * are pretend ones, which `pretend` speaks for.
 */
import {
  contextExcerpt,
  referencedVariables,
  renderPromptLenient,
  type AgentProfile,
} from './agents';
import { aiMark } from './ai-mark';
import { aiRulesOf } from './ai-rules';
import { stoppedByCheck } from './checks';
import { actsByItself } from './exact-steps';
import type { MockJudge } from './mock-checks';
import { standsInOf } from './no-answer';
import {
  answersOf,
  ANSWERED,
  ASKING,
  historySection,
  isQuestionRow,
  visitHistory,
} from './questions';
import { resultMetadata, YOU_STOPPED } from './run-controls';
import type { RunMemory } from './run-memory';
import {
  canCheckAnswers,
  checkersOf,
  decidedBy,
  noteLooks,
  noteReplies,
  openPoints,
  opinionChoices,
  opinionOn,
  opinionPart,
  opinionQuestion,
  opinionRounds,
  opinionsIn,
  RULES,
  stateOf,
  stoppedByOpinion,
  TASK,
  testPoints,
  type OpinionChoice,
  type OpinionPoint,
  type Opinions,
  type OpinionText,
  type RawPoint,
  type RawReply,
  type SecondOpinion,
} from './second-opinion';
import { reportedSeverity } from './severity';
import type { StoredNodeResult, Workflow, WorkflowNode } from './workflow';

/** The most characters that one question holds (`MOST_TEXT`). */
const MOST_TEXT = 120_000;

/** What a pretend AI looks at. */
export interface Asked {
  task: string;
  texts: OpinionText[];
  answer: string;
  /** The open points that it is about. Empty the first time. */
  points: OpinionPoint[];
}

/** What the pretend AIs say. Null is the wrong form, and an error is no answer. */
export interface PretendAis {
  checks: (ai: AgentProfile, at: number, asked: Asked) => RawPoint[] | null;
  replies: (
    ai: AgentProfile,
    asked: Asked,
  ) => { points: RawReply[]; answer?: string } | null;
}

const PREVIEW = 'Browser preview: no AI looked at this.';

/** The first words of a text, up to the end of a word. */
function firstWords(text: string, most: number): string {
  const line =
    text.split('\n').find((one) => (one.match(/\p{L}/gu) ?? []).length > 2) ?? '';
  const found = line.trim();
  if (found.length <= most) return found;
  const cut = found.slice(0, most);
  return cut.slice(0, Math.max(cut.lastIndexOf(' '), 0)) || cut;
}

/** The first AI finds something, the second nothing, and the third quotes words
 * that nobody wrote: so each kind can be seen in the browser. */
export const pretend: PretendAis = {
  checks: (_ai, at, { task, texts, answer, points }) => {
    const words = firstWords(answer, 60);
    const quote = firstWords(texts.at(0)?.text ?? task, 100);
    const said = (index?: number): RawPoint => {
      const about = { ...(index !== undefined && { point: index + 1 }), words };
      if (at === 0)
        return {
          ...about,
          says: 'disagrees',
          why: `${PREVIEW} This is how a disagreement looks.`,
          quote,
          instead: `${words} (corrected)`,
        };
      return {
        ...about,
        says: 'agrees',
        why: PREVIEW,
        quote: at === 1 ? quote : 'These words are in none of the texts.',
      };
    };
    return points.length === 0 ? [said()] : points.map((_, index) => said(index));
  },
  replies: (_ai, { task, texts, points }) => ({
    points: points.map((_, index) => ({
      point: index + 1,
      does: 'defends',
      why: `${PREVIEW} This is how a defence looks.`,
      quote: firstWords(texts.at(0)?.text ?? task, 100),
    })),
  }),
};

/** How a check of an answer ended for now. */
export type Checked =
  /** The step has its result, or the person was asked. */
  | 'done'
  /** A limit is reached. The run waits, and goes on here. */
  | 'limit'
  /** The person stopped the run meanwhile. */
  | 'stopped';

/** What the check of one answer needs from the run. */
export interface OpinionHost {
  workflow: Workflow;
  node: WorkflowNode;
  vars: Record<string, string>;
  memory?: RunMemory | undefined;
  judge: MockJudge | null;
  /** The rows of this run. */
  rows: () => StoredNodeResult[];
  /** The rows of the run that this one goes on with. */
  before: StoredNodeResult[];
  /** The step changed files. */
  files: boolean;
  profiles: AgentProfile[];
  ais: PretendAis;
  nameOf: (text: string) => string;
  push: (status: string, stdout: string) => StoredNodeResult;
  /** Why this AI may not get the texts of a test on past work. */
  changed: (ai: AgentProfile) => string | null;
  /** A new row for a question. Null when the run has no attempt left. */
  ask: (ai: AgentProfile, text: string) => StoredNodeResult | null;
  /** The time that an AI takes. False when the run was stopped meanwhile. */
  wait: () => Promise<boolean>;
  /** A test on past work, which does not ask the person. */
  untested: ((why: string) => void) | null;
}

const RESULTS = ['succeeded', 'failed', 'skipped', 'approved', 'rejected'];

/** The rows of a step since its last result. */
function visitOf(rows: readonly StoredNodeResult[], nodeId: string): StoredNodeResult[] {
  let visit: StoredNodeResult[] = [];
  for (const row of rows.filter((one) => one.nodeId === nodeId))
    if (RESULTS.includes(row.status)) visit = [];
    else visit.push(row);
  return visit;
}

const lastPart = (
  rows: readonly StoredNodeResult[],
  part: string,
): StoredNodeResult | undefined =>
  rows.filter((row) => opinionPart(row)?.part === part).at(-1);

const markOf = (row: StoredNodeResult): Record<string, unknown> =>
  (resultMetadata(row).secondOpinion ?? {}) as Record<string, unknown>;

/** The answer that waits for the opinions about it, in this visit. */
export const draftIn = (
  rows: readonly StoredNodeResult[],
  nodeId: string,
): StoredNodeResult | undefined => lastPart(visitOf(rows, nodeId), 'answer');

/** Whether the person has decided for this step: no AI is asked for it any more,
 * so no limit holds it back. */
export function decidedFor(rows: readonly StoredNodeResult[], nodeId: string): boolean {
  const [before, last] = rows
    .filter((row) => row.nodeId === nodeId && row.status !== 'checked')
    .slice(-2);
  return (
    last?.status === ANSWERED &&
    before?.status === ASKING &&
    opinionPart(before)?.part === 'asks'
  );
}

/** The mark of an answer that other AIs check before it counts. */
export function draftMark(
  rows: readonly StoredNodeResult[],
  nodeId: string,
  key: string,
  feedback: string,
): Record<string, unknown> {
  const told: OpinionText[] = [
    { name: 'Your answers', text: historySection(visitHistory([...rows], nodeId)) },
    { name: 'Your feedback', text: feedback },
  ]
    .map(({ name, text }) => ({ name, text: text.trim() }))
    .filter(({ text }) => text !== '');
  return { part: 'answer', key, ...(told.length > 0 && { told }) };
}

/** The mark of a sample answer: nobody was asked, and its result says so. */
export function sampleMark(
  node: WorkflowNode,
  profiles: readonly AgentProfile[],
): Record<string, unknown> {
  const setting = opinionOn(node);
  if (setting === null) return {};
  const writer = profiles.find(({ id }) => id === node.config.agentProfileId);
  const opinions: Opinions = {
    writer: writer?.name ?? '',
    by: checkersOf(setting, writer, profiles),
    points: [],
  };
  return { secondOpinion: { ...opinions, part: 'result' } };
}

/** What is known about a row, but not these parts. */
const without = (
  row: StoredNodeResult,
  names: readonly string[],
): Record<string, unknown> =>
  Object.fromEntries(
    Object.entries(resultMetadata(row)).filter(([name]) => !names.includes(name)),
  );

/** Take over what an AI said in the run that this one goes on with. */
export function takeOver(
  row: StoredNodeResult,
  push: (status: string, stdout: string) => StoredNodeResult,
): void {
  const about = without(row, ['agentSession', 'agentUsage', 'agentActivity']);
  const copy = push('checked', row.stdout);
  copy.durationMs = 0;
  if (row.exitCode !== undefined) copy.exitCode = row.exitCode;
  copy.structuredJson = JSON.stringify({
    ...about,
    reusedFrom: { runId: row.runId, resultId: row.id },
  });
}

/** Names that hold no text of anybody. */
const isText = (name: string): boolean =>
  ![
    'workflow.id',
    'run.id',
    'run.date',
    'run.time',
    'run.weekday',
    'itemIndex',
    'input.watcherKind',
  ].includes(name) &&
  !(name.startsWith('node.') && /\.(?:status|visits|exitCode|severity)$/.test(name));

/** The task and the texts that an answer was made from, each with the name that
 * the person knows. */
export function workedFrom(
  { workflow, node, vars, memory }: OpinionHost,
  rows: readonly StoredNodeResult[],
  told: readonly OpinionText[],
): { task: string; texts: OpinionText[] } {
  const template = node.config.prompt ?? '';
  const step = (id: string): string => {
    const label = workflow.nodes.find((one) => one.id === id)?.label?.trim() ?? '';
    return label === '' ? id : label;
  };
  const human = (name: string): string => {
    const [kind, id = '', ...rest] = name.split('.');
    if (kind === 'input') {
      const input = [id, ...rest].join('.');
      return workflow.inputs?.find((one) => one.name === input)?.label ?? input;
    }
    if (kind !== 'node') return name;
    const part = rest.join('.').replace(/^output\.?/, '');
    return part === '' ? step(id) : `${step(id)}: ${part}`;
  };
  const texts: OpinionText[] = [];
  const same = (one: OpinionText) => (other: OpinionText) =>
    one.name === other.name && one.text === other.text;
  const values = { ...vars };
  const used = referencedVariables(template)
    .filter((name) => isText(name) && values[name] !== undefined)
    .sort((a, b) => template.indexOf(a) - template.indexOf(b));
  for (const name of used) {
    const text = values[name] ?? '';
    if (text.trim() === '') {
      values[name] = '(empty)';
      continue;
    }
    const one = { name: human(name), text };
    if (!texts.some(same(one))) texts.push(one);
    values[name] = `[Text ${String(texts.findIndex(same(one)) + 1)}: ${one.name}]`;
  }
  const refs = node.config.contextRefs ?? [];
  for (const [index, id] of refs.entries()) {
    const row = rows
      .filter(
        (one) =>
          one.nodeId === id && one.status !== 'checked' && !isQuestionRow(one.status),
      )
      .at(-1);
    if (row === undefined) continue;
    // No more than the AI that wrote the answer got.
    const text = contextExcerpt(row, index, refs.length, node.config.contextMaxChars);
    const one = { name: step(id), text };
    if (text.trim() !== '' && !texts.some(same(one))) texts.push(one);
  }
  if (memory !== undefined && node.config.includeMemory !== false)
    texts.push({ name: 'What earlier runs did', text: memory.text });
  return {
    task: renderPromptLenient(template, values),
    texts: [...texts, ...told],
  };
}

type Part = 'opinion' | 'reply';

interface Question {
  ai: AgentProfile | undefined;
  id: string;
  part: Part;
  points: OpinionPoint[];
  round: number;
}

interface Heard<T> {
  /** Null: the wrong form. */
  said?: T | null;
  /** Why there is no answer. */
  problem?: string;
}

class Check {
  private readonly task: string;
  /** What came before the task. Only the AI that wrote the answer gets it. */
  private readonly rules: OpinionText[];
  private readonly texts: OpinionText[];
  private readonly quotable: OpinionText[];
  private readonly visit: StoredNodeResult[];
  private stop: Checked = 'done';

  constructor(
    private readonly host: OpinionHost,
    private readonly setting: SecondOpinion,
    private readonly draft: StoredNodeResult,
  ) {
    const rows = host.rows();
    this.visit = visitOf(rows, host.node.id);
    const told = markOf(draft).told;
    const { task, texts } = workedFrom(
      host,
      rows,
      Array.isArray(told) ? (told as OpinionText[]) : [],
    );
    this.task = task;
    this.texts = texts;
    const rules = aiRulesOf(host.workflow.defaults, host.node);
    this.rules =
      rules === undefined
        ? []
        : [{ name: RULES, text: renderPromptLenient(rules, host.vars) }];
    this.quotable = [...texts, { name: TASK, text: task }, ...this.rules];
  }

  async through(): Promise<Checked> {
    if (this.afterThePerson()) return 'done';
    const { node, profiles, ais, files } = this.host;
    // Another one than the step names can have done it.
    const by = standsInOf(this.draft)?.by.id ?? node.config.agentProfileId;
    const writer = profiles.find(({ id }) => id === by);
    const opinions: Opinions = {
      writer: writer?.name ?? '',
      by: checkersOf(this.setting, writer, profiles),
      points: [],
      ...(files && { files }),
    };
    let answer = this.draft.stdout;
    const others = opinions.by.filter((one) => one.id !== writer?.id);
    for (const one of opinions.by) {
      if (others.includes(one)) continue;
      one.state = 'noAnswer';
      one.problem = 'It wrote this answer itself, so it does not check it.';
    }
    // Each for itself: nobody hears what another one said.
    const first = await this.ask<RawPoint[]>(
      others.map(({ id }) => this.question(id, 'opinion', [], 0)),
      answer,
      (ai, asked, at) => ais.checks(ai, at, asked),
    );
    if (first === null) return this.stop;
    const cut = this.isCut(answer);
    others.forEach((one, at) => {
      const { said, problem } = first[at] ?? { problem: 'It did not answer.' };
      if (problem !== undefined) {
        one.state = 'noAnswer';
        one.problem = problem;
      } else if (said === undefined || said === null) one.state = 'wrongForm';
      else {
        const points = testPoints(one.id, said, answer, this.quotable);
        one.state = stateOf(points, cut);
        opinions.points.push(...points);
      }
    });
    for (let round = 1; round <= opinionRounds(this.setting); round++) {
      const open = opinions.points.flatMap((one, at) => (one.end === 'open' ? [at] : []));
      if (open.length === 0 || !this.mayReply(opinions, writer)) break;
      const next = await this.investigate(round, open, opinions, answer, writer);
      if (next === null) return this.stop;
      answer = next.answer;
      if (!next.more) break;
    }
    this.close(opinions, answer);
    return 'done';
  }

  private question(
    id: string,
    part: Part,
    points: OpinionPoint[],
    round: number,
  ): Question {
    return {
      id,
      ai: this.host.profiles.find((one) => one.id === id),
      part,
      points,
      round,
    };
  }

  private isCut(answer: string): boolean {
    const all = [this.task, answer, ...this.texts.map(({ text }) => text)];
    return all.reduce((sum, text) => sum + Array.from(text).length, 0) > MOST_TEXT;
  }

  /** Whether the first AI can be asked about a disagreement. */
  private mayReply(opinions: Opinions, writer: AgentProfile | undefined): boolean {
    const why = actsByItself(this.host.node)
      ? 'This step sends or changes something by itself, so its AI was not asked again.'
      : opinions.files === true
        ? 'This step changed files, so its AI was not asked for another answer.'
        : writer === undefined || !canCheckAnswers(writer)
          ? 'Orchevia cannot hold the AI of this step to only answering, so it was not asked again.'
          : null;
    if (why !== null) opinions.notUsed = why;
    return why === null;
  }

  /** Give the disagreements to the first AI, and what it says to those who
   * disagree. */
  private async investigate(
    round: number,
    open: number[],
    opinions: Opinions,
    before: string,
    writer: AgentProfile | undefined,
  ): Promise<{ answer: string; more: boolean } | null> {
    const { judge, ais } = this.host;
    const points = (which: readonly number[]): OpinionPoint[] =>
      which.flatMap((at) => opinions.points.slice(at, at + 1));
    let answer = before;
    const over = (why?: string): { answer: string; more: boolean } => {
      if (why !== undefined) opinions.notUsed = why;
      return { answer, more: false };
    };
    const heard = await this.ask(
      [this.question(writer?.id ?? '', 'reply', points(open), round)],
      answer,
      (ai, asked) => ais.replies(ai, asked),
    );
    if (heard === null) return null;
    const { said, problem } = heard[0] ?? {};
    if (problem !== undefined) return over(`The first AI did not answer. ${problem}`);
    if (this.isCut(answer))
      return over('The texts are too long to show the first AI all of them again.');
    if (said === undefined || said === null)
      return over('The first AI answered in the wrong form.');
    let replies = said.points;
    const wanted = said.answer?.trim() === answer.trim() ? undefined : said.answer;
    const broken = wanted === undefined ? [] : (judge?.broken(wanted) ?? []);
    if (wanted !== undefined && broken.length === 0) {
      answer = wanted;
      opinions.corrected = true;
    } else {
      // Without a new answer nothing is corrected, whatever it says.
      replies = replies.filter(({ does }) => does === 'defends');
      if (wanted === undefined) delete opinions.notUsed;
      else opinions.notUsed = `The correction was not used. ${stoppedByCheck(broken)}`;
    }
    const again = noteReplies(opinions.points, open, replies, this.quotable);
    // Each of them only gets its own points.
    const own = opinions.by
      .map(({ id }) => again.filter((at) => opinions.points[at]?.by === id))
      .filter((which) => which.length > 0);
    if (own.length === 0) return over();
    const looks = await this.ask<RawPoint[]>(
      own.map((which) =>
        this.question(
          opinions.points[which[0] ?? 0]?.by ?? '',
          'opinion',
          points(which),
          round,
        ),
      ),
      answer,
      (ai, asked) => ais.checks(ai, this.setting.by.indexOf(ai.id), asked),
    );
    if (looks === null) return null;
    // Who saw only a part cannot take a disagreement back.
    if (!this.isCut(answer))
      own.forEach((which, index) => {
        const look = looks[index]?.said;
        if (look !== undefined && look !== null)
          noteLooks(opinions.points, which, look, answer, this.quotable);
      });
    return { answer, more: true };
  }

  /** Ask these AIs at the same time, except for what they said before. Null when
   * the run cannot go on now. */
  private async ask<T>(
    questions: readonly Question[],
    answer: string,
    speak: (ai: AgentProfile, asked: Asked, at: number) => T | null,
  ): Promise<Heard<T>[] | null> {
    const heard: Heard<T>[] = [];
    const calls: { at: number; row: StoredNodeResult; say: () => T | null }[] = [];
    let limit = false;
    for (const [at, { id, ai, part, points, round }] of questions.entries()) {
      heard.push({ problem: 'This AI is not there any more.' });
      if (ai === undefined) continue;
      const texts = part === 'reply' ? [...this.texts, ...this.rules] : this.texts;
      const asked: Asked = { task: this.task, texts, answer, points };
      const key = this.host.nameOf(
        JSON.stringify([ai.adapter, ai.model ?? '', ai.connection ?? null, part, asked]),
      );
      const known = (rows: readonly StoredNodeResult[]): StoredNodeResult | undefined =>
        [...rows]
          .reverse()
          .find(
            (row) =>
              row.status === 'checked' &&
              opinionPart(row)?.part !== 'answer' &&
              markOf(row).key === key,
          );
      const own = known(this.visit);
      if (own !== undefined) {
        heard[at] = heardIn<T>(own);
        continue;
      }
      const old = known(visitOf(this.host.before, this.host.node.id));
      if (old !== undefined && old.error === undefined) {
        takeOver(old, this.host.push);
        heard[at] = heardIn<T>(old);
        continue;
      }
      if (limit) continue;
      // In a test, the yes is about the AI as it was then.
      const why = this.host.changed(ai);
      if (why !== null) {
        this.host.untested?.(why);
        this.stop = 'done';
        return null;
      }
      const row = this.host.ask(ai, questionText(part, asked));
      if (row === null) {
        limit = true;
        continue;
      }
      row.structuredJson = JSON.stringify({
        ...resultMetadata(row),
        secondOpinion: { part, by: id, name: ai.name, ...aiMark(ai), round, key },
      });
      calls.push({ at, row, say: () => speak(ai, asked, at) });
    }
    if (calls.length > 0 && !(await this.host.wait())) {
      this.stop = 'stopped';
      return null;
    }
    for (const { at, row, say } of calls) {
      row.status = 'checked';
      row.finishedAt = new Date().toISOString();
      try {
        const said = say();
        row.exitCode = 0;
        row.stdout = JSON.stringify(said);
      } catch (error) {
        row.exitCode = 1;
        row.error = error instanceof Error ? error.message : 'It did not answer.';
      }
      heard[at] = heardIn<T>(row);
    }
    if (!limit) return heard;
    this.stop = 'limit';
    return null;
  }

  /** Nobody can be asked any more, or nothing is open. */
  private close(opinions: Opinions, answer: string): void {
    if (openPoints(opinions).length === 0) {
      delete opinions.notUsed;
      this.result(opinions, answer);
      return;
    }
    const whenOpen = this.setting.whenOpen ?? 'ask';
    if (whenOpen === 'goOn') this.result(opinions, answer);
    else if (whenOpen === 'fail')
      this.result(opinions, answer, stoppedByOpinion(opinions));
    else if (this.host.untested !== null)
      this.host.untested(
        'The AIs do not agree about its answer, and a test does not ask you.',
      );
    else {
      const choices = opinionChoices(opinions, answer);
      const row = this.host.push(ASKING, answer);
      row.exitCode = 0;
      row.structuredJson = JSON.stringify({
        questions: opinionQuestion(opinions, choices),
        notDispatched: true,
        secondOpinion: { ...opinions, part: 'asks', choices },
      });
    }
  }

  /** The person was asked about this answer: do what they decided. */
  private afterThePerson(): boolean {
    const asked = lastPart(this.visit, 'asks');
    if (asked === undefined) return false;
    const answers = this.visit
      .filter((row) => row.id > asked.id)
      .reverse()
      .map(answersOf)
      .find((found) => found !== null);
    if (answers === undefined) return true;
    const opinions = opinionsIn(asked);
    const choices = (markOf(asked).choices ?? []) as OpinionChoice[];
    const found = decidedBy(choices, answers);
    if (opinions === null || found === null)
      throw new Error('Your decision could not be read.');
    opinions.decided = found.decided;
    if (found.answer !== undefined) this.result(opinions, found.answer);
    else this.result(opinions, asked.stdout, YOU_STOPPED);
    return true;
  }

  /** The one row that counts as the result of the step. */
  private result(opinions: Opinions, answer: string, problem?: string): void {
    // Each question has a row of its own with these.
    const about = without(this.draft, [
      'agentActivity',
      'agentUsage',
      'reusedFrom',
      'severity',
      'privacy',
    ]);
    about.secondOpinion = { ...opinions, part: 'result' };
    about.notDispatched = true;
    const severity = reportedSeverity(answer);
    if (severity !== null) about.severity = severity;
    const { judge } = this.host;
    if (judge !== null && answer !== this.draft.stdout) {
      // Only the person can go on with words that break a rule of theirs.
      const rules = judge.broken(answer);
      const { broken: _broken, ...mark } = judge.mark(rules);
      about.checks =
        rules.length === 0
          ? mark
          : { ...mark, letPass: { before: [], rules, edited: true, browser: null } };
    }
    const row = this.host.push(problem === undefined ? 'succeeded' : 'failed', answer);
    row.exitCode = 0;
    row.durationMs = 0;
    if (problem !== undefined) row.error = problem;
    row.structuredJson = JSON.stringify(about);
  }
}

function heardIn<T>(row: StoredNodeResult): Heard<T> {
  return row.error === undefined
    ? { said: JSON.parse(row.stdout) as T | null }
    : { problem: row.error };
}

/** What a pretend AI gets, so that a person can see what would leave. */
const questionText = (part: Part, { task, texts, answer, points }: Asked): string =>
  [
    part === 'reply'
      ? 'You wrote the answer below. Another AI checked it and disagrees with some points.'
      : 'You check the answer of another AI.',
    `## The task\n\n${task}`,
    ...texts.map(
      ({ name, text }, at) => `Text ${String(at + 1)}: ${name}\n<text>\n${text}\n</text>`,
    ),
    `## The answer\n\n<text>\n${answer}\n</text>`,
    ...points.map(({ words, why = '' }, at) =>
      `${String(at + 1)}. “${words}”: ${why}`.trim(),
    ),
  ].join('\n\n');

/** Let the other AIs check the answer of a step, from where it stopped. */
export function checkAnswer(host: OpinionHost): Promise<Checked> {
  const setting = opinionOn(host.node);
  const draft = draftIn(host.rows(), host.node.id);
  if (setting === null || draft === undefined)
    throw new Error('The answer to check is not there any more.');
  return new Check(host, setting, draft).through();
}
