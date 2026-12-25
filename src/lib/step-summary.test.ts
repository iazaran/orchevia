import { describe, expect, it } from 'vitest';
import sharedDigest from '../test/agent-digest-claude.json';
import sharedTestCounts from '../test/test-counts.json';
import sharedTestCommands from '../test/test-commands.json';
import {
  digestOf,
  displayPath,
  looksLikeTestCommand,
  parseTestCounts,
  stepPurpose,
  summarizeStep,
} from './step-summary';
import { rowLabel } from './run-report';
import type { StoredNodeResult, WorkflowNode } from './workflow';

function row(overrides: Partial<StoredNodeResult> = {}): StoredNodeResult {
  return {
    id: 1,
    runId: 'run-1',
    nodeId: 'impl',
    status: 'succeeded',
    stdout: '',
    stderr: '',
    startedAt: '2026-11-11T10:00:00Z',
    ...overrides,
  };
}

function node(
  overrides: Partial<WorkflowNode> & Pick<WorkflowNode, 'type'>,
): WorkflowNode {
  return {
    id: 'impl',
    position: { x: 0, y: 0 },
    config: { args: [] },
    ...overrides,
  };
}

const agent = node({
  type: 'agent',
  config: { args: [], prompt: '# Implement {{input.task}}\nKeep changes small.' },
});

describe('digestOf', () => {
  it('reads the digest the core writes (shared fixture)', () => {
    const digest = digestOf(
      row({ structuredJson: JSON.stringify({ agentDigest: sharedDigest }) }),
    );
    expect(digest?.files).toEqual([{ path: '/work/repo/notes.txt', change: 'added' }]);
    expect(digest?.commands.map((c) => [c.command, c.status, c.exitCode])).toEqual([
      ['ls', 'succeeded', undefined],
      ['false', 'failed', 1],
    ]);
    expect(digest?.tasks.every((t) => t.status === 'completed')).toBe(true);
    expect(digest?.message).toContain('hello world');
    expect(digest?.reads).toBe(0);
  });

  it('is null for rows without one and ignores malformed parts', () => {
    expect(digestOf(row())).toBeNull();
    expect(digestOf(row({ structuredJson: '{not json' }))).toBeNull();
    const digest = digestOf(
      row({
        structuredJson: JSON.stringify({ agentDigest: { files: [1, { path: 'a' }] } }),
      }),
    );
    expect(digest?.files).toEqual([{ path: 'a', change: '' }]);
  });
});

it('reads the same test counts as the core (shared cases)', () => {
  for (const { text, counts } of sharedTestCounts)
    expect(parseTestCounts(text), text).toEqual(counts);
});

it('recognises the same test runs as the core (shared list)', () => {
  for (const yes of sharedTestCommands.tests)
    expect(looksLikeTestCommand(yes), yes).toBe(true);
  for (const no of sharedTestCommands.other)
    expect(looksLikeTestCommand(no), no).toBe(false);
});

describe('stepPurpose', () => {
  it('describes each kind of step from its configuration', () => {
    expect(stepPurpose(agent, { task: 'the login bug' })).toBe('Implement the login bug');
    expect(stepPurpose(agent)).toBe('Implement …');
    expect(stepPurpose(agent, { task: '["/home/ana/a.pdf","/home/ana/b.pdf"]' })).toBe(
      'Implement a.pdf, b.pdf',
    );
    expect(
      stepPurpose(
        node({ type: 'command', config: { executable: 'pnpm', args: ['test'] } }),
      ),
    ).toBe('Runs pnpm test');
    expect(
      stepPurpose(
        node({
          type: 'github',
          config: {
            args: [],
            githubOp: { op: 'createPr', title: 't', base: 'main', head: 'fix' },
          },
        }),
      ),
    ).toBe('Opens a pull request');
    expect(
      stepPurpose(
        node({
          type: 'git',
          config: { args: [], gitOp: { op: 'commit', message: 'Fix' } },
        }),
      ),
    ).toBe('Commits: Fix');
    expect(stepPurpose(node({ type: 'approval', config: { args: [] } }))).toBe(
      'Waits for your approval',
    );
  });
});

