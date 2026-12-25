/**
 * The assistants of the browser preview. Twin of
 * `crates/core/src/assistants.rs`: the same words and the same decisions.
 * Nothing here reads a file, so a table is a made-up one.
 */
import type { Glance } from './alongside';
import {
  FACTS,
  NO_BUSINESS,
  TASK_JOB,
  TASK_WORKFLOW,
  assistantKind,
  ASSISTANTS,
  knowledgeText,
  type AssistantChanged,
  type AssistantJob,
  type AssistantKind,
  type AssistantRun,
  type AssistantSetUp,
  type AssistantView,
  type AssistantWaiting,
  type Assistants,
  type Business,
  type ChosenTable,
  type JobState,
  type JobTable,
  type SeenColumn,
} from './assistants';
import { cellSign, cellsOf, columnNames, hasContent } from './data-change';
import { errorMessage } from './errors';
import type { Example } from './examples';
import { plainPath, type Picks } from './pick';
import { pickedNameProblem } from './picked-names';
import { shown } from './language';
import { csvLine } from './table-file';
import type { WorkflowTemplate } from './generation';
import { dayOrderOf, decimalsOf } from './values';
import type { Schedule, Watcher } from './scheduler';
import {
  exactPathInput,
  listOfFiles,
  type StoredRun,
  type StoredWorkflow,
  type Workflow,
  type WorkflowNode,
} from './workflow';
import { inYourWords } from './your-words';

const MAX_TEXT = 20_000;
const MAX_FACT = 2_000;
const MAX_FILES = 20;
const SHOWN_RUNS = 8;
/** Files that a check of facts reads. */
const TEXTS = /\.(txt|md|csv|tsv|json|html?|eml)$/i;

/** A made-up table for the preview, as somebody could export it. */
const TABLE =
  'Number;Name;E-mail;Total;Due date;Paid;Date;Stock;Minimum\nR-1;Ada Lind;ada@example.test;1.250,50;13/11/2026;;04/12/2026;3;10\nR-2;Tom Becker;tom@example.test;86,40;03/12/2026;yes;11/12/2026;24;12\n';

interface Own {
  extra: string;
  profile: string;
  paused: string[];
}
interface Link {
  assistant: string;
  job: string;
  workflowId: string;
}
export interface MockAssistantsData {
  business: Business;
  own: [string, Own][];
  links: Link[];
}

/** What the preview gives it. */
export interface AssistantsHost {
  workflow: (id: string) => StoredWorkflow | undefined;
  save: (workflow: Workflow) => Promise<unknown>;
  remove: (id: string) => Promise<unknown>;
  /** Says why, when an open run still needs the workflow. */
  mayRemove: (id: string) => void;
  template: (id: string) => WorkflowTemplate;
  instantiate: (template: WorkflowTemplate, roles: Record<string, string>) => Workflow;
  addSamples: (workflowId: string, templateId: string) => Promise<number>;
  examples: (workflowId: string) => Example[];
  saveExample: (example: Example) => void;
  hasProfile: (id: string) => boolean;
  runs: (workflowId: string) => StoredRun[];
  schedules: () => Schedule[];
  watchers: () => Watcher[];
  saveSchedule: (schedule: Schedule) => Promise<unknown>;
  saveWatcher: (watcher: Watcher) => Promise<unknown>;
  alongside: () => Glance[];
  stopAlongside: (id: string) => unknown;
  /** Entries that wait, by their table. */
  unclear: (workflowId: string) => [string, number][];
  start: (workflow: Workflow, inputs: Record<string, string>) => string;
  persist: () => void;
}

const asksAi = (workflow: Workflow): boolean =>
  workflow.nodes.some((node) => node.type === 'agent');
const leftOut = (label: string): string => `${label} (not used)`;

const picksOf = (node: WorkflowNode): Picks | undefined => {
  const change = node.config.data?.changes.find((one) => one.op === 'pick');
  return change?.op === 'pick' ? change : undefined;
};

