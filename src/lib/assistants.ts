/**
 * Ready-made assistants for a small business. The kinds and their jobs are in
 * `assistants.json`, which `crates/core/src/assistants.rs` reads too. That is
 * also where it is decided what a run of a job gets.
 */
import catalog from './assistants.json';
import type { Check } from './checks';
import { COLUMNS, plainName } from './column-names';
import type { WorkflowTemplate } from './generation';
import type { Shape } from './pick';
import type { ValueStyle } from './values';
import type { Workflow } from './workflow';
import type { IconName } from '../components/Icon';

export interface BusinessFact {
  id: string;
  label: string;
  hint: string;
}

export interface AssistantJob {
  id: string;
  template: string;
  name: string;
  about: string;
  /** Chosen before the person chooses. */
  on: boolean;
  /** What the inputs of its workflow get: `about`, `files` or a fact. */
  knows: Readonly<Record<string, string>>;
  /** The table that another job writes and this one reads. */
  feeds?: { input: string; job: string; file: string };
  /** Words that name this job in a task, in five languages. */
  words: string;
}

export interface AssistantKind {
  id: string;
  name: string;
  icon: IconName;
  about: string;
  /** The kinds of work of `work-profiles.json` that it is offered for. */
  work: readonly string[];
  never: readonly string[];
  /** The facts that this kind asks for. */
  asks: readonly string[];
  checks: readonly Check[];
  limits: string;
  jobs: readonly AssistantJob[];
}

export const ASSISTANTS = catalog.assistants as unknown as readonly AssistantKind[];
export const FACTS: readonly BusinessFact[] = catalog.facts;
export const TASK_WORKFLOW = catalog.task as unknown as Workflow;
/** The job of a task that is done once. */
export const TASK_JOB = 'task';

export const assistantKind = (id: string): AssistantKind | undefined =>
  ASSISTANTS.find((kind) => kind.id === id);

/** Somebody who does a bit of everything. */
export const OWN_BUSINESS: readonly string[] = ['founder', 'localBusiness'];

/** Those that are made for the work that a person chose in the setup. */
export const fittingAssistants = (work: readonly string[]): AssistantKind[] =>
  ASSISTANTS.filter((kind) => kind.work.some((id) => work.includes(id)));

/**
 * Those to show first (v1.2.1), or `null` for all of them: nobody said what the
 * work is, it is a business of one's own, or it is something else.
 */
export function assistantsFor(work: readonly string[]): AssistantKind[] | null {
  const open = work.length === 0 || work.includes('other');
  return open || work.some((id) => OWN_BUSINESS.includes(id))
    ? null
    : fittingAssistants(work);
}

/** Whether it is made for a kind of work that says more than a business of one's own. */
export const madeFor = (kind: AssistantKind, work: readonly string[]): boolean =>
  kind.work.some((id) => work.includes(id) && !OWN_BUSINESS.includes(id));

/** What all assistants know about the business. */
export interface Business {
  about: string;
  facts: Record<string, string>;
  /** A folder with documents. */
  folder: string;
}

export const NO_BUSINESS: Business = { about: '', facts: {}, folder: '' };

/** The text that a job gets. Mirrors `told` in `assistants.rs`. */
export function knowledgeText(business: Business, extra: string): string {
  const facts = FACTS.flatMap(({ id, label }) => {
    const text = business.facts[id];
    return text === undefined || text === '' ? [] : [`${label}: ${text}`];
  });
  return [business.about.trim(), facts.join('\n'), extra.trim()]
    .filter((part) => part !== '')
    .join('\n\n');
}

export type JobState = 'needsYou' | 'repeats' | 'besideYou' | 'paused' | 'notStarted';

export interface JobColumn {
  name: string;
  /** What the job calls it. */
  label: string;
  /** The column that is chosen. Empty: the table has none for it. */
  column: string;
  optional: boolean;
  shape: Shape;
}

/** A table that a job reads. */
export interface JobTable extends Required<ValueStyle> {
  input: string;
  label: string;
  /** The file. Empty: the person has not chosen one. */
  path: string;
  columns: JobColumn[];
  /** Another job writes a table that fits, and it is there. */
  feed?: string;
}

export interface JobView {
  job: string;
  workflowId: string;
  name: string;
  state: JobState;
  /** The name of what starts it, on or off. */
  automation?: string;
  next?: string;
  asksAi: boolean;
  /** The person took an input away that gets what the assistant knows. */
  knowsLess: boolean;
  tables: JobTable[];
}

export interface AssistantWaiting {
  /** A run asks something, entries of a table are not clear, or suggestions
   * wait for what the person did. `id` is the run, the table or the comparison. */
  kind: 'run' | 'records' | 'alongside';
  id: string;
  workflowId: string;
  name: string;
  count: number;
}

export interface AssistantRun {
  runId: string;
  workflowId: string;
  name: string;
  status: 'pending' | 'running' | 'paused' | 'succeeded' | 'failed' | 'cancelled';
  at: string;
}

