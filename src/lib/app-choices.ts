/**
 * The ready actions of business apps by the words that people use, such as
 * “draft invoice odoo” (v1.2.0) or “Who owes me money?” (v1.3.0). Every place
 * where somebody looks for an app or an action asks here.
 */
import { findable, shown, t } from './language';
import type { NewStep } from './add-step';
import { askedFor, plainWords, type Asked, type OtherApp } from './app-words';
import {
  appActionTitle,
  isOwnApp,
  offersDeed,
  appFamily,
  availableApps,
  BUSINESS_APPS,
  newAppAction,
  type AppAction,
  type AppConnection,
  type AppDeed,
  type BusinessApp,
} from './business-apps';
import { fitsByWords, type Fit, type Ranked } from './step-choices';

export interface AppChoice {
  id: string;
  app: BusinessApp;
  deed: AppDeed;
  /** “Create a draft invoice in Odoo” */
  title: string;
  /** Present: only a side word fits, so it is no answer to a whole sentence. */
  weak?: true;
  /** What the words say already, such as `overdue`. */
  fields?: Record<string, string>;
}

/** What was found for a few words or for a sentence. */
export interface FoundApps extends Ranked<AppChoice> {
  /** The business apps that were named. Only their actions are here. */
  named: BusinessApp[];
  /** Products that were named and that have no ready action. */
  others: OtherApp[];
  /** What was typed is the title of the first choice. */
  exact: boolean;
}

export const APP_CHOICES: readonly AppChoice[] = BUSINESS_APPS.flatMap((app) =>
  app.actions
    .filter((deed) => deed.hidden !== true)
    .map((deed) => ({
      id: `${app.id}/${deed.id}`,
      app,
      deed,
      title: appActionTitle(newAppAction(app, deed)),
    })),
);

/** The title in the language of the person. Its words alone are too few for
 * `shown` to know that it is one of ours. */
export const choiceTitle = ({ app, deed }: AppChoice): string =>
  isOwnApp(app) ? shown(deed.name) : t('{0} in {1}', [shown(deed.name), app.name]);

export const isConnected = (
  app: BusinessApp,
  connections: readonly AppConnection[],
): boolean => connections.some((one) => one.app === appFamily(app));

/** The fields of an action that the words say already. */
function saidFields(deed: AppDeed, fill: Asked['fill']): Record<string, string> {
  const said: Record<string, string> = {};
  for (const field of deed.fields) {
    const value = fill[field.name];
    if (value === undefined) continue;
    const choice = field.choices?.find(
      (one) => one.value === value || one.label === value,
    );
    if (choice !== undefined) said[field.name] = choice.value;
    else if (field.type === 'yesNo') said[field.name] = value;
  }
  return said;
}

/** Whether an action answers what was asked, or has only a side word of it. */
function answers({ one, hits }: Fit<AppChoice>, asked: Asked): boolean {
  const { words, named, fill, verbLast } = asked;
  const isHit = (at: number): boolean => (hits[at] ?? 0) > 0;
  // Of an app that is named, one more word is enough.
  if (named.includes(one.app.id))
    return words.some((word, at) => word.app === undefined && isHit(at));
  const isWhat = (at: number, least: number): boolean =>
    words[at]?.beside === false &&
    words[at].app === undefined &&
    (hits[at] ?? 0) >= least;
  // “What is overdue?” says enough. “Make a list” does not.
  if (hits.every((hit) => hit > 0))
    return words.some((word) => !word.beside) || Object.keys(fill).length > 0;
  // “new orders” belongs together. In “write a post about orders” a word is between.
  for (let from = 0; from < words.length; from += 1) {
    let to = from;
    while (isHit(to)) to += 1;
    const run = words.slice(from, to).map((_, at) => from + at);
    if (run.length >= 3 && run.some((at) => isWhat(at, 2))) return true;
    if (!run.some((at) => isWhat(at, 3))) continue;
    const isAfter = verbLast && isHit(to + 1) && words[to + 1]?.beside === true;
    const isInto = words
      .slice(Math.max(0, from - 3), from)
      .some((word, at) => word.verb === 'puts' && isHit(Math.max(0, from - 3) + at));
    // Beside the name of an app, the general word alone is not enough.
    const isMost = named.length === 0 && run.length * 2 >= words.length;
    if (run.length >= 2 || isAfter || isInto || isMost) return true;
  }
  return false;
}

/**
 * The actions for a few words or for a sentence, the best first. An app that is
 * named wins over the others, and apps that are connected come first. Another
 * product, such as Google Drive, does not give an app of the same kind.
 */
