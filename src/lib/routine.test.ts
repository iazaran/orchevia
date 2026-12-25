import { beforeEach, describe, expect, it, vi } from 'vitest';
import file from '../test/routine.orchevia.json?raw';
import { __setMockBackendForTests, type Backend } from './backend';
import {
  besideAuthor,
  countSentence,
  dayText,
  differenceSentence,
  isRoutine,
  stepWords,
  type Routine,
  type RoutineCount,
} from './routine';
import type { WorkflowNode } from './workflow';

const count = (change: Partial<RoutineCount>): RoutineCount => ({
  examples: 3,
  same: 0,
  different: 0,
  broken: 0,
  untested: 0,
  ...change,
});

describe('what a file says', () => {
  it('counts only the expected results as such', () => {
    expect(countSentence(count({ same: 3 }))).toBe(
      'All 3 examples gave the expected result.',
    );
    expect(countSentence(count({ examples: 1, same: 1 }))).toBe(
      'The example gave the expected result.',
    );
    expect(countSentence(count({ same: 1, untested: 2 }))).toBe(
      '1 of 3 examples gave the expected result. Not tested to the end: 2.',
    );
    expect(countSentence(count({ different: 2, broken: 1 }))).toBe(
      '0 of 3 examples gave the expected result. Another result: 2. Stopped with a mistake: 1.',
    );
    expect(countSentence(count({ examples: 0 }))).toContain('nothing was tested');
  });

  it('says that it is the same as at the author only when all went well', () => {
    const well = count({ same: 3 });
    expect(besideAuthor(well, well).same).toBe(true);
    for (const [here, said] of [
      [well, count({ same: 2, untested: 1 })],
      [count({ untested: 3 }), count({ untested: 3 })],
      [count({ same: 2, different: 1 }), well],
      [well, undefined],
      [count({ examples: 0 }), count({ examples: 0 })],
    ] as const)
      expect(besideAuthor(here, said).same).toBe(false);
  });

  it('writes each difference as a whole sentence', () => {
    const what = 'Sends messages to';
    expect(differenceSentence({ wrong: 'notSaid', what, where: 'Slack' })).toBe(
      'The author’s list does not say this: Sends messages to Slack.',
    );
    expect(differenceSentence({ wrong: 'onlySaid', what: 'Asks an AI' })).toBe(
      'Only the author’s list says this: Asks an AI.',
    );
  });

  it('knows a file by its part and not by a word in it', () => {
    expect(isRoutine(file)).toBe(true);
    expect(isRoutine(`\ufeff${file}`)).toBe(true);
    for (const other of [
      '{"name": "My \\"routine\\""}',
      '{"routine": "every day"}',
      '{"routine": [1]}',
      '{"routine": {',
      'null',
      '',
    ])
      expect(isRoutine(other)).toBe(false);
  });

  it('shows a day that is none as it is', () => {
    expect(dayText('2026-12-24')).toContain('2026');
    expect(dayText('soon')).toBe('soon');
  });
});

