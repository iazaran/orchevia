import { describe, expect, it } from 'vitest';
import type { Check } from './checks';
import {
  aboutProofs,
  correctedEntry,
  correctionsIn,
  differences,
  howTested,
  possibleWitnesses,
  proposeChecks,
  witnesses,
  writerOf,
  writersOf,
} from './corrections';
import type { RunFeedback } from './feedback';
import type { StoredNodeResult, Workflow, WorkflowNode } from './workflow';

type Entry = Parameters<typeof correctedEntry>[2];

const step = (
  id: string,
  type: WorkflowNode['type'],
  config: WorkflowNode['config'] = {},
): WorkflowNode => ({ id, type, label: id, position: { x: 0, y: 0 }, config });

/** A mail and the booking come in, an AI writes, a person looks, it goes out. */
const reply: Workflow = {
  schemaVersion: 6,
  id: 'reply',
  name: 'Answer a guest',
  inputs: [
    { name: 'mail', label: 'The mail', type: 'text' },
    { name: 'booking', label: 'The booking', type: 'text' },
  ],
  nodes: [
    step('start', 'data'),
    step('sort', 'agent', { prompt: 'Is it a question? {{input.mail}}' }),
    step('write', 'agent', { prompt: 'Answer {{input.mail}} with {{input.booking}}.' }),
    step('look', 'approval'),
    step('send', 'message'),
  ],
  edges: [
    ['start', 'sort'],
    ['sort', 'write'],
    ['write', 'look'],
    ['look', 'send'],
  ].map(([source = '', target = ''], at) => ({ id: `e${String(at)}`, source, target })),
} as unknown as Workflow;
const writer = reply.nodes[2] as WorkflowNode;

let next = 0;
const row = (
  nodeId: string,
  status: string,
  stdout: string,
  about: object = {},
): StoredNodeResult =>
  ({
    id: (next += 1),
    runId: 'run-1',
    nodeId,
    status,
    stdout,
    stderr: '',
    structuredJson: JSON.stringify(about),
  }) as unknown as StoredNodeResult;

const rules = (found: Check[]): string[] => found.map(({ says }) => says);
const propose = (before: string, after: string, note = ''): Check[] =>
  proposeChecks({ before, after, note }, writer, reply);

