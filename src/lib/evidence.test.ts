import { expect, it } from 'vitest';
import example from '../test/evidence.json';
import {
  evidenceMarkdown,
  firstLine,
  inPlainWords,
  NOT_TESTED,
  proofGroups,
  type Evidence,
  type ProofGroupId,
  type ProofLine,
} from './evidence';
import { createEmptyWorkflow } from './workflow';

const evidence = example as unknown as Evidence;
const counts = { ran: 0, failed: 0, skipped: 0, repaired: 0, outdated: 0, open: 0 };
const lines = (id: ProofGroupId, from = evidence): ProofLine[] =>
  proofGroups(from).find((group) => group.id === id)?.lines ?? [];
const words = (line: ProofLine | undefined): string =>
  (line?.notes ?? [])
    .map((note) => `${note.words} ${note.quote ?? ''}`.trim())
    .join('\n');

it('says in the first line what ran and what is open', () => {
  const say = (some: Partial<Evidence['counts']>, status = evidence.status): string =>
    firstLine({ ...evidence, status, checks: [], counts: { ...counts, ...some } });
  expect(say({ ran: 3, skipped: 1, open: 1 })).toBe(
    '3 checks ran, 1 was skipped. 1 thing is open.',
  );
  expect(say({ ran: 1 })).toBe('1 check ran. Nothing is open.');
  expect(say({})).toBe(
    'No test or check ran. Read the answer yourself before you use it.',
  );
  expect(say({}, 'paused')).toBe(
    'This run is not over yet. This is what is known so far. No test or check ran.',
  );
  // Without an answer of an AI there is none to read.
  expect(firstLine({ ...evidence, checks: [], statements: [], counts })).toBe(
    'No test or check ran.',
  );
  expect(say({ open: 2 })).toContain('No test or check ran.');
  expect(say({ open: 2 })).toContain('2 things are open.');
  expect(say({ skipped: 2 })).toBe('No check ran, 2 were skipped.');
  expect(say({ ran: 1, skipped: 2, open: 2 })).toBe(
    '1 check ran, 2 were skipped. 2 things are open.',
  );
  expect(say({ ran: 4, failed: 1, repaired: 2, outdated: 1, open: 1 })).toBe(
    '4 checks ran. 1 check failed. 2 checks failed at first and passed later. 1 thing changed since. 1 thing is open.',
  );
  expect(say({ ran: 2 }, 'paused')).toBe(
    'This run is not over yet. This is what is known so far. 2 checks ran. Nothing is open.',
  );
});

it('says why the list has more checks than the first line counts', () => {
  const { ran, skipped } = evidence.counts;
  expect(lines('checks')).toHaveLength(ran + skipped + 2);
  expect(firstLine(evidence)).toContain(
    '4 checks ran, 2 were skipped. The list also has 1 earlier try of one of these checks. 1 result in the list comes from an earlier run.',
  );
  const again = evidence.checks.flatMap((check) => [
    check,
    { ...check, key: check.key + '2' },
  ]);
  expect(firstLine({ ...evidence, checks: again })).toContain(
    'The list also has 2 earlier tries of these checks. 2 results in the list come from an earlier run.',
  );
});

it('keeps the words of an AI apart from what really ran', () => {
  const [first, second] = lines('statements');
  expect(first?.state?.words).toBe('Says it is fine');
  expect(words(first)).toContain('What really ran, with the result “Passed”: pytest -q');
  expect(second?.state?.words).toBe('Says it is not fine (P1)');
  expect(words(second)).toContain(`I tested an order of 100 on a phone.\n${NOT_TESTED}`);
  expect(words(second)).toContain(
    'A test that it proposes. It was not run: An order of exactly 100 ships for free.',
  );
  // No line of an AI looks like a result.
  for (const line of lines('statements'))
    expect(line.state?.pill).toBe('status-cancelled');
});

it('shows both sides of a disagreement, and which one the run went on with', () => {
  const [line, level] = lines('disagreements');
  expect(line?.title).toBe('shipping.py:2');
  expect(words(line)).toBe(
    [
      'First reviewer: Says it is fine. The change works. All tests pass.',
      'Second reviewer: Says it is not fine (P1). Orders of exactly 100 pay for shipping.',
      'The run went on with First reviewer. The step “Do both agree?” chose: Yes.',
      'The next step was “Write the answer”.',
      'The step “Tests” really tested 100, with the result “Failed”: E  assert free(100) is True',
      'A proposed test. It was not run: An order of exactly 100 ships for free.',
    ].join('\n'),
  );
  expect(level?.state?.words).toBe('Settled');
  const { wentOn: _, ...open } = evidence.disagreements[0] ?? { sides: [] };
  expect(
    words(lines('disagreements', { ...evidence, disagreements: [open] })[0]),
  ).toContain('Nothing in this run decided between them.');
});

