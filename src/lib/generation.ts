/**
 * Generation, template, and memory types (mirror of `orchevia-core`
 * generation/templates/memory).
 */

import { appActionTitle } from './business-apps';
import { fileText } from './file-step';
import { gitText, githubText } from './git-words';
import { dataChangeText, messageTarget, waitText } from './plain-steps';
import { replyDraftText } from './outlook';
import type { TemplateSource } from './template-source';
import { websiteText } from './web-export';
import {
  BUILTIN_ADAPTERS,
  applySupportedSessions,
  type AdapterKind,
  type CliAdapter,
  isCliAdapter,
  type AgentProfile,
  roleLabel,
} from './agents';
import type { Backend } from './backend';
import { READER_ROLE } from './first-result';
import { TICKET_TOOLS, mayBeSameService, type McpServerConfig } from './integrations';
import { nestedBelow, nestedSaveProblem } from './nested';
import type { TemplateStart } from './template-start';
import { trimLikeRust } from './trim';
import {
  issueLine,
  commandArgv,
  comparisonJson,
  isValidInputName,
  NODE_KIND_META,
  type NodeConfig,
  type StoredWorkflow,
  type ValidationIssue,
  type Workflow,
  type WorkflowNode,
} from './workflow';

export type GenerationStage = 'context' | 'tools' | 'model' | 'validating' | 'correcting';
export type GenerationEvent = GenerationStage | 'output';
export interface GenerationControl {
  requestId: string;
  onProgress: (event: GenerationEvent) => void;
}

export interface GenerationPreview {
  generationId: string;
  proposalName: string;
  explanation: string;
  workflow: Workflow;
  issues: ValidationIssue[];
  unavailable: string[];
  riskLabels: string[];
  riskyNodes: string[];
  blocking: string[];
  repairs: string[];
  setupNeeded: string[];
  unmappedRoles: string[];
  /** Tool names discovered for this proposal. Never pick by server count. */
  mcpTools?: Record<string, string[]>;
  mcpSources?: McpServerConfig[];
  stepRoles?: Record<string, string>;
  /** The saved workflow a step asks for, by name. */
  stepWorkflows?: Record<string, string>;
  dependencies?: Record<
    string,
    {
      requiresFiles?: string[];
      createsFiles?: string[];
      requiresCommands?: string[];
      requiredTools?: string[];
      publishes?: boolean;
    }
  >;
}

export type AppDiscovery = Pick<GenerationPreview, 'mcpSources' | 'mcpTools'>;

export function sameApp(a: McpServerConfig, b: McpServerConfig): boolean {
  return (
    a.id === b.id &&
    a.name === b.name &&
    a.command === b.command &&
    a.enabled === b.enabled &&
    a.args.length === b.args.length &&
    a.args.every((arg, i) => arg === b.args[i])
  );
}

export function checkedApp(preview: AppDiscovery, app: McpServerConfig): boolean {
  return (
    app.enabled &&
    Object.hasOwn(preview.mcpTools ?? {}, app.id) &&
    !!preview.mcpSources?.some((source) => sameApp(source, app))
  );
}

/** A check starts the approved server and lists tools. Never invoke a tool. */
export async function discoverApp(
  backend: Pick<Backend, 'listMcpServers' | 'mcpListTools'>,
  app: McpServerConfig,
  discovery: AppDiscovery,
  refreshConnections: () => Promise<void>,
): Promise<AppDiscovery> {
  if (!app.enabled || !(await backend.listMcpServers()).some((s) => sameApp(app, s))) {
    await refreshConnections();
    throw new Error('This app changed. Review the available connections and try again.');
  }
  const tools = await backend.mcpListTools(app.id);
  return {
    mcpTools: { ...discovery.mcpTools, [app.id]: tools.map((tool) => tool.name) },
    mcpSources: [
      ...(discovery.mcpSources ?? []).filter((source) => source.id !== app.id),
      app,
    ],
  };
}

