/**
 * Working alongside a person in the browser copy (twin of
 * `crates/core/src/alongside.rs` and `engine/alongside.rs`). It reads no folder
 * and no mailbox: made-up things come, and a test says what the person did.
 */
import { profileProviderName, type AgentProfile } from './agents';
import { connectionHost, isElsewhere, staysHere } from './ai-services';
import {
  countItems,
  countsAsNew,
  isOpen,
  MAX_ATTEMPTS,
  MAX_DAYS,
  MAX_ITEMS,
  MAX_TEXT,
  MAX_WAIT_HOURS,
  type ActKind,
  type AlongsideItem,
  type AlongsidePlan,
  type AlongsideRun,
  type AlongsideTerms,
  type AlongsideView,
  type Asked,
  type Deed,
  type Glance,
  type ItemView,
  type Observation,
  type Say,
  type Suggested,
  type Suggestion,
} from './alongside';
import { expected, judge, sees, seesNothing } from './alongside-judge';
import { currentLanguage } from './language';
import type { Act, Example, Outcome, StoredAnswer } from './examples';
import { localDay } from './dashboard';
import { errorMessage } from './errors';
import { isFullPath } from './paths';
import { isOutlookId } from './outlook';
import { nestedSteps } from './nested';
import { secondOf } from './no-answer';
import { MAY_LEAVE, type Privacy } from './private-mode';
import { isSeenToRead, shownSteps } from './rehearsal';
import { opinionOn } from './second-opinion';
import { countAgentAttempts, reportedSpend } from './run-controls';
import { stepLabel } from './run-report';
import {
  automationTriggerInputs,
  namesOnly,
  normalizeWatcher,
  samePlace,
  validateWatcher,
  workflowConsumesInput,
  type Schedule,
  type Watcher,
  type WatcherKind,
} from './scheduler';
import { missingIn } from './unfinished';
import { isOutlookMailbox } from './watch';
import {
  isMotif,
  type StoredNodeResult,
  type StoredRun,
  type StoredWorkflow,
  type Workflow,
  type WorkflowNode,
} from './workflow';

const DAY = 86_400_000;
const isInside = (path: string, folder: string): boolean =>
  path === folder || path.startsWith(`${folder.replace(/\/$/, '')}/`);
const GONE = 'This comparison is gone.';
const ITEM_GONE = 'This item is gone.';
const TOO_LONG = 'This text is too long. Paste a part of it.';
const LOOKED =
  'This automation looked there already, so it starts with what comes from now on.';
const TOO_LATE = 'The time was over before its suggestion was prepared.';
const CHANGED =
  'Something about this workflow changed meanwhile. Read again what it will do, and then say yes.';
export const ONLY_DRAFTS =
  'This run only prepares a suggestion while Orchevia works alongside you. It cannot send or change anything.';

/** What the twin needs from the browser copy of the engine. */
export interface AlongsideHost {
  workflow(id: string): StoredWorkflow | undefined;
  below(workflow: Workflow): Workflow[];
  profiles(): AgentProfile[];
  watchers(): Watcher[];
  schedules(): Schedule[];
  mailboxName(id: string): string | undefined;
  /** What decides beside the workflows what their steps may do. */
  rights(workflows: Workflow[]): unknown;
  /** What may leave this computer in a run of this workflow. */
  privacy(workflow: Workflow): Privacy;
  /** Why a rehearsal cannot start. */
  startProblem(workflow: Workflow, inputs: Record<string, string>): string | null;
  start(workflow: Workflow, inputs: Record<string, string>, mark: AlongsideRun): string;
  run(id: string): StoredRun | undefined;
  rows(runId: string): StoredNodeResult[];
  /** The runs that a step of this run started. */
  runsOf(run: StoredRun, nodeId: string): StoredRun[];
  look(run: StoredRun): { answers: StoredAnswer[]; outcome: Outcome };
  /** Save an automation that is on now. */
  turnOn(watcher: Watcher): Promise<unknown>;
  /** The file of a File step, and the rows that one with records is for. */
  place(run: StoredRun, node: WorkflowNode, text: string): Place;
  remove(runId: string): void;
  example(id: string): Example | undefined;
  saveExample(example: Example): Example;
  tell(title: string, body: string): void;
  persist(): void;
}

export interface Place {
  path: string;
  rows?: { head: string; add: string[]; there: string[] };
}

interface Stored {
  seen: Observation;
  /** The oldest first. */
  items: AlongsideItem[];
  answers: Record<string, StoredAnswer[]>;
  /** The one of the app when each suggestion was made. */
  languages?: Record<string, string>;
  /** What the person said yes to open. Without another yes it is no more. */
  opens?: string[];
  toldStage?: Observation['stage'];
}

export type MockAlongsideData = Stored[];

/** What this workflow opens of the new things that are watched. */
const opened = ({ watcher }: AlongsidePlan, workflow: Workflow): string[] => [
  ...(watcher?.kind === 'folderChanged' && !namesOnly(workflow) ? ['files'] : []),
  ...(watcher?.kind === 'newMail' && workflowConsumesInput(workflow, 'mailFiles')
    ? ['attached files']
    : []),
];

const id = (kind: string): string => `${kind}-${crypto.randomUUID().replaceAll('-', '')}`;
const pause = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

/** What comes in the preview, and what the person makes of it. */
const NEWS: Partial<
  Record<WatcherKind, { name: string; from?: string; text: string }[]>