/** The steps that read a table of the person, and those that pick from it. */
function partsOf(
  workflow: Workflow,
): { input: string; file: WorkflowNode; pick: WorkflowNode; picks: Picks }[] {
  return (workflow.inputs ?? []).flatMap(({ name }) => {
    const file = workflow.nodes.find(
      (node) =>
        node.config.file?.action === 'read' &&
        node.config.file.path.trim() === `{{input.${name}}}`,
    );
    const pick = workflow.nodes.find(
      (node) =>
        node.config.data?.source.trim() === `{{node.${file?.id ?? ''}.output}}` &&
        picksOf(node) !== undefined,
    );
    const picks = pick === undefined ? undefined : picksOf(pick);
    return file === undefined || pick === undefined || picks === undefined
      ? []
      : [{ input: name, file, pick, picks }];
  });
}

/** A name with signs of a path needs quotes. */
const columnPath = (name: string): string =>
  /^[^.[\]]+(\.[^.[\]]+)*$/.test(name) ? name : `[${JSON.stringify(name)}]`;

/** The limits on every step whose draft a fact check reads. */
function addChecks(workflow: Workflow, kind: AssistantKind, about: string | null): void {
  const read = workflow.nodes.flatMap((node) =>
    node.config.data?.changes.some((change) => change.op === 'check') === true
      ? [node.config.data.source.trim()]
      : [],
  );
  for (const node of workflow.nodes) {
    if (node.type !== 'agent' || !read.includes(`{{node.${node.id}.output}}`)) continue;
    const own = node.config.checks ?? [];
    const more = kind.checks
      .filter((check) => !own.some((one) => one.says === check.says))
      .map((check) =>
        check.test.kind === 'promise'
          ? {
              ...check,
              test: { ...check.test, confirmedBy: about === null ? [] : [about] },
            }
          : check,
      );
    if (own.length + more.length > 0) node.config.checks = [...own, ...more];
  }
}

function clean(business: Business): Business {
  const short = (text: string, most: number, what: string): string => {
    if (Array.from(text).length > most)
      throw new Error(`${what} is longer than ${String(most)} characters.`);
    return text.trim();
  };
  const facts: Record<string, string> = {};
  for (const { id, label } of FACTS) {
    const text = short(business.facts[id] ?? '', MAX_FACT, `“${label}”`);
    if (text !== '') facts[id] = text;
  }
  return {
    about: short(business.about, MAX_TEXT, '“About your business”'),
    facts,
    folder: business.folder.trim(),
  };
}

function cleanExtra(extra: string): string {
  if (Array.from(extra).length > MAX_TEXT)
    throw new Error(
      `“Only for this assistant” is longer than ${String(MAX_TEXT)} characters.`,
    );
  return extra.trim();
}

export class MockAssistants {
  private business: Business = NO_BUSINESS;
  private own = new Map<string, Own>();
  private links: Link[] = [];

  constructor(private readonly host: AssistantsHost) {}

  data(): MockAssistantsData {
    return { business: this.business, own: [...this.own], links: this.links };
  }
  restore(data: MockAssistantsData): void {
    this.business = data.business;
    this.own = new Map(data.own);
    this.links = data.links;
  }
  /** Nothing is set up, so nothing is kept. */
  isEmpty(): boolean {
    return this.own.size === 0 && this.business === NO_BUSINESS;
  }

  list(): Assistants {
    return structuredClone({
      business: this.business,
      list: ASSISTANTS.filter((kind) => this.own.has(kind.id)).map((kind) =>
        this.view(kind),
      ),
    });
  }

  private kind(id: string): AssistantKind {
    const kind = assistantKind(id);
    if (kind === undefined) throw new Error('There is no such assistant.');
    return kind;
  }
  private jobsOf(id: string): Link[] {
    return this.links.filter(
      (link) =>
        link.assistant === id &&
        (this.host.workflow(link.workflowId) !== undefined ||
          (link.job === TASK_JOB && this.host.runs(link.workflowId).length > 0)),
    );
  }

  /** The values of a run with what the assistant of its workflow knows. */
  filled(workflow: Workflow, inputs: Record<string, string>): Record<string, string> {
    const link = this.links.find((one) => one.workflowId === workflow.id);
    if (link === undefined) return inputs;
    const knows: Readonly<Record<string, string>> =
      link.job === TASK_JOB
        ? { about: 'about', files: 'files' }
        : (assistantKind(link.assistant)?.jobs.find((job) => job.id === link.job)
            ?.knows ?? {});
    const values = { ...inputs };
    for (const [name, what] of Object.entries(knows)) {
      const input = workflow.inputs?.find((one) => one.name === name);
      if (input === undefined) continue;
      const given = (values[name] ?? '').trim();
      if (given !== '' && given !== input.default?.trim()) continue;
      const text =
        what === 'about'
          ? knowledgeText(this.business, this.own.get(link.assistant)?.extra ?? '')
          : what === 'files'
            ? this.business.folder
            : (this.business.facts[what] ?? '');
      if (text !== '') values[name] = text;
    }
    return values;
  }

