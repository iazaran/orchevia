/**
 * Files of workflows for somebody else in the browser copy (twin of
 * `orchevia-core` `routine.rs`). It takes the same steps with plainer rules:
 * the app itself searches better and checks more.
 */
import { withoutAiRules } from './ai-rules';
import { alertKind, type AlertChannel } from './alerts';
import { isOwnApp, knownAction } from './business-apps';
import {
  exampleDay,
  outcomeChanges,
  verdictOf,
  type Example,
  type Outcome,
  type StoredAnswer,
  type TrialCase,
} from './examples';
import type { McpServerConfig } from './integrations';
import { simulatedPrivateText } from './mock-evidence';
import { keepChoice } from './private-mode';
import type {
  MadeRoutine,
  MadeUpWord,
  OpenedRoutine,
  ReachDifference,
  Routine,
  RoutineCount,
  RoutineFind,
  RoutineHow,
  RoutineNeed,
  RoutineNeedKind,
  RoutineProof,
  RoutineSample,
  RoutineStepTest,
  RoutineWish,
} from './routine';
import { isRecord } from './run-controls';
import { stepLabel } from './run-report';
import type { FoundKind } from './share-copy';
import type { TriedSample } from './template-example';
import templateSamples from './template-samples.json';
import { currentLanguage } from './language';
import { builtinTemplates } from './templates';
import { touchLabel, type TouchLabel } from './touch';
import { missingIn } from './unfinished';
import { inYourWords } from './your-words';
import {
  CURRENT_SCHEMA_VERSION,
  issueLine,
  newId,
  programName,
  SETUP_ISSUE_CODES,
  validateWorkflowLocal,
  type StoredWorkflow,
  type Workflow,
  type WorkflowNode,
} from './workflow';

/** What the files need from the browser copy. */
export interface RoutineHost {
  workflow(id: string): Workflow | undefined;
  servers(): Promise<McpServerConfig[]>;
  channels(): Promise<AlertChannel[]>;
  /** The names of the saved keys. */
  keys(): string[];
  roleOf(profileId: string): string | undefined;
  save(workflow: Workflow): Promise<StoredWorkflow>;
  examples(): readonly Example[];
  keep(example: Example): Example;
  free(
    workflow: Workflow,
    example: Example,
    portable: boolean,
  ): Promise<{
    outcome: Outcome;
    answers: StoredAnswer[];
    steps: { step: string; how: RoutineHow; why?: string }[];
    broken: string[];
    results: Record<string, string>;
  }>;
  persist(): void;
}

const MAX_BYTES = 5_000_000;
/** Where the browser copy says that its runs work. */
const ROOT = '~/Documents/Orchevia';

const WORDS: Record<FoundKind, (number: number) => string> = {
  person: (n) => `Person ${String(n)}`,
  mail: (n) => `person${String(n)}@example.com`,
  phone: (n) => `Phone ${String(n)}`,
  amount: (n) => `Amount ${String(n)}`,
  folder: (n) => `~/Folder-${String(n)}`,
  host: (n) => `host${String(n)}.example.com`,
  link: (n) => `https://example.com/${String(n)}`,
  secret: (n) => `Secret ${String(n)}`,
  account: (n) => `Account ${String(n)}`,
};
const INVENTED: Record<FoundKind, (number: number) => string> = {
  ...WORDS,
  person: (n) =>
    ['Noor Haddad', 'Jonas Weber', 'Mia Rossi', 'Kofi Mensah'][(n - 1) % 4] ??
    'Noor Haddad',
  mail: (n) => {
    const names = ['noor.haddad', 'jonas.weber', 'mia.rossi', 'kofi.mensah'];
    return `${names[(n - 1) % 4] ?? 'noor.haddad'}@example.com`;
  },
  phone: (n) => `+1 555 010 ${String(n).padStart(4, '0')}`,
  amount: (n) => `€${String(100 + 10 * n)}`,
};

const nameOf = (node: WorkflowNode): string => stepLabel(node.id, node.label);

/** Every text below a value, changed. */
function eachText(value: unknown, change: (text: string) => string): unknown {
  if (typeof value === 'string') return change(value);
  if (Array.isArray(value)) return value.map((one) => eachText(one, change));
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(
    Object.entries(value).map(([name, one]) => [name, eachText(one, change)]),
  );
}

