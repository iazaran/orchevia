import { FileStepEditor } from './FileStepEditor';
import { useEffect, useId, useState } from 'react';
import { getBackend } from '../lib/backend';
import {
  ADAPTER_LABELS,
  profileModelName,
  effortLabel,
  profileOptionLabel,
  profilesForRole,
  referencedVariables,
} from '../lib/agents';
import {
  clauseOp,
  parseCondition,
  renderCondition,
  withClauseOp,
  type ClauseOp,
} from '../lib/conditions';
import {
  NODE_KIND_META,
  commandArgv,
  commandWorkingFolder,
  scriptPathFromPicked,
  setWorkflowDefaults,
  setWorkflowWorktree,
  setWorkflowMemory,
  memoryNameProblem,
  commandModeBlocker,
  inputPathKind,
  inputValueKind,
  isPublicationStep,
  scriptPathNeedsDrive,
  toCommandMode,
  toScriptMode,
  type NodeConfig,
  type NodeKind,
  type Workflow,
  type WorkflowInput,
} from '../lib/workflow';
import { keepMark, mayOnlyRead } from '../lib/rehearsal';
import { profileGrants } from '../lib/permissions';
import { DirPicker } from './DirPicker';
import { BranchPicker } from './BranchPicker';
import { ToolRulesField } from './ToolRulesField';
import {
  ListStepEditor,
  MessageStepEditor,
  WaitStepEditor,
  WebStepEditor,
} from './PlainStepEditors';
import { WorkflowStepEditor } from './WorkflowStepEditor';
import { KeyValueTextarea, LinesTextarea } from './DraftText';
import { Notice, useNoticeMessage } from './Notice';
import { useAppStore } from '../store';
import { errorMessage } from '../lib/errors';
import { Segmented } from './Segmented';
import { CloseButton } from './CloseButton';
import { confirmDialog } from './ConfirmDialog';
import { workspaceFolder } from '../lib/outputs';
import { cleanMemoryName } from '../lib/run-memory';
import { DEFAULT_QUESTION_ROUNDS, MAX_QUESTION_ROUNDS } from '../lib/questions';
import { examplePath } from '../lib/system';
import { useSystem } from './useSystem';
import { StandingNote } from './ApprovalOffer';

/** Kinds of step that can publish (the rest only route or wait). */
const WORKING_KINDS = new Set([
  'command',
  'agent',
  'git',
  'github',
  'ticket',
  'mcp',
  'workflow',
  'http',
  'message',
]);

/** The settings of the steps that need no AI and no program. */
const PLAIN_EDITORS: Partial<Record<NodeKind, typeof WebStepEditor>> = {
  http: WebStepEditor,
  data: ListStepEditor,
  wait: WaitStepEditor,
  message: MessageStepEditor,
  file: FileStepEditor,
};

function withoutPublishes(config: NodeConfig): NodeConfig {
  const copy = { ...config };
  delete copy.publishes;
  return copy;
}

const CONDITION_OPS: { value: ClauseOp; label: string }[] = [
  { value: 'equals', label: '== equals' },
  { value: 'verdictIs', label: 'is exactly PASS or FAIL' },
  { value: 'notEquals', label: '!= not equals' },
  { value: 'contains', label: 'contains' },
  { value: 'notContains', label: 'not contains' },
  { value: 'greater', label: '> greater than' },
  { value: 'less', label: '< less than' },
  { value: 'greaterOrEqual', label: '>= at least' },
  { value: 'lessOrEqual', label: '<= at most' },
];

const EDGE_LABELS = ['', 'success', 'failure', 'true', 'false'];

/**
 * A typed whole number ≥ 0, or null for anything else. Steps store these
 * as unsigned integers, so a field ignores "1.5", "-1" or "7a" (React
 * then puts the field back to the stored value) instead of saving a value
 * the desktop app cannot read.
 */
function wholeNumber(text: string): number | null {
  const value = Number(text.trim());
  return text.trim() !== '' && Number.isInteger(value) && value >= 0 ? value : null;
}

function useNodeConfig(
  workflow: Workflow,
  nodeId: string,
): {
  patchNode: (config: WorkflowNode['config'], label?: string) => void;
} {
  const updateActiveWorkflow = useAppStore((s) => s.updateActiveWorkflow);
  const patchNode = (config: WorkflowNode['config'], label?: string): void => {
    updateActiveWorkflow({
      ...workflow,
      nodes: workflow.nodes.map((n) => {
        if (n.id !== nodeId) return n;
        const updated = { ...n, config };
        // A cleared label falls back to the step's kind everywhere it shows.
        if (label === undefined || label.trim() === '') {
          delete updated.label;
        } else {
          updated.label = label;
        }
        return updated;
      }),
    });
  };
  return { patchNode };
}

type WorkflowNode = import('../lib/workflow').WorkflowNode;

const GIT_OPS = [
  'status',
  'diffSummary',
  'activity',
  'branchCreate',
  'checkout',
  'stage',
  'commit',
  'worktreeAdd',
  'worktreeRemove',
  'worktreeList',
  'remotes',
] as const;

export function GitEditor({
  workflow,
  nodeId,
}: {
  workflow: Workflow;
  nodeId: string;
}): React.JSX.Element {
  const { patchNode } = useNodeConfig(workflow, nodeId);
  const node = workflow.nodes.find((n) => n.id === nodeId);
  if (node === undefined) return <></>;
  const op = node.config.gitOp ?? { op: 'status' as const };
  const setOp = (next: typeof op): void => {
    patchNode({ ...node.config, gitOp: next }, node.label);
  };
  const setWorkdir = (value: string): void => {
    const config = { ...node.config };
    if (value.trim() === '') {
      delete config.workingDir;
    } else {
      config.workingDir = value.trim();
    }
    patchNode(config, node.label);
  };
  return (
    <>
      <div className="field">
        <label className="field-label" htmlFor={`git-op-${nodeId}`}>
          Operation
        </label>
        <select
          id={`git-op-${nodeId}`}
          className="input"
          value={op.op}
          onChange={(e) => {
            const next = e.target.value as (typeof GIT_OPS)[number];
            setOp(defaultGitOp(next));
          }}
        >
          {GIT_OPS.map((o) => (
            <option key={o} value={o}>
              {o}
            </option>
          ))}
        </select>
      </div>
      <DirPicker
        id={`git-dir-${nodeId}`}
        label="Repository directory (blank = workflow default)"
        value={node.config.workingDir ?? ''}
        onChange={setWorkdir}
      />
      {op.op === 'activity' && (
        <p className="field-hint">
          Motif checks the latest 20 commits. The Motif templates add optional workflow
          history and GitHub sources. Only read-only steps and one tool-free Claude
          summary are supported.
        </p>
      )}
      {op.op === 'branchCreate' && (
        <GitTextField
          label="Branch name (blank = workflow default)"
          value={op.name}
          placeholder="feature/DEV-1234"
          onChange={(name) => setOp({ ...op, name })}
        />
      )}
      {op.op === 'checkout' && (
        <>
          <GitTextField
            label="Branch name (blank = workflow default)"
            value={op.name}
            placeholder="main"
            onChange={(name) => setOp({ ...op, name })}
          />
          <label className="field-hint" style={{ display: 'flex', gap: 6 }}>
            <input
              type="checkbox"
              checked={op.allowDirty ?? false}
              onChange={(e) => {
                setOp({ ...op, allowDirty: e.target.checked });
              }}
            />
            Allow switching with dirty worktree (never discards)
          </label>
        </>
      )}
      {op.op === 'stage' && (
        <div className="field">
          <label className="field-label" htmlFor={`git-paths-${nodeId}`}>
            Paths (one per line, explicit)
          </label>
          <LinesTextarea
            id={`git-paths-${nodeId}`}
            rows={2}
            value={op.paths ?? []}
            onChange={(paths) => {
              setOp({ ...op, paths });
            }}
          />
        </div>
      )}
      {op.op === 'commit' && (
        <GitTextField
          label="Message (supports {{input.*}} — e.g. {{input.commitMessage}})"
          value={op.message}
          placeholder="Implement DEV-1234 or {{input.commitMessage}}"
          onChange={(message) => setOp({ ...op, message })}
          textarea
        />
      )}
      {op.op === 'worktreeAdd' && (
        <>
          <GitTextField
            label="Worktree path"
            value={op.path}
            placeholder="/tmp/wt-DEV-1234"
            onChange={(path) => setOp({ ...op, path })}
          />
          <GitTextField
            label="Branch (optional, created when new)"
            value={op.branch ?? ''}
            placeholder="feature/DEV-1234"
            onChange={(branch) =>
              setOp({ ...op, branch: branch === '' ? undefined : branch })
            }
          />
        </>
      )}
      {op.op === 'worktreeRemove' && (
        <GitTextField
          label="Worktree path"
          value={op.path}
          placeholder="/tmp/wt-DEV-1234"
          onChange={(path) => setOp({ ...op, path })}
        />
      )}
      <span className="field-hint">
        Mutations refuse dirty/lossy states instead of forcing. Worktree removal only
        works on clean worktrees and never touches the main checkout.
      </span>
    </>
  );
}

function defaultGitOp(next: (typeof GIT_OPS)[number]): import('../lib/workflow').GitOp {
  switch (next) {
    case 'status':
      return { op: 'status' };
    case 'activity':
      return { op: 'activity' };
    case 'diffSummary':
      return { op: 'diffSummary' };
    case 'branchCreate':
      return { op: 'branchCreate', name: '' };
    case 'checkout':
      return { op: 'checkout', name: '' };
    case 'stage':
      return { op: 'stage', paths: [] };
    case 'commit':
      return { op: 'commit', message: '' };
    case 'worktreeAdd':
      return { op: 'worktreeAdd', path: '' };
    case 'worktreeRemove':
      return { op: 'worktreeRemove', path: '' };
    case 'worktreeList':
      return { op: 'worktreeList' };
    case 'remotes':
      return { op: 'remotes' };
  }
}

