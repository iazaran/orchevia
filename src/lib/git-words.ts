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
  const branch = (name: string): string => name.trim() || 'of the workflow';
  switch (op.op) {
    case 'branchCreate':
      return `Make the branch ${branch(op.name)}`;
    case 'checkout':
      return `Switch to the branch ${branch(op.name)}`;
    case 'stage':
      return `For the commit: ${op.paths?.join(', ') || 'no files chosen yet'}`;
    case 'commit':
      return `Commit: ${op.message || 'no message yet'}`;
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
  const pull = (number: number | undefined): string =>
    (number ?? 0) > 0 ? `pull request #${String(number)}` : 'the pull request';
  const issue = (number: number | undefined): string =>
    (number ?? 0) > 0 ? `issue #${String(number)}` : 'the issue of the run';
  switch (op.op) {
    case 'listPrs':
      return `List pull requests (${op.state ?? 'open'})`;
    case 'prDetails':
      return `Read ${pull(op.number)}`;
    case 'prFiles':
      return `List the changed files of ${pull(op.number)}`;
    case 'prChecks':
      return `See the checks of ${pull(op.number)}`;
    case 'createPr':
      return `Open a ${op.draft === true ? 'draft ' : ''}pull request: ${op.title || 'no title yet'} (${op.head.trim() || 'the branch of the workflow'} → ${op.base})`;
    case 'postComment':
      return `Comment on ${pull(op.number)}`;
    case 'waitChecks':
      return (op.number ?? 0) > 0
        ? `Wait until the checks of ${pull(op.number)} are done`
        : GITHUB_WORDS.waitChecks;
    case 'runWorkflow':
      return `Start ${op.workflow || 'a workflow'} of GitHub Actions${op.ref ? ` on ${op.ref}` : ''}`;
    case 'issueDetails':
      return `Read ${issue(op.number)}`;
    case 'listIssues':
      return `List issues (${op.state ?? 'open'})`;
    case 'commentIssue':
      return `Comment on ${issue(op.number)}`;
    default:
      return GITHUB_WORDS[op.op];
  }
}
