/** The advisor in the browser copy (twin of `crates/core/src/advisor.rs`). It
 * opens no folder and no mailbox: each look finds the same invented work. */
import {
  assess,
  CAREFUL,
  checkAnswers,
  checkNumbers,
  compare,
  LEAST_MEASURED,
  MOST_STEPS,
  questionsOf,
  ranked,
  topicOf,
  totalOf,
  withoutKnown,
  worthOf,
  type AdvisorChange,
  type AdvisorMeasured,
  type AdvisorNumbers,
  type AdvisorState,
  type AdvisorTask,
  type Evidence,
  type Following,
  type Known,
  type Look,
  type AdvisorLooked,
  type Place,
  type Seen,
  type Split,
  type Task,
} from './advisor';
import { said, splitProcess } from './advisor-steps';
import { parseWorkValue, sumPieces, wasCorrected, type Piece } from './benefit';
import { mockPieces, type BenefitHost } from './mock-benefit';
import type { Conclusion } from './pilot';
import { demoRepeatedWork } from './repeated-work';
import { readByHand } from './time-back';
import type { StoredWorkflow } from './workflow';

const DAY = 86_400_000;
const DAYS = 90;
const GONE = 'This work is not in the list any more.';
const STOPPED = 'The look was stopped. Nothing of it was kept.';

export interface AdvisorHost {
  benefit: BenefitHost;
  workflows(): StoredWorkflow[];
  /** The conclusion of the last pilot with a workflow. */
  pilot(workflowId: string): Promise<Conclusion | undefined>;
  changed(): void;
}

interface KeptTask {
  id: string;
  look: string;
  task: Task;
}

export interface MockAdvisorData {
  looks: Look[];
  tasks: KeptTask[];
  evidence: [string, Evidence[]][];
  numbers?: AdvisorNumbers;
}

interface Found {
  key: string;
  task: Omit<Task, 'answers'>;
  evidence: Evidence[];
}
interface Harvest {
  counted: number;
  window: number;
  limited?: boolean;
  found: Found[];
}

const pad = (value: number): string => String(value).padStart(2, '0');

/** A moment on the clock of this computer, so many days ago. */
function shown(now: number, daysAgo: number, time?: string): string {
  const day = new Date(now - daysAgo * DAY);
  const date = `${String(day.getFullYear())}-${pad(day.getMonth() + 1)}-${pad(day.getDate())}`;
  return time === undefined ? date : `${date}T${time}`;
}

/** Days since the last Monday (1) to Sunday (7), so that a list fits its rhythm. */
const since = (now: number, weekday: number): number =>
  (new Date(now).getDay() - weekday + 7) % 7;

const seen = (counts: Partial<Seen> & Pick<Seen, 'count' | 'low' | 'high'>): Seen => ({
  window: DAYS,
  days: counts.count,
  rhythm: { kind: 'irregular' },
  quiet: 1,
  others: 1,
  ...counts,
});

function folder(now: number): Harvest {
  const monday = since(now, 1);
  const invoices = Array.from({ length: 12 }, (_, index) => monday + index * 7);
  const stock = Array.from({ length: 9 }, (_, index) => 41 + index * 5 + (index % 3));
  return {
    counted: 214,
    window: DAYS,
    found: [
      {
        key: 'invoices',
        task: {
          source: 'folder',
          shape: 'files',
          title: 'Invoice … Mill.pdf',
          topic: 'invoice',
          seen: seen({
            count: 12,
            low: 4,
            high: 5,
            rhythm: { kind: 'weekly', day: 1 },
            quiet: monday,
          }),
        },
        evidence: invoices.map((ago, index) => ({
          at: shown(now, ago),
          text: `in/Invoice ${String(118 - index)} Mill.pdf`,
        })),
      },
      {
        key: 'stock',
        task: {
          source: 'folder',
          shape: 'tables',
          title: 'Stock ….xlsx',
          seen: seen({ count: 9, low: 0, high: 6, quiet: 41, others: 2 }),
        },
        evidence: stock.map((ago) => ({
          at: shown(now, ago),
          text: `Stock ${shown(now, ago)}.xlsx`,
        })),
      },
    ],
  };
}