function GitTextField({
  label,
  value,
  placeholder,
  onChange,
  textarea,
}: {
  label: string;
  value: string;
  placeholder: string;
  onChange: (v: string) => void;
  textarea?: boolean;
}): React.JSX.Element {
  const id = useId();
  return (
    <div className="field">
      <label className="field-label" htmlFor={id}>
        {label}
      </label>
      {textarea === true ? (
        <textarea
          id={id}
          className="textarea"
          rows={2}
          placeholder={placeholder}
          value={value}
          onChange={(e) => {
            onChange(e.target.value);
          }}
        />
      ) : (
        <input
          id={id}
          className="input"
          placeholder={placeholder}
          value={value}
          onChange={(e) => {
            onChange(e.target.value);
          }}
        />
      )}
    </div>
  );
}

const GITHUB_OPS = [
  'prStatus',
  'listPrs',
  'prDetails',
  'prFiles',
  'prChecks',
  'createPr',
  'postComment',
  'waitChecks',
  'runWorkflow',
  'issueDetails',
  'listIssues',
  'commentIssue',
] as const;

/** What each GitHub operation does, under the operation picker. */
const GITHUB_OP_HINTS: Partial<Record<(typeof GITHUB_OPS)[number], string>> = {
  waitChecks:
    'Waits until CI finishes and fails the step when a check fails, with the end of the failed logs as its output (route a failure edge to a fix step). PR number 0 uses the run’s prNumber input, else the checks on the folder’s current commit (after a push). Waits up to the step timeout, an hour by default.',
  runWorkflow:
    'Starts a GitHub Actions workflow that has a workflow_dispatch trigger (a build, a release, an app store upload), waits for it, and can download its artifacts into a folder of the repository. Fails when the run fails, with the failed logs as its output.',
  issueDetails:
    'Reads a GitHub issue. Later steps use {{ticket.key}}, {{ticket.title}}, {{ticket.description}} and {{ticket.url}}, as with a Jira ticket. Number 0 uses the run’s issueNumber input.',
  listIssues: 'Lists issues (open by default), optionally with one label.',
  commentIssue: 'Posts a comment on an issue. Number 0 uses the run’s issueNumber input.',
};

export function GitHubEditor({
  workflow,
  nodeId,
}: {
  workflow: Workflow;
  nodeId: string;
}): React.JSX.Element {
  const { patchNode } = useNodeConfig(workflow, nodeId);
  const node = workflow.nodes.find((n) => n.id === nodeId);
  if (node === undefined) return <></>;
  const op = node.config.githubOp ?? { op: 'prStatus' as const };
  const setOp = (next: typeof op): void => {
    patchNode({ ...node.config, githubOp: next }, node.label);
  };
  return (
    <>
      <div className="field">
        <label className="field-label" htmlFor={`gh-op-${nodeId}`}>
          Operation
        </label>
        <select
          id={`gh-op-${nodeId}`}
          className="input"
          value={op.op}
          onChange={(e) => {
            const next = e.target.value as (typeof GITHUB_OPS)[number];
            setOp(defaultGitHubOp(next));
          }}
        >
          {GITHUB_OPS.map((o) => (
            <option key={o} value={o}>
              {o}
            </option>
          ))}
        </select>
        {GITHUB_OP_HINTS[op.op] !== undefined && (
          <span className="field-hint">{GITHUB_OP_HINTS[op.op]}</span>
        )}
      </div>
      <DirPicker
        id={`gh-dir-${nodeId}`}
        label="Repository directory (blank = workflow default)"
        value={node.config.workingDir ?? ''}
        onChange={(v) => {
          const config = { ...node.config };
          if (v.trim() === '') {
            delete config.workingDir;
          } else {
            config.workingDir = v.trim();
          }
          patchNode(config, node.label);
        }}
      />
      {(op.op === 'prDetails' || op.op === 'prFiles' || op.op === 'prChecks') && (
        <GitTextField
          label="PR number"
          value={String(op.number)}
          placeholder="7"
          onChange={(v) => {
            // Cleared while retyping reads as 0, as before.
            const number = v.trim() === '' ? 0 : wholeNumber(v);
            if (number !== null) setOp({ ...op, number });
          }}
        />
      )}
      {op.op === 'listPrs' && (
        <GitTextField
          label="State"
          value={op.state ?? 'open'}
          placeholder="open"
          onChange={(state) => setOp({ ...op, state })}
        />
      )}
      {op.op === 'createPr' && (
        <>
          <GitTextField
            label="Title (required)"
            value={op.title}
            placeholder="Implement DEV-1234"
            onChange={(title) => setOp({ ...op, title })}
          />
          <GitTextField
            label="Body (supports {{…}})"
            value={op.body ?? ''}
            placeholder="Summary…"
            onChange={(body) => setOp({ ...op, body })}
            textarea
          />
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
            <GitTextField
              label="Base"
              value={op.base}
              placeholder="main"
              onChange={(base) => setOp({ ...op, base })}
            />
            <GitTextField
              label="Head (blank = workflow default)"
              value={op.head}
              placeholder="feature/DEV-1234"
              onChange={(head) => setOp({ ...op, head })}
            />
          </div>
          <label className="field-hint" style={{ display: 'flex', gap: 6 }}>
            <input
              type="checkbox"
              checked={op.draft ?? false}
              onChange={(e) => {
                setOp({ ...op, draft: e.target.checked });
              }}
            />
            Draft PR
          </label>
        </>
      )}
      {(op.op === 'waitChecks' || op.op === 'issueDetails') && (
        <GitTextField
          label={
            op.op === 'waitChecks'
              ? 'PR number (0 = input or current commit)'
              : 'Issue number'
          }
          value={String(op.number ?? 0)}
          placeholder="0"
          onChange={(v) => {
            const number = v.trim() === '' ? 0 : wholeNumber(v);
            if (number !== null) setOp({ ...op, number });
          }}
        />
      )}
      {op.op === 'listIssues' && (
        <>
          <GitTextField
            label="State (open, closed or all)"
            value={op.state ?? ''}
            placeholder="open"
            onChange={(state) => {
              const next = { ...op };
              if (state.trim() === '') delete next.state;
              else next.state = state.trim();
              setOp(next);
            }}
          />
          <GitTextField
            label="Label (optional)"
            value={op.label ?? ''}
            placeholder="bug"
            onChange={(label) => {
              const next = { ...op };
              if (label.trim() === '') delete next.label;
              else next.label = label;
              setOp(next);
            }}
          />
        </>
      )}
      {op.op === 'runWorkflow' && (
        <>
          <GitTextField
            label="Workflow file or name"
            value={op.workflow}
            placeholder="build.yml"
            onChange={(workflow) => setOp({ ...op, workflow })}
          />
          <GitTextField
            label="Branch or tag (blank = workflow default, else the repository's)"
            value={op.ref ?? ''}
            placeholder="main"
            onChange={(ref) => {
              const next = { ...op };
              if (ref.trim() === '') delete next.ref;
              else next.ref = ref;
              setOp(next);
            }}
          />
          <div className="field">
            <label className="field-label" htmlFor={`gh-wf-inputs-${nodeId}`}>
              Workflow inputs (one key=value per line; values may use {'{{…}}'})
            </label>
            <KeyValueTextarea
              id={`gh-wf-inputs-${nodeId}`}
              className="textarea"
              rows={3}
              value={op.inputs ?? {}}
              onChange={(inputs) => {
                const next = { ...op };
                if (Object.keys(inputs).length === 0) delete next.inputs;
                else next.inputs = inputs;
                setOp(next);
              }}
            />
          </div>
          <GitTextField
            label="Download artifacts to (optional folder in the repository)"
            value={op.artifactsDir ?? ''}
            placeholder="build-artifacts"
            onChange={(dir) => {
              const next = { ...op };
              if (dir.trim() === '') delete next.artifactsDir;
              else next.artifactsDir = dir;
              setOp(next);
            }}
          />
        </>
      )}
      {op.op === 'commentIssue' && (
        <>
          <GitTextField
            label="Issue number"
            value={String(op.number)}
            placeholder="7"
            onChange={(v) => {
              const number = v.trim() === '' ? 0 : wholeNumber(v);
              if (number !== null) setOp({ ...op, number });
            }}
          />
          <GitTextField
            label="Body (explicit action)"
            value={op.body}
            placeholder="Fixed in …"
            onChange={(body) => setOp({ ...op, body })}
            textarea
          />
        </>
      )}
      {op.op === 'postComment' && (
        <>
          <GitTextField
            label="PR number"
            value={String(op.number)}
            placeholder="7"
            onChange={(v) => {
              // Cleared while retyping reads as 0, as before.
              const number = v.trim() === '' ? 0 : wholeNumber(v);
              if (number !== null) setOp({ ...op, number });
            }}
          />
          <GitTextField
            label="Body (explicit action)"
            value={op.body}
            placeholder="Review notes…"
            onChange={(body) => setOp({ ...op, body })}
            textarea
          />
        </>
      )}
      <span className="field-hint">
        Uses your <code>gh</code> auth — Orchevia never sees tokens. Remote writes (create
        PR, comment, run a workflow) only happen when this node runs.
      </span>
    </>
  );
}

