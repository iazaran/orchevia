import { expect, it } from 'vitest';
import {
  createEmptyWorkflow,
  setWorkflowDefaults,
  setWorkflowWorktree,
  type Workflow,
} from './workflow';
import {
  bindWorktree,
  hasWorktree,
  leavingFolders,
  previewWorktree,
  moved,
  sharedWorktree,
  worktreeText,
} from './worktree';

const project = (): Workflow => {
  const workflow = setWorkflowDefaults(createEmptyWorkflow('Fix a bug'), '/code/app', '');
  workflow.nodes.push(
    {
      id: 'sub',
      type: 'command',
      position: { x: 0, y: 0 },
      config: { workingDir: '/code/app/web', scriptFile: '/code/app/run.sh' },
    },
    {
      id: 'other',
      type: 'command',
      position: { x: 0, y: 0 },
      config: { workingDir: '/code/app-two' },
    },
  );
  return workflow;
};

it('keeps the separate worktree when another workflow default changes', () => {
  const on = setWorkflowWorktree(project(), true);
  expect(setWorkflowDefaults(on, '/code/new', 'main').defaults).toEqual({
    repoDir: '/code/new',
    branch: 'main',
    worktree: true,
    language: 'automatic',
  });
  expect(setWorkflowWorktree(on, false).defaults).toEqual({
    repoDir: '/code/app',
    language: 'automatic',
  });
});

it('starts from the newest state only together with a copy', () => {
  const fresh = setWorkflowWorktree(project(), true, true);
  expect(fresh.defaults).toMatchObject({ worktree: true, worktreeFresh: true });
  // Another folder keeps the choice, and no copy ends it.
  expect(setWorkflowDefaults(fresh, '/code/new', '').defaults?.worktreeFresh).toBe(true);
  expect(setWorkflowWorktree(fresh, true).defaults).not.toHaveProperty('worktreeFresh');
  expect(setWorkflowWorktree(fresh, false, true).defaults).toEqual({
    repoDir: '/code/app',
    language: 'automatic',
  });
  expect(previewWorktree(fresh, 'run-1', '', '/work')?.repo).toBe('/code/app');
  // Such a run would work somewhere else, and with an old state.
  const nowhere = setWorkflowWorktree(createEmptyWorkflow('Notes'), true, true);
  expect(() => previewWorktree(nowhere, 'run-1', '', '/work')).toThrow(
    'has no project folder',
  );
});

it('plans a worktree only when the workflow asks for one', () => {
  expect(previewWorktree(project(), 'run-1', '', '/work')).toBeUndefined();
  const on = setWorkflowWorktree(project(), true);
  expect(previewWorktree(on, 'run-mock-12', 'dev-7', '/work')).toEqual({
    repo: '/code/app',
    path: '/work/Worktrees/app/DEV-7-mock12',
    owner: 'run-mock-12',
    created: true,
  });
  expect(previewWorktree(on, 'run-mock-12', '', '/work')?.path).toBe(
    '/work/Worktrees/app/Fix-a-bug-mock12',
  );
  const nowhere = setWorkflowWorktree(createEmptyWorkflow('Notes'), true);
  expect(previewWorktree(nowhere, 'run-1', '', '/work')?.path).toBeUndefined();
});

it('moves only the folders of the repository into the worktree', () => {
  const workflow = project();
  const bound = bindWorktree(workflow, { repo: '/code/app', path: '/work/wt' });
  expect(bound.defaults?.repoDir).toBe('/work/wt');
  expect(bound.nodes.find((n) => n.id === 'sub')?.config).toMatchObject({
    workingDir: '/work/wt/web',
    scriptFile: '/work/wt/run.sh',
  });
  expect(bound.nodes.find((n) => n.id === 'other')?.config.workingDir).toBe(
    '/code/app-two',
  );
  expect(workflow.defaults?.repoDir).toBe('/code/app');
  expect(bindWorktree(workflow, { note: 'Not a Git repository.' })).toBe(workflow);
});

