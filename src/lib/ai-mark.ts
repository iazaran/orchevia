/** An AI as a name (`mark_of` in `engine/trial.rs`), for the browser copy. */
import type { AgentProfile } from './agents';

/** A short name for a text. */
export function named(text: string): string {
  let [a, b] = [0xdeadbeef, 0x41c6ce57];
  for (let at = 0; at < text.length; at++) {
    const code = text.charCodeAt(at);
    a = Math.imul(a ^ code, 2654435761);
    b = Math.imul(b ^ code, 1597334677);
  }
  return `${(a >>> 0).toString(16)}${(b >>> 0).toString(16)}-${String(text.length)}`;
}

/** What only says how an AI is called, and what it does when it is away. */
const CALLED = ['id', 'name', 'bestFor', 'role', 'defaultTimeoutSecs', 'secondChoice'];

/** The same for the same settings, in whatever order they were noted. */
const inOrder = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(inOrder)
    : typeof value === 'object' && value !== null
      ? Object.entries(value)
          .filter(
            ([, one]) => one !== undefined && !(Array.isArray(one) && one.length === 0),
          )
          .sort(([one], [other]) => (one < other ? -1 : 1))
          .map(([name, one]) => [name, inOrder(one)])
      : value;

/** Beside an answer: which AI gave it, with the settings that it had then. */
export const aiMark = (profile: AgentProfile): { askedAi: string } => {
  const settings = Object.entries(profile).filter(([name]) => !CALLED.includes(name));
  return { askedAi: named(JSON.stringify(inOrder(Object.fromEntries(settings)))) };
};
