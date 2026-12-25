import { useEffect, useState } from 'react';
import { getBackend, mayEdit, pairedBrowser } from './backend';

/** The file that the open workflow came from, if it came from one. */
export function useRoutineFile(workflowId: string | null): string | null {
  const [kept, setKept] = useState<{ workflowId: string; file: string | null } | null>(
    null,
  );
  useEffect(() => {
    // It can be large, so a paired browser does not fetch it for each workflow.
    if (workflowId === null || !mayEdit() || pairedBrowser() !== null) return;
    let alive = true;
    void getBackend()
      .routineFile(workflowId)
      // The workflow works without it.
      .catch(() => null)
      .then((file) => {
        if (alive) setKept({ workflowId, file });
      });
    return () => {
      alive = false;
    };
  }, [workflowId]);
  return kept?.workflowId === workflowId ? kept.file : null;
}
