import { describe, expect, it } from 'vitest';
import { createDefaultProfile } from './agents';
import { endingOf, failureHelp, failureReason } from './failure-help';
import {
  createEmptyWorkflow,
  type StoredNodeResult,
  type WorkflowNode,
} from './workflow';

const row = (change: Partial<StoredNodeResult>): StoredNodeResult => ({
  id: 1,
  runId: 'r',
  nodeId: 'n',
  status: 'failed',
  stdout: '',
  stderr: '',
  startedAt: '2026-12-24T08:00:00Z',
  ...change,
});
const node = (
  type: WorkflowNode['type'],
  config: WorkflowNode['config'] = {},
): WorkflowNode => ({ id: 'n', type, position: { x: 0, y: 0 }, config });
const claude = { ...createDefaultProfile('claude'), name: 'Writer' };
const help = (
  type: WorkflowNode['type'],
  change: Partial<StoredNodeResult>,
  config?: WorkflowNode['config'],
): ReturnType<typeof failureHelp> =>
  failureHelp(
    { row: row(change), reason: undefined },
    node(type, config),
    claude,
    'linux',
  );

describe('an AI that did not answer', () => {
  const failed = (
    why: string,
    profile = claude,
    config: WorkflowNode['config'] = {},
    more: Record<string, unknown> = {},
  ): ReturnType<typeof failureHelp> =>
    failureHelp(
      {
        row: row({ structuredJson: JSON.stringify({ noAnswer: { why }, ...more }) }),
        reason: undefined,
      },
      node('agent', config),
      profile,
      'linux',
    );

  it.each([
    ['notInstalled', /is not on this computer/],
    ['signedOut', /Writer is signed out/],
    ['planLimit', /limit of your AI plan/],
    ['noCredit', /no credit left/],
    ['noKey', /did not accept the sign-in/],
    ['noModel', /cannot use its model/],
    ['busy', /too busy/],
    ['unreachable', /connection did not work/],
  ])('says what is wrong for %s, and offers another AI', (why, title) => {
    const found = failed(why);
    expect(found.title).toMatch(title);
    expect(found.second).toContain('when Writer does not answer');
  });

  it('says when the maker stopped the model', () => {
    const old = { ...claude, model: 'claude-sonnet-4-5' };
    const stdout = 'There is an issue with the selected model (claude-sonnet-4-5).';
    const saying = (
      change: Partial<StoredNodeResult>,
      profile = old,
    ): ReturnType<typeof failureHelp> => {
      const structuredJson = JSON.stringify({ noAnswer: { why: 'noModel' } });
      const ending = { row: row({ structuredJson, ...change }), reason: undefined };
      return failureHelp(ending, node('agent'), profile, 'linux');
    };
    expect(saying({ stdout })).toMatchObject({
      title: 'The AI model Claude Sonnet 4.5 is not there any more.',
      advice: expect.stringContaining('stopped it on November 30, 2026') as string,
      open: { view: 'agents' },
    });
    // The AI had another model then, or this one was still there on that day.
    for (const found of [
      saying({ stdout }, { ...claude, model: 'sonnet' }),
      saying({ stdout: 'There is an issue with the selected model (my-model).' }),
      saying({ stdout, startedAt: '2026-11-02T08:00:00Z' }),
    ])
      expect(found.title).toMatch(/cannot use its model/);
  });

  it('offers no other AI where one is chosen or none can help', () => {
    expect(failed('planLimit', { ...claude, secondChoice: 'x' }).second).toBeUndefined();
    expect(failed('planLimit', claude, { sessionGroup: 'g' }).second).toBeUndefined();
    const one = { id: 'a', name: 'A' };
    const standsIn = { why: 'busy', first: one, by: one };
    expect(failed('planLimit', claude, {}, { standsIn }).second).toBeUndefined();
    // Without the mark it may have done something before.
    expect(help('agent', { stderr: 'usage limit reached' }).second).toBeUndefined();
  });
});

