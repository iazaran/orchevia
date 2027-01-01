/**
 * Convert workflows to n8n's workflow JSON.
 *
 * Export keeps Orchevia's local-first model: commands, Git, GitHub and AI
 * agent steps become n8n Execute Command nodes that call the same local
 * tools (`git`, `gh`, `claude -p`, …), conditions become If nodes, approvals
 * become Wait nodes and Ticket steps become Jira nodes. The way back is in
 * `n8n-import.ts`. Both directions are pure: the result is checked by the
 * normal workflow validation before it is saved.
 */
import { appActionTitle } from './business-apps';
import { fileText } from './file-step';
import { GITHUB_WORDS } from './git-words';
import { connectionHost, isElsewhere, serviceName } from './ai-services';
import { websiteText } from './web-export';
import { dataChangeText } from './plain-steps';
import { replyDraftText } from './outlook';
import type { Pair } from './web-request';
import type { AdapterKind, AgentProfile } from './agents';
import { wholeTask } from './ai-rules';
import { clauseOp, namedValue } from './conditions';
import { shellQuote } from './n8n-shell';
import { ONE_WORD } from './n8n-words';
import { missingIn, waitingCommand } from './unfinished';
import {
  arrangeWorkflowPositions,
  type ConditionClause,
  type ConditionOp,
  type GitHubOp,
  type GitOp,
  type NodeConfig,
  type Workflow,
  type WorkflowNode,
} from './workflow';

export interface N8nConnection {
  node: string;
  type: string;
  index: number;
}

export interface N8nNode {
  id: string;
  name: string;
  type: string;
  typeVersion: number;
  position: [number, number];
  parameters: Record<string, unknown>;
  notes?: string;
  notesInFlow?: boolean;
  onError?: string;
  disabled?: boolean;
}

export interface N8nWorkflow {
  name: string;
  nodes: N8nNode[];
  connections: Record<string, Record<string, (N8nConnection[] | null)[]>>;
  settings: Record<string, unknown>;
  pinData: Record<string, unknown>;
  meta: Record<string, unknown>;
}

export interface N8nExport {
  workflow: N8nWorkflow;
  /** What changed in translation, in plain words. */
  notes: string[];
}

const INPUTS_NODE = 'Workflow inputs';

