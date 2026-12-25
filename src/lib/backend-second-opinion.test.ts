import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDefaultProfile, type AgentProfile } from './agents';
import { __setMockBackendForTests, type Backend } from './backend';
import type { TrialCase } from './examples';
import { proofGroups } from './evidence';
import type { Asked, PretendAis } from './mock-opinions';
import { opinionLine } from './opinion-words';
import { pendingQuestions } from './questions';
import { countAgentAttempts, resultMetadata, type RunOptions } from './run-controls';
import { buildMemoryEntry } from './run-memory';
import {
  OPINION_QUESTION,
  opinionPart,
  opinionsIn,
  type Opinions,
  type RawPoint,
  type RawReply,
  type SecondOpinion,
} from './second-opinion';
import {
  CURRENT_SCHEMA_VERSION,
  type NodeConfig,
  type StoredNodeResult,
  type StoredRun,
  type Workflow,
} from './workflow';

// The browser copy lets AIs check an answer like the engine; each case mirrors
// one in crates/core/src/second_opinion_engine_tests.rs.

const at = { x: 0, y: 0 };
const PRICE = 'Double room: 140 euros a night.';
const LIST = `Summer prices.\n${PRICE}\nBreakfast is included.`;
/** What the pretend first AI writes. */
const WRONG = "Hello from Orchevia (browser mock, profile 'Writer').";
const RIGHT = 'A double room is 140 euros a night.';

function answers(
  setting: SecondOpinion | undefined,
  more: Partial<NodeConfig> = {},
): Workflow {
  const workflow: Workflow = {
    schemaVersion: CURRENT_SCHEMA_VERSION,
    id: 'wf',
    name: 'Guests',
    inputs: [{ name: 'list', label: 'Price list' }],
    nodes: [
      { id: 'start', type: 'start', position: at, config: {} },
      {
        id: 'write',
        type: 'agent',
        label: 'Answer the guest',
        position: at,
        config: {
          agentProfileId: 'writer',
          prompt: 'What is the price of a double room?\n{{input.list}}',
          ...(setting !== undefined && { secondOpinion: setting }),
          ...more,
        },
      },
      {
        id: 'tell',
        type: 'command',
        position: at,
        config: { executable: 'echo', args: ['{{node.write.output}}'] },
      },
      { id: 'end', type: 'end', position: at, config: {} },
    ],
    edges: [
      { id: 'e1', source: 'start', target: 'write' },
      { id: 'e2', source: 'write', target: 'tell' },
      { id: 'e3', source: 'tell', target: 'end' },
    ],
  };
  return workflow;
}

const fine: RawPoint = {
  says: 'agrees',
  words: 'Hello from Orchevia',
  why: 'The list is there.',
  quote: 'Breakfast is included.',
};
const against: RawPoint = {
  says: 'disagrees',
  words: 'Hello from Orchevia',
  why: 'The price is missing.',
  quote: PRICE,
  instead: RIGHT,
};

let backend: Backend & { opinions: PretendAis };
let asked: { by: string; asked: Asked }[];

/** Each AI says these things one after the other. */
function speaking(
  checks: Record<string, (RawPoint[] | null | Error)[]>,
  replies: ReturnType<PretendAis['replies']>[] = [],
): PretendAis {
  const next = <T>(list: (T | Error)[] | undefined): T => {
    const said = list?.shift();
    if (said === undefined) throw new Error('It was asked too often.');
    if (said instanceof Error) throw said;
    return said;
  };
  return {
    checks: (ai, _at, about) => {
      asked.push({ by: ai.id, asked: about });
      return next(checks[ai.id]);
    },
    replies: (ai, about) => {
      asked.push({ by: ai.id, asked: about });
      return next(replies);
    },
  };
}

