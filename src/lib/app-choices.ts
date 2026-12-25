/**
 * The ready actions of business apps by the words that people use, such as
 * “draft invoice odoo” (v1.2.0).
 */
import { findable } from './language';
import type { NewStep } from './add-step';
import {
  appActionTitle,
  appDeeds,
  appFamily,
  BUSINESS_APPS,
  newAppAction,
  type AppAction,
  type AppConnection,
  type AppDeed,
  type BusinessApp,
} from './business-apps';
import { rankByWords, type Ranked } from './step-choices';

export interface AppChoice {
  id: string;
  app: BusinessApp;
  deed: AppDeed;
  /** “Create a draft invoice in Odoo” */
  title: string;
}

export const APP_CHOICES: readonly AppChoice[] = BUSINESS_APPS.flatMap((app) =>
  appDeeds(app).map((deed) => ({
    id: `${app.id}/${deed.id}`,
    app,
    deed,
    title: appActionTitle(newAppAction(app, deed)),
  })),
);

export const isConnected = (
  app: BusinessApp,
  connections: readonly AppConnection[],
): boolean => connections.some((one) => one.app === appFamily(app));

/** The actions for what was typed. Apps that are connected come first. */
export function findAppChoices(
  query: string,
  connections: readonly AppConnection[] = [],
  only?: 'reads' | 'changes',
): Ranked<AppChoice> {
  const all = APP_CHOICES.filter(
    ({ deed }) => only === undefined || (deed.reads === true) === (only === 'reads'),
  );
  const ranked = rankByWords(query, all, ({ title, app, deed }) => ({
    title,
    words: `${findable(deed.words)} ${findable(app.words)} ${app.name}`,
    help: deed.help,
  }));
  const has = ({ app }: AppChoice): boolean => isConnected(app, connections);
  return {
    ...ranked,
    choices: [
      ...ranked.choices.filter(has),
      ...ranked.choices.filter((one) => !has(one)),
    ],
  };
}

/** A new step for an action, with the only connection there is. */
export function appStep(
  { app, deed, title }: AppChoice,
  connections: readonly AppConnection[],
): NewStep & { config: { appAction: AppAction } } {
  const own = connections.filter((one) => one.app === appFamily(app));
  const only = own.length === 1 ? (own[0]?.name ?? '') : '';
  return {
    kind: 'http',
    label: title,
    config: { appAction: newAppAction(app, deed, only) },
  };
}