function textsOf(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (typeof value !== 'object' || value === null) return [];
  return Object.values(value).flatMap(textsOf);
}

/** In a file, the id of an app or a service is its name. */
export function routineReach(workflow: Workflow): TouchLabel {
  const own = (ids: (string | undefined)[]): { id: string; name: string }[] =>
    ids
      .filter((id): id is string => id !== undefined && id !== '' && id !== 'inbox')
      .map((id) => ({ id, name: id }));
  const { touches, keys } = touchLabel(workflow, {
    profiles: [],
    servers: own(workflow.nodes.map(({ config }) => config.mcpServerId)).map((one) => ({
      ...one,
      command: '',
      args: [],
      enabled: true,
    })),
    channels: own(workflow.nodes.map(({ config }) => config.sendTo)).map((one) => ({
      ...one,
      kind: 'webhook' as const,
      enabled: true,
      target: '',
    })),
    lookup: () => undefined,
  });
  return { touches, keys };
}

function needsOf(workflow: Workflow): RoutineNeed[] {
  const found: RoutineNeed[] = [];
  const add = (kind: RoutineNeedKind, name: string, node?: WorkflowNode): void => {
    const known = found.find((one) => one.kind === kind && one.name === name);
    const step = node === undefined ? [] : [nameOf(node)];
    if (known === undefined)
      found.push({ kind, name, steps: step, node: node?.id ?? '' });
    else known.steps.push(...step.filter((one) => !known.steps.includes(one)));
  };
  const project = workflow.defaults?.repoDir ?? '';
  if (project !== '') add('folder', project);
  for (const node of workflow.nodes) {
    const { config, type } = node;
    const missing = missingIn(node);
    if (missing !== undefined) add('unfinished', missing, node);
    else if (type === 'agent') add('ai', config.agentRole ?? 'generalPurpose', node);
    else if (type === 'mcp' || type === 'ticket')
      add('app', config.mcpServerId ?? '', node);
    else if (type === 'message' && config.draft !== undefined)
      add('mailbox', 'the one for the drafts', node);
    else if (type === 'message' && !['', 'inbox'].includes(config.sendTo ?? ''))
      add('service', config.sendTo ?? '', node);
    else if (type === 'http') {
      const app = config.appAction === undefined ? null : knownAction(config.appAction);
      if (app !== null)
        add(
          'app',
          isOwnApp(app.app)
            ? 'a service with messages, such as Telegram or Slack'
            : app.app.name,
          node,
        );
      if (config.website !== undefined) add('website', config.website.name, node);
      const key = config.http?.auth?.key;
      if (key !== undefined && key !== '') add('key', key, node);
    } else if (type === 'command' && (config.executable ?? '') !== '')
      add('program', programName(config.executable ?? ''), node);
    else if (type === 'git') add('program', 'git', node);
    else if (type === 'github') add('gitHub', 'GitHub', node);
    else if (type === 'file') {
      const path = config.file?.path ?? '';
      const end = path.split('{{')[0]?.lastIndexOf('/') ?? -1;
      if (/^[~/]/.test(path) && end > 1) add('folder', path.slice(0, end), node);
    }
  }
  return found;
}

interface OneTouch {
  group: string;
  what: string;
  where: string;
  asks: boolean;
}

function differencesOf(real: TouchLabel, said: TouchLabel): ReachDifference[] {
  const list = (label: TouchLabel): OneTouch[] =>
    label.touches.flatMap(({ group, what, where, asks }) =>
      (where.length === 0 ? [''] : where).map((place) => ({
        group,
        what,
        where: place,
        asks,
      })),
    );
  const same = (a: OneTouch, b: OneTouch): boolean =>
    a.group === b.group && a.what === b.what && a.where === b.where;
  const [here, there] = [list(real), list(said)];
  const found: ReachDifference[] = [];
  for (const one of here) {
    const other = there.find((touch) => same(touch, one));
    const { what, where } = one;
    if (other === undefined) found.push({ wrong: 'notSaid', what, where });
    else if (other.asks && !one.asks) found.push({ wrong: 'noQuestion', what, where });
  }
  for (const one of there)
    if (!here.some((touch) => same(touch, one)))
      found.push({ wrong: 'onlySaid', what: one.what, where: one.where });
  return found;
}