> = {
  folderChanged: [
    { name: 'Invoice 2026-119.pdf', text: '' },
    { name: 'Notes from the call.txt', text: '' },
    { name: 'Order 4471.pdf', text: '' },
  ],
  newMail: [
    {
      name: 'Where is my order 4471?',
      from: 'Ben Sample <ben@example.org>',
      text: 'Hello, I ordered two lamps last week. When do they come?',
    },
    {
      name: 'Your invoice',
      from: 'Sample shop <shop@example.com>',
      text: 'Please find the invoice for December attached.',
    },
    {
      name: 'Dinner on Friday?',
      from: 'Cleo Example <cleo@example.org>',
      text: 'Are you free on Friday at seven?',
    },
  ],
  newEntry: [
    { name: 'Road works on the ring road start on Monday', text: 'Sample text one.' },
    { name: 'Volunteers wanted for the winter fair', text: 'Sample text two.' },
    { name: 'More night trains from spring', text: 'Sample text three.' },
  ],
};

/** Whether a message goes only to the person. */
const tellsThePerson = (node: WorkflowNode): boolean =>
  node.type === 'message' &&
  node.config.draft === undefined &&
  ['', 'inbox'].includes((node.config.sendTo ?? '').trim());

function kindOf(node: WorkflowNode): ActKind {
  if (node.type === 'message')
    return node.config.draft === undefined ? 'message' : 'mail';
  if (node.type === 'file') return node.config.file?.action === 'record' ? 'row' : 'file';
  return node.type === 'mcp' || node.type === 'ticket' ? 'app' : 'other';
}

const withWords = (words: string | undefined): string =>
  (words ?? '').trim() === '' ? '' : ` that mention “${(words ?? '').trim()}”`;

const kindOfInput = (input: string): WatcherKind | undefined =>
  ['mailFrom', 'mailSubject', 'mailText'].includes(input)
    ? 'newMail'
    : ['entryTitle', 'entryUrl', 'entryText', 'entries', 'entryList'].includes(input)
      ? 'newEntry'
      : input === 'pageChanges'
        ? 'pageChanged'
        : input === 'fileNames'
          ? 'folderChanged'
          : undefined;

const capital = (kind: string): string => kind.charAt(0).toUpperCase() + kind.slice(1);
const between = (value: number, least: number, most: number): number =>
  Math.min(most, Math.max(least, Math.round(value) || least));

/** Within the limits that hold for everyone. It always has an end. */
function normalized(plan: AlongsidePlan): AlongsidePlan {
  const folder = (text: string | undefined): string | undefined => {
    const clean = (text ?? '').trim().replaceAll('\\', '/');
    return clean === '' ? undefined : clean.replace(/(.)\/+$/, '$1');
  };
  const { sent, ...compare } = plan.compare;
  const [results, table] = [folder(compare.folder), folder(compare.table)];
  const { paste, maxUsd, watcher, ...rest } = plan;
  const {
    approvedRisks: _risks,
    more: _more,
    startWithNewest: _newest,
    lastCheckedAt: _checked,
    lastResult: _result,
    ...plain
  } = watcher ?? ({} as Watcher);
  return structuredClone({
    ...rest,
    ...(watcher !== undefined && {
      watcher: normalizeWatcher({
        ...plain,
        workflowId: plan.workflowId,
        enabled: false,
      }),
    }),
    ...((paste ?? '').trim() !== '' && { paste }),
    ...(maxUsd !== undefined && maxUsd > 0 && Number.isFinite(maxUsd) && { maxUsd }),
    compare: {
      ...(sent !== undefined && { sent }),
      ...(results !== undefined && { folder: results }),
      ...(table !== undefined && { table }),
    },
    days: between(plan.days, 1, MAX_DAYS),
    waitHours: between(plan.waitHours, 1, MAX_WAIT_HOURS),
    maxAttempts: between(plan.maxAttempts, 1, MAX_ATTEMPTS),
  });
}

export class MockAlongside {
  private all: Stored[] = [];
  /** Off: only what a test puts there comes. */
  demo = true;
  private busy = false;

  constructor(private readonly host: AlongsideHost) {}

  data(): MockAlongsideData {
    return this.all;
  }

  restore(data: MockAlongsideData): void {
    this.all = data;
    for (const one of data)
      for (const item of one.items)
        if (item.state === 'working') {
          item.state = 'waiting';
          delete item.runId;
        }
  }

  private find(wanted: string): Stored {
    const found = this.all.find(({ seen }) => seen.id === wanted);
    if (found === undefined) throw new Error(GONE);
    return found;
  }

  private glance({ seen, items }: Stored): Glance {
    const counts = countItems(
      items.map((item) => this.view(item, seen)),
      seen.version,
    );
    const workflowName = this.host.workflow(seen.workflowId)?.name ?? '';
    return structuredClone({ observation: seen, workflowName, counts });
  }

  private view(item: AlongsideItem, seen: Observation): ItemView {
    return structuredClone({ ...item, ...judge(item, seen, Date.now()) });
  }

  private digest(workflow: Workflow): string {
    const all = [workflow, ...this.host.below(workflow)];
    const plain = all.map(({ nodes, ...one }) => ({
      ...one,
      nodes: nodes.map(({ position: _place, ...node }) => node),
    }));
    return JSON.stringify([plain, this.host.rights(all), this.host.privacy(workflow)]);
  }

  // -- The yes ---------------------------------------------------------------------