describe('what was corrected in a run', () => {
  const offer = 'Dear Lina, you get 20% off your stay.';
  const plain = 'Dear Lina, thank you for your booking.';
  const exact = (action: object): object => ({
    exact: { actions: [{ nodeId: 'send', step: 'send', content: plain, ...action }] },
  });

  it('finds the words that a person changed before they went out', () => {
    const rows = [
      row('sort', 'succeeded', 'yes'),
      row('write', 'succeeded', offer),
      row('look', 'approved', '', exact({ edited: true, before: offer })),
    ];
    expect(correctionsIn(reply, rows)).toEqual([
      expect.objectContaining({ nodeId: 'write', before: offer, after: plain, note: '' }),
    ]);
    // Without a change there is nothing to ask about.
    expect(correctionsIn(reply, [row('look', 'approved', '', exact({}))])).toEqual([]);
  });

  it('finds a no with its reason, and nothing in a practice run', () => {
    const rows = [
      row('write', 'succeeded', offer),
      row('look', 'rejected', 'No discounts, please.'),
    ];
    expect(correctionsIn(reply, rows)).toEqual([
      expect.objectContaining({
        nodeId: 'write',
        before: offer,
        after: '',
        note: 'No discounts, please.',
      }),
    ]);
    expect(correctionsIn(reply, [rows[0]!, row('look', 'rejected', ' ')])).toEqual([]);
    const sample = row('look', 'rejected', 'No.', { simulated: true });
    expect(correctionsIn(reply, [rows[0]!, sample])).toEqual([]);
  });

  it('knows the step of a rejected action by the action itself', () => {
    // The question names the summary of one AI, and the letter is of another one.
    const letter = 'Dear Lina, the pool is free for you.';
    const nodes = [
      step('start', 'data'),
      step('sum', 'agent', { prompt: 'Sum it up.' }),
      step('write', 'agent', { prompt: 'Write.' }),
      step('look', 'approval', { message: 'About {{node.sum.output}}. Send it?' }),
      step('send', 'message', { message: '{{node.write.output}}' }),
      step('tell', 'message', { message: '{{node.sum.output}}' }),
    ];
    const edges = nodes.slice(1).map(({ id }, at) => ({
      id: `e${String(at)}`,
      source: nodes[at]?.id ?? '',
      target: id,
    }));
    const flow: Workflow = { ...reply, nodes, edges };
    const rejected = (...actions: [string, string][]): ReturnType<typeof correctionsIn> =>
      correctionsIn(flow, [
        row('sum', 'succeeded', 'A question about the pool'),
        row('write', 'succeeded', letter),
        row('look', 'rejected', 'Nothing is free.', {
          exact: {
            actions: actions.map(([nodeId, content]) => ({
              nodeId,
              step: nodeId,
              content,
            })),
          },
        }),
      ]);
    const [one] = rejected(['send', letter]);
    expect(one).toMatchObject({ nodeId: 'write', before: letter });
    expect(one?.mayBe).toBeUndefined();
    // Two actions with the words of two steps: only the person can tell.
    const [two] = rejected(['send', letter], ['tell', 'A question about the pool']);
    expect(two?.mayBe).toEqual([
      { nodeId: 'write', before: letter, after: '' },
      { nodeId: 'sum', before: 'A question about the pool', after: '' },
    ]);
  });

  it('finds feedback with what came after it, once it is finished', () => {
    const [first, second] = [
      row('write', 'succeeded', offer),
      row('write', 'succeeded', plain),
    ];
    const item = {
      id: 4,
      runId: 'run-1',
      nodeId: 'write',
      resultId: first.id,
      text: 'No discounts.',
      status: 'verified',
    } as unknown as RunFeedback;
    expect(correctionsIn(reply, [first, second], [item])).toEqual([
      expect.objectContaining({
        key: 'feedback/4',
        before: offer,
        after: plain,
        note: 'No discounts.',
      }),
    ]);
    const open = { ...item, status: 'correcting' } as RunFeedback;
    expect(correctionsIn(reply, [first, second], [open])).toEqual([]);
  });

  it('names the AI step that wrote the words, not the nearest one', () => {
    const rows = [row('sort', 'succeeded', offer), row('write', 'succeeded', 'Other.')];
    expect(writerOf(reply, 'send', rows, `Hello. ${offer}`)).toBe('sort');
    expect(writerOf(reply, 'send', rows)).toBe('write');
    expect(writerOf(reply, 'sort', rows)).toBe('sort');
    expect(writerOf(reply, 'start', rows)).toBeNull();
  });

  describe('with the words of two AI steps in one comment', () => {
    const fast = 'The names are clear. Nothing else to look at.';
    const deep = 'The total is wrong when the list is empty. Please add a test for it.';
    const text = `Quick look\n${fast}\n\nDeep look\n${deep}`;
    const review: Workflow = {
      ...reply,
      nodes: [
        step('start', 'data'),
        step('fast', 'agent', { prompt: 'Look.' }),
        step('deep', 'agent', { prompt: 'Look well.' }),
        step('look', 'approval'),
        step('send', 'message', {
          message: 'Quick look\n{{node.fast.output}}\n\nDeep look\n{{node.deep.output}}',
        }),
      ],
      edges: ['start>fast', 'start>deep', 'fast>look', 'deep>look', 'look>send'].map(
        (edge, at) => {
          const [source = '', target = ''] = edge.split('>');
          return { id: `e${String(at)}`, source, target };
        },
      ),
    };
    const changed = (
      after: string,
      status = 'approved',
    ): ReturnType<typeof correctionsIn> =>
      correctionsIn(review, [
        row('fast', 'succeeded', fast),
        row('deep', 'succeeded', deep),
        row(
          'look',
          status,
          status === 'approved' ? '' : 'Too short.',
          status === 'approved'
            ? {
                exact: {
                  actions: [
                    {
                      nodeId: 'send',
                      step: 'send',
                      content: after,
                      edited: true,
                      before: text,
                    },
                  ],
                },
              }
            : { exact: { actions: [{ nodeId: 'send', step: 'send', content: text }] } },
        ),
      ]);

    it('names the step that wrote the changed words, with its own part', () => {
      const better =
        'The total is wrong when the list has no rows. Please add a test for it.';
      const [first] = changed(text.replace(deep, better));
      expect(first).toMatchObject({ nodeId: 'deep', before: deep, after: better });
      expect(first?.mayBe).toBeUndefined();
      const [other] = changed(text.replace('Nothing else to look at.', ''));
      expect(other).toMatchObject({ nodeId: 'fast', before: fast });
      expect(other?.mayBe).toBeUndefined();
      // Only a value of the answer went out.
      const fields: Workflow = {
        ...review,
        nodes: review.nodes.map((node) =>
          node.id === 'send'
            ? step('send', 'message', {
                message: '{{node.fast.output.text}} {{node.deep.output.text}}',
              })
            : node,
        ),
      };
      const rows = [
        row('fast', 'succeeded', JSON.stringify({ text: fast })),
        row('deep', 'succeeded', JSON.stringify({ text: deep })),
      ];
      const both = `${fast} ${deep}`;
      const after = both.replace('is empty', 'has no rows');
      expect(writersOf(fields, 'send', rows, both, after)).toEqual(['deep']);
    });

    it('asks which step it was when nothing says it', () => {
      const [no] = changed('', 'rejected');
      expect(no?.mayBe?.map(({ nodeId }) => nodeId)).toEqual(['fast', 'deep']);
      const [both] = changed(
        text
          .replace('names are clear', 'names are fine')
          .replace('is empty', 'has no rows'),
      );
      expect(both?.mayBe?.map(({ nodeId }) => nodeId)).toEqual(['fast', 'deep']);
      // The heading is no text of an AI, although one of them has the word too.
      const [heading] = changed(text.replace('Quick look', 'Quick and short look'));
      expect(heading?.mayBe).toHaveLength(2);
      const [word] = changed(text.replace('Quick look', 'Quick'));
      expect(word?.mayBe).toHaveLength(2);
      // Words between the two can belong to each of them.
      const [between] = changed(text.replace('\n\nDeep look\n', ' Thank you. '));
      expect(between?.mayBe).toHaveLength(2);
      expect(writersOf(review, 'send', [])).toEqual(['fast', 'deep']);
    });

    it('takes the later one of two that follow each other', () => {
      const line: Workflow = {
        ...review,
        edges: ['start>fast', 'fast>deep', 'deep>look', 'look>send'].map((edge, at) => {
          const [source = '', target = ''] = edge.split('>');
          return { id: `e${String(at)}`, source, target };
        }),
        nodes: review.nodes.map((node) =>
          node.id === 'send' ? step('send', 'message') : node,
        ),
      };
      const rows = [row('fast', 'succeeded', deep), row('deep', 'succeeded', deep)];
      const after = deep.replace('is empty', 'has no rows');
      expect(writersOf(line, 'send', rows, deep, after)).toEqual(['deep']);
    });
  });

  it('says what a person typed into an entry for a table', () => {
    const table: Workflow = {
      ...reply,
      nodes: [
        ...reply.nodes.slice(0, 3),
        step('keep', 'file', { file: { action: 'record', path: 'a.csv' } } as never),
      ],
      edges: [...reply.edges.slice(0, 2), { id: 'e9', source: 'write', target: 'keep' }],
    };
    const entry = {
      id: 7,
      nodeId: 'keep',
      step: 'keep',
      values: [
        { field: 'Total', type: 'amount', text: '120.00', clear: true },
        { field: 'Due', type: 'date', text: '', clear: false },
      ],
    } as unknown as Entry;
    const found = correctedEntry(table, [], entry, {
      Total: '135.00',
      Due: '2027-01-03',
    });
    expect(found).toMatchObject({ nodeId: 'write', key: 'entry/7' });
    expect(found?.note).toContain('“Total” was “120.00”, and “135.00” is right.');
    expect(found?.note).toContain('“Due” was missing, and it was “2027-01-03”.');
    expect(correctedEntry(table, [], entry, { Total: '120.00' })).toBeNull();
  });

  it('knows which of two tables with one name an entry is for', () => {
    const keep = (id: string): WorkflowNode => ({
      ...step(id, 'file', { file: { action: 'record', path: `${id}.csv` } } as never),
      label: 'Keep them',
    });
    const nodes = [
      step('start', 'data'),
      step('bills', 'agent', { prompt: 'Read the bills.' }),
      keep('one'),
      step('orders', 'agent', { prompt: 'Read the orders.' }),
      keep('two'),
    ];
    const edges = nodes.slice(1).map(({ id }, at) => ({
      id: `e${String(at)}`,
      source: nodes[at]?.id ?? '',
      target: id,
    }));
    const values = [
      { field: 'Total', type: 'amount', text: '1', clear: true },
    ] as unknown as Entry['values'];
    const writer = (nodeId: string): string | undefined =>
      correctedEntry(
        { ...reply, nodes, edges },
        [],
        { id: 1, nodeId, values },
        {
          Total: '2',
        },
      )?.nodeId;
    expect(writer('one')).toBe('bills');
    expect(writer('two')).toBe('orders');
  });
});

