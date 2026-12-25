import { expect, it } from 'vitest';
import type { RunStamp } from './dashboard';
import { parseShortcuts, savedShortcuts, shortcutsOf } from './home-shortcuts';
import { exampleTasks } from './role-examples';
import { EMPTY_PROFILE, WORK_ROLES } from './personal';
import type { StoredWorkflow } from './workflow';

const workflow = (id: string): StoredWorkflow => ({
  id,
  name: id,
  definition: { id, name: id, schemaVersion: 6, nodes: [], edges: [] },
  createdAt: '',
  updatedAt: '',
});
// A Thursday at noon, on this computer.
const now = new Date(2026, 11, 24, 12).getTime();
const ago = (days: number): string => new Date(2026, 11, 24 - days, 9).toISOString();
const ran = (workflowId: string, ...days: number[]): RunStamp[] =>
  days.map((day) => ({ workflowId, status: 'succeeded', startedAt: ago(day) }));
const ask = (over: Partial<Parameters<typeof shortcutsOf>[0]>): string[] =>
  shortcutsOf({
    workflows: ['a', 'b', 'c', 'd'].map(workflow),
    stamps: [],
    chosen: [],
    startsByItself: new Set(),
    now,
    most: 4,
    ...over,
  }).map(({ workflow: { id }, why }) => `${id}: ${why}`);

it('puts what the person keeps first, then what fits today, then what they use most', () => {
  const stamps = [...ran('a', 1, 2, 3, 4), ...ran('b', 7, 14), ...ran('c', 0)];
  const weekday = new Date(now).toLocaleDateString([], { weekday: 'long' });
  expect(ask({ stamps, chosen: ['d', 'gone'] })).toEqual([
    'd: You keep it here',
    `b: You often run it on a ${weekday}`,
    'a: You ran it 4 times in two weeks',
  ]);
});

it('counts the runs of two weeks, and looks further back for a day of the week', () => {
  const weekday = new Date(now).toLocaleDateString([], { weekday: 'long' });
  const stamps = [
    ...ran('a', 20, 25),
    ...ran('b', 1, 13, 14, 20),
    ...ran('c', 7, 14, 21),
    ...ran('d', 13, 25),
  ];
  expect(ask({ stamps })).toEqual([
    `c: You often run it on a ${weekday}`,
    'b: You ran it 2 times in two weeks',
  ]);
});

it('leaves out rehearsals and what starts by itself', () => {
  const stamps = [
    ...ran('a', 1, 2),
    ...ran('b', 1, 2).map((stamp) => ({ ...stamp, practice: true })),
  ];
  expect(ask({ stamps, startsByItself: new Set(['a']) })).toEqual([]);
  expect(ask({ stamps, startsByItself: new Set(['a']), chosen: ['a'] })).toEqual([
    'a: You keep it here',
  ]);
});

it('never hides one that the person keeps', () => {
  expect(ask({ chosen: ['a', 'b', 'c'], most: 2 })).toHaveLength(3);
});

it('refuses anything but a short list of workflows', () => {
  expect(parseShortcuts('["a"]')).toEqual(['a']);
  for (const wrong of [
    '{"a":1}',
    '[1]',
    '[" "]',
    'x',
    JSON.stringify(Array(13).fill('a')),
  ]) {
    expect(() => parseShortcuts(wrong)).toThrow('at most 12 workflows');
    expect(savedShortcuts(wrong)).toEqual([]);
  }
  expect(savedShortcuts(null)).toEqual([]);
});

it('has tasks to try for every kind of work', () => {
  const general = exampleTasks(null);
  for (const { id } of WORK_ROLES) {
    const tasks = exampleTasks({ ...EMPTY_PROFILE, roles: [id] });
    expect(tasks.length, id).toBeGreaterThanOrEqual(3);
    if (id !== 'other') expect(tasks, id).not.toEqual(general);
  }
  const mixed = exampleTasks({ ...EMPTY_PROFILE, roles: ['travel', 'creator'] });
  expect(mixed.map(([label]) => label).slice(0, 2)).toEqual([
    'Answer a guest',
    'Plan a video',
  ]);
  expect(mixed.length).toBeLessThanOrEqual(6);
});
