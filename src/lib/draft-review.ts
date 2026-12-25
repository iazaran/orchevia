import { appActionTitle } from './business-apps';
import { writesFile } from './file-step';
import { connectionOnlyAnswers, mayAct } from './ai-services';
import { messageTarget, siteOf } from './plain-steps';
import { draftPlace } from './outlook';
import {
  ADAPTERS,
  BUILTIN_ADAPTERS,
  effectiveExecutable,
  modelNotice,
  selectedModel,
  profileTool,
  validateProfile,
  type AgentProfile,
  type AppPermissionDefault,
} from './agents';
import type { AppAbilities } from './abilities';
import { profileGrants } from './permissions';
import { matchingApps, type GenerationPreview } from './generation';
import type { McpServerConfig } from './integrations';
import { clauseOp } from './conditions';
import { exerciseRoutes, type ExampleRoute } from './example-routes';
import type { WorkflowLookup } from './nested';
import {
  conflictsIn,
  EVERYTHING,
  MAY_LEAVE,
  ownPrivacy,
  type Privacy,
} from './private-mode';
import { isFullPath } from './paths';
import { namesOf, opinionOn } from './second-opinion';
import {
  issueLine,
  classifyEdgeLabel,
  commandArgv,
  commandPublishes,
  findLoopEdges,
  inputFiles,
  inputPathKind,
  isPublicationStep,
  validateWorkflowLocal,
  type ToolStatus,
  type Workflow,
  type WorkflowNode,
} from './workflow';

export type ResourceState = 'found' | 'missing' | 'unverified';
export interface DraftResource {
  kind: 'tool' | 'file' | 'folder';
  name: string;
  directory?: string;
}

interface Requirement extends DraftResource {
  step: string;
  inferred: boolean;
}

export interface DraftReview {
  resources: Requirement[];
  details: string[];
  risks: string[];
  publishes: string[];
  /** Example runs worked out with sample answers. */
  routes: ExampleRoute[];
}

const label = (node: WorkflowNode): string => node.label?.trim() || node.id;
const knownAgents = new Set<string>(
  BUILTIN_ADAPTERS.map((id) => ADAPTERS[id].executable),
);
const basename = (path: string): string =>
  path
    .split(/[\\/]/)
    .pop()
    ?.replace(/\.exe$/i, '') ?? path;