function cannotTravel(workflow: Workflow): string | undefined {
  const nested = workflow.nodes.find(({ type }) => type === 'workflow');
  return nested === undefined
    ? undefined
    : `The step “${nameOf(nested)}” runs another workflow, and one file holds one workflow. Put its steps into this one first.`;
}

const noCount = (): RoutineCount => ({
  examples: 0,
  same: 0,
  different: 0,
  broken: 0,
  untested: 0,
});
const ORDER: RoutineHow[] = ['worked', 'passed', 'held', 'saved', 'fresh', 'not'];

/** An example of the file as one that a test can go through. */
const asExample = (sample: RoutineSample, workflowId: string): Example => ({
  id: newId('example'),
  workflowId,
  name: sample.name,
  inputs: { ...sample.inputs },
  at: `${sample.day}T12:00:00.000Z`,
  zone: 0,
  ...(sample.language !== undefined && { language: sample.language }),
  answers: (sample.answers ?? []).map((one) => ({
    nodeId: one.step,
    asked: '',
    result: {
      status: one.failed === true ? 'failed' : 'succeeded',
      stdout: one.text,
      stderr: '',
      ...(one.exitCode !== undefined && { exitCode: one.exitCode }),
      ...(one.more !== undefined && { structured: one.more }),
    },
    ...(one.fresh === true && { fresh: true }),
  })),
  expected: structuredClone(sample.expected),
  invented: true,
  enabled: true,
});

/** The browser copy has no services. A file calls each one by its name. */
function named(workflow: Workflow, outcome: Outcome): Outcome {
  const actions = outcome.actions.map((act) => {
    const node = workflow.nodes.find(({ id }) => id === act.nodeId);
    const place = node?.type === 'message' ? (node.config.sendTo ?? '') : '';
    if (node?.config.appAction !== undefined)
      return { ...act, what: act.what.replace(/, with the connection “.*”$/u, '') };
    if (place === '' || place === 'inbox') return act;
    return { ...act, what: act.what.replace(/a service that is not set up$/, place) };
  });
  return { ...outcome, actions };
}

export class MockRoutines {
  /** The files that workflows came from. */
  files = new Map<string, string>();

  constructor(private readonly host: RoutineHost) {}

  private plain(
    workflow: Workflow,
    servers: readonly McpServerConfig[],
    channels: readonly AlertChannel[],
  ): { workflow: Workflow; leftOut: string[] } {
    const leftOut = new Set<string>();
    const made = keepChoice(structuredClone(workflow));
    made.id = 'routine';
    made.schemaVersion = CURRENT_SCHEMA_VERSION;
    if (made.defaults?.memory !== undefined) {
      delete made.defaults.memory;
      leftOut.add('What it remembers of earlier runs, and the name of that memory');
    }
    for (const node of made.nodes) {
      const { config } = node;
      if (node.type === 'agent') {
        config.agentRole =
          config.agentRole ??
          this.host.roleOf(config.agentProfileId ?? '') ??
          'generalPurpose';
        leftOut.add('Which AI you use, and what you allow it to do');
        if (config.secondOpinion !== undefined) {
          delete config.secondOpinion;
          leftOut.add('The other AIs that check an answer');
        }
      }
      delete config.agentProfileId;
      const server = servers.find(({ id }) => id === config.mcpServerId);
      if (server !== undefined) {
        config.mcpServerId = server.name;
        leftOut.add('Your sign-in to apps');
      }
      if (!['', 'inbox'].includes(config.sendTo ?? '')) {
        const channel = channels.find(({ id }) => id === config.sendTo);
        config.sendTo =
          channel === undefined || channel.kind === 'browser'
            ? 'A service'
            : alertKind(channel.kind).label;
        leftOut.add('Your services that get messages, with their names and addresses');
      }
      if (config.draft !== undefined && !config.draft.account.includes('{{')) {
        config.draft.account = 'mailbox';
        leftOut.add('Your mailbox');
      }
      if (config.appAction !== undefined) {
        config.appAction.account = '';
        leftOut.add('Your sign-in to apps');
      }
      if (config.website !== undefined) {
        config.website.exportId = 'website';
        leftOut.add('The website that you showed, and your sign-in there');
      }
      if (config.http?.auth !== undefined)
        leftOut.add('Your keys. The file has only their names');
    }
    leftOut.add('Earlier runs, schedules and approvals that go on by themselves');
    return { workflow: made, leftOut: [...leftOut] };
  }

