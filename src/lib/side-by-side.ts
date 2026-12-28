/** One way that a run can take when all goes well. Two ways from the same step
 * with the same `when` are taken together, such as two after a success. The
 * yes and the no of a condition differ. */
export interface Way {
  from: string;
  to: string;
  when: string;
}

/**
 * Tells whether one run can come to two steps, to each on a way that does not
 * lead through the other. When none of them follows the other, they can be at
 * work at the same moment. `ways` lead from the start, without the ones back in
 * a loop.
 *
 * It is so when a step before both sends the run on in two directions at once
 * and these do not meet before the two steps. So this walks back from both,
 * always from the one that is further from the start, until the two walks are
 * at the same step. Steps on different ways of a condition meet there with a
 * yes and a no.
 */
export function sideBySide(ways: readonly Way[]): (a: string, b: string) => boolean {
  const into = new Map<string, Way[]>();
  for (const way of ways) into.set(way.to, [...(into.get(way.to) ?? []), way]);
  const ranks = new Map<string, number>();
  /** The most steps between the start and this one. */
  const rank = (id: string): number => {
    const known = ranks.get(id);
    if (known !== undefined) return known;
    // A circle has no first step. There is none here, and it must not hang.
    ranks.set(id, 0);
    const found = Math.max(0, ...(into.get(id) ?? []).map(({ from }) => rank(from) + 1));
    ranks.set(id, found);
    return found;
  };
  interface Walk {
    at: string;
    /** How it left this step. Not there for one of the two steps itself. */
    left?: string;
  }
  const known = new Map<string, boolean>();
  const meet = (one: Walk, other: Walk): boolean => {
    if (rank(one.at) < rank(other.at)) return meet(other, one);
    const key = JSON.stringify([one.at, one.left, other.at, other.left]);
    const before = known.get(key);
    if (before !== undefined) return before;
    known.set(key, false);
    const found = (into.get(one.at) ?? []).some(({ from, when }) =>
      from === other.at ? when === other.left : meet({ at: from, left: when }, other),
    );
    known.set(key, found);
    return found;
  };
  return (a, b) => a !== b && meet({ at: a }, { at: b });
}