it('tells how each check ended, and why one did not run', () => {
  const checks = lines('checks');
  expect(checks.map((line) => line.state?.words)).toEqual([
    'Failed',
    'Passed',
    'Passed',
    'Yes',
    'Failed',
    'Skipped',
    'Skipped',
    'Passed',
  ]);
  expect(words(checks[0])).toMatch(
    /3 tests passed\. 1 test failed\.\nIt says: .*\nA later try passed, on /,
  );
  expect(words(checks[1])).toMatch(
    /It ran on commit 4be1f0c2a7 with 1 changed file\.\nCommit 9d04c7b1e6 has exactly these files\.\nChanged since, on .* shipping\.py/,
  );
  expect(checks[3]?.title).toBe('Do both agree?');
  expect(words(checks[3])).toBe(
    'It asked: node.one.output verdict PASS\nThis only looks at the answer of an AI. It checks no result.',
  );
  // “Tests” is the name of the step and what it does.
  expect(checks[1]?.about).toEqual(['Tests', 'exit code 0']);
  expect(words(checks[5])).toBe('A person left this step out.');
  expect(words(checks[6])).toBe('It was not needed, because the run went another way.');
  expect(words(checks[7])).toBe(
    'The result comes from an earlier run. It did not run again.',
  );
});

it('marks what changed since it was read', () => {
  const [change, answer, code, table] = lines('about');
  expect([change?.state?.words, words(change)]).toEqual([
    'Changed since',
    'Changed since. The newest commit is 9d04c7b1e6.',
  ]);
  expect(change?.url).toBe('https://github.com/harbour/shop/pull/42');
  expect([answer?.state?.words, words(answer)]).toEqual(['New', 'It is still the same.']);
  expect(words(code)).toMatch(/^Changed since, on /);
  expect(words(table)).toBe(
    '3 rows were added.\n1 was there already.\n2 wait for a person.',
  );
});

it('says who decided, and where', () => {
  const [answers, feedback, yes, itself, entries, looked] = lines('decisions');
  expect(answers?.about).toEqual(['on the computer']);
  expect(words(answers)).toContain('No answer. The AI was to decide itself.');
  expect(words(feedback)).toContain('Done again because of it: Correct it, Tests.');
  expect(yes?.about).toEqual(['in Phone of Noor (a1b2c3)']);
  expect(words(yes)).toBe(
    [
      'In the words of the person: Yes, but shorter.',
      'The person changed the words of this: Send the message to Noor',
      'Let through: “open until 22:00”. The note says: I called them.',
    ].join('\n'),
  );
  // Nobody knows where it was, so nothing is said.
  expect(itself?.about).toEqual([]);
  expect(words(entries)).toBe('2 entries.\nPut into the table.');
  expect(words(looked)).toBe('A person looked there and said that it was not sent.');
});

it('leaves empty groups out and puts what is open first', () => {
  expect(proofGroups(evidence).map((group) => group.id)).toEqual([
    'open',
    'checks',
    'disagreements',
    'statements',
    'instead',
    'languages',
    'decisions',
    'outside',
    'about',
  ]);
  const { instead: _, languages: _asked, ...rest } = evidence;
  const none = { open: [], checks: [], disagreements: [], statements: [], decisions: [] };
  expect(proofGroups({ ...rest, ...none, outside: [], about: [] })).toEqual([]);
});

it('says in which language an AI was asked to write', () => {
  const titles = (asked: object): string[] =>
    lines('languages', {
      ...evidence,
      languages: [
        { step: 'Reply', at: evidence.startedAt, wanted: '', app: 'nl', ...asked },
      ],
    }).map(({ title }) => title);
  expect(lines('languages')[0]?.title).toBe(
    'The text is in French, so the AI was asked to reply in this language.',
  );
  expect(titles({ wanted: 'automatic', found: ['fr', 'de', 'en'] })).toEqual([
    'The texts are in French, German and English, so the AI was asked to reply to each in its language.',
  ]);
  expect(titles({ wanted: 'automatic', unclear: true })).toEqual([
    'Orchevia did not recognize the language of the text. The AI was asked to go by the text, and to reply in Dutch when it is not clear.',
  ]);
  expect(titles({ wanted: 'es' })).toEqual([
    'The AI was asked to write everything in Spanish.',
  ]);
});