export function matchingApps(
  node: WorkflowNode,
  preview: AppDiscovery,
  servers: readonly McpServerConfig[],
): McpServerConfig[] {
  const tools = preview.mcpTools;
  if (!tools || (node.type !== 'ticket' && node.type !== 'mcp')) return [];
  return servers.filter((server) => {
    if (!checkedApp(preview, server)) return false;
    const names = tools[server.id] ?? [];
    return node.type === 'ticket'
      ? TICKET_TOOLS.some((name) => names.includes(name))
      : !!node.config.mcpTool && names.includes(node.config.mcpTool);
  });
}

/** What a draft can use of the person's own setup, in one sentence. */
export function draftSources(
  servers: readonly McpServerConfig[],
  workflows: readonly StoredWorkflow[],
): string {
  const count = (n: number, one: string): string =>
    `${String(n)} ${one}${n === 1 ? '' : 's'}`;
  const apps = servers.filter((server) => server.enabled).length;
  const parts = [
    ...(apps > 0 ? [count(apps, 'connected app')] : []),
    ...(workflows.length > 0 ? [count(workflows.length, 'saved workflow')] : []),
  ];
  const uses =
    parts.length === 0
      ? 'The draft can use the programs on this computer.'
      : `The draft can use your ${parts.join(' and ')}, and the programs on this computer.`;
  return apps > 0 ? uses : `${uses} Apps you connect in Settings → Apps are used too.`;
}

/** The saved workflows with this name. Same comparison as in `draft_context.rs`. */
export function workflowsNamed(
  name: string,
  workflows: readonly StoredWorkflow[],
): StoredWorkflow[] {
  const key = (text: string): string =>
    trimLikeRust(text)
      .replace(/\p{White_Space}+/gu, ' ')
      .replace(/\p{Cc}/gu, '')
      .toLowerCase();
  return workflows.filter((w) => key(w.name) === key(name));
}

/**
 * What a draft can already connect by itself: the only checked app that offers
 * the tool of a step, and the saved workflow a step names. The review shows
 * each one, and the person can change it. Two matching apps are never decided
 * here, as they may be two accounts. The same goes for an app that did not
 * answer and may be another account of the found one.
 */
export function suggestedPicks(
  preview: GenerationPreview,
  servers: readonly McpServerConfig[],
  workflows: readonly StoredWorkflow[],
  base: Workflow | null,
): Map<string, string> {
  const locked = new Set(base?.nodes.map((n) => n.id));
  const picks = new Map<string, string>();
  for (const node of preview.workflow.nodes) {
    if (locked.has(node.id)) continue;
    if (node.type === 'workflow') {
      const names = preview.stepWorkflows ?? {};
      const name = Object.hasOwn(names, node.id) ? names[node.id] : undefined;
      const named = name === undefined ? [] : workflowsNamed(name, workflows);
      const [found] = named;
      if (found === undefined || named.length > 1) continue;
      const step = { ...node, config: { ...node.config, workflowId: found.id } };
      const problem = nestedSaveProblem(
        { ...preview.workflow, nodes: [...(base?.nodes ?? []), step] },
        (id) => workflows.find((w) => w.id === id)?.definition,
      );
      if (problem === null) picks.set(node.id, found.id);
      continue;
    }
    const [app, ...more] = matchingApps(node, preview, servers);
    if (app === undefined || more.length > 0) continue;
    const other = servers.some(
      (s) => s.enabled && !checkedApp(preview, s) && mayBeSameService(app, s),
    );
    if (!other) picks.set(node.id, app.id);
  }
  return picks;
}

function roleMappingMessage(role: string): string {
  return `No AI does the work '${role}' yet.`;
}

/** Derive the approval view from the original on each change. Resetting a pick
 * restores both its initial binding and any compatible session settings. */