function mail(now: number, knowsWhen: boolean): Harvest {
  const people = ['Lina Example', 'Jules Example', 'Noor Example', 'Vale Example'];
  const from = (index: number): string => {
    const name = people[index % people.length] ?? '';
    return `${name} (${(name.split(' ')[0] ?? '').toLowerCase()}@example.com)`;
  };
  const lines = (count: number, every: number, subject: string, first = 1): Evidence[] =>
    Array.from({ length: count }, (_, index) => ({
      at: shown(now, first + Math.floor(index * every), `${pad(8 + (index % 9))}:20`),
      text: subject.replace('…', String(80 - index)),
      who: from(index),
    }));
  return {
    counted: 143,
    window: 60,
    found: [
      {
        key: 'bookings',
        task: {
          source: 'mail',
          shape: 'answers',
          title: 'Question about booking …',
          topic: 'booking',
          seen: seen({
            count: 23,
            window: 60,
            days: 19,
            low: 9,
            high: 13,
            others: 14,
            answered: 21,
            ...(knowsWhen && { soon: 19 }),
            attached: 1,
          }),
        },
        evidence: lines(23, 2.5, 'Question about booking …').map((line, index) => ({
          ...line,
          ...(index % 11 !== 0 && { answered: true }),
        })),
      },
      {
        key: 'applications',
        task: {
          source: 'mail',
          shape: 'answers',
          title: 'Application as cook …',
          topic: 'applicant',
          seen: seen({
            count: 8,
            window: 60,
            days: 8,
            low: 3,
            high: 5,
            others: 8,
            answered: 6,
            ...(knowsWhen && { soon: 2 }),
            attached: 8,
          }),
        },
        evidence: lines(8, 6.4, 'Application as cook …').map((line) => ({
          ...line,
          attached: true,
        })),
      },
      {
        key: 'news',
        task: {
          source: 'mail',
          shape: 'reading',
          title: 'Newsletter …',
          topic: 'newsletter',
          seen: seen({
            count: 8,
            window: 60,
            low: 4,
            high: 5,
            rhythm: { kind: 'weekly', day: 5 },
            answered: 0,
            attached: 0,
          }),
        },
        evidence: lines(8, 7, 'Newsletter …', since(now, 5)),
      },
    ],
  };
}

function table(now: number, path: string): Harvest {
  const name = path.split(/[/\\]/u).pop() ?? path;
  if (!/\.(csv|tsv)$/iu.test(name))
    throw new Error('Choose a table that ends in .csv or .tsv.');
  const title = name.replace(/\p{N}[\p{N}._-]*(?=[^\p{N}])/gu, '….').replace('…..', '….');
  const topic = topicOf(name);
  return {
    counted: 340,
    window: DAYS,
    found: [
      {
        key: 'rows',
        task: {
          source: 'table',
          shape: 'rows',
          title,
          ...(topic !== undefined && { topic }),
          seen: seen({
            count: 66,
            days: 61,
            low: 20,
            high: 23,
            rhythm: { kind: 'workdays' },
            rows: 340,
            empty: [{ column: 'Phone', count: 71 }],
          }),
        },
        evidence: Array.from({ length: 13 }, (_, week) => ({
          at: shown(now, since(now, 1) + week * 7),
          text: String(4 + (week % 3)),
        })),
      },
    ],
  };
}

function asked(now: number): Harvest {
  const work = demoRepeatedWork('programs', now);
  return {
    counted: work.sources.reduce((sum, { items }) => sum + items, 0),
    window: 42,
    found: work.repeats.map((repeat) => {
      const title = said(repeat.prompt.replace(/\{\{input\.\w+\}\}/gu, '…'), 120);
      const topic = topicOf(repeat.text);
      const month = Math.round((repeat.at.length * 30) / 42);
      return {
        key: repeat.id,
        task: {
          source: 'ai' as const,
          shape: 'asked' as const,
          title,
          ...(topic !== undefined && { topic }),
          seen: seen({
            count: repeat.at.length,
            window: 42,
            days: repeat.days,
            low: month,
            high: month + 1,
            others: 0,
          }),
        },
        evidence: [...repeat.at].reverse().map((at) => ({
          at: shown(Date.parse(at), 0, '09:05'),
          text: said(repeat.text, 160),
          who: repeat.apps.join(', '),
        })),
      };
    }),
  };
}