  terms(given: AlongsidePlan): AlongsideTerms {
    const plan = normalized(given);
    const workflow = this.host.workflow(plan.workflowId)?.definition;
    if (workflow === undefined)
      throw new Error('Save this workflow first. Then it can work alongside you.');
    const all = [workflow, ...this.host.below(workflow)];
    const { reads, problems } = this.places(plan, workflow);
    if (isMotif(workflow))
      problems.push(
        'A workflow that works in rounds on its own cannot work alongside you.',
      );
    const real = this.repeats(workflow.id);
    if (real !== undefined)
      problems.push(
        `This workflow already starts by itself with “${real}”. Pause that first, or it does the work for real.`,
      );
    problems.push(...this.inputProblems(plan, workflow));
    const profiles = this.host.profiles();
    const asks: Asked[] = [];
    const [steps, marked, held]: [string[], string[], string[]] = [[], [], []];
    const heldSteps = new Set<WorkflowNode>();
    let asksPerson = false;
    for (const one of all) {
      const shown = shownSteps(one, profiles);
      for (const node of one.nodes) {
        const name = stepLabel(node.id, node.label);
        const missing = missingIn(node);
        if (missing !== undefined)
          problems.push(`The step “${name}” is not finished: ${missing}`);
        const why = shown.get(node.id);
        const profile = profiles.find(({ id: p }) => p === node.config.agentProfileId);
        asksPerson ||= why === 'asks';
        if (why === 'program')
          problems.push(
            `The step “${name}” asks ${profile?.name ?? ''}, and Orchevia cannot hold that program to reading. Choose Claude Code, Codex or an AI service for it.`,
          );
        else if (why === 'sends' || why === 'changes' || why === 'app') {
          heldSteps.add(node);
          held.push(name);
        } else if (why === undefined && node.type === 'agent') {
          const second = profile && secondOf(profile, profiles)?.id;
          const checkers = opinionOn(node)?.by ?? [];
          for (const id of [profile?.id, second, ...checkers]) {
            const one = profiles.find((known) => known.id === id);
            if (one !== undefined) asks.push(asked(name, one));
          }
        } else if (
          why === undefined &&
          ['file', 'http', 'command', 'git', 'github', 'ticket', 'mcp'].includes(
            node.type,
          )
        ) {
          if (node.config.onlyReads === true && !isSeenToRead(node)) marked.push(name);
          steps.push(name);
        }
      }
    }
    const acts = actsOf(all, (node) => heldSteps.has(node));
    const notes: string[] = [];
    const { mayLeave } = this.host.privacy(workflow);
    if (mayLeave !== 'everything')
      notes.push(
        `“${MAY_LEAVE[mayLeave].name}” counts here too, as in every run of this workflow.`,
      );
    if (asksPerson)
      notes.push(
        'The steps that ask for your approval do not ask now. A suggestion goes on as if you had said yes.',
      );
    if (seesNothing(plan.compare))
      notes.push(
        'You named no place where your own work can be seen, so you tell it for each item what you did.',
      );
    else if (!acts.every((kind) => sees(plan.compare, kind)))
      notes.push(
        'A part of your own work cannot be seen in the places that you named, so it asks you about some items.',
      );
    if (problems.length === 0) {
      const problem = this.host.startProblem(workflow, this.sample(plan, workflow));
      if (problem !== null) problems.push(problem);
    }
    const before = this.all.find(({ seen }) => seen.workflowId === workflow.id);
    return {
      plan,
      workflowName: workflow.name,
      reads,
      asks,
      steps,
      marked,
      held,
      problems: [...new Set(problems)],
      notes,
      ...(before !== undefined && { before: this.glance(before) }),
      fingerprint: JSON.stringify([plan, this.digest(workflow), markOf(before?.seen)]),
    };
  }

