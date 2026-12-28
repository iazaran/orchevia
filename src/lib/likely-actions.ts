/**
 * The ready actions of apps that possibly fit a request, for the AI that drafts
 * a workflow (v1.3.0). “List unpaid invoices” names no app, but some have them.
 * The core takes only ids that exist, and none when the request names an app.
 */
import { findAppChoices, isConnected, type AppChoice } from './app-choices';
import type { AppConnection } from './business-apps';

/** Mirrors `MOST_LIKELY`. */
export const MOST_LIKELY = 8;
/** A long text is about its first sentences, and every one takes time. */
const MOST_SENTENCES = 40;

/** “odoo/list-orders”, the best of every sentence first. */
export function likelyActions(
  request: string,
  connections: readonly AppConnection[],
): string[] {
  const found = request
    .split(/[.!?;]\s|\n/)
    .filter((sentence) => sentence.trim() !== '')
    .slice(0, MOST_SENTENCES)
    .map((sentence): AppChoice[] => {
      const { choices, found: words, known } = findAppChoices(sentence, connections);
      // One word of a sentence, such as “list”, says nothing.
      if (words < 2 && !known) return [];
      const own = choices.filter(({ app }) => isConnected(app, connections));
      return own.length > 0 ? own : choices;
    });
  const ids = new Set<string>();
  const longest = Math.max(0, ...found.map((choices) => choices.length));
  for (let place = 0; place < longest; place += 1)
    for (const choices of found) {
      const choice = choices[place];
      if (choice !== undefined && ids.size < MOST_LIKELY) ids.add(choice.id);
    }
  return [...ids];
}