/** The app made this file. `routine_tests.rs` opens it too. */
describe('a file of the first version', () => {
  let backend: Backend;
  beforeEach(() => {
    localStorage.clear();
    backend = __setMockBackendForTests();
  });

  it('opens here with the same reach and needs', async () => {
    const opened = await backend.openRoutine(file);
    expect(opened.differences).toEqual([]);
    expect(opened.routine.tests).toMatchObject({ examples: 1, same: 1 });
    const kinds = opened.needs.map(({ kind }) => kind);
    expect(kinds).toContain('ai');
    expect(kinds).toContain('service');
  });

  it('gives the same result with the answers of the file', async () => {
    const said = (await backend.openRoutine(file)).routine.tests;
    const proof = await backend.tryRoutine(file);
    expect(besideAuthor(proof.count, said).same).toBe(true);
    expect(proof.steps.map(({ step, how }) => [step, how])).toEqual([
      ['rules', 'saved'],
      ['write', 'saved'],
      ['tell', 'held'],
    ]);
    expect(await backend.listRuns()).toEqual([]);
  });

  it('does not count a step without an answer as tested', async () => {
    const value = JSON.parse(file) as {
      routine: { examples: { answers: { step: string }[] }[] };
    };
    for (const one of value.routine.examples)
      one.answers = one.answers.filter(({ step }) => step !== 'write');
    const proof = await backend.tryRoutine(JSON.stringify(value));
    expect(proof.count).toMatchObject({ same: 0, untested: 1 });
  });

  it('does not take a key of the same name without a choice', async () => {
    await backend.saveKey('Shop', 'not-a-real-value', ['shop.test']);
    const value = JSON.parse(file) as {
      nodes: { id: string; type: string; config: Record<string, unknown> }[];
      routine: { examples: unknown[] };
    };
    const rules = value.nodes.find(({ id }) => id === 'rules');
    if (rules === undefined) throw new Error('no step');
    rules.type = 'http';
    rules.config = {
      args: [],
      http: { url: 'https://shop.test', auth: { type: 'bearer', key: 'Shop' } },
    };
    value.routine.examples = [];
    const added = await backend.addRoutine(JSON.stringify(value));
    const step = added.definition.nodes.find(({ id }) => id === 'rules');
    expect(step?.config.http?.auth?.key).toBe('Shop-not-chosen');
  });

  it('leaves the choice of a connection and of who sees what to the person', async () => {
    const value = JSON.parse(file) as {
      limits?: unknown;
      nodes: { id: string; type: string; config: Record<string, unknown> }[];
      routine: { examples: unknown[] };
    };
    const rules = value.nodes.find(({ id }) => id === 'rules');
    if (rules === undefined) throw new Error('no step');
    rules.type = 'http';
    rules.config = {
      args: [],
      staysLocal: true,
      appAction: {
        app: 'odoo',
        action: 'add-customer',
        account: 'Shop',
        fields: { name: 'Noor' },
      },
    };
    value.limits = { privacy: { mayLeave: 'everything' } };
    value.routine.examples = [];
    const opened = await backend.openRoutine(JSON.stringify(value));
    expect(opened.needs).toContainEqual(
      expect.objectContaining({ kind: 'app', name: 'Odoo' }),
    );
    expect(opened.reach.touches).toContainEqual(
      expect.objectContaining({ group: 'sends', where: ['Odoo'] }),
    );
    expect(stepWords(rules as unknown as WorkflowNode)).toBe('Add a customer in Odoo');
    const added = await backend.addRoutine(JSON.stringify(value));
    const { config } = added.definition.nodes.find(({ id }) => id === 'rules') ?? {};
    expect(config?.appAction?.account).toBe('');
    expect(config?.staysLocal).toBeUndefined();
    expect(added.definition.limits?.privacy).toBeUndefined();
  });

  it('does not ask about the words of an earlier file', async () => {
    const plain = file.split('~/Folder-1 Person 1').join('~/Folder-1');
    const added = await backend.addRoutine(plain);
    const wish = { examples: [], description: '', author: '', license: '' };
    const made = await backend.makeRoutine(added.id, { ...wish, decisions: [] });
    expect(made.finds.filter(({ kind }) => kind === 'folder')).toEqual([]);
  });

  it('takes the named values of an app along, and not whose they were', async () => {
    const position = { x: 0, y: 0 };
    const node = (
      id: string,
      type: WorkflowNode['type'],
      config: WorkflowNode['config'] = {},
    ): WorkflowNode => ({ id, type, position, config });
    await backend.saveAppConnection({
      app: 'pennylane',
      name: 'Shop of Lena',
      settings: {},
      key: 'made-up-key',
    });
    await backend.saveWorkflow({
      schemaVersion: 6,
      id: 'find',
      name: 'Find a customer',
      nodes: [
        node('start', 'start'),
        node('find', 'http', {
          appAction: {
            app: 'pennylane',
            action: 'find-customer',
            account: 'Shop of Lena',
            fields: { name: 'Boulangerie' },
          },
        }),
        node('note', 'http', {
          http: {
            method: 'post',
            url: 'https://a.example/notes',
            body: { type: 'json', text: '{"found": "{{node.find.count}}"}' },
            headers: [{ name: 'X-Place', value: 'Desk 4' }],
          },
        }),
        node('tell', 'message', {
          message: 'Found {{node.find.count}}',
          sendTo: 'inbox',
        }),
        node('end', 'end'),
      ],
      edges: [
        { id: 'a', source: 'start', target: 'find' },
        { id: 'b', source: 'find', target: 'note' },
        { id: 'c', source: 'note', target: 'tell' },
        { id: 'd', source: 'tell', target: 'end' },
      ],
    });
    const { runId } = await backend.runWorkflow('find', {});
    await vi.waitFor(async () =>
      expect((await backend.getRun(runId))?.status).toBe('succeeded'),
    );
    const kept = await backend.keepExample(runId);
    expect(kept.expected.actions.some(({ to }) => (to ?? '') !== '')).toBe(true);
    const { id } = await backend.makeUpExample(kept.id, 'A made-up customer', []);
    const wish = { examples: [id], description: '', author: '', license: '' };
    const first = await backend.makeRoutine('find', { ...wish, decisions: [] });
    const { file: made } = await backend.makeRoutine('find', {
      ...wish,
      decisions: first.finds.map(({ value }) => ({ value, keep: true })),
    });
    if (made === null) throw new Error('no file');
    const { routine } = JSON.parse(made) as { routine: Routine };
    const [example] = routine.examples;
    const found = example?.answers?.find(({ step }) => step === 'find')?.more?.app;
    expect(found).toMatchObject({ app: 'pennylane', values: { count: 2 } });
    expect(JSON.stringify(found)).not.toContain('Lena');
    expect(example?.expected.actions.map((act) => 'to' in act)).toEqual([false, false]);
    // So the steps after it have the same values on every computer.
    const proof = await backend.tryRoutine(made);
    expect(proof.count).toMatchObject({ examples: 1, same: 1 });
  });

  it('is refused when it is of a newer version', async () => {
    const value = JSON.parse(file) as { routine: { version: number } };
    value.routine.version = 2;
    await expect(backend.openRoutine(JSON.stringify(value))).rejects.toThrow(
      'Update Orchevia to open it.',
    );
  });
});
