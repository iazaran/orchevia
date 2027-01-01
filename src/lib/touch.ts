/**
 * What a workflow can touch, by name: a label like the one on food. It is read
 * from the steps, without running anything and without an AI. In doubt it says
 * more, never less.
 */
import { capital } from './capital';
import { BROWSER_TOOL_RULE, type AppAbilities, NO_ABILITIES } from './abilities';
import {
  hasFullAccess,
  profileProviderName,
  resolveForRun,
  usesBrowser,
  type AgentProfile,
  type AppPermissionDefault,
} from './agents';
import { connectionHost, mayAct } from './ai-services';
import type { AlertChannel } from './alerts';
import { appActionTalk, isOwnApp, knownAction } from './business-apps';
import { factCheckOf } from './data-change';
import type { McpServerConfig } from './integrations';
import { shown, t } from './language';
import { draftPlace, type OutlookAccount } from './outlook';
import { placesInWords } from './place-words';
import { nestedBelow, nestedSteps, type WorkflowLookup } from './nested';
import { secondOf } from './no-answer';
import { readableText } from './plain-condition';
import { messageTarget, siteOf } from './plain-steps';
import {
  conflictsIn,
  EVERYTHING,
  ownPrivacy,
  providerOf,
  privacyBelow,
  type Privacy,
} from './private-mode';
import { isSeenToRead } from './rehearsal';
import { opinionOn } from './second-opinion';
import { missingIn } from './unfinished';
import {
  classifyEdgeLabel,
  commandPublishes,
  NODE_KIND_META,
  programName,
  type Workflow,
  type WorkflowNode,
} from './workflow';

/** A step without a name. Shared files keep this text and the core compares it word
 * for word, so it stays as `step_name` in `reach.rs` has it: without the app. */
const kindName = ({ type }: WorkflowNode): string => NODE_KIND_META[type].label;

/** `sends`: it leaves this computer. `thinks`: an AI reads the texts. */
export type TouchGroup = 'sends' | 'changes' | 'reads' | 'thinks';

export interface Touch {
  group: TouchGroup;
  what: string;
  /** The names: services, programs, folders. */
  where: string[];
  /** Every step that does it waits for the person's yes first. */
  asks: boolean;
}

export interface TouchLabel {
  touches: Touch[];
  /** Names of saved keys that it signs in with. */
  keys: string[];
  /** What may leave this computer, when the whole workflow is looked at. */
  privacy?: Privacy;
  /** The steps that this choice refuses. */
  refused?: string[];
}

/** What is saved in this app and gives the names. */
export interface TouchNames {
  profiles: readonly AgentProfile[];
  servers?: readonly McpServerConfig[];
  channels?: readonly AlertChannel[];
  mailboxes?: readonly OutlookAccount[];
  /** The app-wide settings that profiles can follow. */
  permissionDefault?: AppPermissionDefault | null;
  abilities?: AppAbilities;
  lookup: WorkflowLookup;
  /** Whether this approval goes on by itself now, as the person agreed. */
  passes?: (workflowId: string, nodeId: string) => boolean;
  /** What may leave this computer for a workflow without its own choice. */
  privacy?: Privacy;
}

/** An approval that waits, or a step of a run above that waits for it. */
export interface Waiting {
  workflow: Workflow;
  /** The id of the step. */
  after: string;
  /** The steps that the run came to. Others may only wait for the answer. */
  done?: ReadonlySet<string>;
  /** The step does the same for more items after this one. */
  more?: boolean;
}

/** The end of a path is enough to know the folder. */
const folderName = (path: string): string => {
  if (path.includes('{{')) return shown('a folder that you choose');
  return path.split(/[/\\]/).filter(Boolean).at(-1) ?? path;
};

