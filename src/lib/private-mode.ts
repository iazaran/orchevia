/**
 * What may leave this computer, for one workflow or for all. The rules and
 * their words mirror `crates/core/src/private_mode.rs` and
 * `private_mode/strict.rs`, which decide when a step works;
 * `src/test/private-mode.json` pins both.
 */
import {
  ADAPTER_LABELS,
  effectiveExecutable,
  profilePreset,
  type AgentProfile,
} from './agents';
import {
  aiService,
  connectionAddress,
  connectionHost,
  isThisComputer,
  serviceName,
  isElsewhere,
  staysHere,
} from './ai-services';
import { appActionTalk, businessApp } from './business-apps';
import { factCheckOf } from './data-change';
import type { McpServerConfig } from './integrations';
import { kindOne, PRIVATE_KINDS, type PrivateKind } from './private-text';
import { commandOnlyReads } from './rehearsal';
import { opinionOn } from './second-opinion';
import { nestedSteps } from './nested';
import { missingIn } from './unfinished';
import { programName, type Workflow, type WorkflowNode } from './workflow';

export type MayLeave = 'everything' | 'hide' | 'local';

export interface Privacy {
  mayLeave: MayLeave;
  /** With `hide`: the kinds that an AI may see all the same. */
  shown?: PrivateKind[];
  /** With `hide`: AI programs that open files by themselves may work too. */
  openFiles?: boolean;
}

/** The name of the setting, everywhere the same. */
export const MAY_LEAVE_TITLE = 'What may leave this computer';

export const MAY_LEAVE: Record<MayLeave, { name: string; text: string }> = {
  everything: {
    name: 'Everything the step needs',
    text: 'Each step sends what it needs to the AI and the services you chose.',
  },
  hide: {
    name: 'Hide personal data first',
    text: 'An AI outside this computer gets “Person 1” instead of a name. Orchevia puts the real words back into its answer here. Rules cannot find everything.',
  },
  local: {
    name: 'Nothing leaves this computer',
    text: 'Only an AI on this computer can work, such as Ollama or LM Studio. A step that sends something out or reads the web is refused before the run starts.',
  },
};

export const EVERYTHING: Privacy = { mayLeave: 'everything' };

/** The choice for all, and how many own words are hidden. Never the words. */
export interface PrivacySettings {
  forAll: Privacy;
  words: number;
}

/** Where the texts of an AI go. */
export interface Provider {
  name: string;
  /** It works on this computer, so nothing leaves. */
  here: boolean;
  /** A program that opens files by itself. Nothing can be hidden there. */
  opensFiles: boolean;
}

/** One hidden value, only for the person at the computer. */
export interface Hidden {
  kind: PrivateKind;
  label: string;
  /** `null` for a password after a restart: those are not saved. */
  value: string | null;
}

/** What the AI of a step gets, before a run. */
export interface AiPreview {
  mayLeave: MayLeave;
  to: Provider;
  text: string;
  hidden: Partial<Record<PrivateKind, number>>;
  lastRun: boolean;
  addsLimits: boolean;
  getsMore: boolean;
  refused: string | null;
}

/** A text that an AI got in one try of a step. */
export interface SentText {
  /** `task`, or the tool whose answer it is. */
  part: string;
  text: string;
  cut: boolean;
}

/** What a run wrote down about an AI step (Rust `Told`). */
export interface Told {
  mayLeave: MayLeave;
  to: string;
  here: boolean;
  hidden?: Partial<Record<PrivateKind, number>>;
  leftOver?: string[];
  opensFiles?: boolean;
}

const strictness: readonly MayLeave[] = ['everything', 'hide', 'local'];

/** What protects as much as both do. */
export function stricter(a: Privacy, b: Privacy): Privacy {
  if (a.mayLeave !== b.mayLeave)
    return strictness.indexOf(a.mayLeave) > strictness.indexOf(b.mayLeave) ? a : b;
  return tidy({
    mayLeave: a.mayLeave,
    shown: (a.shown ?? []).filter((kind) => b.shown?.includes(kind)),
    openFiles: a.openFiles === true && b.openFiles === true,
  });
}

/** Without what means nothing for this choice, and in one order. */
export function tidy({ mayLeave, shown = [], openFiles = false }: Privacy): Privacy {
  const kept = PRIVATE_KINDS.filter((kind) => shown.includes(kind));
  return mayLeave === 'hide'
    ? {
        mayLeave,
        ...(kept.length > 0 && { shown: kept }),
        ...(openFiles && { openFiles }),
      }
    : { mayLeave };
}

