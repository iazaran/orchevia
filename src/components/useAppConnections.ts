import { useCallback, useEffect, useState } from 'react';
import { getBackend } from '../lib/backend';
import type { AppConnection } from '../lib/business-apps';

/** The connections to business apps, and a way to read them again. */
export function useAppConnections(wanted = true): {
  connections: AppConnection[] | null;
  reload: () => Promise<void>;
} {
  const [connections, setConnections] = useState<AppConnection[] | null>(null);
  const reload = useCallback(async () => {
    // An older computer has none.
    setConnections(
      await getBackend()
        .listAppConnections()
        .catch(() => []),
    );
  }, []);
  useEffect(() => {
    if (!wanted) return;
    let shown = true;
    void getBackend()
      .listAppConnections()
      .catch(() => [])
      .then((list) => {
        if (shown) setConnections(list);
      });
    return () => {
      shown = false;
    };
  }, [wanted]);
  return { connections, reload };
}
