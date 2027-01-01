import { fileProblems, fileReferences, valuesOf, type FileWork } from './file-step';
import type { Privacy } from './private-mode';
import type { RunExecution } from './run-controls';
/**
 * Workflow domain model (TypeScript mirror of `orchevia-core`).
 *
 * The persisted workflow definition is the source of truth and is shared
 * verbatim with the Rust backend. Keep these types in sync with
 * `crates/core/src/workflow.rs`.
 */

import { referencedVariables, renderPromptStrict, WELL_KNOWN_ROLES } from './agents';
import { clauseOp, isVerdict, namedValue, noValue } from './conditions';
import { errorMessage } from './errors';
import { shown } from './language';
import { isFullPath, joinPath } from './paths';
import { validateToolRules } from './permissions';
import { pickedNameProblem } from './picked-names';
import { trimLikeRust } from './trim';
import {
  dataChangeProblems,
  dataChangeReferences,
  factCheckOf,
  type DataChange,
} from './data-change';
import {
  appActionChanges,
  appActionProblems,
  appActionReferences,
  givesAppValue,
  type AppAction,
  knownAction,
} from './business-apps';
import type { NotReady } from './fact-check';
import { websiteStepProblems, type WebsiteUse } from './web-export';
import { webRequestProblems, webRequestReferences, type WebRequest } from './web-request';
import { plainStepShapes } from './plain-step-shape';
import { replyDraftProblems, type ReplyDraft } from './outlook';
import { checksProblems, type Check } from './checks';
import { opinionProblems, type SecondOpinion } from './second-opinion';
import { aiRulesProblems, withoutAiRules } from './ai-rules';
import { answerLanguageProblems, AUTOMATIC } from './answer-language';
import { canBeUnfinished, unfinishedProblem } from './unfinished';
import { freshProblems } from './worktree';

export const CURRENT_SCHEMA_VERSION = 6;

/** Upper bound for any node/profile timeout (12 h). Mirrors Rust MAX_TIMEOUT_SECS. */
export const MAX_TIMEOUT_SECS = 43200;
/** The most question rounds an AI step may set (Rust `questions::MAX_ROUNDS`). */
export const MAX_QUESTION_ROUNDS = 10;

export type NodeKind =
  | 'start'
  | 'command'
  | 'approval'
  | 'agent'
  | 'condition'
  | 'git'
  | 'github'
  | 'ticket'
  | 'mcp'
  | 'workflow'
  | 'http'
  | 'data'
  | 'wait'
  | 'message'
  | 'file'
  | 'end';

/** What a step that runs a workflow for each item does when an item fails. */
export type ItemFailure = 'stop' | 'continue';

export interface Position {
  x: number;
  y: number;
}

export type ConditionLogic = 'and' | 'or';
export type ConditionOp =
  | 'equals'
  | 'notEquals'
  | 'contains'
  | 'notContains'
  | 'greater'
  | 'less'
  | 'greaterOrEqual'
  | 'lessOrEqual';

export interface ConditionClause {
  left: string;
  op: ConditionOp;
  right: string;
  /** With `equals`: exactly PASS or FAIL, any other text fails the step. */
  strict?: boolean;
  /** `right` names an answer or a value of the run (`conditions.ts`). */
  variable?: boolean;
}

export interface ConditionConfig {
  logic: ConditionLogic;
  clauses: ConditionClause[];
}

export interface RetryPolicy {
  maxAttempts: number;
  delayMs?: number;
  backoff?: boolean;
}

export type GitOp =
  | { op: 'status' }
  | { op: 'diffSummary' }
  | { op: 'activity' }
  | { op: 'branchCreate'; name: string }
  | { op: 'checkout'; name: string; allowDirty?: boolean | undefined }
  | { op: 'stage'; paths?: string[] | undefined }
  | { op: 'commit'; message: string }
  | { op: 'worktreeAdd'; path: string; branch?: string | undefined }
  | { op: 'worktreeRemove'; path: string }
  | { op: 'worktreeList' }
  | { op: 'remotes' };

export type GitHubOp =
  | { op: 'prStatus' }
  | { op: 'listPrs'; state?: string | undefined }
  | { op: 'prDetails'; number: number }
  | { op: 'prFiles'; number: number }
  | { op: 'prChecks'; number: number }
  | {
      op: 'createPr';
      title: string;
      body?: string | undefined;
      base: string;
      head: string;
      draft?: boolean | undefined;
    }
  | { op: 'postComment'; number: number; body: string }
  /** Wait for CI: a PR's checks (0: the run's prNumber input, else the current commit). */
  | { op: 'waitChecks'; number?: number }
  /** Run a GitHub Actions workflow, wait for it, optionally download artifacts. */
  | {
      op: 'runWorkflow';
      workflow: string;
      ref?: string | undefined;
      inputs?: Record<string, string> | undefined;
      artifactsDir?: string | undefined;
    }
  /** A GitHub issue (0: the run's issueNumber input), also as ticket.* variables. */
  | { op: 'issueDetails'; number: number }
  | { op: 'listIssues'; state?: string | undefined; label?: string | undefined }
  | { op: 'commentIssue'; number: number; body: string }
  /** Push the current branch, never by force (v1.3.0). */
  | { op: 'pushBranch'; allowMain?: boolean | undefined }
  /**
   * Ask people and teams for a review (v1.3.0). In this and the next two, number
   * 0 is the run's prNumber input, else the open pull request of the branch.
   */
  | { op: 'askReview'; number?: number; reviewers: string; again?: boolean | undefined }
  /** Wait until somebody reviewed the newest commit (v1.3.0). Blank: anybody. */
  | {
      op: 'waitReview';
      number?: number;
      reviewer?: string | undefined;
      goOn?: boolean | undefined;
    }
  /** Answer open conversations with a JSON list of id, answer and solved (v1.3.0). */
  | {
      op: 'answerConversations';
      number?: number;
      answers: string;
      markSolved?: boolean | undefined;
    };

/** Whether this changes something on GitHub (`GitHubOp::changes`). */
export function changesGitHub(op: GitHubOp['op'] | undefined): boolean {
  switch (op) {
    case 'createPr':
    case 'postComment':
    case 'commentIssue':
    case 'runWorkflow':
    case 'pushBranch':
    case 'askReview':
    case 'answerConversations':
      return true;
    case 'prStatus':
    case 'listPrs':
    case 'prDetails':
    case 'prFiles':
    case 'prChecks':
    case 'waitChecks':
    case 'waitReview':
    case 'issueDetails':
    case 'listIssues':
    case undefined:
      return false;
  }
}

export interface WorkflowInput {
  name: string;
  label?: string | undefined;
  default?: string | undefined;
  required?: boolean | undefined;
  /** Help shown under the field when a run starts (v0.4.0). */
  description?: string | undefined;
  /** A long value: the start form shows a text area. */
  multiline?: boolean | undefined;
  /** The values a run may use; anything else is refused at run start. */
  options?: string[] | undefined;
  /**
   * What the value names (v0.5.2): `file`, `files` or `folder` give the start
   * form a Browse button, and a run refuses a full path that is not there.
   * `files` holds a list (`inputFiles`). Absent means text. Any other string is a validation message (mirrors Rust).
   */
  kind?: string | undefined;
}

/** The kinds an input may name (Rust `INPUT_KINDS`). */
export const INPUT_KINDS = ['file', 'files', 'folder'] as const;
export type InputPathKind = (typeof INPUT_KINDS)[number];

/** The most files that one input can name (Rust `MAX_INPUT_FILES`). */
export const MAX_INPUT_FILES = 200;

/** The paths of a value that is a list of them: what a trigger found, the files
 * of a mail, or a step that listed a folder (Rust `file_step::listed`). */
export function listedFiles(value: string): string[] | null {
  const text = trimLikeRust(value);
  if (!text.startsWith('[')) return null;
  try {
    const list = JSON.parse(text) as unknown;
    if (!Array.isArray(list)) return null;
    const paths = list.map((one: unknown) =>
      typeof one === 'object' && one !== null && 'path' in one ? one.path : one,
    );
    return paths.every((path) => typeof path === 'string') ? paths : null;
  } catch {
    return null;
  }
}

/** The files that an input of kind `files` names: a list, or one path in each
 * line, as people type it (Rust `input_files`). */
export function inputFiles(value: string): string[] {
  const given = listedFiles(value) ?? value.split(/\r?\n/);
  return [...new Set(given.filter((path) => trimLikeRust(path) !== ''))];
}

/** How a run keeps them: as a list, or nothing (Rust `file_list`). */
export const listOfFiles = (files: readonly string[]): string =>
  files.length === 0 ? '' : JSON.stringify(files);

/** The value of an input that names one file, a folder or several files, as
 * paths. Nothing is taken from a path itself: with a space at its end it is the
 * path of another file, and the run says so. */
export const cleanPaths = (kind: InputPathKind, value: string): string => {
  if (kind !== 'files') return exactPathInput(value);
  const files = inputFiles(value);
  if (listedFiles(value) !== null) return listOfFiles(files);
  const paths = files.map(exactPathInput).filter((path) => path !== '');
  return listOfFiles([...new Set(paths)]);
};

/** An answer of the start form as people read it: a list shows its names. */
export const inputInWords = (value: string): string =>
  listedFiles(value)
    ?.map((path) => path.split(/[\\/]/).at(-1) ?? path)
    .join(', ') ?? value;

/** `file`, `files` or `folder` when the input names a path (Rust `path_kind`). */
export function inputPathKind(input: WorkflowInput): InputPathKind | null {
  const kind = trimLikeRust(input.kind ?? '');
  return INPUT_KINDS.find((k) => k === kind) ?? null;
}

/** What the workflow editor shows an input asking for. */
export function inputValueKind(
  input: WorkflowInput,
): 'text' | 'long' | InputPathKind | 'unknown' {
  if (input.kind !== undefined) return inputPathKind(input) ?? 'unknown';
  return input.multiline === true ? 'long' : 'text';
}

/**
 * A path as typed or pasted (Rust `normalize_path_input`): trimmed, one pair
 * of surrounding quotes removed, and a `file://` URI turned into its path.
 * A URI that does not decode stays as it was.
 */
export function normalizePathInput(value: string): string {
  return fromUri(trimLikeRust(unquoted(trimLikeRust(value))));
}

/**
 * What a typed or pasted path says, with nothing taken from the path itself
 * (Rust `exact_path_input`): no quotes around it, no `file://`, no spaces in
 * front of a full path, and not the line break that a program prints after it.
 * A space at its end stays, because with it another file is meant.
 */
export function exactPathInput(value: string): string {
  const text = trimLikeRust(value);
  const inside = unquoted(text);
  const uri = trimLikeRust(inside);
  if (uri.startsWith('file://')) return fromUri(uri);
  const path = inside === text ? value.replace(/[\r\n]+$/, '') : inside;
  const full = path.replace(/^\p{White_Space}+/u, '');
  return isFullPath(full) || full.startsWith('~/') ? full : path;
}