export interface AssistantView {
  id: string;
  /** What only this one knows. */
  extra: string;
  /** The AI for its jobs. */
  profile: string;
  /** “Pause all jobs” turned something off that is still off. */
  paused: boolean;
  jobs: JobView[];
  waiting: AssistantWaiting[];
  runs: AssistantRun[];
}

/** Everything on the page. */
export interface Assistants {
  business: Business;
  list: AssistantView[];
}

/** What the person chose when they set one up. */
export interface AssistantSetUp {
  id: string;
  jobs: string[];
  business: Business;
  extra: string;
  profile: string;
}

export interface AssistantChanged {
  assistant: AssistantView;
  notes: string[];
}

/** A column of a table that the person showed. */
export interface SeenColumn extends Required<ValueStyle> {
  name: string;
  /** The first values in it. */
  first: string[];
}

export interface ChosenTable extends Required<ValueStyle> {
  workflowId: string;
  input: string;
  path: string;
  /** The column for each value, by the name of the value. */
  columns: Record<string, string>;
}

export const JOB_STATES: Record<JobState, string> = {
  needsYou: 'Needs you',
  repeats: 'Repeats by itself',
  besideYou: 'Works beside you',
  paused: 'Paused',
  notStarted: 'Not started',
};

// -- Columns ---------------------------------------------------------------------

/** Columns whose names say what they are, in five languages. The person looks
 * at them and decides. */
export function suggestedColumns(
  wanted: readonly JobColumn[],
  seen: readonly SeenColumn[],
): Record<string, string> {
  const free = new Set(seen.map((column) => column.name));
  const found: Record<string, string> = {};
  const take = (value: JobColumn, name: string | undefined): void => {
    if (name === undefined || value.name in found) return;
    free.delete(name);
    found[value.name] = name;
  };
  // What was chosen before stays, then the same name, then the words for it.
  for (const value of wanted) if (free.has(value.column)) take(value, value.column);
  for (const value of wanted)
    take(
      value,
      [...free].find((name) => plainName(name) === plainName(value.label)),
    );
  for (const value of wanted) {
    const words = COLUMNS.get(value.label) ?? [];
    const at = words.findIndex((word) =>
      [...free].some((name) => plainName(name) === word),
    );
    take(
      value,
      [...free].find((name) => plainName(name) === words[at]),
    );
  }
  return found;
}

/** What the chosen columns show about amounts and dates, when they agree. */
export function styleOf(columns: readonly SeenColumn[]): Required<ValueStyle> {
  const one = <T extends string>(all: readonly T[], none: T): T => {
    const said = new Set(all.filter((value) => value !== none));
    return said.size === 1 ? ([...said][0] ?? none) : none;
  };
  return {
    decimals: one(
      columns.map((column) => column.decimals),
      'unknown',
    ),
    dates: one(
      columns.map((column) => column.dates),
      'unknown',
    ),
  };
}

// -- A task ----------------------------------------------------------------------

const words = (text: string): Set<string> =>
  new Set(text.toLowerCase().match(/[\p{L}\p{N}-]+/gu) ?? []);

/** The job of this assistant that a task is about, when two of its words at
 * least say so. */
export function jobForTask(kind: AssistantKind, task: string): AssistantJob | null {
  const said = words(task);
  const fits = kind.jobs
    .map((job) => {
      const known = new Set([...words(job.words), ...words(job.name)]);
      const fit = [...said].filter((word) => word.length > 3 && known.has(word));
      return { job, fit: fit.length };
    })
    .sort((a, b) => b.fit - a.fit);
  const [best, next] = fits;
  if (best === undefined || best.fit < 2 || best.fit === next?.fit) return null;
  return best.job;
}

// -- What a job is about -----------------------------------------------------------

/** Where the work of a job comes from, by its template. */
export type JobSource = 'mail' | 'folder' | 'table' | 'person';

export function jobSource(template: WorkflowTemplate): JobSource {
  const { start, workflow } = template;
  if (start?.by === 'event' && start.kind === 'newMail') return 'mail';
  if (start?.by === 'event' && start.kind === 'folderChanged') return 'folder';
  const reads = workflow.nodes.some(
    ({ id, config }) =>
      config.file?.action === 'read' &&
      workflow.nodes.some(
        ({ config: { data } }) =>
          data?.source.trim() === `{{node.${id}.output}}` &&
          data.changes.some(({ op }) => op === 'pick'),
      ),
  );
  return reads ? 'table' : 'person';
}

export const SOURCE_WORDS: Record<JobSource, string> = {
  mail: 'Reads the mails that arrive in your mailbox.',
  folder: 'Reads the files that arrive in a folder.',
  table: 'Reads a table that you choose, such as an export from your program.',
  person: 'You give it the text or the file each time.',
};

export const templateAsksAi = (template: WorkflowTemplate): boolean =>
  template.workflow.nodes.some((node) => node.type === 'agent');