  private places(
    { watcher, paste, compare }: AlongsidePlan,
    workflow: Workflow,
  ): { reads: string[]; problems: string[] } {
    const [reads, problems]: [string[], string[]] = [[], []];
    const mailbox = watcher?.mailbox;
    const outlook = isOutlookMailbox(mailbox);
    const account =
      mailbox === undefined
        ? ''
        : isOutlookMailbox(mailbox)
          ? (this.host.mailboxName(mailbox.account) ?? '')
          : mailbox.user;
    if (watcher !== undefined) {
      const pattern = (watcher.pattern ?? '').trim();
      const named = pattern === '' ? '' : ` with a name like ${pattern}`;
      if (watcher.kind === 'folderChanged')
        reads.push(
          namesOnly(workflow)
            ? `The names of new and changed files${named} in the folder ${watcher.repoDir}.`
            : `New and changed files${named} in the folder ${watcher.repoDir}.`,
        );
      else if (watcher.kind === 'newEntry')
        reads.push(`New entries${withWords(watcher.words)} of ${watcher.address ?? ''}.`);
      else if (watcher.kind === 'newMail') {
        const folder = mailbox?.folderName || mailbox?.folder || 'Inbox';
        const files = workflowConsumesInput(workflow, 'mailFiles')
          ? ', with their attached files'
          : '';
        reads.push(
          `New mails${withWords(watcher.words)} in the folder “${folder}” of ${account}${files}. They stay unread.`,
        );
      } else
        problems.push(
          'Orchevia can work alongside you with new files, new mails and new entries of a site. Choose one of them.',
        );
    }
    if (paste !== undefined) reads.push('The texts that you paste for it.');
    const { sent, folder, table } = compare;
    if (sent !== undefined) {
      const place = sent.folder.trim();
      if (mailbox === undefined)
        problems.push(
          'The folder with your sent mails can only be read together with new mails of the same mailbox.',
        );
      else {
        const name = (sent.name ?? '').trim() || place || 'Sent';
        reads.push(
          `Of the mails in your folder “${name}” of ${account}: whom each new one answers. The text only when it answers one of the mails above.`,
        );
        if (!outlook && place === '')
          problems.push(
            'Enter the name of the folder with your sent mails, such as “Sent”.',
          );
        if (outlook && place !== '' && !isOutlookId(place))
          problems.push('Choose the folder with your sent mails again.');
        if (place !== '' && place === mailbox.folder)
          problems.push('New mails and your sent mails have to be in two folders.');
      }
    }
    const watched = watcher?.kind === 'folderChanged' ? watcher.repoDir : undefined;
    if (folder !== undefined) {
      reads.push(
        `New and changed files in the folder ${folder}, to see what you made yourself.`,
      );
      if (!isFullPath(folder))
        problems.push(
          `The folder ${folder} is not there. Choose the folder with your results again.`,
        );
      else if (
        watched !== undefined &&
        (isInside(folder, watched) || isInside(watched, folder))
      )
        problems.push(
          'The folder with your results and the folder with new files have to be apart. Otherwise your results would look like new work.',
        );
    }
    if (table !== undefined) {
      reads.push(`New rows in the table ${table}, to see what you added yourself.`);
      if (!isFullPath(table) || !/\.(?:csv|tsv)$/i.test(table))
        problems.push('Choose a table that is a .csv or .tsv file.');
      else if (
        watched !== undefined &&
        isInside(table.slice(0, table.lastIndexOf('/')), watched)
      )
        problems.push(
          'The table is in the folder with new files. Otherwise every row of yours would look like new work. Choose a table elsewhere.',
        );
    }
    return { reads, problems };
  }

  private inputProblems(plan: AlongsidePlan, workflow: Workflow): string[] {
    const problems = plan.watcher === undefined ? [] : validateWatcher(plan.watcher);
    const known = (workflow.inputs ?? []).some(({ name }) => name === plan.paste);
    if (plan.paste !== undefined && !known)
      problems.push('Choose the input that a pasted text goes into.');
    if (plan.paste === undefined && plan.watcher === undefined)
      problems.push(
        'Choose where new things come from, or the input for the texts that you paste.',
      );
    return problems;
  }

  private sample(plan: AlongsidePlan, workflow: Workflow): Record<string, string> {
    const brought =
      plan.watcher === undefined ? {} : automationTriggerInputs(workflow, plan.watcher);
    return {
      ...plan.inputs,
      ...Object.fromEntries(
        Object.entries(brought).map(([name, value]) => [name, value ?? 'sample']),
      ),
      ...(plan.paste !== undefined && { [plan.paste]: 'sample' }),
    };
  }

  /** Another way in which this workflow already works by itself. */
  private repeats(workflowId: string): string | undefined {
    const all = [...this.host.watchers(), ...this.host.schedules()];
    return all.find((one) => one.enabled && one.workflowId === workflowId)?.name;
  }

  begin(given: AlongsidePlan, fingerprint: string, keep: boolean): Glance {
    const terms = this.terms(given);
    if (terms.fingerprint !== fingerprint) throw new Error(CHANGED);
    if (terms.problems.length > 0) throw new Error(terms.problems.join('\n'));
    const { plan } = terms;
    const workflow = this.host.workflow(plan.workflowId)?.definition;
    if (workflow === undefined) throw new Error(CHANGED);
    const all = [workflow, ...this.host.below(workflow)];
    const profiles = this.host.profiles();
    const held = new Map(all.map((one) => [one, shownSteps(one, profiles)]));
    const acts = actsOf(all, (node, one) =>
      ['sends', 'changes', 'app'].includes(held.get(one)?.get(node.id) ?? ''),
    );
    const now = new Date().toISOString();
    const until = new Date(Date.now() + plan.days * DAY).toISOString();
    const digest = this.digest(workflow);
    const before = this.all.find(({ seen }) => seen.workflowId === workflow.id);
    if (before !== undefined && keep) {
      const { seen } = before;
      if (seen.digest !== digest) seen.version += 1;
      Object.assign(seen, {
        plan,
        digest,
        acts,
        until,
        stage: 'running',
        attempts: 0,
        costUsd: 0,
        unknownCost: 0,
      });
      delete seen.endedAt;
      delete seen.endedWhy;
      delete seen.trouble;
      delete seen.turnedOn;
      delete before.toldStage;
      before.opens = opened(plan, workflow);
      // One that is being prepared belongs to the workflow of before.
      for (const item of before.items)
        if (item.state === 'waiting') item.version = seen.version;
      this.changed();
      return this.glance(before);
    }
    if (before !== undefined) this.discard(before.seen.id);
    const one: Stored = {
      seen: {
        id: id('alongside'),
        workflowId: workflow.id,
        plan,
        digest,
        version: 1,
        acts,
        stage: 'running',
        startedAt: now,
        until,
        attempts: 0,
        costUsd: 0,
        unknownCost: 0,
        lookedAt: now,
      },
      items: [],
      answers: {},
      opens: opened(plan, workflow),
    };
    this.all.unshift(one);
    this.changed();
    if (this.demo) void this.show(one, workflow);
    return this.glance(one);
  }

  // -- What comes --------------------------------------------------------------------