/** Without one pair of quotes around it. */
function unquoted(text: string): string {
  const quote = text.length >= 2 && /^['"]/.test(text) ? text.charAt(0) : null;
  return quote !== null && text.endsWith(quote) ? text.slice(1, -1) : text;
}

/** A `file://` address of this computer as a path, and any other text as it is. */
function fromUri(text: string): string {
  if (!text.startsWith('file://')) return text;
  let rest = text.slice('file://'.length);
  if (rest.startsWith('localhost')) rest = rest.slice('localhost'.length);
  // `file://server/share/a.pdf` names another computer: left as typed.
  if (!rest.startsWith('/')) return text;
  let decoded: string;
  try {
    decoded = decodeURIComponent(rest);
  } catch {
    return text;
  }
  // `file:///C:/Users/me/a.txt` names `C:/Users/me/a.txt`.
  return /^\/[A-Za-z]:[/\\]/.test(decoded) ? decoded.slice(1) : decoded;
}

/**
 * Run input values with every file or folder input as a path. The usual answer
 * goes as it stands in the workflow: the computer sees which file is there.
 */
export function cleanPathInputs(
  workflow: Pick<Workflow, 'inputs'>,
  values: Record<string, string>,
): Record<string, string> {
  const out = { ...values };
  for (const input of workflow.inputs ?? []) {
    const value = out[input.name];
    const kind = inputPathKind(input);
    if (
      kind !== null &&
      Object.hasOwn(out, input.name) &&
      value !== undefined &&
      value !== input.default
    )
      out[input.name] = cleanPaths(kind, value);
  }
  return out;
}

/**
 * Why a path that somebody gave cannot be used, or `null`. An older computer
 * would take the file without the space. Of a usual answer the computer says it:
 * it sees which file is there.
 */
export function pathInputProblem(
  workflow: Pick<Workflow, 'inputs'>,
  values: Record<string, string>,
): string | null {
  for (const input of workflow.inputs ?? []) {
    const kind = inputPathKind(input);
    const value = Object.hasOwn(values, input.name) ? values[input.name] : undefined;
    if (kind === null || value === undefined) continue;
    if (value === input.default && listedFiles(value) === null) continue;
    const exact = cleanPaths(kind, value);
    for (const path of kind === 'files' ? inputFiles(exact) : [exact]) {
      const problem = pickedNameProblem(path);
      if (problem !== null) return problem;
    }
  }
  return null;
}

/** Merge defaults, clean paths and check choices like Engine::resolve_run_inputs.
 * Only the desktop can expand ~ and check absolute paths on disk. */
export function resolveRunInputs(
  declared: WorkflowInput[],
  inputs: Record<string, string> = {},
  dryRun = false,
): Record<string, string> {
  const defaults = Object.fromEntries(
    declared.flatMap((field) =>
      field.default === undefined ? [] : [[field.name, field.default] as const],
    ),
  );
  const values: Record<string, string> = { ...defaults, ...inputs };
  for (const input of declared) {
    const kind = inputPathKind(input);
    const given = values[input.name];
    if (kind !== null && given !== undefined && Object.hasOwn(values, input.name)) {
      const wrong = dryRun ? null : pathInputProblem({ inputs: [input] }, values);
      if (wrong !== null) throw new Error(wrong);
      values[input.name] =
        kind === 'files'
          ? listOfFiles(inputFiles(cleanPaths(kind, given)).map(normalizePathInput))
          : normalizePathInput(given);
    }
    const value = Object.hasOwn(values, input.name) ? (values[input.name] ?? '') : '';
    if (input.required && !value.trim())
      throw new Error(`“${shownName(input)}” needs an answer.`);
    const count = inputPathKind(input) === 'files' ? inputFiles(value).length : 0;
    if (!dryRun && count > MAX_INPUT_FILES)
      throw new Error(
        `“${shownName(input)}” names ${String(count)} files, and ${String(MAX_INPUT_FILES)} is the most. Use an input that asks for a folder instead.`,
      );
    const problem = inputChoiceProblem(input, value);
    if (problem !== null) throw new Error(problem);
    const named = (input.options ?? []).find((option) => option.trim() === value.trim());
    if (named !== undefined) values[input.name] = named.trim();
  }
  return values;
}

/** Bounds mirror Rust `MAX_INPUT_*`. */
export const MAX_INPUT_DESCRIPTION_CHARS = 500;
export const MAX_INPUT_OPTIONS = 50;
export const MAX_INPUT_OPTION_CHARS = 200;

/** Why an input's help text or choices cannot be saved (mirrors Rust). */
export function inputSettingsProblem(input: WorkflowInput): string | null {
  const name = input.name;
  if (input.kind !== undefined) {
    const kind = inputPathKind(input);
    if (kind === null)
      return `Input '${name}' asks for '${trimLikeRust(input.kind)}'; use file, files, folder or leave it as text.`;
    const asked = kind === 'files' ? kind : `a ${kind}`;
    if ((input.options ?? []).length > 0)
      return `Input '${name}' asks for ${asked}, so it cannot also offer choices.`;
    if (input.multiline === true)
      return `Input '${name}' asks for ${asked}, so it cannot also be long text.`;
  }
  if (Array.from(input.description ?? '').length > MAX_INPUT_DESCRIPTION_CHARS)
    return `Input '${name}' help text must be at most ${String(MAX_INPUT_DESCRIPTION_CHARS)} characters.`;
  const options = input.options ?? [];
  if (options.length > MAX_INPUT_OPTIONS)
    return `Input '${name}' can offer at most ${String(MAX_INPUT_OPTIONS)} choices.`;
  const seen = new Set<string>();
  for (const option of options) {
    const trimmed = option.trim();
    if (trimmed === '') return `Input '${name}' has a blank choice.`;
    if (Array.from(option).length > MAX_INPUT_OPTION_CHARS)
      return `Input '${name}' choices must be at most ${String(MAX_INPUT_OPTION_CHARS)} characters.`;
    if (seen.has(trimmed)) return `Input '${name}' lists the choice '${trimmed}' twice.`;
    seen.add(trimmed);
  }
  const fallback = (input.default ?? '').trim();
  if (
    fallback !== '' &&
    options.length > 0 &&
    !options.some((o) => o.trim() === fallback)
  )
    return `Input '${name}' defaults to '${fallback}', which is not one of its choices.`;
  return null;
}

/** What people call an input: its label, or its name when it has none. */
export const shownName = (input: Pick<WorkflowInput, 'name' | 'label'>): string =>
  input.label?.trim() || input.name;

/** A value outside an input's choices, as the message a run start shows. */
export function inputChoiceProblem(input: WorkflowInput, value: string): string | null {
  const options = input.options ?? [];
  const trimmed = value.trim();
  if (options.length === 0 || trimmed === '') return null;
  if (options.some((o) => o.trim() === trimmed)) return null;
  return `“${shownName(input)}” must be one of: ${options.map((o) => o.trim()).join(', ')}.`;
}

export interface NodeConfig {
  executable?: string;
  args?: string[];
  workingDir?: string;
  /**
   * Command steps only: run `<executable, or bash> <scriptFile> <args…>`.
   * Relative paths resolve against the step's working folder (node
   * `workingDir`, else `defaults.repoDir`); `~/` is the home folder. Not
   * templated. Present-but-blank means "script mode, path still to choose".
   */
  scriptFile?: string;
  message?: string;
  agentProfileId?: string;
  agentRole?: string;
  prompt?: string;
  inputRefs?: string[];
  sessionGroup?: string;
  sessionMaxTurns?: number;
  contextRefs?: string[];
  contextMaxChars?: number;
  /** Advisory per-node tool-call allowance (observed, never enforced). */
  maxToolCalls?: number;
  /** Advisory per-node nested-subagent allowance. */
  maxSubagents?: number;
  /**
   * Claude Code allow rules this Agent node needs, declared by the workflow
   * or template author. Import and run start show which ones the chosen
   * profile does not grant and offer to add them; nothing is granted implicitly.
   */
  requiredTools?: string[];
  timeoutSecs?: number;
  extendOnOutput?: boolean;
  retry?: RetryPolicy;
  maxVisits?: number;
  condition?: ConditionConfig;
  gitOp?: GitOp;
  githubOp?: GitHubOp;
  ticketKey?: string;
  mcpServerId?: string;
  mcpTool?: string;
  mcpArgs?: Record<string, string>;
  /**
   * This step publishes outside the machine (a push, a PR, a comment, a
   * release). Feedback sent during a run is handled before the first such
   * step starts. GitHub `createPr` and `postComment` publish unless this is
   * `false`; any other step only when it is `true`. Mirrors `publishes`.
   */
  publishes?: boolean;
  /**
   * Approval steps only: show the exact texts and places of the steps after it,
   * and send only those (v1.2.0). Mirrors `exact`.
   */
  exact?: boolean;
  /**
   * The person says that this step only reads, so a rehearsal really does it.
   * Mirrors `only_reads`.
   */
  onlyReads?: boolean;
  /**
   * The person says that this step uses nothing outside this computer, so it
   * may run when nothing may leave it (v1.2.0). Mirrors `stays_local`.
   */
  staysLocal?: boolean;
  /**
   * AI steps only: `false` leaves the run's memory out of this step's prompt
   * (v0.5.0). Absent or `true` includes it. Mirrors `include_memory`.
   */
  includeMemory?: boolean;
  /**
   * AI steps only (v0.5.3): the step may ask the person running it
   * questions; the run waits for the answers in Runs. Mirrors `ask_questions`.
   */
  askQuestions?: boolean;
  /** Question rounds one visit may ask, 1–10 (default 3). Needs `askQuestions`. */
  maxQuestionRounds?: number;
  /** "Run a workflow" steps only (v1.1.0): the id of the workflow to run. */
  workflowId?: string;
  /**
   * Values for that workflow's inputs, by input name (`{{…}}` templates). An
   * input left out keeps its default.
   */
  workflowInputs?: Record<string, string>;
  /**
   * The list to go through (a `{{…}}` template): the workflow runs once for
   * each item, with `{{item}}` and `{{itemIndex}}` in its inputs.
   */
  forEach?: string;
  /** Only with `forEach`; absent stops at the first item that fails. */
  onItemFailure?: ItemFailure;
  /** "Web page or service" steps only (v1.2.0). */
  http?: WebRequest;
  /** Instead of `http`: a website that the person showed (v1.2.0). */
  website?: WebsiteUse;
  /** Instead of `http`: a ready action of a business app (v1.2.0). */
  appAction?: AppAction;
  /** "Work on a list" steps only (v1.2.0). */
  data?: DataChange;
  /** "Wait" steps only (v1.2.0): 1 second to 12 hours. */
  waitSecs?: number;
  /** What a **Read or save a file** step does. */
  file?: FileWork;
  /** "Send a message" steps only (v1.2.0): its title. The text is `message`. */
  subject?: string;
  /**
   * Where the message goes: `inbox`, the id of a service, or absent for the
   * Inbox and every service that is on.
   */
  sendTo?: string;
  /**
   * The message becomes a reply draft in an Outlook mailbox. Nothing is sent,
   * so `subject` and `sendTo` do not go with it.
   */
  draft?: ReplyDraft;
  /**
   * What is missing before this step can run (v1.2.0). A run stops here with
   * these words. Mirrors `unfinished`.
   */
  unfinished?: string;
  /**
   * What the person corrected before (v1.2.0): an AI step is told these rules,
   * and its answer is tested against them. Mirrors `checks`.
   */
  checks?: Check[];
  /**
   * AI steps only (v1.2.0): other AIs check the answer. Mirrors
   * `second_opinion`.
   */
  secondOpinion?: SecondOpinion;
  /**
   * This AI step writes in another language than its workflow says (v1.2.0):
   * `automatic`, or the code of a language of the app. Mirrors `language`.
   */
  language?: string;
  /** This AI step does without the rules of its workflow (v1.3.0). */
  skipAiRules?: boolean;
}

export interface WorkflowNode {
  id: string;
  type: NodeKind;
  position: Position;
  config: NodeConfig;
  label?: string;
}

export interface WorkflowEdge {
  id: string;
  source: string;
  target: string;
  label?: string;
}

export interface Workflow {
  schemaVersion: number;
  id: string;
  name: string;
  nodes: WorkflowNode[];
  edges: WorkflowEdge[];
  inputs?: WorkflowInput[];
  defaults?: WorkflowDefaults;
  /** Saved, optional workflow-wide usage controls (v0.1.14). */
  limits?: WorkflowLimits;
}

/** Saved workflow-wide usage controls. Absent preserves ordinary execution. */
export interface WorkflowLimits {
  maxAgentAttempts?: number;
  maxToolCalls?: number;
  maxSubagents?: number;
  spendLimitUsd?: number;
  /** Correction rounds feedback may start in one run (1–5, default 2). */
  maxCorrectionRounds?: number;
  /** What may leave this computer (v1.2.0). Absent: the choice for all. */
  privacy?: Privacy;
}

/** Hard bounds mirror Rust MAX_*_LIMIT. */
export const MAX_ATTEMPTS_LIMIT = 10_000;
export const MAX_TOOL_CALL_LIMIT = 100_000;
export const MAX_SUBAGENT_LIMIT = 1_000;
export const MAX_CORRECTION_ROUNDS = 5;

export function validateLimitValue(
  name: string,
  value: number,
  max: number,
): string | null {
  if (!Number.isInteger(value) || value < 1)
    return `${name} must be a whole number of at least 1.`;
  if (value > max) return `${name} must not exceed ${String(max)}.`;
  return null;
}

export function validateWorkflowLimits(limits: WorkflowLimits): string | null {
  if (limits.maxAgentAttempts !== undefined) {
    const error = validateLimitValue(
      'Agent attempt limit',
      limits.maxAgentAttempts,
      MAX_ATTEMPTS_LIMIT,
    );
    if (error) return error;
  }
  if (limits.maxToolCalls !== undefined) {
    const error = validateLimitValue(
      'The number of tool uses',
      limits.maxToolCalls,
      MAX_TOOL_CALL_LIMIT,
    );
    if (error) return error;
  }
  if (limits.maxSubagents !== undefined) {
    const error = validateLimitValue(
      'The number of helpers',
      limits.maxSubagents,
      MAX_SUBAGENT_LIMIT,
    );
    if (error) return error;
  }
  if (
    limits.spendLimitUsd !== undefined &&
    (!Number.isFinite(limits.spendLimitUsd) || limits.spendLimitUsd <= 0)
  )
    return 'Spend limit must be a positive finite USD amount.';
  if (limits.maxCorrectionRounds !== undefined) {
    const error = validateLimitValue(
      'Correction round limit',
      limits.maxCorrectionRounds,
      MAX_CORRECTION_ROUNDS,
    );
    if (error) return error;
  }
  return null;
}

/** Repository/branch defaults shared by a workflow's Git/GitHub nodes. */
export interface WorkflowDefaults {
  repoDir?: string;
  branch?: string;
  /**
   * The memory runs continue unless the start form picks another (v0.5.0).
   * May use `{{input.…}}` and `{{workflow.name}}`, e.g. `Epic {{input.epic}}`.
   */
  memory?: string;
  /**
   * Each run works in its own Git worktree of the project folder's repository
   * (v1.1.0). Absent means off.
   */
  worktree?: boolean;
  /** That worktree starts from the newest state on the server (v1.3.0). */
  worktreeFresh?: boolean;
  /**
   * The language of what its AI steps write (v1.2.0): `automatic`, or the code
   * of a language of the app. Absent: a question says nothing about it.
   */
  language?: string;
  /**
   * What every AI of this workflow keeps to (v1.3.0, `ai-rules.ts`). It goes
   * before the task of each AI step.
   */
  aiRules?: string;
}

export type ValidationSeverity = 'error' | 'warning';

export interface ValidationIssue {
  code: string;
  message: string;
  severity: ValidationSeverity;
  nodeId?: string;
  /** The connection an issue is about (unknown endpoints, labels, loops). */
  edgeId?: string;
}

export type RunStatus =
  'pending' | 'running' | 'paused' | 'succeeded' | 'failed' | 'cancelled';

export interface StoredWorkflow {
  id: string;
  name: string;
  definition: Workflow;
  createdAt: string;
  updatedAt: string;
}

export interface StoredRun {
  execution?: RunExecution;
  id: string;
  workflowId: string;
  status: RunStatus;
  startedAt: string;
  finishedAt?: string;
  inputs?: Record<string, string>;
  /** Why the text that waits for a yes cannot go out as it is. */
  notReady?: NotReady;
}

export interface StoredNodeResult {
  id: number;
  runId: string;
  nodeId: string;
  status: string;
  exitCode?: number;
  stdout: string;
  stderr: string;
  error?: string;
  startedAt: string;
  finishedAt?: string;
  attempt?: number;
  durationMs?: number;
  structuredJson?: string;
}

export interface CliModel {
  id: string;
  label: string;
  isDefault: boolean;
  resolved?: string;
  defaultEffort?: string;
  efforts?: { value: string; description: string }[];
}

export interface ModelCatalog {
  signedIn: boolean;
  /** Changes with the signed-in account, without naming it. */
  accountTag?: string;
  models: CliModel[];
  codexOptions?: CodexOptions;
}

/** Which of its newer options the installed Codex takes (`codex_options.rs`). */
export interface CodexOptions {
  effort: boolean;
  serviceTier: boolean;
}

export interface ToolStatus {
  catalog?: ModelCatalog;
  id: string;
  displayName: string;
  installed: boolean;
  version?: string;
  path?: string;
}

export function newId(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return `${prefix}-${Date.now().toString(36)}${rand}`;
}

/**
 * Set workflow-level repo/branch defaults. Blank values clear the field; when
 * both are blank the whole `defaults` block is removed (kept absent rather
 * than empty, matching the Rust `skip_serializing_if` contract).
 */
export interface LayoutOptions {
  direction?: 'vertical' | 'horizontal';
  sizes?: Record<string, { width: number; height: number }>;
}
/** Rank strongly connected components; keep loops together and branch lanes stable. */
export function arrangeWorkflowPositions(
  nodes: Pick<WorkflowNode, 'id'>[],
  edges: Pick<WorkflowEdge, 'source' | 'target'>[],
  options: LayoutOptions = {},
): Record<string, Position> {
  const horizontal = options.direction === 'horizontal';
  const ids = new Set(nodes.map((n) => n.id));
  const outgoing = new Map<string, string[]>();
  const reverse = new Map<string, string[]>();
  for (const n of nodes) {
    outgoing.set(n.id, []);
    reverse.set(n.id, []);
  }
  for (const e of edges)
    if (ids.has(e.source) && ids.has(e.target)) {
      outgoing.get(e.source)?.push(e.target);
      reverse.get(e.target)?.push(e.source);
    }
  const visited = new Set<string>();
  const finish: string[] = [];
  const visit = (id: string): void => {
    if (visited.has(id)) return;
    visited.add(id);
    for (const next of outgoing.get(id) ?? []) visit(next);
    finish.push(id);
  };
  for (const n of nodes) visit(n.id);
  const groups: string[][] = [];
  const groupOf = new Map<string, number>();
  const collect = (id: string, index: number): void => {
    if (groupOf.has(id)) return;
    groupOf.set(id, index);
    groups[index]?.push(id);
    for (const prev of reverse.get(id) ?? []) collect(prev, index);
  };
  for (const id of finish.reverse())
    if (!groupOf.has(id)) {
      groups.push([]);
      collect(id, groups.length - 1);
    }
  const order = new Map(nodes.map((n, i) => [n.id, i]));
  for (const group of groups) {
    group.sort((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0));
    if (group.length < 2) continue;
    const members = new Set(group);
    const sequence: string[] = [];
    const seen = new Set<string>();
    const follow = (id: string): void => {
      if (!members.has(id) || seen.has(id)) return;
      seen.add(id);
      sequence.push(id);
      for (const child of outgoing.get(id) ?? []) follow(child);
    };
    // Enter a review cycle through its actual incoming edge before following the loop.
    for (const id of group)
      if ((reverse.get(id) ?? []).some((parent) => !members.has(parent))) follow(id);
    for (const id of group) follow(id);
    group.splice(0, group.length, ...sequence);
  }
  const next = groups.map(() => new Set<number>());
  const prev = groups.map(() => new Set<number>());
  for (const e of edges) {
    const a = groupOf.get(e.source);
    const b = groupOf.get(e.target);
    if (a !== undefined && b !== undefined && a !== b) {
      next[a]?.add(b);
      prev[b]?.add(a);
    }
  }
  const rank = groups.map(() => 0);
  const degree = prev.map((p) => p.size);
  const queue = groups.map((_, i) => i).filter((i) => degree[i] === 0);
  while (queue.length > 0) {
    const current = queue.shift();
    if (current === undefined) break;
    for (const to of next[current] ?? []) {
      rank[to] = Math.max(rank[to] ?? 0, (rank[current] ?? 0) + 1);
      degree[to] = (degree[to] ?? 1) - 1;
      if (degree[to] === 0) queue.push(to);
    }
  }
  const dimension = (id: string): { major: number; cross: number } => {
    const size = options.sizes?.[id];
    const width = Math.max(240, size?.width ?? 240);
    const height = Math.max(100, size?.height ?? 100);
    return horizontal ? { major: width, cross: height } : { major: height, cross: width };
  };
  const bounds = groups.map((group) => ({
    major: group.reduce((sum, id) => sum + dimension(id).major + 80, 0) - 80,
    cross:
      Math.max(0, ...group.map((id) => dimension(id).cross)) +
      (group.length > 1 ? 80 : 0),
  }));
  const crossCenter = new Map<number, number>();
  const positions: Record<string, Position> = {};
  const isolated = groups
    .map((_, i) => i)
    .filter((i) => !prev[i]?.size && !next[i]?.size);
  const isolatedSet = new Set(isolated);
  const layers = Array.from({ length: Math.max(-1, ...rank) + 1 }, (_, r) =>
    groups.map((_, i) => i).filter((i) => rank[i] === r && !isolatedSet.has(i)),
  );
  const average = (neighbors: Set<number> | undefined): number | undefined => {
    const values = [...(neighbors ?? [])].flatMap((id) => {
      const center = crossCenter.get(id);
      return center === undefined ? [] : [center];
    });
    return values.length
      ? values.reduce((sum, n) => sum + n, 0) / values.length
      : undefined;
  };
  const sweep = (layer: number[], backwards: boolean): void => {
    const desired = (g: number): number =>
      average(backwards ? next[g] : prev[g]) ?? crossCenter.get(g) ?? 0;
    layer.sort(
      (a, b) =>
        desired(a) - desired(b) ||
        (order.get(groups[a]?.[0] ?? '') ?? 0) - (order.get(groups[b]?.[0] ?? '') ?? 0),
    );
    let cursor = -Infinity;
    const centers = new Map<number, number>();
    for (const g of layer) {
      const half = (bounds[g]?.cross ?? 0) / 2;
      const center = Math.max(desired(g), cursor + half);
      centers.set(g, center);
      cursor = center + half + 100;
    }
    // Packing pushes a fork's children apart; shift the layer so their mean stays
    // on the parents' center line instead of drifting a lane at every branch.
    const offset = layer.length
      ? layer.reduce((sum, g) => sum + (centers.get(g) ?? 0) - desired(g), 0) /
        layer.length
      : 0;
    for (const g of layer) crossCenter.set(g, (centers.get(g) ?? 0) - offset);
  };
  for (const layer of layers) sweep(layer, false);
  // A backward pass centers forks on their children and keeps joins near both
  // incoming branches. Alternating sweeps also reduce crossed parallel paths.
  for (let pass = 0; pass < 4; pass++) {
    for (const layer of [...layers].reverse()) sweep(layer, true);
    for (const layer of layers) sweep(layer, false);
  }
  const minimumCross = Math.min(
    0,
    ...layers.flatMap((layer) =>
      layer.map((g) => (crossCenter.get(g) ?? 0) - (bounds[g]?.cross ?? 0) / 2),
    ),
  );
  let majorCursor = 60;
  for (const layer of layers) {
    let layerMajor = 0;
    for (const g of layer) {
      const bound = bounds[g];
      if (!bound) continue;
      const center = (crossCenter.get(g) ?? 0) - minimumCross + 80;
      let cursor = majorCursor;
      for (const id of groups[g] ?? []) {
        const cross = center - dimension(id).cross / 2;
        positions[id] = horizontal ? { x: cursor, y: cross } : { x: cross, y: cursor };
        cursor += dimension(id).major + 80;
      }
      layerMajor = Math.max(layerMajor, bound.major);
    }
    // Below each other the names of the connections need less room.
    majorCursor += layerMajor + (horizontal ? 100 : 60);
  }
  // Only islands wrap into a compact grid; connected branches share their rank.
  // Keep them beyond the connected graph so large measured boxes cannot overlap.
  const islandMajor = Math.max(0, ...isolated.map((g) => bounds[g]?.major ?? 0)) + 100;
  let islandCross = 80;
  for (const [index, g] of isolated.entries()) {
    if (index % 5 === 0) islandCross = 80;
    const center = islandCross + (bounds[g]?.cross ?? 0) / 2;
    let cursor =
      (layers.some((layer) => layer.length) ? majorCursor : 60) +
      Math.floor(index / 5) * islandMajor;
    for (const id of groups[g] ?? []) {
      const cross = center - dimension(id).cross / 2;
      positions[id] = horizontal ? { x: cursor, y: cross } : { x: cross, y: cursor };
      cursor += dimension(id).major + 80;
    }
    islandCross += (bounds[g]?.cross ?? 0) + 100;
  }
  return positions;
}

export function setWorkflowDefaults(
  workflow: Workflow,
  repoDir: string,
  branch: string,
): Workflow {
  const repo = repoDir.trim();
  const br = branch.trim();
  return withDefaults(workflow, {
    ...(repo === '' ? {} : { repoDir: repo }),
    ...(br === '' ? {} : { branch: br }),
    ...(workflow.defaults?.memory === undefined
      ? {}
      : { memory: workflow.defaults.memory }),
    ...(workflow.defaults?.worktree === true ? { worktree: true } : {}),
    ...(workflow.defaults?.worktreeFresh === true ? { worktreeFresh: true } : {}),
    ...(workflow.defaults?.language === undefined
      ? {}
      : { language: workflow.defaults.language }),
    ...(workflow.defaults?.aiRules === undefined
      ? {}
      : { aiRules: workflow.defaults.aiRules }),
  });
}

/**
 * Turn a separate Git worktree for each run on or off, and whether it starts
 * from the newest state on the server. Without the first there is no second.
 */
export function setWorkflowWorktree(
  workflow: Workflow,
  worktree: boolean,
  fresh = false,
): Workflow {
  const { worktree: _previous, worktreeFresh: _fresh, ...rest } = workflow.defaults ?? {};
  void _previous;
  void _fresh;
  return withDefaults(workflow, {
    ...rest,
    ...(worktree ? { worktree } : {}),
    ...(worktree && fresh ? { worktreeFresh: true } : {}),
  });
}

/** Set (or clear, when blank) the memory a workflow's runs continue. */
export function setWorkflowMemory(workflow: Workflow, memory: string): Workflow {
  const { memory: _previous, ...rest } = workflow.defaults ?? {};
  void _previous;
  const trimmed = memory.trim();
  return withDefaults(workflow, {
    ...rest,
    ...(trimmed === '' ? {} : { memory: trimmed }),
  });
}

/** Set (or clear, when blank) the rules that every AI step gets. */
export function setWorkflowAiRules(workflow: Workflow, aiRules: string): Workflow {
  const rest = withoutAiRules(workflow.defaults);
  return withDefaults(workflow, {
    ...rest,
    ...(aiRules.trim() === '' ? {} : { aiRules }),
  });
}

function withDefaults(workflow: Workflow, defaults: WorkflowDefaults): Workflow {
  if (Object.keys(defaults).length === 0) {
    const next: Workflow = { ...workflow };
    delete next.defaults;
    return next;
  }
  return { ...workflow, defaults };
}

/**
 * Parse workflow JSON (for the JSON editor / imports). Validates shape and
 * schema version; semantic validation stays with validateWorkflowLocal and
 * the backend.
 */
export function parseWorkflowJson(text: string): Workflow {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch {
    throw new Error('Not valid JSON.');
  }
  if (typeof parsed !== 'object' || parsed === null) {
    throw new Error('Workflow JSON must be an object.');
  }
  const wf = parsed as Record<string, unknown>;
  const schemaVersion = wf['schemaVersion'];
  if (typeof schemaVersion !== 'number') {
    throw new Error('Workflow JSON needs a numeric schemaVersion.');
  }
  if (schemaVersion > CURRENT_SCHEMA_VERSION) {
    throw new Error(
      `Unsupported schema version ${String(schemaVersion)} (this app reads up to ${String(CURRENT_SCHEMA_VERSION)}).`,
    );
  }
  if (!Array.isArray(wf['nodes']) || !Array.isArray(wf['edges'])) {
    throw new Error('Workflow JSON needs nodes[] and edges[] arrays.');
  }
  if (typeof wf['id'] !== 'string' || typeof wf['name'] !== 'string') {
    throw new Error('Workflow JSON needs string id and name.');
  }
  const unknown = unknownStepType(wf['nodes']);
  if (unknown !== null) throw new Error(unknown);
  plainStepShapes(wf['nodes']);
  return parsed as Workflow;
}

/** Every step type; a workflow with another one is refused, never cut down. */
export const NODE_KINDS: readonly string[] = [
  'start',
  'command',
  'approval',
  'agent',
  'condition',
  'git',
  'github',
  'gitHub',
  'ticket',
  'mcp',
  'workflow',
  'http',
  'data',
  'wait',
  'message',
  'file',
  'end',
];

/**
 * A message for the first step whose type this version does not have. Mirrors
 * Rust `unknown_step_type`.
 */
export function unknownStepType(nodes: readonly unknown[]): string | null {
  for (const node of nodes) {
    const kind = (node as { type?: unknown } | null)?.type;
    if (typeof kind === 'string' && !NODE_KINDS.includes(kind))
      return `This workflow has a step of a type this version of Orchevia does not know ('${kind}'). Update Orchevia to use it.`;
  }
  return null;
}

/** JSON to compare two values with. The order of their keys does not count. */
export function comparisonJson(value: unknown): string | undefined {
  return JSON.stringify(value, (_key, item: unknown) => {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) return item;
    const record = item as Record<string, unknown>;
    return Object.fromEntries(
      Object.keys(record)
        .sort()
        .map((key) => [key, record[key]]),
    );
  });
}

