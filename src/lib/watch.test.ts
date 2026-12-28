import { describe, expect, it } from 'vitest';
import cases from '../test/watchers.json';
import { createDefaultProfile, type AgentProfile } from './agents';
import { createEmptyWorkflow } from './workflow';
import { __setMockBackendForTests } from './backend';
import {
  automationTriggerInputs,
  prepareWatcherSave,
  resolveAutomationInputs,
  validateWatcher,
  validateWatcherScope,
  watcherNextCheck,
  type Watcher,
} from './scheduler';
import { MAIL_SERVICES, mailRefused, mailServiceOf } from './mail-services';
import { completeAddress, everyText, intervalChoices } from './watch-kinds';
import {
  branchProblem,
  labelProblem,
  mentions,
  outsideText,
  patternProblem,
  safeEventValue,
  safeValue,
  watchedAddressProblem,
  wordsProblem,
} from './watch';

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

  it('treats texts of others the same', () => {
    for (const [text = '', wanted] of cases.texts) {
      expect(outsideText(text)).toBe(wanted);
      expect(safeEventValue('mailText', outsideText(text))).toBe(true);
    }
    // Words of a mail may hold this, its ids may not.
    expect(
      ['mailText', 'mailId', 'mailThread'].map((n) => safeEventValue(n, 'a; b')),
    ).toEqual([true, false, false]);
    for (const [link, safe] of cases.links)
      expect([link, safeEventValue('entryUrl', String(link))]).toEqual([link, safe]);
    for (const [text, words, found] of cases.words)
      expect(mentions(String(text), String(words))).toBe(found);
    for (const [words = '', message] of cases.badWords)
      expect(wordsProblem(words)).toBe(message);
    expect(cases.addresses.map(watchedAddressProblem)).toEqual([null, null, null]);
    expect(cases.badAddresses.filter((a) => watchedAddressProblem(a) === null)).toEqual(
      [],
    );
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

  it('starts with the newest one only at a first check', () => {
    const page = prepareWatcherSave(
      watcher({
        kind: 'newEntry',
        address: 'https://example.org/feed',
        startWithNewest: true,
        enabled: true,
      }),
    );
    const { startWithNewest: _done, ...rest } = page;
    const checked = { ...rest, lastCheckedAt: '2026-12-28T09:00:00Z' };
    const newest = (now: Watcher, stored: Watcher): boolean =>
      prepareWatcherSave(now, stored).startWithNewest === true;
    // The page still shows it as it was before the first check.
    expect(newest(page, checked)).toBe(false);
    expect(newest({ ...page, enabled: false }, checked)).toBe(false);
    // Then the person can choose it once more, also before it is on again.
    const paused = { ...checked, enabled: false };
    expect(newest(page, paused)).toBe(true);
    expect(newest({ ...page, enabled: false }, paused)).toBe(true);
    expect(newest(page, page)).toBe(true);
    expect(newest({ ...page, address: 'https://example.org/other' }, checked)).toBe(true);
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
      expect.stringContaining('works in another folder'),
    ]);
  });
});