  private view(kind: AssistantKind): AssistantView {
    const own = this.own.get(kind.id);
    const links = this.jobsOf(kind.id);
    const waiting: AssistantWaiting[] = [];
    const runs: AssistantRun[] = [];
    const jobs: AssistantView['jobs'] = [];
    let paused = false;
    for (const { job, workflowId } of links) {
      const stored = this.host.workflow(workflowId);
      const before = waiting.length;
      const own_runs = this.host
        .runs(workflowId)
        .filter(
          (run) =>
            run.execution?.options.rehearsal !== true &&
            run.execution?.options.dryRun !== true &&
            run.execution?.alongside === undefined,
        );
      const name = stored?.name ?? own_runs[0]?.execution?.file?.name ?? '';
      // What waits for the person is there however many runs came after it.
      for (const run of own_runs)
        if (run.status === 'paused')
          waiting.push({ kind: 'run', id: run.id, workflowId, name, count: 1 });
      for (const run of own_runs.slice(0, SHOWN_RUNS))
        runs.push({
          runId: run.id,
          workflowId,
          name,
          status: run.status,
          at: run.startedAt,
        });
      for (const [place, count] of this.host.unclear(workflowId))
        waiting.push({ kind: 'records', id: place, workflowId, name, count });
      const glance = this.host
        .alongside()
        .find(
          ({ observation }) =>
            observation.workflowId === workflowId &&
            observation.stage !== 'done' &&
            observation.stage !== 'stopped',
        );
      if (glance !== undefined && glance.counts.waiting > 0)
        waiting.push({
          kind: 'alongside',
          id: glance.observation.id,
          workflowId,
          name,
          count: glance.counts.waiting,
        });
      const known = kind.jobs.find((one) => one.id === job);
      // A task is a run and no job of its own.
      if (stored === undefined || known === undefined) continue;
      const starts = [...this.host.schedules(), ...this.host.watchers()].filter(
        (one) => one.workflowId === workflowId,
      );
      const on = starts.find((one) => one.enabled);
      const state: JobState =
        waiting.length > before
          ? 'needsYou'
          : on !== undefined
            ? 'repeats'
            : glance !== undefined
              ? 'besideYou'
              : starts.length === 0
                ? 'notStarted'
                : 'paused';
      paused ||= starts.some((one) => !one.enabled && own?.paused.includes(one.id));
      const next = starts
        .flatMap((one) =>
          one.enabled && 'nextRunAt' in one && typeof one.nextRunAt === 'string'
            ? [one.nextRunAt]
            : [],
        )
        .sort()[0];
      const automation = (on ?? starts[0])?.name;
      jobs.push({
        job,
        workflowId,
        name,
        state,
        ...(automation === undefined ? {} : { automation }),
        ...(next === undefined ? {} : { next }),
        asksAi: asksAi(stored.definition),
        knowsLess: Object.keys(known.knows).some(
          (input) => stored.definition.inputs?.some((one) => one.name === input) !== true,
        ),
        tables: this.tables(known, stored.definition),
      });
    }
    const place = (job: { job: string }): number =>
      kind.jobs.findIndex((one) => one.id === job.job);
    return {
      id: kind.id,
      extra: own?.extra ?? '',
      profile: own?.profile ?? '',
      paused,
      jobs: jobs.sort((a, b) => place(a) - place(b)),
      waiting,
      runs: runs.sort((a, b) => b.at.localeCompare(a.at)).slice(0, SHOWN_RUNS),
    };
  }

  /** What the template calls each value of a table. */
  private labels(job: AssistantJob, input: string): Map<string, string> {
    const { workflow } = this.host.template(job.template);
    const part = partsOf(workflow).find((one) => one.input === input);
    return new Map(
      part?.picks.values.flatMap(({ name, from }) =>
        from.place === 'field' ? [[name, from.path] as const] : [],
      ),
    );
  }

