import { describe, expect, it } from 'vitest';
import cases from '../test/memory-render.json';
import {
  buildMemoryEntry,
  cleanMemoryName,
  entriesToFold,
  memoryAgentSection,
  memoryEntryHeadline,
  memoryNameKey,
  memoryNeedsCompaction,
  memoryProblem,
  renderMemory,
  resolveRunMemoryName,
  scrubSecrets,
  stripControls,
  stripUrlCredentials,
  type Memory,
  type MemoryEntry,
} from './run-memory';
import type { StoredNodeResult, Workflow } from './workflow';

const memory = (budgetChars: number, summary = ''): Memory => ({
  id: 'mem-1',
  name: 'Epic PAY-120',
  summary,
  budgetChars,
  entryCount: 0,
  createdAt: '2026-11-01T09:00:00Z',
  updatedAt: '2026-11-01T09:00:00Z',
});

const entry = (id: number, day: number, text: string): MemoryEntry => ({
  id,
  memoryId: 'mem-1',
  runId: `run-${String(id)}`,
  workflowName: 'Ticket to Draft PR',
  status: 'succeeded',
  text,
  folded: false,
  createdAt: `2026-11-${String(day).padStart(2, '0')}T10:15:00Z`,
});

describe('run memory', () => {
  it('renders exactly as the engine does', () => {
    expect(cases.length).toBeGreaterThan(0);
    for (const item of cases as {
      name: string;
      memory: Memory;
      entries: MemoryEntry[];
      expected: string;
    }[])
      expect(renderMemory(item.memory, item.entries), item.name).toBe(item.expected);
  });

  it('compares names by what they read and refuses unusable ones', () => {
    expect(memoryNameKey('  Epic   PAY-120 ')).toBe(memoryNameKey('epic pay-120'));
    expect(cleanMemoryName('  Epic   PAY-120 ')).toBe('Epic PAY-120');
    expect(() => cleanMemoryName('   ')).toThrow('Name the memory.');
    expect(() => cleanMemoryName('PR {{input.pr}}')).toThrow('{{…}}');
    expect(() => cleanMemoryName('x'.repeat(81))).toThrow('at most 80');
    expect(memoryProblem(memory(1_000))).toMatch(/2000–32000/);
    expect(memoryProblem(memory(8_000))).toBeNull();
  });

  it('resolves the run memory from the start form or the workflow', () => {
    const workflow = {
      id: 'wf',
      name: 'Ship it',
      defaults: { memory: 'Epic {{input.epic}}' },
    } as Workflow;
    expect(resolveRunMemoryName(workflow, undefined, { epic: ' PAY-1 ' })).toBe(
      'Epic PAY-1',
    );
    // A blank input means no memory, never a shared "Epic".
    expect(resolveRunMemoryName(workflow, undefined, { epic: ' ' })).toBeNull();
    expect(resolveRunMemoryName(workflow, undefined, {})).toBeNull();
    expect(resolveRunMemoryName(workflow, '', { epic: 'PAY-1' })).toBeNull();
    expect(resolveRunMemoryName(workflow, 'Notes for {{workflow.name}}', {})).toBe(
      'Notes for Ship it',
    );
  });

  it('builds the notes a run adds like the engine', () => {
    const workflow = {
      id: 'wf',
      name: 'Ticket to Draft PR',
      nodes: [
        { id: 'start', type: 'start', label: 'Start' },
        { id: 'plan', type: 'agent', label: 'Plan' },
        { id: 'tests', type: 'command', label: 'Tests' },
        { id: 'skip', type: 'command', label: 'Lint' },
        { id: 'end', type: 'end', label: 'End' },
      ],
      edges: [],
    } as unknown as Workflow;
    const row = (
      id: number,
      nodeId: string,
      status: string,
      stdout: string,
      structuredJson = '{}',
    ): StoredNodeResult => ({
      id,
      runId: 'r1',
      nodeId,
      status,
      exitCode: status === 'failed' ? 1 : 0,
      stdout,
      stderr: '',
      ...(status === 'failed' ? { error: 'Tests failed.' } : {}),
      startedAt: '2026-11-01T10:00:00Z',
      structuredJson,
    });
    const text = buildMemoryEntry(
      workflow,
      { inputs: { ticket: 'PAY-121', empty: ' ' } },
      [
        row(1, 'start', 'succeeded', ''),
        row(2, 'plan', 'succeeded', 'First plan'),
        row(
          3,
          'plan',
          'succeeded',
          'Plan: change src/pay.ts.\n\n\nOpened https://github.com/o/r/pull/12.',
          JSON.stringify({
            agentDigest: {
              files: [
                { path: 'src/pay.ts', change: 'edited' },
                { path: 'src/new.ts', change: 'added' },
              ],
            },
          }),
        ),
        row(
          4,
          'tests',
          'failed',
          'ok 1\nnot ok 2 token ghp_abcdefghijklmnopqrstuvwxyz0123',
        ),
        row(5, 'skip', 'skipped', ''),
        row(6, '__feedback', 'correcting', ''),
      ],
    );
    expect(text.startsWith('Inputs: ticket = PAY-121\nSteps:\n')).toBe(true);
    expect(text).toContain(
      '- Plan (AI step, succeeded):\n  Plan: change src/pay.ts.\n  Opened',
    );
    expect(text).not.toContain('First plan');
    expect(text).toContain('- Tests (command, failed, exit 1):');
    expect(text).toContain('Error: Tests failed.');
    expect(text).toContain('[redacted]');
    expect(text).not.toContain('ghp_');
    expect(text).not.toContain('Lint');
    expect(text).toContain('Files changed: src/pay.ts, src/new.ts (added)');
    expect(text.endsWith('Links: https://github.com/o/r/pull/12')).toBe(true);
  });

  it('heads each run with its inputs and first result', () => {
    expect(
      memoryEntryHeadline(
        'Inputs: ticket = PAY-121\nSteps:\n- Plan (AI step, succeeded):\n  Added retries.\n- Tests (command, succeeded):\n  ok',
      ),
    ).toBe('ticket = PAY-121 — Plan (AI step, succeeded): Added retries.');
    expect(
      memoryEntryHeadline(
        'Steps:\n- Check (command, failed, exit 1) Error: boom\nFiles changed: a.ts',
      ),
    ).toBe('Check (command, failed, exit 1) Error: boom');
    expect(memoryEntryHeadline('No step reported anything.')).toBe(
      'No step reported anything.',
    );
  });

  it('keeps commit ids and prose when scrubbing', () => {
    const sha = '0123456789abcdef0123456789abcdef01234567';
    const out = scrubSecrets(
      `commit ${sha} key sk-proj-abcdefghijklmnop1234 aws AKIAABCDEFGHIJKLMNOP and x9Y8z7W6v5U4t3S2r1Q0p9O8n7M6l5K4j3 in src/components/very-long-file-name-here.tsx`,
    );
    expect(out).toContain(sha);
    expect(out).not.toContain('sk-proj');
    expect(out).not.toContain('AKIAABCD');
    expect(out).not.toContain('x9Y8z7');
    expect(out).toContain('src/components/very-long-file-name-here.tsx');
    for (const kept of [
      'feature-PAY-121-add-refund-endpoint-to-api',
      '2026-11-30-weekly-digest-for-engineering',
      'test_refund_endpoint_returns_402_when_declined',
      '123e4567-e89b-12d3-a456-426614174000',
    ])
      expect(scrubSecrets(kept)).toBe(kept);
    expect(scrubSecrets('eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.part')).toBe(
      '[redacted].part',
    );
  });

  it('drops credentials, control characters and sensitive inputs from notes', () => {
    expect(
      stripUrlCredentials(
        'see https://bob:hunter2@git.example.com/r.git and http://x.y/a@b',
      ),
    ).toBe('see https://git.example.com/r.git and http://x.y/a@b');
    expect(stripControls('a\u0000b\u001b[31mc\n\td')).toBe('a b [31mc\n\td');
    const text = buildMemoryEntry(
      { id: 'wf', name: 'Wf', nodes: [], edges: [] } as unknown as Workflow,
      { inputs: { db_password: 'short', repo: 'https://me:tok@host/x' } },
      [],
    );
    expect(text).toContain('db_password = [redacted]');
    expect(text).toContain('repo = https://host/x');
    expect(text).not.toContain('tok@');
    // The section an AI step gets never exceeds the budget.
    const entries = [1, 2, 3, 4, 5, 6, 7, 8, 9].map((i) => entry(i, i, 'q'.repeat(500)));
    const m = memory(2_000, 'Goal.');
    const section = memoryAgentSection({
      id: m.id,
      name: m.name,
      text: renderMemory(m, entries),
    });
    expect(Array.from(section).length).toBeLessThanOrEqual(2_000);
  });

  it('judges inputs by their words, keeps commit ids and never refuses a run name', () => {
    const text = buildMemoryEntry(
      { id: 'wf', name: 'Wf', nodes: [], edges: [] } as unknown as Workflow,
      {
        inputs: {
          dbPassword: 'p1',
          author: 'Ana',
          ticketKey: 'PAY-1',
          clientSecret: 's1',
          tokenLimit: '9',
        },
      },
      [],
    );
    expect(text).toContain('author = Ana');
    expect(text).toContain('ticketKey = PAY-1');
    expect(text).toContain('dbPassword = [redacted]');
    expect(text).toContain('clientSecret = [redacted]');
    expect(text).toContain('tokenLimit = [redacted]');
    const tagged = 'app-0123456789abcdef0123456789abcdef01234567';
    expect(scrubSecrets(tagged)).toBe(tagged);
    expect(stripUrlCredentials('https://example.com?reviewer=a@corp.com')).toBe(
      'https://example.com?reviewer=a@corp.com',
    );
    const wf = {
      id: 'wf',
      name: 'Wf',
      defaults: { memory: 'Task {{input.title}}' },
    } as Workflow;
    expect(resolveRunMemoryName(wf, undefined, { title: 'Fix {{user}}\u0007 now' })).toBe(
      'Task Fix { {user}} now',
    );
  });

  it('folds all but the newest two runs when they outgrow the budget', () => {
    const entries = [1, 2, 3, 4, 5].map((i) => entry(i, i, 'y'.repeat(1_500)));
    expect(memoryNeedsCompaction(memory(2_000), entries)).toBe(true);
    expect(memoryNeedsCompaction(memory(2_000), entries.slice(0, 2))).toBe(false);
    expect(entriesToFold(entries).map((e) => e.id)).toEqual([1, 2, 3]);
  });
});