it('looks at the folder of a second choice too (Rust place_of)', () => {
  const [here, there] = ['/work/here', '/work/there'];
  const workflow = createEmptyWorkflow('Watch');
  const step = {
    id: 'think',
    type: 'agent' as const,
    position: { x: 0, y: 0 },
    config: { agentProfileId: 'first' },
  };
  const ai = (id: string, workingDir?: string, secondChoice?: string): AgentProfile => ({
    ...createDefaultProfile('claude'),
    id,
    workingDirMode: workingDir === undefined ? 'node' : 'profile',
    ...(workingDir !== undefined && { workingDir }),
    ...(secondChoice !== undefined && { secondChoice }),
  });
  const fits = (
    first: AgentProfile,
    second: AgentProfile,
    ofStep?: string,
    ofWorkflow?: string,
  ): boolean =>
    validateWatcherScope(
      {
        ...workflow,
        nodes: [
          {
            ...step,
            config: {
              ...step.config,
              ...(ofStep !== undefined && { workingDir: ofStep }),
            },
          },
        ],
        defaults: { ...(ofWorkflow !== undefined && { repoDir: ofWorkflow }) },
      },
      watcher({ kind: 'reviewRequested', repoDir: here }),
      [first, second],
    ).length === 0;
  expect(fits(ai('first'), ai('second', there), here)).toBe(true);
  expect(fits(ai('first', undefined, 'second'), ai('second', there), here)).toBe(false);
  expect(fits(ai('first', undefined, 'second'), ai('second', here), here)).toBe(true);
  expect(fits(ai('first', here, 'second'), ai('second'), here)).toBe(true);
  expect(fits(ai('first', here, 'second'), ai('second'), there)).toBe(false);
  expect(fits(ai('first', here, 'second'), ai('second'), undefined, there)).toBe(false);
  // Without a folder of its own, an AI works in the folder of the workflow.
  expect(fits(ai('first'), ai('second'), undefined, there)).toBe(false);
  expect(fits(ai('first'), ai('second'), undefined, here)).toBe(true);
  expect(fits(ai('first'), ai('second'), here, there)).toBe(true);
});

describe('what people see', () => {
  it('says how often in words', () => {
    expect([30, 60, 90, 300, 3600, 86_400, 172_800].map(everyText)).toEqual([
      '30 seconds',
      '1 minute',
      '90 seconds',
      '5 minutes',
      '1 hour',
      '1 day',
      '2 days',
    ]);
    expect(intervalChoices('newMail', 90).slice(0, 3)).toEqual([60, 90, 300]);
    expect(intervalChoices('newEntry', 900)[0]).toBe(300);
  });

  it('completes an address only when it is one', () => {
    expect(completeAddress(' blog.example.com/a ')).toBe('https://blog.example.com/a');
    expect(completeAddress('http://a.example')).toBe('http://a.example');
    expect(completeAddress('my blog')).toBe('my blog');
  });

  it('knows mail servers by the address', () => {
    expect(mailServiceOf('Ana@GMAIL.com')?.host).toBe('imap.gmail.com');
    expect(mailServiceOf('gmail.com')).toBeUndefined();
    expect(mailServiceOf('me@hotel.example')).toBeUndefined();
    expect(mailRefused('me@hotmail.com')).toContain('Outlook or Microsoft 365');
    expect(mailRefused('me@pm.me')).toContain('Forward');
    expect(mailRefused('me@work.example', 'outlook.office365.com')).toContain('365');
    expect(mailRefused('me@gmail.com', 'imap.gmail.com')).toBeNull();
    const domains = MAIL_SERVICES.flatMap((service) => service.domains);
    expect(new Set(domains).size).toBe(domains.length);
  });

  it('waits less when more was found than could start', () => {
    const at = new Date(Date.UTC(2026, 0, 1)).toISOString();
    const next = (more: boolean): string | undefined =>
      watcherNextCheck(watcher({ lastCheckedAt: at, checkIntervalSecs: 600, more }));
    expect(next(true)).toBe('2026-01-01T00:00:30.000Z');
    expect(next(false)).toBe('2026-01-01T00:10:00.000Z');
  });

  it('refuses a script that would run the words of others', () => {
    const workflow = createEmptyWorkflow('Shell');
    workflow.nodes.push({
      id: 'sh',
      type: 'command',
      position: { x: 0, y: 0 },
      config: { executable: 'bash', args: ['-c', 'open {{input.entryUrl}}'] },
    });
    const issues = (kind: Watcher['kind']): string[] =>
      validateWatcherScope(workflow, watcher({ kind, repoDir: '' }), []);
    expect(issues('newEntry')[0]).toContain("Step 'sh': The script of this step holds");
    expect(issues('newMail')).toEqual([]);
  });
});