  /** Something new for this workflow, as a look would find it. */
  arrive(
    workflowId: string,
    news: { name: string; from?: string; text?: string; inputs?: Record<string, string> },
  ): void {
    const one = this.all.find(({ seen }) => seen.workflowId === workflowId);
    const workflow = this.host.workflow(workflowId)?.definition;
    if (one === undefined || workflow === undefined) throw new Error(GONE);
    this.look();
    const { seen, items } = one;
    if (!['running', 'changed'].includes(seen.stage)) return;
    // A real look leaves it where it is, and finds it after the next yes.
    const more = opened(seen.plan, workflow).some(
      (it) => one.opens?.includes(it) !== true,
    );
    if (seen.stage === 'changed' && more) return;
    if (items.length >= MAX_ITEMS) return;
    const { watcher } = seen.plan;
    const brought =
      watcher === undefined ? {} : automationTriggerInputs(workflow, watcher);
    const texts: Record<string, string> = {
      fileNames: news.name,
      filePath: `${watcher?.repoDir ?? ''}/${news.name}`,
      filePaths: `${watcher?.repoDir ?? ''}/${news.name}`,
      mailFrom: news.from ?? '',
      mailSubject: news.name,
      mailText: news.text ?? '',
      mailFiles: '',
      mailId: 'sample-mail',
      mailThread: 'sample-thread',
      entryTitle: news.name,
      entryUrl: 'https://news.example.com/sample',
      entryText: news.text ?? '',
      entries: news.name,
      entryList: JSON.stringify([{ title: news.name }]),
      ...news.inputs,
    };
    items.push({
      ...this.item(seen, news.name, news.from),
      inputs: {
        ...seen.plan.inputs,
        ...Object.fromEntries(
          Object.entries(brought).map(([name, value]) => [
            name,
            value ?? texts[name] ?? '',
          ]),
        ),
      },
    });
    this.changed();
  }

  private item(seen: Observation, name: string, from?: string): AlongsideItem {
    return {
      id: id('item'),
      at: new Date().toISOString(),
      name,
      ...(from !== undefined && { from }),
      inputs: {},
      version: seen.version,
      state: 'waiting',
      tries: 0,
    };
  }

  /** What the person did for an item, as a look would find it. */
  found(
    itemId: string,
    deed: Pick<Deed, 'kind' | 'what' | 'text'> & Partial<Deed>,
  ): void {
    for (const { items } of this.all)
      for (const item of items.filter((one) => one.id === itemId)) {
        const whole: Deed = { id: id('deed'), at: new Date().toISOString(), ...deed };
        if (item.did === undefined)
          item.did = { how: 'found', deeds: [whole], at: whole.at };
        else if (item.did.how === 'found') item.did.deeds.push(whole);
      }
    this.host.persist();
  }

  /** The preview shows one item that is the same and one that is not. */
  private async show(one: Stored, workflow: Workflow): Promise<void> {
    const news = NEWS[one.seen.plan.watcher?.kind ?? 'pageChanged'] ?? [];
    for (const item of news) {
      await pause(400);
      if (!this.all.includes(one) || one.seen.stage !== 'running') return;
      this.arrive(workflow.id, item);
    }
    for (const [at, item] of one.items.slice(0, 2).entries()) {
      while (['waiting', 'working'].includes(item.state)) {
        await pause(200);
        if (!this.all.includes(one) || one.seen.stage !== 'running') return;
      }
      const act = item.suggestion?.acts.find(({ kind }) =>
        sees(one.seen.plan.compare, kind),
      );
      if (act === undefined || item.did !== undefined) continue;
      this.found(item.id, {
        kind: act.kind === 'row' ? 'row' : act.kind === 'mail' ? 'mail' : 'file',
        what: act.kind === 'mail' ? `You sent “Re: ${item.name}”` : 'You saved a file',
        text: at === 0 ? act.text : `${act.text}\n\nSee you soon, Ada`,
        ...(act.place !== undefined && { place: act.place }),
      });
    }
  }

  // -- Its stages --------------------------------------------------------------------

  /** What a look finds out about time, limits and a changed workflow. */
  private look(): void {
    const now = Date.now();
    for (const one of this.all) {
      const { seen } = one;
      if (isOpen(seen.stage)) {
        const real = this.repeats(seen.workflowId);
        if (real !== undefined) {
          this.halt(one);
          seen.endedWhy = `The workflow now starts by itself with “${real}”, so there is nothing to compare any more.`;
          continue;
        }
        const workflow = this.host.workflow(seen.workflowId)?.definition;
        const same = workflow !== undefined && this.digest(workflow) === seen.digest;
        if (seen.stage === 'running' && !same) seen.stage = 'changed';
        else if (seen.stage === 'changed' && same) seen.stage = 'running';
        this.tick(one, now);
        seen.lookedAt = new Date(now).toISOString();
        if (!seesNothing(seen.plan.compare)) seen.comparedAt = seen.lookedAt;
        this.tick(one, now);
      }
      this.say(one);
    }
  }

  private usedUp({ plan, attempts, costUsd }: Observation): boolean {
    return attempts >= plan.maxAttempts || (plan.maxUsd ?? Infinity) <= costUsd;
  }

