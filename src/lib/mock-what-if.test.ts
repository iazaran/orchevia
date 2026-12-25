import { describe, expect, it } from 'vitest';
import shared from '../test/what-if.json';
import { lookAt, type WhatIfHost } from './mock-what-if';
import type { ProcessView, WhatIfRequest } from './what-if';
import { pastWorkflows, storedPast } from '../test/what-if-past';

const past = storedPast();
const rows = new Map(past.results);
const definitions = new Map(past.runWorkflows);
const host: WhatIfHost = {
  workflow: (id) => (id === 'small' ? undefined : pastWorkflows[id]),
  ais: [],
  runs: past.runs,
  rows: (id) => rows.get(id) ?? [],
  definition: (id) => definitions.get(id),
  inTurn: ({ id }) => (shared.inTurn as Record<string, ProcessView['inTurn']>)[id],
  entries: () => [],
};

/** The same numbers, but for the last digits. */
function same(found: unknown, wanted: unknown, path: string): void {
  if (typeof found === 'number' && typeof wanted === 'number') {
    const most = 1e-6 * Math.max(Math.abs(found), Math.abs(wanted), 1e-6);
    if (Math.abs(found - wanted) > most)
      throw new Error(`${path}: ${String(found)} is not ${String(wanted)}`);
  } else if (typeof wanted === 'object' && wanted !== null) {
    expect(Object.keys(found ?? {}).sort(), path).toEqual(Object.keys(wanted).sort());
    for (const [name, value] of Object.entries(wanted))
      same((found as Record<string, unknown>)[name], value, `${path}.${name}`);
  } else if (path.endsWith('.since'))
    expect(Date.parse(String(found))).toBe(Date.parse(String(wanted)));
  else expect(found, path).toEqual(wanted);
}

describe('"What if" in the browser copy', () => {
  it.each(shared.cases.map((one) => [one.name, one] as const))(
    'calculates the same as the desktop app: %s',
    (_, one) => {
      const request = one.request as unknown as WhatIfRequest;
      const { workflow: _next, ...found } = lookAt(host, request, new Date(shared.now));
      same(found, (one as { result?: unknown }).result, 'result');
    },
  );

  const asked = (name: string): WhatIfRequest =>
    shared.cases.find((one) => one.name === name)?.request as unknown as WhatIfRequest;
  const answer = (request: WhatIfRequest): ReturnType<typeof lookAt> =>
    lookAt(host, request, new Date(shared.now));

  it('stops where a run may not start another one', () => {
    const { before } = answer(
      asked('more runs of other workflows than one run can start'),
    );
    expect(before.fails).toEqual({ low: 1, mid: 1, high: 1 });
    expect(before.failsAt[0]?.stepId).toBe('fifth');
    // The runs that started took their time.
    expect(before.workMs?.mid).toBeCloseTo(200_000);
  });

  it('asks as often as before when the person types how long it waits', () => {
    const typed = asked('how long an answer takes, typed');
    const { before } = answer({ ...typed, assumed: [] });
    const now = answer(typed).before;
    expect(before.decisions.mid).toBeGreaterThan(0);
    expect(now.decisions).toEqual(before.decisions);
    expect(now.waitMs?.high).toBeGreaterThan(0);
  });

  it('says nothing about a saving when nobody knows a price', () => {
    const silent = answer(asked('another AI whose price nobody knows'));
    expect(silent.before.costUsd?.mid).toBeGreaterThan(0);
    expect(silent.after?.costUsd).toBeUndefined();
    expect(silent.difference?.costUsd).toBeUndefined();
    expect(silent.difference?.monthUsd).toBeUndefined();
    const free = answer(asked('another AI that costs nothing'));
    expect(free.after?.costUsd).toEqual({ low: 0, mid: 0, high: 0 });
    expect(free.difference?.costUsd?.verdict).toBe('less');
  });

  it('refuses numbers that make no sense, and a workflow that is gone', () => {
    const request = { workflowId: 'main', changes: [], assumed: [] };
    const look = (more: Partial<WhatIfRequest>): (() => unknown) => {
      return () => lookAt(host, { ...request, ...more }, new Date(shared.now));
    };
    expect(look({ perWeek: { low: 2, high: 1 } })).toThrow('the smaller one first');
    expect(look({ minutes: { low: 0, high: 5000 } })).toThrow('too large');
    expect(look({ workflowId: 'gone' })).toThrow('This workflow is not here any more.');
  });
});