/** The choice of a workflow itself. */
export const ownPrivacy = (workflow: Workflow): Privacy | undefined =>
  workflow.limits?.privacy;

/**
 * What counts in each workflow that the steps of another one run, directly or
 * further down: its own choice together with those of all that lead to it
 * (`private_mode::below`).
 */
export function privacyBelow(
  top: Privacy,
  below: readonly Workflow[],
  forAll: Privacy,
): Map<string, Privacy> {
  const all = new Map(
    below.map((one) => [one.id, stricter(ownPrivacy(one) ?? forAll, top)]),
  );
  for (let again = true; again;) {
    again = false;
    for (const above of below)
      for (const { id } of nestedSteps(above)) {
        const [from, own] = [all.get(above.id), all.get(id)];
        if (from === undefined || own === undefined) continue;
        const both = stricter(own, from);
        if (JSON.stringify(tidy(both)) === JSON.stringify(tidy(own))) continue;
        all.set(id, both);
        again = true;
      }
  }
  return all;
}

/** Set it. `undefined`: the one for all counts. */
export function withPrivacy(workflow: Workflow, privacy: Privacy | undefined): Workflow {
  const { limits, ...rest } = workflow;
  const { privacy: _was, ...others } = limits ?? {};
  const next = { ...others, ...(privacy !== undefined && { privacy: tidy(privacy) }) };
  return Object.keys(next).length === 0 ? rest : { ...rest, limits: next };
}

/** A file or a draft can only make a workflow stricter (`keep_choice`). */
export function keepChoice(workflow: Workflow, known?: Workflow): Workflow {
  const chosen = ownPrivacy(workflow);
  const before = known === undefined ? undefined : ownPrivacy(known);
  if (chosen === undefined)
    return before === undefined ? workflow : withPrivacy(workflow, before);
  if (before !== undefined) return withPrivacy(workflow, stricter(chosen, before));
  return withPrivacy(
    workflow,
    chosen.mayLeave === 'everything' ? undefined : { mayLeave: chosen.mayLeave },
  );
}

/** A model that Ollama or a similar program passes on to its service. */
function isCloudModel(model: string): boolean {
  const name = model.trim().toLowerCase();
  return /(?:^|:)cloud$|-cloud$/.test(name);
}

/** `ollama run <model>` as Orchevia sets it up. The app also looks whether the
 * computer sends Ollama to another address. */
function isOwnOllama(profile: AgentProfile): boolean {
  const [run, model = '', ...more] = profile.extraArgs.map((arg) => arg.trim());
  return (
    programName(effectiveExecutable(profile)) === 'ollama' &&
    run === 'run' &&
    model !== '' &&
    !model.startsWith('-') &&
    !isCloudModel(model) &&
    (profile.model ?? '').trim() === '' &&
    !more.some((arg) => /^--(?:experimental|insecure)/.test(arg))
  );
}

export function providerOf(profile: AgentProfile): Provider {
  const { connection } = profile;
  if (connection !== undefined) {
    const service = aiService(connection.service);
    const name = serviceName(connection.service);
    const here = staysHere(connection);
    const host = hostOf(connection) ?? connectionHost(connection);
    const known = service !== undefined && service.address !== '' && !service.local;
    // An address of the person has no better name.
    const own = host !== null && service?.address === '';
    return {
      name: own ? host : host !== null && !known && !here ? `${name} (${host})` : name,
      // An agent has a system of its own behind it, wherever it answers.
      here: here && !isCloudModel(profile.model ?? '') && !isElsewhere(connection),
      opensFiles: false,
    };
  }
  const preset = profile.adapter === 'custom' ? profilePreset(profile) : undefined;
  return {
    name:
      preset?.name ??
      (profile.adapter === 'custom'
        ? effectiveExecutable(profile)
        : ADAPTER_LABELS[profile.adapter]),
    here: isOwnOllama(profile),
    opensFiles: preset?.textOnly !== true,
  };
}

function hostOf(connection: NonNullable<AgentProfile['connection']>): string | null {
  const found = connectionAddress({ ...connection, key: undefined });
  return 'address' in found ? new URL(found.address).hostname : null;
}

/** Why a step cannot work with the choice of its workflow. */
export interface Conflict {
  code:
    | 'private-opens-files'
    | 'local-ai-outside'
    | 'local-ai-reaches-out'
    | 'local-step-outside'
    | 'local-step-unknown'
    | 'local-copy-from-server';
  problem: string;
  fix: string;
}