  private tick(one: Stored, now: number): void {
    const { seen } = one;
    if (seen.stage === 'running' && this.usedUp(seen)) seen.stage = 'limit';
    if (
      now >= Date.parse(seen.until) &&
      isOpen(seen.stage) &&
      seen.stage !== 'comparing'
    ) {
      // Nobody asked for the workflow as it is now.
      if (seen.stage !== 'running')
        one.items = one.items.filter(({ state }) => state !== 'waiting');
      seen.stage = 'comparing';
    }
    // Nobody is asked after the end, so what still waits ends too.
    if (seen.stage === 'comparing')
      for (const item of one.items.filter(({ state }) => state === 'waiting'))
        Object.assign(item, { state: 'failed', problem: TOO_LATE });
    const over = one.items.every(
      (item) => !['preparing', 'waiting'].includes(judge(item, seen, now).verdict),
    );
    if (seen.stage === 'comparing' && over) {
      seen.stage = 'done';
      seen.endedAt = new Date(now).toISOString();
    }
  }

  private say(one: Stored): void {
    const { seen } = one;
    const { tell } = seen.plan;
    const lines: Partial<Record<Observation['stage'], string>> = {
      done: 'The comparison is ready.',
      limit: 'The limit that you set is used up, so no more suggestions are prepared.',
      changed: 'The workflow is another one now. Say whether it goes on.',
    };
    const isNew = one.toldStage !== seen.stage;
    const since = Date.parse(seen.toldAt ?? seen.startedAt);
    const daily =
      tell === 'daily' &&
      Date.now() - since >= DAY &&
      ['running', 'comparing'].includes(seen.stage);
    const line =
      (isNew ? lines[seen.stage] : undefined) ??
      (daily ? 'It still works alongside you.' : undefined);
    if (tell === 'never' || line === undefined) return;
    const { workflowName, counts } = this.glance(one);
    if (!isNew && counts.items === 0) return;
    one.toldStage = seen.stage;
    seen.toldAt = new Date().toISOString();
    const parts = [
      [counts.same, 'the same'],
      [counts.different, 'different'],
      [counts.omission, 'missed'],
      [counts.falseAlarm, 'where you did nothing'],
      [
        counts.items -
          counts.same -
          counts.different -
          counts.omission -
          counts.falseAlarm,
        'not compared',
      ],
    ]
      .filter(([count]) => Number(count) > 0)
      .map(([count, what]) => `${String(count)} ${String(what)}`)
      .join(', ');
    const sentence =
      counts.items === 0
        ? 'Nothing new came.'
        : `${String(counts.items)} ${counts.items === 1 ? 'item' : 'items'}: ${parts}.`;
    this.host.tell(`Alongside you: ${workflowName}`, `${line} ${sentence}`);
  }

  private dropUnfinished(one: Stored): void {
    for (const { runId } of one.items) if (runId !== undefined) this.host.remove(runId);
    one.items = one.items.filter(({ state }) => state === 'ready' || state === 'failed');
  }

  private halt(one: Stored): void {
    if (isOpen(one.seen.stage)) {
      one.seen.stage = 'stopped';
      one.seen.endedAt = new Date().toISOString();
      delete one.seen.trouble;
    }
    this.dropUnfinished(one);
  }

  private changed(): void {
    this.host.persist();
    void this.work();
  }

  // -- Suggestions -------------------------------------------------------------------