function defaultGitHubOp(
  next: (typeof GITHUB_OPS)[number],
): import('../lib/workflow').GitHubOp {
  switch (next) {
    case 'prStatus':
      return { op: 'prStatus' };
    case 'listPrs':
      return { op: 'listPrs', state: 'open' };
    case 'prDetails':
      return { op: 'prDetails', number: 0 };
    case 'prFiles':
      return { op: 'prFiles', number: 0 };
    case 'prChecks':
      return { op: 'prChecks', number: 0 };
    case 'createPr':
      return { op: 'createPr', title: '', body: '', base: 'main', head: '', draft: true };
    case 'postComment':
      return { op: 'postComment', number: 0, body: '' };
    case 'waitChecks':
      return { op: 'waitChecks', number: 0 };
    case 'runWorkflow':
      return { op: 'runWorkflow', workflow: '' };
    case 'issueDetails':
      return { op: 'issueDetails', number: 0 };
    case 'listIssues':
      return { op: 'listIssues', state: 'open' };
    case 'commentIssue':
      return { op: 'commentIssue', number: 0, body: '' };
  }
}

export function TicketEditor({
  workflow,
  nodeId,
}: {
  workflow: Workflow;
  nodeId: string;
}): React.JSX.Element {
  const mcpServers = useAppStore((s) => s.mcpServers);
  const { patchNode } = useNodeConfig(workflow, nodeId);
  const node = workflow.nodes.find((n) => n.id === nodeId);
  if (node === undefined) return <></>;
  return (
    <>
      <div className="field">
        <label className="field-label" htmlFor={`ticket-key-${nodeId}`}>
          Ticket key (supports {'{{…}}'})
        </label>
        <input
          id={`ticket-key-${nodeId}`}
          className="input"
          placeholder="DEV-1234, sc-123 or {{input.ticket}}"
          value={node.config.ticketKey ?? ''}
          onChange={(e) => {
            patchNode({ ...node.config, ticketKey: e.target.value }, node.label);
          }}
        />
      </div>
      <div className="field">
        <label className="field-label" htmlFor={`ticket-server-${nodeId}`}>
          Ticket server (Jira or Shortcut)
        </label>
        <select
          id={`ticket-server-${nodeId}`}
          className="input"
          value={node.config.mcpServerId ?? ''}
          onChange={(e) => {
            patchNode({ ...node.config, mcpServerId: e.target.value }, node.label);
          }}
        >
          <option value="">— Select a server —</option>
          {mcpServers.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name} ({s.enabled ? 'enabled' : 'disabled'})
            </option>
          ))}
        </select>
        <span className="field-hint">
          Reads a Jira issue (<code>jira_get_issue</code>) or a Shortcut story (
          <code>stories-get-by-id</code>: a number, sc-123 or a link), whichever the
          server has. Ticket fields become{' '}
          <code>ticket.key/title/description/acceptanceCriteria</code>. Ticket text is
          untrusted input — passed to agents as data, never executed.
        </span>
      </div>
    </>
  );
}

export function McpNodeEditor({
  workflow,
  nodeId,
}: {
  workflow: Workflow;
  nodeId: string;
}): React.JSX.Element {
  const mcpServers = useAppStore((s) => s.mcpServers);
  const { patchNode } = useNodeConfig(workflow, nodeId);
  const node = workflow.nodes.find((n) => n.id === nodeId);
  if (node === undefined) return <></>;
  return (
    <>
      <div className="field">
        <label className="field-label" htmlFor={`mcp-server-${nodeId}`}>
          Server
        </label>
        <select
          id={`mcp-server-${nodeId}`}
          className="input"
          value={node.config.mcpServerId ?? ''}
          onChange={(e) => {
            patchNode({ ...node.config, mcpServerId: e.target.value }, node.label);
          }}
        >
          <option value="">— Select a server —</option>
          {mcpServers.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name} ({s.enabled ? 'enabled' : 'disabled'})
            </option>
          ))}
        </select>
      </div>
      <GitTextField
        label="Tool name"
        value={node.config.mcpTool ?? ''}
        placeholder="jira_get_issue"
        onChange={(mcpTool) => patchNode({ ...node.config, mcpTool }, node.label)}
      />
      <div className="field">
        <label className="field-label" htmlFor={`mcp-args-${nodeId}`}>
          Arguments (one KEY=value per line, values support {'{{…}}'})
        </label>
        <KeyValueTextarea
          id={`mcp-args-${nodeId}`}
          rows={3}
          placeholder="key=DEV-1234"
          value={node.config.mcpArgs ?? {}}
          onChange={(mcpArgs) => {
            patchNode({ ...node.config, mcpArgs }, node.label);
          }}
        />
        <span className="field-hint">
          Invocation is explicit and recorded with server/tool provenance.
        </span>
      </div>
    </>
  );
}