const TAKE_OUT =
  'Take this step out, or change “What may leave this computer” for this workflow.';
const MARK =
  'If you know that it does not, turn on “This step stays on this computer” in the step.';

const outside = (problem: string, fix = TAKE_OUT): Conflict => ({
  code: 'local-step-outside',
  problem,
  fix,
});

const here = (address: string): boolean => {
  try {
    const url = new URL(address);
    return /^https?:$/.test(url.protocol) && isThisComputer(url.hostname);
  } catch {
    return false;
  }
};

/** Whether an app is a bridge to an address on the internet. */
const leadsOutside = (server: McpServerConfig): boolean =>
  [server.command, ...server.args].some((part) =>
    (part.match(/https?:\/\/[^\s"',)]+/g) ?? []).some((address) => !here(address)),
  );

/** Whether an address leads to this computer. `undefined`: nobody can tell. */
function leadsHere(address: string): boolean | undefined {
  const [fixed = '', ...open] = address.trim().split('{{');
  const [, rest] = fixed.split('://');
  // "http://localhost{{x}}" can become any host.
  if (rest === undefined || (open.length > 0 && !/[/?#]/.test(rest))) return undefined;
  try {
    return isThisComputer(new URL(fixed).hostname);
  } catch {
    return undefined;
  }
}

/** Whether a step runs a program that Orchevia knows to only read here. */
export const isSeenToStay = ({ type, config }: WorkflowNode): boolean =>
  type === 'command' &&
  config.scriptFile === undefined &&
  programName(config.executable ?? '') !== 'gh' &&
  commandOnlyReads(config.executable ?? '', config.args ?? []);

/** Why this step cannot work. `null`: it can. */
export function conflictOf(
  privacy: Privacy,
  node: WorkflowNode,
  profile?: AgentProfile,
  server?: McpServerConfig,
): Conflict | null {
  const { config } = node;
  if (privacy.mayLeave === 'everything') return null;
  if (node.type === 'agent') {
    if (profile === undefined) return null;
    const to = providerOf(profile);
    if (privacy.mayLeave === 'hide')
      return to.here || !to.opensFiles || privacy.openFiles === true
        ? null
        : {
            code: 'private-opens-files',
            problem: `${to.name} opens files by itself, and Orchevia cannot hide anything in them.`,
            fix: 'Choose an AI service for this step, which gets its files through Orchevia, or allow it under “What may leave this computer”.',
          };
    if (isElsewhere(profile.connection))
      return {
        code: 'local-ai-outside',
        problem: `The AI '${profile.name}' is an agent of another system, and Orchevia cannot see what that does with its texts.`,
        fix: 'Choose an AI on this computer for this step, such as Ollama or LM Studio.',
      };
    if (!to.here)
      return {
        code: 'local-ai-outside',
        problem: `The AI '${profile.name}' sends its texts to ${to.name}, outside this computer.`,
        fix: 'Choose an AI on this computer for this step, such as Ollama or LM Studio.',
      };
    const { web, apps = [] } = profile.connection ?? {};
    return web === true || apps.length > 0
      ? {
          code: 'local-ai-reaches-out',
          problem: `The AI '${profile.name}' may read web pages or use apps.`,
          fix: 'Turn both off for it in Settings under AI agents, or choose another AI for this step.',
        }
      : null;
  }
  if (privacy.mayLeave !== 'local') return null;
  switch (node.type) {
    case 'data':
      return factCheckOf(config.data)?.sources.some(({ from }) => from === 'mail') ===
        true
        ? outside(
            'This check reads mails, and the mailbox is outside this computer.',
            'Choose another source for it, or change “What may leave this computer” for this workflow.',
          )
        : null;
    case 'http': {
      if (config.website !== undefined) return outside('This step reads a website.');
      const talk = config.appAction ? appActionTalk(config.appAction) : null;
      if (talk !== null)
        return talk === 'sends'
          ? outside('This step sends a message to somebody outside this computer.')
          : null;
      if (config.appAction !== undefined)
        return outside(
          `This step works with ${businessApp(config.appAction.app)?.name ?? config.appAction.app}, which is outside this computer.`,
        );
      if (config.http === undefined) return null;
      const leads = leadsHere(config.http.url);
      if (leads === true) return null;
      return leads === false
        ? outside('This step asks an address outside this computer.')
        : {
            code: 'local-step-unknown',
            problem: 'Nobody can tell yet where the address of this step leads.',
            fix: 'Begin it with an address on this computer, such as http://localhost:8080/.',
          };
    }
    case 'github':
      return outside('This step works with GitHub.');
    case 'message':
      if (config.draft !== undefined)
        return outside(
          'This step puts a draft in a mailbox, which is outside this computer.',
        );
      return (config.sendTo ?? '').trim() === 'inbox'
        ? null
        : outside(
            'This step sends a message to a service outside this computer.',
            'Choose “Only my Inbox in Orchevia” in the step, or change “What may leave this computer” for this workflow.',
          );
    case 'mcp':
    case 'ticket':
      if (server !== undefined && leadsOutside(server))
        return outside('The app of this step works at an address on the internet.');
      return config.staysLocal === true
        ? null
        : {
            code: 'local-step-unknown',
            problem:
              'Orchevia cannot see whether the app of this step uses the internet.',
            fix: MARK,
          };
    case 'command':
      return isSeenToStay(node) || config.staysLocal === true
        ? null
        : {
            code: 'local-step-unknown',
            problem:
              'Orchevia cannot see whether the program of this step uses the internet.',
            fix: MARK,
          };
    default:
      return null;
  }
}

/** Why an AI cannot check the answer of a step. It only answers, so what it may do
 * otherwise does not count. */
export function checkerConflict(
  privacy: Privacy,
  profile: AgentProfile,
): Conflict | null {
  const to = providerOf(profile);
  if (to.here || privacy.mayLeave === 'everything') return null;
  if (privacy.mayLeave === 'local')
    return {
      code: 'local-ai-outside',
      problem: `The AI '${profile.name}', which checks the answer, sends its texts to ${to.name}, outside this computer.`,
      fix: 'Choose an AI on this computer to check it, such as Ollama or LM Studio.',
    };
  return !to.opensFiles || privacy.openFiles === true
    ? null
    : {
        code: 'private-opens-files',
        problem: `${to.name}, which checks the answer, can open files by itself, and Orchevia cannot hide anything in them.`,
        fix: 'Choose an AI service to check it, or allow it under “What may leave this computer”.',
      };
}

/** Every finished step of a workflow that cannot work with the choice. */
export const conflictsIn = (
  privacy: Privacy,
  workflow: Workflow,
  known: {
    profiles: readonly AgentProfile[];
    servers?: readonly McpServerConfig[];
  },
): Array<{ node: WorkflowNode; conflict: Conflict }> =>
  workflow.nodes
    .filter((node) => missingIn(node) === undefined)
    .flatMap((node) => {
      const conflict =
        conflictOf(
          privacy,
          node,
          known.profiles.find(({ id }) => id === node.config.agentProfileId),
          known.servers?.find(({ id }) => id === node.config.mcpServerId),
        ) ??
        (opinionOn(node)?.by ?? [])
          .flatMap((by) => known.profiles.filter(({ id }) => id === by))
          .map((profile) => checkerConflict(privacy, profile))
          .find((found) => found !== null) ??
        null;
      return conflict === null ? [] : [{ node, conflict }];
    });

/** The same for the own copy of a run (`copy_conflict`). Practice gets none. */
export const copyConflict = (
  { mayLeave }: Privacy,
  { defaults }: Workflow,
  practice = false,
): Conflict | null =>
  mayLeave === 'local' &&
  !practice &&
  defaults?.worktree === true &&
  defaults.worktreeFresh === true
    ? {
        code: 'local-copy-from-server',
        problem:
          'A run would get the newest state from the server, but nothing may leave this computer.',
        fix: 'Turn off “Start from the newest state on the server”, or change “What may leave this computer” for this workflow.',
      }
    : null;

/** The text of the choice for a workflow that uses the one for all. */
export const likeForAll = (forAll: Privacy): string =>
  `Like all workflows (${MAY_LEAVE[forAll.mayLeave].name})`;

/** `2 names of people, 1 bank account`, as `Person: 2, IBAN: 1`. */
export const hiddenLine = (hidden: Partial<Record<PrivateKind, number>>): string =>
  PRIVATE_KINDS.filter((kind) => (hidden[kind] ?? 0) > 0)
    .map((kind) => `${kindOne(kind)}: ${String(hidden[kind])}`)
    .join(', ');

/** What the metadata of a step says about it, when it is an AI step. */
export function toldOf(metadata: unknown): Told | null {
  const told = (metadata as { privacy?: unknown } | null)?.privacy as Told | undefined;
  return typeof told === 'object' && typeof told.to === 'string' ? told : null;
}
