import type { RunWorktree } from './run-controls';
import { branchNameProblem, type RunStatus, type Workflow } from './workflow';

const PROJECT_STEPS = ['agent', 'command', 'file', 'git', 'github'];

/** Mirrors `moved` in `crates/core/src/worktree.rs`, without a file system. */
export function moved(
  worktree: RunWorktree,
  dir: string | undefined,
): string | undefined {
  const { repo, path } = worktree;
  const value = dir?.trim() ?? '';
  if (repo === undefined || path === undefined || value === '') return dir;
  if (value === repo) return path;
  return value.startsWith(`${repo}/`) ? path + value.slice(repo.length) : dir;
}

/** The workflow with the repository's folders replaced by the run's worktree. */
export function bindWorktree(workflow: Workflow, worktree?: RunWorktree): Workflow {
  if (worktree?.path === undefined) return workflow;
  const bound = structuredClone(workflow);
  const repoDir = moved(worktree, bound.defaults?.repoDir);
  if (bound.defaults && repoDir !== undefined) bound.defaults.repoDir = repoDir;
  for (const { config } of bound.nodes) {
    const workingDir = moved(worktree, config.workingDir);
    if (workingDir !== undefined) config.workingDir = workingDir;
    const scriptFile = moved(worktree, config.scriptFile);
    if (scriptFile !== undefined) config.scriptFile = scriptFile;
  }
  return bound;
}

/**
 * The branch that a fresh copy starts from. Undefined: the main branch of the
 * server. A branch that a step makes is not on the server yet.
 */
function chosenBranch(workflow: Workflow): string | undefined {
  const chosen = workflow.defaults?.branch?.trim() ?? '';
  const made = workflow.nodes.some(({ type, config }) => {
    if (type !== 'git' || config.gitOp?.op !== 'branchCreate') return false;
    const name = config.gitOp.name.trim();
    return name === '' || name === chosen;
  });
  return chosen === '' || made ? undefined : chosen;
}

/** What is wrong with `defaults.worktreeFresh`. Mirrors `fresh_problem`. */
export function freshProblems(
  workflow: Workflow,
): ['worktree-fresh-alone' | 'git-branch-invalid', string][] {
  if (workflow.defaults?.worktreeFresh !== true) return [];
  if (workflow.defaults.worktree !== true)
    return [
      [
        'worktree-fresh-alone',
        'Only a run with its own copy can start from the newest state on the server. Turn on “Let each run work in its own copy” too.',
      ],
    ];
  const branch = chosenBranch(workflow);
  const problem = branch === undefined ? null : branchNameProblem(branch);
  return problem === null ? [] : [['git-branch-invalid', problem]];
}

const slug = (name: string): string =>
  name
    .replace(/[^\w.]+/g, '-')
    .slice(0, 40)
    .replace(/^[-.]+|[-.]+$/g, '');

/**
 * Where a browser preview run would work. The preview has no file system, so
 * every project folder counts as a repository root.
 */
export function previewWorktree(
  workflow: Workflow,
  runId: string,
  ticket: string,
  root: string,
): RunWorktree | undefined {
  if (workflow.defaults?.worktree !== true) return undefined;
  const filled = (dir?: string): string => dir?.trim() ?? '';
  const project =
    filled(workflow.defaults.repoDir) ||
    // A file can be anywhere, so its folder counts when no other step has one.
    workflow.nodes
      .filter((n) => PROJECT_STEPS.includes(n.type))
      .sort((a, b) => Number(a.type === 'file') - Number(b.type === 'file'))
      .map((n) => filled(n.config.workingDir))
      .find((dir) => dir !== '');
  if ((project === undefined || project === '') && workflow.defaults.worktreeFresh)
    throw new Error(
      'This workflow has no project folder, so a run cannot start from the newest state on the server. Choose the folder of a project that uses Git, or turn off “Start from the newest state on the server” in the settings of the workflow.',
    );
  if (project === undefined || project === '')
    return {
      note: 'This workflow has no project folder, so the run has no worktree of its own.',
    };
  const label = /^[A-Za-z][A-Za-z0-9_]*-\d+$/.test(ticket)
    ? ticket.toUpperCase()
    : slug(workflow.name) || 'run';
  const id = runId
    .replace(/[^A-Za-z0-9]/g, '')
    .toLowerCase()
    .slice(-6);
  const repo = project.replace(/\/+$/, '') || '/';
  const name = slug(repo.split('/').pop() ?? '') || 'repository';
  return {
    repo,
    path: `${root}/Worktrees/${name}/${label}-${id}`,
    owner: runId,
    created: true,
  };
}

