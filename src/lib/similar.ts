/**
 * Saved workflows and templates that already do what a goal asks for, found
 * without any AI, so nobody waits for a draft of something that is there.
 */

import type { WorkflowTemplate } from './generation';
import type { StoredWorkflow } from './workflow';

/** Words that say nothing about the work itself (twin of `draft_context.rs`). */
const COMMON = new Set(
  (
    'all and any are can each every for from has have into its make more new not one our ' +
    'out run step that the then them this use uses want when with workflow you your'
  ).split(' '),
);

/** Twin of `words` in `draft_context.rs`. */
export function goalWords(text: string): Set<string> {
  const found = new Set<string>();
  for (const word of text.toLowerCase().split(/[^\p{L}\p{N}]+/u)) {
    const letters = Array.from(word).length;
    if (letters < 3 || COMMON.has(word)) continue;
    found.add(
      letters > 3 && word.endsWith('s') && !word.endsWith('ss')
        ? word.slice(0, -1)
        : word,
    );
  }
  return found;
}

/** Words of nearly every goal: how to work and when. They only bring up what does
 * something else, such as “Ask before …” for “ask me before you send it”. */
const VAGUE = new Set(
  (
    'about after again ask before between check day evening first friday get give monday ' +
    'month morning page put read saturday send show start sunday tell then thursday ' +
    'time today tomorrow tuesday two wednesday week work write yesterday'
  ).split(' '),
);

export interface SimilarStart {
  kind: 'workflow' | 'template';
  id: string;
  name: string;
}

function shared(a: Set<string>, b: Set<string>): string[] {
  return [...a].filter((word) => b.has(word));
}

/**
 * At most three, the closest first. One word in the name and two words in all
 * have to match, so a single common word never brings up something unrelated.
 */
export function similarStarts(
  goal: string,
  workflows: readonly StoredWorkflow[],
  templates: readonly WorkflowTemplate[],
): SimilarStart[] {
  const wanted = new Set([...goalWords(goal)].filter((word) => !VAGUE.has(word)));
  if (wanted.size < 2) return [];
  const found: (SimilarStart & { score: number })[] = [];
  const consider = (
    kind: SimilarStart['kind'],
    id: string,
    name: string,
    about: string,
  ): void => {
    const inName = shared(wanted, goalWords(name)).length;
    const inAll = shared(wanted, goalWords(`${name} ${about}`)).length;
    if (inName > 0 && inAll > 1)
      found.push({ kind, id, name, score: inName * 2 + inAll });
  };
  for (const { id, name, definition } of workflows)
    consider(
      'workflow',
      id,
      name,
      definition.nodes.map((node) => node.label ?? '').join(' '),
    );
  for (const { id, name, description } of templates)
    consider('template', id, name, description);
  return found
    .sort((a, b) => b.score - a.score)
    .slice(0, 3)
    .map(({ kind, id, name }) => ({ kind, id, name }));
}