  private search(workflow: Workflow, routine: Routine): RoutineFind[] {
    const places: [string, boolean, unknown][] = [
      ['The name of the workflow', false, workflow.name],
      ...workflow.nodes.map((node): [string, boolean, unknown] => [
        `The step “${nameOf(node)}”`,
        false,
        [node.label, node.config],
      ]),
      [
        'The settings of the workflow',
        false,
        [workflow.inputs, withoutAiRules(workflow.defaults)],
      ],
      ['The rules for every AI step', false, workflow.defaults?.aiRules ?? ''],
      ['The description', false, routine.description],
      ...routine.examples.map((one): [string, boolean, unknown] => [
        `The example “${one.name}”`,
        true,
        one,
      ]),
    ];
    const found: RoutineFind[] = [];
    const taken = new Set<string>();
    for (const [place, example, value] of places)
      for (const { kind, value: text } of simulatedPrivateText(
        textsOf(value).join('\n\n'),
        [],
      )) {
        if (/example\.(?:com|org|net)|\.test\b/.test(text)) continue;
        // A file that is shared again has such words already.
        const own = Number(text.replace(/\D/g, ''));
        if (WORDS[kind](own) === text) {
          taken.add(text);
          continue;
        }
        const known = found.find((one) => one.value === text);
        if (known !== undefined) {
          if (!known.places.includes(place)) known.places.push(place);
          known.madeUp &&= example;
          continue;
        }
        const blocks = kind === 'secret';
        found.push({
          kind,
          value: blocks ? `${text.slice(0, 4)}…` : text,
          places: [place],
          word: '',
          blocks,
          madeUp: example,
        });
      }
    for (const one of found) {
      let number = 1;
      while (taken.has(WORDS[one.kind](number))) number += 1;
      one.word = WORDS[one.kind](number);
      taken.add(one.word);
    }
    return found;
  }

  async make(workflowId: string, wish: RoutineWish): Promise<MadeRoutine> {
    const real = this.host.workflow(workflowId);
    if (real === undefined) throw new Error('This workflow was deleted.');
    const problem = cannotTravel(real);
    if (problem !== undefined) throw new Error(problem);
    const [servers, channels] = [await this.host.servers(), await this.host.channels()];
    const { workflow, leftOut } = this.plain(real, servers, channels);
    const names = new Map(servers.map(({ id, name }) => [`” of ${id}`, `” of ${name}`]));
    for (const { id, name, kind } of channels)
      if (kind !== 'browser')
        names.set(`” to ${name || id}`, `” to ${alertKind(kind).label}`);
    const examples: RoutineSample[] = [];
    for (const id of wish.examples) {
      const example = this.host.examples().find((one) => one.id === id);
      if (example === undefined)
        throw new Error('An example that you chose is gone. Choose again.');
      if (example.invented !== true)
        throw new Error(
          `The example “${example.name}” is not marked as made up, so it stays on this computer.`,
        );
      const { answers } = await this.host.free(
        real,
        { ...example, id: `${id}-file` },
        false,
      );
      const { untested: _untested, ...expected } = structuredClone(example.expected);
      // The project, the folder and the key are those of one computer.
      for (const act of expected.actions) {
        delete act.to;
        delete act.stored;
      }
      for (const act of expected.actions)
        for (const [from, to] of names)
          if (act.what.endsWith(from)) act.what = act.what.slice(0, -from.length) + to;
      examples.push({
        name: example.name,
        day: exampleDay(example),
        ...(example.language !== undefined && { language: example.language }),
        inputs: { ...example.inputs },
        answers: answers.map(({ nodeId, result, fresh }) => ({
          step: nodeId,
          text: result.stdout ?? '',
          ...(result.status === 'failed' && { failed: true }),
          ...(typeof result.exitCode === 'number' && { exitCode: result.exitCode }),
          ...(fresh === true && { fresh }),
          ...(isRecord(result.structured) &&
            Object.keys(result.structured).length > 0 && { more: result.structured }),
        })),
        expected,
      });
    }
    const optional = (name: 'description' | 'author' | 'license'): Partial<Routine> =>
      wish[name].trim() === '' ? {} : { [name]: wish[name].trim() };
    let routine: Routine = {
      version: 1,
      ...optional('description'),
      ...optional('author'),
      ...optional('license'),
      reach: { touches: [], keys: [] },
      needs: [],
      fits: { app: '1.2.0', systems: ['windows', 'macos', 'linux'], steps: [] },
      examples,
    };
    const finds = this.search(workflow, routine);
    const decided = (one: RoutineFind): RoutineWish['decisions'][number] | undefined =>
      wish.decisions.find(({ value }) => value === one.value);
    const swaps = finds
      .filter((one) => !one.blocks && decided(one)?.keep === false)
      .sort((a, b) => b.value.length - a.value.length);
    const change = (text: string): string =>
      swaps.reduce((made, { value, word }) => made.split(value).join(word), text);
    const made = eachText(workflow, change) as Workflow;
    const { author } = routine;
    routine = {
      ...(eachText(routine, change) as Routine),
      ...(author !== undefined && { author }),
    };
    const open = finds.filter((one) => one.blocks || decided(one) === undefined).length;
    const base = { finds, open, leftOut, fileName: `${made.name}.orchevia.json` };
    if (open > 0) return { ...base, proof: null, opened: null, file: null };
    routine.reach = routineReach(made);
    routine.needs = needsOf(made);
    routine.fits.steps = [...new Set(made.nodes.map(({ type }) => type))].filter(
      (type) => type !== 'start' && type !== 'end',
    );
    const proof = await this.prove(made, routine);
    if (proof.count.examples > 0)
      routine.tests = {
        day: exampleDay({ at: new Date().toISOString() }),
        app: '1.2.0',
        system: 'linux',
        ...proof.count,
        steps: proof.steps,
      };
    const file = `${JSON.stringify({ ...made, routine }, null, 2)}\n`;
    return { ...base, proof, opened: this.open(file), file };
  }

