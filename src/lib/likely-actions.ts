/**
 * The ready actions of apps that possibly fit a request, for the AI that drafts
 * a workflow (v1.3.0). “List unpaid invoices” names no app, but some have them.
 * The core takes only ids that exist, and none when the request names an app.
 */
import { findAppChoices, isConnected, type AppChoice } from './app-choices';
import type { AppConnection } from './business-apps';

/** What a search can say by itself: `weak` when only a side word of a sentence fits. */
interface Marked {
  choices: readonly (AppChoice & { weak?: true })[];
  found: number;
  known: boolean;
  named?: readonly unknown[];
}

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
      const answer: Marked = findAppChoices(sentence, connections);
      // One word of a sentence, such as “list”, says nothing.
      if (answer.named === undefined && answer.found < 2 && !answer.known) return [];
      // Opening a pull or merge request is a write. A listing cannot do it.
      const opens =
        /\b(?:open (?:a |the |new )|(?:create|submit|raise|make) (?:a |the )?)(?:new )?(?:pull|merge) requests?\b/iu.test(
          sentence,
        );
      const choices = answer.choices.filter(
        (one) =>
          one.weak !== true &&
          !(opens && (one.id === 'github/list-pulls' || one.id === 'gitlab/list-merges')),
      );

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
