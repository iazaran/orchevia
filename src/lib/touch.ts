/**
 * What a workflow can touch, by name: a label like the one on food. It is read
 * from the steps, without running anything and without an AI. In doubt it says
 * more, never less.
 */
import { BROWSER_TOOL_RULE, type AppAbilities, NO_ABILITIES } from './abilities';
import {
  hasFullAccess,
  profileProviderName,
  resolveForRun,
  usesBrowser,
  type AgentProfile,
  type AppPermissionDefault,
} from './agents';
import { connectionHost, staysHere } from './ai-services';
import type { AlertChannel } from './alerts';
import type { McpServerConfig } from './integrations';
import { nestedSteps, type WorkflowLookup } from './nested';
import { siteOf } from './plain-steps';
import { shownReason } from './rehearsal';
import {
  commandPublishes,
  programName,
  type Workflow,
  type WorkflowNode,
} from './workflow';

/** `sends`: it leaves this computer. `thinks`: an AI reads along. */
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
}

/** What is saved in this app and gives the names. */
export interface TouchNames {
  profiles: readonly AgentProfile[];
  servers?: readonly McpServerConfig[];
  channels?: readonly AlertChannel[];
  /** The app-wide settings that profiles can follow. */
  permissionDefault?: AppPermissionDefault | null;
  abilities?: AppAbilities;
  lookup: WorkflowLookup;
}

/** The end of a path is enough to know the folder. */
const folderName = (path: string): string => {
  if (path.includes('{{')) return 'a folder that you choose';
  return path.split(/[/\\]/).filter(Boolean).at(-1) ?? path;
};

type Add = (group: TouchGroup, what: string, where?: string) => void;

function agentTouches(
  node: WorkflowNode,
  folder: string,
  names: TouchNames,
  add: Add,
): void {
  const id = (node.config.agentProfileId ?? '').trim();
  const role = node.config.agentRole;
  const found = names.profiles.filter((p) =>
    id !== '' ? p.id === id : role !== undefined && p.role === role,
  );
  if (found.length === 0) {
    add('thinks', 'Asks an AI', 'the one you choose');
    add('changes', 'Can change files in', folder);
  }
  for (const saved of found) {
    const profile = resolveForRun(
      saved,
      names.permissionDefault ?? null,
      names.abilities ?? NO_ABILITIES,
    );
    const { connection } = profile;
    const host = connection?.address?.trim() ? connectionHost(connection) : null;
    const who = `${profileProviderName(profile)}${host === null ? '' : ` (${host})`}`;
    if (profile.adapter === 'direct' && connection && staysHere(connection))
      add('thinks', 'Asks an AI on this computer', who);
    else add('thinks', 'Gives texts to an AI', who);
    if (hasFullAccess(profile))
      add('changes', 'Can do anything on this computer', `through ${who}`);
    else if (connection?.files === 'read') add('reads', 'Reads files in', folder);
    else if (connection?.files !== 'none') add('changes', 'Can change files in', folder);
    if (usesBrowser(profile))
      add('sends', 'Uses your browser and the sites you are signed in to', who);
    if (connection?.web === true) add('reads', 'Searches and reads the web', who);
    for (const app of connection?.apps ?? [])
      add('sends', 'Can use your apps', appName(app, names));
    for (const rule of profile.allowedTools ?? []) {
      const [, app = ''] = /^mcp__(.+?)(?:__|$)/.exec(rule) ?? [];
      if (app !== '' && !rule.startsWith(BROWSER_TOOL_RULE))
        add('sends', 'Can use your apps', app.replaceAll('_', ' '));
    }
  }
}

const appName = (id: string | undefined, names: TouchNames): string =>
  names.servers?.find((server) => server.id === id)?.name ?? 'an app that you choose';