// The generator can omit declarations. Recognize common literal uses without
// interpreting shell, interpolating values or executing any part of the draft.
function inspectText(node: WorkflowNode): {
  reads: Set<string>;
  writes: Set<string>;
  checks: Set<string>;
  text: string;
} {
  const text = (
    node.type === 'command'
      ? commandArgv(node.config).join(' ')
      : (node.config.prompt ?? '')
  ).slice(0, 32000);
  const reads = new Set<string>(),
    writes = new Set<string>(),
    checks = new Set<string>();
  if (node.config.scriptFile) reads.add(node.config.scriptFile);
  for (const match of text.matchAll(
    /(?:command\s+-v|which|type\s+-[pP]|shutil\.which\()\s*['"]?([\w./-]+)/g,
  ))
    if (match[1]) checks.add(match[1]);
  if (
    node.type === 'command' &&
    /^(?:ba|z|da)?sh$/.test(basename(node.config.executable ?? ''))
  ) {
    const script = (node.config.args ?? []).find(
      (_, i, args) => i > 0 && /^-[a-z]*c$/.test(args[i - 1] ?? ''),
    );
    for (const m of script?.matchAll(/(?:^|[;\n|&])\s*(?:then\s+)?([a-z][\w.-]*)\b/g) ??
      []) {
      const cmd = m[1];
      if (
        cmd &&
        !/^(?:if|then|fi|else|elif|for|in|do|done|while|case|esac|return|test|set|echo|exit|printf|export|cd|read|command|type|true|false|local)$/.test(
          cmd,
        )
      )
        checks.add(cmd);
    }
  }
  for (const match of text.matchAll(
    /(?:^|[\s"'=<>])((?:[~./\w:-]+\/)?[\w.-]+\.(?:jsonl?|csv|tsv|xlsx?|txt|md|ya?ml|pdf|zip|html?|xml|png|jpg|mp4|py|m?js|sh|sql))(?=[\s"',;:)\x60]|$)/gi,
  )) {
    const file = match[1];
    if (!file || file.includes('://')) continue;
    const prefix = text.slice(Math.max(0, match.index - 60), match.index + 1);
    if (
      /(?:>{1,2}|--output|-o|\b(?:create|write|save|produce|export)(?:\s+to)?)\s*["']?$/i.test(
        prefix,
      )
    )
      writes.add(file);
    else reads.add(file);
  }
  return { reads, writes, checks, text };
}

/**
 * Whether a step publishes, as far as its settings show. One that runs a
 * workflow does so when a step in there does; an unknown workflow may.
 */
function publishes(
  node: WorkflowNode,
  find: WorkflowLookup,
  seen = new Set<string>(),
): boolean {
  const c = node.config;
  if (node.type === 'workflow' && c.publishes === undefined) {
    const target = find(c.workflowId ?? '');
    if (target === undefined) return true;
    if (seen.has(target.id)) return false;
    seen.add(target.id);
    return target.nodes.some((below) => publishes(below, find, seen));
  }
  return (
    isPublicationStep(node) ||
    (node.type === 'command' && commandPublishes(c.executable ?? '', c.args ?? [])) ||
    (node.type === 'mcp' &&
      /(?:^|[^a-z0-9])(?:publish|upload|deploy|push|post[._-]?comment|send[._-]?email|create[._-]?pr|send[._-]?message)(?:$|[^a-z0-9])/i.test(
        c.mcpTool ?? '',
      ))
  );
}

/** Whether a workflow, or one that it runs, waits for a person. */
function needsPerson(
  workflow: Workflow,
  find: WorkflowLookup,
  seen = new Set<string>(),
): boolean {
  if (seen.has(workflow.id)) return false;
  seen.add(workflow.id);
  return workflow.nodes.some((node) => {
    const { type, config } = node;
    const setting = opinionOn(node);
    if (type === 'approval' || config.askQuestions) return true;
    if (setting !== null && (setting.whenOpen ?? 'ask') === 'ask') return true;
    const below = type === 'workflow' ? find(config.workflowId ?? '') : undefined;
    return below !== undefined && needsPerson(below, find, seen);
  });
}

/** Advisory analysis of the currently bound proposal. Native validation and
 * run-time checks still apply. A join runs when ANY incoming edge is taken
 * once the rest settle. Explore both possible condition results, bound loops,
 * and fail closed for behavior this dry run cannot establish. */
export function reviewDraft(
  preview: GenerationPreview,
  profiles: AgentProfile[],
  tools: ToolStatus[],
  servers: McpServerConfig[],
  permissionDefault: AppPermissionDefault | null,
  abilities: AppAbilities,
  checkedExecutables: ToolStatus[] = [],
  find: WorkflowLookup = () => undefined,
  /** What may leave this computer for a workflow without its own choice. */
  forAll: Privacy = EVERYTHING,
): DraftReview {
  const wf = preview.workflow;
  const risks = new Set<string>();
  const privacy = ownPrivacy(wf) ?? forAll;
  for (const { node, conflict } of conflictsIn(privacy, wf, { profiles, servers }))
    risks.add(`${label(node)}: ${conflict.problem} ${conflict.fix}`);
  if (preview.blocking.length || preview.setupNeeded.length || preview.unavailable.length)
    risks.add('First set up or correct what is listed below.');
  const details = new Set<string>([
    `What may leave this computer: ${MAY_LEAVE[privacy.mayLeave].name}.`,
  ]);
  const resources: Requirement[] = [];
  const writers = new Map<string, WorkflowNode[]>();
  const inputs: { resource: Requirement; node: WorkflowNode }[] = [];
  const publishers = new Set<WorkflowNode>();
  const gates: { step: WorkflowNode; cli: string }[] = [];
  const agents = new Map<string, AgentProfile>();
  const start = wf.nodes.find((n) => n.type === 'start');
  const loops = findLoopEdges(wf);
  const outgoing = new Map<string, typeof wf.edges>();
  for (const edge of wf.edges) {
    const list = outgoing.get(edge.source) ?? [];
    list.push(edge);
    outgoing.set(edge.source, list);
  }
  const nodes = new Map(wf.nodes.map((n) => [n.id, n]));
  function trace(first: string, failed?: string, omit?: string): Set<string> {
    const seen = new Set<string>();
    const queue = [first];
    while (queue.length) {
      const id = queue.pop();
      if (!id || id === omit || seen.has(id)) continue;
      seen.add(id);
      const condition = nodes.get(id)?.type === 'condition';
      for (const edge of outgoing.get(id) ?? []) {
        if (loops.has(edge.id)) continue;
        const kind = classifyEdgeLabel(edge.label);
        const taken =
          id === failed
            ? kind === 'failure'
            : condition
              ? kind === 'true' || kind === 'false'
              : kind === 'success' || kind === 'unknown';
        if (taken) queue.push(edge.target);
      }
    }
    return seen;
  }
  // A saved graph can have many handoffs. Reuse traversal results for
  // publishers and producers rather than walking the same suffix per pair.
  const reachable = new Map<string, Set<string>>();
  const after = (id: string): Set<string> => {
    const seen = reachable.get(id) ?? trace(id);
    reachable.set(id, seen);
    return seen;
  };
  const normal = trace(start?.id ?? '');
  if (!start || !wf.nodes.some((n) => n.type === 'end' && normal.has(n.id)))
    risks.add('No way leads from Start to End.');
  if (loops.size)
    risks.add(
      'Some steps repeat. Look at when they stop, and at what happens when they reach their limit.',
    );
  for (const issue of validateWorkflowLocal(wf))
    if (issue.severity === 'error') risks.add(issueLine(wf, issue));
  const fileKey = (r: DraftResource): string =>
    JSON.stringify([
      isFullPath(r.name) ? '' : (r.directory ?? ''),
      r.name.replace(/^\.\//, ''),
    ]);
  for (const node of wf.nodes) {
    const step = label(node);
    const c = node.config;
    const hint = Object.hasOwn(preview.dependencies ?? {}, node.id)
      ? preview.dependencies?.[node.id]
      : undefined;
    const { reads, writes, checks, text } = inspectText(node);
    const profile = profiles.find((p) => p.id === c.agentProfileId);
    const dir =
      profile?.workingDirMode === 'profile'
        ? profile.workingDir
        : profile?.workingDirMode === 'inherit'
          ? undefined
          : (c.workingDir ?? wf.defaults?.repoDir);
    const directory = dir ? { directory: dir } : {};
    const below = node.type === 'workflow' ? find(c.workflowId ?? '') : undefined;
    const acts = node.type === 'agent' && mayAct(profile?.connection);
    if (publishes(node, find) || hint?.publishes || acts) publishers.add(node);
    if (acts)
      risks.add(
        step +
          ' works in another system. Orchevia cannot see what its agent changes there.',
      );
    if (
      node.type === 'agent' &&
      profile?.workingDirMode === 'inherit' &&
      (reads.size || hint?.requiresFiles?.length)
    )
      risks.add(
        step + ' works in a folder that is not known here. Check where its files are.',
      );
    for (const clause of c.condition?.clauses ?? []) {
      const source = nodes.get(
        /^node\.([^.]+)(?:\.output)?$/.exec(clause.left)?.[1] ?? '',
      );
      const strict = clauseOp(clause) === 'verdictIs';
      const list = source?.config.forEach !== undefined;
      if (strict && list)
        risks.add(
          step +
            ' expects PASS or FAIL, but ' +
            label(source) +
            ' gives a list of results. This check always fails.',
        );
      if (
        !strict &&
        !list &&
        (source?.type === 'agent' || source?.type === 'workflow') &&
        /^(?:PASS|FAIL)$/i.test(clause.right.trim())
      )
        risks.add(
          step +
            ' looks for ' +
            clause.right.trim() +
            ' in free text. Choose “is exactly PASS or FAIL” so an unclear reply stops the run.',
        );
    }
    if (node.type === 'approval' || c.askQuestions)
      risks.add(step + ' waits for a person.');
    const opinion = opinionOn(node);
    if (opinion !== null) {
      const names = opinion.by.map(
        (id) => profiles.find((one) => one.id === id)?.name ?? id,
      );
      risks.add(
        (opinion.whenOpen ?? 'ask') === 'ask'
          ? `${step} lets ${namesOf(names)} check its answer, and asks you when they do not agree.`
          : `${step} lets ${namesOf(names)} check its answer.`,
      );
    }
    const commands = new Set(hint?.requiresCommands ?? []);
    if (node.type === 'command') {
      const [exe] = commandArgv(c);
      if (exe && exe !== 'compose') commands.add(exe);
      for (const name of checks) commands.add(name);
      if (c.scriptFile)
        risks.add(step + ' runs a script. What the script itself needs is not checked.');
    }
    if (
      node.type === 'agent' &&
      profile?.connection !== undefined &&
      connectionOnlyAnswers(profile.connection)
    )
      risks.add(step + ' can only answer. It cannot read or change files.');
    if (node.type === 'agent' && profile?.adapter === 'custom')
      risks.add(
        step + ' uses a program that Orchevia does not know. Check what it may do.',
      );
    if (node.type === 'git') commands.add('git');
    if (node.type === 'github') commands.add('gh');
    if (node.type === 'workflow')
      risks.add(
        c.workflowId === undefined
          ? step + ' runs a workflow that you choose in the step.'
          : below === undefined
            ? step + ' runs a workflow that is not saved here.'
            : step +
              ' runs “' +
              below.name +
              '”. The files and tools it needs are not checked here.',
      );
    if (below && needsPerson(below, find))
      risks.add(step + ' runs “' + below.name + '”, which waits for a person.');
    if (node.type === 'http' && c.appAction !== undefined) {
      const account = c.appAction.account.trim();
      details.add(
        `${step}: ${appActionTitle(c.appAction)}${account === '' ? '' : `, with your connection “${account}”`}.`,
      );
    } else if (node.type === 'http' && c.website !== undefined)
      details.add(`${step} reads a website that you showed.`);
    else if (node.type === 'http') {
      const site = siteOf(c.http?.url ?? '');
      details.add(
        c.http?.auth
          ? `${step} contacts ${site} with your saved key “${c.http.auth.key}”.`
          : `${step} contacts ${site}.`,
      );
    }
    if (node.type === 'file' && writesFile(c.file))
      details.add(`${step} writes to ${c.file?.path.trim() ?? 'a file'}.`);
    if (node.type === 'message' && c.draft !== undefined)
      details.add(
        `${step} writes a reply draft into ${draftPlace(c.draft, undefined)}. Nothing is sent.`,
      );
    else if (node.type === 'message') {
      const to = messageTarget(c);
      details.add(
        to === 'inbox'
          ? `${step} writes to your Inbox.`
          : to === ''
            ? `${step} writes to your Inbox and the services you turned on.`
            : `${step} writes to one of your services, which you see on the step.`,
      );
    }
    if (node.type === 'ticket' || node.type === 'mcp') {
      const app = matchingApps(node, preview, servers).find(
        (s) => s.id === c.mcpServerId,
      );
      const usage = step + ' needs ' + (c.mcpTool ?? 'a ticket tool');
      if (app) details.add(usage + ' on ' + app.name + '.');
      else risks.add(usage + '. Check the selected app.');
    }
    if (node.type === 'agent') {
      if (!profile) risks.add(step + ' needs an AI that is set up.');
      else {
        agents.set(node.id, profile);
        const exe = effectiveExecutable(profile);
        commands.add(exe);
        const catalog = profileTool(
          profile,
          profile.executable?.trim() ? [...checkedExecutables, ...tools] : tools,
        )?.catalog;
        const issue = validateProfile(profile, catalog)[0];
        const notice = modelNotice(profile, catalog);
        const prefix = step + ' · ' + profile.name + ' · ';
        if (issue) risks.add(prefix + issue);
        // Absence of a model-list API cannot disqualify a CLI running on
        // its own defaults. Explicit, unverified choices still need review.
        if (notice) {
          const unlisted = profile.model?.trim() && !selectedModel(profile, catalog);
          const unknownEffort =
            profile.effort && !selectedModel(profile, catalog)?.efforts;
          (unlisted || unknownEffort ? risks : details).add(prefix + notice);
        }
        for (const rule of new Set([
          ...(c.requiredTools ?? []),
          ...(hint?.requiredTools ?? []),
        ])) {
          const usage = step + ' needs ' + rule + ' with ' + profile.name;
          if (profileGrants(profile, rule, permissionDefault, abilities))
            details.add(usage + ' · allowed');
          else risks.add(usage + ' · maybe not allowed yet');
        }
      }
    }
    for (const name of commands) {
      resources.push({ name, kind: 'tool', step, inferred: checks.has(name) });
      if (node.type === 'command' && knownAgents.has(basename(name)))
        gates.push({ step: node, cli: basename(name) });
    }
    for (const name of new Set([...(hint?.createsFiles ?? []), ...writes])) {
      const key = fileKey({ kind: 'file', name, ...directory });
      const producers = writers.get(key) ?? [];
      writers.set(key, [...producers, node]);
      details.add(
        step + ' creates ' + name + (writes.has(name) ? ' (found in its text)' : ''),
      );
    }
    for (const name of new Set([...(hint?.requiresFiles ?? []), ...reads])) {
      if (
        (hint?.createsFiles ?? []).includes(name) &&
        !hint?.requiresFiles?.includes(name)
      )
        continue;
      inputs.push({
        node,
        resource: {
          name,
          kind: 'file',
          ...directory,
          step,
          inferred: reads.has(name) && !hint?.requiresFiles?.includes(name),
        },
      });
    }
    for (const input of wf.inputs ?? []) {
      const kind = inputPathKind(input);
      if (!kind || !JSON.stringify(c).includes('input.' + input.name)) continue;
      if (input.default)
        for (const name of kind === 'files' ? inputFiles(input.default) : [input.default])
          resources.push({
            name,
            kind: kind === 'folder' ? kind : 'file',
            step,
            inferred: false,
            ...directory,
          });
      else
        risks.add(
          kind === 'folder'
            ? `${step} needs a folder for “${input.name}” when it runs.`
            : kind === 'files'
              ? `${step} needs files for “${input.name}” when it runs.`
              : `${step} needs a file for “${input.name}” when it runs.`,
        );
    }
    for (const ref of new Set([
      ...(c.inputRefs ?? []),
      ...(c.contextRefs ?? []),
      ...Array.from(text.matchAll(/\{\{\s*node\.([\w-]+)/g), (m) => m[1]),
    ])) {
      if (
        ref &&
        normal.has(node.id) &&
        trace(start?.id ?? '', undefined, ref).has(node.id)
      )
        risks.add(
          step +
            ' may run before the result of ' +
            (nodes.get(ref)?.label ?? ref) +
            ' is there.',
        );
    }
  }
  for (const { step, cli } of gates) {
    const downstream = trace(step.id);
    const affected = [...agents].filter(([id]) => downstream.has(id));
    if (
      affected.length &&
      !affected.some(([, p]) => basename(effectiveExecutable(p)) === cli)
    )
      risks.add(
        label(step) +
          ' checks ' +
          cli +
          ' but ' +
          affected
            .map(
              ([id, p]) =>
                (nodes.get(id)?.label ?? id) + ' uses ' + effectiveExecutable(p),
            )
            .join(', ') +
          '. Update the setup check or the profile.',
      );
  }
  for (const { node, resource } of inputs) {
    const producers = writers.get(fileKey(resource)) ?? [];
    const producer = producers.find(
      (p) =>
        p.id !== node.id &&
        normal.has(p.id) &&
        after(p.id).has(node.id) &&
        !trace(start?.id ?? '', undefined, p.id).has(node.id),
    );
    if (producer && producers.length === 1) {
      details.add(
        resource.step + ' reads ' + resource.name + ' from ' + label(producer) + '.',
      );
    } else {
      resources.push(resource);
      if (producers.length)
        risks.add(
          resource.step +
            ' may read ' +
            resource.name +
            ' before another step has made it.',
        );
    }
  }
  for (const input of wf.inputs ?? []) {
    if (input.required && !input.default)
      risks.add(
        `It asks for “${input.label ?? input.name}”. Write a usual answer before it starts by itself.`,
      );
  }
  for (const p of publishers) {
    if (!normal.has(p.id))
      risks.add(label(p) + ' sends or changes something only after another step failed.');
    else
      details.add(
        'When all goes well, it comes to ' +
          label(p) +
          ', which sends or changes something.',
      );
  }
  // Exhaust the failing step's attempts, then take only failure edges from it.
  // An independent branch can also reach a publisher while a sibling fails.
  for (const node of wf.nodes) {
    if (!normal.has(node.id) || ['start', 'end', 'approval'].includes(node.type))
      continue;
    const handled =
      outgoing
        .get(node.id)
        ?.some(
          (edge) => !loops.has(edge.id) && classifyEdgeLabel(edge.label) === 'failure',
        ) ?? false;
    const failed = handled ? trace(start?.id ?? '', node.id) : undefined;
    const recovery = trace(node.id, node.id);
    const recoveryStep = wf.nodes.find(
      (n) =>
        n.id !== node.id &&
        recovery.has(n.id) &&
        !['condition', 'end', 'approval'].includes(n.type) &&
        !publishers.has(n),
    );
    if (node.type === 'agent') {
      if (
        !recoveryStep ||
        !wf.nodes.some(
          (n) =>
            n.type === 'end' && recovery.has(n.id) && after(recoveryStep.id).has(n.id),
        )
      )
        risks.add(
          'When ' + label(node) + ' fails, the run stops. You can add what to do then.',
        );
      else
        details.add(
          'When ' + label(node) + ' fails, it goes on with ' + label(recoveryStep) + '.',
        );
    }
    for (const p of publishers) {
      if (p.id === node.id || after(p.id).has(node.id)) continue;
      // An unhandled failure stops dispatch. A downstream join waits for
      // this step, even when another incoming edge succeeded. Only a
      // publisher on an independent branch might already have started.
      if (!handled && normal.has(p.id) && !after(node.id).has(p.id))
        risks.add(
          label(p) +
            ' may have sent something already when ' +
            label(node) +
            ' fails at the same time.',
        );
      else if (failed?.has(p.id))
        risks.add(label(p) + ' can still send something when ' + label(node) + ' fails.');
      else if (node.type === 'agent')
        details.add('When ' + label(node) + ' fails, ' + label(p) + ' does not start.');
    }
  }
  const routes =
    start === undefined || preview.blocking.length ? [] : exerciseRoutes(wf, publishers);
  for (const route of routes) {
    if (route.kind === 'works' && !route.reachesEnd && !route.cut)
      risks.add('Even when every step works, the example does not reach the end.');
    if (route.kind === 'unclear' && route.reachesEnd)
      risks.add(
        'It can reach the end although a check said neither PASS nor FAIL. Look at what happens when that step fails.',
      );
  }
  return {
    resources,
    routes,
    details: [...details],
    risks: [...risks],
    publishes: [...publishers].map(label),
  };
}
