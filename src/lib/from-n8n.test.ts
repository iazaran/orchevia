import { expect, it } from 'vitest';
import cases from '../test/from-n8n.json';
import { beside, besideVerdict, comparedLine, type Did, type Gave } from './from-n8n';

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
