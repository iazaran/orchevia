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
import { orList, t } from './language';
import type { WorkflowLookup } from './nested';
import { secondOf } from './no-answer';
import {
  conflictsIn,
  EVERYTHING,
  MAY_LEAVE,
  ownPrivacy,
  type Privacy,
} from './private-mode';
import { isFullPath } from './paths';
import { namesOf, opinionOn } from './second-opinion';
import { readShell } from './shell-text';
import { sideBySide } from './side-by-side';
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

interface Named {
  /** Files that have to be there. */
  reads: Set<string>;
  writes: Set<string>;
  /** The names, without a folder, of all files that it writes. */
  makes: Set<string>;
}

const FILES =
  /(^|[\s"'=<>`])((?:[^\s"'`<>()]*\/)?[\w.-]+\.(?:jsonl?|csv|tsv|xlsx?|txt|md|ya?ml|pdf|zip|html?|xml|png|jpg|mp4|py|m?js|sh|sql))(?=[\s"',;:)\x60.]|$)/gi;
/** The words before a file that the step writes: `Save it as plan.md`. */
const WRITES =
  /(?:>{1,2}|--output|-o|\b(?:create|write|save|produce|export)(?:\s+to)?|\b(?:create|write|save|store|put|produce|export|record|append)\b[^.!?]*\s(?:to|into|as)(?:\s+the\s+file)?|\b(?:save|store|put)\b[^.!?]*\sin(?:\s+the\s+file)?)\s*["'`]?$/i;
/** It is only named to leave it alone, or to look whether it is there. */
const NOT_NEEDED_BEFORE =
  /\b(?:do not|don['’]t|never|must not|may not|should not|cannot|without|leave|ignore|except|avoid|skip|exclude)\b|\b(?:if|whether)\s+(?:there\s+is\s+)?(?:an?\s+|the\s+(?:file\s+)?)?["'`]?$/i;
const NOT_NEEDED_AFTER =
  /^["'`]?,?\s+(?:(?:must|should|may|can)\s*(?:not|never)\b|(?:is|are|stays?)\s+(?:not\b|as\b|unchanged|untouched|off limits)|(?:if|when)\s+(?:it|they|there|present)\b|exists?\b)/i;

const LIST_ITEM = /^\s*(?:[-*•]|\d+[.)])\s/;
const WRITES_THESE = /\b(?:create|write|save|store|put|produce|export|record)\b.*:$/i;

/** The line above a list that starts with a file, such as `Write these files:`. */
function aboveList(before: string): string {
  const lines = before.split('\n');
  if (!/^\s*(?:[-*•]|\d+[.)])\s+["'`]?$/.test(lines.pop() ?? '')) return '';
  const above = lines.reverse().find((line) => line.trim() && !LIST_ITEM.test(line));
  return above?.trim().endsWith(':')
    ? (above
        .trim()
        .split(/[.!?;]\s/)
        .pop() ?? '')
    : '';
}

/** The files in a task or in the words of a command. They are only words: a
 * file that is not surely needed is left out. */
function filesIn(text: string): Named {
  const reads = new Set<string>();
  const writes = new Set<string>();
  const makes = new Set<string>();
  for (const match of text.matchAll(FILES)) {
    const [whole, edge = '', file = ''] = match;
    if (file.includes('://')) continue;
    const from = match.index + edge.length;
    const before = text.slice(Math.max(0, from - 300), from);
    // From the start of its sentence. The dot of a name has no space after it.
    const sentence = before.split(/[.!?;]\s|\n/).pop() ?? '';
    const above = aboveList(text.slice(0, from));
    // The folder can be a value of the run, and then nobody can look there.
    const known =
      /^[~./\w:-]+$/.test(file) &&
      edge !== '`' &&
      !NOT_NEEDED_BEFORE.test(sentence) &&
      !NOT_NEEDED_BEFORE.test(above) &&
      !NOT_NEEDED_AFTER.test(text.slice(match.index + whole.length, from + 200));
    if (WRITES.test(sentence) || WRITES_THESE.test(above)) {
      makes.add(basename(file));
      if (known) writes.add(file);
    } else if (known && !makes.has(basename(file))) reads.add(file);
  }
  return { reads, writes, makes };
}

// The generator can omit declarations. Recognize common literal uses without
// interpolating values or executing any part of the draft.
function inspectText(node: WorkflowNode): Named & {
  /** Programs that it starts, and programs that it only looks for. */
  runs: Set<string>;
  asks: Set<string>;
  text: string;
} {
  const { args = [], executable = '', prompt = '', scriptFile } = node.config;
  const text = (
    node.type === 'command' ? commandArgv(node.config).join(' ') : prompt
  ).slice(0, 32000);
  const script =
    node.type === 'command' && /^(?:ba|z|da)?sh$/.test(basename(executable))
      ? args.find((_, i) => i > 0 && /^-[a-z]*c$/.test(args[i - 1] ?? ''))
      : undefined;
  if (script !== undefined) {
    const { runs, asks, reads, writes, makes } = readShell(script);
    return {
      runs: new Set(runs),
      asks: new Set(asks),
      reads: new Set(reads),
      writes: new Set(writes),
      makes: new Set(makes),
      text,
    };
  }
  const asks = new Set<string>();
  for (const match of text.matchAll(
    /(?:command\s+-v|which|type\s+-[pP]|shutil\.which\()\s*['"]?([\w./-]+)/g,
  ))
    if (match[1]) asks.add(match[1]);
  const files = filesIn(text);
  if (scriptFile) files.reads.add(scriptFile);
  return { ...files, runs: new Set(), asks, text };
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
  /** The same by the name of the file alone. */
  const makers = new Map<string, WorkflowNode[]>();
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
  function trace(
    first: string,
    failed?: string,
    omit: ReadonlySet<string> = new Set(),
  ): Set<string> {
    const seen = new Set<string>();
    const queue = [first];
    while (queue.length) {
      const id = queue.pop();
      if (!id || omit.has(id) || seen.has(id)) continue;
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
    const { reads, writes, makes, runs, asks, text } = inspectText(node);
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
    // What the draft says itself counts. Without that, the script tells.
    const declared = new Set(hint?.requiresCommands ?? []);
    const commands = new Set(declared.size ? declared : runs);
    if (node.type === 'command') {
      const [exe] = commandArgv(c);
      if (exe && exe !== 'compose') commands.add(exe);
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
    // A push only needs Git, with any server.
    if (node.type === 'github')
      commands.add(c.githubOp?.op === 'pushBranch' ? 'git' : 'gh');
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
      const inferred = runs.has(name) && !declared.has(name);
      resources.push({ name, kind: 'tool', step, inferred });
    }
    if (node.type === 'command')
      for (const cli of new Set([...commands, ...asks].map(basename)))
        if (knownAgents.has(cli)) gates.push({ step: node, cli });
    if (node.type === 'file' && writesFile(c.file))
      makes.add(basename(c.file?.path ?? ''));
    for (const name of hint?.createsFiles ?? []) makes.add(basename(name));
    for (const name of makes) makers.set(name, [...(makers.get(name) ?? []), node]);
    for (const name of new Set([...(hint?.createsFiles ?? []), ...writes])) {
      const key = fileKey({ kind: 'file', name, ...directory });
      const producers = writers.get(key) ?? [];
      writers.set(key, [...producers, node]);
      const inferred = !hint?.createsFiles?.includes(name);
      details.add(step + ' creates ' + name + (inferred ? ' (found in its text)' : ''));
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
        trace(start?.id ?? '', undefined, new Set([ref])).has(node.id)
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
    const earlier = (all: WorkflowNode[] = []): WorkflowNode[] =>
      all.filter(
        (one) => one !== node && normal.has(one.id) && after(one.id).has(node.id),
      );
    const others = (writers.get(fileKey(resource)) ?? []).filter((one) => one !== node);
    const producers = earlier(others);
    const omit = new Set(producers.map(({ id }) => id));
    const made =
      producers.length > 0 && !trace(start?.id ?? '', undefined, omit).has(node.id);
    if (made)
      details.add(
        `${resource.step} reads ${resource.name} from ${orList(producers.map(label))}.`,
      );
    else if (others.length)
      risks.add(
        `${resource.step} may read ${resource.name} before another step has made it.`,
      );
    // The run makes it, also when its folder is only known then.
    if (!made && !earlier(makers.get(basename(resource.name))).length)
      resources.push(resource);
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
  const reached = sideBySide(
    wf.edges.flatMap(({ id, source, target, label: name }) => {
      const kind = classifyEdgeLabel(name);
      const asks = nodes.get(source)?.type === 'condition';
      const taken = asks
        ? kind === 'true' || kind === 'false'
        : kind === 'success' || kind === 'unknown';
      return taken && normal.has(source) && !loops.has(id)
        ? [{ from: source, to: target, when: asks ? kind : 'success' }]
        : [];
    }),
  );
  const quoted = (all: WorkflowNode[]): string[] => all.map((one) => `“${label(one)}”`);
  /** The steps that fail, for each step that sends something. */
  const already = new Map<WorkflowNode, WorkflowNode[]>();
  const still = new Map<WorkflowNode, WorkflowNode[]>();
  const held = new Map<WorkflowNode, WorkflowNode[]>();
  const note = (
    all: Map<WorkflowNode, WorkflowNode[]>,
    other: WorkflowNode,
    failing: WorkflowNode,
  ): Map<WorkflowNode, WorkflowNode[]> =>
    all.set(other, [...(all.get(other) ?? []), failing]);
  /** The steps that fail, for each step that is next then. */
  const goesOn = new Map<WorkflowNode, WorkflowNode[]>();
  const stopping: WorkflowNode[] = [];
  const replaced: WorkflowNode[] = [];
  for (const node of wf.nodes) {
    if (!normal.has(node.id) || ['start', 'end', 'approval'].includes(node.type))
      continue;
    const onFailure = outgoing
      .get(node.id)
      ?.find(
        (edge) => !loops.has(edge.id) && classifyEdgeLabel(edge.label) === 'failure',
      );
    const recovery = trace(node.id, node.id);
    if (node.type === 'agent') {
      const profile = agents.get(node.id);
      if (!onFailure)
        (profile && secondOf(profile, profiles) ? replaced : stopping).push(node);
      else if (!wf.nodes.some((n) => n.type === 'end' && recovery.has(n.id)))
        risks.add(
          `When ${label(node)} fails, the run stops. You can add what to do then.`,
        );
      else {
        const next =
          wf.nodes.find(
            (n) =>
              n !== node &&
              recovery.has(n.id) &&
              !['condition', 'end', 'approval'].includes(n.type) &&
              !publishers.has(n),
          ) ?? nodes.get(onFailure.target);
        if (next) note(goesOn, next, node);
      }
    }
    for (const p of publishers) {
      if (p.id === node.id || after(p.id).has(node.id)) continue;
      const follows = after(node.id).has(p.id);
      // An unhandled failure stops dispatch. A downstream join waits for
      // this step, even when another incoming edge succeeded. Only a
      // publisher on an independent branch might already have started, and
      // steps on different ways of one condition are never in the same run.
      if (!onFailure && !follows) {
        if (normal.has(p.id) && reached(node.id, p.id)) note(already, p, node);
      } else if (onFailure && (recovery.has(p.id) || reached(node.id, p.id)))
        note(still, p, node);
      else if (follows && node.type === 'agent') note(held, p, node);
    }
  }
  if (stopping.length)
    risks.add(
      t(
        'When {0} fails, the run stops. Another AI can do the step when its AI does not answer: choose one in the settings of the AI, under “If it does not answer, ask”. You can also add a step for “If the step fails”.',
        [orList(quoted(stopping))],
      ),
    );
  if (replaced.length)
    details.add(
      t(
        'When the AI of {0} does not answer, another AI does the step. When the step fails in another way, the run stops.',
        [orList(quoted(replaced))],
      ),
    );
  for (const [next, failing] of goesOn)
    details.add(
      t('When {0} fails, it goes on with {1}.', [
        orList(quoted(failing)),
        `“${label(next)}”`,
      ]),
    );
  /** Steps with the same ones that fail share a line. */
  const shared = (all: Map<WorkflowNode, WorkflowNode[]>): [string, string][] => {
    const lines = new Map<string, WorkflowNode[]>();
    for (const [p, failing] of all) {
      const names = orList(quoted(failing));
      lines.set(names, [...(lines.get(names) ?? []), p]);
    }
    return [...lines].map(([names, senders]) => [orList(quoted(senders)), names]);
  };
  for (const names of shared(already))
    risks.add(
      t('{0} may have sent something already when {1} fails at the same time.', names),
    );
  for (const names of shared(still))
    risks.add(t('{0} can still send something when {1} fails.', names));
  const safe = [...held.keys()].filter((p) => !already.has(p) && !still.has(p));
  if (safe.length)
    details.add(
      safe.length === 1
        ? t('{0} does not start when an AI step before it fails.', quoted(safe))
        : t('When an AI step fails, these later steps do not start: {0}.', [
            quoted(safe).join(', '),
          ]),
    );
  for (const [p, failing] of held)
    if (!safe.includes(p))
      details.add(
        t('When {0} fails, {1} does not start.', [
          orList(quoted(failing)),
          `“${label(p)}”`,
        ]),
      );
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
