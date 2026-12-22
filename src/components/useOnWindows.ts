import { useEffect, useState } from 'react';
import { getBackend, pairedBrowser } from '../lib/backend';
import { windowOnWindows } from '../lib/system';

/** Whether the computer that runs the workflows has Windows. A paired browser
 * asks that computer, and shows the other texts until it answers. */
export function useOnWindows(): boolean {
  const [remote, setRemote] = useState(false);
  const paired = pairedBrowser() !== null;
  useEffect(() => {
    if (!paired) return;
    let current = true;
    getBackend()
      .desktopInfo()
      .then((desktop) => {
        if (current) setRemote(desktop.platform === 'windows');
      })
      .catch(() => undefined);
    return () => {
      current = false;
    };
  }, [paired]);
  return paired ? remote : windowOnWindows();
}
