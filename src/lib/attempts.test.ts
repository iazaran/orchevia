import { expect, it } from 'vitest';
import { createDefaultProfile } from './agents';
import { attemptGroups, costOf, stepAttempts } from './attempts';
import { createEmptyWorkflow, type NodeConfig } from './workflow';

it('counts visits, retries and question rounds of a step', () => {
  expect(stepAttempts({})).toBe(1);
  expect(stepAttempts({ maxVisits: 3, retry: { maxAttempts: 2, delayMs: 0 } })).toBe(6);
  expect(stepAttempts({ askQuestions: true, maxQuestionRounds: 2 })).toBe(3);
  expect(stepAttempts({ askQuestions: false, maxQuestionRounds: 2 })).toBe(1);
  expect(stepAttempts({ maxVisits: 5000 })).toBe(100);
});

it('groups AI steps by model and leaves unknown models apart', () => {
  const claude = { ...createDefaultProfile('claude'), id: 'c', model: 'opus' };
  const twin = { ...claude, id: 'c2' };
  const codex = { ...createDefaultProfile('codex'), id: 'x', model: ' ' };
  const workflow = createEmptyWorkflow('Groups');
  const add = (id: string, config: NodeConfig): void => {
    workflow.nodes.push({ id, type: 'agent', position: { x: 0, y: 0 }, config });
  };
  add('a', { agentProfileId: 'c', maxVisits: 2 });
  add('b', { agentProfileId: 'c2' });
  add('d', { agentProfileId: 'x' });
  add('e', { agentProfileId: 'gone' });
  expect(attemptGroups(workflow, [claude, twin, codex])).toEqual([
    { attempts: 3, model: { adapter: 'claude', name: 'opus' } },
    { attempts: 2 },
  ]);
});

it('prices the cheapest and the most expensive attempts within the limit', () => {
  const groups = [
    { attempts: 2, range: { low: 1, high: 2, samples: 3 } },
    { attempts: 3, range: { low: 0.1, high: 0.5, samples: 3 } },
  ];
  const all = costOf(groups, 5);
  expect(all.low).toBeCloseTo(2.3);
  expect(all.high).toBeCloseTo(5.5);
  const some = costOf(groups, 3);
  expect(some.low).toBeCloseTo(0.3);
  expect(some.high).toBeCloseTo(4.5);
});
