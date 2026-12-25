import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createDefaultProfile } from './agents';
import { __setMockBackendForTests, type Backend } from './backend';
import { checksIn, type Check } from './checks';
import { proofGroups } from './evidence';
import { createEmptyWorkflow, type StoredNodeResult } from './workflow';

// Mirrors `other_words_are_tested_against_every_check` of the core.

const STARTS = 'Start with Hello.';
const CALM = 'Never name a browser.';
const checks: Check[] = [
  { says: STARTS, test: { kind: 'starts', words: ['Hello'] } },
  { says: CALM, test: { kind: 'without', words: ['browser'] } },
  // The pretend AI cannot keep to both.
  { says: 'Tell what it is.', test: { kind: 'with', words: ['browser'] } },
];

let backend: Backend;
beforeEach(async () => {
  localStorage.clear();
  vi.useFakeTimers();
  backend = __setMockBackendForTests();
  const ai = createDefaultProfile('claude');
  await backend.saveAgentProfile({ ...ai, id: 'ai', name: 'AI' });
});
afterEach(() => {
  vi.useRealTimers();
});

async function answerOf(runId: string): Promise<StoredNodeResult> {
  await vi.runAllTimersAsync();
  const rows = await backend.getRunResults(runId);
  const row = rows.filter((one) => one.nodeId === 'write').at(-1);
  if (row === undefined) throw new Error('There is no answer.');
  return row;
}

it('tests other words against every check, and tells which of them they break', async () => {
  const workflow = createEmptyWorkflow('Welcome');
  const position = { x: 0, y: 0 };
  workflow.nodes = [
    { id: 'start', type: 'start', position, config: {} },
    {
      id: 'write',
      type: 'agent',
      label: 'Write',
      position,
      config: { agentProfileId: 'ai', prompt: 'Welcome Noor.', checks },
    },
    { id: 'end', type: 'end', position, config: {} },
  ];
  workflow.edges = [
    { id: 'a', source: 'start', target: 'write' },
    { id: 'b', source: 'write', target: 'end' },
  ];
  await backend.saveWorkflow(workflow);
  const { runId } = await backend.runWorkflow(workflow.id, {});
  const stopped = await answerOf(runId);
  expect(stopped.status).toBe('failed');
  expect(checksIn(stopped)?.broken?.map(({ says }) => says)).toEqual([CALM]);

  const on = async (words: string): Promise<{ runId: string; row: StoredNodeResult }> => {
    const id = crypto.randomUUID();
    const next = await backend.goOnWithWords(runId, 'write', words, id);
    return { ...next, row: await answerOf(next.runId) };
  };
  const other = await on('Hi Noor, this is a mail.');
  const mark = checksIn(other.row);
  expect(mark?.kept).toEqual([CALM]);
  expect(mark?.letPass?.before?.map(({ says }) => says)).toEqual([CALM]);
  expect(mark?.letPass?.rules.map(({ says }) => says)).toEqual([
    STARTS,
    'Tell what it is.',
  ]);
  const proof = await backend.runEvidence(other.runId);
  const [decision] = proof.decisions;
  expect(decision?.allowed?.map(({ words }) => words)).toEqual([CALM]);
  expect(decision?.broken?.map(({ words }) => words)).toEqual([
    STARTS,
    'Tell what it is.',
  ]);
  const open = proof.open.filter(({ kind }) => kind === 'allowed');
  expect(open).toHaveLength(2);
  const told = proofGroups(proof).flatMap(({ lines }) =>
    lines.flatMap(({ notes }) => notes.map(({ words }) => words)),
  );
  expect(told).toContain(`A check stopped this step: “${CALM}”`);
  expect(told).toContain(`The words of this person break this check: “${STARTS}”`);

  // The same words are what the check had stopped.
  const same = await on(stopped.stdout);
  expect(checksIn(same.row)?.letPass).toEqual({
    rules: checksIn(stopped)?.broken,
    edited: false,
    browser: null,
  });
});
