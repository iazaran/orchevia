import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { OutsideAction, OutsideState } from './actions';
import { __setMockBackendForTests, type Backend } from './backend';
import { exactIn, type ExactApproval } from './exact';
import { earlierIn, familyOf, handOver, type Known, type MockLine } from './mock-earlier';
import type { NodeConfig, StoredNodeResult, StoredRun, Workflow } from './workflow';

let backend: Backend;
let inside: {
  outside: OutsideAction[];
  runs: StoredRun[];
  settings: Map<string, string>;
};
let requests = 0;

beforeEach(() => {
  localStorage.clear();
  backend = __setMockBackendForTests();
  inside = backend as unknown as typeof inside;
});

/** Asks, and then does one thing. */
const gated = (config: NodeConfig): Workflow =>
  ({
    schemaVersion: 6,
    id: 'gated',
    name: 'Gated',
    nodes: [
      { id: 'start', type: 'start', position: { x: 0, y: 0 }, config: {} },
      {
        id: 'ok',
        type: 'approval',
        position: { x: 0, y: 1 },
        config: { message: 'Can this go out?', exact: true },
      },
      {
        id: 'send',
        type: config.githubOp === undefined ? 'message' : 'github',
        position: { x: 0, y: 2 },
        config,
      },
      { id: 'end', type: 'end', position: { x: 0, y: 3 }, config: {} },
    ],
    edges: [
      { id: 'a', source: 'start', target: 'ok' },
      { id: 'b', source: 'ok', target: 'send' },
      { id: 'c', source: 'send', target: 'end' },
    ],
  }) as unknown as Workflow;
const POST: NodeConfig = {
  workingDir: '/home/you/acme-api',
  githubOp: { op: 'commentIssue', number: 4, body: 'Lina comes.' },
};

const statusIs = (runId: string, status: string): Promise<void> =>
  vi.waitFor(async () => expect((await backend.getRun(runId))?.status).toBe(status), {
    timeout: 10_000,
  });

const asked = async (runId: string): Promise<{ id: number; exact: ExactApproval }> => {
  await statusIs(runId, 'paused');
  const row = (await backend.getRunResults(runId)).at(-1);
  const exact = exactIn(row);
  if (row === undefined || exact === null) throw new Error('It does not ask.');
  return { id: row.id, exact };
};

const answer = async (runId: string, yes: boolean): Promise<void> => {
  const { id, exact } = await asked(runId);
  const reviewed = { seen: exact.seen, edits: [] };
  await backend.approveRun(runId, yes, undefined, id, yes ? reviewed : undefined);
  await statusIs(runId, yes ? 'succeeded' : 'failed');
};

/** The run did not end well after all, and this is known of what it did. */
const brokeOff = async (runId: string, state: OutsideState): Promise<OutsideAction> => {
  const line = inside.outside.find((one) => one.runId === runId);
  const run = inside.runs.find((one) => one.id === runId);
  const rows = await backend.getRunResults(runId);
  const row = rows.filter((one) => one.nodeId === 'send').at(-1);
  if (line === undefined || run === undefined || row === undefined)
    throw new Error('It did nothing.');
  line.state = state;
  line.proof = 'none';
  run.status = 'failed';
  row.status = 'failed';
  return line;
};

const goOn = async (from: string): Promise<string> => {
  const plan = await backend.previewRecovery(from);
  const choices = Object.fromEntries(
    plan.nodes.map((one) => [one.nodeId, 'replay' as const]),
  );
  requests += 1;
  const request = `again-${String(requests)}`;
  return (await backend.recoverRun(from, choices, plan.fingerprint, request)).runId;
};

const first = async (config = POST): Promise<string> => {
  await backend.saveWorkflow(gated(config));
  const { runId } = await backend.runWorkflow('gated', {});
  await answer(runId, true);
  return runId;
};
const earlier = ({ exact }: { exact: ExactApproval }): unknown =>
  exact.actions[0]?.earlier?.map(({ line, found }) => [line, found]);

// Mirrors `family_of` and `hand_over` in `actions.rs`.
describe('the runs that do one and the same work', () => {
  const run = (id: string, recoveredFrom?: string, item?: [string, string]): StoredRun =>
    ({
      id,
      workflowId: item === undefined ? 'above' : 'below',
      execution: {
        ...(recoveredFrom !== undefined && { recoveredFrom }),
        ...(item !== undefined && {
          nested: {
            parentRunId: item[0],
            nodeId: 'each',
            resultId: 9,
            index: 0,
            item: item[1],
          },
        }),
      },
    }) as unknown as StoredRun;
  const known = (runs: StoredRun[]): Known => ({ runs, rowsOf: () => [] });
  const line = (runId: string): MockLine =>
    ({ id: 1, runId, nodeId: 'send', visit: 1, state: 'confirmed' }) as MockLine;

  it('has all that go on from the first one, also through others', () => {
    const all = known([run('a'), run('b', 'a'), run('c', 'b'), run('d', 'a'), run('x')]);
    const { name, own, others } = familyOf(all, 'c');
    expect([name, own, others]).toEqual(['a', ['c', 'b', 'a'], ['d']]);
    expect(familyOf(all, 'd').others).toEqual(['b', 'c']);
    // The first one can be gone. Its name stays.
    const left = known([run('b', 'a'), run('d', 'a')]);
    expect(familyOf(left, 'd')).toMatchObject({ name: 'a', own: ['d', 'a'] });
    expect(familyOf(left, 'd').others).toEqual(['b']);
  });

  it('has the runs that a step started for the same item', () => {
    const all = known([
      run('a'),
      run('b', 'a'),
      run('a-ana', undefined, ['a', 'Ana']),
      run('a-ben', undefined, ['a', 'Ben']),
      run('b-ana', undefined, ['b', 'Ana']),
    ]);
    expect(familyOf(all, 'b-ana')).toMatchObject({ own: ['b-ana', 'a-ana'], others: [] });
    expect(earlierIn(all, [line('a-ana'), line('a-ben')], 'b-ana', 'send')).toEqual([
      line('a-ana'),
    ]);
    // Nobody of the family is left, so the run above keeps it for them.
    const kept = handOver(all, [line('a-ana')], new Set(['a', 'a-ana', 'b-ana']));
    expect(kept).toMatchObject([{ runId: 'b' }]);
    const later = known([run('b', 'a'), run('b-new', undefined, ['b', 'Ana'])]);
    expect(earlierIn(later, kept, 'b-new', 'send')).toHaveLength(1);
    expect(earlierIn(later, kept, 'b', 'send')).toEqual([]);
  });
});