it('lists what other AIs say, with their quotes and what became of it', () => {
  const said = {
    by: 'codex',
    says: 'disagrees' as const,
    words: '120 euros',
    why: 'The list says 140.',
    quote: 'Double room: 140 euros',
    from: 'Price list',
    inAnswer: true,
    end: 'open' as const,
  };
  const one = {
    nodeId: 'write',
    step: 'Answer the guest',
    writer: 'Claude',
    by: [
      { id: 'codex', name: 'Codex', state: 'checked' as const },
      { id: 'local', name: 'Local', state: 'wrongForm' as const },
    ],
    points: [said],
  };
  const [open] = lines('opinions', { ...evidence, opinions: [one] });
  expect(open?.state?.words).toBe('Open');
  expect(open?.title).toBe('Codex disagrees with this answer.');
  expect(words(open)).toContain('Local did not check the answer');
  expect(words(open)).toContain(
    'Orchevia found this quote in “Price list”. Double room: 140 euros',
  );
  const decided = {
    ...one,
    decided: { chosen: 'keep' as const },
    device: { name: 'Phone' } as never,
  };
  const [closed] = lines('opinions', { ...evidence, opinions: [decided] });
  expect(closed?.state?.words).toBe('Decided');
  // Somebody else reads the copy.
  const copy = evidenceMarkdown({ ...evidence, opinions: [decided] });
  expect(copy).toContain('A person kept the answer as it was.');
  expect(copy).toContain('These are opinions of AIs.');
  expect(copy).not.toMatch(/You kept/);
  // An older app does not send any.
  expect(lines('opinions')).toEqual([]);
});

it('writes everything as a text that cannot turn into something else', () => {
  const text = evidenceMarkdown({
    ...evidence,
    practice: 'rehearsal',
    workflowName: 'Shop [x](https://bad.example)',
    statements: [
      { nodeId: 'a', step: 'AI', findings: 0, words: 'Fine `code` **bold**\n# Title' },
    ],
  });
  expect(text).toContain('# Shop [x] (https://bad.example)\n');
  expect(text).toContain('**This was a rehearsal.');
  expect(text).toContain('- Nobody knows whether this was sent\n  - Tell the team\n');
  expect(text).toContain('- **Says** `Fine ˋcodeˋ **bold** # Title`\n');
  expect(text).toContain(
    'These are statements of an AI. They are not results that Orchevia saw.',
  );
  expect(text.match(/^#+ .*$/gm)).toHaveLength(10);
  expect(text).toContain('- Claude reached its limit, so Ollama did this step.');
});

it('names a row of a table by its words, and entries are never just “passed”', () => {
  const [row] = lines('outside', {
    ...evidence,
    outside: [
      {
        id: 9,
        kind: 'file',
        state: 'confirmed',
        proof: 'answer',
        target: '/home/ada/Bills/Invoices.csv',
        title: 'Blue Harbor · INV-7',
        step: 'Keep the invoices',
        at: '2026-12-24T10:00:00Z',
      } as unknown as Evidence['outside'][number],
    ],
  });
  expect(row).toMatchObject({
    title: 'Blue Harbor · INV-7',
    place: '/home/ada/Bills/Invoices.csv',
    about: ['in Invoices.csv', 'Keep the invoices'],
  });
  expect(row?.notes).toEqual([{ words: 'Orchevia wrote it.' }]);
  const [entries] = lines('checks', {
    ...evidence,
    checks: [
      {
        key: 'k',
        nodeId: 'n',
        step: 'Keep the invoices',
        kind: 'records',
        what: '',
        outcome: 'passed',
      },
    ],
  });
  expect(entries?.state?.words).toBe('Looked through');
});

it('asks the question of a condition in the words of its editor', () => {
  const workflow = {
    ...createEmptyWorkflow('Two reviews'),
    nodes: [
      { id: 'one', type: 'agent' as const, label: 'First look', config: {} },
      {
        id: 'both',
        type: 'condition' as const,
        label: 'Do both agree?',
        config: {
          condition: {
            logic: 'and' as const,
            clauses: [{ left: 'node.one.output', op: 'contains' as const, right: 'yes' }],
          },
        },
      },
    ].map((node) => ({ ...node, position: { x: 0, y: 0 } })),
  };
  const known = evidence.checks.find(({ nodeId }) => nodeId === 'both');
  const again = { kind: 'checkFailed' as const, step: known!.step, words: known!.what };
  const other = { ...again, kind: 'fact' as const };
  const plain = inPlainWords(
    { ...evidence, open: [again, other, { ...again, step: 'Another step' }] },
    workflow,
  );
  const asked = plain.checks.find(({ nodeId }) => nodeId === 'both')?.what ?? '';
  // Also where it is still open. What is no question of a condition stays.
  expect(plain.open).toEqual([
    { ...again, words: asked },
    other,
    { ...again, step: 'Another step' },
  ]);
  expect(asked).toContain('First look');
  expect(asked).not.toContain('node.');
  expect(evidenceMarkdown(plain)).toContain(asked);
  // A run whose steps nobody knows any more keeps what was recorded.
  expect(inPlainWords(evidence, null)).toBe(evidence);
  expect(inPlainWords(evidence, { ...workflow, nodes: [] })).toEqual(evidence);
});