export function reviewAssignments(
  original: GenerationPreview,
  picks: ReadonlyMap<string, string>,
  drafter: AgentProfile | undefined,
  profiles: AgentProfile[],
  servers: readonly McpServerConfig[],
  base: Workflow | null,
  saved: readonly StoredWorkflow[] = [],
): GenerationPreview {
  const workflow = structuredClone(original.workflow);
  const locked = new Set(base?.nodes.map((n) => n.id));
  const connected = new Set<string>();
  const blocking = original.blocking.filter(
    (message) =>
      !original.unmappedRoles.some((role) => roleMappingMessage(role) === message),
  );
  const roleMessages = new Set(
    original.unmappedRoles
      .filter(
        (role) =>
          !workflow.nodes.some(
            (n) =>
              locked.has(n.id) && n.config.agentRole === role && !n.config.agentProfileId,
          ),
      )
      .map(roleMappingMessage),
  );
  const repairs = [...original.repairs];
  const assigned: WorkflowNode[] = [];
  for (const node of workflow.nodes) {
    if (locked.has(node.id)) continue;
    const pick = picks.get(node.id);
    if (node.type === 'agent') {
      const role = node.config.agentRole;
      // The program, service and access of a custom CLI or an AI service
      // belong to its saved profile. Reuse it for a missing role, never clone its permissions.
      const fallback =
        role !== undefined &&
        original.unmappedRoles.includes(role) &&
        drafter !== undefined &&
        !isCliAdapter(drafter.adapter)
          ? drafter.id
          : undefined;
      const id = pick ?? fallback ?? node.config.agentProfileId;
      if (id === undefined) continue;
      if (!profiles.some((p) => p.id === id)) {
        blocking.push(`${node.label ?? node.id} needs an AI. Choose another one.`);
        continue;
      }
      node.config.agentProfileId = id;
      delete node.config.agentRole;
      assigned.push(node);
    } else if (pick && (node.type === 'mcp' || node.type === 'ticket')) {
      if (!matchingApps(node, original, servers).some((s) => s.id === pick)) {
        blocking.push(
          `Choose an available app for ${node.label ?? node.id} or leave it for later.`,
        );
        continue;
      }
      node.config.mcpServerId = pick;
      connected.add(node.id);
    } else if (pick && node.type === 'workflow') {
      if (!saved.some((w) => w.id === pick)) {
        blocking.push(
          `Choose a saved workflow for ${node.label ?? node.id} or leave it for later.`,
        );
        continue;
      }
      node.config.workflowId = pick;
      connected.add(node.id);
    }
  }
  for (const name of applySupportedSessions({ ...workflow, nodes: assigned }, profiles))
    repairs.push(
      `${name} starts without the earlier conversation, because this AI cannot go on with one.`,
    );
  const pending = original.unmappedRoles.filter((role) =>
    workflow.nodes.some(
      (n) => !locked.has(n.id) && n.type === 'agent' && n.config.agentRole === role,
    ),
  );
  const choiceIssues = original.issues.filter((i) =>
    [
      'ticket-server-required',
      'mcp-server-required',
      'nested-workflow-required',
    ].includes(i.code),
  );
  const setupNeeded = original.setupNeeded.filter((message) => {
    const matching = choiceIssues.filter(
      (i) => issueLine(original.workflow, i) === message,
    );
    return (
      !matching.length || matching.some((i) => !i.nodeId || !connected.has(i.nodeId))
    );
  });
  return {
    ...original,
    workflow,
    blocking,
    repairs,
    setupNeeded,
    unmappedRoles: pending,
    unavailable: original.unavailable.filter((m) => !roleMessages.has(m)),
  };
}

/** Keep the first useful sentence visible; the complete explanation stays expandable. */
export function summarizeGenerationExplanation(explanation: string): string {
  const clean = explanation.replace(/\s+/g, ' ').trim();
  if (clean.length <= 220) return clean;
  const firstSentence = clean.match(/^.{1,220}?[.!?](?=\s|$)/)?.[0];
  const short = firstSentence ?? clean.slice(0, 200).trimEnd();
  return short.length < clean.length ? `${short}…` : short;
}

/** One `NAME` or `NAME=default value` per line (workflow inputs). */
export interface DeclaredInput {
  name: string;
  label?: string | undefined;
  default?: string | undefined;
  required: boolean;
}

export { isValidInputName };

