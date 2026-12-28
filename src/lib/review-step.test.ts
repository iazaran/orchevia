import { beforeEach, describe, expect, it, vi } from 'vitest';
import { exactIn } from './exact';
import { githubText } from './git-words';
import { __setMockBackendForTests, type Backend } from './backend';
import { answersIn, MOCK_CONVERSATIONS, namesIn } from './review-step';
import { resultMetadata } from './run-controls';
import { findChoices } from './step-choices';
import { stepValues } from './step-values';
import { toN8n } from './n8n';
import { decodeDocument } from './workflow-document';
import type { GitHubOp, StoredNodeResult, Workflow } from './workflow';

/** One GitHub step after another. */
const flow = (steps: Record<string, GitHubOp>, approval = false): Workflow => {
  const ids = ['start', ...(approval ? ['ok'] : []), ...Object.keys(steps), 'end'];
  return {
    schemaVersion: 6,
    id: 'review',
    name: 'Review',
    inputs: [{ name: 'reviewers', default: 'ana, acme/platform' }],
    nodes: ids.map((id, y) => ({
      id,
      type: id === 'start' || id === 'end' ? id : id === 'ok' ? 'approval' : 'github',
      position: { x: 0, y },
      config:
        id === 'ok'
          ? { message: 'Now?', exact: true }
          : steps[id] === undefined
            ? {}
            : { workingDir: '/home/you/shop', githubOp: steps[id] },
    })),
    edges: ids
      .slice(1)
      .map((target, i) => ({ id: `e${String(i)}`, source: ids[i] ?? '', target })),
  };
};

const ANSWERS = JSON.stringify([
  { id: 'example-1', answer: 'Fixed.', solved: true },
  { id: 'example-2' },
]);

describe('who is asked and what is answered', () => {
  it('reads names as the core does', () => {
    expect(namesIn('@ana, bob;Bob\n acme/platform')).toEqual([
      'ana',
      'bob',
      'acme/platform',
    ]);
    expect(namesIn('["ana", "coderabbitai[bot]"]')).toEqual(['ana', 'coderabbitai']);
    for (const [text, why] of [
      [' , ', 'no name'],
      ['a/b/c', 'a/b/c'],
      ['ana --draft', '--draft'],
      ['../ana', '../ana'],
    ] as const)
      expect(() => namesIn(text)).toThrow(why);
  });

  it('reads answers as the core does', () => {
    const text = `I looked at all of them.\n\`\`\`json\n[{"id": "T1", "answer": "Done.", "solved": true}, {"id": "T2", "answer": " No. ", "solved": "no"}, {"id": "T3"}]\n\`\`\``;
    expect(answersIn(text)).toEqual([
      { id: 'T1', answer: 'Done.', solved: true },
      { id: 'T2', answer: 'No.', solved: false },
      { id: 'T3', answer: '', solved: false },
    ]);
    expect(answersIn('{"id": "T1", "answer": "Yes.", "solved": "yes"}')).toHaveLength(1);
    expect(answersIn('[]')).toEqual([]);
    for (const [wrong, why] of [
      ['- I fixed it', 'JSON list'],
      ['[{"answer": "Yes."}]', 'JSON list'],
      ['[{"id": "T1"}, {"id": "T1"}]', 'twice'],
    ] as const)
      expect(() => answersIn(wrong)).toThrow(why);
  });
});