describe('what the preview knows of earlier tries', () => {
  it('sees what another run did that goes on from the same one', async () => {
    const one = await first();
    await brokeOff(one, 'failed');
    const two = await goOn(one);
    await answer(two, true);
    // Nobody has to answer a second time, and nothing goes out again.
    const three = await goOn(one);
    await statusIs(three, 'succeeded');
    expect(inside.outside.map(({ runId }) => runId)).toEqual([one, two]);

    const doubt = await brokeOff(two, 'uncertain');
    const four = await asked(await goOn(one));
    expect(earlier(four)).toEqual([[doubt.id, 'nobodyKnows']]);
  });

  // As in the core (`a_message_for_the_own_inbox_is_asked_about_each_time`).
  it('asks each time about a message for the own Inbox, which is nothing outside', async () => {
    for (const sendTo of ['inbox', '']) {
      const one = await first({ message: 'Lina comes.', sendTo });
      const run = inside.runs.find(({ id }) => id === one);
      if (run !== undefined) run.status = 'failed';
      for (const again of [await goOn(one), await goOn(one)]) {
        const { exact } = await asked(again);
        expect(exact.actions[0]?.done).toBeUndefined();
        expect(exact.actions[0]?.earlier).toBeUndefined();
        await answer(again, true);
      }
    }
    expect(await backend.listOutsideActions({})).toEqual([]);
    const told = await backend.listNotifications();
    expect(told.filter(({ kind }) => kind === 'message')).toHaveLength(6);
  });

  it('keeps what a deleted run did with its family, until the last one is gone', async () => {
    const one = await first();
    await brokeOff(one, 'failed');
    const two = await goOn(one);
    await answer(two, true);
    const { id } = await brokeOff(two, 'uncertain');
    const three = await goOn(two);
    await answer(three, false);
    // The one in the middle leaves it to the one before it.
    await backend.deleteRun(two);
    expect((await backend.listOutsideActions({ runId: one })).map((l) => l.id)).toContain(
      id,
    );
    const four = await goOn(three);
    expect(earlier(await asked(four))).toEqual([[id, 'nobodyKnows']]);
    await answer(four, false);
    // The first one leaves it to one that comes after it.
    await backend.deleteRun(one);
    const five = await goOn(four);
    expect(earlier(await asked(five))).toEqual([[id, 'nobodyKnows']]);
    await answer(five, false);
    for (const run of [three, four, five]) await backend.deleteRun(run);
    expect(await backend.listOutsideActions({})).toEqual([]);
  });

  it('writes no second draft when the first one is there', async () => {
    await backend.beginOutlookSignIn();
    const account = (await backend.finishOutlookSignIn())?.id ?? '';
    const one = await first({
      message: 'Thank you.',
      draft: { account, replyTo: 'AAMk1' },
    });
    const drafts = async (runId: string): Promise<unknown[]> => {
      const rows = await backend.getRunResults(runId);
      const said = rows.filter((row: StoredNodeResult) => row.nodeId === 'send').at(-1);
      const { message } = JSON.parse(said?.structuredJson ?? '{}') as {
        message?: { draft?: { id: string } };
      };
      const all = inside.settings.get('outlook.drafts') ?? '[]';
      return [message?.draft?.id, (JSON.parse(all) as unknown[]).length];
    };
    expect(await drafts(one)).toEqual(['sample-draft-1', 1]);
    const line = await brokeOff(one, 'uncertain');
    const two = await goOn(one);
    const { id } = await asked(two);
    await backend.settleOutsideAction(line.id, true);
    expect((await backend.lookAgain(two, id)).actions[0]?.done).toBe(true);
    await answer(two, true);
    expect(await drafts(two)).toEqual(['sample-draft-1', 1]);
    const [row] = (await backend.getRunResults(two)).filter(
      ({ nodeId }) => nodeId === 'send',
    );
    expect(await backend.lookAtReplyDraft(two, row?.id ?? 0)).toMatchObject({
      state: 'waiting',
    });
    expect(await backend.listOutsideActions({})).toHaveLength(1);
  });
});
