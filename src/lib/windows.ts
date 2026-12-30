/**
 * The windows that are open over the page. A message belongs to the place where
 * it happened: one that a window shows stays in it, and one that would come into
 * the corner stands at the foot of the window instead of over its buttons.
 */
import { createContext, useSyncExternalStore, type RefObject } from 'react';

/** Whether this part of the page is in a window. */
export const InWindow = createContext(false);

/** What a window asks before it closes over a form: the answer is yes or no. */
export type LeaveQuestion = () => Promise<boolean>;
/** The questions of the forms in the window around this part of the page. */
export const LeaveQuestions = createContext<RefObject<Set<LeaveQuestion>> | null>(null);

let places: readonly HTMLElement[] = [];
const listeners = new Set<() => void>();
const put = (next: readonly HTMLElement[]): void => {
  places = next;
  listeners.forEach((listener) => listener());
};
export const subscribeWindows = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** A window opened, with its place for messages. Returns how it closes. */
export function openWindow(place: HTMLElement): () => void {
  put([...places, place]);
  return () => put(places.filter((one) => one !== place));
}

const top = (): HTMLElement | null => places.at(-1) ?? null;

/** Whether a window is open over the page. */
export const isWindowOpen = (): boolean => top() !== null;

/** The place for messages in the window on top, or `null` without a window. */
export const useTopWindow = (): HTMLElement | null =>
  useSyncExternalStore(subscribeWindows, top);

const watchHidden = (listener: () => void): (() => void) => {
  document.addEventListener('visibilitychange', listener);
  return () => document.removeEventListener('visibilitychange', listener);
};
/** Whether nobody can see the app now, such as when it is minimized. */
export const useHidden = (): boolean =>
  useSyncExternalStore(watchHidden, () => document.hidden);