  open(file: string): OpenedRoutine {
    if (file.length > MAX_BYTES)
      throw new Error('This file is too large. A routine has at most 5 MB.');
    // Anybody can write such a file, so each part may be missing.
    let value: Workflow & { routine?: Partial<Routine> };
    try {
      value = JSON.parse(file.replace(/^\ufeff/, '')) as typeof value;
    } catch {
      throw new Error(
        'This is no file of Orchevia, or only a part of one. Ask for it again.',
      );
    }
    const { routine, ...rest } = value;
    if (typeof routine !== 'object')
      throw new Error(
        'This file has a workflow without examples or tests. Import it as a workflow.',
      );
    if (routine.version !== 1)
      throw new Error('A newer Orchevia made this file. Update Orchevia to open it.');
    // It can be stricter than the person here, never less strict.
    const workflow = keepChoice(rest);
    const problem = cannotTravel(workflow);
    if (problem !== undefined) throw new Error(problem);
    const blocking = validateWorkflowLocal(workflow).filter(
      ({ severity, code }) => severity === 'error' && !SETUP_ISSUE_CODES.includes(code),
    );
    if (blocking.length > 0)
      throw new Error(
        `The workflow in this file cannot work: ${blocking.map((one) => issueLine(workflow, one)).join('; ')}`,
      );
    const notes: string[] = [];
    if (workflow.defaults?.memory !== undefined) {
      delete workflow.defaults.memory;
      notes.push('It starts without a memory.');
    }
    for (const { config, ...node } of workflow.nodes) {
      if (config.secondOpinion !== undefined)
        notes.push(
          `The author lets another AI check the answer of the step “${stepLabel(node.id, node.label)}”. Choose one of yours in the step for that.`,
        );
      delete config.secondOpinion;
      delete config.agentProfileId;
      delete config.onlyReads;
      delete config.staysLocal;
      if (config.appAction !== undefined) config.appAction.account = '';
    }
    const reach = routineReach(workflow);
    const said: Routine = {
      ...routine,
      version: 1,
      reach: routine.reach ?? { touches: [], keys: [] },
      needs: routine.needs ?? [],
      fits: routine.fits ?? { app: '', systems: [], steps: [] },
      examples: routine.examples ?? [],
    };
    return {
      workflow,
      routine: said,
      reach,
      differences: differencesOf(reach, said.reach),
      needs: needsOf(workflow),
      system: 'linux',
      unfit: workflow.nodes
        .filter(({ config }) =>
          /^powershell|\.(?:bat|cmd)$/i.test(config.executable ?? ''),
        )
        .map((node) => ({
          node: node.id,
          step: nameOf(node),
          why: `It starts “${programName(node.config.executable ?? '')}”, which only Windows has.`,
        })),
      notes,
    };
  }

