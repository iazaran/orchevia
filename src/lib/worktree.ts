import type { RunWorktree } from './run-controls';
import type { RunStatus, Workflow } from './workflow';

/** Mirrors `moved` in `crates/core/src/worktree.rs`, without a file system. */
function moved(worktree: RunWorktree, dir: string | undefined): string | undefined {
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
    workflow.nodes
      .filter((n) => ['agent', 'command', 'git', 'github'].includes(n.type))
      .map((n) => filled(n.config.workingDir))
      .find((dir) => dir !== '');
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
): WorktreeText | null {
  if (worktree.path === undefined)
    return worktree.note === undefined ? null : { text: worktree.note };
  if (worktree.removed !== undefined) {
    const { branch, commit } = worktree.removed;
    if (commit === undefined) return { text: 'Its worktree folder no longer exists.' };
    return branch === undefined
      ? { text: 'Its worktree was removed. Git has everything that was in it.' }
      : { text: 'Its worktree was removed. The work is on branch', code: branch };
  }
  const code = worktree.path;
  if (status === 'running' || status === 'paused' || status === 'pending')
    return { text: 'Works in its own worktree:', code };
  if (worktree.created !== true) return null;
  if (worktree.kept !== undefined)
    return { text: 'Its worktree was kept:', code, more: worktree.kept };
  return status === 'failed'
    ? {
        text: 'Its worktree was kept, so you can recover the run:',
        code,
      }
    : { text: 'Its worktree:', code };
}
