import { useEffect, useState } from 'react';
import { getBackend } from './backend';
import type { ImportReport } from './import-report';

interface Kept {
  workflowId: string;
  report: ImportReport | null;
}

/** The report of the import that made the open workflow, if there is one. */
export function useImportReport(workflowId: string | null): {
  report: ImportReport | null;
  open: boolean;
  setOpen: (open: boolean) => void;
  /** Show this one, after an import or a change. */
  show: (kept: { workflowId: string; report: ImportReport }) => void;
} {
  const [kept, setKept] = useState<Kept | null>(null);
  const [openFor, setOpenFor] = useState<string | null>(null);
  useEffect(() => {
    if (workflowId === null) return;
    let alive = true;
    void getBackend()
      .importReport(workflowId)
      // The workflow works without it.
      .catch(() => null)
      .then((report) => {
        // One that was just imported is newer than what was read.
        if (alive)
          setKept((old) =>
            old?.workflowId === workflowId && old.report !== null
              ? old
              : { workflowId, report },
          );
      });
    return () => {
      alive = false;
    };
  }, [workflowId]);
  return {
    report: kept?.workflowId === workflowId ? kept.report : null,
    open: openFor !== null && openFor === workflowId,
    setOpen: (open) => setOpenFor(open ? workflowId : null),
    show: (next) => {
      setKept(next);
      setOpenFor(next.workflowId);
    },
  };
}