/** Parse the generator inputs box. Returns inputs + per-line problems. */
export function parseInputDeclarations(text: string): {
  inputs: DeclaredInput[];
  problems: string[];
} {
  const inputs: DeclaredInput[] = [];
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const rawLine of text.split('\n')) {
    const line = rawLine.trim();
    if (line === '' || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    const name = (eq < 0 ? line : line.slice(0, eq)).trim();
    const def = eq < 0 ? undefined : line.slice(eq + 1).trim();
    if (!isValidInputName(name)) {
      problems.push(
        `'${name}': use 1-64 chars of letters/digits/_/-, starting with a letter or underscore.`,
      );
      continue;
    }
    if (seen.has(name)) {
      problems.push(`'${name}' declared twice — keeping the first.`);
      continue;
    }
    seen.add(name);
    inputs.push({
      name,
      default: def === undefined || def === '' ? undefined : def,
      required: def === undefined || def === '',
    });
  }
  return { inputs, problems };
}

/** The desktop limit covers the complete request, including any repair. */
export function generationRequest(
  goal: string,
  inputs: readonly DeclaredInput[],
  mode: AssistanceMode | null,
  repair?: string | null,
  /** How it starts (`startForDraft`), for a new workflow. */
  start = '',
): string {
  let request = goal.trim();
  if (mode === 'repair')
    request = `Repair this workflow so that the failed run works next time.${
      request === '' ? '' : `\n\nWhat the person knows about it: ${request}`
    }`;
  else if (!request && mode !== null) {
    request =
      mode === 'arrange'
        ? 'Arrange this workflow for readability.'
        : 'Improve this workflow using repository instructions and relevant run evidence.';
  }
  if (inputs.length > 0 && mode === null) {
    const lines = inputs.map((d) =>
      d.default !== undefined ? `${d.name} (default: ${d.default})` : d.name,
    );
    request +=
      '\n\nAvailable workflow inputs — reference ONLY these' +
      (start === '' ? '' : ', and those that the start fills in as it says below,') +
      ' as {{input.NAME}} ' +
      'and declare each one you use in top-level "inputs": ' +
      lines.join(', ');
  }
  if (start !== '' && request !== '' && mode === null) request += `\n\n${start}`;
  if (repair) {
    request +=
      '\n\nRepair round: the previous proposal had these problems. Fix EVERY item and keep everything else valid:\n' +
      repair;
  }
  return request;
}

export interface WorkflowTemplate {
  id: string;
  version: number;
  name: string;
  description: string;
  category: string;
  workflow: Workflow;
  /** How its workflow can start by itself. The person decides. */
  start?: TemplateStart;
  /** The names of the made-up examples that come with a built-in one. */
  samples?: string[];
  /** The business apps that it can get its list from instead of a table file. */
  sources?: TemplateSource[];
}

export interface InstantiationPreview {
  workflow: Workflow;
  setupNeeded: string[];
  freshSessionSteps?: string[];
}

export interface Preference {
  key: string;
  scope: string;
  value: string | boolean | number | null;
  source: 'accepted' | 'manual' | 'suggested' | 'rejected';
  enabled: boolean;
  note: string;
}

export interface ProjectMemoryContext {
  scope: string;
  preferences: Preference[];
  text: string;
}

export interface EditObservation {
  scope: string;
  field: string;
  from: string;
  to: string;
}

export interface StoredGeneration {
  id: string;
  goal: string;
  generatorProfile: string;
  proposalJson: string;
  status: string;
  createdAt: string;
}

/**
 * Resolve which profile drafts a workflow for `adapter` without asking the
 * user to set anything up: prefer an explicit `workflowGenerator` profile for
 * that adapter, else any profile on the adapter, else `null` (caller creates
 * one).
 */
export function resolveGeneratorProfile(
  profiles: { id: string; adapter: string; role?: string | undefined }[],
  adapter: string,
): string | null {
  const byRole = profiles.find(
    (p) => p.adapter === adapter && p.role === 'workflowGenerator',
  );
  if (byRole !== undefined) return byRole.id;
  return profiles.find((p) => p.adapter === adapter)?.id ?? null;
}

export function isPendingSuggestion(p: Preference): boolean {
  return p.source === 'suggested' && p.enabled;
}