/** The same settings, whatever the order of their keys. */
export function sameContent(a: unknown, b: unknown): boolean {
  return a === b || comparisonJson(a) === comparisonJson(b);
}

/** "Name (copy)", within the length a shared workflow name may have. */
export function copyName(name: string): string {
  return (
    name
      .slice(0, 73)
      .replace(/[\uD800-\uDBFF]$/u, '')
      .trimEnd() + ' (copy)'
  );
}

export function createEmptyWorkflow(name: string): Workflow {
  const startId = newId('node');
  const endId = newId('node');
  return {
    schemaVersion: CURRENT_SCHEMA_VERSION,
    id: newId('wf'),
    name,
    defaults: { language: AUTOMATIC },
    nodes: [
      {
        id: startId,
        type: 'start',
        position: { x: 80, y: 80 },
        config: {},
        label: shown('Start'),
      },
      {
        id: endId,
        type: 'end',
        position: { x: 80, y: 320 },
        config: {},
        label: shown('End'),
      },
    ],
    edges: [{ id: newId('edge'), source: startId, target: endId }],
  };
}

/** The workflow that Orchevia itself puts on a new computer (`sample_workflow`). */
export const SAMPLE_ID = 'wf-sample';

/** The sample vertical-slice workflow: Start → Inspect Environment → Run Command → End. */
export function createSampleWorkflow(): Workflow {
  const ids = {
    start: newId('node'),
    env: newId('node'),
    cmd: newId('node'),
    end: newId('node'),
  };
  return {
    schemaVersion: CURRENT_SCHEMA_VERSION,
    id: SAMPLE_ID,
    name: 'Sample: Environment Check',
    nodes: [
      {
        id: ids.start,
        type: 'start',
        position: { x: 80, y: 60 },
        config: {},
        label: 'Start',
      },
      {
        id: ids.env,
        type: 'command',
        position: { x: 80, y: 180 },
        config: { executable: 'uname', args: ['-a'] },
        label: 'Inspect Environment',
      },
      {
        id: ids.cmd,
        type: 'command',
        position: { x: 80, y: 300 },
        config: { executable: 'echo', args: ['Hello from Orchevia'] },
        label: 'Run Command',
      },
      { id: ids.end, type: 'end', position: { x: 80, y: 420 }, config: {}, label: 'End' },
    ],
    edges: [
      { id: newId('edge'), source: ids.start, target: ids.env },
      { id: newId('edge'), source: ids.env, target: ids.cmd },
      { id: newId('edge'), source: ids.cmd, target: ids.end },
    ],
  };
}

/** Deterministic execution order: walk from Start following first edges. */
export function planExecutionOrder(wf: Workflow): string[] {
  const start = wf.nodes.find((n) => n.type === 'start');
  if (start === undefined) throw new Error('Workflow has no Start node.');
  const order: string[] = [];
  const visited = new Set<string>();
  let current: string | undefined = start.id;
  while (current !== undefined) {
    if (visited.has(current))
      throw new Error(`The steps go in a circle at '${current}'.`);
    visited.add(current);
    order.push(current);
    const node = wf.nodes.find((n) => n.id === current);
    if (node?.type === 'end') break;
    current = wf.edges.find((e) => e.source === current)?.target;
  }
  return order;
}

/** The step an issue belongs to, by its label (or id); null for workflow-wide issues. */
export function issueNodeLabel(wf: Workflow, issue: ValidationIssue): string | null {
  if (issue.nodeId === undefined) return null;
  const node = wf.nodes.find((n) => n.id === issue.nodeId);
  if (node === undefined) return null;
  return node.label?.trim() || node.id;
}

/** An issue in a list or an error, with the step it is about. Mirror of Rust `issue_line`. */
export function issueLine(wf: Workflow, issue: ValidationIssue): string {
  const label = issueNodeLabel(wf, issue);
  return label === null || issue.message.includes(`'${label}'`)
    ? issue.message
    : `${label}: ${issue.message}`;
}

/** Steps that cannot publish anything. */
const ROUTING_KINDS = new Set<NodeKind>([
  'start',
  'end',
  'condition',
  'approval',
  'data',
  'wait',
  'file',
]);

/** Whether a step publishes outside the machine. Mirrors `publishes` in the core. */
export function isPublicationStep(node: WorkflowNode): boolean {
  const explicit = node.config.publishes;
  if (explicit !== undefined) return explicit && !ROUTING_KINDS.has(node.type);
  // Another workflow can publish anything, so feedback is handled first.
  if (node.type === 'workflow' || node.type === 'message') return true;
  if (node.type === 'http') {
    const { http, appAction } = node.config;
    return (
      (http?.method ?? 'get') !== 'get' ||
      (appAction !== undefined && appActionChanges(appAction))
    );
  }
  return node.type === 'github' && changesGitHub(node.config.githubOp?.op);
}

