import { expect, it } from 'vitest';
import cases from '../test/from-n8n.json';
import {
  beside,
  besideChanges,
  besideUntested,
  besideVerdict,
  comparedLine,
  type Did,
  type Gave,
} from './from-n8n';

it.each(cases.map((one) => [one.name, one] as const))('compares: %s', (_name, one) => {
  expect(comparedLine(one.step, one.did as Did)).toEqual(one.line);
});

it('is the same only when every step was compared', () => {
  const step = (nodeId: string, gave?: string): Gave => ({
    nodeId,
    name: nodeId,
    ran: true,
    ...(gave !== undefined && { gave }),
  });
  const done = { text: '', actions: [] };
  const look = (steps: Gave[], did: Did): ReturnType<typeof beside> =>
    beside({ steps }, () => did, 'a');
  expect(besideVerdict(look([step('a', 'x')], { gave: 'x' }), done)).toBe('same');
  expect(besideVerdict(look([step('a', 'x')], { gave: 'y' }), done)).toBe('different');
  expect(besideVerdict(look([step('a', 'x'), step('b')], { gave: 'x' }), done)).toBe(
    'untested',
  );
  expect(besideVerdict(look([], { gave: 'x' }), done)).toBe('untested');
  expect(
    besideVerdict(look([step('a', 'x')], { gave: 'x' }), { ...done, problem: 'No' }),
  ).toBe('broken');
});

it('compares what both ended with, whoever has the last step', () => {
  const step = (nodeId: string, gave: string): Gave => ({
    nodeId,
    name: nodeId.toUpperCase(),
    ran: true,
    gave,
  });
  const steps = [step('a', '1'), step('b', '2')];
  const from = { steps, end: '2' };
  const did = (id: string): Did => ({
    gave: id === 'a' ? '1' : id === 'b' || id === 'copy' ? '2' : '3',
  });
  const done = { text: '', actions: [] };
  // The person put a step of their own behind those of n8n.
  const seen = beside(from, did, 'own');
  expect(besideVerdict(seen, done)).toBe('different');
  expect(besideChanges(seen)).toEqual([
    { part: 'result', name: '', then: '2', now: '3' },
  ]);
  expect(besideVerdict(beside(from, did, 'copy'), done)).toBe('same');
  expect(besideVerdict(beside(from, did, 'a'), done)).toBe('different');
  expect(besideChanges(beside(from, () => ({ gave: '1' }), 'b'))).toHaveLength(1);
  // The file does not say what n8n ended with.
  const silent = beside({ steps }, did, 'own');
  expect(besideVerdict(silent, done)).toBe('untested');
  expect(besideChanges(silent)).toEqual([]);
  // A message that n8n did not send is nothing that both do.
  const act = (nodeId: string): (typeof all)[number] => ({
    nodeId,
    step: 'Tell',
    what: 'Send it',
    text: '',
  });
  const all: { nodeId: string; step: string; what: string; text: string }[] = [];
  all.push(act('b'), act('tell'));
  expect(besideUntested(beside({ steps }, did, 'b'), { text: '', actions: all })).toEqual(
    [
      {
        nodeId: 'tell',
        step: 'Tell',
        why: 'The run of n8n has nothing to compare this step with.',
      },
    ],
  );
});
