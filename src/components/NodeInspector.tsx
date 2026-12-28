import { showsExactly } from '../lib/exact-steps';
import { useEffect, useId, useState } from 'react';
import { getBackend } from '../lib/backend';
import {
  ADAPTER_LABELS,
  profileModelName,
  effortLabel,
  profileOptionLabel,
  profilesForRole,
} from '../lib/agents';
import {
  MAX_TIMEOUT_SECS,
  stepMeta,
  commandArgv,
  commandWorkingFolder,
  gitPathFromPicked,
  scriptPathFromPicked,
  setWorkflowDefaults,
  setWorkflowWorktree,
  setWorkflowMemory,
  memoryNameProblem,
  checksFacts,
  classifyEdgeLabel,
  commandModeBlocker,
  inputPathKind,
  inputValueKind,
  isPublicationStep,
  scriptPathNeedsDrive,
  toCommandMode,
  toScriptMode,
  type EdgeKind,
  type NodeConfig,
  type NodeKind,
  type Workflow,
  type WorkflowInput,
} from '../lib/workflow';
import { GIT_WORDS, GITHUB_WORDS } from '../lib/git-words';
import {
  conflictOf,
  isSeenToStay,
  MAY_LEAVE,
  ownPrivacy,
  providerOf,
} from '../lib/private-mode';
import { keepMark, mayOnlyRead } from '../lib/rehearsal';
import { WhatTheAiGets } from './AiTexts';
import { AiRulesField, StepAiRules } from './AiRules';
import { AnswerLanguageField, StepLanguageField } from './AnswerLanguage';
import { WorkflowPrivacy } from './PrivacyChoice';
import { wholeTask } from '../lib/ai-rules';
import { withAnswerLanguage } from '../lib/answer-language';
import { changedSettings, nameForQuestion, workflowSettings } from '../lib/step-settings';
import { profileGrants } from '../lib/permissions';
import { SecondOpinionEditor } from './SecondOpinionEditor';
import { ChecksEditor } from './ChecksEditor';
import { ConditionEditor } from './ConditionEditor';
import { BrowseButton, DirPicker } from './DirPicker';
import { ValueText } from './ValueText';
import { DurationField } from './DurationField';
import { ExactCommand } from './ExactCommand';
import { FileStepEditor } from './FileStepEditor';
import { InsertValue } from './InsertValue';
import { MoreSettings } from './MoreSettings';
import { RetryEditor } from './RetryEditor';
import { BranchPicker } from './BranchPicker';
import { ToolRulesField } from './ToolRulesField';
import {
  ListStepEditor,
  MessageStepEditor,
  WaitStepEditor,
  WebStepEditor,
} from './PlainStepEditors';
import { WorkflowStepEditor } from './WorkflowStepEditor';
import { KeyValueTextarea, LinesTextarea, MORE_LINES_HINT } from './DraftText';
import { Notice, useNoticeMessage } from './Notice';
import { useAppStore } from '../store';
import { errorMessage } from '../lib/errors';
import { Segmented } from './Segmented';
import { CloseButton } from './CloseButton';
import { confirmDialog } from './ConfirmDialog';
import { workspaceFolder } from '../lib/outputs';
import { joinPath } from '../lib/paths';
import { pickedNameProblem } from '../lib/picked-names';
import { cleanMemoryName } from '../lib/run-memory';
import { DEFAULT_QUESTION_ROUNDS, MAX_QUESTION_ROUNDS } from '../lib/questions';
import { withDraftInputs } from '../lib/outlook';
import { useSimple } from '../lib/ui-mode';
import { missingIn } from '../lib/unfinished';
import { UnfinishedStep } from './UnfinishedStep';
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

/** The ways a connection can be taken, in the words that the canvas shows. */
const EDGE_WAYS: Record<'condition' | 'other', { kind: EdgeKind; words: string }[]> = {
  condition: [
    { kind: 'true', words: 'When the answer is yes' },
    { kind: 'false', words: 'When the answer is no' },
    { kind: 'failure', words: 'If there is no answer' },
  ],
  other: [
    { kind: 'success', words: 'When the step worked' },
    { kind: 'failure', words: 'If the step fails' },
  ],
};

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

/** The workflow as it is now. While a question or a window of the system was
 * open, another device can have changed other parts of it. */
const asItIsNow = (workflow: Workflow): Workflow =>
  useAppStore.getState().workflows.find((one) => one.id === workflow.id)?.definition ??
  workflow;

