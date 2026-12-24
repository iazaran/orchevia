import { getBackend } from './backend';
import { errorMessage } from './errors';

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
export async function goOn(runId: string, version: string | null): Promise<string> {
  const key = JSON.stringify([runId, version]);
  const request = remembered(key) ?? crypto.randomUUID();
  remember(key, request);
  try {
    const { runId: started } = await getBackend().goOnWithRun(
      runId,
      version !== null,
      request,
      version ?? undefined,
    );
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
export const doneAgain = (names: readonly string[]): string =>
  names.length === 1
    ? `${namesOf(names)} is done again, because it changed or comes after a step that did. What it already sent or published goes out once more.`
    : `${namesOf(names)} are done again, because they changed or come after a step that did. What they already sent or published goes out once more.`;

/** “Fetch prices”, “Fetch prices and Sort”, “A, B and 3 others” */
export function namesOf(names: readonly string[]): string {
  const shown = names.length > 6 ? names.slice(0, 5) : names;
  const others = names.length - shown.length;
  const all = [
    ...shown.map((name) => `“${name}”`),
    ...(others > 0 ? [`${String(others)} others`] : []),
  ];
  const last = all.pop() ?? '';
  return all.length === 0 ? last : `${all.join(', ')} and ${last}`;
}