export class MockAdvisor {
  private looks: Look[] = [];
  private tasks: KeptTask[] = [];
  private evidence = new Map<string, Evidence[]>();
  private numbers: AdvisorNumbers | undefined;
  private stopped = false;
  /** How long an invented look takes. */
  pause = import.meta.env.MODE === 'test' ? 0 : 700;

  constructor(private readonly host: AdvisorHost) {}

  data(): MockAdvisorData {
    return {
      looks: this.looks,
      tasks: this.tasks,
      evidence: [...this.evidence],
      ...(this.numbers && { numbers: this.numbers }),
    };
  }

  restore(data: MockAdvisorData): void {
    this.looks = data.looks;
    this.tasks = data.tasks;
    this.evidence = new Map(data.evidence);
    this.numbers = data.numbers;
  }

  private pieces(from: number, now: number, ids: string[] = []): Promise<Piece[]> {
    return mockPieces(this.host.benefit, from, now + 1, ids);
  }

  /** What the person often corrects. The other looks at runs need the days of
   * weeks, which the invented runs do not have. */
  private async runs(now: number): Promise<Harvest> {
    const pieces = (await this.pieces(now - DAYS * DAY, now)).filter(
      ({ ended }) => ended !== 'open' && ended !== 'stopped' && ended !== 'nothing',
    );
    const found = this.host.workflows().flatMap(({ id, name }): Found[] => {
      const own = pieces.filter(({ workflowId }) => workflowId === id);
      const corrected = own.filter(wasCorrected);
      if (corrected.length < 3 || corrected.length * 5 < own.length) return [];
      return [
        {
          key: `corrected|${id}`,
          task: {
            source: 'runs',
            shape: 'corrected',
            title: name,
            workflowId: id,
            seen: seen({
              count: corrected.length,
              low: corrected.length,
              high: corrected.length,
              rhythm: { kind: 'few' },
              others: 0,
              of: own.length,
            }),
          },
          evidence: corrected.map(({ startedAt }) => ({
            at: shown(Date.parse(startedAt), 0, '09:00'),
            text: name,
          })),
        },
      ];
    });
    return { counted: pieces.length, window: pieces.length > 0 ? DAYS : 0, found };
  }

  private async harvest(place: Place, now: number): Promise<[string, Harvest]> {
    switch (place.source) {
      case 'folder':
        if (!/^([/\\]|[a-z]:)/iu.test(place.path.trim()))
          throw new Error('Choose a folder with its full path.');
        return [place.path.trim(), folder(now)];
      case 'mail':
        return [
          `${place.mailbox.host}${place.mailbox.account ?? ''}${place.mailbox.folder ?? ''}`,
          mail(now, (place.mailbox.account ?? place.sent) !== ''),
        ];
      case 'table':
        return [place.path.trim(), table(now, place.path.trim())];
      case 'runs':
        return ['', await this.runs(now)];
      case 'ai':
        return ['', asked(now)];
      case 'process': {
        const title = said(place.title, 120);
        const steps = place.steps.filter(({ text }) => text.trim() !== '');
        if (title === '') throw new Error('Give the process a name.');
        if (steps.length === 0) throw new Error('Write down at least one step.');
        if (steps.length > MOST_STEPS)
          throw new Error(`A process can have up to ${String(MOST_STEPS)} steps.`);
        const topic = topicOf(title);
        const task = {
          source: 'process' as const,
          shape: 'process' as const,
          title,
          ...(topic !== undefined && { topic }),
          steps,
        };
        const found = [{ key: 'process', task, evidence: [] }];
        return [title.toLowerCase(), { counted: steps.length, window: 0, found }];
      }
    }
  }