  /** One after another, as rehearsals. */
  private async work(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      await pause(0);
      for (;;) {
        this.look();
        const next = this.all
          .filter(({ seen }) => seen.stage === 'running')
          .flatMap((one) =>
            one.items
              .filter(({ state }) => state === 'waiting')
              .map((item) => ({ one, item })),
          )[0];
        if (next === undefined) break;
        await this.suggest(next.one, next.item);
        this.host.persist();
      }
    } finally {
      this.busy = false;
    }
  }

  private async suggest(one: Stored, item: AlongsideItem): Promise<void> {
    const { seen } = one;
    const workflow = this.host.workflow(seen.workflowId)?.definition;
    if (workflow === undefined) return;
    item.state = 'working';
    item.tries += 1;
    try {
      const mark = { observationId: seen.id, itemId: item.id };
      const runId = this.host.start(workflow, item.inputs, mark);
      item.runId = runId;
      let run = this.host.run(runId);
      while (run?.status === 'running') {
        await pause(10);
        run = this.host.run(runId);
      }
      if (run === undefined || !this.all.includes(one)) return;
      const rows = this.host.rows(runId);
      const spend = reportedSpend(workflow, rows);
      seen.attempts += countAgentAttempts(workflow, rows);
      seen.costUsd += spend.reportedUsd;
      seen.unknownCost += spend.unknownAttempts;
      if (run.status === 'paused')
        throw new Error(
          'It stopped to ask you something, so there is no suggestion. The questions of an AI step can be turned off in the step.',
        );
      const { answers, outcome } = this.host.look(run);
      if ((outcome.problem ?? '') !== '') throw new Error(outcome.problem);
      item.suggestion = this.suggestion(workflow, run, outcome, seen.acts);
      item.state = 'ready';
      one.answers[item.id] = answers;
      const { language } = run.execution ?? {};
      if (language !== undefined) (one.languages ??= {})[item.id] = language;
      this.host.remove(runId);
    } catch (error) {
      item.state = 'failed';
      item.problem = errorMessage(error);
      if (item.runId !== undefined) this.host.remove(item.runId);
    }
    delete item.runId;
  }

  private suggestion(
    workflow: Workflow,
    run: StoredRun,
    outcome: Outcome,
    kinds: ActKind[],
  ): Suggestion {
    const known: Suggested[] = [];
    const told: Suggested[] = [];
    const acts: Suggested[] = [];
    // A message to the person is only the news about what the workflow does,
    // unless it does nothing else.
    const onlyTells = kinds.length === 1 && kinds[0] === 'message';
    const untested = [...(outcome.untested ?? [])];
    const add = (flow: Workflow, at: StoredRun, all: Act[]): void => {
      for (const act of all) {
        const node = flow.nodes.find((one) => one.id === act.nodeId);
        if (node === undefined) continue;
        if (node.type === 'workflow') {
          for (const child of this.host.runsOf(at, node.id)) {
            const below = this.host.below(workflow);
            const own = below.find((one) => one.id === child.workflowId);
            if (own === undefined) continue;
            const { outcome: inner } = this.host.look(child);
            untested.push(...(inner.untested ?? []));
            add(own, child, inner.actions);
          }
          continue;
        }
        const kind = kindOf(node);
        const one: Suggested = { kind, ...act };
        if (kind !== 'file' && kind !== 'row') {
          (tellsThePerson(node) && !onlyTells ? told : acts).push(one);
          continue;
        }
        const { path, rows } = this.host.place(at, node, act.text);
        one.place = path;
        if (kind === 'file' && node.config.file?.action === 'add') one.adds = true;
        if (rows === undefined) {
          acts.push(one);
          continue;
        }
        for (const [lines, into] of [
          [rows.add, acts],
          [rows.there, known],
        ] as const)
          if (lines.length > 0)
            into.push({
              ...one,
              what: `Add ${String(lines.length)} ${lines.length === 1 ? 'row' : 'rows'} to ${path}`,
              text: [rows.head, ...lines].join('\n'),
              example: act,
            });
      }
    };
    add(workflow, run, outcome.actions);
    if (
      acts.length === 0 &&
      kinds.length === 1 &&
      kinds[0] === 'result' &&
      outcome.text.trim() !== ''
    )
      acts.push({
        kind: 'result',
        nodeId: '',
        step: '',
        what: 'Result',
        text: outcome.text,
      });
    return {
      acts,
      ...(told.length > 0 && { told }),
      ...(known.length > 0 && { known }),
      text: outcome.text,
      ...(untested.length > 0 && { untested }),
      at: new Date().toISOString(),
    };
  }

  // -- For the screens ---------------------------------------------------------------

  list(): Glance[] {
    this.look();
    return this.all.map((one) => {
      const glance = this.glance(one);
      delete glance.observation.loose;
      return glance;
    });
  }

  get(wanted: string): AlongsideView | null {
    this.look();
    const one = this.all.find(({ seen }) => seen.id === wanted);
    if (one === undefined) return null;
    const items = one.items.map((item) => this.view(item, one.seen)).reverse();
    return { ...this.glance(one), items };
  }

  answer(wanted: string, itemId: string, say: Say): ItemView {
    const { seen, items } = this.find(wanted);
    const item = items.find((one) => one.id === itemId);
    if (item === undefined) throw new Error(ITEM_GONE);
    if (item.state !== 'ready' && item.state !== 'failed')
      throw new Error('The suggestion for this item is not there yet.');
    const at = new Date().toISOString();
    const told = (text: string): Deed => ({
      id: id('deed'),
      kind: 'told',
      what: 'What you did',
      text: text.trim(),
      at,
    });
    const may = item.may ?? [];
    delete item.may;
    const leave = (all: Deed[]): void => {
      const not = [...(item.not ?? []), ...all.map((deed) => deed.id)];
      if (not.length > 0) item.not = not;
    };
    if (say.say === 'undo') {
      const found = (item.did?.deeds ?? []).filter(({ kind }) => kind !== 'told');
      delete item.did;
      delete item.not;
      if (may.length + found.length > 0) item.may = [...may, ...found];
    } else if (
      say.say === 'noneOfThese' &&
      item.did !== undefined &&
      item.did.how !== 'said'
    ) {
      const { deeds } = item.did;
      delete item.did;
      leave(deeds);
      // It can still be what they did for another one.
      if (deeds.length > 0) seen.loose = [...(seen.loose ?? []), ...deeds];
      if (may.length > 0) item.may = may;
    } else if (say.say === 'noneOfThese') leave([...may, ...(seen.loose ?? [])]);
    else if (say.say === 'this') {
      const found = [...may, ...(seen.loose ?? [])].find(
        ({ id: one }) => one === say.deed,
      );
      if (found === undefined) {
        if (may.length > 0) item.may = may;
        throw new Error('This is not there any more. Look again.');
      }
      if (seen.loose !== undefined)
        seen.loose = seen.loose.filter(({ id: one }) => one !== found.id);
      for (const other of items)
        if (other.may !== undefined) {
          other.may = other.may.filter(({ id: one }) => one !== found.id);
          if (other.may.length === 0) delete other.may;
        }
      item.did = { how: 'chosen', deeds: [found], at };
    } else {
      if (say.say === 'different' && say.text.length > MAX_TEXT) {
        if (may.length > 0) item.may = may;
        throw new Error(TOO_LONG);
      }
      leave(may);
      item.did =
        say.say === 'same'
          ? { how: 'said', same: true, deeds: item.did?.deeds ?? [], at }
          : {
              how: 'said',
              deeds: say.say === 'nothing' ? [] : [told(say.text)],
              at,
            };
    }
    this.host.persist();
    return this.view(item, seen);
  }

  keep(wanted: string, itemId: string): Example {
    const { seen, items, answers, languages } = this.find(wanted);
    const item = items.find((one) => one.id === itemId);
    if (item === undefined) throw new Error(ITEM_GONE);
    const { verdict } = this.view(item, seen);
    if (!['same', 'different', 'omission', 'falseAlarm'].includes(verdict))
      throw new Error('Say first what you did with this item.');
    const workflow = this.host.workflow(seen.workflowId)?.definition;
    if (workflow !== undefined && nestedSteps(workflow).length > 0)
      throw new Error(
        'A step of this workflow runs another workflow, and a test cannot look into that one. Keep examples in the other workflow.',
      );
    const before = this.host.example(item.exampleId ?? '');
    if (before !== undefined) return before;
    const example = this.host.saveExample({
      id: '',
      workflowId: seen.workflowId,
      name: Array.from(item.name).slice(0, 80).join(''),
      inputs: { ...item.inputs },
      at: item.at,
      zone: -new Date(item.at).getTimezoneOffset(),
      language: languages?.[item.id] ?? currentLanguage().language,
      answers: structuredClone(answers[item.id] ?? []),
      expected: expected(item),
      enabled: true,
      note: `What you did yourself on ${localDay(Date.parse(item.at))}, while Orchevia worked alongside you.`,
    });
    item.exampleId = example.id;
    this.host.persist();
    return example;
  }

  paste(wanted: string, given: string): Glance {
    const text = given.trim();
    if (text === '') throw new Error('Paste a text first.');
    if (text.length > MAX_TEXT) throw new Error(TOO_LONG);
    const one = this.find(wanted);
    this.look();
    const { paste, inputs } = one.seen.plan;
    if (paste === undefined) throw new Error('This comparison takes no pasted texts.');
    if (one.seen.stage !== 'running') throw new Error('It takes no new texts now.');
    if (one.items.length >= MAX_ITEMS)
      throw new Error('This comparison has as many items as it can hold.');
    const first =
      text
        .split('\n')
        .map((line) => line.trim())
        .find(Boolean) ?? '';
    const kind = kindOfInput(paste);
    one.items.push({
      ...this.item(one.seen, Array.from(first).slice(0, 80).join('')),
      inputs: {
        ...inputs,
        [paste]: text,
        ...(kind !== undefined && { watcherKind: capital(kind) }),
      },
    });
    this.changed();
    return this.glance(one);
  }

  stop(wanted: string): Glance {
    const one = this.find(wanted);
    this.halt(one);
    this.host.persist();
    return this.glance(one);
  }

  discard(wanted: string): boolean {
    const one = this.all.find(({ seen }) => seen.id === wanted);
    if (one === undefined) return false;
    this.dropUnfinished(one);
    this.all = this.all.filter((other) => other !== one);
    this.host.persist();
    return true;
  }

  forget(workflowId: string): void {
    const one = this.all.find(({ seen }) => seen.workflowId === workflowId);
    if (one !== undefined) this.discard(one.seen.id);
  }

  async handOver(wanted: string, watcherId: string, work: boolean): Promise<Glance> {
    const one = this.find(wanted);
    const watcher = this.host.watchers().find(({ id: w }) => w === watcherId);
    if (watcher?.workflowId !== one.seen.workflowId)
      throw new Error('This automation belongs to another workflow.');
    if (work && !countsAsNew(one.seen.plan.watcher, watcher))
      throw new Error(
        'This automation looks at another place, so it starts with what comes from now on.',
      );
    const looked = watcher.lastCheckedAt ?? '';
    if (work && (watcher.enabled || looked > one.seen.startedAt)) throw new Error(LOOKED);
    if (!watcher.enabled) {
      const { startWithNewest, ...rest } = watcher;
      // What came meanwhile is done or on its way, so the newest of it is too.
      const before = one.seen.plan.watcher;
      const same = before !== undefined && samePlace(before, watcher);
      const newest = one.items.length === 0 || !same;
      await this.host.turnOn({
        ...rest,
        ...(newest && startWithNewest !== undefined && { startWithNewest }),
        enabled: true,
      });
    }
    this.halt(one);
    one.seen.turnedOn = watcher.id;
    delete one.seen.endedWhy;
    this.host.persist();
    return this.glance(one);
  }
}