function stepTouches(
  node: WorkflowNode,
  folder: string,
  names: TouchNames,
  add: Add,
): void {
  const { config } = node;
  const harmless = shownReason(node, undefined) === null;
  switch (node.type) {
    case 'agent':
      return agentTouches(node, folder, names, add);
    case 'message': {
      const to = config.sendTo;
      if (to === 'inbox') return add('changes', 'Writes to', 'your Inbox');
      const channel = names.channels?.find((one) => one.id === to)?.name;
      return add(
        'sends',
        'Sends messages to',
        channel ??
          (to === undefined ? 'where you get your alerts' : 'a service that you choose'),
      );
    }
    case 'file': {
      const { action = 'read', path = '' } = config.file ?? {};
      const where = path.trim() || 'a file that you choose';
      if (action === 'list') return add('reads', 'Lists the files of', where);
      if (action === 'read') return add('reads', 'Reads the file', where);
      return add(
        'changes',
        action === 'add' ? 'Adds to the file' : 'Saves the file',
        where,
      );
    }
    case 'http': {
      // The address itself, never the name of a service that a file can claim.
      const place = siteOf(config.http?.url ?? '');
      const where = place === '' ? 'an address that you enter' : place;
      if (!harmless) return add('sends', 'Sends data to', where);
      // An address can carry texts out of the run too.
      const { url, query, headers } = config.http ?? {};
      return JSON.stringify([url, query, headers]).includes('{{')
        ? add('sends', 'Asks, with texts of this run,', where)
        : add('reads', 'Reads from the web', where);
    }
    case 'command': {
      const program = programName(config.executable ?? '') || 'a program that you choose';
      if (harmless) return add('reads', 'Looks things up with', program);
      add('changes', 'Runs programs', program);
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
        : add('sends', 'Can use your apps', app);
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

/** The steps that come after `from`. With `free`, only those that can run
 * before the person said yes to anything. */
function reach(workflow: Workflow, from: readonly string[], free: boolean): Set<string> {
  const reached = new Set(from);
  const open = [...from];
  const kinds = new Map(workflow.nodes.map((node) => [node.id, node.type]));
  for (let id = open.pop(); id !== undefined; id = open.pop()) {
    if (free && kinds.get(id) === 'approval') continue;
    for (const edge of workflow.edges)
      if (edge.source === id && !reached.has(edge.target)) {
        reached.add(edge.target);
        open.push(edge.target);
      }
  }
  return reached;
}

/**
 * What a workflow and those that it runs can touch. With `after`, only what
 * follows this approval, up to the next one.
 */
export function touchLabel(
  workflow: Workflow,
  names: TouchNames,
  after?: string,
): TouchLabel {
  const found = new Map<string, Touch>();
  const keys = new Set<string>();
  const walk = (one: Workflow, asked: boolean, above: readonly string[]): void => {
    const first =
      after !== undefined && above.length === 0
        ? one.edges.filter((edge) => edge.source === after).map((edge) => edge.target)
        : one.nodes.filter((node) => node.type === 'start').map((node) => node.id);
    const free = reach(one, first, true);
    const all = reach(one, first, false);
    const below = new Map(nestedSteps(one).map(({ node, id }) => [node.id, id]));
    const root = one.defaults?.repoDir?.trim() ?? '';
    const folder = root === '' ? 'the folder of the run' : folderName(root);
    for (const node of one.nodes) {
      if (after !== undefined && above.length === 0 && !free.has(node.id)) continue;
      const asks = asked || (!free.has(node.id) && all.has(node.id));
      const own = node.config.workingDir?.trim() ?? '';
      const add: Add = (group, what, where) => {
        const known = found.get(`${group} ${what}`);
        if (known === undefined)
          found.set(`${group} ${what}`, {
            group,
            what,
            where: where === undefined ? [] : [where],
            asks,
          });
        else {
          known.asks &&= asks;
          if (where !== undefined && !known.where.includes(where))
            known.where.push(where);
        }
      };
      stepTouches(node, own === '' ? folder : folderName(own), names, add);
      const key = node.type === 'http' ? node.config.http?.auth?.key : undefined;
      if (key !== undefined && key !== '') keys.add(key);
      const id = below.get(node.id);
      const next = id === undefined ? undefined : names.lookup(id);
      if (next !== undefined && id !== undefined && ![...above, one.id].includes(id))
        walk(next, asks, [...above, one.id]);
    }
  };
  walk(workflow, false, []);
  const order: TouchGroup[] = ['sends', 'changes', 'reads', 'thinks'];
  return {
    touches: [...found.values()].sort(
      (a, b) => order.indexOf(a.group) - order.indexOf(b.group),
    ),
    keys: [...keys],
  };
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
  thinks: 'AI that reads along',
};

/** The label in one line, for a place with little room. */
export function touchLine({ touches }: TouchLabel): string {
  const of = (group: TouchGroup): Touch[] => touches.filter((one) => one.group === group);
  const sends = of('sends');
  const outside = sends.length > 0;
  const parts = [
    ...(outside
      ? [
          sends.every((one) => one.asks)
            ? 'Sends something out only after your yes'
            : 'Sends something out',
        ]
      : []),
    ...(of('changes').length > 0 ? ['changes something on this computer'] : []),
    ...(of('thinks').length > 0
      ? [
          `${of('thinks')
            .flatMap((one) => one.where)
            .join(', ')} reads along`,
        ]
      : []),
  ];
  if (parts.length === 0)
    return of('reads').length > 0 ? 'It only reads' : 'It touches nothing';
  const text = parts.join(' · ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** What it does, in one sentence: `Sends messages to Team, then runs …`. */
export function touchSentence(label: TouchLabel): string {
  const acts = label.touches.filter(
    ({ group }) => group === 'sends' || group === 'changes',
  );
  const shown = acts.length > 0 ? acts : label.touches;
  if (shown.length === 0) return 'the run goes on. Nothing is sent or changed.';
  const parts = shown.map(({ what, where }) =>
    [what.charAt(0).toLowerCase() + what.slice(1), where.join(', ')].join(' ').trim(),
  );
  return `${parts.join('; ')}.`;
}
