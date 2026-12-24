import { getBackend } from './backend';
import { errorMessage } from './errors';

/**
 * The request of each way on that has no answer yet. Pressing the button again
 * after a lost answer gives the run that began, and never a second one.
 */
const requests = new Map<string, string>();

/**
 * Go on where a failed run stopped. `version` is the saved workflow that the
 * person saw, or null to use the workflow as the run did.
 */
export async function goOn(runId: string, version: string | null): Promise<string> {
  const key = JSON.stringify([runId, version]);
  const request = requests.get(key) ?? crypto.randomUUID();
  requests.set(key, request);
  try {
    const { runId: started } = await getBackend().goOnWithRun(
      runId,
      version !== null,
      request,
      version ?? undefined,
    );
    requests.delete(key);
    return started;
  } catch (err) {
    // What stands has changed since, so this is another request.
    if (/already used with different decisions/.test(errorMessage(err)))
      requests.delete(key);
    throw err;
  }
}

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
