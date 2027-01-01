/**
 * AI models that their maker stops (v1.5.0). The list ships with the app, so
 * nothing is asked on the internet. It holds only what the maker says itself: a
 * model that is missing here is better than a wrong alarm. How to keep it right:
 * `docs/development.md`.
 */
import type { AgentProfile } from './agents';
import { locale } from './language';
import list from './model-ends.json';
import { readLocal, writeLocal } from './storage';

/** From how many days before its end a person hears of it. */
export const DAYS_BEFORE = 60;

interface Listed {
  name: string;
  /** Every way to write it, also with a date. Nothing else is this model. */
  ids: string[];
  /** The last day, as on the calendar: `2027-01-22`. */
  ends: string;
  /** The model that the maker names in its place. */
  next?: string;
}
/** `where`: a program, `direct:` and a service, or `opencode:` and a provider. */
export const MODEL_ENDS = list as readonly {
  where: string[];
  source: string;
  read: string;
  models: Listed[];
}[];

export interface ModelEnd {
  name: string;
  ends: string;
  /** Below 0 when that day is over. */
  daysLeft: number;
  /** As this AI has to write it. */
  next?: string;
  source: string;
}

/** Where the model of an AI comes from, and what stands before its name there. */
function placeOf(profile: AgentProfile): { where: string; before: string; id: string } {
  const id = (profile.model ?? '').trim();
  if (profile.adapter === 'direct')
    return { where: `direct:${profile.connection?.service ?? ''}`, before: '', id };
  if (profile.adapter === 'opencode') {
    const at = id.indexOf('/') + 1;
    return {
      where: `opencode:${id.slice(0, Math.max(0, at - 1))}`,
      before: id.slice(0, at),
      id: id.slice(at),
    };
  }
  // Claude Code takes the size of its memory behind the name.
  return { where: profile.adapter, before: '', id: id.replace(/\[1m\]$/i, '') };
}

/** The model of this AI as its company writes it. */
export const modelName = (profile: AgentProfile): string => placeOf(profile).id;

/** Whole days on the calendar here, whatever the hour and the time zone. */
function daysUntil(day: string, now: number): number {
  const [year = 0, month = 1, date = 1] = day.split('-').map(Number);
  const today = new Date(now);
  return Math.round(
    (Date.UTC(year, month - 1, date) -
      Date.UTC(today.getFullYear(), today.getMonth(), today.getDate())) /
      86_400_000,
  );
}

/** The end of the model of this AI, when it is near or over. */
export function modelEnd(
  profile: AgentProfile,
  now: number = Date.now(),
): ModelEnd | null {
  const { where, before, id } = placeOf(profile);
  if (id === '') return null;
  for (const maker of MODEL_ENDS) {
    if (!maker.where.includes(where)) continue;
    const model = maker.models.find((one) => one.ids.includes(id.toLowerCase()));
    if (model === undefined) continue;
    const daysLeft = daysUntil(model.ends, now);
    if (daysLeft > DAYS_BEFORE) return null;
    return {
      name: model.name,
      ends: model.ends,
      daysLeft,
      ...(model.next !== undefined && { next: before + model.next }),
      source: maker.source,
    };
  }
  return null;
}

/** The day in words: “January 22, 2027”. */
export const endDay = ({ ends }: Pick<ModelEnd, 'ends'>): string =>
  new Date(`${ends}T12:00:00`).toLocaleDateString(locale(), {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  });

export interface EndingModel extends ModelEnd {
  /** For what a person closed. It is another one after the day, or for a new day. */
  key: string;
  profiles: AgentProfile[];
}

/** Every model of these AIs that ends, the first one first. */
export function endingModels(
  profiles: readonly AgentProfile[],
  now: number = Date.now(),
): EndingModel[] {
  const found = new Map<string, EndingModel>();
  for (const profile of profiles) {
    const end = modelEnd(profile, now);
    if (end === null) continue;
    const key = `${end.name}@${end.ends}${end.daysLeft < 0 ? ' over' : ''}`;
    const same = found.get(key);
    if (same === undefined) found.set(key, { ...end, key, profiles: [profile] });
    else same.profiles.push(profile);
  }
  return [...found.values()].sort((a, b) => a.daysLeft - b.daysLeft);
}

const CLOSED = 'orchevia.modelEnds.closed.v1';
export function closedEnds(): string[] {
  try {
    const kept: unknown = JSON.parse(readLocal(CLOSED) ?? '[]');
    return Array.isArray(kept) ? kept.filter((key) => typeof key === 'string') : [];
  } catch {
    return [];
  }
}
export function closeEnd(key: string): string[] {
  const next = [...closedEnds().filter((one) => one !== key), key].slice(-100);
  writeLocal(CLOSED, JSON.stringify(next));
  return next;
}