  private tables(job: AssistantJob, workflow: Workflow): JobTable[] {
    return partsOf(workflow).map(({ input, picks }) => {
      const labels = this.labels(job, input);
      const declared = workflow.inputs?.find((one) => one.name === input);
      return {
        input,
        label: declared?.label ?? input,
        path: declared?.default ?? '',
        columns: picks.values.flatMap(({ name, from, optional, shape = 'text' }) => {
          if (from.place !== 'field') return [];
          const label = labels.get(name) ?? name;
          const column = from.path === leftOut(label) ? '' : plainPath(from.path);
          return [{ name, label, column, optional: optional === true, shape }];
        }),
        decimals: picks.decimals ?? 'unknown',
        dates: picks.dates ?? 'unknown',
      };
    });
  }

  private checkProfile(id: string): void {
    if (!this.host.hasProfile(id)) throw new Error('Choose the AI that does these jobs.');
  }

  private workflowFor(kind: AssistantKind, job: AssistantJob, profile: string): Workflow {
    const template = this.host.template(job.template);
    const roles = Object.fromEntries(
      template.workflow.nodes.flatMap(({ config }) =>
        config.agentRole === undefined ? [] : [[config.agentRole, profile]],
      ),
    );
    const workflow = structuredClone(this.host.instantiate(template, roles));
    workflow.name = job.name;
    for (const input of workflow.inputs ?? []) {
      const what = job.knows[input.name];
      if (what === undefined) continue;
      input.default ??= '';
      input.required = false;
      input.description =
        what === 'files'
          ? 'Leave it empty: your assistant fills in the folder with your documents.'
          : 'Leave it empty: your assistant fills in what it knows about your business.';
    }
    const about = Object.entries(job.knows).find(([, what]) => what === 'about');
    addChecks(workflow, kind, about === undefined ? null : `{{input.${about[0]}}}`);
    return workflow;
  }

  async setUp(plan: AssistantSetUp): Promise<AssistantView> {
    const kind = this.kind(plan.id);
    const business = clean(plan.business);
    const extra = cleanExtra(plan.extra);
    const there = this.jobsOf(kind.id);
    const wanted = [...new Set(plan.jobs)]
      .map((id) => {
        const job = kind.jobs.find((one) => one.id === id);
        if (job === undefined) throw new Error('There is no such job.');
        return job;
      })
      .filter((job) => !there.some((link) => link.job === job.id));
    if (there.length === 0 && wanted.length === 0)
      throw new Error('Choose at least one job.');
    const profile = plan.profile.trim();
    const needsAi = wanted.some((job) =>
      asksAi(this.host.template(job.template).workflow),
    );
    if (profile !== '' || needsAi) this.checkProfile(profile);
    const made = wanted.map((job) => ({
      job,
      workflow: inYourWords(this.workflowFor(kind, job, profile)),
    }));
    const own = this.own.get(kind.id) ?? { extra: '', profile: '', paused: [] };
    this.own.set(kind.id, {
      ...own,
      extra,
      // Jobs without an AI ask for none, so none is kept for a later task.
      profile:
        profile !== '' && (plan.jobs.length === 0 || needsAi) ? profile : own.profile,
    });
    this.business = business;
    for (const { job, workflow } of made) {
      await this.host.save(workflow);
      this.links.push({ assistant: kind.id, job: job.id, workflowId: workflow.id });
      // The job is there, also when its examples cannot be added.
      await this.host.addSamples(workflow.id, job.template).catch(() => 0);
    }
    this.host.persist();
    return structuredClone(this.view(kind));
  }

  saveKnowledge(business: Business, id: string | null, extra: string): Assistants {
    const next = clean(business);
    if (id !== null) {
      const text = cleanExtra(extra);
      const own = this.own.get(id);
      if (own === undefined) throw new Error('This assistant was removed.');
      this.own.set(id, { ...own, extra: text });
    }
    this.business = next;
    this.host.persist();
    return this.list();
  }