  private async prove(workflow: Workflow, routine: Routine): Promise<RoutineProof> {
    const cases: TrialCase[] = [];
    const count = noCount();
    const tested = new Map<string, { how: RoutineHow; why?: string }>();
    for (const sample of routine.examples) {
      const example = asExample(sample, workflow.id);
      const gone = await this.host.free(workflow, example, true);
      const { answers, steps } = gone;
      const outcome = named(workflow, gone.outcome);
      const changes = outcomeChanges(example.expected, outcome);
      const verdict = verdictOf(outcome, changes, gone.broken);
      count.examples++;
      count[verdict]++;
      cases.push({
        exampleId: example.id,
        name: example.name,
        then: example.expected,
        now: outcome,
        verdict,
        ...(gone.broken.length > 0 && { broken: gone.broken }),
        changes,
        stored: answers.map(({ nodeId }) => nodeId),
        asked: [],
        costUsd: 0,
        unknownCosts: 0,
        durationMs: 0,
      });
      for (const { step, ...how } of steps) {
        const old = tested.get(step);
        if (old === undefined || ORDER.indexOf(how.how) > ORDER.indexOf(old.how))
          tested.set(step, how);
      }
    }
    const steps = workflow.nodes
      .filter(({ type }) => type !== 'start' && type !== 'end')
      .map((node): RoutineStepTest => ({
        step: node.id,
        name: nameOf(node),
        ...(tested.get(node.id) ?? {
          how: 'not',
          why: 'No example comes to this step.',
        }),
      }));
    return { cases, count, steps };
  }

  async try(file: string): Promise<RoutineProof> {
    const { workflow, routine } = this.open(file);
    return this.prove(workflow, routine);
  }

  async add(file: string): Promise<StoredWorkflow> {
    const { workflow, routine } = this.open(file);
    const saved = [...(await this.host.servers()), ...(await this.host.channels())];
    const known = saved.map(({ id }) => id);
    const later = (id: string): string =>
      known.includes(id) ? `${id} (not chosen yet)` : id;
    for (const { config } of workflow.nodes) {
      if (config.mcpServerId !== undefined)
        config.mcpServerId = later(config.mcpServerId);
      if (config.sendTo !== undefined) config.sendTo = later(config.sendTo);
      const auth = config.http?.auth;
      if (auth !== undefined && this.host.keys().includes(auth.key))
        auth.key = `${auth.key.slice(0, 29)}-not-chosen`;
    }
    const stored = await this.host.save({ ...workflow, id: newId('wf') });
    this.files.set(stored.id, file);
    for (const sample of routine.examples) {
      const example = asExample(sample, stored.id);
      const { answers, outcome, broken } = await this.host.free(workflow, example, true);
      const now = named(workflow, outcome);
      const changes = outcomeChanges(example.expected, now);
      const same = verdictOf(now, changes, broken) === 'same';
      const expected = same ? outcome : example.expected;
      this.host.keep({ ...example, id: '', answers, expected });
    }
    this.host.persist();
    return stored;
  }