describe('why a step failed', () => {
  it.each([
    ['approval', { status: 'rejected' }, /declined/, true],
    [
      'agent',
      { error: 'Not logged in · Please run /login' },
      /Writer is signed out/,
      true,
    ],
    ['agent', { stderr: "You've hit your usage limit" }, /limit of your AI plan/, true],
    ['agent', { error: 'There is no credit left with OpenAI.' }, /no credit left/, true],
    ['http', { error: 'api.test answered 401 Unauthorized.' }, /did not accept/, true],
    ['http', { error: 'api.test answered 404 Not Found.' }, /nothing at this/, false],
    ['http', { error: 'api.test answered 429 Too Many.' }, /too many requests/, true],
    ['command', { error: 'Working directory does not exist: /a b' }, /folder/, true],
    ['command', { stderr: 'sh: 1: jq: command not found' }, /program/, false],
    ['command', { stderr: 'write: No space left on device' }, /disk/, true],
    ['agent', { error: 'Missing variables: input.city' }, /not there/, false],
    ['workflow', { error: 'Item 2 failed.' }, /started has failed/, false],
    [
      'agent',
      { error: 'The AI stopped before its work was complete (error_max_turns).' },
      /stopped before it was done/,
      false,
    ],
    ['agent', { error: 'Something new' }, /AI did not finish/, false],
    ['command', { error: 'Command exited with status 2.' }, /command ended/, false],
  ] as const)(
    'names the cause of a failed %s step: %o',
    (type, change, title, outside) => {
      const found = help(type, change);
      expect(found.title).toMatch(title);
      expect(found.outside).toBe(outside);
    },
  );

  it('gives a step that ran out of time twice as much, up to the most there is', () => {
    const stopped = (seconds: number): ReturnType<typeof failureHelp> =>
      help('command', {
        stderr: `half\nCommand timed out after ${String(seconds)}s and was killed.`,
      });
    expect(stopped(600)).toMatchObject({
      advice:
        'It was stopped after 10 minutes. Give it more time, or make its task smaller.',
      fix: { label: 'Give it 20 minutes', config: { timeoutSecs: 1200 } },
    });
    expect(stopped(20).fix?.config).toEqual({ timeoutSecs: 300 });
    expect(stopped(30_000).fix?.config).toEqual({ timeoutSecs: 43_200 });
    expect(stopped(43_200).fix).toBeUndefined();
  });

  it('repeats by itself only what reads, and only when that was not chosen before', () => {
    const lost = { error: 'news.test did not answer in time.' };
    const get = { http: { url: 'https://news.test' } };
    expect(help('http', lost, get).fix?.config).toEqual({
      retry: { maxAttempts: 3, delayMs: 10_000 },
    });
    expect(
      help('http', lost, { ...get, retry: { maxAttempts: 2, delayMs: 0 } }).fix,
    ).toBeUndefined();
    // A workflow can say that it only reads, and send all the same.
    const post = { http: { url: 'https://example.com', method: 'post' as const } };
    expect(help('http', lost, { ...post, onlyReads: true }).fix).toBeUndefined();
    for (const config of [
      { http: { url: 'https://news.test', method: 'post' as const } },
      { ...get, publishes: true },
      { http: { url: 'https://news.test/sendMessage?text=Hi' } },
      // Only the run knows what these do.
      { http: { url: 'https://news.test/{{input.what}}' } },
      { http: { url: 'https://news.test/list?action={{input.what}}' } },
    ])
      expect(help('http', lost, config).fix).toBeUndefined();
    const search = { http: { url: 'https://news.test/list?q={{input.words}}' } };
    expect(help('http', lost, search).fix).toBeDefined();
    expect(help('command', { stderr: 'connection refused' }).fix).toBeUndefined();
  });

  it('says that a run ended between two steps', () => {
    const stopped = (reason?: string): string =>
      failureHelp({ row: undefined, reason }, undefined, undefined, null).title;
    expect(stopped()).toBe('The run stopped before it was done.');
    expect(stopped('Orchevia closed while this run was in progress.')).toBe(stopped());
    expect(
      stopped('The terminal command that did this run stopped before it finished.'),
    ).toBe(stopped());
    expect(stopped('Worker task panicked: x')).toBe('The run could not go on.');
    expect(stopped("Loop limit exceeded at 'fix' (max 3 visits).")).toMatch(/not good/);
  });

  it('finds the step behind the row that closes a run', () => {
    const rows = (reason: string): StoredNodeResult[] => [
      row({ id: 1, nodeId: 'test', error: 'x' }),
      row({ id: 2, nodeId: '__feedback' }),
      row({ id: 3, nodeId: 'run', error: reason }),
    ];
    const only = "'Test' failed, and no way is set for that.";
    expect(endingOf(null, rows(only))).toMatchObject({ row: { id: 1 } });
    expect(endingOf(null, rows(only)).reason).toBeUndefined();
    expect(endingOf(null, rows('Loop limit.')).reason).toBe('Loop limit.');
    // A step can have this name too.
    const own = createEmptyWorkflow('Own');
    own.nodes.push({ ...node('command'), id: 'run' });
    expect(endingOf(own, rows('x'))).toMatchObject({ row: { id: 3 } });
  });

  it('does not take the work of a command for the state of an AI plan', () => {
    expect(
      help('command', { stdout: 'wrote docs about /login and rate limit' }).title,
    ).toBe('The command ended with a problem.');
  });

  it('shows the last lines where the reason is only a number', () => {
    expect(
      failureReason(
        row({ error: 'Command exited with status 2.', stderr: 'no such ticket' }),
      ),
    ).toBe('Command exited with status 2.\nno such ticket');
    expect(failureReason(row({ error: 'The page is gone.', stdout: 'x' }))).toBe(
      'The page is gone.',
    );
    expect(failureReason(row({ stdout: 'last words\n' }))).toBe('last words');
  });
});