export function findAppChoices(
  query: string,
  connections: readonly AppConnection[] = [],
  only?: 'reads' | 'changes',
  /** Looks only in this app. */
  inside?: BusinessApp,
): FoundApps {
  const has = ({ app }: AppChoice): boolean => isConnected(app, connections);
  const all = APP_CHOICES.filter(
    ({ app, deed }) =>
      offersDeed(deed) &&
      (inside === undefined || app.id === inside.id) &&
      (only === undefined || (deed.reads === true) === (only === 'reads')),
  );
  if (query.trim() === '')
    return {
      choices: [...all.filter(has), ...all.filter((one) => !has(one))],
      found: 0,
      known: true,
      named: [],
      others: [],
      exact: false,
    };
  const asked = askedFor(query);
  const { words, named, others, near } = asked;
  // A paired computer without these ready actions can still use its MCP setups.
  for (const id of named) {
    if (
      (id === 'airtable' || id === 'clickup') &&
      !availableApps().some((app) => app.id === id)
    ) {
      const app = BUSINESS_APPS.find((one) => one.id === id);
      if (app) others.push({ name: app.name, setup: id, like: [] });
    }
  }
  const like = new Set(others.flatMap((other) => other.like));
  const fits = fitsByWords(
    words.map((word) => word.any),
    all.filter(({ app }) => named.includes(app.id) || !like.has(app.id)),
    ({ app, deed }) => ({
      title: deed.name,
      words: `${findable(deed.words)} ${findable(app.words)} ${app.name} ${app.id}`,
      help: deed.help,
    }),
  );
  // In “read the invoices and add them to Excel” nobody wants to add an invoice.
  const isThing = (at: number): boolean => words[at]?.beside === false;
  for (const fit of fits)
    words.forEach(({ verb }, at) => {
      if (verb === undefined || asked.verbLast) return;
      const after = words.map((_, one) => one).filter((one) => one > at && isThing(one));
      if (after.length > 0 && after.every((one) => fit.hits[one] === 0)) fit.hits[at] = 0;
    });
  const typed = plainWords(query).join(' ');
  const isExact = (choice: AppChoice): boolean =>
    [choice.title, choiceTitle(choice)].some(
      (one) => plainWords(one).join(' ') === typed,
    );

  const isWhat = (fit: Fit<AppChoice>, at: number): boolean =>
    words[at]?.beside === false && words[at].app === undefined && (fit.hits[at] ?? 0) > 0;
  const choices: AppChoice[] = [];
  let best = 0;
  let left = words.map((_, at) => at);
  // A sentence can ask for two things. The second round looks for what is left.
  for (let round = 0; round < 3 && left.length > 0; round += 1) {
    const rows = fits
      .map((fit) => ({
        fit,
        now: left.filter((at) => (fit.hits[at] ?? 0) > 0),
        weight: left.reduce((sum, at) => sum + Math.min(2, fit.hits[at] ?? 0) / 2, 0),
        strong: answers(fit, asked),
      }))
      .filter(({ fit, now, strong }) => {
        if (now.length === 0 || choices.some((one) => one.id === fit.one.id))
          return false;
        if (round > 0)
          return (
            strong &&
            now.some((at) => isWhat(fit, at) || words[at]?.app === fit.one.app.id)
          );
        if (named.length > 0) return named.includes(fit.one.app.id);
        // Another product was asked for: only what clearly is something else.
        // “Put the invoice in Google Drive” is not about making an invoice.
        return (
          others.length === 0 ||
          (strong && now.length > 1 && !words.some((word) => word.verb === 'puts'))
        );
      })
      // “open tasks” is about tasks, not about everything that is open.
      .filter(
        ({ fit, now }, _, every) =>
          now.some((at) => isWhat(fit, at)) ||
          !every.some((row) => row.now.some((at) => isWhat(row.fit, at))),
      );
    // A word that stands only in the help counts for half.
    const most = Math.max(0, ...rows.map(({ weight }) => weight));
    const here = rows.filter(({ weight }) => weight === most);
    const sign = (yes: boolean): number => (yes ? 0 : 1);
    here.sort(
      (a, b) =>
        sign(isExact(a.fit.one)) - sign(isExact(b.fit.one)) ||
        sign(has(a.fit.one)) - sign(has(b.fit.one)) ||
        b.fit.points - a.fit.points ||
        sign(near.includes(a.fit.one.app.id)) - sign(near.includes(b.fit.one.app.id)),
    );
    if (round === 0) best = Math.max(0, ...here.map(({ now }) => now.length));
    // “A task for each unpaid invoice” has the best of both in front.
    const kinds = new Set<string>();
    const isFirst = ({ now, strong }: (typeof here)[number]): boolean => {
      const kind = now.join(' ');
      if (!strong || kinds.has(kind)) return false;
      kinds.add(kind);
      return true;
    };
    const firsts = here.filter(isFirst);
    for (const { fit, strong } of [
      ...firsts,
      ...here.filter((row) => !firsts.includes(row)),
    ]) {
      const fields = saidFields(fit.one.deed, asked.fill);
      choices.push({
        ...fit.one,
        ...(!strong && !isExact(fit.one) && { weak: true as const }),
        ...(Object.keys(fields).length > 0 && { fields }),
      });
    }
    const covered = new Set(here.flatMap(({ now }) => now));
    if (covered.size === 0) break;
    left = left.filter((at) => !covered.has(at));
  }
  const [first] = choices;
  const exact = first !== undefined && isExact(first);
  return {
    choices,
    found: best,
    known: exact || (others.length === 0 && best > 0 && best === words.length),
    named: availableApps().filter((app) => named.includes(app.id)),
    others,
    exact,
  };
}

/** A new step for an action, with the only connection there is. */
export function appStep(
  choice: AppChoice,
  connections: readonly AppConnection[],
): NewStep & { config: { appAction: AppAction } } {
  const { app, deed, fields } = choice;
  const own = connections.filter((one) => one.app === appFamily(app));
  const only = own.length === 1 ? (own[0]?.name ?? '') : '';
  const action = newAppAction(app, deed, only);
  return {
    kind: 'http',
    label: choiceTitle(choice),
    config: { appAction: { ...action, fields: { ...action.fields, ...fields } } },
  };
}