describe('the checks that a correction could mean', () => {
  it('does not turn a removed discount into a rule against every discount', () => {
    const [first] = propose(
      'Dear Lina,\nyou get 20% off your stay.\nKind regards',
      'Dear Lina,\nthank you for your booking.\nKind regards',
    );
    expect(first).toEqual({
      says: 'Do not offer a discount that is not confirmed.',
      test: {
        kind: 'promise',
        never: 'discount',
        // The mail of the guest is no proof.
        confirmedBy: ['{{input.booking}}'],
      },
    });
  });

  it('offers only what came before the step as a proof', () => {
    const values = possibleWitnesses(
      { ...reply, inputs: [...(reply.inputs ?? []), { name: 'prices' }] },
      'write',
    ).map(({ value }) => value);
    expect(values).toContain('{{input.booking}}');
    expect(values).toContain('{{input.prices}}');
    expect(values).not.toContain('{{input.mail}}');
    // Another AI is no witness, and later steps did not run yet.
    for (const later of ['sort', 'write', 'look', 'send'])
      expect(values.join()).not.toContain(`node.${later}.`);
  });

  it('never takes a mail under another name as a proof', () => {
    const inputs = [
      { name: 'theMail', label: 'The mail' },
      { name: 'booking', label: 'The booking' },
    ];
    const guest = { ...reply, inputs };
    const task = 'Write for the guest. {{input.theMail}} {{input.booking}}';
    const writes = { ...writer, config: { prompt: task } };
    const all = { ...guest, nodes: [writes] };
    expect(witnesses(all, writes)).toEqual(['{{input.booking}}']);
    // The person can still choose it, and reads why it was left out.
    const possible = possibleWitnesses(all, 'write');
    expect(possible.map(({ value, doubt }) => [value, doubt])).toEqual([
      ['{{input.theMail}}', 'named'],
      ['{{input.booking}}', undefined],
    ]);
    // A name that says nothing: the text of the run does.
    const plain = {
      ...all,
      inputs: [{ name: 'words' }, { name: 'booking' }],
      nodes: [
        { ...writes, config: { prompt: 'Write. {{input.words}} {{input.booking}}' } },
      ],
    };
    const [node] = plain.nodes;
    const mail = 'Hello,\nI get 20% off, as you know.\nThank you\nLina';
    expect(witnesses(plain, node!, { 'input.words': mail })).toEqual([
      '{{input.booking}}',
    ]);
  });

  it('tells about a saved check that takes a mail as a proof', () => {
    const inputs = [
      { name: 'theMail', label: 'The mail' },
      { name: 'booking', label: 'The booking' },
    ];
    const guest = { ...reply, inputs };
    const check = (...confirmedBy: string[]): Check => ({
      says: 'No discounts.',
      test: { kind: 'promise', never: 'discount', confirmedBy },
    });
    expect(aboutProofs(check('{{input.booking}}'), guest, writer)).toBeNull();
    expect(
      aboutProofs(check('{{input.booking}}', '{{input.theMail}}'), guest, writer),
    ).toContain('Somebody else may have written “The mail”');
  });

  it('says never when nothing could confirm it', () => {
    const alone = { ...writer, config: { prompt: 'Answer {{input.mail}}.' } };
    expect(witnesses(reply, alone)).toEqual([]);
    const [first] = proposeChecks(
      { before: 'You get 20% off.', after: 'Thank you.', note: '' },
      alone,
      reply,
    );
    expect(first).toEqual({
      says: 'Never offer a discount.',
      test: { kind: 'promise', never: 'discount' },
    });
  });

  it('knows small habits', () => {
    expect(rules(propose('Hello Lina! Thank you!', 'Hello Lina. Thank you.'))).toContain(
      'Do not use exclamation marks.',
    );
    expect(rules(propose('Thank you 🎉 Lina', 'Thank you Lina'))).toContain(
      'Do not use emojis.',
    );
    expect(rules(propose('Hey Lina, thanks.', 'Dear Lina, thanks.'))).toContain(
      'Start with “Dear”.',
    );
    expect(
      rules(propose('Thanks.\nCheers', 'Thanks.\nKind regards from the hotel')),
    ).toContain('End with “Kind regards from the hotel”.');
    expect(rules(propose('It is a cheap room.', 'It is a simple room.'))).toContain(
      'Write “simple” and not “cheap”.',
    );
  });

  it('does not make a rule of a name or a number of this one case', () => {
    const found = propose(
      'Dear guest, thank you Anna Peters.',
      'Dear guest, thank you Lina Moor.',
    );
    expect(found).toEqual([]);
    expect(propose('Room 12 is ready.', 'Room 14 is ready.')).toEqual([]);
  });

  it('counts the words when the text became much shorter', () => {
    const long = Array.from({ length: 60 }, () => 'word').join(' ');
    const short = Array.from({ length: 25 }, () => 'word').join(' ');
    expect(propose(long, short)).toContainEqual({
      says: 'Write at most 30 words.',
      test: { kind: 'atMost', count: 30 },
    });
  });

  it('takes the note of the person, and tells it when nothing can be tested', () => {
    expect(propose('A cheap room.', '', 'Never say “cheap”.')).toEqual([
      { says: 'Never say “cheap”.', test: { kind: 'without', words: ['cheap'] } },
    ]);
    expect(propose('A room.', '', 'Be kinder.')).toEqual([
      { says: 'Be kinder.', test: { kind: 'told' } },
    ]);
    // The reason of a no has to name the promise.
    expect(rules(propose('You get 20% off.', '', 'Wrong name.'))).toEqual([
      'Wrong name.',
    ]);
    expect(rules(propose('You get 20% off.', '', 'No discount here.'))).toEqual([
      'Do not offer a discount that is not confirmed.',
      'No discount here.',
    ]);
  });

  it('proposes only what stops the old words and keeps the new ones', () => {
    // The person wrote a discount of their own, so discounts are fine.
    const found = propose('You get 20% off.', 'You get 10% off.');
    expect(found.some(({ test }) => test.kind === 'promise')).toBe(false);
  });

  it('explains each test in plain words', () => {
    const say = (test: Check['test']): string =>
      howTested({ says: 'x', test }, reply, 'write');
    expect(say({ kind: 'told' })).toContain('cannot test it by itself');
    expect(say({ kind: 'without', words: ['cheap'] })).toBe(
      'Orchevia tests that the answer does not have “cheap”.',
    );
    expect(
      say({ kind: 'promise', never: 'discount', confirmedBy: ['{{input.booking}}'] }),
    ).toBe(
      'Orchevia looks for this in the answer: Discounts. It lets it through only when one of these confirms it: The booking.',
    );
    expect(say({ kind: 'promise', never: 'price' })).toContain('never lets it through');
  });

  it('finds the places that differ', () => {
    expect(differences('a b c', 'a x c')).toEqual([
      { gone: 'b', came: 'x', last: false },
    ]);
    expect(differences('a b', 'a b c d')).toEqual([
      { gone: '', came: 'c d', last: true },
    ]);
    expect(differences('same', 'same')).toEqual([]);
  });
});