/** Describe the executable part of a proposed node for human preview. */
export function describeGeneratedStep(
  node: WorkflowNode,
  profiles: Pick<AgentProfile, 'id' | 'name' | 'adapter' | 'model'>[] = [],
): string {
  if (node.type === 'git') return gitText(node.config.gitOp);
  if (node.type === 'github') return githubText(node.config.githubOp);
  if (node.type === 'agent') {
    if (node.config.agentProfileId) {
      const profile = profiles.find((p) => p.id === node.config.agentProfileId);
      return profile
        ? `The AI “${profile.name}” (${profile.model ?? 'its usual model'})`
        : 'The AI of this step is not there. Choose another one.';
    }
    return node.config.agentRole === undefined
      ? 'No AI chosen yet'
      : `The AI for ${roleLabel(node.config.agentRole)}`;
  }
  if (node.type === 'ticket') return 'Ticket: ' + (node.config.ticketKey ?? 'missing');
  if (node.type === 'mcp') {
    const args = Object.entries(node.config.mcpArgs ?? {})
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([name, value]) => `${name}: ${value}`);
    return (
      'MCP tool: ' +
      (node.config.mcpTool ?? 'missing') +
      (args.length > 0 ? ' · ' + args.join(' · ') : '')
    );
  }
  if (node.type === 'workflow') {
    const values = Object.entries(node.config.workflowInputs ?? {})
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([name, value]) => `${name}: ${value}`);
    return [
      node.config.workflowId ? 'Runs another workflow' : 'Runs a workflow you choose',
      ...(node.config.forEach === undefined
        ? []
        : [
            `for each item of ${node.config.forEach}`,
            node.config.onItemFailure === 'continue'
              ? 'goes on when an item fails'
              : 'stops when an item fails',
          ]),
      ...values,
    ].join(' · ');
  }
  if (node.type === 'command') {
    const [executable, ...args] = commandArgv(node.config);
    return (
      (node.config.scriptFile === undefined ? 'CLI: ' : 'Script: ') +
      [
        node.config.executable === undefined && node.config.scriptFile === undefined
          ? 'missing'
          : (executable ?? 'missing'),
        ...args.map((arg) => (/\s|["']/.test(arg) || !arg ? JSON.stringify(arg) : arg)),
      ].join(' ')
    );
  }
  if (node.type === 'http' && node.config.appAction !== undefined) {
    const { appAction } = node.config;
    const account = appAction.account.trim();
    return `${appActionTitle(appAction)}${account === '' ? '' : ` · with the connection ${account}`}`;
  }
  if (node.type === 'http' && node.config.website !== undefined)
    return websiteText(node.config.website);
  if (node.type === 'http') {
    const { http } = node.config;
    return (
      `${(http?.method ?? 'get').toUpperCase()} ${http?.url ?? 'missing address'}` +
      (http?.auth ? ` · signs in with the key ${http.auth.key}` : '')
    );
  }
  if (node.type === 'data') return dataChangeText(node.config.data);
  if (node.type === 'file') {
    const { file } = node.config;
    return file === undefined
      ? fileText(file)
      : `${fileText(file)} (${file.path.trim()})`;
  }
  if (node.type === 'wait') return `Waits ${waitText(node.config.waitSecs ?? 0)}`;
  if (node.type === 'message' && node.config.draft !== undefined)
    return `${replyDraftText(node.config.draft)}: ${node.config.message ?? 'missing text'}`;
  if (node.type === 'message') {
    const to = messageTarget(node.config);
    const place =
      to === 'inbox'
        ? 'your Inbox'
        : to === ''
          ? 'your Inbox and services'
          : 'one of your services';
    return `To ${place}: ${node.config.message ?? 'missing text'}`;
  }
  if (node.type === 'approval') return 'Human approval';
  if (node.type === 'condition') return 'True / false decision';
  return '';
}

export type AssistanceMode = 'arrange' | 'optimize' | 'repair';
export interface WorkflowAssistance {
  workflowId: string;
  mode: AssistanceMode;
  /** The failed run that a repair is for. */
  runId?: string;
}

export function resolveAssistanceProfile(
  profiles: { id: string; adapter: string; role?: string | undefined }[],
  adapter: string,
): string | null {
  return (
    profiles.find((p) => p.adapter === adapter && p.role === 'workflowAssistance')?.id ??
    resolveGeneratorProfile(profiles, adapter)
  );
}

/** A reviewed proposal may replace only the exact workflow used to draft it. */
export function applyAssistancePreview(
  base: Workflow,
  current: Workflow,
  proposal: Workflow,
): Workflow {
  // The backend may return the same settings in another order.
  if (comparisonJson(base) !== comparisonJson(current))
    throw new Error(
      'The workflow changed since this proposal was drafted. Generate a fresh preview before applying.',
    );
  return { ...structuredClone(proposal), id: base.id };
}

export function assistanceRepoDir(workflow: Workflow): string {
  const root = workflow.defaults?.repoDir?.trim();
  if (root) return root;
  const directories = [
    ...new Set(
      workflow.nodes
        .map((n) => n.config.workingDir?.trim())
        .filter((dir): dir is string => Boolean(dir)),
    ),
  ];
  return directories.length === 1 ? (directories[0] ?? '') : '';
}

interface AssistanceChanges {
  summary: { field: string; text: string }[];
  details: { field: string; before: unknown; after: unknown }[];
}

/** A saved CLI command, model or permission may have changed during review. */
export function changedReviewedHelpers(
  workflow: Workflow,
  reviewed: readonly AgentProfile[],
  current: readonly AgentProfile[],
  base: Workflow | null = null,
): { id: string; step: string }[] {
  const changed: { id: string; step: string }[] = [];
  const unchanged = new Map(base?.nodes.map((n) => [n.id, n.config.agentProfileId]));
  const checked = new Set<string>();
  for (const node of workflow.nodes) {
    const id = node.config.agentProfileId;
    if (node.type !== 'agent' || !id || id === unchanged.get(node.id) || checked.has(id))
      continue;
    const before = reviewed.find((p) => p.id === id);
    const after = current.find((p) => p.id === id);
    if (!before || !after || comparisonJson(before) !== comparisonJson(after))
      changed.push({ id, step: node.label ?? node.id });
    checked.add(id);
  }
  return changed;
}

/**
 * The new steps whose saved workflow is not the reviewed one any more, or is
 * gone. The review warns about what that workflow does and needs.
 */
export function changedReviewedWorkflows(
  workflow: Workflow,
  reviewed: readonly StoredWorkflow[],
  current: readonly StoredWorkflow[],
  base: Workflow | null = null,
): { id: string; step: string; gone: boolean }[] {
  const content = (
    saved: readonly StoredWorkflow[],
    id: string,
  ): string | null | undefined => {
    const find = (wanted: string): Workflow | undefined =>
      saved.find((w) => w.id === wanted)?.definition;
    const found = find(id);
    if (found === undefined) return null;
    // Also what runs below it.
    const below = [...nestedBelow(found, find)].sort(([a], [b]) => (a < b ? -1 : 1));
    return comparisonJson([found, below]);
  };
  const before = new Set(base?.nodes.map((n) => n.id));
  return workflow.nodes.flatMap((node) => {
    const id = node.config.workflowId;
    if (node.type !== 'workflow' || !id || before.has(node.id)) return [];
    const now = content(current, id);
    return now !== null && now === content(reviewed, id)
      ? []
      : [{ id: node.id, step: node.label ?? node.id, gone: now === null }];
  });
}

/** Keep the review grounded in the proposed workflow, including its exact settings. */
export function assistanceChanges(base: Workflow, proposed: Workflow): AssistanceChanges {
  const result: AssistanceChanges = { summary: [], details: [] };
  const add = (
    field: string,
    before: unknown,
    after: unknown,
    text?: string,
  ): boolean => {
    if (comparisonJson(before) === comparisonJson(after)) return false;
    result.details.push({ field, before: before ?? null, after: after ?? null });
    if (text !== undefined) result.summary.push({ field, text });
    return true;
  };
  add('name', base.name, proposed.name, `Rename the workflow to “${proposed.name}”`);
  add('inputs', base.inputs ?? [], proposed.inputs ?? [], 'Change workflow inputs');
  const { aiRules, ...settings } = base.defaults ?? {};
  const { aiRules: newRules, ...newSettings } = proposed.defaults ?? {};
  add('defaults', settings, newSettings, 'Change workflow defaults');
  add('aiRules', aiRules, newRules, 'Change the rules for every AI step');
  add('limits', base.limits, proposed.limits, 'Change usage limits');
  const otherSettings = (
    config: NodeConfig,
    namedFields: readonly string[],
  ): string | undefined =>
    comparisonJson(
      Object.fromEntries(
        Object.entries(config).filter(([field]) => !namedFields.includes(field)),
      ),
    );
  let moved = 0;
  for (const node of proposed.nodes) {
    const kind = NODE_KIND_META[node.type].label;
    const label = node.label?.trim() || kind;
    const old = base.nodes.find((n) => n.id === node.id);
    if (!old) {
      const step = label === kind ? kind : `“${label}” (${kind})`;
      add(`new step: ${node.id}`, null, node, `Add ${step}`);
      continue;
    }
    const oldKind = NODE_KIND_META[old.type].label;
    const oldLabel = old.label?.trim() || oldKind;
    add(
      `${node.id}.label`,
      old.label,
      node.label,
      oldLabel === label ? undefined : `Rename “${oldLabel}” to “${label}”`,
    );
    add(
      `${node.id}.type`,
      old.type,
      node.type,
      `Change “${label}” from ${oldKind} to ${kind}`,
    );
    let part: 'prompt' | 'command' | null = null;
    let namedFields: string[] = [];
    if (node.type === 'agent' && old.config.prompt !== node.config.prompt) {
      part = 'prompt';
      namedFields = ['prompt'];
    }
    if (
      node.type === 'command' &&
      JSON.stringify(commandArgv(old.config)) !== JSON.stringify(commandArgv(node.config))
    ) {
      part = 'command';
      namedFields = ['executable', 'scriptFile', 'args'];
    }
    const more =
      otherSettings(old.config, namedFields) !== otherSettings(node.config, namedFields);
    add(
      `${node.id}.config`,
      old.config,
      node.config,
      part === 'prompt'
        ? more
          ? `Change the prompt and other settings for “${label}”`
          : `Change the prompt for “${label}”`
        : part === 'command'
          ? more
            ? `Change the command and other settings for “${label}”`
            : `Change the command for “${label}”`
          : `Change settings for “${label}”`,
    );
    if (add(`${node.id}.position`, old.position, node.position)) moved += 1;
  }
  for (const old of base.nodes) {
    if (!proposed.nodes.some((n) => n.id === old.id)) {
      const label = old.label?.trim() || NODE_KIND_META[old.type].label;
      add(`removed step: ${old.id}`, old, null, `Remove “${label}”`);
    }
  }
  add(
    'edges',
    base.edges.map(({ source, target, label }) => ({ source, target, label })),
    proposed.edges.map(({ source, target, label }) => ({ source, target, label })),
    'Change step connections',
  );
  if (moved > 0) {
    result.summary.push({
      field: 'layout',
      text: `Move ${String(moved)} ${moved === 1 ? 'step' : 'steps'} on the map`,
    });
  }
  return result;
}

/**
 * Who drafts a workflow: one exact profile, or a new profile on a built-in
 * CLI the person has no profile for yet. One choice in one picker: what is
 * shown is what drafts (v0.6.0 fixes a second, hidden profile override that
 * could draft with Codex while the picker said Claude).
 */
export type DrafterChoice =
  { kind: 'profile'; id: string } | { kind: 'new'; adapter: CliAdapter };

type DrafterProfile = Pick<AgentProfile, 'id' | 'adapter' | 'role'>;

/**
 * The helper of the first sample only reads files, on a quick model. It never
 * drafts, so a CLI that has no other profile gets one made for drafting.
 */
function withoutReaders<T extends DrafterProfile>(profiles: readonly T[]): T[] {
  return profiles.filter((p) => p.role !== READER_ROLE);
}

export const DRAFTER_STORAGE_KEY = 'orchevia.genDrafter.v1';

export function drafterValue(choice: DrafterChoice): string {
  return choice.kind === 'profile' ? `profile:${choice.id}` : `new:${choice.adapter}`;
}

export function parseDrafter(value: string | null): DrafterChoice | null {
  if (value === null) return null;
  if (value.startsWith('profile:') && value.length > 'profile:'.length)
    return { kind: 'profile', id: value.slice('profile:'.length) };
  const adapter = value.startsWith('new:') ? value.slice('new:'.length) : '';
  const builtin = BUILTIN_ADAPTERS.find((a) => a === adapter);
  return builtin === undefined ? null : { kind: 'new', adapter: builtin };
}

/**
 * A picked or saved drafter that is still one of the picker's entries: its
 * profile still exists, or its CLI still has no profile. Otherwise null, so a
 * deleted profile or a CLI that got one since never drafts unseen.
 */
export function liveDrafter(
  value: string | null,
  profiles: readonly DrafterProfile[],
): DrafterChoice | null {
  const choice = parseDrafter(value);
  if (choice === null) return null;
  const drafters = withoutReaders(profiles);
  const live =
    choice.kind === 'profile'
      ? drafters.some((p) => p.id === choice.id)
      : !drafters.some((p) => p.adapter === choice.adapter);
  return live ? choice : null;
}

/** The picker's entries: every profile, then each built-in CLI with none. */
export function drafterOptions(profiles: readonly DrafterProfile[]): DrafterChoice[] {
  const drafters = withoutReaders(profiles);
  return [
    ...drafters.map((p): DrafterChoice => ({ kind: 'profile', id: p.id })),
    ...BUILTIN_ADAPTERS.filter((a) => !drafters.some((p) => p.adapter === a)).map(
      (adapter): DrafterChoice => ({ kind: 'new', adapter }),
    ),
  ];
}

/**
 * The drafter the picker starts on: for assistance, the saved assistance
 * profile; then the person's last pick; then a profile made for this work on
 * an installed CLI; then a new profile on the first installed CLI; then any
 * profile; then a new Claude Code profile.
 */
export function defaultDrafter<T extends DrafterProfile>(
  all: readonly T[],
  installed: readonly AdapterKind[],
  mode: 'generate' | 'assist',
  saved: {
    last?: string | null;
    assistance?: string | null;
    generator?: string | null;
  } = {},
  available: (profile: T) => boolean | null = (p) => installed.includes(p.adapter),
): DrafterChoice {
  const profiles = withoutReaders(all);
  if (mode === 'assist' && saved.assistance != null) {
    const choice = liveDrafter(`profile:${saved.assistance}`, profiles);
    if (choice !== null) return choice;
  }
  if (mode === 'generate' && saved.generator != null) {
    const choice = liveDrafter(`profile:${saved.generator}`, profiles);
    if (choice !== null) return choice;
  }
  const last = liveDrafter(saved.last ?? null, profiles);
  if (last !== null) return last;
  const roles =
    mode === 'assist'
      ? ['workflowAssistance', 'workflowGenerator']
      : ['workflowGenerator'];
  for (const role of roles) {
    const fit = profiles.find((p) => p.role === role && available(p));
    if (fit !== undefined) return { kind: 'profile', id: fit.id };
  }
  const found = profiles.find((p) => available(p) === true);
  if (found) return { kind: 'profile', id: found.id };
  const first = installed.find(isCliAdapter);
  if (first !== undefined) {
    const onIt = profiles.find((p) => p.adapter === first);
    return onIt !== undefined
      ? { kind: 'profile', id: onIt.id }
      : { kind: 'new', adapter: first };
  }
  const unknown =
    roles
      .map((role) => profiles.find((p) => p.role === role && available(p) === null))
      .find((p) => p !== undefined) ?? profiles.find((p) => available(p) === null);
  if (unknown) return { kind: 'profile', id: unknown.id };
  const any =
    roles
      .map((role) => profiles.find((p) => p.role === role))
      .find((p) => p !== undefined) ?? profiles[0];
  return any !== undefined
    ? { kind: 'profile', id: any.id }
    : { kind: 'new', adapter: 'claude' };
}