  /** The made-up examples of a template (`templates/samples.rs`). */
  async addSamples(workflowId: string, templateId: string): Promise<number> {
    const samples = (templateSamples as Record<string, RoutineSample[] | undefined>)[
      templateId
    ];
    if (samples === undefined) return 0;
    const workflow = this.host.workflow(workflowId);
    if (workflow === undefined) throw new Error('This workflow was deleted.');
    const template = builtinTemplates().find(({ id }) => id === templateId)?.workflow;
    const steps = template?.nodes;
    if (
      steps?.length !== workflow.nodes.length ||
      steps.some(({ type }, index) => type !== workflow.nodes[index]?.type)
    )
      throw new Error('This workflow is not the one that the template made any more.');
    const now = (id: string): string =>
      workflow.nodes[steps.findIndex((step) => step.id === id)]?.id ?? id;
    let added = 0;
    for (const sample of samples) {
      // Orchevia's own words in it are the ones of this person.
      const example = {
        ...asExample(sample, workflowId),
        language: currentLanguage().language,
      };
      for (const answer of example.answers ?? []) answer.nodeId = now(answer.nodeId);
      for (const act of example.expected.actions) act.nodeId = now(act.nodeId);
      // The choices of a new workflow are in the language of the person, so an
      // example takes the one at the same place in the list.
      for (const { name, options } of template?.inputs ?? []) {
        const here = workflow.inputs?.find((one) => one.name === name)?.options;
        const same = here?.[options?.indexOf(example.inputs[name] ?? '') ?? -1];
        if (same !== undefined) example.inputs[name] = same;
      }
      const { answers, outcome, broken } = await this.host.free(workflow, example, true);
      // An assistant has limits that its template does not have.
      if (broken.length > 0) continue;
      const expected = (outcome.untested ?? []).length === 0 ? outcome : example.expected;
      this.host.keep({ ...example, id: '', answers, expected });
      added += 1;
    }
    this.host.persist();
    return added;
  }

  /** The first example of a template, apart from everything else
   * (`try_first`). */
  async trySample(templateId: string): Promise<TriedSample> {
    const all = templateSamples as Record<string, RoutineSample[] | undefined>;
    const template = builtinTemplates().find(({ id }) => id === templateId);
    const sample = all[templateId]?.[0];
    if (template === undefined || sample === undefined)
      throw new Error('This template has no example.');
    const workflow = inYourWords(structuredClone(template.workflow));
    const { language } = currentLanguage();
    const example = asExample({ ...sample, language }, workflow.id);
    // Like try_first, use the translated defaults only in the built-in preview.
    for (const [i, original] of (template.workflow.inputs ?? []).entries()) {
      const words = workflow.inputs?.[i]?.default;
      if (
        words !== undefined &&
        original.kind === undefined &&
        !original.options?.length &&
        original.default === example.inputs[original.name]
      )
        example.inputs[original.name] = words;
    }
    const { outcome, results } = await this.host.free(workflow, example, true);
    if (outcome.problem) throw new Error(outcome.problem);
    return { name: sample.name, day: sample.day, results };
  }

  private real(id: string): Example {
    const example = this.host.examples().find((one) => one.id === id);
    if (example === undefined) throw new Error('This example was deleted.');
    return example;
  }

  words(id: string): MadeUpWord[] {
    const { inputs, answers, expected, name } = this.real(id);
    const text = textsOf([name, inputs, answers, expected]).join('\n\n');
    // What each run of the workflow has is changed in the whole file, later.
    const own = textsOf(this.host.workflow(this.real(id).workflowId)).join('\n');
    const counts = new Map<FoundKind, number>();
    return simulatedPrivateText(text, [])
      .filter(
        ({ kind, value }) =>
          !own.includes(value) &&
          !(kind === 'folder' && (value === '~' || value.startsWith(ROOT))),
      )
      .map(({ kind, value }) => {
        const number = (counts.get(kind) ?? 0) + 1;
        counts.set(kind, number);
        return { kind, value, word: INVENTED[kind](number) };
      });
  }

  async makeUp(id: string, name: string, words: MadeUpWord[]): Promise<Example> {
    const real = this.real(id);
    const workflow = this.host.workflow(real.workflowId);
    if (workflow === undefined) throw new Error('This workflow was deleted.');
    const all = words
      .filter(({ value }) => value !== '')
      .sort((a, b) => b.value.length - a.value.length);
    const change = (text: string): string =>
      all.reduce((made, { value, word }) => made.split(value).join(word), text);
    const old = structuredClone(real);
    const { memory: _memory, runId: _run, note: _note, stored: _stored, ...rest } = old;
    const next: Example = {
      ...rest,
      ...(eachText(
        { inputs: old.inputs, expected: old.expected, answers: old.answers ?? [] },
        change,
      ) as Pick<Example, 'inputs' | 'expected' | 'answers'>),
      id: newId('example'),
      name: name.trim(),
      invented: true,
      apart: false,
    };
    // The project, the folder and the key are those of one computer.
    for (const act of next.expected.actions) {
      delete act.to;
      delete act.stored;
    }
    const { answers } = await this.host.free(workflow, next, true);
    return this.host.keep({ ...next, id: '', answers });
  }
}