function useNodeConfig(
  workflow: Workflow,
  nodeId: string,
): {
  patchNode: (config: WorkflowNode['config'], label?: string) => void;
} {
  const updateActiveWorkflow = useAppStore((s) => s.updateActiveWorkflow);
  const patchNode = (config: WorkflowNode['config'], label?: string): void => {
    const now = asItIsNow(workflow);
    updateActiveWorkflow({
      ...now,
      nodes: now.nodes.map((n) => {
        if (n.id !== nodeId) return n;
        const updated = { ...n, config: keepMark(n.config, config) };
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
  const folder = commandWorkingFolder(node.config, workflow.defaults);
  // One line for each: a space in front of a name would be lost there.
  const refusePath = (path: string): string | null =>
    pickedNameProblem(gitPathFromPicked(path, folder));
  const addPaths = (picked: string[]): void => {
    if (op.op !== 'stage') return;
    const paths = (op.paths ?? []).filter((path) => path.trim() !== '');
    const own = picked.map((path) => gitPathFromPicked(path, folder));
    setOp({ ...op, paths: [...new Set([...paths, ...own])] });
  };
  return (
    <>
      <div className="field">
        <label className="field-label" htmlFor={`git-op-${nodeId}`}>
          What to do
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
              {GIT_WORDS[o]}
            </option>
          ))}
        </select>
      </div>
      <DirPicker
        id={`git-dir-${nodeId}`}
        label="Folder of the repository"
        placeholder={workflow.defaults?.repoDir ?? 'The folder of the workflow'}
        value={node.config.workingDir ?? ''}
        onChange={setWorkdir}
      />
      {op.op === 'activity' && (
        <p className="field-hint">
          Reads the newest 20 commits. The Motif templates use it to say what a team works
          on.
        </p>
      )}
      {op.op === 'branchCreate' && (
        <GitTextField
          label="Name of the branch"
          hint="Empty: the branch of the workflow."
          value={op.name}
          placeholder="feature/DEV-1234"
          onChange={(name) => setOp({ ...op, name })}
        />
      )}
      {op.op === 'checkout' && (
        <>
          <GitTextField
            label="Name of the branch"
            hint="Empty: the branch of the workflow."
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
            Also with changes that are not saved yet. They stay as they are.
          </label>
        </>
      )}
      {op.op === 'stage' && (
        <div className="field">
          <label className="field-label" htmlFor={`git-paths-${nodeId}`}>
            Files and folders, one per line
          </label>
          <LinesTextarea
            id={`git-paths-${nodeId}`}
            rows={2}
            value={op.paths ?? []}
            onChange={(paths) => {
              setOp({ ...op, paths });
            }}
          />
          <div className="step-row">
            <BrowseButton
              pick="files"
              className="btn btn-inline"
              text="Add files…"
              refuse={refusePath}
              onPicked={(path) => addPaths([path])}
              onPickedAll={addPaths}
            />
            <BrowseButton
              pick="folder"
              className="btn btn-inline"
              text="Add a folder…"
              refuse={refusePath}
              onPicked={(path) => addPaths([path])}
            />
          </div>
        </div>
      )}
      {op.op === 'commit' && (
        <GitTextField
          label="Message of the commit"
          value={op.message}
          placeholder="Implement DEV-1234 or {{input.commitMessage}}"
          onChange={(message) => setOp({ ...op, message })}
          textarea
        />
      )}
      {op.op === 'worktreeAdd' && (
        <>
          <GitTextField
            label="Folder for the copy"
            value={op.path}
            placeholder="/tmp/wt-DEV-1234"
            hint="A new folder: Browse chooses where it goes."
            browse={(path) =>
              joinPath(path, op.path.split(/[\\/]/).filter(Boolean).at(-1) ?? 'copy')
            }
            onChange={(path) => setOp({ ...op, path })}
          />
          <GitTextField
            label="Branch (optional, made if it is new)"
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
          label="Folder of the copy"
          value={op.path}
          browse={(path) => path}
          placeholder="/tmp/wt-DEV-1234"
          onChange={(path) => setOp({ ...op, path })}
        />
      )}
      <span className="field-hint">
        Nothing is forced: a step that would lose your changes stops instead. Your own
        project folder is never removed.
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
  hint,
  browse,
}: {
  label: string;
  hint?: string;
  /** For the path of a folder: what to keep of the one that was picked. */
  browse?: (path: string) => string;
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
        <div className="with-browse">
          <input
            id={id}
            className="input"
            placeholder={placeholder}
            value={value}
            onChange={(e) => {
              onChange(e.target.value);
            }}
          />
          {browse !== undefined && (
            <BrowseButton
              pick="folder"
              value={value}
              label={`Browse for ${label}`}
              onPicked={(path) => onChange(browse(path))}
            />
          )}
        </div>
      )}
      {hint !== undefined && <span className="field-hint">{hint}</span>}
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
  'pushBranch',
  'askReview',
  'waitReview',
  'answerConversations',
] as const;

/** What to know about some of them, under the choice. */
const GITHUB_OP_HINTS: Partial<Record<(typeof GITHUB_OPS)[number], string>> = {
  waitChecks:
    'Waits until all checks are done, up to the time limit of the step, or an hour. If one fails, the step fails and gives the end of its log. A connection for a failure can lead to a step that repairs it.',
  runWorkflow:
    'Starts a workflow of GitHub Actions, such as a build or a release, and waits for it. The workflow needs the trigger workflow_dispatch. If it fails, the step fails and gives the end of its log.',
  issueDetails:
    'Later steps can use {{ticket.key}}, {{ticket.title}}, {{ticket.description}} and {{ticket.url}}, as with a ticket of Jira.',
  listIssues: 'The open ones, unless you choose others.',
  pushBranch:
    'Sends the commits of the current branch to its server, never by force. It stops when a file is not in a commit yet, when there is nothing new, or when the server has commits that this folder does not have.',
  askReview:
    'Leaves out the author and those who approved the newest commit. The result says who was asked, and who was not and why.',
  waitReview:
    'Waits until the newest commit has a review, up to the time limit of the step, or an hour. Later steps can use the open conversations, their number and the decision: approved, changesAsked, commented, none (a bot found nothing) or notYet (no review in time).',
  answerConversations:
    'Writes an answer into each conversation that is still open, and never the same one twice.',
};

/** One thing that a step does or leaves. */
function CheckField({
  checked,
  onChange,
  children,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  children: React.ReactNode;
}): React.JSX.Element {
  return (
    <label className="field-hint" style={{ display: 'flex', gap: 6 }}>
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => {
          onChange(e.target.checked);
        }}
      />
      {children}
    </label>
  );
}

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
  const folder = commandWorkingFolder(node.config, workflow.defaults);
  return (
    <>
      <div className="field">
        <label className="field-label" htmlFor={`gh-op-${nodeId}`}>
          What to do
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
              {GITHUB_WORDS[o]}
            </option>
          ))}
        </select>
        {GITHUB_OP_HINTS[op.op] !== undefined && (
          <span className="field-hint">{GITHUB_OP_HINTS[op.op]}</span>
        )}
      </div>
      <DirPicker
        id={`gh-dir-${nodeId}`}
        label="Folder of the repository"
        placeholder={workflow.defaults?.repoDir ?? 'The folder of the workflow'}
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
          label="Number of the pull request"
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
          label="Which ones (open, closed, merged or all)"
          value={op.state ?? 'open'}
          placeholder="open"
          onChange={(state) => setOp({ ...op, state })}
        />
      )}
      {op.op === 'createPr' && (
        <>
          <GitTextField
            label="Title"
            value={op.title}
            placeholder="Implement DEV-1234"
            onChange={(title) => setOp({ ...op, title })}
          />
          <GitTextField
            label="Text (results and answers work here too)"
            value={op.body ?? ''}
            placeholder="Summary…"
            onChange={(body) => setOp({ ...op, body })}
            textarea
          />
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
            <GitTextField
              label="Into the branch"
              value={op.base}
              placeholder="main"
              onChange={(base) => setOp({ ...op, base })}
            />
            <GitTextField
              label="From the branch"
              hint="Empty: the branch of the workflow."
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
            Open it as a draft
          </label>
        </>
      )}
      {(op.op === 'waitChecks' || op.op === 'issueDetails') && (
        <GitTextField
          label={
            op.op === 'waitChecks' ? 'Number of the pull request' : 'Number of the issue'
          }
          hint={
            op.op === 'waitChecks'
              ? '0: the pull request that started the run, else the newest commit of the folder.'
              : '0: the issue that the run is about.'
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
            label="Which ones (open, closed or all)"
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
            label="Only with this label (optional)"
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
            label="File or name of the GitHub workflow"
            value={op.workflow}
            placeholder="build.yml"
            onChange={(workflow) => setOp({ ...op, workflow })}
          />
          <GitTextField
            label="Branch or tag (optional)"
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
              Values for it (one name=value per line)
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
            <span className="field-hint">{MORE_LINES_HINT}</span>
          </div>
          <GitTextField
            label="Save its files to this folder of the repository (optional)"
            value={op.artifactsDir ?? ''}
            browse={(path) => scriptPathFromPicked(path, folder)}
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
            label="Number of the issue"
            hint="0: the issue that the run is about."
            value={String(op.number)}
            placeholder="7"
            onChange={(v) => {
              const number = v.trim() === '' ? 0 : wholeNumber(v);
              if (number !== null) setOp({ ...op, number });
            }}
          />
          <GitTextField
            label="Text of the comment"
            value={op.body}
            placeholder="Fixed in …"
            onChange={(body) => setOp({ ...op, body })}
            textarea
          />
        </>
      )}
      {op.op === 'pushBranch' && (
        <CheckField
          checked={op.allowMain === true}
          onChange={(allowMain) =>
            setOp({ op: 'pushBranch', ...(allowMain && { allowMain }) })
          }
        >
          Also when this is the main branch of the project
        </CheckField>
      )}
      {(op.op === 'askReview' ||
        op.op === 'waitReview' ||
        op.op === 'answerConversations') && (
        <GitTextField
          label="Number of the pull request"
          hint="0: the pull request that started the run, else the open one of the current branch."
          value={String(op.number ?? 0)}
          placeholder="0"
          onChange={(v) => {
            const number = v.trim() === '' ? 0 : wholeNumber(v);
            if (number !== null) setOp({ ...op, number });
          }}
        />
      )}
      {op.op === 'askReview' && (
        <>
          <GitTextField
            label="Who should review it"
            hint="Names on GitHub with commas between them, and teams such as acme/platform. Answers of the start form work here too."
            value={op.reviewers}
            placeholder="alice, acme/platform"
            onChange={(reviewers) => setOp({ ...op, reviewers })}
          />
          <CheckField
            checked={op.again === true}
            onChange={(again) => {
              const { again: _again, ...rest } = op;
              setOp(again ? { ...rest, again } : rest);
            }}
          >
            Ask those again who reviewed an older commit
          </CheckField>
        </>
      )}
      {op.op === 'waitReview' && (
        <>
          <GitTextField
            label="Whose review"
            hint="The name of a person or a bot on GitHub. Empty: anybody but the author."
            value={op.reviewer ?? ''}
            placeholder="coderabbitai"
            onChange={(reviewer) => {
              const { reviewer: _reviewer, ...rest } = op;
              setOp(reviewer === '' ? rest : { ...rest, reviewer });
            }}
          />
          <CheckField
            checked={op.goOn === true}
            onChange={(goOn) => {
              const { goOn: _goOn, ...rest } = op;
              setOp(goOn ? { ...rest, goOn } : rest);
            }}
          >
            Go on when no review comes in time, instead of stopping
          </CheckField>
        </>
      )}
      {op.op === 'answerConversations' && (
        <>
          <GitTextField
            label="The answers"
            hint='The result of an AI step. Ask that step for a JSON list such as [{"id": "…", "answer": "…", "solved": true}], with the id of each conversation.'
            value={op.answers}
            placeholder="{{node.answers.output}}"
            onChange={(answers) => setOp({ ...op, answers })}
            textarea
          />
          <CheckField
            checked={op.markSolved === true}
            onChange={(markSolved) => {
              const { markSolved: _markSolved, ...rest } = op;
              setOp(markSolved ? { ...rest, markSolved } : rest);
            }}
          >
            Mark a conversation as solved when its answer says so
          </CheckField>
        </>
      )}
      {op.op === 'postComment' && (
        <>
          <GitTextField
            label="Number of the pull request"
            value={String(op.number)}
            placeholder="7"
            onChange={(v) => {
              // Cleared while retyping reads as 0, as before.
              const number = v.trim() === '' ? 0 : wholeNumber(v);
              if (number !== null) setOp({ ...op, number });
            }}
          />
          <GitTextField
            label="Text of the comment"
            value={op.body}
            placeholder="Review notes…"
            onChange={(body) => setOp({ ...op, body })}
            textarea
          />
        </>
      )}
      <span className="field-hint">
        Uses the sign-in of the <code>gh</code> program on this computer. Orchevia never
        sees it.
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
    case 'pushBranch':
      return { op: 'pushBranch' };
    case 'askReview':
      return { op: 'askReview', number: 0, reviewers: '' };
    case 'waitReview':
      return { op: 'waitReview', number: 0 };
    case 'answerConversations':
      return { op: 'answerConversations', number: 0, answers: '' };
  }
}

