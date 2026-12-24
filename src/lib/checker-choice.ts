/** Which of the person's AIs can check an answer, the most independent first. */
import { profileInstalled, type AgentProfile } from './agents';
import { checkerConflict, type Privacy } from './private-mode';
import { canCheckAnswers, makerOf, sameOf } from './second-opinion';

type Tools = Parameters<typeof profileInstalled>[1];

/** Less in common is better, and a provider that is known is better than one
 * that nobody can tell. */
function inCommon(profile: AgentProfile, others: readonly AgentProfile[]): number {
  const worst = Math.max(
    0,
    ...others.map((other) => {
      const same = sameOf(other, profile);
      return same === null ? 0 : { provider: 2, model: 3, ai: 4 }[same];
    }),
  );
  return worst === 0 && makerOf(profile) === null ? 1 : worst;
}

/** The AIs that can check an answer here, without those that are chosen already.
 * The AI that writes the answer is the last one. */
export function possibleCheckers(
  writer: AgentProfile | undefined,
  chosen: readonly string[],
  profiles: readonly AgentProfile[],
  tools: Tools,
  privacy: Privacy,
): AgentProfile[] {
  const others = [
    ...(writer === undefined ? [] : [writer]),
    ...profiles.filter(({ id }) => chosen.includes(id)),
  ];
  return profiles
    .filter(
      (one) =>
        !chosen.includes(one.id) &&
        canCheckAnswers(one) &&
        checkerConflict(privacy, one) === null &&
        profileInstalled(one, tools) !== false,
    )
    .map((one, at) => ({ one, at, rank: inCommon(one, others) }))
    .sort((a, b) => a.rank - b.rank || a.at - b.at)
    .map(({ one }) => one);
}

/** Why no other AI can be suggested, in one sentence, or null when one can. */
export function nobodyElse(
  writer: AgentProfile | undefined,
  possible: readonly AgentProfile[],
): string | null {
  return possible.some(({ id }) => id !== writer?.id)
    ? null
    : 'For this you need a second AI: add Claude Code, Codex or an AI service under Settings, AI agents, best from another provider.';
}
