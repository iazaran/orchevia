import { describe, expect, it } from 'vitest';
import { edgeRoutes, runsSideways, type Box } from './edge-path';

const box = (id: string, x: number, y: number): Box => ({
  id,
  x,
  y,
  width: 200,
  height: 80,
});
const edge = (
  source: string,
  target: string,
): { id: string; source: string; target: string } => ({
  id: `${source}-${target}`,
  source,
  target,
});
const column = [box('a', 0, 0), box('b', 0, 140), box('c', 0, 280), box('d', 0, 420)];

/** The corners of a path, without the rounding. */
const corners = (path: string): [number, number][] =>
  Array.from(path.matchAll(/Q(-?\d+),(-?\d+)/g), (found) => [
    Number(found[1]),
    Number(found[2]),
  ]);

describe('runsSideways', () => {
  const at = (
    id: string,
    x: number,
    y: number,
  ): { id: string; position: { x: number; y: number } } => ({ id, position: { x, y } });

  it('sees how a workflow was arranged', () => {
    const edges = [edge('a', 'b'), edge('b', 'c'), edge('c', 'gone')];
    expect(runsSideways([at('a', 0, 0), at('b', 340, 0), at('c', 680, 90)], edges)).toBe(
      true,
    );
    expect(runsSideways([at('a', 0, 0), at('b', 0, 140), at('c', 300, 280)], edges)).toBe(
      false,
    );
    expect(runsSideways([at('a', 0, 0)], [])).toBe(false);
  });
});

describe('edgeRoutes', () => {
  it('leaves a connection alone that nothing hides', () => {
    expect(edgeRoutes(column, [edge('a', 'b'), edge('b', 'c')]).size).toBe(0);
    // Beside the steps between, the usual curve is free too.
    const wide = [box('a', 0, 0), box('b', -300, 140), box('c', 0, 280)];
    expect(edgeRoutes(wide, [edge('a', 'c')]).size).toBe(0);
  });

  it('leads a connection around the steps in its way', () => {
    const route = edgeRoutes(column, [edge('a', 'd')]).get('a-d');
    expect(route?.path.startsWith('M100,80 ')).toBe(true);
    expect(route?.path.endsWith('L100,420')).toBe(true);
    const lane = corners(route?.path ?? '')[1]?.[0] ?? 0;
    expect(lane >= 220 || lane <= -20).toBe(true);
    expect(route?.x).toBe(lane);
    expect(route?.y).toBe(250);
  });

  it('comes to an end where places are fractions', () => {
    const boxes = [0, 140, 280, 420].map((y, at) => ({
      ...box(String(at), 14.4, y),
      width: 210,
    }));
    const routes = edgeRoutes(boxes, [edge('0', '2'), edge('0', '3')]);
    const ways = ['0-2', '0-3'].map((id) => Math.round(routes.get(id)?.x ?? 0));
    expect(ways).toEqual([244, -6]);
  });

  it('turns before the next step, however near it is', () => {
    const boxes = [box('a', 0, 0), box('b', 0, 90), box('c', 0, 280)];
    const turns = corners(edgeRoutes(boxes, [edge('a', 'c')]).get('a-c')?.path ?? '');
    expect(turns).toHaveLength(4);
    for (const [, y] of turns.slice(0, 2)) expect(y > 80 && y < 90).toBe(true);
    for (const [, y] of turns.slice(2)) expect(y > 170 && y < 280).toBe(true);
  });

  it('goes to the side where less is in the way', () => {
    const boxes = [...column, box('e', 220, 140), box('f', 440, 140)];
    const lane = corners(edgeRoutes(boxes, [edge('a', 'd')]).get('a-d')?.path ?? '')[1];
    expect(lane?.[0]).toBe(-20);
  });

  it('leads a way back around both steps, and keeps two ways apart', () => {
    const routes = edgeRoutes(column, [edge('c', 'b'), edge('d', 'a')]);
    const lanes = ['c-b', 'd-a'].map((id) => routes.get(id)?.x ?? 100);
    for (const lane of lanes) expect(lane >= 220 || lane <= -20).toBe(true);
    expect(Math.abs((lanes[0] ?? 0) - (lanes[1] ?? 0))).toBeGreaterThanOrEqual(14);
  });

  it('turns with the direction, and does without a step that is not there', () => {
    const row = [box('a', 0, 0), box('b', 300, 0), box('c', 600, 0)];
    const routes = edgeRoutes(row, [edge('a', 'c'), edge('a', 'gone')], true);
    expect(routes.size).toBe(1);
    expect(routes.get('a-c')?.path.startsWith('M200,40 ')).toBe(true);
    const lane = routes.get('a-c')?.y ?? 40;
    expect(lane >= 100 || lane <= -20).toBe(true);
  });

  it('sees a step in the way of a long connection, and leaves a free one alone', () => {
    const far = [box('a', 0, 0), box('b', 0, 140), box('c', 0, 4200)];
    expect(edgeRoutes(far, [edge('a', 'c')]).size).toBe(1);
    const beside = [box('a', 0, 0), box('b', 210, 140), box('c', 0, 4200)];
    expect(edgeRoutes(beside, [edge('a', 'c')]).size).toBe(0);
  });

  it('comes to an end at any place and with many steps', () => {
    for (const x of [2 ** 58, 1e300]) {
      const boxes = [0, 140, 280, 420].map((y, at) => box(String(at), x, y));
      const routes = edgeRoutes(boxes, [edge('0', '2'), edge('3', '0')]);
      expect(routes.has('3-0')).toBe(true);
    }
    const row = Array.from({ length: 300 }, (_, at) => box(String(at), at * -220, 0));
    const back = row.slice(1).map((_, at) => edge(String(at), String(at + 1)));
    expect(edgeRoutes(row, back, true).size).toBe(299);
  });

  it('ends when steps lie on each other', () => {
    const pile = [box('a', 0, 0), box('b', 5, 10), box('c', 0, 85), box('d', 2, 90)];
    expect(edgeRoutes(pile, [edge('a', 'd'), edge('d', 'a')]).size).toBe(2);
  });
});