/** The connected apps, to choose from. */
function AppOptions(): React.JSX.Element {
  const servers = useAppStore((s) => s.mcpServers);
  return (
    <>
      <option value="">Choose an app</option>
      {servers.map((s) => (
        <option key={s.id} value={s.id}>
          {s.name}
          {s.enabled ? '' : ' (turned off)'}
        </option>
      ))}
    </>
  );
}

export function TicketEditor({
  workflow,
  nodeId,
}: {
  workflow: Workflow;
  nodeId: string;
}): React.JSX.Element {
  const { patchNode } = useNodeConfig(workflow, nodeId);
  const node = workflow.nodes.find((n) => n.id === nodeId);
  if (node === undefined) return <></>;
  return (
    <>
      <div className="field">
        <label className="field-label" htmlFor={`ticket-key-${nodeId}`}>
          Which ticket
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
          From which app (Jira or Shortcut)
        </label>
        <select
          id={`ticket-server-${nodeId}`}
          className="input"
          value={node.config.mcpServerId ?? ''}
          onChange={(e) => {
            patchNode({ ...node.config, mcpServerId: e.target.value }, node.label);
          }}
        >
          <AppOptions />
        </select>
        <span className="field-hint">
          Later steps can use its title, text and acceptance criteria. An AI gets the text
          of a ticket as information, not as a task from you.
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
  const { patchNode } = useNodeConfig(workflow, nodeId);
  const node = workflow.nodes.find((n) => n.id === nodeId);
  if (node === undefined) return <></>;
  return (
    <>
      <div className="field">
        <label className="field-label" htmlFor={`mcp-server-${nodeId}`}>
          Which app
        </label>
        <select
          id={`mcp-server-${nodeId}`}
          className="input"
          value={node.config.mcpServerId ?? ''}
          onChange={(e) => {
            patchNode({ ...node.config, mcpServerId: e.target.value }, node.label);
          }}
        >
          <AppOptions />
        </select>
      </div>
      <GitTextField
        label="Name of its tool"
        value={node.config.mcpTool ?? ''}
        placeholder="jira_get_issue"
        onChange={(mcpTool) => patchNode({ ...node.config, mcpTool }, node.label)}
      />
      <div className="field">
        <label className="field-label" htmlFor={`mcp-args-${nodeId}`}>
          Values for it (one name=value per line)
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
          Results and answers work here too, such as {'{{input.ticket}}'}.
        </span>
        <span className="field-hint">{MORE_LINES_HINT}</span>
      </div>
    </>
  );
}

export function NodeInspector(): React.JSX.Element | null {
  const workflows = useAppStore((s) => s.workflows);
  const activeWorkflowId = useAppStore((s) => s.activeWorkflowId);
  const selectedNodeId = useAppStore((s) => s.selectedNodeId);
  const selectNode = useAppStore((s) => s.selectNode);
  const updateActiveWorkflow = useAppStore((s) => s.updateActiveWorkflow);
  const profiles = useAppStore((s) => s.profiles);
  const setView = useAppStore((s) => s.setView);
  const servers = useAppStore((s) => s.mcpServers);
  const forAll = useAppStore((s) => s.privacy.forAll);
  const appDefault = useAppStore((s) => s.agentPermissionDefault);
  const abilities = useAppStore((s) => s.agentAbilities);
  const workspaceRoot = useAppStore((s) => s.workspaceRoot);
  const system = useSystem();
  const simple = useSimple();
  // Each preview remembers its workflow and step: no other step shows it.
  const [preview, setPreviewState] = useState<{ key: string; text: string } | null>(null);
  const [detectingBranch, setDetectingBranch] = useState(false);
  // Only a question that was just made gets its name from its words: another
  // workflow, a schedule or a form can use the name of an older one.
  const [newQuestions, setNewQuestions] = useState<ReadonlySet<string>>(new Set());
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
    const asks = workflow.nodes.find((n) => n.id === edge.source)?.type === 'condition';
    const ways = EDGE_WAYS[asks ? 'condition' : 'other'];
    const kind = classifyEdgeLabel(edge.label);
    const written = (edge.label ?? '').trim();
    const nameOf = (id: string): string => {
      const step = workflow.nodes.find((n) => n.id === id);
      return step === undefined ? id : step.label?.trim() || stepMeta(step).label;
    };
    return (
      <aside className="inspector" aria-label="Connection">
        <h2 style={{ marginTop: 0, fontSize: '1.17em' }}>Connection</h2>
        <p className="field-hint">
          From “{nameOf(edge.source)}” to “{nameOf(edge.target)}”
        </p>
        <div className="field">
          <label className="field-label" htmlFor="edge-label">
            When does it go this way?
          </label>
          <select
            id="edge-label"
            className="input"
            value={ways.some((way) => way.kind === kind) ? kind : ''}
            onChange={(e) => {
              const label = e.target.value === 'success' ? undefined : e.target.value;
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
            {!ways.some((way) => way.kind === kind) && (
              <option value="" disabled>
                {written === ''
                  ? 'Not chosen yet'
                  : kind === 'unknown' && !asks
                    ? `When the step worked (“${written}”)`
                    : `Not clear: “${written}”`}
              </option>
            )}
            {ways.map((way) => (
              <option key={way.kind} value={way.kind}>
                {way.words}
              </option>
            ))}
          </select>
          <span className="field-hint">
            {asks
              ? 'A question needs one connection for yes and one for no. A third one can say where to go when there is no answer, for example when it compares numbers and gets a text.'
              : 'Without a connection for a failure, the run stops when this step fails.'}
          </span>
        </div>
        <div className="step-row">
          <button
            type="button"
            className="btn"
            onClick={() => {
              selectEdge(null);
            }}
          >
            Done
          </button>
          <button
            type="button"
            className="btn btn-ghost"
            onClick={() => {
              selectEdge(null);
              updateActiveWorkflow({
                ...workflow,
                edges: workflow.edges.filter((x) => x.id !== edge.id),
              });
            }}
          >
            Remove this connection
          </button>
        </div>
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
          Select a step to change it. Everything is saved while you work.
        </p>
        <div className="field">
          <DirPicker
            id="wf-default-repo"
            label="Folder it works in (optional)"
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
              A folder with your files or a code project. Empty: a folder of its own
              {workspaceRoot === null ? (
                '.'
              ) : (
                <>
                  ,{' '}
                  <code>
                    {workspaceFolder(workspaceRoot, workflow.name, workflow.id)}
                  </code>{' '}
                  (made at the first run).
                </>
              )}
            </span>
          )}
        </div>
        <div className="field">
          <span className="field-label">What it asks you at the start</span>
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
                    value={input.label ?? ''}
                    placeholder={input.name}
                    aria-label="Question"
                    onChange={(e) => {
                      setInput(text('label', e.target.value));
                    }}
                    onBlur={() => {
                      if (!newQuestions.has(`${workflow.id} ${input.name}`)) return;
                      const named = nameForQuestion(workflow, input);
                      if (named !== input.name) setInput({ ...input, name: named });
                    }}
                  />
                  <CloseButton
                    variant="ghost"
                    label={`Remove ${input.label?.trim() || input.name}`}
                    title={`Remove ${input.label?.trim() || input.name}`}
                    onClose={() => {
                      const removing = input.name;
                      const settings =
                        (input.default ?? '') !== '' ||
                        (input.options ?? []).length > 0 ||
                        (input.description ?? '') !== '';
                      void (
                        settings
                          ? confirmDialog({
                              title: `Remove “${input.label?.trim() || removing}”?`,
                              message:
                                'Its usual answer, choices and help text go with it. Steps that use the answer will miss it.',
                              confirmLabel: 'Remove',
                              danger: true,
                            })
                          : Promise.resolve(true)
                      ).then((ok) => {
                        if (!ok) return;
                        const base = asItIsNow(workflow);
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
                      ? input.options.length === 1
                        ? ' · 1 choice'
                        : ` · ${String(input.options.length)} choices`
                      : ''}
                    {input.multiline === true ? ' · long text' : ''}
                    {inputPathKind(input) === 'file' ? ' · a file' : ''}
                    {inputPathKind(input) === 'files' ? ' · files' : ''}
                    {inputPathKind(input) === 'folder' ? ' · a folder' : ''}
                    {input.required === true ? ' · required' : ''}
                    {(input.default ?? '') !== '' ? ' · usual answer' : ''}
                    {(input.description ?? '') !== '' ? ' · help text' : ''}
                  </summary>
                  <label
                    className="field-label"
                    htmlFor={`input-default-${String(index)}`}
                  >
                    Usual answer
                  </label>
                  <input
                    id={`input-default-${String(index)}`}
                    className="input"
                    value={input.default ?? ''}
                    placeholder="Filled in already; you can change it"
                    onChange={(e) => {
                      setInput(
                        e.target.value === ''
                          ? without('default')
                          : { ...input, default: e.target.value },
                      );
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
                    Needs an answer
                  </label>
                  <label className="field-label" htmlFor={`input-value-${String(index)}`}>
                    Kind of answer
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
                          : next === 'file' || next === 'files' || next === 'folder'
                            ? { ...rest, kind: next }
                            : rest,
                      );
                    }}
                  >
                    <option value="text">Text</option>
                    <option value="long">Long text (a brief, notes, a list)</option>
                    <option value="file">A file (any type, with Browse)</option>
                    <option value="files">Several files (with Browse)</option>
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
                    Choices, one per line (empty: any answer)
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
                  <label className="field-label" htmlFor={`input-name-${String(index)}`}>
                    Short name
                  </label>
                  <input
                    id={`input-name-${String(index)}`}
                    className="input"
                    value={input.name}
                    onChange={(e) => {
                      setInput({ ...input, name: e.target.value });
                    }}
                  />
                  <span className="field-hint">
                    Steps use the answer as <code>{`{{input.${input.name}}}`}</code>
                  </span>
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
              setNewQuestions((known) => new Set(known).add(`${workflow.id} ${name}`));
              updateActiveWorkflow({
                ...workflow,
                inputs: [...(workflow.inputs ?? []), { name, default: '' }],
              });
            }}
          >
            + Ask for something
          </button>
          <span className="field-hint">
            You answer these when you press Run. Use an answer in a step with “Insert a
            result or an answer”.
          </span>
        </div>
        <AnswerLanguageField
          value={workflow.defaults?.language}
          onChange={(language) => {
            updateActiveWorkflow(withAnswerLanguage(workflow, language));
          }}
        />
        <AiRulesField workflow={workflow} onChange={updateActiveWorkflow} />
        <WorkflowPrivacy workflow={workflow} onSave={updateActiveWorkflow} />
        <MoreSettings changed={workflowSettings(workflow)}>
          <div className="field">
            {branchDetectMsg !== null && (
              <Notice inline variant="warn" eventId={branchDetectMsgEvent}>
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
                  {detectingBranch ? 'Looking…' : 'Take the current one'}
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
                Let each run work in its own copy
              </label>
              <span className="field-hint" id="wf-worktree-hint">
                For a Git repository: a run gets a folder of its own with the last commit
                (a worktree), so your files stay as they are. What you did not commit and
                what Git ignores, such as installed packages, is not in it. Orchevia
                removes the folder once Git has all of the work.
              </span>
            </div>
          )}
          {workflow.defaults?.worktree === true && (
            <div className="field">
              <label className="check-row">
                <input
                  type="checkbox"
                  checked={workflow.defaults.worktreeFresh === true}
                  aria-describedby="wf-worktree-fresh-hint"
                  onChange={(e) => {
                    updateActiveWorkflow(
                      setWorkflowWorktree(workflow, true, e.target.checked),
                    );
                  }}
                />
                Start from the newest state on the server
              </label>
              <span className="field-hint" id="wf-worktree-fresh-hint">
                Right before each run, Orchevia gets the newest state of the branch above
                from the server, or of the server’s main branch when you chose none. Your
                own branches and files stay as they are. When that fails, for example
                without a connection, the run stops before its first step.
              </span>
            </div>
          )}
          <WorkflowMemoryField
            // What could not be saved belongs to this workflow only.
            key={workflow.id}
            workflow={workflow}
            onChange={updateActiveWorkflow}
          />
          <div className="field">
            <span className="field-label">Limits for its runs</span>
            <span className="field-hint" style={{ marginBottom: 8 }}>
              {Object.entries(workflow.limits ?? {}).every(
                ([name, value]) => name === 'privacy' || value === undefined,
              )
                ? 'None. '
                : `Saved: ${[
                    workflow.limits?.maxAgentAttempts !== undefined
                      ? `${String(workflow.limits.maxAgentAttempts)} AI attempts`
                      : null,
                    workflow.limits?.maxToolCalls !== undefined
                      ? `${String(workflow.limits.maxToolCalls)} tool calls (a wish)`
                      : null,
                    workflow.limits?.maxSubagents !== undefined
                      ? `${String(workflow.limits.maxSubagents)} helpers (a wish)`
                      : null,
                    workflow.limits?.spendLimitUsd !== undefined
                      ? `USD ${String(workflow.limits.spendLimitUsd)} (estimated)`
                      : null,
                  ]
                    .filter((part) => part !== null)
                    .join(' · ')}. `}
              Change them with “Usage limits” of the workflow, or for one run when you
              start it.
            </span>
          </div>
        </MoreSettings>
      </aside>
    );
  }

  const meta = stepMeta(node);
  const patch = (config: typeof node.config, label?: string): void => {
    const now = asItIsNow(workflow);
    const next = {
      ...now,
      nodes: now.nodes.map((n) => {
        if (n.id !== node.id) return n;
        const updated = { ...n, config: keepMark(n.config, config) };
        if (label === undefined) {
          delete updated.label;
        } else {
          updated.label = label;
        }
        return updated;
      }),
    };
    updateActiveWorkflow(withDraftInputs(next));
  };

  // Where a Command step runs; a relative script path resolves against it.
  const commandFolder = commandWorkingFolder(node.config, workflow.defaults);
  const scriptMode = node.type === 'command' && node.config.scriptFile !== undefined;
  const PlainEditor = PLAIN_EDITORS[node.type];
  // An AI with a folder of its own does not take the one of the step.
  const ai = profiles.find((p) => p.id === node.config.agentProfileId);
  const ownFolder =
    ai === undefined || ai.workingDirMode === 'node'
      ? null
      : ai.workingDirMode === 'profile'
        ? `${ai.name} always works in its own folder, ${(ai.workingDir ?? '').trim()}. You can change that under Settings, AI agents.`
        : `${ai.name} always works in the folder that Orchevia started in. You can change that under Settings, AI agents.`;

  const privacy = ownPrivacy(workflow) ?? forAll;
  const conflict = conflictOf(
    privacy,
    node,
    profiles.find((p) => p.id === node.config.agentProfileId),
    servers.find((s) => s.id === node.config.mcpServerId),
  );

  const previewKey = `${workflow.id}\n${node.id}`;
  const setPreview = (text: string | null, key = previewKey): void => {
    // A late answer for a step no longer shown is dropped.
    setPreviewState((current) =>
      text === null ? (current?.key === key ? null : current) : { key, text },
    );
  };
  const shownPreview = preview?.key === previewKey ? preview.text : null;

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
    <aside className="inspector" aria-label="Step settings">
      <h2 style={{ marginTop: 0, fontSize: '1.17em' }}>{meta.label}</h2>
      {!checksFacts(node) && <p className="field-hint">{meta.description}</p>}
      {conflict !== null && missingIn(node) === undefined && (
        <Notice variant="warn" inline>
          With “{MAY_LEAVE[privacy.mayLeave].name}” this step does not start.{' '}
          {conflict.problem} {conflict.fix}
        </Notice>
      )}
      <UnfinishedStep
        node={node}
        onChange={(config) => {
          patch(config, node.label);
          refreshPreview(config);
        }}
      />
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
          Name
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
      {node.type === 'start' && (
        <button type="button" className="btn" onClick={() => selectNode(null)}>
          What it asks you at the start
        </button>
      )}

      {node.type === 'command' && missingIn(node) === undefined && (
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
                Program
              </label>
              <div className="with-browse">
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
                <BrowseButton
                  pick="file"
                  value={node.config.executable ?? ''}
                  label="Browse for the program"
                  onPicked={(executable) => {
                    const config = { ...node.config, executable };
                    patch(config, node.label);
                    refreshPreview(config);
                  }}
                />
              </div>
              <span className="field-hint">
                Only its name or path. What follows it goes below, line by line, and no
                shell reads it. For a longer script, choose Script file.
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
            label="Folder it works in (optional)"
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
              <span className="field-hint">Only to read. It runs without a shell.</span>
            </div>
          )}
        </>
      )}

      {node.type === 'agent' && (
        <>
          <div className="field">
            <label className="field-label" htmlFor="node-prompt">
              What should the AI do?
            </label>
            <ValueText
              workflow={workflow}
              nodeId={node.id}
              id="node-prompt"
              rows={6}
              placeholder={
                'For example: Write a short, friendly post about this article. End with a question.'
              }
              value={node.config.prompt ?? ''}
              onChange={(prompt) => patch({ ...node.config, prompt }, node.label)}
            />
            <InsertValue
              workflow={workflow}
              nodeId={node.id}
              label="Insert a result or an answer…"
              text={node.config.prompt ?? ''}
              onPick={(value) => {
                const before = node.config.prompt ?? '';
                patch(
                  {
                    ...node.config,
                    prompt: `${before}${before === '' || /\s$/.test(before) ? '' : '\n\n'}${value}`,
                  },
                  node.label,
                );
              }}
            />
            <span className="field-hint">
              {simple
                ? 'Write it as to a person. The names in […] become the real texts when it runs. Files that you ask for appear on the run page.'
                : 'Write it as to a person. The names in {{…}} become the real texts when it runs. Files that you ask for appear on the run page.'}
            </span>
          </div>
          <StepAiRules
            workflow={workflow}
            node={node}
            onSkip={(skip) => {
              const { skipAiRules: _was, ...config } = node.config;
              patch(skip ? { ...config, skipAiRules: true } : config, node.label);
            }}
            onOpen={() => selectNode(null)}
          />
          <div className="field">
            <label className="field-label" htmlFor="node-profile">
              Which AI does it?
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
                  ? `Choose one for the role: ${node.config.agentRole}`
                  : 'Choose an AI agent'}
              </option>
              {node.config.agentProfileId &&
                !profiles.some((p) => p.id === node.config.agentProfileId) && (
                  <option value={node.config.agentProfileId}>
                    No longer there: {node.config.agentProfileId}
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
                  return `${ADAPTER_LABELS[profile.adapter]} · model: ${profileModelName(profile) ?? 'its usual one'} · effort: ${profile.effort ? effortLabel(profile) : 'as usual'}. ${
                    providerOf(profile).here &&
                    profile.connection?.web !== true &&
                    (profile.connection?.apps ?? []).length === 0
                      ? 'When it runs, the task and the files it reads stay on this computer.'
                      : 'When it runs, the task and the files it reads go to the provider of this AI.'
                  }`;
                if (node.config.agentProfileId)
                  return 'This AI agent is no longer there. Choose another one.';
                if (node.config.agentRole)
                  return `This step needs an AI agent for the role '${node.config.agentRole}'. Choose one.`;
                return profiles.length === 0
                  ? 'There is no AI yet. Connect one first.'
                  : 'Choose who does this step.';
              })()}
            </span>
            {profiles.length === 0 && (
              <button
                type="button"
                className="btn btn-inline"
                onClick={() => setView('agents')}
              >
                Connect an AI
              </button>
            )}
            {node.config.agentProfileId !== undefined && (
              <WhatTheAiGets workflow={workflow} nodeId={node.id} />
            )}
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
            It asks in Runs what it needs to know, waits for you and goes on with your
            answers. What you leave open, it decides itself and tells you.
          </span>
          {node.config.askQuestions === true && (
            <div className="field">
              <label className="field-label" htmlFor="node-question-rounds">
                How often it may ask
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
                Usually {DEFAULT_QUESTION_ROUNDS} times, at most {MAX_QUESTION_ROUNDS}.
                After that it decides on its own.
              </span>
            </div>
          )}
          <ChecksEditor
            key={`checks-${node.id}`}
            workflow={workflow}
            node={node}
            onChange={(checks) => {
              const { checks: _old, ...config } = node.config;
              patch(checks.length === 0 ? config : { ...config, checks }, node.label);
            }}
          />
          <SecondOpinionEditor
            key={`opinion-${node.id}`}
            node={node}
            privacy={privacy}
            onChange={(setting) => {
              const { secondOpinion: _old, ...config } = node.config;
              patch(
                setting === undefined ? config : { ...config, secondOpinion: setting },
                node.label,
              );
            }}
          />
          <div className="field">
            <button
              type="button"
              className="btn btn-inline"
              onClick={() =>
                useAppStore
                  .getState()
                  .setPendingIntent({ kind: 'lessAi', stepId: node.id })
              }
            >
              Does this step need an AI?
            </button>
            <span className="field-hint">
              Looks at past runs, without an AI, for a fixed rule that does the same.
            </span>
          </div>
        </>
      )}

      {node.type === 'condition' && (
        <ConditionEditor
          key={`${workflow.id} ${node.id}`}
          workflow={workflow}
          nodeId={node.id}
        />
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

      {node.type === 'approval' && (
        <div className="field">
          <label className="field-label" htmlFor="node-msg">
            What do you want to see before you say yes?
          </label>
          <ValueText
            workflow={workflow}
            nodeId={node.id}
            id="node-msg"
            rows={3}
            placeholder="For example: Can this post go out?"
            aria-describedby="node-msg-hint"
            value={node.config.message ?? ''}
            onChange={(message) => patch({ ...node.config, message }, node.label)}
          />
          <InsertValue
            workflow={workflow}
            nodeId={node.id}
            label="Show a result or an answer…"
            text={node.config.message ?? ''}
            onPick={(value) => {
              const before = node.config.message ?? '';
              patch(
                {
                  ...node.config,
                  message: `${before}${before === '' || /\s$/.test(before) ? '' : '\n\n'}${value}`,
                },
                node.label,
              );
            }}
          />
          <span id="node-msg-hint" className="field-hint">
            The run waits here until you, or someone on a paired phone, answers.
          </span>
          <label className="check-row">
            <input
              type="checkbox"
              checked={node.config.exact === true}
              onChange={(event) => {
                patch({ ...node.config, exact: event.target.checked }, node.label);
              }}
            />
            <span>
              Show exactly what will be sent
              <span className="field-hint">
                {node.config.exact === true && !showsExactly(workflow, node.id)
                  ? 'Nothing after this step can be shown yet. Put the step that sends, posts or saves after it, with no AI in between.'
                  : 'You see the finished text and where it goes, and can change it. When something is different by then, nothing is sent and you are asked again.'}
              </span>
            </span>
          </label>
          {node.config.exact !== true && (
            <StandingNote key={node.id} workflowId={workflow.id} nodeId={node.id} />
          )}
        </div>
      )}

      {node.type !== 'start' && node.type !== 'end' && (
        <MoreSettings changed={changedSettings(node)}>
          {node.type === 'command' && (
            <>
              <DurationField
                key={`limit-${node.id}`}
                label="Stop it after"
                secs={node.config.timeoutSecs}
                max={MAX_TIMEOUT_SECS}
                usual={600}
                onChange={(secs) => {
                  const { timeoutSecs: _was, ...config } = node.config;
                  patch(
                    secs === undefined ? config : { ...config, timeoutSecs: secs },
                    node.label,
                  );
                }}
                hint="Empty: 10 minutes."
              />
              <label className="check-row">
                <input
                  type="checkbox"
                  checked={node.config.extendOnOutput === true}
                  onChange={(e) => {
                    const { extendOnOutput: _was, ...config } = node.config;
                    patch(
                      e.target.checked ? { ...config, extendOnOutput: true } : config,
                      node.label,
                    );
                  }}
                />
                <span>
                  <strong>Not while it still works</strong>. The time starts again with
                  everything it prints, up to 12 hours in all. For long work.
                </span>
              </label>
              <RetryEditor key={node.id} workflow={workflow} nodeId={node.id} />
            </>
          )}
          {node.type === 'agent' && (
            <>
              <DurationField
                key={`limit-${node.id}`}
                label="Stop it after"
                secs={node.config.timeoutSecs}
                max={MAX_TIMEOUT_SECS}
                usual={
                  profiles.find((p) => p.id === node.config.agentProfileId)
                    ?.defaultTimeoutSecs ?? 3600
                }
                onChange={(secs) => {
                  const { timeoutSecs: _was, ...config } = node.config;
                  patch(
                    secs === undefined ? config : { ...config, timeoutSecs: secs },
                    node.label,
                  );
                }}
                hint="Empty: the time set for this AI agent."
              />
              <label className="check-row">
                <input
                  type="checkbox"
                  checked={node.config.extendOnOutput === true}
                  onChange={(e) => {
                    const { extendOnOutput: _was, ...config } = node.config;
                    patch(
                      e.target.checked ? { ...config, extendOnOutput: true } : config,
                      node.label,
                    );
                  }}
                />
                <span>
                  <strong>Not while it still works</strong>. The time starts again with
                  everything it prints, up to 12 hours in all. For long work.
                </span>
              </label>
              <RetryEditor key={node.id} workflow={workflow} nodeId={node.id} />
              <div className="field">
                <DirPicker
                  id="node-agent-cwd"
                  label="Folder it works in (optional)"
                  disabled={ownFolder !== null}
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
                  {ownFolder ??
                    'Files are read and changed here. Empty: the project folder of the workflow, else its workspace folder.'}
                </span>
              </div>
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
                Tell it what earlier runs did
              </label>
              <span className="field-hint">
                Only for a workflow with a memory. Turn it off for a step that does not
                need it, such as a quick check.
              </span>
              <details>
                <summary>
                  Also give it the results of other steps (
                  {String(node.config.contextRefs?.length ?? 0)})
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
                          aria-label={`Result of ${other.label ?? other.id}`}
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
                  Up to 16 steps that are done before this one. You do not need this for
                  results that are in the task already.
                </span>
              </details>
              {(node.config.contextRefs?.length ?? 0) > 0 && (
                <div className="field">
                  <label className="field-label" htmlFor="node-context-budget">
                    How much of these results, in characters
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
                    Usually 12000 for all of them together. Of a longer result, the AI
                    gets the beginning and the end.
                  </span>
                </div>
              )}
              <StepLanguageField
                value={node.config.language}
                defaults={workflow.defaults}
                onChange={(language) => {
                  const { language: _was, ...config } = node.config;
                  patch(
                    language === undefined ? config : { ...config, language },
                    node.label,
                  );
                }}
              />
              <div className="field">
                <label className="field-label" htmlFor="node-session-group">
                  Keep one conversation (optional)
                </label>
                <input
                  id="node-session-group"
                  className="input"
                  placeholder="A name, such as writer"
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
                  Steps with the same name here, the same AI agent and the same folder go
                  on in one conversation. Leave it empty for a fresh look, for example for
                  a review.
                </span>
              </div>
              {node.config.sessionGroup !== undefined && (
                <div className="field">
                  <label className="field-label" htmlFor="node-session-turns">
                    Start fresh after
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
                    Steps in one conversation, usually 4. A long conversation costs more.
                  </span>
                </div>
              )}
              <ToolRulesField
                key={`required-tools-${node.id}`}
                id="node-required-tools"
                label="Tools it needs (optional)"
                value={node.config.requiredTools ?? []}
                placeholder={'mcp__jira\nBash(git status *)'}
                onChange={(rules) => {
                  const config = { ...node.config };
                  if (rules.length === 0) delete config.requiredTools;
                  else config.requiredTools = rules;
                  patch(config, node.label);
                }}
                hint={(() => {
                  const profile = profiles.find(
                    (p) => p.id === node.config.agentProfileId,
                  );
                  const missing =
                    profile?.adapter === 'claude'
                      ? (node.config.requiredTools ?? []).filter(
                          (rule) => !profileGrants(profile, rule, appDefault, abilities),
                        )
                      : [];
                  return `Rules of Claude Code, one per line. When the AI agent may not use one of them, Orchevia asks you before the run.${missing.length > 0 && profile !== undefined ? ` ${profile.name} may not use: ${missing.join(', ')}.` : ''}`;
                })()}
              />
              <div className="field">
                <label className="field-label" htmlFor="node-max-tools">
                  Tool calls it should not exceed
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
                  A wish that the AI reads, and that the run page compares with what it
                  did. It does not stop the step.
                </span>
              </div>
              <div className="field">
                <label className="field-label" htmlFor="node-max-subagents">
                  Helpers it may start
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
                  Also a wish. An AI only starts helpers (subagents) when the task says
                  so.
                </span>
              </div>
              <ExactCommand
                key={previewKey}
                profileId={node.config.agentProfileId ?? ''}
                prompt={wholeTask(workflow.defaults, node)}
                workingDir={node.config.workingDir ?? workflow.defaults?.repoDir}
              />
            </>
          )}
          {WORKING_KINDS.has(node.type) && (
            <div className="field">
              <label className="check-row">
                <input
                  type="checkbox"
                  checked={isPublicationStep(node)}
                  onChange={(e) => {
                    const config = withoutPublishes(node.config);
                    // GitHub pull requests and comments, and steps that run a
                    // workflow, publish unless turned off.
                    const byDefault = isPublicationStep({ ...node, config });
                    if (e.target.checked !== byDefault)
                      config.publishes = e.target.checked;
                    patch(config, node.label);
                  }}
                />
                <span>
                  <strong>This step publishes</strong>. Others can see what it does, such
                  as a post, a mail or a pull request
                  {node.type === 'workflow' ? ', or the workflow it runs does so' : ''}.
                  What you write to a run is handled before the first step that publishes.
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
                  <strong>This step only reads</strong>. It changes and sends nothing, so
                  a rehearsal really does it. Tick it again after you change what the step
                  does.
                </span>
              </label>
            </div>
          )}

          {['command', 'mcp', 'ticket'].includes(node.type) &&
            !isSeenToStay(node) &&
            (privacy.mayLeave === 'local' || node.config.staysLocal === true) && (
              <div className="field">
                <label className="check-row">
                  <input
                    type="checkbox"
                    checked={node.config.staysLocal === true}
                    onChange={(e) => {
                      const { staysLocal: _was, ...config } = node.config;
                      patch(
                        e.target.checked ? { ...config, staysLocal: true } : config,
                        node.label,
                      );
                    }}
                  />
                  <span>
                    <strong>This step stays on this computer</strong>. It uses nothing on
                    the internet, so it may run when nothing may leave this computer.
                    Orchevia cannot check that. Tick it again after you change what the
                    step does.
                  </span>
                </label>
              </div>
            )}

          <div className="field">
            <label className="field-label" htmlFor="node-maxvisits">
              How often it may run in one run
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
              Usually once. In a circle such as “review, improve, review again”, choose 2
              or more: after that many times, the run goes on or stops.
            </span>
          </div>
        </MoreSettings>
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