it('says where a run works and what became of the folder', () => {
  const worktree = { repo: '/code/app', path: '/work/wt', owner: 'r', created: true };
  expect(worktreeText({ note: 'Not a repository.' }, 'running')).toEqual({
    text: 'Not a repository.',
  });
  expect(worktreeText(worktree, 'running')?.code).toBe('/work/wt');
  expect(worktreeText(worktree, 'failed')?.text).toContain('recover the run');
  expect(worktreeText({ ...worktree, kept: 'Files changed.' }, 'succeeded')).toEqual({
    text: 'Its worktree was kept:',
    code: '/work/wt',
    more: 'Files changed.',
  });
  const removed = {
    ...worktree,
    removed: { at: '2026-12-22T00:00:00Z', branch: 'fix/a', commit: 'abc' },
  };
  expect(worktreeText(removed, 'succeeded')?.code).toBe('fix/a');
  expect(hasWorktree(worktree)).toBe(true);
  expect(hasWorktree(removed)).toBe(false);
  expect(hasWorktree(undefined)).toBe(false);
});

it('shares the worktree of the run above when the folders match', () => {
  const above = {
    repo: '/code/app',
    path: '/work/wt',
    owner: 'top',
    created: true,
    kept: 'Files changed.',
  };
  const shared = sharedWorktree(project(), [above]);
  expect(shared).toEqual({
    repo: '/code/app',
    path: '/work/wt',
    owner: 'top',
    created: true,
    shared: true,
  });
  expect(sharedWorktree(project(), [])).toBeUndefined();
  expect(sharedWorktree(project(), [{ ...above, repo: '/code/other' }])).toBeUndefined();
  expect(sharedWorktree(createEmptyWorkflow('Notes'), [above])).toBeUndefined();
  const removed = { at: '2026-12-22T00:00:00Z', branch: 'fix/a', commit: 'abc' };
  expect(sharedWorktree(project(), [{ ...above, removed }])).toBeUndefined();
  // One further up counts when the nearest is of another repository, and one
  // run cannot use two of them.
  const other = { ...above, repo: '/code/app-two', path: '/work/two' };
  const alone = project();
  alone.nodes = alone.nodes.filter((node) => node.config.workingDir !== '/code/app-two');
  expect(sharedWorktree(alone, [other, above])?.path).toBe('/work/wt');
  expect(() => sharedWorktree(project(), [other, above])).toThrow(
    'Make a workflow for each folder',
  );

  // A File step can also get its path from the run above.
  const files = createEmptyWorkflow('Notes');
  files.nodes.push({
    id: 'read',
    type: 'file',
    position: { x: 0, y: 0 },
    config: { file: { action: 'read', path: '/code/app/a.txt' } },
  });
  expect(sharedWorktree(files, [other, above])?.path).toBe('/work/wt');
  expect(moved(above, '/code/app/a.txt')).toBe('/work/wt/a.txt');

  if (shared === undefined) throw new Error('not shared');
  expect(worktreeText(shared, 'running', true)?.text).toMatch(
    /^Works in the worktree of/,
  );
  expect(worktreeText(shared, 'failed', true)).toEqual({
    text: 'Worked in the worktree of the run that started it:',
    code: '/work/wt',
  });
  expect(worktreeText({ ...shared, removed }, 'succeeded', true)?.code).toBe('fix/a');
  expect(worktreeText(above, 'failed', true)?.text).toBe('Its worktree was kept:');
  const { kept, ...own } = above;
  expect(kept).toBeDefined();
  expect(worktreeText(own, 'failed', true)?.text).toContain('Recover the first run');
});

it('names the folders that a deleted run may leave', () => {
  expect(leavingFolders([])).toBe('');
  expect(leavingFolders(['/a'])).toMatch(/^ Its worktree goes too .* stays: \/a$/);
  expect(leavingFolders(['/a', '/b', '/c', '/d', '/e'])).toMatch(
    /^ 5 worktrees go too .* stay: \/a, \/b, \/c and 2 more$/,
  );
});