/** The comparison that a yes is about. Each yes gives it another end. */
const markOf = (seen: Observation | undefined): unknown =>
  seen === undefined ? null : [seen.id, seen.version, seen.until, isOpen(seen.stage)];

function asked(step: string, profile: AgentProfile): Asked {
  const { connection } = profile;
  const companies: Partial<Record<AgentProfile['adapter'], string>> = {
    claude: 'Anthropic',
    codex: 'OpenAI',
  };
  return {
    step,
    profile: profile.name,
    service: profileProviderName(profile),
    place:
      connection === undefined
        ? (companies[profile.adapter] ?? '')
        : (connectionHost(connection) ?? ''),
    here: connection !== undefined && staysHere(connection) && !isElsewhere(connection),
  };
}

/** What the steps of these workflows can do outside. */
function actsOf(
  workflows: Workflow[],
  held: (node: WorkflowNode, workflow: Workflow) => boolean,
): ActKind[] {
  const kinds = new Set<ActKind>();
  let tells = false;
  for (const workflow of workflows)
    for (const node of workflow.nodes)
      if (tellsThePerson(node)) tells = true;
      else if (held(node, workflow)) kinds.add(kindOf(node));
  return kinds.size > 0 ? [...kinds] : [tells ? 'message' : 'result'];
}