const PUBLISHING = [
  'git push',
  'gh pr create',
  'gh pr comment',
  'gh pr merge',
  'gh pr review',
  'gh release create',
  'gh issue comment',
  'glab mr create',
  'npm publish',
  'pnpm publish',
  'yarn publish',
  'cargo publish',
  'twine upload',
  'docker push',
  // Releases, store uploads and deploys (v0.4.0).
  'gh workflow run',
  'gh release upload',
  'fastlane deliver',
  'fastlane supply',
  'fastlane pilot',
  'fastlane upload_to_play_store',
  'fastlane upload_to_app_store',
  'fastlane upload_to_testflight',
  'eas submit',
  'eas-cli submit',
  'firebase deploy',
  'netlify deploy',
  'vercel deploy',
  // `vercel` with no command deploys; `--prod` makes it production.
  'vercel --prod',
];
const WITH_VALUE = ['-c', '-r', '--repo', '--git-dir', '--work-tree'];
/** How far ahead a phrase's option may come (mirrors Rust `OPTION_REACH`). */
const OPTION_REACH = 6;

/**
 * The program that a path or a name means: `git` for `/usr/bin/git` and for
 * `C:\Program Files\Git\cmd\git.exe`. Mirrors `program_name`.
 */
export function programName(exe: string): string {
  const name = exe.trim().split(/[/\\]/).at(-1) ?? '';
  return name.toLowerCase().replace(/\.(?:exe|cmd|bat|com)$/, '');
}

/**
 * Commands that plainly publish, read from the program and its arguments as
 * written (including `env … git push` and `bash -c "… git push"`), with
 * options allowed between the words. Mirrors `command_publishes`.
 */
