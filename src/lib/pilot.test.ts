import { expect, test } from 'vitest';
import shared from '../test/pilot.json';
import { sameNumbers } from '../test/same-numbers';
import type { Piece, WorkValue } from './benefit';
import {
  changedPilot,
  judgePilot,
  type Judged,
  type Pilot,
  type PilotChange,
  type PilotPlan,
} from './pilot';

const { plan, steps, judged, ended } = shared as unknown as {
  plan: PilotPlan;
  steps: { now: string; change: PilotChange; error?: string }[];
  judged: {
    name: string;
    pilot: Pilot;
    pieces: Piece[];
    value: WorkValue;
    versions: number;
    result: Judged;
  }[];
  ended: Pilot;
};

/** The desktop app does the same steps, `pilot/tests.rs`. */
test('a person can do these steps and no others', () => {
  let pilot: Pilot = {
    id: 'p',
    workflowId: 'invoices',
    workflow: 'Invoices',
    plan,
    createdAt: '2026-12-01T08:00:00Z',
    times: [],
  };
  for (const { now, change, error } of steps) {
    const next = (): Pilot => changedPilot(pilot, change, new Date(now));
    if (error === undefined) pilot = next();
    else expect(next, JSON.stringify(change)).toThrow(error);
  }
  const times = (one: Pilot): unknown =>
    JSON.parse(
      JSON.stringify(one, (_key, value: unknown) =>
        typeof value === 'string' && /^\d{4}-\d\d-\d\dT/.test(value)
          ? Date.parse(value)
          : value,
      ),
    );
  expect(times(pilot)).toEqual(times(ended));
});

test.each(judged)('comes to the same result as the desktop app: $name', (one) => {
  sameNumbers(judgePilot(one.pilot, one.pieces, one.value, one.versions), one.result);
});

test('never calls more time a saving', () => {
  const look = (name: string): Judged => {
    const one = judged.find((other) => other.name === name);
    if (one === undefined) throw new Error(name);
    return judgePilot(one.pilot, one.pieces, one.value, one.versions);
  };
  // 0.3 minutes and not 0.2: half as long again.
  const short = look('pieces of work that take seconds');
  expect(short.lessTime?.mid).toBeCloseTo(-0.5);
  expect(short.conclusion).toBe('didNotHelp');
  for (const { name } of judged) {
    const { lessTime: less } = look(name);
    if (less === undefined) continue;
    expect(less.low, name).toBeLessThanOrEqual(less.mid);
    expect(less.mid, name).toBeLessThanOrEqual(less.high);
  }
});

test('says each of the five conclusions', () => {
  const found = Object.fromEntries(
    judged.map((one) => [one.name, one.result.conclusion]),
  );
  expect(found).toMatchObject({
    'it helped': 'helped',
    'it did not help': 'didNotHelp',
    'nobody timed their own part': 'notEnough',
    'too little work': 'notEnough',
    'less time but too many failures': 'missed',
    'the range reaches over the goal': 'unclear',
    'before it begins': 'notEnough',
  });
});
