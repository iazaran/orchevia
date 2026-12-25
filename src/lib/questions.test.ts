import { describe, expect, it } from 'vitest';
import fixture from '../test/questions-parity.json';
import {
  ANSWERED,
  ASKING,
  FEEDBACK_CHECK,
  allowedRounds,
  historySection,
  openQuestions,
  parseQuestions,
  pendingQuestions,
  protocolSection,
  validateAnswers,
  visitHistory,
  type Answer,
  type AskedRound,
  type Question,
} from './questions';
import type { StoredNodeResult } from './workflow';

const row = (
  id: number,
  nodeId: string,
  status: string,
  meta: unknown = {},
): StoredNodeResult => ({
  id,
  runId: 'r',
  nodeId,
  status,
  stdout: '',
  stderr: '',
  startedAt: '2026-12-03T10:00:00Z',
  structuredJson: JSON.stringify(meta),
});

describe('questions parity with the engine', () => {
  it.each(fixture.parse)('parses: $name', ({ reply, expected }) => {
    expect(parseQuestions(reply)).toEqual(expected);
  });

  it('writes the same prompt sections', () => {
    expect(protocolSection(0, 3)).toBe(fixture.protocolFirst);
    expect(protocolSection(3, 3)).toBe(fixture.protocolLast);
    const history: AskedRound[] = fixture.history.map((round, index) => ({
      resultId: index + 1,
      round,
      answers: fixture.historyAnswers[index] ?? [],
    }));
    expect(historySection(history)).toBe(fixture.historyText);
  });
});

describe('answers', () => {
  const questions: Question[] = [
    {
      id: 'topics',
      header: 'Topics',
      question: 'Which topics?',
      options: [{ label: 'A' }, { label: 'B' }],
      multiSelect: true,
    },
    {
      id: 'tone',
      question: 'Which tone?',
      options: [{ label: 'Formal' }, { label: 'Casual' }],
    },
    { id: 'notes', question: 'Anything else?' },
  ];

  it('are tidied into question order, left-out ones decided by the AI', () => {
    expect(
      validateAnswers(questions, [
        { id: 'tone', choices: ['Formal'], text: ' keep it short ' },
        { id: 'topics', choices: ['A', 'B', 'A'] },
      ]),
    ).toEqual([
      { id: 'topics', choices: ['A', 'B'] },
      { id: 'tone', choices: ['Formal'], text: 'keep it short' },
      { id: 'notes' },
    ]);
  });

  it.each([
    [[{ id: 'budget' }], "There is no question 'budget' to answer."],
    [[{ id: 'tone' }, { id: 'tone' }], "Question 'tone' is answered twice."],
    [[{ id: 'tone', choices: ['Formal', 'Casual'] }], "'Which tone?' takes one choice."],
    [[{ id: 'topics', choices: ['C'] }], "'C' is not one of the choices."],
    [
      [{ id: 'notes', text: 'x'.repeat(4001) }],
      'Answers must be at most 4000 characters.',
    ],
  ] as [Answer[], string][])('refuses %j', (answers, message) => {
    expect(() => validateAnswers(questions, answers)).toThrow(message);
  });
});

describe('a visit', () => {
  const round = {
    questions: { round: 1, intro: 'Hi', items: [{ id: 'q1', question: 'Why?' }] },
  };
  it('waits while its latest row asks, and forgets its rounds after a result', () => {
    const rows = [
      row(1, 's', 'succeeded'),
      row(2, 's', ASKING, round),
      row(3, 's', ANSWERED, { answers: [{ id: 'q1', text: 'Because' }] }),
      row(4, 's', ASKING, {
        questions: { round: 2, items: [{ id: 'q1', question: 'And?' }] },
      }),
      row(5, 't', ASKING, round),
      row(6, 't', ANSWERED, { answers: [] }),
      // A feedback check on the step leaves its questions open.
      row(7, 's', FEEDBACK_CHECK),
    ];
    expect([...openQuestions(rows)]).toEqual(['s']);
    const history = visitHistory(rows, 's');
    expect(history.map((h) => [h.resultId, h.answers])).toEqual([
      [2, [{ id: 'q1', text: 'Because' }]],
      [4, null],
    ]);
    const pending = pendingQuestions(rows);
    expect(pending).toHaveLength(1);
    expect(pending[0]?.resultId).toBe(4);
    expect(pending[0]?.earlier).toHaveLength(1);
    expect(visitHistory([...rows, row(7, 's', 'succeeded')], 's')).toEqual([]);
  });

  it('keeps a decision about opinions apart from the questions of the step', () => {
    const decision = {
      questions: { round: 1, items: [{ id: 'choice', question: 'Which one?' }] },
      secondOpinion: { part: 'asks' },
    };
    const rows = [
      row(1, 's', ASKING, round),
      row(2, 's', ANSWERED, { answers: [{ id: 'q1', text: 'Because' }] }),
      row(3, 's', FEEDBACK_CHECK, { secondOpinion: { part: 'answer' } }),
      row(4, 's', ASKING, decision),
    ];
    expect([...openQuestions(rows)]).toEqual(['s']);
    // The AI of the step never hears about it as its own question.
    expect(visitHistory(rows, 's').map((h) => h.resultId)).toEqual([1]);
    expect(pendingQuestions(rows)).toMatchObject([{ resultId: 4, earlier: [] }]);
    const answered = row(5, 's', ANSWERED, { answers: [{ id: 'choice', text: 'x' }] });
    expect(pendingQuestions([...rows, answered])).toEqual([]);
    expect(visitHistory([...rows, answered], 's')).toHaveLength(1);
  });

  it('knows when a step may have done something before it asked', () => {
    const asks = (about: object): boolean | undefined =>
      pendingQuestions([row(1, 's', ASKING, { ...round, ...about })])[0]?.mayHaveActed;
    expect(asks({})).toBe(false);
    expect(asks({ sent: 12 })).toBe(true);
    // It asked before it did anything.
    expect(asks({ sent: 12, untouched: true })).toBe(false);
  });

  it('allows the default rounds within the limits', () => {
    expect(allowedRounds(undefined)).toBe(3);
    expect(allowedRounds(0)).toBe(1);
    expect(allowedRounds(99)).toBe(10);
  });
});