describe('summarizeStep', () => {
  it('turns an agent digest into facts', () => {
    const summary = summarizeStep(
      row({
        structuredJson: JSON.stringify({
          agentDigest: {
            ...sharedDigest,
            commands: [
              ...sharedDigest.commands,
              { command: 'cargo test', status: 'failed', exitCode: 101, test: true },
            ],
          },
        }),
      }),
      agent,
      { repoDir: '/work/repo' },
    );
    expect(summary.facts.map((f) => [f.kind, f.text, f.tone])).toEqual([
      ['files', 'Changed 1 file (1 added)', 'neutral'],
      ['tests', 'Tests failed (exit 101): cargo test', 'bad'],
      ['commands', 'Ran 2 commands (1 failed)', 'neutral'],
      ['tasks', 'Its plan: 2 of 2 done', 'neutral'],
    ]);
    expect(summary.facts[0]?.detail).toEqual(['added: notes.txt']);
    expect(summary.doing).toBeNull();
    expect(summary.agentNote).toBeNull();
  });

  it('says what a running agent is doing and labels its words', () => {
    const summary = summarizeStep(
      row({
        status: 'running',
        structuredJson: JSON.stringify({
          agentDigest: { doing: 'Editing src/a.ts', message: 'Looking at the parser.' },
        }),
      }),
      agent,
    );
    expect(summary.doing).toBe('Editing src/a.ts');
    expect(summary.agentNote).toBe('Looking at the parser.');
    expect(summarizeStep(row({ status: 'running' }), agent).doing).toBe('Working…');
    const tests = node({
      type: 'command',
      config: { executable: 'pnpm', args: ['test'] },
    });
    expect(summarizeStep(row({ status: 'running' }), tests).doing).toBe('Running…');
    expect(
      summarizeStep(
        row({ status: 'running', stdout: '> vitest run\n ✓ src/a.test.ts (4)\n\n' }),
        tests,
      ).doing,
    ).toBe('Running · ✓ src/a.test.ts (4)');
  });

  it('reports a test command from its exit code and printed counts only', () => {
    const tests = node({
      type: 'command',
      config: { executable: 'pnpm', args: ['test'] },
    });
    const passed = summarizeStep(
      row({
        exitCode: 0,
        stdout: ' Tests  12 passed (12)',
        structuredJson: '{"command":"pnpm test"}',
      }),
      tests,
    );
    expect(passed.facts).toEqual([
      { kind: 'tests', text: 'Tests passed: 12 passed', tone: 'ok' },
    ]);
    // A runner that reports failures did not pass, whatever the exit code.
    expect(
      summarizeStep(
        row({ exitCode: 0, stdout: ' Tests  2 failed | 10 passed (12)' }),
        tests,
      ).facts[0],
    ).toEqual({
      kind: 'tests',
      text: 'Tests failed (exit 0): 10 passed, 2 failed',
      tone: 'bad',
    });
    // `|| true` hides the status, but a printed failure still counts.
    const chained = node({
      type: 'command',
      config: { executable: 'sh', args: ['-c', 'cargo test && pnpm test || true'] },
    });
    expect(
      summarizeStep(
        row({
          exitCode: 0,
          stdout:
            'test result: ok. 10 passed; 0 failed; 0 ignored; 0 measured\n' +
            ' Tests  1 failed | 4 passed (5)',
        }),
        chained,
      ).facts[0],
    ).toEqual({
      kind: 'tests',
      text: 'Tests failed (exit 0): 14 passed, 1 failed',
      tone: 'bad',
    });
    const failed = summarizeStep(row({ status: 'failed', exitCode: 1 }), tests);
    expect(failed.facts[0]).toEqual({
      kind: 'tests',
      text: 'Tests failed (exit 1)',
      tone: 'bad',
    });
    // A command that is not a test reports its exit code, not "tests passed".
    const build = node({
      type: 'command',
      config: { executable: 'make', args: ['build'] },
    });
    expect(summarizeStep(row({ exitCode: 0 }), build).facts[0]?.text).toBe(
      'Finished with exit code 0',
    );
    // A simulated row claims nothing about a real process.
    expect(
      summarizeStep(row({ exitCode: 0, structuredJson: '{"simulated":true}' }), build)
        .facts,
    ).toEqual([]);
  });

  it('labels attempts, loop visits, reuse, simulation and corrections', () => {
    const retry = node({
      type: 'agent',
      config: { args: [], retry: { maxAttempts: 3, delayMs: 0, backoff: false } },
    });
    expect(summarizeStep(row({ attempt: 2 }), retry).labels).toEqual(['Attempt 2 of 3']);
    const history = [row({ id: 1 }), row({ id: 2, status: 'skipped' }), row({ id: 3 })];
    expect(
      summarizeStep(history[2] as StoredNodeResult, agent, { results: history }).labels,
    ).toEqual(['Visit 2']);
    expect(
      summarizeStep(
        row({ id: 3, structuredJson: '{"correction":{"feedbackIds":[4,5],"round":1}}' }),
        agent,
        { results: history },
      ).labels,
    ).toEqual(['Correction for feedback #4, #5']);
    // A step a correction round reran says so, and its loop passes count anew.
    const round = row({
      id: 4,
      nodeId: '__feedback',
      status: 'correcting',
      structuredJson: '{"feedbackRound":{"round":1,"affected":["impl"]}}',
    });
    const after = [...history, round, row({ id: 5 }), row({ id: 6 })];
    expect(
      summarizeStep(after[4] as StoredNodeResult, agent, { results: after }).labels,
    ).toEqual(['Rerun after feedback (round 1)']);
    expect(
      summarizeStep(after[5] as StoredNodeResult, agent, { results: after }).labels,
    ).toEqual(['Rerun after feedback (round 1)', 'Visit 2']);
    // Nobody gave feedback: something that it read had changed.
    const news = {
      ...round,
      structuredJson:
        '{"feedbackRound":{"round":0,"affected":["impl"],"reason":"newVersion"}}',
    };
    const again = [...history, news, row({ id: 5 })];
    expect(
      summarizeStep(again[4] as StoredNodeResult, agent, { results: again }).labels,
    ).toEqual(['Again, with the new version']);
    // The step that reads the new version is where the round begins.
    const roots = {
      ...news,
      structuredJson:
        '{"feedbackRound":{"round":0,"roots":["impl"],"affected":["review"],"reason":"newVersion"}}',
    };
    const first = [...history, roots, row({ id: 5 })];
    expect(
      summarizeStep(first[4] as StoredNodeResult, agent, { results: first }).labels,
    ).toEqual(['Again, with the new version']);
    expect([rowLabel(round, undefined), rowLabel(news, undefined)]).toEqual([
      'Feedback round',
      'Check of the new version',
    ]);
    expect(
      summarizeStep(
        row({
          structuredJson:
            '{"reusedFrom":{"runId":"run-0","resultId":9},"simulated":true}',
        }),
        agent,
      ).labels,
    ).toEqual(['Reused from run-0', 'Simulated']);
  });

  it('shows a feedback check decision and blockers', () => {
    const check = summarizeStep(
      row({
        status: 'checked',
        structuredJson: JSON.stringify({
          feedbackCheck: {
            feedbackIds: [1],
            decision: 'satisfied',
            explanation: 'Old keys still load.',
          },
        }),
      }),
      agent,
    );
    expect(check.labels).toEqual(['Feedback check']);
    expect(check.purpose).toBe(
      "Checks feedback #1 against this step's work, without changing it",
    );
    expect(check.facts[0]).toEqual({
      kind: 'outcome',
      text: 'Feedback already satisfied: Old keys still load.',
      tone: 'ok',
    });
    const stopped = summarizeStep(
      row({ status: 'failed', structuredJson: '{"processTimeout":true}' }),
      agent,
      { findings: [{ severity: 'P1' }, { severity: 'P2' }, { severity: 'P1' }] },
    );
    expect(stopped.facts.map((f) => f.text)).toEqual([
      '3 findings: P1 ×2, P2 ×1',
      'Stopped at its time limit',
    ]);
  });

  it('names the parts of a second opinion', () => {
    const part = (secondOpinion: object, more = {}): ReturnType<typeof summarizeStep> =>
      summarizeStep(
        row({
          status: 'checked',
          structuredJson: JSON.stringify({ secondOpinion }),
          ...more,
        }),
        agent,
      );
    expect(part({ part: 'answer' }).labels).toEqual(['First answer']);
    const opinion = part({ part: 'opinion', by: 'codex', name: 'Codex', round: 0 });
    expect(opinion.labels).toEqual(['Second opinion']);
    expect(opinion.purpose).toBe('Codex checks the answer, without hearing the others');
    expect(part({ part: 'opinion', by: 'codex', name: 'Codex', round: 1 }).purpose).toBe(
      'Codex looks at its open points again',
    );
    expect(part({ part: 'reply', round: 1 }).purpose).toBe(
      'The first AI corrects its answer or defends it',
    );
    const asked = row({
      status: 'asking',
      structuredJson: JSON.stringify({ secondOpinion: { part: 'asks' } }),
    });
    const decided = summarizeStep(
      row({
        id: 2,
        status: 'answered',
        structuredJson: JSON.stringify({ questionsResultId: 1, answers: [] }),
      }),
      agent,
      { results: [asked] },
    );
    expect(decided.purpose).toBe('Your decision about the opinions');
    expect(decided.facts[0]?.text).toBe('You decided what counts');
  });

  it('keeps paths outside the repository whole', () => {
    expect(displayPath('/work/repo/src/a.ts', '/work/repo/')).toBe('src/a.ts');
    expect(displayPath('/etc/hosts', '/work/repo')).toBe('/etc/hosts');
  });
});