/** A path as it is, with its folder when it goes on from there. */
const placeOf = (path: string, folder: string): string =>
  /^(?:~|\/|[A-Za-z]:[\\/]|\\\\|\{\{|file:)/.test(path)
    ? path
    : t('{0} in {1}', [path, folder]);

type Add = (group: TouchGroup, what: string, where?: string) => void;

const whoIs = (profile: AgentProfile): string => {
  const { connection } = profile;
  const host = connection?.address?.trim() ? connectionHost(connection) : null;
  return `${profileProviderName(profile)}${host === null ? '' : ` (${host})`}`;
};

function thinks(profile: AgentProfile, add: Add): void {
  if (providerOf(profile).here)
    add('thinks', 'Asks an AI on this computer', whoIs(profile));
  else add('thinks', 'Gives texts to an AI', whoIs(profile));
}

function agentTouches(
  node: WorkflowNode,
  own: string,
  names: TouchNames,
  add: Add,
): void {
  const id = (node.config.agentProfileId ?? '').trim();
  const role = node.config.agentRole;
  const found = names.profiles.filter((p) =>
    id !== '' ? p.id === id : role !== undefined && p.role === role,
  );
  if (found.length === 0) {
    add('thinks', 'Asks an AI', shown('the one you choose'));
    add('changes', 'Can change files in', own);
  }
  // So can the one that does the step when the first one does not answer.
  const others = names.profiles.filter((one) => !mayAct(one.connection));
  const seconds = found.flatMap((one) => secondOf(one, others) ?? []);
  for (const saved of new Set([...found, ...seconds])) {
    const profile = resolveForRun(
      saved,
      names.permissionDefault ?? null,
      names.abilities ?? NO_ABILITIES,
    );
    // An AI can have a folder of its own, whatever the step says.
    const folder =
      profile.workingDirMode === 'node'
        ? own
        : profile.workingDirMode === 'profile' && profile.workingDir?.trim()
          ? folderName(profile.workingDir.trim())
          : shown('the folder that Orchevia started in');
    const { connection } = profile;
    const who = whoIs(profile);
    thinks(profile, add);
    if (hasFullAccess(profile))
      add('changes', 'Can do anything on this computer', t('through {0}', [who]));
    else if (connection?.files === 'read') add('reads', 'Reads files in', folder);
    else if (connection?.files !== 'none') add('changes', 'Can change files in', folder);
    if (usesBrowser(profile))
      add('sends', 'Uses your browser and the sites you are signed in to', who);
    if (mayAct(connection))
      add('sends', 'Can change things in the system of an agent', who);
    if (connection?.web === true) add('reads', 'Searches and reads the web', who);
    for (const app of connection?.apps ?? [])
      add('sends', 'Can use your apps', appName(app, names));
    for (const rule of profile.allowedTools ?? []) {
      const [, app = ''] = /^mcp__(.+?)(?:__|$)/.exec(rule) ?? [];
      if (app !== '' && !rule.startsWith(BROWSER_TOOL_RULE))
        add('sends', 'Can use your apps', app.replaceAll('_', ' '));
    }
  }
  // Those that check its answer only get the texts.
  for (const by of opinionOn(node)?.by ?? []) {
    const profile = names.profiles.find((one) => one.id === by);
    if (profile === undefined) add('thinks', 'Asks an AI', 'the one you choose');
    else thinks(profile, add);
  }
}

const appName = (id: string | undefined, names: TouchNames): string =>
  names.servers?.find((server) => server.id === id)?.name ??
  shown('an app that you choose');

/** It goes to the person's own mailbox, and no further without them. */
const DRAFTS = 'Writes reply drafts, which only you can send, into';

/** The whole address is one answer from the start of the run. */
const GIVEN = /^\{\{\s*input\.[\w-]+\s*\}\}$/;

function stepTouches(
  node: WorkflowNode,
  folder: string,
  names: TouchNames,
  /** The workflow itself, not one that another workflow fills in. */
  top: boolean,
  add: Add,
): void {
  const { config } = node;
  // A run stops before it does anything.
  if (missingIn(node) !== undefined) return;
  const harmless = isSeenToRead(node);
  // The workflow says so itself, and nobody checked it.
  const said = !harmless && config.onlyReads === true;
  switch (node.type) {
    case 'agent':
      return agentTouches(node, folder, names, add);
    case 'message': {
      if (config.draft !== undefined)
        return add('sends', DRAFTS, draftPlace(config.draft, names.mailboxes));
      const to = messageTarget(config);
      if (to === 'inbox') return add('changes', 'Writes to', 'your Inbox');
      const channel = names.channels?.find((one) => one.id === to)?.name;
      return add(
        'sends',
        'Sends messages to',
        channel ??
          (to === ''
            ? shown('where you get your alerts')
            : shown('a service that you choose')),
      );
    }
    case 'file': {
      const { action = 'read', path = '', replace } = config.file ?? {};
      const where =
        path.trim() === ''
          ? shown('a file that you choose')
          : placeOf(path.trim(), folder);
      if (action === 'list') return add('reads', 'Lists the files of', where);
      if (action === 'read') return add('reads', 'Reads the file', where);
      if (action === 'invoice') {
        const earlier = config.file?.invoice?.earlier?.trim() ?? '';
        if (earlier !== '') add('reads', 'Reads the file', placeOf(earlier, folder));
        return add('reads', 'Reads e-invoices from', where);
      }
      return add(
        'changes',
        action === 'add'
          ? 'Adds to the file'
          : action === 'record'
            ? 'Adds new records to the table'
            : action === 'makeInvoice'
              ? 'Saves a new e-invoice as'
              : replace === true
                ? 'Replaces the file'
                : 'Saves a new file',
        where,
      );
    }
    case 'data': {
      for (const { from = 'text', text = '' } of factCheckOf(config.data)?.sources ??
        []) {
        const path = text.trim();
        if (from === 'file')
          add(
            'reads',
            'Reads the file',
            path === '' ? shown('a file that you choose') : placeOf(path, folder),
          );
        if (from === 'folder')
          add(
            'reads',
            'Reads the files of',
            path === '' ? shown('a folder that you choose') : placeOf(path, folder),
          );
        if (from === 'mail')
          add('reads', 'Reads mails in', shown('the mailbox that starts this workflow'));
      }
      return;
    }
    case 'http': {
      if (config.appAction !== undefined) {
        const known = knownAction(config.appAction);
        const app = known?.app.name ?? shown('an app that you choose');
        if (known?.deed.file !== undefined)
          add(
            'changes',
            'Saves files into',
            config.appAction.fields.folder?.trim() || folder,
          );
        switch (appActionTalk(config.appAction)) {
          case 'sends':
            return known !== null && isOwnApp(known.app)
              ? add('sends', 'Answers people on', shown('the service they wrote on'))
              : add('sends', 'Sends messages to', app);
          case 'handsOver':
            return add('changes', 'Hands conversations over to', shown('you'));
          case 'reads':
            return add('reads', 'Reads conversations on', shown('this computer'));
          case null:
            break;
        }
        return known?.deed.reads === true
          ? add('reads', 'Reads from', app)
          : add('sends', 'Creates or changes something in', app);
      }
      if (config.website !== undefined) {
        const name = config.website.name.trim();
        const which = name === '' ? shown('an export that you choose') : `“${name}”`;
        return add('reads', 'Reads the website you showed as', which);
      }
      const invoice = (config.http?.invoice ?? '').trim();
      if (invoice !== '') add('reads', 'Reads the file', placeOf(invoice, folder));
      // The address itself, never the name of a service that a file can claim.
      const place = siteOf(config.http?.url ?? '');
      const where = place === '' ? shown('an address that you enter') : place;
      if (!harmless)
        return add(
          'sends',
          said ? 'Should only read, but can send to' : 'Sends data to',
          where,
        );
      // An address can carry texts out of the run too.
      const { url, query, headers } = config.http ?? {};
      if (
        top &&
        GIVEN.test((url ?? '').trim()) &&
        !JSON.stringify([query, headers]).includes('{{')
      )
        return add(
          'reads',
          'Reads from the web',
          shown('the address it is started with'),
        );
      return JSON.stringify([url, query, headers]).includes('{{')
        ? add('sends', 'Opens, with texts of this run in it,', where)
        : add('reads', 'Reads from the web', where);
    }
    case 'command': {
      const program =
        programName(config.executable ?? '') || shown('a program that you choose');
      if (harmless) return add('reads', 'Looks things up with', program);
      add(
        'changes',
        said ? 'Should only read, but can change things with' : 'Runs programs',
        program,
      );
      if (
        config.publishes === true ||
        commandPublishes(config.executable ?? '', config.args ?? [])
      )
        add('sends', 'Publishes with', program);
      return;
    }
    case 'mcp':
    case 'ticket': {
      const app = appName(config.mcpServerId, names);
      return harmless
        ? add('reads', 'Reads from your apps', app)
        : add('sends', said ? 'Should only read from' : 'Can use your apps', app);
    }
    case 'git':
      return harmless
        ? add('reads', 'Reads the history of', folder)
        : add('changes', 'Changes the Git repository in', folder);
    case 'github':
      return harmless
        ? add('reads', 'Reads from', 'GitHub')
        : add('sends', 'Writes on', 'GitHub');
    default:
      return;
  }
}

/** Where a run waits for the person: at the step itself, or in the workflow
 * that it runs. That one can also fail before it asks. */
type Stop = 'here' | 'below' | null;

/** The steps that come after `from`, up to those where the run waits. */
function reach(
  workflow: Workflow,
  from: readonly string[],
  stop: (node: WorkflowNode) => Stop,
): Set<string> {
  const reached = new Set(from);
  const open = [...from];
  const steps = new Map(workflow.nodes.map((node) => [node.id, node]));
  for (let id = open.pop(); id !== undefined; id = open.pop()) {
    const step = steps.get(id);
    const waits = step === undefined ? 'here' : stop(step);
    if (waits === 'here') continue;
    for (const edge of workflow.edges)
      if (
        edge.source === id &&
        !reached.has(edge.target) &&
        (waits === null || classifyEdgeLabel(edge.label) === 'failure')
      ) {
        reached.add(edge.target);
        open.push(edge.target);
      }
  }
  return reached;
}

/** A step that worked and that nothing follows: the run is done there. A way
 * for a failure is not taken then. */
const isLast = (workflow: Workflow, node: WorkflowNode): boolean =>
  !workflow.edges.some(
    (edge) =>
      edge.source === node.id &&
      ['success', 'true', 'false'].includes(classifyEdgeLabel(edge.label)),
  );

/** A step that can fail and that has no way for it: the run fails there. A
 * condition fails when it compares “N/A” with a number, for example. */
const endsIt = (workflow: Workflow, node: WorkflowNode): boolean =>
  !['start', 'end', 'approval'].includes(node.type) &&
  !workflow.edges.some(
    (edge) => edge.source === node.id && classifyEdgeLabel(edge.label) === 'failure',
  );

/** How a run can be over without another question. */
interface Over {
  done: boolean;
  failed: boolean;
}

const startOf = (workflow: Workflow): string[] =>
  workflow.nodes.filter((node) => node.type === 'start').map((node) => node.id);

/** Collects what the steps touch, each kind once. */
class Collector {
  private readonly found = new Map<string, Touch>();
  private readonly keys = new Set<string>();

  constructor(private readonly names: TouchNames) {}

  /** Whether the person is really asked at this step, or in the workflow that
   * it runs. */
  private readonly asksAt =
    (workflow: Workflow, above: readonly string[]) =>
    (node: WorkflowNode): Stop => {
      if (node.type === 'approval')
        return this.names.passes?.(workflow.id, node.id) === true ? null : 'here';
      // An empty list runs nothing, so nobody is asked.
      if (node.type !== 'workflow' || (node.config.forEach ?? '').trim() !== '')
        return null;
      const id = nestedSteps(workflow).find((one) => one.node.id === node.id)?.id;
      const levels = [...above, workflow.id];
      const next =
        id === undefined || levels.includes(id) ? undefined : this.names.lookup(id);
      return next === undefined || this.ends(next, levels) ? null : 'below';
    };

  /** Whether a run can come to its end without asking. */
  private ends(workflow: Workflow, above: readonly string[]): boolean {
    const asks = this.asksAt(workflow, above);
    const free = reach(workflow, startOf(workflow), asks);
    return workflow.nodes.some(
      (node) => free.has(node.id) && asks(node) === null && isLast(workflow, node),
    );
  }

  /** The steps from `first` on. With `only`, up to the next question. Returns
   * how the run can be over without one. */
  walk(
    one: Workflow,
    first: readonly string[],
    only: boolean,
    /** The workflow that the person starts, not one that another one runs. */
    top: boolean,
    asked = false,
    above: readonly string[] = [],
  ): Over {
    const waits = this.asksAt(one, above);
    const free = reach(one, first, waits);
    const all = reach(one, first, () => null);
    const below = new Map(nestedSteps(one).map(({ node, id }) => [node.id, id]));
    const root = one.defaults?.repoDir?.trim() ?? '';
    const folder = root === '' ? shown('the folder of the run') : folderName(root);
    const over: Over = { done: false, failed: false };
    for (const node of one.nodes) {
      const isFree = free.has(node.id);
      if (only && !isFree) continue;
      const asks = asked || (!isFree && all.has(node.id));
      const own = node.config.workingDir?.trim() ?? '';
      const add: Add = (group, what, where) => {
        // `Result {{run.date}}.md` as Result (date of the run).md
        const place = ['file', 'data'].includes(node.type)
          ? readableText(one, where ?? '', kindName)
          : where;
        this.add(group, what, place, asks);
      };
      stepTouches(node, own === '' ? folder : folderName(own), this.names, top, add);
      const key = node.type === 'http' ? node.config.http?.auth?.key : undefined;
      if (key !== undefined && key !== '') this.keys.add(key);
      const goesOn = waits(node) === null;
      const id = below.get(node.id);
      if (id !== undefined && ![...above, one.id].includes(id)) {
        const next = this.names.lookup(id);
        if (next === undefined)
          add('sends', 'Can do anything through', shown('a workflow that is not here'));
        else this.walk(next, startOf(next), only, false, asks, [...above, one.id]);
      }
      if (isFree && goesOn && isLast(one, node)) over.done = true;
      if (isFree && endsIt(one, node)) over.failed = true;
    }
    return over;
  }

  private add(
    group: TouchGroup,
    what: string,
    where: string | undefined,
    asks: boolean,
  ): void {
    const known = this.found.get(`${group} ${what}`);
    if (known === undefined) {
      const names = where === undefined ? [] : [where];
      this.found.set(`${group} ${what}`, { group, what, where: names, asks });
      return;
    }
    known.asks &&= asks;
    if (where !== undefined && !known.where.includes(where)) known.where.push(where);
  }

  label(): TouchLabel {
    const order: TouchGroup[] = ['sends', 'changes', 'reads', 'thinks'];
    return {
      touches: [...this.found.values()].sort(
        (a, b) => order.indexOf(a.group) - order.indexOf(b.group),
      ),
      keys: [...this.keys],
    };
  }
}

/** What a workflow and those that it runs can touch. */
export function touchLabel(workflow: Workflow, names: TouchNames): TouchLabel {
  const found = new Collector(names);
  found.walk(workflow, startOf(workflow), false, true);
  const privacy = ownPrivacy(workflow) ?? names.privacy ?? EVERYTHING;
  const below = [...nestedBelow(workflow, names.lookup).values()];
  const chosen = privacyBelow(privacy, below, names.privacy ?? EVERYTHING);
  const refused = [workflow, ...below].flatMap((one) =>
    conflictsIn(chosen.get(one.id) ?? privacy, one, {
      profiles: names.profiles.map((profile) =>
        resolveForRun(
          profile,
          names.permissionDefault ?? null,
          names.abilities ?? NO_ABILITIES,
        ),
      ),
      ...(names.servers && { servers: names.servers }),
    }).map(({ node }) => node.label?.trim() || node.id),
  );
  return { ...found.label(), privacy, refused: [...new Set(refused)] };
}

/**
 * What a yes sets in motion, up to the next question: the steps after the
 * approval, and when its run is done, what comes next in the runs above it.
 */
export function touchesAfter(waiting: readonly Waiting[], names: TouchNames): TouchLabel {
  const found = new Collector(names);
  let inside: Workflow | undefined;
  let over: Over = { done: true, failed: false };
  for (const [level, { workflow, after, done, more }] of waiting.entries()) {
    // The next item does the same from its beginning.
    if (more === true && inside !== undefined && over.done) {
      const next = found.walk(inside, startOf(inside), true, false);
      over = { done: next.done, failed: over.failed || next.failed };
    }
    if (!over.done && !over.failed) break;
    const edges = workflow.edges.filter(
      ({ source, target }) =>
        source === after || (done?.has(source) === true && !done.has(target)),
    );
    // A run that did not work leads only to the ways for a failure.
    const next = edges.filter(
      ({ source, label }) =>
        source !== after || over.done || classifyEdgeLabel(label) === 'failure',
    );
    const lost =
      over.failed &&
      !edges.some(
        ({ source, label }) => source === after && classifyEdgeLabel(label) === 'failure',
      );
    const then =
      next.length > 0
        ? found.walk(
            workflow,
            next.map((edge) => edge.target),
            true,
            level === waiting.length - 1,
          )
        : { done: over.done, failed: false };
    over = { done: then.done, failed: then.failed || lost };
    inside = workflow;
  }
  return found.label();
}

/** The workflow of a template with the AI that the person chose for each role. */
export const withRoles = (
  workflow: Workflow,
  roles: Record<string, string> | undefined,
): Workflow => ({
  ...workflow,
  nodes: workflow.nodes.map((node) => {
    const agentProfileId = roles?.[node.config.agentRole ?? ''];
    return node.type === 'agent' && agentProfileId !== undefined
      ? { ...node, config: { ...node.config, agentProfileId } }
      : node;
  }),
});

export const TOUCH_TITLES: Record<TouchGroup, string> = {
  sends: 'Leaves this computer',
  changes: 'Changes on this computer',
  reads: 'Only reads',
  thinks: 'AI that reads the texts',
};

/** The label in one line, for a place with little room. */
export function touchLine({ touches }: TouchLabel): string {
  const of = (group: TouchGroup): Touch[] => touches.filter((one) => one.group === group);
  const drafts = of('sends').some((one) => one.what === DRAFTS);
  const sends = of('sends').filter((one) => one.what !== DRAFTS);
  const outside = sends.length > 0;
  const parts = [
    ...(outside
      ? [
          sends.every((one) => one.asks)
            ? 'Sends something out only after your yes'
            : 'Sends something out',
        ]
      : []),
    ...(drafts ? ['writes drafts into your mailbox'] : []),
    ...(of('changes').length > 0 ? ['changes something on this computer'] : []),
    ...(of('thinks').length > 0
      ? [
          t('{0} reads the texts', [
            placesInWords(of('thinks').flatMap((one) => one.where)),
          ]),
        ]
      : []),
  ];
  if (parts.length === 0)
    return of('reads').length > 0 ? 'It only reads' : 'It touches nothing';
  return capital(parts.map((part) => shown(part)).join(' · '));
}

/** What it does, in one sentence: `Sends messages to Team, then runs …`. */
export function touchSentence(label: TouchLabel): string {
  const acts = label.touches.filter(
    ({ group }) => group === 'sends' || group === 'changes',
  );
  const listed = acts.length > 0 ? acts : label.touches;
  if (listed.length === 0) return 'the run goes on. Nothing is sent or changed.';
  const parts = listed.map(({ what, where }) => {
    const words = shown(what);
    return [words.charAt(0).toLowerCase() + words.slice(1), where.join(', ')]
      .join(' ')
      .trim();
  });
  return `${parts.join('; ')}.`;
}