describe('the steps in the preview', () => {
  let backend: Backend;
  beforeEach(() => {
    localStorage.clear();
    backend = __setMockBackendForTests();
  });

  const row = async (runId: string, id: string): Promise<StoredNodeResult> => {
    const rows = await backend.getRunResults(runId);
    const found = rows.filter((one) => one.nodeId === id).at(-1);
    if (found === undefined) throw new Error(`no result of ${id}`);
    return found;
  };
  const ends = (runId: string, status: string): Promise<void> =>
    vi.waitFor(async () => expect((await backend.getRun(runId))?.status).toBe(status), {
      timeout: 10_000,
    });

  it('push, ask, wait and answer, and each that sends has its line', async () => {
    await backend.saveWorkflow(
      flow({
        push: { op: 'pushBranch' },
        ask: { op: 'askReview', reviewers: '{{input.reviewers}}' },
        wait: { op: 'waitReview', reviewer: 'coderabbitai' },
        say: {
          op: 'postComment',
          number: 4,
          body: '{{node.wait.decision}}: {{node.wait.open}}',
        },
        answer: { op: 'answerConversations', answers: ANSWERS, markSolved: true },
      }),
    );
    const { runId } = await backend.runWorkflow('review', {});
    await ends(runId, 'succeeded');
    expect((await row(runId, 'ask')).stdout).toContain('ana, acme/platform');
    expect((await row(runId, 'answer')).stdout).toContain('1 answered, 1 marked');
    expect(resultMetadata(await row(runId, 'wait')).review).toMatchObject({
      decision: 'commented',
      conversations: MOCK_CONVERSATIONS,
    });
    const lines = await backend.listOutsideActions({ runId });
    expect(lines.map((one) => one.nodeId).sort()).toEqual([
      'answer',
      'ask',
      'push',
      'say',
    ]);
    expect(lines.find((one) => one.nodeId === 'say')?.content).toBe('commented: 2');
  });

  it('only shows them in a rehearsal, and does not wait', async () => {
    await backend.saveWorkflow(
      flow({
        push: { op: 'pushBranch' },
        wait: { op: 'waitReview' },
        answer: { op: 'answerConversations', answers: ANSWERS },
      }),
    );
    const { runId } = await backend.runWorkflow('review', {}, { rehearsal: true });
    await ends(runId, 'succeeded');
    expect(await backend.listOutsideActions({ runId })).toEqual([]);
    expect(resultMetadata(await row(runId, 'wait')).review).toMatchObject({
      decision: 'notYet',
    });
    expect(resultMetadata(await row(runId, 'answer')).rehearsed).toMatchObject({
      what: 'Answer conversations of the pull request of this branch',
      text: 'Fixed.',
    });
  });

  it('stops at an answer to something else', async () => {
    const answers = '[{"id": "other", "answer": "Fixed."}]';
    await backend.saveWorkflow(flow({ answer: { op: 'answerConversations', answers } }));
    const { runId } = await backend.runWorkflow('review', {});
    await ends(runId, 'failed');
    expect((await row(runId, 'answer')).error).toContain(
      'no conversation with the id other',
    );
  });

  it('shows each answer with its place before a yes', async () => {
    await backend.saveWorkflow(
      flow(
        {
          push: { op: 'pushBranch' },
          answer: { op: 'answerConversations', answers: ANSWERS, markSolved: true },
        },
        true,
      ),
    );
    const { runId } = await backend.runWorkflow('review', {});
    await ends(runId, 'paused');
    const asked = exactIn(await row(runId, 'ok'));
    expect(asked?.actions.map((one) => [one.kind, one.editable])).toEqual([
      ['pullRequest', false],
      ['comment', true],
    ]);
    expect(asked?.actions[1]?.fields).toEqual([
      {
        name: 'src/cart.ts, line 12 (coderabbitai), then marked as solved',
        value: 'Fixed.',
      },
    ]);
  });
});

describe('the steps elsewhere in the app', () => {
  it('are found with the words that people type', () => {
    for (const [query, id] of [
      ['push', 'push'],
      ['ask for review', 'ask-review'],
      ['wait for review', 'wait-review'],
      ['coderabbit', 'wait-review'],
      ['answer comments', 'answer-review'],
    ] as const)
      expect([query, findChoices(query).choices[0]?.id]).toEqual([query, id]);
  });

  it('read as a sentence', () => {
    expect(githubText({ op: 'askReview', number: 7, reviewers: 'ana' })).toBe(
      'Ask for a review of pull request #7: ana',
    );
    expect(githubText({ op: 'waitReview', reviewer: 'coderabbitai' })).toBe(
      'Wait until coderabbitai reviewed the pull request',
    );
    expect(githubText({ op: 'waitReview' })).toBe(
      'Wait until somebody reviewed the pull request',
    );
  });

  it('are kept in a file, and a wrong value is refused', () => {
    const steps = flow({
      ask: { op: 'askReview', number: 0, reviewers: 'ana', again: true },
      wait: { op: 'waitReview', number: 0, goOn: true },
    });
    const kept = decodeDocument(JSON.stringify(steps), [], {});
    expect(kept.nodes.map((node) => node.config.githubOp)).toEqual(
      steps.nodes.map((node) => node.config.githubOp),
    );
    const wrong = JSON.stringify(steps).replace('"goOn":true', '"goOn":"yes"');
    expect(() => decodeDocument(wrong, [], {})).toThrow('Invalid goOn');
  });

  it('offer the values of a review to later steps', () => {
    const steps = flow({ wait: { op: 'waitReview' }, push: { op: 'pushBranch' } });
    const offered = stepValues(steps, 'push').map((one) => one.value);
    for (const name of ['conversations', 'open', 'decision'])
      expect(offered).toContain(`{{node.wait.${name}}}`);
  });

  it('never let an exported push go to the main branch by itself', () => {
    const made = toN8n(flow({ push: { op: 'pushBranch' }, wait: { op: 'waitReview' } }));
    const json = JSON.stringify(made.workflow);
    expect(json).toContain('!= main');
    expect(json).toContain('Wait for a review: Orchevia only.');
  });
});
