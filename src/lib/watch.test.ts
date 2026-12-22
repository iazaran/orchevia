import { describe, expect, it } from 'vitest';
import cases from '../test/watchers.json';
import { createEmptyWorkflow } from './workflow';
import { __setMockBackendForTests } from './backend';
import {
  automationTriggerInputs,
  prepareWatcherSave,
  resolveAutomationInputs,
  validateWatcher,
  watcherNextCheck,
  type Watcher,
} from './scheduler';
import { branchProblem, labelProblem, patternProblem, safeValue } from './watch';

const watcher = (patch: Partial<Watcher>): Watcher => ({
  id: 'w',
  name: 'W',
  workflowId: 'wf',
  kind: 'folderChanged',
  repoDir: '/in',
  enabled: true,
  checkIntervalSecs: 60,
  ...patch,
});

/** The desktop core reads the same cases (`watch_tests.rs`). */
describe('shared watcher rules', () => {
  it('accepts and refuses the same values', () => {
    expect(cases.safe.filter((value) => !safeValue(value))).toEqual([]);
    expect(cases.unsafeValues.filter(safeValue)).toEqual([]);
    expect(cases.branches.filter((name) => branchProblem(name) !== null)).toEqual([]);
    expect(cases.badBranches.filter((name) => branchProblem(name) === null)).toEqual([]);
    expect(cases.badLabels.filter((label) => labelProblem(label) === null)).toEqual([]);
    for (const [pattern = '', message] of cases.badPatterns)
      expect(patternProblem(pattern)).toBe(message);
    for (const [, pattern] of cases.matches)
      expect(patternProblem(String(pattern))).toBeNull();
  });

  it('refuses the same watchers with the same words', () => {
    for (const [raw, errors] of cases.watchers)
      expect(validateWatcher(raw as Watcher)).toEqual(errors);
  });
});

describe('newer watcher kinds', () => {
  it('names the inputs each event fills', () => {
    const workflow = createEmptyWorkflow('Sort');
    const names = (patch: Partial<Watcher>): string[] =>
      Object.keys(automationTriggerInputs(workflow, watcher(patch))).slice(5);
    expect(names({})).toEqual(['filePaths']);
    expect(names({ kind: 'newIssue' })).toEqual(['issueNumber', 'issueUrl']);
    expect(names({ kind: 'checksFailed', branch: 'main' })).toEqual([
      'branch',
      'headSha',
      'failedCount',
    ]);
    expect(names({ kind: 'checksFailed' })).toEqual([
      'branch',
      'prNumber',
      'prHeadSha',
      'headSha',
      'failedCount',
    ]);
    workflow.inputs = [{ name: 'filePath', required: true }];
    const start = workflow.nodes[0];
    if (start === undefined) throw new Error('no start');
    workflow.nodes = [
      start,
      { ...start, id: 'read', type: 'command', config: { args: ['{{input.filePath}}'] } },
    ];
    workflow.edges = [{ id: 'e', source: start.id, target: 'read' }];
    expect(names({})).toEqual(['filePath']);
    // The path arrives with the event, so enabling does not ask for it.
    expect(resolveAutomationInputs(workflow, watcher({})).filePath).toBeUndefined();
    expect(
      resolveAutomationInputs(workflow, watcher({}), { filePath: '/in/a.txt' }).filePath,
    ).toBe('/in/a.txt');
  });

  it('refuses event values as the desktop app does', () => {
    const workflow = createEmptyWorkflow('Sort');
    workflow.inputs = [{ name: 'filePaths' }];
    const resolve = (filePaths: string): Record<string, string> =>
      resolveAutomationInputs(workflow, watcher({}), { filePaths });
    expect(resolve('["/in/a.txt"]')).toMatchObject({ filePaths: '["/in/a.txt"]' });
    for (const bad of ['not-json', '"/in/a.txt"', '["/in/a;b.txt"]', '[1]'])
      expect(() => resolve(bad), bad).toThrow('not safe in a workflow');
  });

  it('checks a folder more often than GitHub', () => {
    const lastCheckedAt = '2026-03-04T10:00:00.000Z';
    const next = (kind: Watcher['kind']): string | undefined =>
      watcherNextCheck(watcher({ kind, lastCheckedAt, checkIntervalSecs: 1 }));
    expect(next('folderChanged')).toBe('2026-03-04T10:00:30.000Z');
    expect(next('newIssue')).toBe('2026-03-04T10:05:00.000Z');
  });

  it('keeps only what the kind uses and starts over when that changes', () => {
    const saved = prepareWatcherSave(
      watcher({
        kind: 'newIssue',
        branch: 'main',
        label: ' bug ',
        pattern: '',
        prNumber: 3,
      }),
    );
    expect(saved).toEqual({
      ...watcher({ kind: 'newIssue' }),
      label: 'bug',
    });
    const checked = {
      ...saved,
      lastCheckedAt: '2026-03-04T10:00:00Z',
      lastResult: 'quiet',
    };
    expect(prepareWatcherSave({ ...saved, label: 'bug ' }, checked).lastResult).toBe(
      'quiet',
    );
    expect(
      prepareWatcherSave({ ...saved, label: 'docs' }, checked).lastCheckedAt,
    ).toBeUndefined();
  });

  it('lets a folder watcher run a workflow that works elsewhere', async () => {
    localStorage.clear();
    const backend = __setMockBackendForTests();
    const workflow = createEmptyWorkflow('Sort');
    workflow.defaults = { repoDir: '/somewhere/else' };
    const start = workflow.nodes[0];
    if (start === undefined) throw new Error('no start');
    workflow.nodes.push({ ...start, id: 'git', type: 'git', config: {} });
    await backend.saveWorkflow(workflow);
    const draft = watcher({ workflowId: workflow.id, pattern: ' *.pdf ' });
    expect(await backend.watcherScopeIssues(draft)).toEqual([]);
    expect((await backend.saveWatcher(draft)).pattern).toBe('*.pdf');
    await expect(
      backend.saveWatcher({ ...draft, repoDir: "/home/ana/Bob's" }),
    ).rejects.toThrow('not safe in a workflow');
    expect(await backend.watcherScopeIssues({ ...draft, kind: 'newIssue' })).toEqual([
      expect.stringContaining('does not match workflow node'),
    ]);
  });
});
