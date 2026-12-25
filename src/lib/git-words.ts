/** What the steps of Git and GitHub do, in the words of a person (v1.2.0). */
import type { GitHubOp, GitOp } from './workflow';

export const GIT_WORDS: Record<GitOp['op'], string> = {
  status: 'See which files changed',
  diffSummary: 'Sum up the changes',
  activity: 'Read the newest commits',
  branchCreate: 'Make a new branch',
  checkout: 'Switch to a branch',
  stage: 'Choose files for the commit',
  commit: 'Save the chosen files as a commit',
  worktreeAdd: 'Make a separate copy (worktree)',
  worktreeRemove: 'Remove a separate copy (worktree)',
  worktreeList: 'List the separate copies (worktrees)',
  remotes: 'See where the project is online (remotes)',
};

export const GITHUB_WORDS: Record<GitHubOp['op'], string> = {
  prStatus: 'See the pull request of the branch',
  listPrs: 'List pull requests',
  prDetails: 'Read a pull request',
  prFiles: 'List the changed files of a pull request',
  prChecks: 'See the checks of a pull request',
  createPr: 'Open a pull request',
  postComment: 'Comment on a pull request',
  waitChecks: 'Wait until the checks are done',
  runWorkflow: 'Start a workflow of GitHub Actions',
  issueDetails: 'Read an issue',
  listIssues: 'List issues',
  commentIssue: 'Comment on an issue',
};

const NOT_CHOSEN = 'Nothing chosen yet';

/** One line for a step, with what it works on. */
export function gitText(op: GitOp | undefined): string {
  if (op === undefined) return NOT_CHOSEN;
  switch (op.op) {
    case 'branchCreate':
      return op.name.trim() === ''
        ? 'Make the branch of the workflow'
        : `Make the branch ${op.name.trim()}`;
    case 'checkout':
      return op.name.trim() === ''
        ? 'Switch to the branch of the workflow'
        : `Switch to the branch ${op.name.trim()}`;
    case 'stage':
      return (op.paths ?? []).length === 0
        ? 'For the commit: no files chosen yet'
        : `For the commit: ${(op.paths ?? []).join(', ')}`;
    case 'commit':
      return op.message === '' ? 'Commit: no message yet' : `Commit: ${op.message}`;
    case 'worktreeAdd':
      return `Make a separate copy in ${op.path || '…'}`;
    case 'worktreeRemove':
      return `Remove the separate copy in ${op.path || '…'}`;
    default:
      return GIT_WORDS[op.op];
  }
}

export function githubText(op: GitHubOp | undefined): string {
  if (op === undefined) return NOT_CHOSEN;
  // With a number it is that one, else the one of the run.
  const n = 'number' in op && (op.number ?? 0) > 0 ? String(op.number) : '';
  switch (op.op) {
    case 'listPrs':
      return `List pull requests (${op.state ?? 'open'})`;
    case 'prDetails':
      return n === '' ? 'Read the pull request' : `Read pull request #${n}`;
    case 'prFiles':
      return n === ''
        ? 'List the changed files of the pull request'
        : `List the changed files of pull request #${n}`;
    case 'prChecks':
      return n === ''
        ? 'See the checks of the pull request'
        : `See the checks of pull request #${n}`;
    case 'createPr': {
      const title = op.title || 'no title yet';
      const label = op.head.trim() || 'the branch of the workflow';
      return op.draft === true
        ? `Open a draft pull request: ${title} (${label} → ${op.base})`
        : `Open a pull request: ${title} (${label} → ${op.base})`;
    }
    case 'postComment':
      return n === '' ? 'Comment on the pull request' : `Comment on pull request #${n}`;
    case 'waitChecks':
      return n === ''
        ? GITHUB_WORDS.waitChecks
        : `Wait until the checks of pull request #${n} are done`;
    case 'runWorkflow': {
      const name = op.workflow || 'a workflow';
      return op.ref
        ? `Start ${name} of GitHub Actions on ${op.ref}`
        : `Start ${name} of GitHub Actions`;
    }
    case 'issueDetails':
      return n === '' ? 'Read the issue of the run' : `Read issue #${n}`;
    case 'listIssues':
      return `List issues (${op.state ?? 'open'})`;
    case 'commentIssue':
      return n === '' ? 'Comment on the issue of the run' : `Comment on issue #${n}`;
    default:
      return GITHUB_WORDS[op.op];
  }
}