async function open(ais: PretendAis): Promise<void> {
  backend = __setMockBackendForTests();
  asked = [];
  backend.opinions = ais;
  const adapters: Record<string, AgentProfile['adapter']> = {
    writer: 'claude',
    second: 'codex',
    third: 'claude',
    fourth: 'codex',
  };
  for (const [id, adapter] of Object.entries(adapters))
    await backend.saveAgentProfile({
      ...createDefaultProfile(adapter),
      id,
      name: id.charAt(0).toUpperCase() + id.slice(1),
      ...(id === 'fourth' && { model: 'gpt-6' }),
    });
}

async function go(
  workflow: Workflow,
  options: RunOptions = {},
  list = LIST,
): Promise<string> {
  await backend.saveWorkflow(workflow);
  const { runId } = await backend.runWorkflow(workflow.id, { list }, options);
  await vi.runAllTimersAsync();
  return runId;
}

const own = (rows: StoredNodeResult[]): StoredNodeResult[] =>
  rows.filter((row) => row.nodeId === 'write');
async function rowsOf(runId: string): Promise<StoredNodeResult[]> {
  return own(await backend.getRunResults(runId));
}
const parts = (rows: StoredNodeResult[]): string[] =>
  rows.map((row) => `${row.status} ${opinionPart(row)?.part ?? ''}`.trim());
async function result(runId: string): Promise<[StoredNodeResult, Opinions]> {
  const row = (await rowsOf(runId)).at(-1);
  const found = row === undefined ? null : opinionsIn(row);
  if (row === undefined || found === null) throw new Error('no result');
  return [row, found];
}
async function told(runId: string): Promise<string | undefined> {
  const rows = await backend.getRunResults(runId);
  return rows.find((row) => row.nodeId === 'tell')?.stdout;
}
const status = async (runId: string): Promise<string | undefined> =>
  (await backend.getRun(runId))?.status;

