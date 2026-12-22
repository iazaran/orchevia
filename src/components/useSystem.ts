import { useEffect, useState } from 'react';
import { getBackend, pairedBrowser, type Backend } from '../lib/backend';
import { windowSystem, type System } from '../lib/system';

/** One question for each connection, however many fields need the answer. */
const answers = new WeakMap<Backend, Promise<System | null>>();

function systemOf(backend: Backend): Promise<System | null> {
  const known = answers.get(backend);
  if (known !== undefined) return known;
  const answer = backend.desktopInfo().then(
    ({ platform }) =>
      platform === 'linux' || platform === 'macos' || platform === 'windows'
        ? platform
        : null,
    () => {
      answers.delete(backend);
      return null;
    },
  );
  answers.set(backend, answer);
  return answer;
}

/** The system of the computer that runs the workflows, for commands and paths.
 * A paired browser asks that computer: `null` until it answers. */
export function useSystem(): System | null {
  const [remote, setRemote] = useState<System | null>(null);
  const paired = pairedBrowser() !== null;
  useEffect(() => {
    if (!paired) return;
    let current = true;
    void systemOf(getBackend()).then((system) => {
      if (current) setRemote(system);
    });
    return () => {
      current = false;
    };
  }, [paired]);
  return paired ? remote : windowSystem();
}
