import { useCallback, useEffect, useState } from 'react';
import { getBackend } from '../lib/backend';
import type { WebsiteExportInfo } from '../lib/web-export';

/** The saved website exports, and a way to read them again after a change. */
export function useWebsites(): {
  websites: WebsiteExportInfo[] | null;
  reload: () => Promise<void>;
} {
  const [websites, setWebsites] = useState<WebsiteExportInfo[] | null>(null);
  const reload = useCallback(async () => {
    // An older computer has none.
    setWebsites(
      await getBackend()
        .listWebsiteExports()
        .catch(() => []),
    );
  }, []);
  useEffect(() => {
    let shown = true;
    void getBackend()
      .listWebsiteExports()
      .catch(() => [])
      .then((list) => {
        if (shown) setWebsites(list);
      });
    return () => {
      shown = false;
    };
  }, []);
  return { websites, reload };
}