beforeEach(() => {
  localStorage.clear();
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('other AIs check an answer in the browser copy', () => {
  it('asks each by itself and says what they found, never that it is right', async () => {
    await open(speaking({ second: [[fine]], third: [[fine]] }));
    const runId = await go(answers({ by: ['second', 'third'] }));
    expect(await status(runId)).toBe('succeeded');
    const rows = await rowsOf(runId);
    expect(parts(rows)).toEqual([
      'checked answer',
      'checked opinion',
      'checked opinion',
      'succeeded result',
    ]);
    const [row, found] = await result(runId);
    expect(row.stdout).toBe(WRONG);
    expect(await told(runId)).toBeDefined();
    expect(opinionLine(found)).toEqual({
      text: '2 other AIs found nothing wrong: Second and Third.',
      tone: 'ok',
    });
    expect(found.by.map(({ same }) => same)).toEqual([undefined, 'model']);
    expect(found.points.map(({ from }) => from)).toEqual(['Price list', 'Price list']);
    // Nobody hears another one, and the text stands apart from the task.
    expect(asked.map((one) => one.asked.points)).toEqual([[], []]);
    expect(asked[0]?.asked.task).toBe(
      'What is the price of a double room?\n[Text 1: Price list]',
    );
    expect(asked[0]?.asked.texts).toEqual([{ name: 'Price list', text: LIST }]);
    const { totals } = await backend.usageSummary();
    expect(totals.agentAttempts).toBe(3);
    const [group] = proofGroups(await backend.runEvidence(runId)).filter(
      ({ id }) => id === 'opinions',
    );
    expect(group?.lines[0]?.title).toBe(
      '2 other AIs found nothing wrong: Second and Third.',
    );
  });

  it('lets the first AI correct it, and those who disagree look again', async () => {
    const again: RawPoint = { ...fine, point: 1, words: '140 euros', quote: PRICE };
    await open(
      speaking({ second: [[against], [again]], third: [[fine]] }, [
        {
          points: [{ point: 1, does: 'corrects', why: 'I forgot it.', quote: PRICE }],
          answer: RIGHT,
        },
      ]),
    );
    const runId = await go(answers({ by: ['second', 'third'] }));
    const [row, found] = await result(runId);
    expect([row.status, row.stdout]).toEqual(['succeeded', RIGHT]);
    expect(found.corrected).toBe(true);
    expect(found.points[0]?.end).toBe('corrected');
    expect(asked.map(({ by }) => by)).toEqual(['second', 'third', 'writer', 'second']);
    expect(asked.at(-1)?.asked.answer).toBe(RIGHT);
    expect(opinionLine(found).text).toBe(
      'The first AI corrected its answer, and Second found nothing wrong with it any more.',
    );
  });

  it('shows a defence only with a real quote', async () => {
    for (const [quote, looks] of [
      ['Breakfast is included.', 2],
      ['These words are nowhere.', 1],
    ] as const) {
      await open(
        speaking({ second: [[against], [{ ...against, point: 1 }]] }, [
          { points: [{ point: 1, does: 'defends', why: 'It is there.', quote }] },
        ]),
      );
      const runId = await go(answers({ by: ['second'], whenOpen: 'goOn' }));
      const [row, found] = await result(runId);
      expect([row.status, row.stdout]).toEqual(['succeeded', WRONG]);
      expect(found.points[0]?.end).toBe('open');
      expect(asked.filter(({ by }) => by === 'second')).toHaveLength(looks);
      expect(await status(runId)).toBe('succeeded');
      const { open: left } = await backend.runEvidence(runId);
      expect(left.map(({ kind }) => kind)).toEqual(['opinion']);
    }
  });

  it('counts an invented quote, a wrong form and no answer as not checked', async () => {
    await open(
      speaking({
        second: [[{ ...against, quote: 'Double room: 90 euros a night.' }]],
        third: [null],
        fourth: [new Error('No credits left.')],
      }),
    );
    const runId = await go(answers({ by: ['second', 'third', 'fourth'] }));
    const [row, found] = await result(runId);
    expect(row.status).toBe('succeeded');
    expect(found.by.map(({ state }) => state)).toEqual([
      'noEvidence',
      'wrongForm',
      'noAnswer',
    ]);
    expect(found.by[2]?.problem).toBe('No credits left.');
    expect(asked.map(({ by }) => by)).not.toContain('writer');
    expect(opinionLine(found).text).toBe('No other AI checked this answer.');
    const { open: left } = await backend.runEvidence(runId);
    expect(left).toEqual([
      {
        kind: 'notChecked',
        step: 'Answer the guest',
        words: 'Second, Third, Fourth',
        count: 3,
      },
    ]);
  });

  const stubborn = (): PretendAis =>
    speaking({ second: [[against], [{ ...against, point: 1 }]] }, [
      {
        points: [
          {
            point: 1,
            does: 'defends',
            why: 'It is there.',
            quote: 'Breakfast is included.',
          },
        ],
      },
    ]);

  async function asks(more: Partial<NodeConfig> = {}): Promise<[string, number]> {
    await open(stubborn());
    const runId = await go(answers({ by: ['second'] }, more));
    expect(await status(runId)).toBe('paused');
    const [waits, ...others] = pendingQuestions(await backend.getRunResults(runId));
    expect(others).toEqual([]);
    expect(waits?.earlier).toEqual([]);
    return [runId, waits?.resultId ?? 0];
  }

  it('asks the person, whose decision counts once', async () => {
    const [runId, id] = await asks();
    const [waits] = pendingQuestions(await backend.getRunResults(runId));
    expect(waits?.round.items[0]?.options?.map(({ label }) => label)).toEqual([
      'Keep the answer',
      'Take the correction of Second',
      'Stop here',
    ]);
    const decide = (...choices: string[]): Promise<void> =>
      backend.answerQuestions(runId, id, [{ id: OPINION_QUESTION, choices }]);
    await expect(backend.answerQuestions(runId, id, [])).rejects.toThrow(
      'Choose what counts',
    );
    await expect(decide('Whatever')).rejects.toThrow('not one of the choices');
    const first = decide('Take the correction of Second');
    await expect(decide('Stop here')).rejects.toThrow('already answered');
    await first;
    await vi.runAllTimersAsync();
    const [row, found] = await result(runId);
    expect(row.stdout).toBe(`${RIGHT} (browser mock, profile 'Writer').`);
    expect(found.decided).toEqual({ chosen: 'take', by: ['second'] });
    // Nobody is asked again for that.
    expect(asked).toHaveLength(3);
    expect((await backend.runEvidence(runId)).open).toEqual([]);
  });

  it('keeps the answer, takes the own words, or stops the step', async () => {
    for (const [answer, ended, text] of [
      [{ choices: ['Keep the answer'] }, 'succeeded', WRONG],
      [{ text: ' We are full. ' }, 'succeeded', 'We are full.'],
      [{ choices: ['Stop here'] }, 'failed', WRONG],
    ] as const) {
      const [runId, id] = await asks();
      await backend.answerQuestions(runId, id, [
        {
          id: OPINION_QUESTION,
          ...('text' in answer
            ? { text: answer.text }
            : { choices: [...answer.choices] }),
        },
      ]);
      await vi.runAllTimersAsync();
      const [row] = await result(runId);
      expect([row.status, row.stdout]).toEqual([ended, text]);
      expect(await status(runId)).toBe(ended);
      expect((await told(runId)) !== undefined).toBe(ended === 'succeeded');
    }
  });

  /** A message on the way for a failure, with these words. */
  async function onFailure(
    setting: SecondOpinion,
    message: string,
  ): Promise<{
    workflow: Workflow;
    reported: (runId: string) => Promise<StoredNodeResult | undefined>;
  }> {
    const workflow = answers(setting);
    workflow.nodes.push({
      id: 'sorry',
      type: 'message',
      position: { x: 0, y: 0 },
      config: { subject: 'Sorry', message, sendTo: 'inbox' },
    });
    workflow.edges.push({
      id: 'e-sorry',
      source: 'write',
      target: 'sorry',
      label: 'failure',
    });
    await open(stubborn());
    return {
      workflow,
      reported: async (runId) =>
        (await backend.getRunResults(runId)).find(
          (row) => row.nodeId === 'sorry' && row.status !== 'skipped',
        ),
    };
  }

  it('goes no way at all after "Stop here"', async () => {
    const { workflow, reported } = await onFailure(
      { by: ['second'] },
      'We say: {{node.write.output}}',
    );
    const runId = await go(workflow);
    const [waits] = pendingQuestions(await backend.getRunResults(runId));
    await backend.answerQuestions(runId, waits?.resultId ?? 0, [
      { id: OPINION_QUESTION, choices: ['Stop here'] },
    ]);
    await vi.runAllTimersAsync();
    expect(await status(runId)).toBe('failed');
    expect(await reported(runId)).toBeUndefined();
    expect((await result(runId))[0].stdout).toBe(WRONG);
  });

  /** A workflow that runs `below` for two items, with a way for a failure. */
  function runs(id: string, below: string): Workflow {
    const message = (message: string): NodeConfig => ({
      subject: 'It',
      message,
      sendTo: 'inbox',
    });
    return {
      schemaVersion: CURRENT_SCHEMA_VERSION,
      id,
      name: id,
      inputs: [{ name: 'list', label: 'Price list' }],
      nodes: [
        { id: 'start', type: 'start', position: at, config: {} },
        {
          id: 'write',
          type: 'workflow',
          position: at,
          config: {
            workflowId: below,
            forEach: '["one", "two"]',
            onItemFailure: 'continue',
            workflowInputs: { list: '{{input.list}}' },
          },
        },
        {
          id: 'tell',
          type: 'message',
          position: at,
          config: message('{{node.write.output}}'),
        },
        { id: 'sorry', type: 'message', position: at, config: message('It failed.') },
        { id: 'end', type: 'end', position: at, config: {} },
      ],
      edges: [
        { id: 'e1', source: 'start', target: 'write' },
        { id: 'e2', source: 'write', target: 'tell' },
        { id: 'e3', source: 'write', target: 'sorry', label: 'failure' },
        { id: 'e4', source: 'tell', target: 'end' },
      ],
    };
  }

  /** Every run, also those that a step started. */
  const allRuns = (): Promise<StoredRun[]> =>
    Promise.resolve((backend as unknown as { runs: StoredRun[] }).runs);

  it('ends the runs above too after "Stop here"', async () => {
    await open(stubborn());
    await backend.saveWorkflow(answers({ by: ['second'] }));
    await backend.saveWorkflow(runs('middle', 'wf'));
    const top = await go(runs('top', 'middle'));
    expect(await status(top)).toBe('paused');
    const all = await allRuns();
    const child = all.find((run) => run.workflowId === 'wf')?.id ?? '';
    const [waits] = pendingQuestions(await backend.getRunResults(child));
    await backend.answerQuestions(child, waits?.resultId ?? 0, [
      { id: OPINION_QUESTION, choices: ['Stop here'] },
    ]);
    await vi.runAllTimersAsync();
    const ended = await allRuns();
    expect(ended.map((run) => run.status)).toEqual(['failed', 'failed', 'failed']);
    for (const run of ended) {
      const rows = await backend.getRunResults(run.id);
      const went = rows.filter((row) => ['tell', 'sorry'].includes(row.nodeId));
      expect(went.filter((row) => row.status !== 'skipped')).toEqual([]);
    }
  });

  it('gives no memory and no run above the words that are open', async () => {
    await open(stubborn());
    const below = answers({ by: ['second'], whenOpen: 'fail' });
    await backend.saveWorkflow(below);
    const above = runs('top', 'wf');
    const top = await go(above);
    const run = (await allRuns()).filter((one) => one.workflowId === 'wf').at(-1);
    if (run === undefined) throw new Error('no run');
    const rows = await backend.getRunResults(run.id);
    expect(rows.find((row) => row.nodeId === 'write')).toBeDefined();
    for (const [workflow, id] of [
      [below, run.id],
      [above, top],
    ] as const) {
      const now = await backend.getRun(id);
      if (now === null) throw new Error('no run');
      const entry = buildMemoryEntry(workflow, now, await backend.getRunResults(id));
      expect(entry).toContain('did not agree about its answer.');
      expect(entry).not.toContain('The price is missing');
      if (id === run.id) expect(entry).not.toContain('Hello from Orchevia');
    }
  });

  it('gives the way for a failure no answer about which the AIs did not agree', async () => {
    const setting = { by: ['second'], whenOpen: 'fail' as const };
    const uses = await onFailure(setting, 'We say: {{node.write.output}}');
    const failed = await go(uses.workflow);
    const row = await uses.reported(failed);
    expect(row?.status).toBe('failed');
    expect(row?.error).toContain('node.write.output');
    const tells = await onFailure(setting, 'It is {{node.write.status}}.');
    const told = await go(tells.workflow);
    expect((await tells.reported(told))?.stdout).toContain('It is failed.');
  });

  it('lets the step fail when the person chose that before', async () => {
    await open(stubborn());
    const runId = await go(answers({ by: ['second'], whenOpen: 'fail' }));
    const [row] = await result(runId);
    expect(row.status).toBe('failed');
    expect(row.error).toBe(
      '“Second” disagrees with “Hello from Orchevia”. The price is missing.',
    );
    expect(await told(runId)).toBeUndefined();
  });

  it('does not use a correction that breaks a check of the person', async () => {
    const check = {
      says: 'No prices.',
      test: { kind: 'without' as const, words: ['euros'] },
    };
    await open(
      speaking({ second: [[against]] }, [
        {
          points: [{ point: 1, does: 'corrects', why: 'I forgot it.', quote: PRICE }],
          answer: RIGHT,
        },
      ]),
    );
    const setting = { by: ['second'], whenOpen: 'goOn' as const };
    const runId = await go(answers(setting, { checks: [check] }));
    const [row, found] = await result(runId);
    expect(row.stdout).toBe(WRONG);
    expect(found.corrected).toBeUndefined();
    expect(found.notUsed).toContain('The correction was not used.');
    expect(resultMetadata(row).checks).toBeDefined();
  });

  it('does not ask an AI again whose step publishes by itself', async () => {
    await open(speaking({ second: [[against]] }));
    const setting = { by: ['second'], whenOpen: 'goOn' as const };
    const runId = await go(answers(setting, { publishes: true }));
    const [, found] = await result(runId);
    expect(asked.map(({ by }) => by)).toEqual(['second']);
    expect(found.notUsed).toContain('sends or changes something by itself');
  });

  it('never takes a part of a long text for an agreement', async () => {
    await open(speaking({ second: [[fine]] }));
    const long = `${LIST}\n${'More words. '.repeat(11_000)}`;
    const runId = await go(answers({ by: ['second'] }), {}, long);
    const [, found] = await result(runId);
    expect(found.by[0]?.state).toBe('partly');
    expect(opinionLine(found).text).toBe('No other AI checked this answer.');
  });

  it('waits at a limit in the middle and asks nobody twice', async () => {
    await open(speaking({ second: [[fine]], third: [[fine]] }));
    const runId = await go(answers({ by: ['second', 'third'] }), { maxAgentAttempts: 2 });
    expect(await status(runId)).toBe('paused');
    expect(parts(await rowsOf(runId))).toEqual(['checked answer', 'checked opinion']);
    const run = await backend.getRun(runId);
    const pause = run?.execution?.usagePause;
    await backend.continueUsageRun(runId, pause?.id ?? 0, 4);
    await vi.runAllTimersAsync();
    expect(await status(runId)).toBe('succeeded');
    expect(asked.map(({ by }) => by)).toEqual(['second', 'third']);
    const workflow = answers({ by: ['second', 'third'] });
    expect(countAgentAttempts(workflow, await rowsOf(runId))).toBe(3);
  });

  /** A run whose first answer is there while the others are being asked. */
  async function inTheMiddle(): Promise<string> {
    await open(speaking({ second: [[fine]], third: [new Error('No credits left.')] }));
    await backend.saveWorkflow(answers({ by: ['second', 'third'] }));
    const { runId } = await backend.runWorkflow('wf', { list: LIST }, {});
    await vi.advanceTimersByTimeAsync(800);
    expect(parts(await rowsOf(runId))).toEqual([
      'checked answer',
      'running opinion',
      'running opinion',
    ]);
    return runId;
  }

  it('stops the check with the run', async () => {
    const runId = await inTheMiddle();
    await backend.cancelRun(runId);
    await vi.runAllTimersAsync();
    expect(parts(await rowsOf(runId))).toEqual([
      'checked answer',
      'checked opinion',
      'checked opinion',
      'cancelled',
    ]);
    expect(asked).toEqual([]);
    expect(await status(runId)).toBe('cancelled');
  });

  it('goes on after a restart without asking the first AI again', async () => {
    const runId = await inTheMiddle();
    const spoke = backend.opinions;
    // The app ends in the middle, and with it everything that it waited for.
    vi.clearAllTimers();
    backend = __setMockBackendForTests();
    backend.opinions = spoke;
    expect(await status(runId)).toBe('failed');
    expect(parts(await rowsOf(runId))).toEqual([
      'checked answer',
      'checked opinion',
      'checked opinion',
    ]);
    const { runId: next } = await backend.goOnWithRun(runId, false, 'request-1');
    await vi.runAllTimersAsync();
    expect(await status(next)).toBe('succeeded');
    const rows = await rowsOf(next);
    expect(parts(rows)[0]).toBe('checked answer');
    expect(resultMetadata(rows[0] as StoredNodeResult).reusedFrom).toBeDefined();
    expect(asked.map(({ by }) => by)).toEqual(['second', 'third']);
    expect(countAgentAttempts(answers({ by: ['second'] }), rows)).toBe(2);
  });

  it('asks nobody in a dry run and says so', async () => {
    await open(speaking({}));
    const runId = await go(answers({ by: ['second'] }), {
      dryRun: true,
      fixtures: {
        write: [{ status: 'succeeded', stdout: 'Fine.' }],
        tell: [{ status: 'succeeded', stdout: 'ok' }],
      },
    });
    const [row, found] = await result(runId);
    expect(row.stdout).toBe('Fine.');
    expect(asked).toEqual([]);
    expect(opinionLine(found).text).toBe(
      'No other AI was asked, because this is a sample answer.',
    );
    expect((await backend.runEvidence(runId)).opinions).toBeUndefined();
  });

  it('counts every question of a test on past work, and asks no person there', async () => {
    const stays: RawReply = {
      point: 1,
      does: 'defends',
      why: 'It is there.',
      quote: PRICE,
    };
    await open(
      speaking({ second: [[fine], [fine], [against], [against]] }, [{ points: [stays] }]),
    );
    const before = answers({ by: ['second'] });
    before.nodes = before.nodes.filter(({ id }) => id !== 'tell');
    before.edges = [
      { id: 'e1', source: 'start', target: 'write' },
      { id: 'e2', source: 'write', target: 'end' },
    ];
    await backend.keepExample(await go(before));
    const change = (more: Partial<NodeConfig>): Workflow => {
      const now = structuredClone(before);
      const step = now.nodes[1];
      if (step !== undefined) step.config = { ...step.config, ...more };
      return now;
    };
    const tried = async (now: Workflow): Promise<TrialCase | undefined> => {
      const allowed = { ask: true, read: false, ais: await backend.aiMarks() };
      const { id } = await backend.startTrial(now, before, [], allowed);
      await vi.runAllTimersAsync();
      return (await backend.getTrial(id))?.cases[0];
    };
    const agreed = await tried(change({ secondOpinion: { by: ['second'], rounds: 2 } }));
    expect(agreed?.verdict).toBe('same');
    // One answer and one opinion, and nobody knows what they cost here.
    expect(agreed).toMatchObject({ asked: ['write'], unknownCosts: 2 });
    expect(asked.map(({ by }) => by)).toEqual(['second', 'second']);
    // They do not agree: nobody decides that in a test.
    const other = change({ prompt: 'Now answer again.\n{{input.list}}' });
    const unsettled = await tried(other);
    expect(unsettled?.verdict).toBe('untested');
    expect(asked.slice(2).map(({ by }) => by)).toEqual(['second', 'writer', 'second']);
    expect(await backend.listRuns()).toHaveLength(1);
  });

  it('does not start with an AI that is gone or cannot be held to reading', async () => {
    await open(speaking({}));
    await expect(go(answers({ by: ['nobody'] }))).rejects.toThrow(
      "The AI that checks the answer ('nobody') is not there any more.",
    );
    await backend.saveAgentProfile({
      ...createDefaultProfile('custom'),
      id: 'script',
      name: 'Script',
      executable: 'my-ai',
    });
    await expect(go(answers({ by: ['script'] }))).rejects.toThrow(
      'cannot hold this AI to only reading',
    );
    const report = await backend.preflight(
      answers({ by: ['nobody', 'writer'] }),
      { kind: 'person', inputs: { list: LIST } },
      false,
    );
    const codes = report.findings.map(({ code }) => code);
    expect(codes).toContain('ai-missing');
    expect(codes).toContain('same-ai');
  });
});