  async look(place: Place, keep: boolean, now: number): Promise<AdvisorLooked> {
    this.stopped = false;
    const [where, harvest] = await this.harvest(place, now);
    if (this.pause > 0) await new Promise((done) => setTimeout(done, this.pause));
    // `stop` can change it while this waits.
    if (this.stopped as boolean) throw new Error(STOPPED);
    const id = `${place.source}-${where}`;
    const known = new Map(this.tasks.map((one) => [one.id, one.task]));
    const evidence: Record<string, Evidence[]> = {};
    const fresh = harvest.found.map((found): KeptTask => {
      const own = `${id}|${found.key}`;
      const { answers = {}, triedAt, followed } = known.get(own) ?? {};
      evidence[own] = found.evidence;
      const task: Task = { ...found.task, answers };
      if (triedAt !== undefined) task.triedAt = triedAt;
      if (followed) task.followed = followed;
      return { id: own, look: id, task };
    });
    // What this look saw takes the place of what the last one saw there.
    const others = this.tasks.filter(
      (one) =>
        !fresh.some((other) => other.id === one.id) &&
        (one.look !== id || one.task.followed !== undefined),
    );
    for (const one of this.tasks) if (one.look === id) this.evidence.delete(one.id);
    this.tasks = [...others, ...fresh];
    if (keep)
      for (const [task, lines] of Object.entries(evidence))
        if (lines.length > 0) this.evidence.set(task, lines);
    const look: Look = {
      id,
      source: place.source,
      at: new Date(now).toISOString(),
      counted: harvest.counted,
      window: harvest.window,
      found: harvest.found.length,
      ...(harvest.limited && { limited: true }),
      ...(keep && { kept: true }),
    };
    this.looks = [look, ...this.looks.filter((one) => one.id !== id)];
    this.host.changed();
    return { look, evidence, state: await this.state(now) };
  }

  stop(): boolean {
    this.stopped = true;
    return true;
  }

  lines(task: string): Evidence[] {
    return this.evidence.get(task) ?? [];
  }

  private measure(pieces: Piece[]): AdvisorMeasured {
    const ended = pieces.filter(({ ended }) =>
      ['finished', 'declined', 'failed'].includes(ended),
    );
    const finished = ended.filter((piece) => piece.ended === 'finished');
    const sum = (pick: (piece: Piece) => number): number =>
      ended.reduce((all, piece) => all + pick(piece), 0);
    return {
      pieces: ended.length,
      finished: finished.length,
      fine: finished.filter((piece) => !wasCorrected(piece)).length,
      looks: sum((piece) => piece.looks),
      costUsd: sum((piece) => piece.costUsd),
      unknownCosts: sum((piece) => piece.unknownCosts),
      onPlan: sum((piece) => piece.onPlan),
    };
  }

  async state(now: number): Promise<AdvisorState> {
    const numbers = this.numbers ?? CAREFUL;
    const byHand = readByHand(this.host.benefit.byHand() ?? '{}');
    const value = parseWorkValue(this.host.benefit.value() ?? '');
    const pieces =
      this.tasks.length === 0 ? [] : await this.pieces(now - DAYS * DAY, now);
    const measured = this.measure(pieces);
    const known = ({ workflowId, topic, source }: Task): Known => ({
      numbers,
      measured,
      ...(workflowId !== undefined && {
        own: this.measure(pieces.filter((piece) => piece.workflowId === workflowId)),
        byHand: byHand[workflowId],
      }),
      lookMinutes: value.lookMinutes,
      elsewhere:
        topic !== undefined &&
        this.tasks.some(
          // What somebody described was not seen.
          ({ task: other }) =>
            other.topic === topic && other.source !== source && other.seen !== undefined,
        ),
    });
    const found = ranked(
      this.tasks.map(({ id, task }) => ({
        id,
        task,
        opportunity: assess(task, known(task)),
      })),
    );
    const taken = found.map(({ task }) => task.followed?.workflowId);
    const tasks: AdvisorTask[] = [];
    for (const { id, task, opportunity } of found) {
      const made =
        task.triedAt === undefined || task.followed
          ? undefined
          : this.host
              .workflows()
              .filter(
                (one) => one.createdAt >= (task.triedAt ?? '') && !taken.includes(one.id),
              )
              .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
      const worth = opportunity.month && worthOf(opportunity.month, value);
      const following = await this.follow(task, byHand, now);
      tasks.push({
        ...task,
        id,
        opportunity,
        hasEvidence: this.evidence.has(id),
        ...(worth && { worth }),
        ...(following && { following }),
        ...(made && { maybe: { workflowId: made.id, name: made.name } }),
      });
    }
    const total = totalOf(found);
    const worth = worthOf(total.month, value);
    return structuredClone({
      looks: this.looks,
      tasks,
      questions: questionsOf(found),
      total,
      ...(worth && { worth }),
      numbers,
      ownNumbers: this.numbers !== undefined,
      ...(measured.pieces >= LEAST_MEASURED && { measured }),
      value,
    });
  }

