import { useEffect, useRef, useState } from 'react';
import { sampleValues } from './step-values';
import type { Workflow } from './workflow';

const NONE: Readonly<Record<string, string>> = {};

/** The texts of the last run of a workflow, or nothing until they are here. */
export function useSampleValues(
  workflow: Workflow,
  isNeeded: boolean,
): Readonly<Record<string, string>> {
  const [values, setValues] = useState(NONE);
  // Each key that a person presses makes a new workflow with the same last run.
  const latest = useRef(workflow);
  useEffect(() => {
    latest.current = workflow;
  });
  useEffect(() => {
    if (!isNeeded) return;
    let alive = true;
    void sampleValues(latest.current).then((next) => {
      if (alive) setValues(next);
    });
    return () => {
      alive = false;
    };
  }, [isNeeded, workflow.id]);
  return values;
}