  look(path: string): SeenColumn[] {
    if (path.trim() === '') throw new Error('Choose your table first.');
    const [head = [], ...rows] = cellsOf(TABLE, cellSign(TABLE)).filter(hasContent);
    const names = columnNames(head);
    const agreed = <T extends string>(all: T[], none: T): T => {
      const said = new Set(all.filter((one) => one !== none));
      return said.size === 1 ? ([...said][0] ?? none) : none;
    };
    return names.map((name, at) => {
      const cells = rows.map((row) => row[at] ?? '');
      return {
        name,
        first: cells.filter((cell) => cell.trim() !== '').slice(0, 3),
        decimals: agreed(cells.map(decimalsOf), 'unknown'),
        dates: agreed(cells.map(dayOrderOf), 'unknown'),
      };
    });
  }

  async chooseTable(chosen: ChosenTable): Promise<Assistants> {
    const gone = 'This job is not there any more. Refresh the page.';
    const stored = this.host.workflow(chosen.workflowId);
    const link = this.links.find((one) => one.workflowId === chosen.workflowId);
    const job = assistantKind(link?.assistant ?? '')?.jobs.find(
      (one) => one.id === link?.job,
    );
    if (stored === undefined || job === undefined) throw new Error(gone);
    const workflow = structuredClone(stored.definition);
    const part = partsOf(workflow).find((one) => one.input === chosen.input);
    if (part === undefined)
      throw new Error(
        'The steps of this workflow were changed. Open it and choose the columns there.',
      );
    const there = new Set(this.look(chosen.path).map((column) => column.name));
    const labels = this.labels(job, part.input);
    const taken = new Set<string>();
    const renamed = new Map<string, string>();
    for (const pick of part.picks.values) {
      if (pick.from.place !== 'field') continue;
      const label = labels.get(pick.name) ?? pick.name;
      const column = (chosen.columns[pick.name] ?? '').trim();
      if (column === '' && pick.optional !== true)
        throw new Error(`Choose the column for “${label}”.`);
      if (column !== '' && !there.has(column))
        throw new Error(`Your table has no column “${column}”. Look at it again.`);
      if (column !== '' && taken.has(column))
        throw new Error(
          `“${column}” is chosen twice. Each column can stand for one thing.`,
        );
      taken.add(column);
      const next = column === '' ? leftOut(label) : column;
      // A later export without this column says so.
      if (column === '') delete pick.expected;
      else pick.expected = true;
      renamed.set(plainPath(pick.from.path), next);
      pick.from.path = columnPath(next);
    }
    delete part.picks.decimals;
    delete part.picks.dates;
    if (chosen.decimals !== 'unknown') part.picks.decimals = chosen.decimals;
    if (chosen.dates !== 'unknown') part.picks.dates = chosen.dates;
    for (const input of workflow.inputs ?? [])
      if (input.name === part.input) input.default = chosen.path.trim();
    await this.host.save(workflow);
    for (const example of this.host.examples(workflow.id)) {
      if (example.invented !== true) continue;
      this.host.saveExample({
        ...example,
        answers: (example.answers ?? []).map((answer) => {
          if (answer.nodeId !== part.file.id) return answer;
          const [head = '', ...rest] = (answer.result.stdout ?? '').split('\n');
          const names = head
            .replace(/\r$/, '')
            .split(',')
            .map((name) => renamed.get(name.trim()) ?? name);
          const stdout = [csvLine(names, ','), ...rest].join('\n');
          return { ...answer, result: { ...answer.result, stdout } };
        }),
      });
    }
    this.host.persist();
    return this.list();
  }