export function commandPublishes(executable: string, args: string[]): boolean {
  const words = [executable, ...args]
    .join(' ')
    .toLowerCase()
    .split(/[\s;&|()"']+/)
    .filter((word) => word !== '')
    .map(programName);
  const phraseAt = (start: number, parts: string[]): boolean => {
    let at = start;
    for (const [index, part] of parts.entries()) {
      // A phrase's option (`vercel --prod`) may come a few words later, past
      // other options and their values (`vercel --yes --token t --prod`).
      if (index > 0 && part.startsWith('-')) {
        const found = words
          .slice(at, at + OPTION_REACH)
          .findIndex((word) => word === part);
        if (found === -1) return false;
        at += found;
      }
      // Options are skipped between words, unless the phrase names one.
      if (index > 0 && !part.startsWith('-'))
        while (words[at]?.startsWith('-') === true)
          at += WITH_VALUE.includes(words[at] ?? '') ? 2 : 1;
      if (words[at] !== part) return false;
      at += 1;
    }
    return true;
  };
  return PUBLISHING.some((phrase) => {
    const parts = phrase.split(' ');
    return words.some((_, start) => phraseAt(start, parts));
  });
}

/**
 * Every code `validateWorkflowLocal` can report — the same list as Rust
 * `VALIDATION_CODES`. The shared fixture `src/test/validation-parity.json`
 * holds cases both validators must answer identically.
 */
export const VALIDATION_CODES = [
  'schema-too-new',
  'name-required',
  'single-start',
  'end-required',
  'edge-unknown-source',
  'edge-unknown-target',
  'edge-self-loop',
  'command-executable-required',
  'command-executable-suspicious',
  'command-timeout-invalid',
  'command-script-required',
  'command-script-templated',
  'command-script-dir-required',
  'command-script-misplaced',
  'command-shell-run-data',
  'publish-unmarked',
  'publish-misplaced',
  'agent-session-group-invalid',
  'agent-session-variable-invalid',
  'agent-session-turns-invalid',
  'agent-question-rounds-invalid',
  'agent-context-limit-invalid',
  'agent-context-ref-invalid',
  'agent-profile-required',
  'agent-role-unknown',
  'agent-prompt-required',
  'agent-timeout-invalid',
  'agent-input-unknown',
  'agent-tool-allowance-invalid',
  'agent-subagent-allowance-invalid',
  'agent-required-tools-invalid',
  'agent-allowance-misplaced',
  'agent-required-tools-misplaced',
  'prompt-unknown-variable',
  'approval-unknown-variable',
  'condition-required',
  'condition-unknown-ref',
  'condition-verdict-invalid',
  'condition-value-required',
  'condition-branches-required',
  'git-op-required',
  'motif-invalid',
  'git-dir-required',
  'git-branch-required',
  'git-branch-invalid',
  'git-paths-required',
  'git-message-required',
  'git-path-required',
  'git-worktree-managed',
  'worktree-fresh-alone',
  'github-op-required',
  'github-title-required',
  'github-branches-required',
  'github-body-required',
  'github-reviewers-required',
  'github-answers-required',
  'github-workflow-required',
  'github-artifacts-dir-invalid',
  'ticket-key-required',
  'ticket-server-required',
  'mcp-server-required',
  'mcp-tool-required',
  'nested-workflow-required',
  'nested-workflow-loop',
  'nested-list-required',
  'nested-variable-unknown',
  'nested-settings-misplaced',
  'http-invalid',
  'http-key-in-header',
  'app-connection-missing',
  'data-invalid',
  'file-invalid',
  'wait-time-invalid',
  'message-text-required',
  'draft-invalid',
  'step-variable-unknown',
  'step-settings-misplaced',
  'step-unfinished',
  'step-unfinished-invalid',
  'step-checks-invalid',
  'step-second-opinion-invalid',
  'answer-language-invalid',
  'answer-language-misplaced',
  'ai-rules-invalid',
  'retry-unbounded',
  'retry-delay-invalid',
  'loop-limit-invalid',
  'input-name-invalid',
  'input-duplicate',
  'input-settings-invalid',
  'memory-name-invalid',
  'workflow-limits-invalid',
  'edge-label-unknown',
  'edge-label-misplaced',
  'cycle-needs-condition',
  'cycle-unbounded',
  'cycle-into-end',
  'unreachable-node',
  'dead-end-node',
] as const;

export type ValidationCode = (typeof VALIDATION_CODES)[number];

/**
 * Error codes that mean "this machine still needs configuring" rather than a
 * broken graph (mirrors Rust `SETUP_ISSUE_CODES`): templates and drafts carry
 * them into the editor as setup items instead of being refused.
 */
export const SETUP_ISSUE_CODES: readonly string[] = [
  'git-dir-required',
  'command-script-dir-required',
  'ticket-server-required',
  'mcp-server-required',
  'nested-workflow-required',
];

/**
 * Whether a script path names its own root (`/…`, `~/…` or `C:\…`) instead of
 * resolving against the step's working folder. Mirrors Rust
 * `script_path_is_rooted`, also for a workflow from another system.
 */
export function scriptPathIsRooted(path: string): boolean {
  return /^(?:\/|~\/|\\\\|[A-Za-z]:[/\\])/.test(path.trim());
}

/**
 * Whether Windows reads this script path from the drive or the folder that
 * Orchevia is in (`/opt/x.sh`, `\x.ps1`, `C:x.ps1`). The engine refuses such a
 * path there.
 */
export function scriptPathNeedsDrive(path: string): boolean {
  return /^(?:[/\\](?![/\\])|[A-Za-z]:(?![/\\]))/.test(path.trim());
}

/** The folder a Command step runs in: its own folder, else the workflow default. */
export function commandWorkingFolder(
  config: Pick<NodeConfig, 'workingDir'>,
  defaults?: WorkflowDefaults,
): string | undefined {
  const own = (config.workingDir ?? '').trim();
  if (own !== '') return own;
  const fallback = (defaults?.repoDir ?? '').trim();
  return fallback === '' ? undefined : fallback;
}

/**
 * A script path as the engine resolves it: relative paths join the working
 * folder when one is known; rooted paths (and `~/…`, expanded by the engine)
 * stay as written.
 */
export function resolveScriptPath(path: string, workingFolder?: string): string {
  const script = path.trim();
  const folder = (workingFolder ?? '').trim().replace(/[/\\]+$/, '');
  if (script === '' || folder === '' || scriptPathIsRooted(script)) return script;
  return joinPath(folder, script);
}

/**
 * A script picked with the system file picker, relative to the working folder
 * when it lies inside it (so the workflow stays portable), else absolute.
 */
export function scriptPathFromPicked(picked: string, workingFolder?: string): string {
  const folder = (workingFolder ?? '').trim().replace(/[/\\]+$/, '');
  for (const separator of ['/', '\\']) {
    const prefix = folder + separator;
    if (folder !== '' && picked.startsWith(prefix) && picked.length > prefix.length)
      return picked.slice(prefix.length);
  }
  return picked;
}

/**
 * A picked file or folder for `git add`, which reads `*`, `[` or a `:` in front
 * as a pattern: such a name is marked, so that Git takes this file and no other.
 */
export function gitPathFromPicked(picked: string, workingFolder?: string): string {
  const path = scriptPathFromPicked(picked, workingFolder);
  // In a Windows path a backslash is no sign of a pattern.
  const isWindows = /^([A-Za-z]:[\\/]|\\\\)/.test(picked);
  const isPattern = path.startsWith(':') || (isWindows ? /[*?[]/ : /[*?[\\]/).test(path);
  return isPattern ? `:(literal)${path}` : path;
}

/** A Windows batch file, by its name (mirrors Rust `is_batch_file`). */
function isBatchFile(path: string): boolean {
  return /\.(cmd|bat)$/i.test(path.trim());
}

/**
 * The program and arguments that run a script file, so that the arguments reach
 * it as they are (mirrors Rust `script_invocation`): PowerShell needs `-File`,
 * and a batch file starts without `cmd`.
 */
function scriptArgv(interpreter: string, script: string, args: string[]): string[] {
  const program = programName(interpreter);
  if (program === 'cmd' && isBatchFile(script)) return [script, ...args];
  const file = POWERSHELL.includes(program) ? ['-File'] : [];
  return [interpreter, ...file, script, ...args];
}

const POWERSHELL = ['powershell', 'pwsh'];

/**
 * The program and arguments a Command step runs (mirrors the engine):
 * `executable args…`, or with a script file `<executable, or bash> <script>
 * args…`. Pass the working folder to show a relative script resolved.
 */
export function commandArgv(config: NodeConfig, workingFolder?: string): string[] {
  const args = config.args ?? [];
  if (config.scriptFile === undefined) return [config.executable ?? '', ...args];
  const interpreter = (config.executable ?? '').trim() || 'bash';
  return scriptArgv(
    interpreter,
    resolveScriptPath(config.scriptFile, workingFolder),
    args,
  );
}

/** Programs whose first argument is the file they run. Tools that take a
 * subcommand first (`deno run`, `bun run`) are left out on purpose. */
const INTERPRETERS = [
  'bash',
  'sh',
  'zsh',
  'dash',
  'fish',
  'python',
  'python3',
  'node',
  'ruby',
  'perl',
  'php',
  'pwsh',
  'powershell',
];

/**
 * Switch a Command step to "Script file" without dropping anything: an
 * interpreter running a file (`bash scripts/ci.sh --fast`) keeps running that
 * file; anything else keeps its executable ("Run with") and arguments and
 * waits for a script path.
 */
export function toScriptMode(config: NodeConfig): NodeConfig {
  if (config.scriptFile !== undefined) return config;
  const exe = (config.executable ?? '').trim();
  const args = config.args ?? [];
  const file = POWERSHELL.includes(programName(exe)) && /^-file$/i.test(args[0] ?? '');
  const [first, ...rest] = file ? args.slice(1) : args;
  const interpreter = exe === '' || INTERPRETERS.includes(programName(exe));
  // Only something that looks like a file (`ci.sh`, `scripts/ci`) becomes
  // the script; a bare word may be a subcommand.
  const fileLike = first !== undefined && /[/\\]|\.[A-Za-z0-9]+$/.test(first.trim());
  if (
    interpreter &&
    first !== undefined &&
    fileLike &&
    !first.startsWith('-') &&
    !first.includes('{{')
  )
    return { ...config, scriptFile: first.trim(), args: rest };
  return { ...config, scriptFile: '' };
}

/**
 * Why a script step cannot become a plain command without changing what it
 * runs, or `null`. Command arguments reach the program as they are, with no
 * shell to expand `~`, so `bash ~/bin/check.sh` would look for a folder
 * literally named `~`. A batch file becomes the program itself, and the name of a
 * program without its folder is looked for in the `PATH`.
 */
export function commandModeBlocker(config: NodeConfig): string | null {
  const script = (config.scriptFile ?? '').trim();
  if (script.startsWith('~/'))
    return 'A script under ~/ cannot become a plain command: command arguments are not expanded like a shell would. Change the path to a full path first.';
  if (
    programName(config.executable ?? '') === 'cmd' &&
    isBatchFile(script) &&
    !scriptPathIsRooted(script)
  )
    return 'A batch file cannot become a plain command by its name alone: another program with that name could run. Change the path to a full path first.';
  return null;
}

/**
 * Switch a Command step back to "Command": the script becomes the
 * interpreter's first argument, so the step still runs the same file.
 * Callers check [`commandModeBlocker`] first.
 */
export function toCommandMode(config: NodeConfig): NodeConfig {
  if (config.scriptFile === undefined) return config;
  const { scriptFile, ...rest } = config;
  const script = scriptFile.trim();
  if (script === '') return rest;
  const [executable = '', ...args] = scriptArgv(
    (config.executable ?? '').trim() || 'bash',
    // `bash -check.sh` would read the name as options; `./-check.sh` is the
    // same file, found from the step's working folder.
    script.startsWith('-') ? `./${script}` : script,
    config.args ?? [],
  );
  return { ...rest, executable, args };
}

/** Routing meaning of an edge label; unknown labels route like success. */
export type EdgeKind = 'success' | 'failure' | 'true' | 'false' | 'unknown';

/** Classify an edge label (trimmed, ASCII case-insensitive). Mirrors Rust `classify_edge_label`. */
/** Mirrors `CONDITION_NEEDS_VALUE` in the core. */
const CONDITION_NEEDS_VALUE =
  'Write the word to look for. Without one, this always goes the same way.';

export function classifyEdgeLabel(label?: string): EdgeKind {
  const value = (label ?? '').trim().replace(/[A-Z]/g, (c) => c.toLowerCase());
  if (['', 'success', 'ok', 'on success', 'default'].includes(value)) return 'success';
  if (['failure', 'fail', 'error', 'on failure', 'on error'].includes(value))
    return 'failure';
  if (['true', 'yes', 'on true'].includes(value)) return 'true';
  if (['false', 'no', 'on false'].includes(value)) return 'false';
  return 'unknown';
}

/**
 * Loop-back edges: edges whose target is still on the depth-first path from
 * Start. Mirrors Rust `find_loop_edges` step for step (same visiting order).
 */
export function findLoopEdges(wf: Workflow): Set<string> {
  const loops = new Set<string>();
  const start = wf.nodes.find((n) => n.type === 'start');
  if (start === undefined) return loops;
  const outgoing = new Map<string, WorkflowEdge[]>();
  for (const edge of wf.edges) {
    const list = outgoing.get(edge.source) ?? [];
    list.push(edge);
    outgoing.set(edge.source, list);
  }
  const visited = new Set<string>();
  const onStack = new Set<string>([start.id]);
  const stack: [string, number][] = [[start.id, 0]];
  for (let top = stack.pop(); top !== undefined; top = stack.pop()) {
    const [nodeId, index] = top;
    const edge = outgoing.get(nodeId)?.[index];
    if (edge === undefined) {
      onStack.delete(nodeId);
      continue;
    }
    stack.push([nodeId, index + 1]);
    if (onStack.has(edge.target)) {
      loops.add(edge.id);
    } else if (!visited.has(edge.target)) {
      visited.add(edge.target);
      onStack.add(edge.target);
      stack.push([edge.target, 0]);
    }
  }
  return loops;
}

/** The steps as a person sees them and as the plan numbers them: the start and
 * the end do nothing themselves. */
export const realSteps = ({ nodes }: Pick<Workflow, 'nodes'>): WorkflowNode[] =>
  nodes.filter(({ type }) => type !== 'start' && type !== 'end');
export const stepCount = (workflow: Pick<Workflow, 'nodes'>): number =>
  realSteps(workflow).length;

/** This step and every step behind it. */
export function reachableFrom(wf: Workflow, from: string): Set<string> {
  const seen = new Set<string>();
  const pending = [from];
  for (let current = pending.pop(); current !== undefined; current = pending.pop()) {
    if (seen.has(current)) continue;
    seen.add(current);
    for (const edge of wf.edges) if (edge.source === current) pending.push(edge.target);
  }
  return seen;
}

/** Valid input (and developer node key) name. Mirrors Rust `is_valid_input_name`. */
export function isValidInputName(name: string): boolean {
  return /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/.test(name);
}

/** Why a branch name is unusable, or null. Mirrors Rust `git::validate_branch_name`. */
export function branchNameProblem(name: string): string | null {
  const trimmed = name.trim();
  if (trimmed === '') return 'Branch name must not be empty.';
  // Rust counts UTF-8 bytes, not characters.
  if (new TextEncoder().encode(trimmed).length > 200) return 'Branch name is too long.';
  for (const bad of [' ', '~', '^', ':', '?', '*', '[', '\\', "'", '"', '\n']) {
    if (trimmed.includes(bad)) return `Branch name contains invalid character '${bad}'.`;
  }
  if (trimmed.startsWith('-') || trimmed.includes('..') || trimmed.endsWith('/'))
    return 'Branch name is not a valid git ref.';
  return null;
}

const KIND_NAMES: Record<NodeKind, string> = {
  start: 'Start',
  command: 'Command',
  approval: 'Approval',
  agent: 'Agent',
  condition: 'Condition',
  git: 'Git',
  github: 'GitHub',
  ticket: 'Ticket',
  mcp: 'Mcp',
  workflow: 'Workflow',
  http: 'Http',
  data: 'Data',
  wait: 'Wait',
  message: 'Message',
  file: 'File',
  end: 'End',
};

function nodeLabel(node: WorkflowNode): string {
  const label = node.label ?? '';
  return label.trim() === '' ? `${KIND_NAMES[node.type]} (${node.id})` : label;
}

export const TICKET_FIELDS: readonly string[] = [
  'key',
  'title',
  'description',
  'acceptanceCriteria',
  'status',
  'url',
];
const NODE_FIELDS = ['output', 'status', 'exitCode', 'severity', 'visits'];
/** What a step that checks facts gives besides PASS or FAIL. */
export const CHECK_FIELDS: readonly string[] = ['report', 'claims'];

/** Whether a step compares a text with its sources. */
export const checksFacts = (node: Pick<WorkflowNode, 'type' | 'config'>): boolean =>
  node.type === 'data' && factCheckOf(node.config.data) !== undefined;

/**
 * Check a `dotted.path` variable against workflow inputs, node ids and the
 * `workflow.*`/`ticket.*` namespaces. Mirrors Rust `check_variable_ref`.
 */
function variableRefProblem(
  wf: Workflow,
  name: string,
  nodeIds: ReadonlySet<string>,
): string | null {
  if (['run.id', 'run.date', 'run.time', 'run.weekday'].includes(name)) return null;
  const [head = '', second, third] = name.split('.');
  switch (head) {
    case 'workflow':
      return second === 'name' || second === 'id'
        ? null
        : `'${name}': workflow has no field '${second ?? ''}'.`;
    case 'input':
      if (second === undefined) return `'${name}': expected input.<name>.`;
      return (wf.inputs ?? []).some((i) => i.name === second)
        ? null
        : `'${name}': no workflow input '${second}'.`;
    case 'ticket':
      if (second === undefined) return `'${name}': expected ticket.<field>.`;
      return TICKET_FIELDS.includes(second)
        ? null
        : `'${name}': ticket has no field '${second}'.`;
    case 'node':
      if (second === undefined) return `'${name}': expected node.<id>[.field].`;
      if (!nodeIds.has(second)) return `'${name}': there is no step '${second}'.`;
      return third === undefined ||
        NODE_FIELDS.includes(third) ||
        wf.nodes.some(
          (node) =>
            node.id === second &&
            (valuesOf(node).includes(third) || givesAppValue(node, third)),
        ) ||
        (CHECK_FIELDS.includes(third) &&
          wf.nodes.some((node) => node.id === second && checksFacts(node)))
        ? null
        : `'${name}': a step gives no '${third}'.`;
    default:
      // Bare single-segment names are legacy shorthand for node outputs.
      if (!name.includes('.'))
        return nodeIds.has(head)
          ? null
          : `'${name}' is not a result, an answer or a value of this workflow.`;
      return `'${name}': must start with workflow., input., or node..`;
  }
}

/**
 * A step that runs another workflow, as far as this workflow alone can tell.
 * Mirrors Rust `validate_workflow_step`; `checkNested` looks at the others.
 */
function workflowStepIssues(
  wf: Workflow,
  node: WorkflowNode,
  nodeIds: ReadonlySet<string>,
): [ValidationCode, string][] {
  const { config } = node;
  const issues: [ValidationCode, string][] = [];
  const target = (config.workflowId ?? '').trim();
  if (target === '')
    issues.push(['nested-workflow-required', 'Choose the workflow this step runs.']);
  else if (target === wf.id)
    issues.push(['nested-workflow-loop', 'A workflow cannot run itself.']);
  if (config.forEach !== undefined) {
    if (config.forEach.trim() === '')
      issues.push(['nested-list-required', 'Choose the list this step goes through.']);
    for (const name of referencedVariables(config.forEach)) {
      const problem = variableRefProblem(wf, name, nodeIds);
      if (problem !== null)
        issues.push([
          'nested-variable-unknown',
          `The list uses an unknown variable: ${problem}`,
        ]);
    }
  }
  for (const [input, template] of Object.entries(config.workflowInputs ?? {}))
    for (const name of referencedVariables(template)) {
      if (config.forEach !== undefined && (name === 'item' || name === 'itemIndex'))
        continue;
      const problem = variableRefProblem(wf, name, nodeIds);
      if (problem !== null)
        issues.push([
          'nested-variable-unknown',
          `The value for '${input}' uses an unknown variable: ${problem}`,
        ]);
    }
  return issues;
}

/**
 * Web page or service, Work on a list, Wait and Send a message.
 * Mirrors Rust `validate_plain_step`.
 */
function plainStepIssues(
  wf: Workflow,
  node: WorkflowNode,
  nodeIds: ReadonlySet<string>,
): [ValidationCode, string, 'warning'?][] {
  const { config } = node;
  const issues: [ValidationCode, string, 'warning'?][] = [];
  let names: string[] = [];
  if (node.type === 'http' && config.appAction !== undefined) {
    if ((config.http ?? config.website) !== undefined)
      issues.push([
        'http-invalid',
        'This step works with an app, so it cannot have an address or a website too.',
      ]);
    for (const [hint, message] of appActionProblems(config.appAction))
      issues.push(
        hint ? ['app-connection-missing', message, 'warning'] : ['http-invalid', message],
      );
    names = appActionReferences(config.appAction);
  } else if (node.type === 'http' && config.website !== undefined) {
    for (const message of websiteStepProblems(config.website, config.http !== undefined))
      issues.push(['http-invalid', message]);
  } else if (node.type === 'http') {
    const request = config.http ?? { url: '' };
    for (const [warning, message] of webRequestProblems(request))
      issues.push(
        warning ? ['http-key-in-header', message, 'warning'] : ['http-invalid', message],
      );
    names = webRequestReferences(request);
  } else if (node.type === 'data') {
    const change = config.data ?? { source: '', changes: [] };
    if (change.source.trim() === '')
      issues.push(['data-invalid', 'Choose the data this step changes.']);
    for (const message of dataChangeProblems(change))
      issues.push(['data-invalid', message]);
    names = dataChangeReferences(change);
  } else if (node.type === 'file') {
    const work = config.file ?? { action: 'read', path: '' };
    for (const message of fileProblems(work)) issues.push(['file-invalid', message]);
    names = fileReferences(work);
  } else if (node.type === 'wait') {
    const secs = config.waitSecs ?? 0;
    if (!Number.isInteger(secs) || secs < 1 || secs > MAX_TIMEOUT_SECS)
      issues.push([
        'wait-time-invalid',
        'Choose how long to wait, from 1 second to 12 hours.',
      ]);
  } else {
    const text = config.message ?? '';
    const { draft } = config;
    if (text.trim() === '')
      issues.push([
        'message-text-required',
        draft === undefined
          ? 'Write the message to send.'
          : 'Write the text of the reply.',
      ]);
    for (const message of draft === undefined ? [] : replyDraftProblems(draft, config))
      issues.push(['draft-invalid', message]);
    names = [
      ...new Set(
        [text, config.subject ?? '', draft?.account ?? '', draft?.replyTo ?? ''].flatMap(
          (template) => referencedVariables(template),
        ),
      ),
    ].sort();
  }
  for (const name of names) {
    const problem = variableRefProblem(wf, name, nodeIds);
    if (problem !== null)
      issues.push([
        'step-variable-unknown',
        `This step uses an unknown variable: ${problem}`,
      ]);
  }
  return issues;
}

function validTimeout(seconds: number | undefined): boolean {
  return (
    seconds === undefined ||
    (Number.isInteger(seconds) && seconds >= 1 && seconds <= MAX_TIMEOUT_SECS)
  );
}

type GitIssue = [ValidationCode, string];

/** Per-operation Git fields. Mirrors Rust `validate_git_op`. */
function gitOpIssues(op: GitOp, defaultBranch: string | undefined): GitIssue[] {
  const blank = (s: string): boolean => s.trim() === '';
  switch (op.op) {
    case 'status':
    case 'diffSummary':
    case 'activity':
    case 'worktreeList':
    case 'remotes':
      return [];
    case 'branchCreate':
    case 'checkout': {
      const name = blank(op.name) ? (defaultBranch ?? '') : op.name;
      if (blank(name))
        return [
          [
            'git-branch-required',
            'Git branch operation needs a name: set it on the step or set a workflow default branch.',
          ],
        ];
      const problem = branchNameProblem(name);
      return problem === null ? [] : [['git-branch-invalid', problem]];
    }
    case 'stage':
      return (op.paths ?? []).every(blank)
        ? [
            [
              'git-paths-required',
              'Stage needs at least one explicit path (no implicit -A).',
            ],
          ]
        : [];
    case 'commit':
      return blank(op.message)
        ? [['git-message-required', 'Commit needs an explicit message.']]
        : [];
    case 'worktreeAdd': {
      const found: GitIssue[] = [];
      if (blank(op.path))
        found.push(['git-path-required', 'Worktree needs an explicit path.']);
      if (op.branch !== undefined && !blank(op.branch)) {
        const problem = branchNameProblem(op.branch);
        if (problem !== null) found.push(['git-branch-invalid', problem]);
      }
      return found;
    }
    case 'worktreeRemove':
      return blank(op.path)
        ? [['git-path-required', 'Worktree removal needs an explicit path.']]
        : [];
    default:
      // Unknown operations cannot load in the backend; nothing to check here.
      return [];
  }
}

/** Per-operation GitHub fields. Mirrors Rust `validate_github_op`. */
function githubOpIssues(op: GitHubOp, defaultBranch: string | undefined): GitIssue[] {
  if (op.op === 'createPr') {
    const found: GitIssue[] = [];
    if (op.title.trim() === '')
      found.push(['github-title-required', 'PR creation needs an explicit title.']);
    if (op.base.trim() === '' || (op.head.trim() === '' && defaultBranch === undefined))
      found.push([
        'github-branches-required',
        'PR creation needs base and head branches (a blank head uses the workflow default branch).',
      ]);
    return found;
  }
  if ((op.op === 'postComment' || op.op === 'commentIssue') && op.body.trim() === '')
    return [['github-body-required', 'Comments need an explicit body.']];
  if (op.op === 'askReview' && op.reviewers.trim() === '')
    return [['github-reviewers-required', 'Write who should review the pull request.']];
  if (op.op === 'answerConversations' && op.answers.trim() === '')
    return [['github-answers-required', 'Choose the step that writes the answers.']];
  if (op.op === 'runWorkflow') {
    const found: GitIssue[] = [];
    if (op.workflow.trim() === '')
      found.push([
        'github-workflow-required',
        'Running a GitHub Actions workflow needs its file name or name (e.g. build.yml).',
      ]);
    else if (!workflowNameOk(op.workflow))
      found.push([
        'github-workflow-required',
        "A workflow name must not start with '-' or hold line breaks.",
      ]);
    if (op.artifactsDir !== undefined && !artifactsDirOk(op.artifactsDir))
      found.push([
        'github-artifacts-dir-invalid',
        "The artifacts folder must be a relative folder inside the repository (no '..', not absolute).",
      ]);
    return found;
  }
  return [];
}

/** An artifacts folder stays inside the repository (mirrors Rust `artifacts_dir_ok`). */
export function artifactsDirOk(dir: string): boolean {
  const value = dir.trim();
  return (
    value !== '' &&
    !value.startsWith('/') &&
    !value.startsWith('~') &&
    !value.startsWith('\\') &&
    !value.startsWith('-') &&
    !/[\0\n\r]/.test(value) &&
    !value
      .split(/[/\\]/)
      .some((part) => part === '..' || part.toLowerCase() === '.git') &&
    // A drive letter (`C:`), counted in characters like the Rust twin.
    Array.from(value)[1] !== ':'
  );
}

/** One `gh workflow run` argument: never an option or several lines (mirrors Rust `workflow_name_ok`). */
export function workflowNameOk(workflow: string): boolean {
  const value = workflow.trim();
  return !value.startsWith('-') && !/[\0\n\r]/.test(value);
}

/**
 * Client-side validation for instant feedback and the browser mock. The
 * backend re-validates authoritatively; both report the same codes for the
 * same workflow (pinned by the shared parity fixture).
 */
/** Why a workflow's memory name would not resolve, or null. */
export function memoryNameProblem(wf: Workflow, template: string): string | null {
  const trimmed = template.trim();
  if (trimmed === '') return null;
  if (/\p{Cc}/u.test(trimmed)) return 'The memory name must be on one line.';
  for (const name of [...referencedVariables(trimmed)].sort()) {
    const input = name.startsWith('input.') ? name.slice('input.'.length) : null;
    const known =
      name === 'workflow.name' ||
      name === 'workflow.id' ||
      (input !== null && (wf.inputs ?? []).some((i) => i.name === input));
    if (!known)
      return `The memory name uses {{${name}}}: only {{input.<name>}} of a declared input, {{workflow.name}} and {{workflow.id}} fill it in, so runs would continue no memory.`;
  }
  // `Notes {{` or `{{ my var }}` is not a placeholder: it stays as typed.
  const filled = Object.fromEntries(referencedVariables(trimmed).map((n) => [n, 'x']));
  const rendered = renderPromptStrict(trimmed, filled);
  if ('rendered' in rendered && rendered.rendered.includes('{{'))
    return 'The memory name has {{ that is not a variable such as {{input.<name>}}.';
  if (!trimmed.includes('{{') && Array.from(trimmed).length > 80)
    return 'A memory name can be at most 80 characters.';
  return null;
}

const SHELL_RUN_DATA_MESSAGE =
  'This step puts run data ({{node.…}} or {{ticket.…}}) inside a shell script, where a ticket\'s text or an agent\'s reply could run as commands. Pass it after the script instead (bash -c \'echo "$1"\' orchevia "{{node.x.output}}") and read it as $1.';

/** The same for PowerShell and `cmd`, which have no safe place for a value
 * after a command. */
const WINDOWS_SHELL_RUN_DATA_MESSAGE =
  "This step puts run data ({{node.…}} or {{ticket.…}}) inside a PowerShell or cmd command, where a ticket's text or an agent's reply could run as commands. Save the commands as a PowerShell script (.ps1), choose Script file, run it with powershell and pass the value as an argument: the script reads it as $args[0].";

/**
 * The arguments that PowerShell reads as a command (mirrors Rust
 * `powershell_command`): all after `-Command`, which may be shortened to `-c`, or
 * the one after `-EncodedCommand`.
 * Without an option in front, a text is a command for the PowerShell of Windows
 * (`own`) and a file for version 6 and later. What follows a file is only data.
 */
function powershellCommand(args: string[], own: boolean): string[] {
  let value = false;
  for (const [at, arg] of args.entries()) {
    const name = /^[-/]+([a-z]*)$/i.exec(arg)?.[1]?.toLowerCase();
    if (name === undefined) {
      if (!value) return own ? args.slice(at) : [];
      value = false;
    } else if (name === '' || 'file'.startsWith(name)) return [];
    else if ('command'.startsWith(name)) return args.slice(at + 1);
    else if (
      name === 'cwa' ||
      name === 'ec' ||
      'commandwithargs'.startsWith(name) ||
      'encodedcommand'.startsWith(name)
    )
      return args.slice(at + 1, at + 2);
    // `-NoProfile` and the like stand alone. Others take a value.
    else value = !(name.startsWith('no') || name === 'sta' || name === 'mta');
  }
  return [];
}

/**
 * The warning for a shell's `-c` script that holds `{{node.…}}` or
 * `{{ticket.…}}` (mirrors `shell_run_data_problem`): values passed after the
 * script stay one argument. PowerShell and `cmd` read everything that follows
 * as one command.
 */
function shellRunDataProblem(node: WorkflowNode): string | null {
  return shellScriptHolds(node, (text) => /\{\{\s*(node|ticket)\./.test(text));
}

/** The same warning for a script that holds any text `holds` finds. Mirrors
 * `shell_script_holds`. */
export function shellScriptHolds(
  node: WorkflowNode,
  holds: (script: string) => boolean,
): string | null {
  if (node.type !== 'command') return null;
  let base = programName(node.config.executable ?? '');
  let args = node.config.args ?? [];
  // `env [-i] [-u NAME] [NAME=value…] bash -c …` runs the shell too.
  if (base === 'env') {
    let i = 0;
    for (;;) {
      const arg = args[i];
      if (arg === undefined) return null;
      if (arg === '-u' || arg === '--unset') i += 2;
      else if (arg.startsWith('-') || arg.includes('=')) i += 1;
      else break;
    }
    base = programName(args[i] ?? '');
    args = args.slice(i + 1);
  }
  if (base === 'cmd' || POWERSHELL.includes(base)) {
    const runs = args.findIndex((arg) => /^\/(?:.*\/)?[ck]/is.test(arg));
    const command =
      base !== 'cmd'
        ? powershellCommand(args, base === 'powershell')
        : args.slice(runs === -1 ? args.length : runs);
    return command.some(holds) ? WINDOWS_SHELL_RUN_DATA_MESSAGE : null;
  }
  if (!['sh', 'bash', 'zsh', 'dash', 'ksh', 'fish'].includes(base)) return null;
  const found = args.some((arg, i) => {
    const flags = arg.startsWith('-') ? arg.slice(1) : '';
    const script = args[i + 1];
    return (
      !arg.startsWith('--') &&
      flags !== '' &&
      /^[A-Za-z]+$/.test(flags) &&
      flags.includes('c') &&
      script !== undefined &&
      holds(script)
    );
  });
  return found ? SHELL_RUN_DATA_MESSAGE : null;
}

export function validateWorkflowLocal(wf: Workflow): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const push = (
    severity: ValidationSeverity,
    code: ValidationCode,
    message: string,
    nodeId?: string,
    edgeId?: string,
  ): void => {
    issues.push({
      code,
      message,
      severity,
      ...(nodeId === undefined ? {} : { nodeId }),
      ...(edgeId === undefined ? {} : { edgeId }),
    });
  };
  const error = (
    code: ValidationCode,
    message: string,
    nodeId?: string,
    edgeId?: string,
  ): void => {
    push('error', code, message, nodeId, edgeId);
  };
  const warning = (code: ValidationCode, message: string, nodeId?: string): void => {
    push('warning', code, message, nodeId);
  };

  if (wf.schemaVersion > CURRENT_SCHEMA_VERSION) {
    error(
      'schema-too-new',
      `Workflow schema v${String(wf.schemaVersion)} is newer than supported v${String(CURRENT_SCHEMA_VERSION)}. Please update Orchevia.`,
    );
    return issues;
  }
  if (wf.name.trim() === '') error('name-required', 'Workflow name must not be empty.');
  const source = wf.nodes.find(
    (n) => n.type === 'git' && n.config.gitOp?.op === 'activity',
  );
  if (source) {
    try {
      validateMotif(wf, {});
    } catch (err: unknown) {
      error('motif-invalid', errorMessage(err), source.id);
    }
  }
  const starts = wf.nodes.filter((n) => n.type === 'start');
  if (starts.length !== 1)
    error(
      'single-start',
      `A workflow needs exactly one start. This one has ${String(starts.length)}.`,
    );
  if (!wf.nodes.some((n) => n.type === 'end'))
    error('end-required', 'Workflow must have at least one End node.');

  const nodeIds = new Set(wf.nodes.map((n) => n.id));
  for (const edge of wf.edges) {
    if (!nodeIds.has(edge.source))
      error(
        'edge-unknown-source',
        `The connection '${edge.id}' comes from a step that is not there ('${edge.source}').`,
        undefined,
        edge.id,
      );
    if (!nodeIds.has(edge.target))
      error(
        'edge-unknown-target',
        `The connection '${edge.id}' leads to a step that is not there ('${edge.target}').`,
        undefined,
        edge.id,
      );
    if (edge.source === edge.target)
      error(
        'edge-self-loop',
        `The connection '${edge.id}' leads from a step to itself.`,
        edge.source,
        edge.id,
      );
  }

  const defaultBranch = (wf.defaults?.branch ?? '').trim() || undefined;
  const hasDefaultDir = (wf.defaults?.repoDir ?? '').trim() !== '';
  const needsDir = (node: WorkflowNode): boolean =>
    (node.config.workingDir ?? '').trim() === '' && !hasDefaultDir;

  for (const [code, message, id] of answerLanguageProblems(wf)) error(code, message, id);
  for (const problem of aiRulesProblems(wf)) error('ai-rules-invalid', problem);
  for (const [code, message] of freshProblems(wf)) error(code, message);

  for (const node of wf.nodes) {
    const config = node.config;
    const at = node.id;
    for (const problem of checksProblems(node)) error('step-checks-invalid', problem, at);
    for (const problem of opinionProblems(node))
      error('step-second-opinion-invalid', problem, at);
    if (config.unfinished !== undefined && canBeUnfinished(node.type)) {
      // A run never gets to its other settings.
      const problem = unfinishedProblem(node);
      if (problem !== null) error('step-unfinished-invalid', problem, at);
      else warning('step-unfinished', 'This step is not finished. A run stops here.', at);
      continue;
    }
    const retry = (): void => {
      if (config.retry === undefined) return;
      const { maxAttempts, delayMs } = config.retry;
      if (!Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 10)
        error('retry-unbounded', 'Retry max attempts must be between 1 and 10.', at);
      if (delayMs !== undefined && (delayMs < 0 || delayMs > 60000))
        error('retry-delay-invalid', 'Retry delay must not exceed 60 seconds.', at);
    };
    const maxVisits = config.maxVisits;
    if (
      maxVisits !== undefined &&
      (!Number.isInteger(maxVisits) || maxVisits < 1 || maxVisits > 100)
    )
      error(
        'loop-limit-invalid',
        'How often a step may run must be between 1 and 100.',
        at,
      );

    switch (node.type) {
      case 'command': {
        const exe = (config.executable ?? '').trim();
        const script = config.scriptFile;
        // A script file runs with `bash` when no interpreter is named.
        if (exe === '' && script === undefined)
          error(
            'command-executable-required',
            'Enter the command to run, or choose a script file.',
            at,
          );
        else if (exe === 'compose')
          warning(
            'command-executable-suspicious',
            '`compose` is not a standalone tool here — use executable `docker` with args starting `compose` (or the `docker-compose` binary).',
            at,
          );
        if (!validTimeout(config.timeoutSecs))
          error(
            'command-timeout-invalid',
            `Command timeout must be between 1 second and 12 hours (${String(MAX_TIMEOUT_SECS)}).`,
            at,
          );
        const runData = shellRunDataProblem(node);
        if (runData !== null) warning('command-shell-run-data', runData, at);
        if (script !== undefined && script.trim() === '')
          error('command-script-required', 'Choose the script file this step runs.', at);
        else if (script !== undefined) {
          if (script.includes('{{'))
            error(
              'command-script-templated',
              'Script file paths are not templated: use a fixed path and pass values as arguments.',
              at,
            );
          if (!scriptPathIsRooted(script) && needsDir(node))
            error(
              'command-script-dir-required',
              'A relative script path needs a working folder: set one on the step, or one for the whole workflow in its settings.',
              at,
            );
        }
        if (
          config.publishes === undefined &&
          script === undefined &&
          commandPublishes(exe, config.args ?? [])
        )
          warning(
            'publish-unmarked',
            'This command looks like it publishes (a push, a pull request, a release). Turn on Publishes so feedback sent during a run is handled before it runs.',
            at,
          );
        retry();
        break;
      }
      case 'agent': {
        const group = config.sessionGroup;
        if (group !== undefined) {
          if (
            group.trim() === '' ||
            Array.from(group).length > 256 ||
            /[\0\n\r]/.test(group)
          )
            error(
              'agent-session-group-invalid',
              'Session group must be 1–256 characters with no line breaks.',
              at,
            );
          for (const name of referencedVariables(group)) {
            const problem = name.includes('.')
              ? variableRefProblem(wf, name, nodeIds)
              : `'${name}' needs its step in front of it: node.${name}.output.`;
            if (problem !== null) error('agent-session-variable-invalid', problem, at);
          }
        }
        const turns = config.sessionMaxTurns;
        if (
          turns !== undefined &&
          (!Number.isInteger(turns) || turns < 1 || turns > 20 || group === undefined)
        )
          error(
            'agent-session-turns-invalid',
            'Session max turns must be 1–20 and requires a session group.',
            at,
          );
        const rounds = config.maxQuestionRounds;
        if (
          rounds !== undefined &&
          (!Number.isInteger(rounds) ||
            rounds < 1 ||
            rounds > MAX_QUESTION_ROUNDS ||
            config.askQuestions !== true)
        )
          error(
            'agent-question-rounds-invalid',
            `Question rounds must be 1–${String(MAX_QUESTION_ROUNDS)} and need Ask me questions turned on.`,
            at,
          );
        const contextRefs = config.contextRefs ?? [];
        const chars = config.contextMaxChars;
        if (
          chars !== undefined &&
          (!Number.isInteger(chars) ||
            chars < 256 ||
            chars > 64000 ||
            contextRefs.length === 0)
        )
          error(
            'agent-context-limit-invalid',
            'Context budget must be 256–64000 characters and requires context references.',
            at,
          );
        if (contextRefs.length > 16)
          error('agent-context-ref-invalid', 'Select at most 16 context references.', at);
        const seen = new Set<string>();
        for (const id of contextRefs) {
          if (id === node.id || !nodeIds.has(id) || seen.has(id))
            error(
              'agent-context-ref-invalid',
              `Context reference '${id}' must be a unique, existing, different node.`,
              at,
            );
          seen.add(id);
        }
        const profile = (config.agentProfileId ?? '').trim();
        const role = (config.agentRole ?? '').trim();
        if (profile === '' && role === '')
          error('agent-profile-required', 'Choose the AI that does this step.', at);
        if (role !== '' && !(WELL_KNOWN_ROLES as readonly string[]).includes(role))
          warning(
            'agent-role-unknown',
            `Agent role '${role}' is not a well-known role; resolve it before running.`,
            at,
          );
        if ((config.prompt ?? '').trim() === '')
          error('agent-prompt-required', 'Say what the AI should do in this step.', at);
        if (!validTimeout(config.timeoutSecs))
          error(
            'agent-timeout-invalid',
            `AI Agent timeout must be between 1 second and 12 hours (${String(MAX_TIMEOUT_SECS)}).`,
            at,
          );
        for (const input of config.inputRefs ?? []) {
          if (!nodeIds.has(input))
            error(
              'agent-input-unknown',
              `This step uses the result of a step that is not there ('${input}').`,
              at,
            );
        }
        if (config.maxToolCalls !== undefined) {
          const problem = validateLimitValue(
            'The number of tool uses',
            config.maxToolCalls,
            MAX_TOOL_CALL_LIMIT,
          );
          if (problem !== null) error('agent-tool-allowance-invalid', problem, at);
        }
        if (config.maxSubagents !== undefined) {
          const problem = validateLimitValue(
            'The number of helpers',
            config.maxSubagents,
            MAX_SUBAGENT_LIMIT,
          );
          if (problem !== null) error('agent-subagent-allowance-invalid', problem, at);
        }
        for (const message of validateToolRules(
          config.requiredTools ?? [],
          'Required tools',
        ))
          error('agent-required-tools-invalid', message, at);
        retry();
        if (config.prompt !== undefined)
          for (const name of referencedVariables(config.prompt)) {
            const problem = variableRefProblem(wf, name, nodeIds);
            if (problem !== null)
              error(
                'prompt-unknown-variable',
                `Prompt references unknown variable: ${problem}`,
                at,
              );
          }
        break;
      }
      case 'condition': {
        const condition = config.condition;
        if (condition === undefined) {
          error('condition-required', 'Say what this condition looks at.', at);
          break;
        }
        if (condition.clauses.length === 0)
          error('condition-required', 'Say what this condition looks at.', at);
        for (const clause of condition.clauses) {
          const wrong = noValue(clause);
          if (wrong !== null) error('condition-unknown-ref', wrong, at);
          for (const name of [clause.left, namedValue(clause)]) {
            const problem = name === null ? null : variableRefProblem(wf, name, nodeIds);
            if (problem !== null)
              error(
                'condition-unknown-ref',
                `Condition references unknown variable: ${problem}`,
                at,
              );
          }
          if (clauseOp(clause) === 'verdictIs' && !isVerdict(clause.right))
            error(
              'condition-verdict-invalid',
              'A strict condition compares with PASS or FAIL.',
              at,
            );
          if (
            ['contains', 'notContains'].includes(clauseOp(clause)) &&
            clause.right === ''
          )
            // Older versions let it run, so it still does.
            warning('condition-value-required', CONDITION_NEEDS_VALUE, at);
        }
        const outs = wf.edges.filter((e) => e.source === node.id);
        const hasTrue = outs.some((e) => classifyEdgeLabel(e.label) === 'true');
        const hasFalse = outs.some((e) => classifyEdgeLabel(e.label) === 'false');
        if (!hasTrue || !hasFalse)
          error(
            'condition-branches-required',
            'A condition needs two ways: one for yes and one for no.',
            at,
          );
        break;
      }
      case 'git':
        if (config.gitOp === undefined)
          error('git-op-required', 'Choose what to do with Git.', at);
        else {
          for (const [code, message] of gitOpIssues(config.gitOp, defaultBranch))
            error(code, message, at);
          if (
            wf.defaults?.worktree === true &&
            ['worktreeAdd', 'worktreeRemove'].includes(config.gitOp.op)
          )
            error(
              'git-worktree-managed',
              "Each run already gets its own worktree. Remove this step, or turn off the separate worktree in the workflow's settings.",
              at,
            );
        }
        if (needsDir(node))
          error(
            'git-dir-required',
            'Choose the folder of the project, in this step or in the settings of the workflow.',
            at,
          );
        break;
      case 'github':
        if (config.githubOp === undefined)
          error('github-op-required', 'Choose what to do on GitHub.', at);
        else
          for (const [code, message] of githubOpIssues(config.githubOp, defaultBranch))
            error(code, message, at);
        if (needsDir(node))
          error(
            'git-dir-required',
            'Choose the folder of the project, in this step or in the settings of the workflow.',
            at,
          );
        break;
      case 'ticket':
        if ((config.ticketKey ?? '').trim() === '')
          error('ticket-key-required', 'Enter which ticket, for example DEV-1234.', at);
        if ((config.mcpServerId ?? '').trim() === '')
          error(
            'ticket-server-required',
            'Choose the app that has the ticket (Jira or Shortcut).',
            at,
          );
        break;
      case 'mcp':
        if ((config.mcpServerId ?? '').trim() === '')
          error('mcp-server-required', 'Choose the app.', at);
        if ((config.mcpTool ?? '').trim() === '')
          error('mcp-tool-required', 'Choose the tool of the app.', at);
        break;
      case 'workflow':
        for (const [code, message] of workflowStepIssues(wf, node, nodeIds))
          error(code, message, at);
        break;
      case 'http':
      case 'data':
      case 'wait':
      case 'message':
      case 'file':
        for (const [code, message, warn] of plainStepIssues(wf, node, nodeIds))
          (warn === undefined ? error : warning)(code, message, node.id);
        if (node.type === 'http') retry();
        break;
      case 'start':
      case 'end':
        break;
      // An approval never fails, so a wrong name in its text is only a warning.
      case 'approval':
        for (const name of referencedVariables(config.message ?? '')) {
          const problem = variableRefProblem(wf, name, nodeIds);
          if (problem !== null)
            warning(
              'approval-unknown-variable',
              `The approval shows this name as it is: ${problem}`,
              node.id,
            );
        }
        break;
    }
    if (
      (node.type !== 'http' &&
        (config.http ?? config.website ?? config.appAction) !== undefined) ||
      (node.type !== 'data' && config.data !== undefined) ||
      (node.type !== 'wait' && config.waitSecs !== undefined) ||
      (node.type !== 'file' && config.file !== undefined) ||
      (node.type !== 'message' &&
        (config.sendTo ?? config.subject ?? config.draft) !== undefined) ||
      (node.type !== 'approval' && config.exact !== undefined) ||
      (node.type !== 'agent' && config.skipAiRules !== undefined) ||
      config.unfinished !== undefined
    )
      error(
        'step-settings-misplaced',
        'This step has settings of another kind of step.',
        at,
      );
    if (
      node.type !== 'workflow' &&
      (config.workflowId ??
        config.workflowInputs ??
        config.forEach ??
        config.onItemFailure) !== undefined
    )
      error(
        'nested-settings-misplaced',
        'Only a "Run a workflow" step can choose a workflow, its inputs or a list.',
        at,
      );
    // Agent-only settings anywhere else would be silently ignored: refuse them.
    if (
      node.type !== 'agent' &&
      (config.maxToolCalls !== undefined || config.maxSubagents !== undefined)
    )
      error(
        'agent-allowance-misplaced',
        'Only an AI step has numbers of tool uses and helpers.',
        at,
      );
    if (node.type !== 'agent' && (config.requiredTools ?? []).length > 0)
      error(
        'agent-required-tools-misplaced',
        'Required tools only apply to AI Agent nodes.',
        at,
      );
    if (node.type !== 'command' && config.scriptFile !== undefined)
      error('command-script-misplaced', 'Only Command steps run script files.', at);
    if (config.publishes !== undefined && ROUTING_KINDS.has(node.type))
      error(
        'publish-misplaced',
        'Only steps that do work (commands, AI agents, Git, GitHub, tickets, MCP, web services, messages, other workflows) can publish.',
        at,
      );
  }

  // The memory runs continue (mirrors `memory_name_problem`).
  const memoryTemplate = wf.defaults?.memory;
  if (memoryTemplate !== undefined) {
    const problem = memoryNameProblem(wf, memoryTemplate);
    if (problem !== null) warning('memory-name-invalid', problem);
  }

  const seenInputs = new Set<string>();
  for (const input of wf.inputs ?? []) {
    if (!isValidInputName(input.name))
      error(
        'input-name-invalid',
        `Input name '${input.name}' must start with a letter/underscore and hold letters, digits, '_' or '-'.`,
      );
    if (seenInputs.has(input.name))
      error('input-duplicate', `Duplicate workflow input '${input.name}'.`);
    seenInputs.add(input.name);
    const settings = inputSettingsProblem(input);
    if (settings !== null) error('input-settings-invalid', settings);
  }

  if (wf.limits !== undefined) {
    const problem = validateWorkflowLimits(wf.limits);
    if (problem !== null) error('workflow-limits-invalid', problem);
  }

  const byId = new Map(wf.nodes.map((n) => [n.id, n]));
  for (const edge of wf.edges) {
    const kind = classifyEdgeLabel(edge.label);
    if (kind === 'unknown') {
      push(
        'warning',
        'edge-label-unknown',
        `The connection '${edge.id}' has the unknown name '${edge.label ?? ''}'. It is followed when the step worked.`,
        undefined,
        edge.id,
      );
    } else if (
      (kind === 'true' || kind === 'false') &&
      byId.get(edge.source)?.type !== 'condition'
    ) {
      error(
        'edge-label-misplaced',
        `The connection '${edge.id}' is for yes or no, but does not come from a condition.`,
        undefined,
        edge.id,
      );
    }
  }

  // Every loop needs a Condition to leave it and an explicit bound on each step.
  const loopEdges = findLoopEdges(wf);
  const loops = wf.edges.filter((e) => loopEdges.has(e.id));
  const unbounded = new Set<string>();
  for (const edge of loops) {
    const fromTarget = reachableFrom(wf, edge.target);
    const cycle = wf.nodes.filter(
      (n) => fromTarget.has(n.id) && reachableFrom(wf, n.id).has(edge.source),
    );
    if (!cycle.some((n) => n.type === 'condition'))
      error(
        'cycle-needs-condition',
        `The loop over the connection '${edge.id}' has no way out. Put a condition in it that can leave it.`,
        edge.source,
        edge.id,
      );
    for (const node of cycle) {
      if ((node.config.maxVisits ?? 1) >= 2 || unbounded.has(node.id)) continue;
      unbounded.add(node.id);
      error(
        'cycle-unbounded',
        `'${nodeLabel(node)}' is in a loop. Say how often it may run, at least 2 times.`,
        node.id,
      );
    }
  }
  for (const edge of loops) {
    if (byId.get(edge.target)?.type === 'end')
      error(
        'cycle-into-end',
        `The connection '${edge.id}' of a loop leads to the end, which stops the run.`,
        edge.target,
        edge.id,
      );
  }

  const start = starts.length === 1 ? starts[0] : undefined;
  if (start !== undefined) {
    const reachable = reachableFrom(wf, start.id);
    for (const node of wf.nodes) {
      if (!reachable.has(node.id))
        warning(
          'unreachable-node',
          `'${nodeLabel(node)}' never runs: nothing leads to it from the start.`,
          node.id,
        );
    }
    for (const node of wf.nodes) {
      if (node.type === 'end' || wf.edges.some((e) => e.source === node.id)) continue;
      warning(
        'dead-end-node',
        `Nothing comes after '${nodeLabel(node)}', so the run ends there.`,
        node.id,
      );
    }
  }
  return issues;
}

/**
 * Next auto-label for an edge drawn out of a Condition node.
 * First branch → 'true', second → 'false' (extra edges default to 'false'
 * and the user relabels by clicking the edge).
 */
export function nextBranchLabel(existing: (string | undefined)[]): 'true' | 'false' {
  return existing.some((l) => classifyEdgeLabel(l) === 'true') ? 'false' : 'true';
}

/**
 * Delete steps and edges together: a step's edges go with it, and the steps
 * that remain stop referring to it (handoff context and input refs), so no
 * stale id is left that the inspector cannot show or clear.
 */
export function removeFromWorkflow(
  workflow: Workflow,
  nodeIds: ReadonlySet<string>,
  edgeIds: ReadonlySet<string>,
): Workflow {
  if (nodeIds.size === 0 && edgeIds.size === 0) return workflow;
  const keep = (id: string): boolean => !nodeIds.has(id);
  return {
    ...workflow,
    nodes: workflow.nodes
      .filter((n) => keep(n.id))
      .map((n) => {
        const contextRefs = n.config.contextRefs;
        const inputRefs = n.config.inputRefs;
        const staleContext = contextRefs?.some((id) => !keep(id)) === true;
        const staleInputs = inputRefs?.some((id) => !keep(id)) === true;
        if (!staleContext && !staleInputs) return n;
        const config = { ...n.config };
        if (staleContext) {
          const kept = contextRefs.filter(keep);
          if (kept.length > 0) {
            config.contextRefs = kept;
          } else {
            delete config.contextRefs;
            delete config.contextMaxChars;
          }
        }
        if (staleInputs) {
          const kept = inputRefs.filter(keep);
          if (kept.length > 0) config.inputRefs = kept;
          else delete config.inputRefs;
        }
        return { ...n, config };
      }),
    edges: workflow.edges.filter(
      (e) => !edgeIds.has(e.id) && keep(e.source) && keep(e.target),
    ),
  };
}

/**
 * Start and End steps a deletion must spare: the toolbar cannot add either
 * back, so deleting every Start (or every End) at once keeps the first.
 */
export function sparedAnchors(
  workflow: Workflow,
  doomed: ReadonlySet<string>,
): Set<string> {
  const spared = new Set<string>();
  for (const kind of ['start', 'end'] as const) {
    const all = workflow.nodes.filter((n) => n.type === kind);
    const first = all[0];
    if (first !== undefined && all.every((n) => doomed.has(n.id))) spared.add(first.id);
  }
  return spared;
}

/**
 * Smart-connect: when the user draws S → T, drop edges the new connection
 * makes redundant — an exact duplicate, or a direct P → T line that is now
 * bypassed via P ⇝ S → T (e.g. inserting a node between two linked nodes).
 * Labeled edges (true/false/failure) are never touched, and P ⇝ S must use
 * unlabeled edges only: a path through a branch is conditional, so drawing a
 * loop-back (fix → review) never removes the review's way in.
 */
export function bypassedEdgeIds(
  edges: Pick<WorkflowEdge, 'id' | 'source' | 'target' | 'label'>[],
  source: string,
  target: string,
): { dropNew: boolean; removeIds: string[] } {
  const blank = (label?: string): boolean => (label ?? '').trim() === '';
  if (edges.some((e) => e.source === source && e.target === target && blank(e.label))) {
    return { dropNew: true, removeIds: [] };
  }
  const reachable = (from: string, avoidId: string): boolean => {
    const seen = new Set<string>([from]);
    const queue: string[] = [from];
    while (queue.length > 0) {
      const current = queue.shift() as string;
      if (current === source) return true;
      for (const e of edges) {
        if (e.id === avoidId || !blank(e.label)) continue;
        if (e.source === current && !seen.has(e.target)) {
          seen.add(e.target);
          queue.push(e.target);
        }
      }
    }
    return false;
  };
  const removeIds: string[] = [];
  for (const e of edges) {
    if (e.target !== target || e.source === source || !blank(e.label)) continue;
    if (reachable(e.source, e.id)) removeIds.push(e.id);
  }
  return { dropNew: false, removeIds };
}

export const NODE_KIND_META: Record<
  NodeKind,
  { label: string; description: string; accent: string }
> = {
  start: {
    label: 'Start',
    description: 'The workflow begins here.',
    accent: '#34d399',
  },
  command: {
    label: 'Command',
    description: 'Runs a program on this computer.',
    accent: '#60a5fa',
  },
  approval: {
    label: 'Approval',
    description: 'Waits until a person says yes or no.',
    accent: '#fbbf24',
  },
  agent: {
    label: 'AI step',
    description: 'An AI does what you write here.',
    accent: '#f472b6',
  },
  condition: {
    label: 'Condition',
    description: 'Goes one way for yes and another way for no.',
    accent: '#22d3ee',
  },
  git: {
    label: 'Git',
    description: 'Looks at or changes a code project on this computer.',
    accent: '#f97316',
  },
  github: {
    label: 'GitHub',
    description: 'Pull requests, checks and comments on GitHub.',
    accent: '#a78bfa',
  },
  ticket: {
    label: 'Ticket',
    description: 'Loads a Jira or Shortcut ticket for the next steps.',
    accent: '#a3e635',
  },
  mcp: {
    label: 'App tool',
    description: 'Uses one tool of an app you connected (MCP).',
    accent: '#2dd4bf',
  },
  workflow: {
    label: 'Run a workflow',
    description: 'Run another workflow, once or for each item of a list.',
    accent: '#818cf8',
  },
  http: {
    label: 'Web page or service',
    description: 'Read a page, a news feed or an online service, or send to one.',
    accent: '#38bdf8',
  },
  data: {
    label: 'Work on a list',
    description: 'Filter, sort, shorten or keep only what is new. No AI needed.',
    accent: '#c084fc',
  },
  wait: {
    label: 'Wait',
    description: 'Pause for a while, then go on.',
    accent: '#94a3b8',
  },
  message: {
    label: 'Send a message',
    description: 'Tell yourself or your team, in the Inbox, a chat or by email.',
    accent: '#fb7185',
  },
  file: {
    label: 'Read or save a file',
    description: 'Read a file, list a folder, save a text or add a row to a table.',
    accent: '#facc15',
  },
  end: {
    label: 'End',
    description: 'The workflow ends here.',
    accent: '#94a3b8',
  },
};

/**
 * What a step is called. A message that only becomes a draft says so, and a
 * step in a business app has the name of the app.
 */
export function stepMeta({
  type,
  config,
}: Pick<WorkflowNode, 'type' | 'config'>): (typeof NODE_KIND_META)[NodeKind] {
  if (type === 'message' && config.draft !== undefined)
    return {
      ...NODE_KIND_META.message,
      label: 'Prepare a reply draft',
      description: 'It waits in Outlook, in the same conversation. You send it yourself.',
    };
  const known =
    type === 'http' && config.appAction !== undefined
      ? knownAction(config.appAction)
      : null;
  return known === null
    ? NODE_KIND_META[type]
    : {
        ...NODE_KIND_META.http,
        label: known.app.name,
        description: known.deed.help,
      };
}

/**
 * Demo multi-agent workflow (Milestone 2):
 * Start → Claude Plan → Approval → Claude Implement → Codex Review → End.
 * Profile ids are placeholders resolved by name at import/creation time;
 * validation reports missing profiles until the user maps them.
 */
export function createAgentDemoWorkflow(profileIds: {
  plan: string;
  implement: string;
  review: string;
}): Workflow {
  const ids = {
    start: newId('node'),
    plan: newId('node'),
    gate: newId('node'),
    impl: newId('node'),
    review: newId('node'),
    end: newId('node'),
  };
  const agentNode = (
    id: string,
    y: number,
    label: string,
    profileId: string,
    prompt: string,
  ): WorkflowNode => ({
    id,
    type: 'agent',
    position: { x: 80, y },
    config: { agentProfileId: profileId, prompt },
    label,
  });
  const nodes: WorkflowNode[] = [
    {
      id: ids.start,
      type: 'start',
      position: { x: 80, y: 60 },
      config: {},
      label: 'Start',
    },
    agentNode(
      ids.plan,
      180,
      'Claude — Plan',
      profileIds.plan,
      'Create a concise implementation plan for {{workflow.name}}. List files to touch and risks.',
    ),
    {
      id: ids.gate,
      type: 'approval',
      position: { x: 80, y: 300 },
      config: { message: 'Review the plan before implementation runs.' },
      label: 'Approve Plan',
    },
    agentNode(
      ids.impl,
      420,
      'Claude — Implement',
      profileIds.implement,
      'Implement the approved plan supplied in the handoff. Verify details in the repository and run tests.',
    ),
    agentNode(
      ids.review,
      540,
      'Codex — Review',
      profileIds.review,
      'Review the current implementation diff for correctness and regressions. Use the handoff as orientation and inspect the full diff.',
    ),
    { id: ids.end, type: 'end', position: { x: 80, y: 660 }, config: {}, label: 'End' },
  ];
  for (const node of nodes) {
    if (node.id === ids.impl) {
      node.config.contextRefs = [ids.plan];
      node.config.contextMaxChars = 12000;
    }
    if (node.id === ids.review) {
      node.config.contextRefs = [ids.impl];
      node.config.contextMaxChars = 12000;
    }
  }
  const chain = [ids.start, ids.plan, ids.gate, ids.impl, ids.review, ids.end];
  const edges: WorkflowEdge[] = chain.slice(0, -1).map((source, i) => {
    const target = chain[i + 1];
    if (target === undefined) throw new Error('demo workflow chain broken');
    return { id: newId('edge'), source, target };
  });
  return {
    schemaVersion: CURRENT_SCHEMA_VERSION,
    id: newId('wf'),
    name: 'Demo: Plan → Implement → Review',
    nodes,
    edges,
  };
}

/** True when any reviewer reported a P0 or P1 finding (`node.<id>.severity`). */
function blockingFindings(reviewers: string[]): ConditionClause[] {
  return reviewers.flatMap((id) =>
    (['P0', 'P1'] as const).map((level) => ({
      left: `node.${id}.severity`,
      op: 'contains' as const,
      right: level,
    })),
  );
}

/**
 * PR review template (Milestone 5):
 * Start → PR details + files → Parallel(Claude Review, Codex Review) →
 * Condition(actionable P0/P1?) → true: approve, then post a note / false: mark checked.
 * PR numbers resolve from `{{input.prNumber}}` at runtime (watchers inject it);
 * number 0 means "from inputs".
 */
export function createReviewWorkflow(profileIds: {
  fastReview: string;
  deepReview: string;
}): Workflow {
  const ids = {
    start: newId('node'),
    details: newId('node'),
    files: newId('node'),
    revA: newId('node'),
    revB: newId('node'),
    cond: newId('node'),
    approve: newId('node'),
    comment: newId('node'),
    checked: newId('node'),
    end: newId('node'),
  };
  const at = (y: number): { x: number; y: number } => ({ x: 80, y });
  const nodes: WorkflowNode[] = [
    { id: ids.start, type: 'start', position: at(60), config: {}, label: 'Start' },
    {
      id: ids.details,
      type: 'github',
      position: at(180),
      config: { githubOp: { op: 'prDetails', number: 0 }, workingDir: '' },
      label: 'Load PR',
    },
    {
      id: ids.files,
      type: 'github',
      position: at(300),
      config: { githubOp: { op: 'prFiles', number: 0 }, workingDir: '' },
      label: 'Changed files',
    },
    {
      id: ids.revA,
      type: 'agent',
      position: { x: 40, y: 420 },
      config: {
        agentProfileId: profileIds.fastReview,
        prompt:
          'Fast review of the current PR diff: report findings as ```finding blocks with severity/file/line/title/explanation/fix. Tag severe issues P0/P1. Inspect the full diff; the handoff is an excerpt.',
        contextRefs: [ids.details, ids.files],
        contextMaxChars: 12000,
      },
      label: 'Claude Review',
    },
    {
      id: ids.revB,
      type: 'agent',
      position: { x: 260, y: 420 },
      config: {
        agentProfileId: profileIds.deepReview,
        prompt:
          'Deep review of the current PR diff: report findings as ```finding blocks with severity/file/line/title/explanation/fix. Tag severe issues P0/P1. Inspect the full diff; the handoff is an excerpt.',
        contextRefs: [ids.details, ids.files],
        contextMaxChars: 12000,
      },
      label: 'Codex Review',
    },
    {
      id: ids.cond,
      type: 'condition',
      position: at(540),
      config: {
        condition: {
          logic: 'or',
          clauses: blockingFindings([ids.revA, ids.revB]),
        },
      },
      label: 'Actionable?',
    },
    {
      id: ids.approve,
      type: 'approval',
      position: { x: 40, y: 660 },
      config: {
        message:
          'The reviews found P0/P1 problems. Approve to post a note on the PR; reject to stop without posting.',
        exact: true,
      },
      label: 'Post findings?',
    },
    {
      id: ids.comment,
      type: 'github',
      position: { x: 40, y: 780 },
      config: {
        githubOp: {
          op: 'postComment',
          number: 0,
          body: 'Automated review found P0/P1 items — see run findings.\n\n<sub>posted by Orchevia</sub>',
        },
        workingDir: '',
      },
      label: 'Post draft note',
    },
    {
      id: ids.checked,
      type: 'command',
      position: { x: 260, y: 660 },
      config: { executable: 'echo', args: ['no actionable findings'] },
      label: 'Mark checked',
    },
    { id: ids.end, type: 'end', position: at(900), config: {}, label: 'End' },
  ];
  const link = (source: string, target: string, label?: string): WorkflowEdge => ({
    id: newId('edge'),
    source,
    target,
    ...(label === undefined ? {} : { label }),
  });
  const edges: WorkflowEdge[] = [
    link(ids.start, ids.details),
    link(ids.details, ids.files),
    link(ids.files, ids.revA),
    link(ids.files, ids.revB),
    link(ids.revA, ids.cond),
    link(ids.revB, ids.cond),
    link(ids.cond, ids.approve, 'true'),
    link(ids.approve, ids.comment),
    link(ids.cond, ids.checked, 'false'),
    link(ids.comment, ids.end),
    link(ids.checked, ids.end),
  ];
  return {
    schemaVersion: CURRENT_SCHEMA_VERSION,
    id: newId('wf'),
    name: 'Demo: Review Pull Request',
    inputs: [{ name: 'prNumber', label: 'PR number', required: true }],
    nodes,
    edges,
  };
}

/**
 * Review/fix loop demo (Milestone 3):
 * Start → Implement → Parallel(Claude Review, Codex Review) → Join →
 * Condition(P0/P1?) → true: Fix → back to reviews (max 2 cycles) / false: End.
 */
export function createReviewLoopDemoWorkflow(profileIds: {
  implement: string;
  reviewA: string;
  reviewB: string;
}): Workflow {
  const ids = {
    start: newId('node'),
    impl: newId('node'),
    revA: newId('node'),
    revB: newId('node'),
    join: newId('node'),
    cond: newId('node'),
    fix: newId('node'),
    end: newId('node'),
  };
  const at = (y: number): { x: number; y: number } => ({ x: 80, y });
  const nodes: WorkflowNode[] = [
    { id: ids.start, type: 'start', position: at(60), config: {}, label: 'Start' },
    {
      id: ids.impl,
      type: 'agent',
      position: at(180),
      config: {
        agentProfileId: profileIds.implement,
        prompt: 'Implement {{workflow.name}} with tests.',
        sessionGroup: 'implementation',
        sessionMaxTurns: 4,
        maxVisits: 2,
      },
      label: 'Implement',
    },
    {
      id: ids.revA,
      type: 'agent',
      position: { x: 40, y: 300 },
      config: {
        agentProfileId: profileIds.reviewA,
        prompt:
          'Review the current diff for P0/P1 defects independently. Tag severe findings with P0/P1. Inspect full source; the handoff is an excerpt.',
        contextRefs: [ids.impl],
        contextMaxChars: 12000,
        maxVisits: 2,
      },
      label: 'Claude Review',
    },
    {
      id: ids.revB,
      type: 'agent',
      position: { x: 260, y: 300 },
      config: {
        agentProfileId: profileIds.reviewB,
        prompt:
          'Review the current diff for P0/P1 defects independently. Tag severe findings with P0/P1. Inspect full source; the handoff is an excerpt.',
        contextRefs: [ids.impl],
        contextMaxChars: 12000,
        maxVisits: 2,
      },
      label: 'Codex Review',
    },
    {
      id: ids.join,
      type: 'command',
      position: at(420),
      config: { executable: 'echo', args: ['reviews complete'], maxVisits: 2 },
      label: 'Combine',
    },
    {
      id: ids.cond,
      type: 'condition',
      position: at(540),
      config: {
        condition: {
          logic: 'or',
          clauses: blockingFindings([ids.revA, ids.revB]),
        },
        maxVisits: 2,
      },
      label: 'P0/P1 found?',
    },
    {
      id: ids.fix,
      type: 'agent',
      position: at(660),
      config: {
        agentProfileId: profileIds.implement,
        prompt:
          'Fix the current P0/P1 findings supplied in the handoff, then run relevant tests. Verify findings against the current code.',
        sessionGroup: 'implementation',
        sessionMaxTurns: 4,
        contextRefs: [ids.revA, ids.revB],
        contextMaxChars: 12000,
        maxVisits: 2,
      },
      label: 'Fix',
    },
    { id: ids.end, type: 'end', position: at(780), config: {}, label: 'End' },
  ];
  const link = (source: string, target: string, label?: string): WorkflowEdge => ({
    id: newId('edge'),
    source,
    target,
    ...(label === undefined ? {} : { label }),
  });
  const edges: WorkflowEdge[] = [
    link(ids.start, ids.impl),
    link(ids.impl, ids.revA),
    link(ids.impl, ids.revB),
    link(ids.revA, ids.join),
    link(ids.revB, ids.join),
    link(ids.join, ids.cond),
    link(ids.cond, ids.fix, 'true'),
    link(ids.cond, ids.end, 'false'),
    link(ids.fix, ids.revA),
    link(ids.fix, ids.revB),
  ];
  return {
    schemaVersion: CURRENT_SCHEMA_VERSION,
    id: newId('wf'),
    name: 'Demo: Review Loop (max 2 cycles)',
    nodes,
    edges,
  };
}

/**
 * Native commit/PR quick flow: Start → Git status → Git commit → GitHub
 * createPr → End.
 *
 * Previously lived in the removed Changes view; now a first-class workflow
 * builder reachable from the Workflows Samples dialog. Values arrive via
 * workflow inputs (native run-input form), then commit/PR run through
 * Git/GitHub nodes — no AI needed for the commit itself. Git ops render
 * `{{input.*}}` templates (see engine `render_git_op`).
 */
export function createCommitPrWorkflow(repoDir: string, branch: string): Workflow {
  const ids = {
    start: newId('node'),
    status: newId('node'),
    commit: newId('node'),
    pr: newId('node'),
    end: newId('node'),
  };
  const at = (y: number): { x: number; y: number } => ({ x: 80, y });
  return {
    schemaVersion: CURRENT_SCHEMA_VERSION,
    id: newId('wf'),
    name: `Commit + PR (${branch || 'branch'})`,
    inputs: [
      { name: 'commitMessage', label: 'Commit message', required: true },
      { name: 'prTitle', label: 'PR title', required: true },
    ],
    nodes: [
      { id: ids.start, type: 'start', position: at(60), config: {}, label: 'Start' },
      {
        id: ids.status,
        type: 'git',
        position: at(180),
        config: { gitOp: { op: 'status' }, workingDir: repoDir },
        label: 'Check status',
      },
      {
        id: ids.commit,
        type: 'git',
        position: at(300),
        config: {
          gitOp: { op: 'commit', message: '{{input.commitMessage}}' },
          workingDir: repoDir,
        },
        label: 'Commit staged',
      },
      {
        id: ids.pr,
        type: 'github',
        position: at(420),
        config: {
          githubOp: {
            op: 'createPr',
            title: '{{input.prTitle}}',
            body: 'Created from Orchevia.',
            base: 'main',
            head: branch,
            draft: true,
          },
          workingDir: repoDir,
        },
        label: 'Open draft PR',
      },
      { id: ids.end, type: 'end', position: at(540), config: {}, label: 'End' },
    ],
    edges: [
      { id: newId('edge'), source: ids.start, target: ids.status },
      { id: newId('edge'), source: ids.status, target: ids.commit },
      { id: newId('edge'), source: ids.commit, target: ids.pr },
      { id: newId('edge'), source: ids.pr, target: ids.end },
    ],
  };
}

export function isMotif(workflow: Workflow): boolean {
  return workflow.nodes.some(
    (n) => n.type === 'git' && n.config.gitOp?.op === 'activity',
  );
}

/** Mirror the desktop admission checks when starting or scheduling Motif. */
export function validateMotif(
  workflow: Workflow,
  effectiveInputs: Record<string, string>,
): void {
  const motif = workflow.nodes.filter(
    (n) => n.type === 'git' && n.config.gitOp?.op === 'activity',
  );
  if (!motif.length) return;
  for (const key of ['motifGitHub', 'motifWorkflow', 'motifLimit']) {
    if (
      effectiveInputs[key]?.trim() &&
      !workflow.inputs?.some((field) => field.name === key)
    )
      throw new Error('Declare ' + key + ' in the workflow before using it.');
  }
  const history = effectiveInputs.motifWorkflow?.trim();
  if (history && history === workflow.id)
    throw new Error('Choose another workflow for Motif history.');
  const remote = effectiveInputs.motifGitHub?.trim() ?? '';
  if (
    remote &&
    (!/^[a-z\d_.-]{1,100}\/[a-z\d_.-]{1,100}$/i.test(remote) ||
      remote.split('/').some((v) => v === '.' || v === '..'))
  )
    throw new Error('Choose a GitHub repository as owner/repository or leave it blank.');
  const limit = effectiveInputs.motifLimit?.trim() ?? '0';
  if (!/^\+?\d+$/.test(limit) || Number(limit) > 24)
    throw new Error('Set a Motif summary limit from 0 to 24.');
  const agents = workflow.nodes.filter((n) => n.type === 'agent');
  if (motif.length !== 1 || agents.length > 1)
    throw new Error(
      'Use one activity source and at most one summary in a Motif workflow.',
    );
  for (const node of workflow.nodes) {
    const c = node.config;
    if (['start', 'end', 'condition'].includes(node.type) || node === motif[0]) continue;
    if (
      node.type !== 'agent' ||
      c.sessionGroup !== undefined ||
      c.askQuestions ||
      c.secondOpinion !== undefined ||
      c.retry !== undefined ||
      (c.maxVisits ?? 1) !== 1 ||
      c.includeMemory !== false
    )
      throw new Error(
        'Motif allows only a read-only activity check, conditions and one fresh summary without memory, questions or retries.',
      );
  }
}