export function ConditionEditor({
  workflow,
  nodeId,
}: {
  workflow: Workflow;
  nodeId: string;
}): React.JSX.Element {
  const updateActiveWorkflow = useAppStore((s) => s.updateActiveWorkflow);
  const [textError, setTextError] = useState<string | null>(null);
  // A half-typed expression is not an error yet: it shows once the field is left.
  const [textErrorShown, setTextErrorShown] = useState(false);
  const [textDraft, setTextDraft] = useState<{
    condition: string;
    text: string;
  } | null>(null);
  const node = workflow.nodes.find((n) => n.id === nodeId);
  if (node === undefined) return <></>;
  const condition = node.config.condition ?? { logic: 'or' as const, clauses: [] };

  const setCondition = (next: typeof condition): void => {
    updateActiveWorkflow({
      ...workflow,
      nodes: workflow.nodes.map((n) =>
        n.id === nodeId ? { ...n, config: { ...n.config, condition: next } } : n,
      ),
    });
  };

  const setRight = (index: number, right: string): void => {
    setCondition({
      ...condition,
      clauses: condition.clauses.map((c, i) => (i === index ? { ...c, right } : c)),
    });
  };

  return (
    <>
      {condition.clauses.map((clause, index) => (
        <div key={index} className="field" style={{ display: 'grid', gap: 6 }}>
          <span className="field-label">
            Clause {index + 1}
            {index > 0 ? ` (${condition.logic})` : ''}
          </span>
          <input
            className="input"
            aria-label={`Clause ${String(index + 1)} variable`}
            placeholder="node.review1.severity"
            value={clause.left}
            onChange={(e) => {
              const clauses = condition.clauses.map((c, i) =>
                i === index ? { ...c, left: e.target.value } : c,
              );
              setCondition({ ...condition, clauses });
            }}
          />
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
            <select
              className="input"
              aria-label={`Clause ${String(index + 1)} operator`}
              value={clauseOp(clause)}
              onChange={(e) => {
                const clauses = condition.clauses.map((c, i) =>
                  i === index ? withClauseOp(c, e.target.value as ClauseOp) : c,
                );
                setCondition({ ...condition, clauses });
              }}
            >
              {CONDITION_OPS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
            {clauseOp(clause) === 'verdictIs' ? (
              <select
                className="input"
                aria-label={`Clause ${String(index + 1)} value`}
                aria-describedby={`clause-verdict-${String(index)}`}
                value={clause.right}
                onChange={(e) => {
                  setRight(index, e.target.value);
                }}
              >
                {['PASS', 'FAIL', clause.right]
                  .filter((value, i, all) => all.indexOf(value) === i)
                  .map((value) => (
                    <option key={value} value={value}>
                      {value}
                    </option>
                  ))}
              </select>
            ) : (
              <input
                className="input"
                aria-label={`Clause ${String(index + 1)} value`}
                placeholder="P0"
                value={clause.right}
                onChange={(e) => {
                  setRight(index, e.target.value);
                }}
              />
            )}
          </div>
          {clauseOp(clause) === 'verdictIs' && (
            <span className="field-hint" id={`clause-verdict-${String(index)}`}>
              Any other reply fails this step instead of picking a branch.
            </span>
          )}
          <button
            className="btn btn-ghost"
            onClick={() => {
              setCondition({
                ...condition,
                clauses: condition.clauses.filter((_, i) => i !== index),
              });
            }}
          >
            Remove clause
          </button>
        </div>
      ))}
      <div className="field">
        <div style={{ display: 'flex', gap: 8 }}>
          <button
            className="btn btn-ghost"
            onClick={() => {
              setCondition({
                ...condition,
                clauses: [...condition.clauses, { left: '', op: 'contains', right: '' }],
              });
            }}
          >
            + Add clause
          </button>
          <select
            className="input"
            aria-label="Clause logic"
            value={condition.logic}
            style={{ width: 'auto' }}
            onChange={(e) => {
              setCondition({
                ...condition,
                logic: e.target.value === 'or' ? 'or' : 'and',
              });
            }}
          >
            <option value="and">and</option>
            <option value="or">or</option>
          </select>
        </div>
        <span className="field-hint">
          Left side is always a variable (node./input./workflow.); right side a literal.
          No scripting — comparisons only.
        </span>
      </div>
      <div className="field">
        <label className="field-label" htmlFor={`cond-text-${nodeId}`}>
          Text form (advanced)
        </label>
        <textarea
          id={`cond-text-${nodeId}`}
          className="textarea"
          rows={2}
          value={
            textDraft?.condition === JSON.stringify(condition)
              ? textDraft.text
              : (() => {
                  try {
                    return renderCondition(condition);
                  } catch {
                    return '';
                  }
                })()
          }
          aria-invalid={
            textErrorShown &&
            textError !== null &&
            textDraft?.condition === JSON.stringify(condition)
          }
          aria-describedby={
            textErrorShown &&
            textError !== null &&
            textDraft?.condition === JSON.stringify(condition)
              ? `cond-text-error-${nodeId}`
              : undefined
          }
          onBlur={() => setTextErrorShown(true)}
          onChange={(e) => {
            const text = e.target.value;
            setTextErrorShown(false);
            try {
              const next = parseCondition(text);
              setTextDraft({ condition: JSON.stringify(next), text });
              setCondition(next);
              setTextError(null);
            } catch (err) {
              setTextDraft({ condition: JSON.stringify(condition), text });
              setTextError(errorMessage(err));
            }
          }}
        />
        {textErrorShown &&
          textError !== null &&
          textDraft?.condition === JSON.stringify(condition) && (
            <p className="form-error" role="alert" id={`cond-text-error-${nodeId}`}>
              {textError}
            </p>
          )}
        <span className="field-hint">
          Outgoing edges need <code>true</code> and <code>false</code> labels — click an
          edge on the canvas to set them.
        </span>
      </div>
    </>
  );
}

export function RetryEditor({
  workflow,
  nodeId,
}: {
  workflow: Workflow;
  nodeId: string;
}): React.JSX.Element {
  const updateActiveWorkflow = useAppStore((s) => s.updateActiveWorkflow);
  const node = workflow.nodes.find((n) => n.id === nodeId);
  if (node === undefined) return <></>;
  const retry = node.config.retry;
  const setRetry = (next: typeof retry): void => {
    const config = { ...node.config };
    if (next === undefined) {
      delete config.retry;
    } else {
      config.retry = next;
    }
    updateActiveWorkflow({
      ...workflow,
      nodes: workflow.nodes.map((n) => (n.id === nodeId ? { ...n, config } : n)),
    });
  };
  if (retry === undefined) {
    return (
      <div className="field">
        <button
          className="btn btn-ghost"
          onClick={() => {
            setRetry({ maxAttempts: 3, delayMs: 1000, backoff: true });
          }}
        >
          + Add retry policy
        </button>
      </div>
    );
  }
  return (
    <div className="field">
      <span className="field-label">Retry policy (bounded)</span>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
        <label className="field-hint">
          Max attempts (1–10)
          <input
            className="input"
            type="number"
            min={1}
            max={10}
            value={retry.maxAttempts}
            onChange={(e) => {
              const maxAttempts =
                e.target.value.trim() === '' ? 0 : wholeNumber(e.target.value);
              if (maxAttempts !== null) setRetry({ ...retry, maxAttempts });
            }}
          />
        </label>
        <label className="field-hint">
          Delay ms (≤60000)
          <input
            className="input"
            type="number"
            min={0}
            max={60000}
            value={retry.delayMs ?? 0}
            onChange={(e) => {
              const delayMs =
                e.target.value.trim() === '' ? 0 : wholeNumber(e.target.value);
              if (delayMs !== null) setRetry({ ...retry, delayMs });
            }}
          />
        </label>
      </div>
      <label className="field-hint" style={{ display: 'flex', gap: 6, marginTop: 6 }}>
        <input
          type="checkbox"
          checked={retry.backoff ?? false}
          onChange={(e) => {
            setRetry({ ...retry, backoff: e.target.checked });
          }}
        />
        Exponential backoff (×2 per attempt)
      </label>
      <button
        className="btn btn-ghost"
        style={{ marginTop: 6 }}
        onClick={() => {
          setRetry(undefined);
        }}
      >
        Remove retry policy
      </button>
    </div>
  );
}

export function NodeInspector(): React.JSX.Element | null {
  const workflows = useAppStore((s) => s.workflows);
  const activeWorkflowId = useAppStore((s) => s.activeWorkflowId);
  const selectedNodeId = useAppStore((s) => s.selectedNodeId);
  const updateActiveWorkflow = useAppStore((s) => s.updateActiveWorkflow);
  const profiles = useAppStore((s) => s.profiles);
  const appDefault = useAppStore((s) => s.agentPermissionDefault);
  const abilities = useAppStore((s) => s.agentAbilities);
  const workspaceRoot = useAppStore((s) => s.workspaceRoot);
  const system = useSystem();
  // Each preview remembers its workflow and step: no other step shows it.
  const [preview, setPreviewState] = useState<{ key: string; text: string } | null>(null);
  const [agentPreview, setAgentPreviewState] = useState<{
    key: string;
    text: string;
  } | null>(null);
  const [detectingBranch, setDetectingBranch] = useState(false);
  // Why the last Command/Script file switch did not happen, for that step only.
  const [modeNote, setModeNote] = useState<{ nodeId: string; text: string } | null>(null);
  const [branchDetectMsg, setBranchDetectMsg, , branchDetectMsgEvent] =
    useNoticeMessage('warn');

  const detectBranch = (repoDir: string): void => {
    if (workflow === null) return;
    const dir = repoDir.trim();
    if (dir === '') {
      setBranchDetectMsg('Set the project folder to a repository first.');
      return;
    }
    setDetectingBranch(true);
    setBranchDetectMsg(null);
    void getBackend()
      .gitCurrentBranch(dir)
      .then((branch) => {
        const state = useAppStore.getState();
        const latest = state.workflows.find((w) => w.id === workflow.id)?.definition;
        if (
          state.activeWorkflowId === workflow.id &&
          latest &&
          latest.defaults?.repoDir?.trim() === dir &&
          latest.defaults.branch === workflow.defaults?.branch
        ) {
          updateActiveWorkflow(setWorkflowDefaults(latest, dir, branch));
        }
      })
      .catch((err: unknown) => {
        setBranchDetectMsg(errorMessage(err));
      })
      .finally(() => {
        setDetectingBranch(false);
      });
  };

  const workflow = workflows.find((w) => w.id === activeWorkflowId)?.definition ?? null;
  const node = workflow?.nodes.find((n) => n.id === selectedNodeId) ?? null;
  const validation = useAppStore((s) => s.validation);
  // Only the selected step's own needs: the user is at its fields now.
  const nodeIssues = validation.filter(
    (issue) => node !== null && issue.nodeId === node.id && issue.severity === 'error',
  );
  const selectedEdgeId = useAppStore((s) => s.selectedEdgeId);
  const selectEdge = useAppStore((s) => s.selectEdge);
  const edge = workflow?.edges.find((e) => e.id === selectedEdgeId) ?? null;

  if (edge !== null && workflow !== null) {
    const sourceKind = workflow.nodes.find((n) => n.id === edge.source)?.type;
    return (
      <aside className="inspector" aria-label="Edge inspector">
        <h2 style={{ marginTop: 0, fontSize: '1.17em' }}>Connection</h2>
        <p className="field-hint">
          {edge.source} → {edge.target}
        </p>
        <div className="field">
          <label className="field-label" htmlFor="edge-label">
            Label (routing)
          </label>
          <select
            id="edge-label"
            className="input"
            value={edge.label ?? ''}
            onChange={(e) => {
              const label = e.target.value === '' ? undefined : e.target.value;
              updateActiveWorkflow({
                ...workflow,
                edges: workflow.edges.map((x) => {
                  if (x.id !== edge.id) return x;
                  const updated = { ...x };
                  if (label === undefined) {
                    delete updated.label;
                  } else {
                    updated.label = label;
                  }
                  return updated;
                }),
              });
            }}
          >
            {EDGE_LABELS.map((l) => (
              <option key={l} value={l}>
                {l === '' ? '— none (success path)' : l}
              </option>
            ))}
          </select>
          <span className="field-hint">
            {sourceKind === 'condition'
              ? 'Condition outputs need true/false labels to branch.'
              : 'Use failure to route errors to recovery; true/false only fit Condition outputs.'}
          </span>
        </div>
        <button
          className="btn btn-ghost"
          onClick={() => {
            selectEdge(null);
          }}
        >
          Done
        </button>
      </aside>
    );
  }

  if (workflow === null) {
    return (
      <aside className="inspector">
        <p className="field-hint">No workflow selected.</p>
      </aside>
    );
  }

  if (node === null) {
    return (
      <aside className="inspector">
        <h2 style={{ marginTop: 0, fontSize: '1.17em' }}>Workflow</h2>
        <div className="field">
          <label className="field-label" htmlFor="wf-name">
            Name
          </label>
          <input
            id="wf-name"
            className="input"
            value={workflow.name}
            onChange={(e) => {
              updateActiveWorkflow({ ...workflow, name: e.target.value });
            }}
          />
        </div>
        <p className="field-hint">
          Select a node on the canvas to edit its configuration. Changes save
          automatically as you edit, including graph changes. Save confirmations appear in
          the bottom-left message stack. If saving fails, use Retry save in the toolbar.
        </p>
        <div className="field">
          <span className="field-label">Project folder</span>
          <span className="field-hint" style={{ marginBottom: 8 }}>
            A repository for code work, or any folder for documents and media. Steps
            without a folder of their own run here; a step’s own folder always wins.
          </span>
          <DirPicker
            id="wf-default-repo"
            label="Project or repository folder"
            value={workflow.defaults?.repoDir ?? ''}
            placeholder={`${examplePath('project', system)} (optional)`}
            onChange={(v) => {
              updateActiveWorkflow(
                setWorkflowDefaults(workflow, v, workflow.defaults?.branch ?? ''),
              );
            }}
          />
          {(workflow.defaults?.repoDir ?? '').trim() === '' && (
            <span className="field-hint" data-testid="workspace-hint">
              Blank: commands and agents run in this workflow’s workspace folder
              {workspaceRoot === null ? (
                '.'
              ) : (
                <>
                  ,{' '}
                  <code>
                    {workspaceFolder(workspaceRoot, workflow.name, workflow.id)}
                  </code>{' '}
                  (created on the first run). Git and GitHub steps need a repository.
                </>
              )}
            </span>
          )}

          {branchDetectMsg !== null && (
            <Notice variant="warn" eventId={branchDetectMsgEvent}>
              {branchDetectMsg}
            </Notice>
          )}
          <BranchPicker
            id="wf-default-branch"
            label="Branch (optional)"
            repoDir={workflow.defaults?.repoDir ?? ''}
            value={workflow.defaults?.branch ?? ''}
            placeholder="feature/my-work (optional)"
            onChange={(v) => {
              updateActiveWorkflow(
                setWorkflowDefaults(workflow, workflow.defaults?.repoDir ?? '', v),
              );
            }}
            action={
              <button
                className="btn btn-ghost"
                disabled={
                  detectingBranch || (workflow.defaults?.repoDir ?? '').trim() === ''
                }
                title="Fill in the current branch of the repository above"
                onClick={() => {
                  detectBranch(workflow.defaults?.repoDir ?? '');
                }}
              >
                {detectingBranch ? 'Detecting…' : 'Detect current'}
              </button>
            }
          />
        </div>
        {((workflow.defaults?.repoDir ?? '').trim() !== '' ||
          workflow.defaults?.worktree === true) && (
          <div className="field">
            <label className="check-row">
              <input
                type="checkbox"
                checked={workflow.defaults?.worktree === true}
                aria-describedby="wf-worktree-hint"
                onChange={(e) => {
                  updateActiveWorkflow(setWorkflowWorktree(workflow, e.target.checked));
                }}
              />
              Give each run its own Git worktree
            </label>
            <span className="field-hint" id="wf-worktree-hint">
              A run works in a separate folder with the last commit, so your own checkout
              stays as it is. Changes you have not committed and files Git ignores, such
              as installed packages, are not in that folder. Orchevia removes it after the
              run once Git has all of the work.
            </span>
          </div>
        )}
        <WorkflowMemoryField workflow={workflow} onChange={updateActiveWorkflow} />
        <div className="field">
          <span className="field-label">Nodes</span>
          <span className="field-hint">
            {workflow.nodes.length} nodes · {workflow.edges.length} connections
          </span>
        </div>
        <div className="field">
          <span className="field-label">Usage limits</span>
          <span className="field-hint" style={{ marginBottom: 8 }}>
            {workflow.limits === undefined ||
            Object.values(workflow.limits).every((v) => v === undefined)
              ? 'No saved limits — runs execute ordinarily. '
              : `Saved: ${[
                  workflow.limits.maxAgentAttempts !== undefined
                    ? `${String(workflow.limits.maxAgentAttempts)} attempts (enforced)`
                    : null,
                  workflow.limits.maxToolCalls !== undefined
                    ? `${String(workflow.limits.maxToolCalls)} tools (advisory)`
                    : null,
                  workflow.limits.maxSubagents !== undefined
                    ? `${String(workflow.limits.maxSubagents)} subagents (advisory)`
                    : null,
                  workflow.limits.spendLimitUsd !== undefined
                    ? `USD ${String(workflow.limits.spendLimitUsd)} (estimated API value)`
                    : null,
                ]
                  .filter((part) => part !== null)
                  .join(' · ')}. `}
            Edit them with the Usage limits toolbar button; the start form shows the
            effective values per run.
          </span>
        </div>
        <div className="field">
          <span className="field-label">Workflow inputs (as {'{{input.name}}'})</span>
          {/* Rows go by position: a name changes while it is typed and two
              rows may briefly share one. */}
          {(workflow.inputs ?? []).map((input, index) => {
            const setInput = (next: WorkflowInput): void => {
              updateActiveWorkflow({
                ...workflow,
                inputs: (workflow.inputs ?? []).map((x, i) => (i === index ? next : x)),
              });
            };
            const without = (
              key:
                | 'default'
                | 'label'
                | 'description'
                | 'required'
                | 'multiline'
                | 'options'
                | 'kind',
            ): WorkflowInput =>
              Object.fromEntries(
                Object.entries(input).filter(([k]) => k !== key),
              ) as unknown as WorkflowInput;
            const text = (key: 'label' | 'description', value: string): WorkflowInput =>
              value.trim() === '' ? without(key) : { ...input, [key]: value };
            return (
              <div key={index} className="input-row">
                <div style={{ display: 'flex', gap: 6 }}>
                  <input
                    className="input"
                    value={input.name}
                    aria-label="Input name"
                    onChange={(e) => {
                      setInput({ ...input, name: e.target.value });
                    }}
                  />
                  <input
                    className="input"
                    value={input.default ?? ''}
                    placeholder="default"
                    aria-label="Input default"
                    onChange={(e) => {
                      setInput(
                        e.target.value === ''
                          ? without('default')
                          : { ...input, default: e.target.value },
                      );
                    }}
                  />
                  <CloseButton
                    variant="ghost"
                    label={`Remove input ${input.name}`}
                    title={`Remove input ${input.name}`}
                    onClose={() => {
                      const removing = input.name;
                      const settings =
                        (input.default ?? '') !== '' ||
                        (input.options ?? []).length > 0 ||
                        (input.description ?? '') !== '';
                      void (
                        settings
                          ? confirmDialog({
                              title: `Remove the input '${removing}'?`,
                              message:
                                'Its default, choices and help text go with it. Steps that use it ask for a value that is no longer there.',
                              confirmLabel: 'Remove input',
                              danger: true,
                            })
                          : Promise.resolve(true)
                      ).then((ok) => {
                        if (!ok) return;
                        const latest = useAppStore
                          .getState()
                          .workflows.find((w) => w.id === workflow.id)?.definition;
                        const base = latest ?? workflow;
                        updateActiveWorkflow({
                          ...base,
                          // Two rows can have the same name while one is typed.
                          inputs: (base.inputs ?? []).filter(
                            (row, at) => at !== index || row.name !== removing,
                          ),
                        });
                      });
                    }}
                  />
                </div>
                <details className="input-details">
                  <summary className="field-hint">
                    Details
                    {input.options !== undefined && input.options.length > 0
                      ? ` · ${String(input.options.length)} choices`
                      : ''}
                    {input.multiline === true ? ' · long text' : ''}
                    {input.kind !== undefined ? ` · ${input.kind.trim()}` : ''}
                    {input.required === true ? ' · required' : ''}
                  </summary>
                  <label className="field-label" htmlFor={`input-label-${String(index)}`}>
                    Label in the start form
                  </label>
                  <input
                    id={`input-label-${String(index)}`}
                    className="input"
                    value={input.label ?? ''}
                    placeholder={input.name}
                    onChange={(e) => {
                      setInput(text('label', e.target.value));
                    }}
                  />
                  <label className="field-label" htmlFor={`input-help-${String(index)}`}>
                    Help text
                  </label>
                  <input
                    id={`input-help-${String(index)}`}
                    className="input"
                    value={input.description ?? ''}
                    placeholder="What to enter, with an example"
                    onChange={(e) => {
                      setInput(text('description', e.target.value));
                    }}
                  />
                  <label className="field-hint" style={{ display: 'flex', gap: 6 }}>
                    <input
                      type="checkbox"
                      checked={input.required === true}
                      onChange={(e) => {
                        setInput(
                          e.target.checked
                            ? { ...input, required: true }
                            : without('required'),
                        );
                      }}
                    />
                    Required
                  </label>
                  <label className="field-label" htmlFor={`input-value-${String(index)}`}>
                    Asks for
                  </label>
                  <select
                    id={`input-value-${String(index)}`}
                    className="input"
                    value={inputValueKind(input)}
                    disabled={(input.options ?? []).length > 0}
                    title={
                      (input.options ?? []).length > 0
                        ? 'An input with choices asks for one of them'
                        : undefined
                    }
                    onChange={(e) => {
                      const rest = Object.fromEntries(
                        Object.entries(input).filter(
                          ([k]) => k !== 'multiline' && k !== 'kind',
                        ),
                      ) as unknown as WorkflowInput;
                      const next = e.target.value;
                      setInput(
                        next === 'long'
                          ? { ...rest, multiline: true }
                          : next === 'file' || next === 'folder'
                            ? { ...rest, kind: next }
                            : rest,
                      );
                    }}
                  >
                    <option value="text">Text</option>
                    <option value="long">Long text (a brief, notes, a list)</option>
                    <option value="file">A file (any type, with Browse)</option>
                    <option value="folder">A folder (with Browse)</option>
                    {inputValueKind(input) === 'unknown' && (
                      <option value="unknown" disabled>
                        Unknown: {input.kind}
                      </option>
                    )}
                  </select>
                  <label
                    className="field-label"
                    htmlFor={`input-options-${String(index)}`}
                  >
                    Choices (one per line; blank allows any value)
                  </label>
                  <LinesTextarea
                    id={`input-options-${String(index)}`}
                    className="textarea"
                    rows={3}
                    // Still editable while an input has both, so the clash can be undone.
                    disabled={
                      inputPathKind(input) !== null && (input.options ?? []).length === 0
                    }
                    value={input.options ?? []}
                    onChange={(lines) => {
                      setInput(
                        lines.length === 0
                          ? without('options')
                          : { ...input, options: lines },
                      );
                    }}
                  />
                </details>
              </div>
            );
          })}
          <button
            className="btn btn-ghost"
            onClick={() => {
              const taken = new Set((workflow.inputs ?? []).map((x) => x.name));
              let n = taken.size + 1;
              while (taken.has(`input${String(n)}`)) n += 1;
              const name = `input${String(n)}`;
              updateActiveWorkflow({
                ...workflow,
                inputs: [...(workflow.inputs ?? []), { name, default: '' }],
              });
            }}
          >
            + Add input
          </button>
          <span className="field-hint">
            The start form asks for these at ▶ Run time: a choice list for inputs with
            choices, a text area for long text, a Browse button for a file or folder, and
            your help text under each field.
          </span>
        </div>
      </aside>
    );
  }

  const meta = NODE_KIND_META[node.type];
  const patch = (config: typeof node.config, label?: string): void => {
    updateActiveWorkflow({
      ...workflow,
      nodes: workflow.nodes.map((n) => {
        if (n.id !== node.id) return n;
        const updated = { ...n, config: keepMark(node.config, config) };
        if (label === undefined) {
          delete updated.label;
        } else {
          updated.label = label;
        }
        return updated;
      }),
    });
  };

  // Where a Command step runs; a relative script path resolves against it.
  const commandFolder = commandWorkingFolder(node.config, workflow.defaults);
  const scriptMode = node.type === 'command' && node.config.scriptFile !== undefined;
  const PlainEditor = PLAIN_EDITORS[node.type];

  const previewKey = `${workflow.id}\n${node.id}`;
  const setPreview = (text: string | null, key = previewKey): void => {
    // A late answer for a step no longer shown is dropped.
    setPreviewState((current) =>
      text === null ? (current?.key === key ? null : current) : { key, text },
    );
  };
  const setAgentPreview = (text: string | null, key = previewKey): void => {
    setAgentPreviewState((current) =>
      text === null ? (current?.key === key ? null : current) : { key, text },
    );
  };
  const shownPreview = preview?.key === previewKey ? preview.text : null;
  const shownAgentPreview = agentPreview?.key === previewKey ? agentPreview.text : null;

  /** Preview the real argv (a script runs as `<interpreter> <script> args…`). */
  const refreshPreview = (config = node.config): void => {
    if (node.type !== 'command') return;
    if (config.scriptFile?.trim() === '') {
      // Nothing real to show until a script is chosen.
      setPreview(null);
      return;
    }
    const [executable = '', ...args] = commandArgv(
      config,
      commandWorkingFolder(config, workflow.defaults),
    );
    const key = previewKey;
    void getBackend()
      .previewCommand(executable, args)
      .then((text) => {
        setPreview(text, key);
      })
      .catch(() => {
        setPreview(null, key);
      });
  };

  const switchCommandMode = (script: boolean): void => {
    const blocked = script ? null : commandModeBlocker(node.config);
    setModeNote(blocked === null ? null : { nodeId: node.id, text: blocked });
    if (blocked !== null) return;
    // Nothing is dropped: an interpreter running a file keeps that file, and
    // a script turns back into its interpreter's first argument.
    const config = script ? toScriptMode(node.config) : toCommandMode(node.config);
    patch(config, node.label);
    refreshPreview(config);
  };

  return (
    <aside className="inspector" aria-label="Node inspector">
      <h2 style={{ marginTop: 0, fontSize: '1.17em' }}>{meta.label}</h2>
      <p className="field-hint">{meta.description}</p>
      {nodeIssues.length > 0 && (
        <Notice inline className="node-setup">
          <strong>To finish this step</strong>
          <ul>
            {nodeIssues.map((issue, index) => (
              <li key={`${issue.code}-${String(index)}`}>{issue.message}</li>
            ))}
          </ul>
        </Notice>
      )}

      <div className="field">
        <label className="field-label" htmlFor="node-label">
          Label
        </label>
        <input
          id="node-label"
          className="input"
          value={node.label ?? ''}
          onChange={(e) => {
            patch(node.config, e.target.value);
          }}
        />
      </div>

      {node.type === 'command' && (
        <>
          <div className="field">
            <span className="field-label" id="node-run-mode-label">
              Runs
            </span>
            <Segmented
              labelledBy="node-run-mode-label"
              className="command-mode-switch"
              value={scriptMode ? 'script' : 'command'}
              onChange={(next) => {
                switchCommandMode(next === 'script');
              }}
              options={[
                {
                  value: 'command',
                  label: 'Command',
                  title: 'Run a program with arguments',
                },
                {
                  value: 'script',
                  label: 'Script file',
                  title: 'Run a script file from disk',
                },
              ]}
            />
            {modeNote?.nodeId === node.id && (
              <p className="field-hint" role="status">
                {modeNote.text}
              </p>
            )}
          </div>
          {scriptMode ? (
            <>
              <DirPicker
                id="node-script"
                label="Script path"
                pick="file"
                value={node.config.scriptFile ?? ''}
                placeholder="scripts/check.sh"
                fromPicked={(path) => scriptPathFromPicked(path, commandFolder)}
                onChange={(v) => {
                  const config = { ...node.config, scriptFile: v.trim() };
                  patch(config, node.label);
                  refreshPreview(config);
                }}
              />
              <span className="field-hint">
                Relative to the working folder
                {commandFolder === undefined ? '' : ` (${commandFolder})`}; ~/ is your
                home folder. The path is used as written: pass values as arguments.
              </span>
              {system === 'windows' &&
                scriptPathNeedsDrive(node.config.scriptFile ?? '') && (
                  <Notice inline>
                    This is not a full path on Windows. Start it with the drive, such as
                    C:\work\ci.sh, or write it from the working folder.
                  </Notice>
                )}
              <div className="field">
                <label className="field-label" htmlFor="node-exe">
                  Run with
                </label>
                <input
                  id="node-exe"
                  className="input"
                  placeholder="bash"
                  value={node.config.executable ?? ''}
                  onChange={(e) => {
                    const config = { ...node.config };
                    if (e.target.value.trim() === '') delete config.executable;
                    else config.executable = e.target.value;
                    patch(config, node.label);
                  }}
                  onBlur={() => {
                    refreshPreview();
                  }}
                  onFocus={() => {
                    refreshPreview();
                  }}
                />
                <span className="field-hint">
                  The interpreter that runs the script (python3, node, sh…); blank runs it
                  with bash.
                </span>
              </div>
            </>
          ) : (
            <div className="field">
              <label className="field-label" htmlFor="node-exe">
                Executable
              </label>
              <input
                id="node-exe"
                className="input"
                placeholder="e.g. git, gh, echo"
                value={node.config.executable ?? ''}
                onChange={(e) => {
                  patch({ ...node.config, executable: e.target.value }, node.label);
                }}
                onBlur={() => {
                  refreshPreview();
                }}
                onFocus={() => {
                  refreshPreview();
                }}
              />
              <span className="field-hint">
                Executable and arguments are passed separately — no shell is involved.
                Long shell scripts read better as a Script file.
              </span>
            </div>
          )}
          <div className="field">
            <label className="field-label" htmlFor="node-args">
              {scriptMode
                ? 'Script arguments (one per line)'
                : 'Arguments (one per line)'}
            </label>
            <LinesTextarea
              id="node-args"
              rows={4}
              value={node.config.args ?? []}
              onChange={(args) => {
                patch({ ...node.config, args }, node.label);
              }}
              onBlur={() => {
                refreshPreview();
              }}
            />
            <span className="field-hint">
              Put requested files in <code>{'outputs/{{run.id}}/'}</code> or print{' '}
              <code>Output: path/to/file</code> on its own line.
            </span>
          </div>
          <DirPicker
            id="node-cwd"
            label="Working directory (optional)"
            value={node.config.workingDir ?? ''}
            placeholder={
              workflow.defaults?.repoDir ??
              (workspaceRoot === null
                ? examplePath('project', system)
                : workspaceFolder(workspaceRoot, workflow.name, workflow.id))
            }
            onChange={(v) => {
              const value = v.trim();
              const config = { ...node.config };
              if (value === '') {
                delete config.workingDir;
              } else {
                config.workingDir = value;
              }
              patch(config, node.label);
            }}
          />
          {shownPreview !== null && shownPreview !== '' && (
            <div className="field">
              <span className="field-label">Command preview</span>
              <div className="log-block">{shownPreview}</div>
              <span className="field-hint">
                Display only — execution never goes through a shell.
              </span>
            </div>
          )}
          <div className="field">
            <label className="field-label" htmlFor="node-cmd-timeout">
              Timeout in seconds (1–43200, blank = 600)
            </label>
            <input
              id="node-cmd-timeout"
              className="input"
              type="number"
              min={1}
              max={43200}
              placeholder="600"
              value={node.config.timeoutSecs ?? ''}
              onChange={(e) => {
                const config = { ...node.config };
                if (e.target.value === '') {
                  delete config.timeoutSecs;
                } else {
                  const value = wholeNumber(e.target.value);
                  if (value === null) return;
                  config.timeoutSecs = value;
                }
                patch(config, node.label);
              }}
            />
            <label
              className="field-hint"
              style={{ display: 'flex', gap: 8, marginTop: 6 }}
            >
              <input
                type="checkbox"
                checked={node.config.extendOnOutput === true}
                onChange={(e) => {
                  const config = { ...node.config };
                  if (e.target.checked) {
                    config.extendOnOutput = true;
                  } else {
                    delete config.extendOnOutput;
                  }
                  patch(config, node.label);
                }}
              />
              Keep running while output flows — the countdown restarts on every output
              chunk (up to 12 h total). For long AI implementations.
            </label>
          </div>
          <RetryEditor workflow={workflow} nodeId={node.id} />
        </>
      )}

      {node.type === 'agent' && (
        <>
          <div className="field">
            <label className="field-label" htmlFor="node-profile">
              Agent Profile
            </label>
            <select
              id="node-profile"
              className="input"
              value={node.config.agentProfileId ?? ''}
              onChange={(e) => {
                const config = { ...node.config };
                delete config.agentRole;
                if (e.target.value) config.agentProfileId = e.target.value;
                else delete config.agentProfileId;
                patch(config, node.label);
              }}
            >
              <option value="">
                {node.config.agentRole
                  ? `— Unresolved role: ${node.config.agentRole} —`
                  : '— Select a profile —'}
              </option>
              {node.config.agentProfileId &&
                !profiles.some((p) => p.id === node.config.agentProfileId) && (
                  <option value={node.config.agentProfileId}>
                    Missing profile: {node.config.agentProfileId}
                  </option>
                )}
              {profilesForRole(
                profiles,
                node.config.agentRole ??
                  profiles.find((p) => p.id === node.config.agentProfileId)?.role,
              ).map((p) => (
                <option key={p.id} value={p.id}>
                  {profileOptionLabel(p)}
                </option>
              ))}
            </select>
            <span className="field-hint">
              {(() => {
                const profile = profiles.find((p) => p.id === node.config.agentProfileId);
                if (profile)
                  return `Uses ${profile.name} · ${ADAPTER_LABELS[profile.adapter]} · model: ${profileModelName(profile) ?? 'CLI default'} · effort: ${effortLabel(profile)}.`;
                if (node.config.agentProfileId)
                  return 'The selected profile is missing. Choose an existing profile before running.';
                if (node.config.agentRole)
                  return `Role '${node.config.agentRole}' is unresolved. Select an Agent Profile before running; no default is active.`;
                return profiles.length === 0
                  ? 'No profile selected — create one in Settings → AI agents before running.'
                  : 'No profile selected. Choose an Agent Profile before running; no default is active.';
              })()}
            </span>
          </div>
          <div className="field">
            <label className="field-label" htmlFor="node-prompt">
              Prompt / instruction
            </label>
            <textarea
              id="node-prompt"
              className="textarea"
              rows={6}
              placeholder={
                'e.g. Implement {{workflow.name}}\n\nPlan output:\n{{node.<plan-node-id>.output}}'
              }
              value={node.config.prompt ?? ''}
              onChange={(e) => {
                patch({ ...node.config, prompt: e.target.value }, node.label);
              }}
            />
            <span className="field-hint">
              Variables: {'{{workflow.name}}'}, {'{{workflow.id}}'}, {'{{node.<id>}}'} and{' '}
              {'{{node.<id>.output}}'}. Missing variables fail the run with a clear
              message.
              {(() => {
                const refs = referencedVariables(node.config.prompt ?? '');
                return refs.length > 0 ? ` Referenced: ${refs.join(', ')}.` : '';
              })()}
            </span>
            <span className="field-hint">
              Put requested files in <code>{'outputs/{{run.id}}/'}</code> or print{' '}
              <code>Output: path/to/file</code> on its own line.
            </span>
          </div>
          <ToolRulesField
            key={`required-tools-${node.id}`}
            id="node-required-tools"
            label="Required tools (optional)"
            value={node.config.requiredTools ?? []}
            placeholder={'mcp__jira\nBash(git status *)'}
            onChange={(rules) => {
              const config = { ...node.config };
              if (rules.length === 0) delete config.requiredTools;
              else config.requiredTools = rules;
              patch(config, node.label);
            }}
            hint={(() => {
              const profile = profiles.find((p) => p.id === node.config.agentProfileId);
              const missing =
                profile?.adapter === 'claude'
                  ? (node.config.requiredTools ?? []).filter(
                      (rule) => !profileGrants(profile, rule, appDefault, abilities),
                    )
                  : [];
              return `Claude Code allow rules this step needs, one per line. Exports and templates carry them; import and run start offer to add missing ones to the chosen profile.${missing.length > 0 && profile !== undefined ? ` ${profile.name} does not grant: ${missing.join(', ')}.` : ''}`;
            })()}
          />
          <div className="field">
            <label className="field-label" htmlFor="node-session-group">
              Session group
            </label>
            <input
              id="node-session-group"
              className="input"
              placeholder="Blank = fresh; e.g. implement-{{input.ticket}}"
              value={node.config.sessionGroup ?? ''}
              onChange={(e) => {
                const config = { ...node.config };
                if (!e.target.value.trim()) {
                  delete config.sessionGroup;
                  delete config.sessionMaxTurns;
                } else config.sessionGroup = e.target.value;
                patch(config, node.label);
              }}
            />
            <span className="field-hint">
              Reuse context within one run, with the same profile and directory. Use
              separate groups for independent reviewers and an item key in loops.
            </span>
          </div>
          <div className="field">
            <label className="field-label" htmlFor="node-session-turns">
              Maximum turns per session
            </label>
            <input
              id="node-session-turns"
              className="input"
              type="number"
              min={1}
              max={20}
              placeholder="4"
              disabled={!node.config.sessionGroup}
              value={node.config.sessionMaxTurns ?? ''}
              onChange={(e) => {
                const config = { ...node.config };
                if (!e.target.value) delete config.sessionMaxTurns;
                else {
                  const value = wholeNumber(e.target.value);
                  if (value === null) return;
                  config.sessionMaxTurns = value;
                }
                patch(config, node.label);
              }}
            />
            <span className="field-hint">
              Starts fresh after this many successful turns (default 4). Longer histories
              can increase cost.
            </span>
          </div>
          <label className="field-hint inspector-check">
            <input
              type="checkbox"
              checked={node.config.askQuestions === true}
              onChange={(e) => {
                const config = { ...node.config };
                if (e.target.checked) config.askQuestions = true;
                else {
                  delete config.askQuestions;
                  delete config.maxQuestionRounds;
                }
                patch(config, node.label);
              }}
            />{' '}
            Ask me questions before starting
          </label>
          <span className="field-hint">
            For skills and plugins that interview you first. The step asks in Runs, waits
            for your answers, then continues with them. Questions you leave open, it
            decides and says what it assumed.
          </span>
          {node.config.askQuestions === true && (
            <div className="field">
              <label className="field-label" htmlFor="node-question-rounds">
                Question rounds
              </label>
              <input
                id="node-question-rounds"
                className="input"
                type="number"
                min={1}
                max={MAX_QUESTION_ROUNDS}
                placeholder={String(DEFAULT_QUESTION_ROUNDS)}
                value={node.config.maxQuestionRounds ?? ''}
                onChange={(e) => {
                  const config = { ...node.config };
                  if (!e.target.value) delete config.maxQuestionRounds;
                  else {
                    const value = wholeNumber(e.target.value);
                    if (value === null) return;
                    config.maxQuestionRounds = value;
                  }
                  patch(config, node.label);
                }}
              />
              <span className="field-hint">
                How many times it may come back with more questions (default{' '}
                {DEFAULT_QUESTION_ROUNDS}, at most {MAX_QUESTION_ROUNDS}). After the last
                round it decides on its own.
              </span>
            </div>
          )}
          <label className="field-hint inspector-check">
            <input
              type="checkbox"
              checked={node.config.includeMemory !== false}
              onChange={(e) => {
                const config = { ...node.config };
                if (e.target.checked) delete config.includeMemory;
                else config.includeMemory = false;
                patch(config, node.label);
              }}
            />{' '}
            Include the run’s memory
          </label>
          <span className="field-hint">
            When a run continues a memory, this step’s prompt ends with what earlier runs
            did. Turn it off for steps that do not need it, such as a quick check.
          </span>
          <details>
            <summary>
              Context from completed nodes ({String(node.config.contextRefs?.length ?? 0)}{' '}
              selected)
            </summary>
            <div style={{ maxHeight: 200, overflowY: 'auto' }}>
              {workflow.nodes
                .filter((other) => other.id !== node.id)
                .map((other) => (
                  <label
                    key={other.id}
                    className="field-hint"
                    style={{ display: 'block', margin: '8px 0' }}
                  >
                    <input
                      type="checkbox"
                      aria-label={`Context from ${other.label ?? other.id}`}
                      checked={node.config.contextRefs?.includes(other.id) ?? false}
                      disabled={
                        !node.config.contextRefs?.includes(other.id) &&
                        (node.config.contextRefs?.length ?? 0) >= 16
                      }
                      onChange={(e) => {
                        const config = { ...node.config };
                        const refs = config.contextRefs ?? [];
                        config.contextRefs = e.target.checked
                          ? [...refs, other.id]
                          : refs.filter((id) => id !== other.id);
                        if (!config.contextRefs.length) {
                          delete config.contextRefs;
                          delete config.contextMaxChars;
                        }
                        patch(config, node.label);
                      }}
                    />{' '}
                    {other.label ?? other.id}
                  </label>
                ))}
            </div>
            <span className="field-hint">
              Select relevant predecessors (up to 16). They must have completed when this
              node runs. Avoid also inlining their outputs in the prompt.
            </span>
          </details>
          <div className="field">
            <label className="field-label" htmlFor="node-context-budget">
              Context character budget
            </label>
            <input
              id="node-context-budget"
              className="input"
              type="number"
              min={256}
              max={64000}
              placeholder="12000"
              disabled={!node.config.contextRefs?.length}
              value={node.config.contextMaxChars ?? ''}
              onChange={(e) => {
                const config = { ...node.config };
                if (!e.target.value) delete config.contextMaxChars;
                else {
                  const value = wholeNumber(e.target.value);
                  if (value === null) return;
                  config.contextMaxChars = value;
                }
                patch(config, node.label);
              }}
            />
            <span className="field-hint">
              Combined excerpt characters, excluding headers (default 12000). Longer
              outputs keep a marked beginning and end; full output stays in run logs.
            </span>
          </div>
          <div className="field">
            <label className="field-label" htmlFor="node-max-tools">
              Advisory tool-call allowance
            </label>
            <input
              id="node-max-tools"
              className="input"
              type="number"
              min={1}
              max={100000}
              placeholder="Blank = workflow default"
              value={node.config.maxToolCalls ?? ''}
              onChange={(e) => {
                const config = { ...node.config };
                if (!e.target.value) delete config.maxToolCalls;
                else {
                  const value = wholeNumber(e.target.value);
                  if (value === null) return;
                  config.maxToolCalls = value;
                }
                patch(config, node.label);
              }}
            />
            <span className="field-hint">
              This step's share of tool calls, not the whole workflow budget. Advisory
              guidance inside the prompt plus observed counts — the CLI owns its tool loop
              and this never hard-stops work.
            </span>
          </div>
          <div className="field">
            <label className="field-label" htmlFor="node-max-subagents">
              Advisory subagent allowance
            </label>
            <input
              id="node-max-subagents"
              className="input"
              type="number"
              min={1}
              max={1000}
              placeholder="Blank = workflow default"
              value={node.config.maxSubagents ?? ''}
              onChange={(e) => {
                const config = { ...node.config };
                if (!e.target.value) delete config.maxSubagents;
                else {
                  const value = wholeNumber(e.target.value);
                  if (value === null) return;
                  config.maxSubagents = value;
                }
                patch(config, node.label);
              }}
            />
            <span className="field-hint">
              Blank inherits the workflow allowance. Spawning still requires explicit
              permission in the task. This allowance is advisory; only the run-wide
              attempt budget is enforced.
            </span>
          </div>
          <div className="field">
            <DirPicker
              id="node-agent-cwd"
              label="Working directory (optional, overrides profile)"
              value={node.config.workingDir ?? ''}
              placeholder={
                workflow.defaults?.repoDir ??
                (workspaceRoot === null
                  ? examplePath('project', system)
                  : workspaceFolder(workspaceRoot, workflow.name, workflow.id))
              }
              onChange={(v) => {
                const value = v.trim();
                const config = { ...node.config };
                if (value === '') {
                  delete config.workingDir;
                } else {
                  config.workingDir = value;
                }
                patch(config, node.label);
              }}
            />
            <span className="field-hint">
              Must exist before execution. Changes happen here. Blank uses the workflow’s
              project folder, else its workspace folder, unless the profile sets its own
              folder.
            </span>
          </div>
          <div className="field">
            <label className="field-label" htmlFor="node-timeout">
              Timeout in seconds (1–43200, blank = profile default)
            </label>
            <input
              id="node-timeout"
              className="input"
              type="number"
              min={1}
              max={43200}
              placeholder="Profile default"
              value={node.config.timeoutSecs ?? ''}
              onChange={(e) => {
                const config = { ...node.config };
                if (e.target.value === '') {
                  delete config.timeoutSecs;
                } else {
                  const value = wholeNumber(e.target.value);
                  if (value === null) return;
                  config.timeoutSecs = value;
                }
                patch(config, node.label);
              }}
            />
            <label
              className="field-hint"
              style={{ display: 'flex', gap: 8, marginTop: 6 }}
            >
              <input
                type="checkbox"
                checked={node.config.extendOnOutput === true}
                onChange={(e) => {
                  const config = { ...node.config };
                  if (e.target.checked) {
                    config.extendOnOutput = true;
                  } else {
                    delete config.extendOnOutput;
                  }
                  patch(config, node.label);
                }}
              />
              Keep running while output flows — the countdown restarts on every output
              chunk (up to 12 h total). For long AI implementations.
            </label>
          </div>
          <RetryEditor workflow={workflow} nodeId={node.id} />
          <div className="field">
            <button
              className="btn"
              onClick={() => {
                const profileId = node.config.agentProfileId ?? '';
                if (profileId === '') {
                  setAgentPreview('Select a profile first.');
                  return;
                }
                const key = previewKey;
                void getBackend()
                  .previewAgentCommand(
                    profileId,
                    node.config.prompt ?? '',
                    node.config.workingDir ?? workflow.defaults?.repoDir,
                  )
                  .then((p) => {
                    setAgentPreview(p.preview, key);
                  })
                  .catch((err: unknown) => {
                    setAgentPreview(null, key);
                    useAppStore
                      .getState()
                      .pushUiNotice({ content: errorMessage(err), variant: 'error' });
                  });
              }}
            >
              Preview agent command
            </button>
            {shownAgentPreview !== null && shownAgentPreview !== '' && (
              <>
                <div className="log-block" style={{ marginTop: 8 }}>
                  {shownAgentPreview}
                </div>
                <span className="field-hint">
                  Shows the fresh profile command. Session IDs and selected handoff
                  excerpts are resolved during execution. Execution re-validates the
                  profile.
                </span>
              </>
            )}
          </div>
          <Notice inline>
            This node runs a third-party AI CLI that may send prompt and repository
            content to its own provider. Nothing runs until you press ▶ Run.
          </Notice>
        </>
      )}

      {node.type === 'condition' && (
        <ConditionEditor key={node.id} workflow={workflow} nodeId={node.id} />
      )}

      {node.type === 'git' && <GitEditor workflow={workflow} nodeId={node.id} />}
      {node.type === 'github' && <GitHubEditor workflow={workflow} nodeId={node.id} />}
      {node.type === 'ticket' && <TicketEditor workflow={workflow} nodeId={node.id} />}
      {node.type === 'mcp' && <McpNodeEditor workflow={workflow} nodeId={node.id} />}
      {PlainEditor !== undefined && (
        <PlainEditor
          key={node.id}
          workflow={workflow}
          node={node}
          onChange={(config) => patch(config, node.label)}
        />
      )}
      {node.type === 'workflow' && (
        <WorkflowStepEditor
          key={node.id}
          workflow={workflow}
          node={node}
          onChange={(config) => patch(config, node.label)}
        />
      )}

      {WORKING_KINDS.has(node.type) && (
        <div className="field">
          <label className="field-hint" style={{ display: 'flex', gap: 8 }}>
            <input
              type="checkbox"
              checked={isPublicationStep(node)}
              onChange={(e) => {
                const config = withoutPublishes(node.config);
                // GitHub pull requests and comments, and steps that run a
                // workflow, publish unless turned off.
                const byDefault = isPublicationStep({ ...node, config });
                if (e.target.checked !== byDefault) config.publishes = e.target.checked;
                patch(config, node.label);
              }}
            />
            <span>
              <strong>Publishes</strong> — this step pushes, opens a pull request,
              comments or releases
              {node.type === 'workflow' ? ', or the workflow it runs does' : ''}. Feedback
              you send during a run is handled before the first publishing step starts.
            </span>
          </label>
        </div>
      )}

      {mayOnlyRead(node) && (
        <div className="field">
          <label className="check-row">
            <input
              type="checkbox"
              checked={node.config.onlyReads === true}
              onChange={(e) => {
                const { onlyReads: _was, ...config } = node.config;
                patch(
                  e.target.checked ? { ...config, onlyReads: true } : config,
                  node.label,
                );
              }}
            />
            <span>
              <strong>This step only reads</strong> — it changes and sends nothing, so a
              rehearsal really does it. Tick it again after you change what the step does.
            </span>
          </label>
        </div>
      )}

      <div className="field">
        <label className="field-label" htmlFor="node-maxvisits">
          Max visits (loop bound, default 1)
        </label>
        <input
          id="node-maxvisits"
          className="input"
          type="number"
          min={1}
          max={100}
          placeholder="1"
          value={node.config.maxVisits ?? ''}
          onChange={(e) => {
            const config = { ...node.config };
            if (e.target.value === '') {
              delete config.maxVisits;
            } else {
              const value = wholeNumber(e.target.value);
              if (value === null) return;
              config.maxVisits = value;
            }
            patch(config, node.label);
          }}
        />
        <span className="field-hint">
          Nodes on a review/fix cycle must set this ≥ 2; cycles without a Condition guard
          or bound fail validation.
        </span>
      </div>

      {node.type === 'approval' && (
        <div className="field">
          <label className="field-label" htmlFor="node-msg">
            Approval prompt
          </label>
          <textarea
            id="node-msg"
            className="textarea"
            rows={3}
            placeholder="What should the reviewer confirm?"
            aria-describedby="node-msg-hint"
            value={node.config.message ?? ''}
            onChange={(e) => {
              patch({ ...node.config, message: e.target.value }, node.label);
            }}
          />
          <span id="node-msg-hint" className="field-hint">
            Show what the decision is about with variables, such as{' '}
            <code>{'{{input.name}}'}</code> or <code>{'{{node.id.output}}'}</code>.
          </span>
          <StandingNote key={node.id} workflowId={workflow.id} nodeId={node.id} />
        </div>
      )}
    </aside>
  );
}

/** The memory a workflow's runs continue unless the start form picks another. */
function WorkflowMemoryField({
  workflow,
  onChange,
}: {
  workflow: Workflow;
  onChange: (workflow: Workflow) => void;
}): React.JSX.Element {
  const [names, setNames] = useState<string[]>([]);
  const [draft, setDraft] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    getBackend()
      .listMemories()
      .then((list) => {
        if (alive) setNames(list.map((m) => m.name));
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);
  const saved = workflow.defaults?.memory ?? '';
  const value = draft ?? saved;
  let problem: string | null = null;
  try {
    // Variables are filled in at run start; check what is left of the name.
    if (value.trim() !== '' && !value.includes('{{')) cleanMemoryName(value);
  } catch (error) {
    problem = errorMessage(error);
  }
  // Saved, but runs would continue no memory: say why (validation warns too).
  const warning = problem === null ? memoryNameProblem(workflow, value) : null;
  return (
    <div className="field">
      <label className="field-label" htmlFor="wf-memory">
        Memory (optional)
      </label>
      <input
        id="wf-memory"
        className="input"
        list="wf-memory-names"
        value={value}
        placeholder="e.g. Epic {{input.epic}}"
        aria-invalid={problem !== null}
        onChange={(e) => {
          setDraft(e.target.value);
        }}
        onBlur={() => {
          if (draft === null) return;
          if (problem === null && draft.trim() !== saved.trim())
            onChange(setWorkflowMemory(workflow, draft));
          if (problem === null) setDraft(null);
        }}
      />
      <datalist id="wf-memory-names">
        {names.map((name) => (
          <option key={name} value={name} />
        ))}
      </datalist>
      <span className="field-hint">
        {problem ??
          warning ??
          'Runs continue this memory: AI steps read what earlier runs did, and each run adds its own notes when it ends. Use {{input.…}} for one memory per ticket or epic. The start form can pick another or none.'}
      </span>
    </div>
  );
}
