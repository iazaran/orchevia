import { getBackend } from './backend';
import { errorMessage } from './errors';
import type { Again } from './run-controls';

/**
 * The request of each way on that has no answer yet. Pressing the button again
 * after a lost answer gives the run that began, and never a second one, also
 * after the page was loaded again.
 */
const requests = new Map<string, string>();
const PLACE = 'orchevia-going-on:';

const remember = (key: string, request: string | null): void => {
  if (request === null) requests.delete(key);
  else requests.set(key, request);
  try {
    if (request === null) sessionStorage.removeItem(PLACE + key);
    else sessionStorage.setItem(PLACE + key, request);
  } catch {
    // A browser can refuse to keep anything. The page still knows it.
  }
};
const remembered = (key: string): string | undefined => {
  try {
    return requests.get(key) ?? sessionStorage.getItem(PLACE + key) ?? undefined;
  } catch {
    return requests.get(key);
  }
};

/**
 * Go on where a failed run stopped. `version` is the saved workflow that the
 * person saw, or null to use the workflow as the run did.
 */
export const goOn = (runId: string, version: string | null): Promise<string> =>
  once(JSON.stringify([runId, version]), (request) =>
    getBackend().goOnWithRun(runId, version !== null, request, version ?? undefined),
  );

/** Go on with `words` as the answer of the AI step that a check stopped. */
export const goOnWithWords = (
  runId: string,
  nodeId: string,
  words: string,
): Promise<string> =>
  once(JSON.stringify([runId, nodeId, words]), (request) =>
    getBackend().goOnWithWords(runId, nodeId, words, request),
  );

async function once(
  key: string,
  start: (request: string) => Promise<{ runId: string }>,
): Promise<string> {
  const request = remembered(key) ?? crypto.randomUUID();
  remember(key, request);
  try {
    const { runId: started } = await start(request);
    remember(key, null);
    return started;
  } catch (err) {
    // What stands has changed since, so this is another request.
    if (/already used with different decisions/.test(errorMessage(err)))
      remember(key, null);
    throw err;
  }
}

/** Show the run that goes on. It works, also when it cannot be shown. */
export const showStarted = (show: Promise<void>): Promise<void> =>
  show.catch((err: unknown) => {
    throw new Error(
      `The run goes on, but this page could not show it. It is in the list of runs. ${errorMessage(err)}`,
    );
  });

/** What going on with a changed workflow does again. */
export const doneAgain = (steps: readonly Again[]): string =>
  steps.length === 1
    ? `${namesOf(steps)} is done again, because it changed or comes after a step that did. What it already sent or published goes out once more.`
    : `${namesOf(steps)} are done again, because they changed or come after a step that did. What they already sent or published goes out once more.`;

/** What going on with the workflow as it was does again. */
export const doneAgainAsBefore = (steps: readonly Again[]): string =>
  steps.length === 1
    ? `${namesOf(steps)} is done again, because its files were put back, or a step before it makes something new. What it already sent or published goes out once more.`
    : `${namesOf(steps)} are done again, because files were put back, or a step before them makes something new. What they already sent or published goes out once more.`;

const MOST = 6;
/** Each name once, with how many steps have it. */
function named(steps: readonly Again[]): string[] {
  const count = new Map<string, number>();
  for (const { name } of steps) count.set(name, (count.get(name) ?? 0) + 1);
  return [...count].map(([name, times]) =>
    times === 1 ? `“${name}”` : `“${name}” (${String(times)} steps)`,
  );
}

/** “Fetch prices”, “Fetch prices and Sort”, “A, B and 3 others” */
export function namesOf(steps: readonly Again[]): string {
  const names = named(steps);
  const shown = names.length > MOST ? names.slice(0, MOST - 1) : names;
  const others = names.length - shown.length;
  const all = [...shown, ...(others > 0 ? [`${String(others)} others`] : [])];
  const last = all.pop() ?? '';
  return all.length === 0 ? last : `${all.join(', ')} and ${last}`;
}

/** Every name, when the sentence does not say all of them. */
export const allNames = (steps: readonly Again[]): string[] =>
  named(steps).length > MOST ? steps.map((step) => step.name) : [];