/**
 * A run that a step started, without a worktree of its own, works in the one of
 * the nearest run above that has the same repository (`plan_below`).
 */
export function sharedWorktree(
  workflow: Workflow,
  above: readonly RunWorktree[],
): RunWorktree | undefined {
  const there = above.filter((worktree) => hasWorktree(worktree));
  const files = workflow.nodes
    .filter((node) => node.type === 'file')
    .map((node) => node.config.file?.path ?? '');
  const nearest =
    there.find(
      (worktree) =>
        JSON.stringify(bindWorktree(workflow, worktree)) !== JSON.stringify(workflow) ||
        files.some((path) => moved(worktree, path) !== path),
    ) ??
    // The path of a file can also come from the run above.
    (files.length > 0 ? there[0] : undefined);
  if (nearest === undefined) return undefined;
  const split = [
    ...workflow.nodes
      .filter((node) => PROJECT_STEPS.includes(node.type))
      .map((node) => node.config.workingDir),
    workflow.defaults?.repoDir,
  ].find(
    (dir) =>
      dir !== undefined &&
      moved(nearest, dir) === dir &&
      there.some((worktree) => moved(worktree, dir) !== dir),
  );
  if (split !== undefined)
    throw new Error(
      `This workflow works in ${nearest.repo ?? ''} and in ${split.trim()}. The runs above it have a separate worktree for each, and one run can use only one of them. Make a workflow for each folder.`,
    );
  const { kept: _kept, ...worktree } = nearest;
  void _kept;
  return { ...worktree, shared: true };
}

/** The folder is there, as far as the run knows. */
export const hasWorktree = (worktree?: RunWorktree): boolean =>
  worktree?.path !== undefined &&
  worktree.created === true &&
  worktree.removed === undefined;

export interface WorktreeText {
  text: string;
  /** Shown as code after the text: a branch or a folder. */
  code?: string;
  /** After the code. */
  more?: string;
}

/** One plain line about where a run works or worked. */
export function worktreeText(
  worktree: RunWorktree,
  status: RunStatus,
  /** A step of another run started this one. */
  nested = false,
): WorktreeText | null {
  if (worktree.path === undefined)
    return worktree.note === undefined ? null : { text: worktree.note };
  const live = status === 'running' || status === 'paused' || status === 'pending';
  if (worktree.shared === true) {
    if (worktree.created !== true && !live) return null;
    const { removed } = worktree;
    if (removed === undefined)
      return {
        text: `${live ? 'Works' : 'Worked'} in the worktree of the run that started it:`,
        code: worktree.path,
      };
    const text = 'Worked in the worktree of the run that started it, now removed.';
    return removed.branch === undefined
      ? { text }
      : { text: `${text} The work is on branch`, code: removed.branch };
  }
  if (worktree.removed !== undefined) {
    const { branch, commit } = worktree.removed;
    if (commit === undefined) return { text: 'Its worktree folder no longer exists.' };
    return branch === undefined
      ? { text: 'Its worktree was removed. Git has everything that was in it.' }
      : { text: 'Its worktree was removed. The work is on branch', code: branch };
  }
  const code = worktree.path;
  if (live) return { text: 'Works in its own worktree:', code };
  if (worktree.created !== true) return null;
  if (worktree.kept !== undefined)
    return { text: 'Its worktree was kept:', code, more: worktree.kept };
  return status === 'failed'
    ? {
        text: nested
          ? 'Its worktree was kept. Recover the first run to continue here:'
          : 'Its worktree was kept, so you can recover the run:',
        code,
      }
    : { text: 'Its worktree:', code };
}

/** What deleting a run says about the worktree folders it may leave behind. */
export function leavingFolders(folders: readonly string[]): string {
  if (folders.length === 0) return '';
  const shown = folders.slice(0, 3).join(', ');
  const all =
    folders.length > 3 ? `${shown} and ${String(folders.length - 3)} more` : shown;
  return folders.length === 1
    ? ` Its worktree goes too when Git has everything in it. Otherwise the folder stays: ${shown}`
    : ` ${String(folders.length)} worktrees go too when Git has everything in them. Otherwise the folders stay: ${all}`;
}