/** Deterministic UUID-shaped id, so the same workflow exports the same JSON. */
function stableUuid(seed: string): string {
  const hex: string[] = [];
  let hash = 0x811c9dc5;
  for (let round = 0; round < 4; round++) {
    for (const ch of `${seed}#${String(round)}`) {
      hash ^= ch.charCodeAt(0);
      hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    hex.push(hash.toString(16).padStart(8, '0'));
  }
  const h = hex.join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

const KIND_LABEL: Record<WorkflowNode['type'], string> = {
  start: 'Start',
  command: 'Command',
  approval: 'Approval',
  agent: 'AI agent',
  condition: 'Condition',
  git: 'Git',
  github: 'GitHub',
  ticket: 'Ticket',
  mcp: 'MCP tool',
  workflow: 'Run a workflow',
  http: 'Web page or service',
  data: 'Work on a list',
  wait: 'Wait',
  message: 'Send a message',
  file: 'Read or save a file',
  end: 'End',
};

/** Quotes one shell word; values inside it are escaped for the quotes. */
type Quote = (arg: string) => string;

const CLI_PROMPT: Record<
  Exclude<AdapterKind, 'direct'>,
  (prompt: string, model: string | undefined, q: Quote) => string
> = {
  claude: (p, m, q) => `claude -p ${m ? `--model ${q(m)} ` : ''}${q(p)}`,
  codex: (p, m, q) => `codex exec ${m ? `--model ${q(m)} ` : ''}${q(p)}`,
  muse: (p, m, q) => `muse exec ${m ? `--model ${q(m)} ` : ''}-- ${q(p)}`,
  gemini: (p, m, q) => `gemini ${m ? `--model ${q(m)} ` : ''}--prompt ${q(p)}`,
  antigravity: (p, m, q) => `agy ${m ? `--model ${q(m)} ` : ''}--print ${q(p)}`,
  opencode: (p, m, q) => `opencode run ${m ? `--model ${q(m)} ` : ''}-- ${q(p)}`,
  custom: (p, _m, q) => `your-cli ${q(p)}`,
};

function gitCommand(op: Exclude<GitOp, { op: 'activity' }>, q: Quote): string {
  switch (op.op) {
    case 'status':
      return 'git status --short --branch';
    case 'diffSummary':
      return 'git diff --stat';
    case 'branchCreate':
      return `git switch -c ${q(op.name)}`;
    case 'checkout':
      return `git switch ${q(op.name)}`;
    case 'stage':
      return `git add -- ${(op.paths ?? ['.']).map(q).join(' ') || '.'}`;
    case 'commit':
      return `git commit -m ${q(op.message)}`;
    case 'worktreeAdd':
      return `git worktree add ${op.branch ? `-b ${q(op.branch)} ` : ''}${q(op.path)}`;
    case 'worktreeRemove':
      return `git worktree remove ${q(op.path)}`;
    case 'worktreeList':
      return 'git worktree list';
    case 'remotes':
      return 'git remote -v';
  }
}

/** These two need more than one command, so n8n gets a step to fill in. */
type OnlyHere = Extract<GitHubOp, { op: 'waitReview' | 'answerConversations' }>;
const isOnlyHere = (op: GitHubOp): op is OnlyHere =>
  op.op === 'waitReview' || op.op === 'answerConversations';

function githubCommand(op: Exclude<GitHubOp, OnlyHere>, q: Quote): string {
  // 0 is the run's `prNumber` input, as in the engine.
  const pr = (number: number): string =>
    number === 0 ? q('{{input.prNumber}}') : String(number);
  switch (op.op) {
    case 'prStatus':
      return 'gh pr status';
    case 'listPrs':
      return `gh pr list${op.state ? ` --state ${q(op.state)}` : ''}`;
    case 'prDetails':
      return `gh pr view ${pr(op.number)}`;
    case 'prFiles':
      return `gh pr diff ${pr(op.number)} --name-only`;
    case 'prChecks':
      return `gh pr checks ${pr(op.number)}`;
    case 'createPr':
      return [
        'gh pr create',
        `--title ${q(op.title)}`,
        `--body ${q(op.body ?? '')}`,
        `--base ${q(op.base)}`,
        `--head ${q(op.head)}`,
        op.draft === true ? '--draft' : '',
      ]
        .filter(Boolean)
        .join(' ');
    case 'postComment':
      return `gh pr comment ${pr(op.number)} --body ${q(op.body)}`;
    case 'waitChecks':
      // n8n has no wait loop of its own: gh watches until the checks finish.
      return `gh pr checks ${(op.number ?? 0) === 0 ? '' : `${String(op.number)} `}--watch --fail-fast`;
    case 'runWorkflow': {
      const workflow = q(op.workflow);
      const ref = op.ref ? ` --ref ${q(op.ref)}` : '';
      // The run list filters by branch name, without `refs/heads/`.
      const branch = op.ref
        ? ` --branch ${q(op.ref.trim().replace(/^refs\/heads\//, ''))}`
        : '';
      const fields = Object.entries(op.inputs ?? {})
        .map(([key, value]) => ` -f ${q(`${key}=${value}`)}`)
        .join('');
      const download = op.artifactsDir
        ? ` && gh run download "$id" -D ${q(op.artifactsDir)}`
        : '';
      return `gh workflow run ${workflow}${ref}${fields} && sleep 10 && id=$(gh run list --workflow ${workflow}${branch} --event workflow_dispatch --limit 1 --json databaseId -q '.[0].databaseId') && gh run watch "$id" --exit-status${download}`;
    }
    case 'issueDetails':
      return `gh issue view ${op.number === 0 ? q('{{input.issueNumber}}') : String(op.number)}`;
    case 'listIssues':
      return `gh issue list --state ${q(op.state ?? 'open')}${op.label ? ` --label ${q(op.label)}` : ''}`;
    case 'commentIssue':
      return `gh issue comment ${op.number === 0 ? q('{{input.issueNumber}}') : String(op.number)} --body ${q(op.body)}`;
    case 'pushBranch': {
      const push = 'git push --set-upstream origin "$branch"';
      const mayGo =
        op.allowMain === true
          ? ''
          : '[ "$branch" != main ] && [ "$branch" != master ] && ';
      return `branch=$(git branch --show-current) && ${mayGo}${push}`;
    }
    case 'askReview': {
      // Without a number, gh takes the pull request of the branch.
      const which = (op.number ?? 0) === 0 ? '' : `${String(op.number)} `;
      const names = op.reviewers.trim().replace(/\s*[,;\n]\s*/g, ',');
      return `gh pr edit ${which}--add-reviewer ${q(names)}`;
    }
  }
}

const REF = /\{\{\s*([^{}]+?)\s*\}\}/g;

/** A JS string literal for a node name that cannot end an n8n `{{ }}` early. */
function nameLiteral(name: string): string {
  return JSON.stringify(name).replaceAll('{', '\\u007b').replaceAll('}', '\\u007d');
}

/** An n8n expression that yields `path` as one word inside single quotes. */
const inQuotes = (path: string): string => `String(${path} ?? "")${ONE_WORD}`;

/** n8n has no strict PASS or FAIL test, so the value itself refuses other text. */
export const VERDICT_START =
  "={{ ((v) => { if (v !== 'PASS' && v !== 'FAIL') throw new Error('Expected PASS or FAIL'); return v; })(String(";
export const VERDICT_END = ').trim()) }}';

const OP_TO_N8N: Record<ConditionOp, { type: string; operation: string }> = {
  equals: { type: 'string', operation: 'equals' },
  notEquals: { type: 'string', operation: 'notEquals' },
  contains: { type: 'string', operation: 'contains' },
  notContains: { type: 'string', operation: 'notContains' },
  greater: { type: 'number', operation: 'gt' },
  less: { type: 'number', operation: 'lt' },
  greaterOrEqual: { type: 'number', operation: 'gte' },
  lessOrEqual: { type: 'number', operation: 'lte' },
};

/**
 * Convert a workflow to n8n JSON. `profiles` decides which local CLI an
 * agent step calls; steps without a resolvable profile call Claude Code.
 */
export function toN8n(workflow: Workflow, profiles: AgentProfile[] = []): N8nExport {
  const notes = new Set<string>();
  const names = new Map<string, string>();
  const taken = new Set<string>([INPUTS_NODE]);
  for (const node of workflow.nodes) {
    const base = (node.label ?? '').trim() || KIND_LABEL[node.type];
    let name = base;
    for (let n = 2; taken.has(name); n++) name = `${base} ${String(n)}`;
    taken.add(name);
    names.set(node.id, name);
  }
  const inputs = workflow.inputs ?? [];
  const startIds = new Set(
    workflow.nodes.filter((n) => n.type === 'start').map((n) => n.id),
  );
  const kindOf = new Map(workflow.nodes.map((n) => [n.id, n.type]));

  /** The n8n expression path for an Orchevia reference, or null. */
  const pathOf = (ref: string): string | null => {
    const input = /^input\.([\w-]+)$/.exec(ref);
    if (input !== null)
      return `$(${JSON.stringify(INPUTS_NODE)}).item.json[${JSON.stringify(input[1])}]`;
    const node = /^node\.([\w-]+)(?:\.(output|exitCode|stdout|stderr|severity))?$/.exec(
      ref,
    );
    if (node !== null) {
      const target = names.get(node[1] ?? '');
      if (target === undefined) return null;
      if (node[2] === 'severity')
        notes.add(
          'Review severity has no n8n field; the reviewer output is used instead.',
        );
      const field =
        node[2] === 'exitCode' ? 'exitCode' : node[2] === 'stderr' ? 'stderr' : 'stdout';
      return `$(${nameLiteral(target)}).item.json.${field}`;
    }
    const ticket = /^ticket\.(key|title|description|acceptanceCriteria)$/.exec(ref);
    if (ticket !== null) {
      const ticketNode = workflow.nodes.find((n) => n.type === 'ticket');
      const target = ticketNode === undefined ? undefined : names.get(ticketNode.id);
      if (target === undefined) return null;
      const path =
        ticket[1] === 'key'
          ? 'key'
          : ticket[1] === 'title'
            ? 'fields.summary'
            : 'fields.description';
      return `$(${nameLiteral(target)}).item.json.${path}`;
    }
    return null;
  };
  const unknownRef = (ref: string): string => {
    notes.add(
      `The reference {{${ref}}} has no n8n equivalent and was kept as the text [[${ref}]].`,
    );
    return `[[${ref}]]`;
  };

  /**
   * One n8n parameter. `q` quotes a shell word and escapes values inside it;
   * `raw` inserts values as they are (a shell script, a field); `done` adds
   * the `=` that turns on n8n expressions when a value was inserted.
   */
  const param = (): {
    q: Quote;
    raw: (text: string) => string;
    done: (text: string) => string;
  } => {
    let expression = false;
    const q: Quote = (arg) => {
      if (!arg.includes('{{')) return shellQuote(arg);
      let out = '';
      let last = 0;
      for (const match of arg.matchAll(REF)) {
        out += arg.slice(last, match.index).replaceAll("'", `'\\''`);
        const ref = (match[1] ?? '').trim();
        const path = pathOf(ref);
        if (path === null) out += unknownRef(ref).replaceAll("'", `'\\''`);
        else {
          expression = true;
          out += `{{ ${inQuotes(path)} }}`;
        }
        last = match.index + match[0].length;
      }
      out += arg.slice(last).replaceAll("'", `'\\''`);
      return `'${out}'`;
    };
    const raw = (text: string): string =>
      text.replace(REF, (_whole, inner: string) => {
        const ref = inner.trim();
        const path = pathOf(ref);
        if (path === null) return unknownRef(ref);
        expression = true;
        return `{{ ${path} }}`;
      });
    return { q, raw, done: (text) => (expression ? `=${text}` : text) };
  };

  const cdPrefix = (config: NodeConfig): string => {
    const dir = (config.workingDir ?? workflow.defaults?.repoDir ?? '').trim();
    return dir === '' ? '' : `cd ${shellQuote(dir)} && `;
  };

  const layout = arrangeWorkflowPositions(workflow.nodes, workflow.edges, {
    direction: 'horizontal',
  });
  const position = (node: WorkflowNode): [number, number] => {
    const p = layout[node.id] ?? node.position;
    return [Math.round(p.x * 1.1), Math.round(p.y * 0.9)];
  };

  const failureSources = new Set(
    workflow.edges
      .filter((e) =>
        /^(failure|fail|error|on failure|on error)$/i.test((e.label ?? '').trim()),
      )
      .map((e) => e.source),
  );

  const nodes: N8nNode[] = [];
  const execute = (node: WorkflowNode, command: string, note?: string): N8nNode => ({
    id: stableUuid(`${workflow.id}:${node.id}`),
    name: names.get(node.id) ?? node.id,
    type: 'n8n-nodes-base.executeCommand',
    typeVersion: 1,
    position: position(node),
    parameters: { command },
    ...(note === undefined ? {} : { notes: note, notesInFlow: true }),
  });
  const placeholder = (node: WorkflowNode, note: string): N8nNode => ({
    id: stableUuid(`${workflow.id}:${node.id}`),
    name: names.get(node.id) ?? node.id,
    type: 'n8n-nodes-base.noOp',
    typeVersion: 1,
    position: position(node),
    parameters: {},
    notes: note,
    notesInFlow: true,
  });

  for (const node of workflow.nodes) {
    const name = names.get(node.id) ?? node.id;
    const id = stableUuid(`${workflow.id}:${node.id}`);
    const c = node.config;
    if (
      workflow.nodes.some((n) => n.type === 'git' && n.config.gitOp?.op === 'activity') &&
      (node.type === 'agent' || node.type === 'git')
    ) {
      nodes.push(
        placeholder(
          node,
          'Motif uses local run history and restricted profiles. Rebuild the report in Orchevia.',
        ),
      );
      continue;
    }
    const missing = missingIn(node);
    if (missing !== undefined) {
      const waits = waitingCommand(node);
      const command = waits === null ? '' : ` The command was: ${waits.join(' ')}`;
      nodes.push(
        placeholder(node, `This step is not finished. ${missing.trim()}${command}`),
      );
      notes.add(
        `“${name}” is not finished. Orchevia stops there, but n8n goes past it: replace that node before you use the workflow.`,
      );
      continue;
    }
    switch (node.type) {
      case 'start':
        nodes.push({
          id,
          name,
          type: 'n8n-nodes-base.manualTrigger',
          typeVersion: 1,
          position: position(node),
          parameters: {},
        });
        break;
      case 'end':
        nodes.push({
          id,
          name,
          type: 'n8n-nodes-base.noOp',
          typeVersion: 1,
          position: position(node),
          parameters: {},
        });
        break;
      case 'command': {
        const args = c.args ?? [];
        const exe = (c.executable ?? '').trim();
        const p = param();
        let command: string;
        if (c.scriptFile !== undefined)
          command = [exe || 'bash', c.scriptFile, ...args].map(p.q).join(' ');
        else if (exe === 'sh' && args[0] === '-c' && args.length === 2)
          // n8n runs commands with sh: the step's own script goes in as it is,
          // and its values as shell text, as in Orchevia.
          command = p.raw(args[1] ?? '');
        else command = [exe, ...args].map(p.q).join(' ');
        nodes.push(execute(node, p.done(cdPrefix(c) + command)));
        break;
      }
      case 'agent': {
        const profile = profiles.find((p) => p.id === c.agentProfileId);
        const adapter: AdapterKind = profile?.adapter ?? 'claude';
        const context = (c.contextRefs ?? [])
          .filter((ref) => names.has(ref))
          .map(
            (ref) => `\n\nOutput of "${names.get(ref) ?? ref}":\n{{node.${ref}.output}}`,
          )
          .join('');
        const prompt = wholeTask(workflow.defaults, node) + context;
        if (isElsewhere(profile?.connection)) {
          const host = connectionHost(profile?.connection ?? { service: '' });
          nodes.push(
            placeholder(
              node,
              `Ask the agent “${profile?.name ?? ''}” at ${host ?? 'its address'} with this prompt:\n\n${prompt}`,
            ),
          );
          break;
        }
        if (adapter === 'direct') {
          const model = profile?.model ?? 'the model you like';
          nodes.push(
            placeholder(
              node,
              `Add an AI node of ${serviceName(profile?.connection?.service)} with ${model} and this prompt:\n\n${prompt}`,
            ),
          );
          break;
        }
        const p = param();
        nodes.push(
          execute(
            node,
            p.done(cdPrefix(c) + CLI_PROMPT[adapter](prompt, profile?.model, p.q)),
            `AI agent step (${profile?.name ?? c.agentRole ?? 'default profile'}). Runs the local CLI; n8n must run where it is installed and signed in.`,
          ),
        );
        notes.add(
          'AI agent steps call your local CLI through Execute Command nodes, so n8n must run on a machine where that CLI is installed and signed in. Permission levels and sessions stay with the CLI’s own settings.',
        );
        if (profile?.adapter === 'custom')
          notes.add(
            'Custom CLI steps use "your-cli" as a placeholder command; edit it in n8n.',
          );
        break;
      }
      case 'git': {
        const p = param();
        nodes.push(
          c.gitOp === undefined || c.gitOp.op === 'activity'
            ? placeholder(node, 'Git step without an operation.')
            : execute(node, p.done(cdPrefix(c) + gitCommand(c.gitOp, p.q))),
        );
        break;
      }
      case 'github': {
        const p = param();
        nodes.push(
          c.githubOp === undefined
            ? placeholder(node, 'GitHub step without an operation.')
            : isOnlyHere(c.githubOp)
              ? placeholder(node, `${GITHUB_WORDS[c.githubOp.op]}: Orchevia only.`)
              : execute(node, p.done(cdPrefix(c) + githubCommand(c.githubOp, p.q))),
        );
        break;
      }
      case 'approval':
        nodes.push({
          id,
          name,
          type: 'n8n-nodes-base.wait',
          typeVersion: 1.1,
          position: position(node),
          parameters: { resume: 'webhook', options: {} },
          notes: c.message ?? 'Approve to continue.',
          notesInFlow: true,
        });
        notes.add(
          'Approvals become Wait nodes that resume on their webhook URL. Swap in a "Send and wait for response" node (Slack, Gmail, Telegram) to approve from chat.',
        );
        break;
      case 'condition': {
        const clauses: ConditionClause[] = c.condition?.clauses ?? [];
        nodes.push({
          id,
          name,
          type: 'n8n-nodes-base.if',
          typeVersion: 2.2,
          position: position(node),
          parameters: {
            conditions: {
              options: {
                caseSensitive: true,
                leftValue: '',
                typeValidation: 'loose',
                version: 2,
              },
              conditions: clauses.map((clause, index) => {
                const p = param();
                return {
                  id: stableUuid(`${workflow.id}:${node.id}:${String(index)}`),
                  leftValue:
                    clauseOp(clause) === 'verdictIs'
                      ? `${VERDICT_START}${pathOf(clause.left) ?? '""'}${VERDICT_END}`
                      : p.done(p.raw(`{{${clause.left}}}`)),
                  rightValue:
                    namedValue(clause) === null
                      ? clause.right
                      : ((q) => q.done(q.raw(clause.right)))(param()),
                  operator: OP_TO_N8N[clause.op],
                };
              }),
              combinator: c.condition?.logic ?? 'and',
            },
            looseTypeValidation: true,
            options: {},
          },
        });
        break;
      }
      case 'ticket':
        nodes.push({
          id,
          name,
          type: 'n8n-nodes-base.jira',
          typeVersion: 1,
          position: position(node),
          parameters: {
            resource: 'issue',
            operation: 'get',
            issueKey: ((p) => p.done(p.raw(c.ticketKey ?? '')))(param()),
            additionalFields: {},
          },
        });
        notes.add(
          "Ticket steps become Jira nodes; connect your Jira credentials in n8n (for Shortcut stories, use an HTTP Request node with Shortcut's API instead).",
        );
        break;
      case 'mcp':
        nodes.push({
          id,
          name,
          type: 'n8n-nodes-base.noOp',
          typeVersion: 1,
          position: position(node),
          parameters: {},
          notes: `MCP tool "${c.mcpTool ?? ''}"${
            c.mcpArgs !== undefined && Object.keys(c.mcpArgs).length > 0
              ? ` with ${JSON.stringify(c.mcpArgs)}`
              : ''
          }. Replace with an AI Agent that has the MCP Client tool.`,
          notesInFlow: true,
        });
        notes.add(
          'n8n calls MCP tools only from an AI Agent (MCP Client tool), so MCP steps become placeholders with the tool name and arguments in their notes.',
        );
        break;
      case 'http': {
        if (c.appAction !== undefined) {
          const { fields } = c.appAction;
          const filled = Object.entries(fields).map(([key, text]) => `${key}: ${text}`);
          nodes.push({
            id,
            name,
            type: 'n8n-nodes-base.noOp',
            typeVersion: 1,
            position: position(node),
            parameters: {},
            notes: [`${appActionTitle(c.appAction)}.`, ...filled].join('\n'),
            notesInFlow: true,
          });
          notes.add(
            'Ready actions of business apps have other names in n8n, so those steps become placeholders with what was filled in.',
          );
          break;
        }
        if (c.website !== undefined) {
          nodes.push({
            id,
            name,
            type: 'n8n-nodes-base.noOp',
            typeVersion: 1,
            position: position(node),
            parameters: {},
            notes: `${websiteText(c.website)}. Only Orchevia can open that website.`,
            notesInFlow: true,
          });
          notes.add(
            'n8n cannot read a website that you showed in Orchevia, so that step becomes a placeholder.',
          );
          break;
        }
        const http = c.http ?? { url: '' };
        const value = (text: string): string => ((p) => p.done(p.raw(text)))(param());
        const list = (pairs: readonly Pair[] | undefined): Record<string, unknown> => ({
          parameters: (pairs ?? []).map((pair) => ({
            name: pair.name,
            value: value(pair.value ?? ''),
          })),
        });
        nodes.push({
          id,
          name,
          type: 'n8n-nodes-base.httpRequest',
          typeVersion: 4.2,
          position: position(node),
          parameters: {
            method: (http.method ?? 'get').toUpperCase(),
            url: value(http.url),
            ...(http.query === undefined
              ? {}
              : { sendQuery: true, queryParameters: list(http.query) }),
            ...(http.headers === undefined
              ? {}
              : { sendHeaders: true, headerParameters: list(http.headers) }),
            ...(http.body === undefined
              ? {}
              : http.body.type === 'form'
                ? {
                    sendBody: true,
                    contentType: 'form-urlencoded',
                    bodyParameters: list(http.body.fields),
                  }
                : {
                    sendBody: true,
                    contentType: 'raw',
                    rawContentType:
                      http.body.type === 'json' ? 'application/json' : 'text/plain',
                    body: value(http.body.text),
                  }),
            options: {
              response: {
                response: { responseFormat: 'text', outputPropertyName: 'stdout' },
              },
            },
          },
        });
        if (http.auth !== undefined)
          notes.add(
            `"${name}" signs in with a saved key, which is not exported. Choose a credential in n8n.`,
          );
        if ((http.keep ?? 'text') !== 'raw')
          notes.add(
            'Orchevia turns a page into readable text or a list. In n8n the step returns the page as it comes.',
          );
        break;
      }
      case 'wait':
        nodes.push({
          id,
          name,
          type: 'n8n-nodes-base.wait',
          typeVersion: 1.1,
          position: position(node),
          parameters: { amount: c.waitSecs ?? 0, unit: 'seconds' },
        });
        break;
      case 'data':
      case 'message':
      case 'file':
        nodes.push({
          id,
          name,
          type: 'n8n-nodes-base.noOp',
          typeVersion: 1,
          position: position(node),
          parameters: {},
          notes:
            node.type === 'data'
              ? `${dataChangeText(c.data)} of ${c.data?.source ?? ''}. Replace with the matching n8n list nodes.`
              : node.type === 'file'
                ? `${fileText(c.file)} (${c.file?.path ?? ''}). Replace with Read/Write Files from Disk.`
                : c.draft !== undefined
                  ? `${replyDraftText(c.draft)}: ${c.message ?? ''}. Replace with the node of Microsoft Outlook.`
                  : `Sends: ${c.message ?? ''}. Replace with the node of your chat or email service.`,
          notesInFlow: true,
        });
        notes.add(
          'Steps that work on a list, use a file or send a message become placeholders that say what they do.',
        );
        break;
      case 'workflow':
        nodes.push({
          id,
          name,
          type: 'n8n-nodes-base.noOp',
          typeVersion: 1,
          position: position(node),
          parameters: {},
          notes: `Runs another Orchevia workflow${
            c.forEach === undefined ? '' : ` for each item of ${c.forEach}`
          }${
            Object.keys(c.workflowInputs ?? {}).length > 0
              ? ` with ${JSON.stringify(c.workflowInputs)}`
              : ''
          }. Export that workflow too and replace this node with Execute Workflow.`,
          notesInFlow: true,
        });
        notes.add(
          'Steps that run another workflow become placeholders. Export those workflows too, then replace each placeholder with an Execute Workflow node.',
        );
        break;
    }
  }

  if (inputs.length > 0) {
    const start = workflow.nodes.find((n) => n.type === 'start');
    const [sx, sy] = start === undefined ? [0, 0] : position(start);
    nodes.push({
      id: stableUuid(`${workflow.id}:__inputs`),
      name: INPUTS_NODE,
      type: 'n8n-nodes-base.set',
      typeVersion: 3.4,
      position: [sx + 110, sy + 160],
      parameters: {
        assignments: {
          assignments: inputs.map((input) => ({
            id: stableUuid(`${workflow.id}:input:${input.name}`),
            name: input.name,
            value: input.default ?? '',
            type: 'string',
          })),
        },
        options: {},
      },
      notes: 'Fill in the run inputs here before executing.',
      notesInFlow: true,
    });
    notes.add(
      `Run inputs (${inputs.map((i) => i.name).join(', ')}) become fields on a "${INPUTS_NODE}" node after the trigger.`,
    );
  }

  for (const id of failureSources) {
    const failing = nodes.find((n) => n.name === names.get(id));
    if (failing !== undefined) failing.onError = 'continueErrorOutput';
  }
  if (
    workflow.nodes.some(
      (n) =>
        n.config.timeoutSecs !== undefined ||
        n.config.retry !== undefined ||
        (n.config.maxVisits ?? 1) > 1,
    ) ||
    workflow.limits !== undefined
  )
    notes.add(
      'Timeouts, retries, loop limits and usage limits are not exported; set the ones you need on the n8n nodes.',
    );

  // No prototype: a step may be named "__proto__" or "constructor".
  const connections = Object.create(null) as N8nWorkflow['connections'];
  const link = (from: string, output: number, to: string): void => {
    const main = (connections[from] ??= { main: [] }).main ?? [];
    while (main.length <= output) main.push([]);
    (main[output] ??= []).push({ node: to, type: 'main', index: 0 });
    connections[from] = { main };
  };
  for (const id of startIds) {
    if (inputs.length > 0) link(names.get(id) ?? id, 0, INPUTS_NODE);
  }
  for (const edge of workflow.edges) {
    const from = names.get(edge.source);
    const to = names.get(edge.target);
    if (from === undefined || to === undefined) continue;
    const label = (edge.label ?? '').trim().toLowerCase();
    const kind = kindOf.get(edge.source);
    let output = 0;
    if (kind === 'condition')
      output = ['false', 'no', 'on false'].includes(label) ? 1 : 0;
    else if (/^(failure|fail|error|on failure|on error)$/.test(label)) output = 1;
    const source = startIds.has(edge.source) && inputs.length > 0 ? INPUTS_NODE : from;
    link(source, output, to);
  }

  return {
    workflow: {
      name: workflow.name,
      nodes,
      connections,
      settings: { executionOrder: 'v1' },
      pinData: {},
      meta: { generatedBy: 'Orchevia' },
    },
    notes: [...notes],
  };
}