  private async follow(
    { followed, answers }: Task,
    byHand: Record<string, number>,
    now: number,
  ): Promise<Following | undefined> {
    if (!followed) return undefined;
    const { workflowId, estimate } = followed;
    const pieces = await this.pieces(Date.parse(followed.since), now, [workflowId]);
    // The minutes that were typed for the workflow come before those of the task.
    const minutes = byHand[workflowId] ?? answers.minutes;
    const sums = sumPieces(
      pieces,
      minutes === undefined ? {} : { [workflowId]: minutes },
      parseWorkValue(this.host.benefit.value() ?? ''),
    );
    const since = {
      days: Math.max(0, Math.floor((now - Date.parse(followed.since)) / DAY)),
      pieces: pieces.length,
      finished: sums.finished,
      corrected: sums.corrected,
      ...(minutes !== undefined && { saved: sums.savedMinutes ?? 0 }),
    };
    const name = this.host.workflows().find(({ id }) => id === workflowId)?.name;
    const pilot = await this.host.pilot(workflowId);
    return {
      ...(name !== undefined && { name }),
      since,
      compared: compare(estimate, since),
      ...(pilot && { pilot }),
    };
  }

  private edit(id: string, by: (task: Task) => void): void {
    const found = this.tasks.find((one) => one.id === id);
    if (!found) throw new Error(GONE);
    by(found.task);
  }

  async change(change: AdvisorChange, now: number): Promise<AdvisorState> {
    switch (change.kind) {
      case 'answers':
        checkAnswers(change.answers);
        this.edit(change.task, (task) => {
          task.answers = withoutKnown(change.answers);
        });
        break;
      case 'numbers':
        if (change.numbers) checkNumbers(change.numbers);
        this.numbers = change.numbers ?? undefined;
        break;
      case 'tried':
        this.edit(change.task, (task) => {
          task.triedAt = new Date(now).toISOString();
        });
        break;
      case 'follow': {
        if (!this.host.workflows().some(({ id }) => id === change.workflowId))
          throw new Error('This workflow is not there any more.');
        const { tasks } = await this.state(now);
        const { month, times } =
          tasks.find(({ id }) => id === change.task)?.opportunity ?? {};
        this.edit(change.task, (task) => {
          task.followed = {
            workflowId: change.workflowId,
            since: new Date(now).toISOString(),
            ...(month && { estimate: month }),
            ...(times && { times }),
          };
        });
        break;
      }
      case 'unfollow':
        this.edit(change.task, (task) => {
          delete task.followed;
        });
        break;
      case 'remove':
        this.tasks = this.tasks.filter(({ id }) => id !== change.task);
        this.evidence.delete(change.task);
    }
    this.host.changed();
    return this.state(now);
  }

  forget(now: number): Promise<AdvisorState> {
    this.stopped = true;
    this.looks = [];
    this.tasks = [];
    this.evidence.clear();
    this.numbers = undefined;
    this.host.changed();
    return this.state(now);
  }

  /** No AI answers here. The rules stand in for it. */
  async askAi(text: string): Promise<Split> {
    if (text.trim() === '') throw new Error('Describe the process first.');
    this.stopped = false;
    if (this.pause > 0) await new Promise((done) => setTimeout(done, this.pause));
    if (this.stopped as boolean) throw new Error(STOPPED);
    return splitProcess(text);
  }
}