  async pause(id: string, off: boolean): Promise<AssistantChanged> {
    const kind = this.kind(id);
    const own = this.own.get(id);
    if (own === undefined) throw new Error('This assistant was removed.');
    const ours = new Set(this.jobsOf(id).map((link) => link.workflowId));
    const turns = (one: { id: string; workflowId: string; enabled: boolean }): boolean =>
      ours.has(one.workflowId) &&
      one.enabled === off &&
      (off || own.paused.includes(one.id));
    const notes: string[] = [];
    const done: string[] = [];
    const turn = async (
      { id: one, name }: { id: string; name: string },
      save: () => Promise<unknown>,
    ): Promise<void> => {
      try {
        await save();
        done.push(one);
      } catch (error) {
        if (off) throw error;
        notes.push(`“${name}” stays off: ${errorMessage(error)}`);
      }
    };
    for (const schedule of this.host.schedules().filter(turns))
      await turn(schedule, () => this.host.saveSchedule({ ...schedule, enabled: !off }));
    for (const watcher of this.host.watchers().filter(turns))
      await turn(watcher, () => this.host.saveWatcher({ ...watcher, enabled: !off }));
    if (off)
      for (const { observation, workflowName } of this.host.alongside())
        if (
          ours.has(observation.workflowId) &&
          observation.stage !== 'done' &&
          observation.stage !== 'stopped'
        ) {
          this.host.stopAlongside(observation.id);
          notes.push(
            `“${workflowName}” no longer works beside you. Begin it again when you want to.`,
          );
        }
    this.own.set(id, {
      ...own,
      paused: off
        ? [...new Set([...own.paused, ...done])].sort()
        : own.paused.filter((one) => !done.includes(one)),
    });
    this.host.persist();
    return structuredClone({ assistant: this.view(kind), notes });
  }

  async remove(id: string, keepWorkflows: boolean): Promise<Assistants> {
    this.kind(id);
    // Asked for all of them first, so that nothing is half gone.
    if (!keepWorkflows)
      for (const { workflowId, job } of this.jobsOf(id))
        if (job !== TASK_JOB) this.host.mayRemove(workflowId);
    for (const { workflowId, job } of this.jobsOf(id)) {
      const stored = this.host.workflow(workflowId);
      if (!keepWorkflows) {
        // The results of tasks stay in Runs.
        if (job !== TASK_JOB) await this.host.remove(workflowId);
        continue;
      }
      if (stored === undefined) continue;
      const known = this.filled(stored.definition, {});
      if (Object.keys(known).length === 0) continue;
      const workflow = structuredClone(stored.definition);
      for (const input of workflow.inputs ?? []) {
        const value = known[input.name];
        if (value !== undefined) input.default = value;
      }
      await this.host.save(workflow);
    }
    this.links = this.links.filter((link) => link.assistant !== id);
    this.own.delete(id);
    this.host.persist();
    return this.list();
  }

  task(id: string, task: string, files: string[]): { runId: string } {
    const kind = this.kind(id);
    const own = this.own.get(id);
    if (own === undefined) throw new Error('Set this assistant up first.');
    const text = task.trim();
    if (text === '') throw new Error('Write what it should do.');
    if (Array.from(text).length > MAX_TEXT)
      throw new Error(`The task is longer than ${String(MAX_TEXT)} characters.`);
    if (files.length > MAX_FILES)
      throw new Error(`Give at most ${String(MAX_FILES)} files.`);
    this.checkProfile(own.profile);
    for (const file of files) {
      const problem = pickedNameProblem(exactPathInput(file));
      if (problem !== null) throw new Error(problem);
    }
    let workflow = structuredClone(TASK_WORKFLOW);
    workflow.id = `wf-${crypto.randomUUID()}`;
    const first = Array.from((text.split('\n')[0] ?? '').trim())
      .slice(0, 60)
      .join('');
    for (const { type, config } of workflow.nodes) {
      if (type === 'agent') {
        config.agentProfileId = own.profile;
        config.prompt = config.prompt?.replace('{{limits}}', kind.limits) ?? '';
      }
      for (const change of config.data?.changes ?? []) {
        if (change.op !== 'check') continue;
        // Only texts can be compared.
        for (const [at, path] of files.filter((one) => TEXTS.test(one)).entries()) {
          const name = path.split(/[\\/]/).at(-1) ?? path;
          const taken = change.sources.some((one) => one.name === name);
          change.sources.push({
            name: taken ? `${name} (${String(at + 1)})` : name,
            from: 'file',
            text: path,
          });
        }
      }
    }
    addChecks(workflow, kind, '{{input.about}}');
    // The rest of the name is from the person.
    workflow = { ...inYourWords(workflow), name: `${shown(kind.name)}: ${first}` };
    const link = { assistant: id, job: TASK_JOB, workflowId: workflow.id };
    this.links.push(link);
    try {
      const inputs = { task: text, taskFiles: listOfFiles(files) };
      const runId = this.host.start(workflow, inputs);
      this.host.persist();
      return { runId };
    } catch (error) {
      this.links = this.links.filter((one) => one !== link);
      throw error;
    }
  }
}
