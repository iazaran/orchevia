/**
 * How much Orchevia shows on this device: `simple` starts with what most people
 * need, `advanced` shows everything at once. It never changes what a workflow
 * does, and what is in use stays visible in both (v1.2.0).
 */
import { useSyncExternalStore } from 'react';
import { readLocal, writeLocal } from './storage';

export type UiMode = 'simple' | 'advanced';
/** The steps as a plan to read, or as a map with their connections. */
export type WorkflowLook = 'steps' | 'map';

const MODE_KEY = 'orchevia.uiMode.v1';
const LOOK_KEY = 'orchevia.workflowLook.v1';

const listeners = new Set<() => void>();
const tell = (): void => listeners.forEach((listener) => listener());
const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** What was chosen, or `null` before there is a choice. */
function savedMode(): UiMode | null {
  const saved = readLocal(MODE_KEY);
  return saved === 'simple' || saved === 'advanced' ? saved : null;
}

export const uiMode = (): UiMode => savedMode() ?? 'advanced';

export function setUiMode(mode: UiMode): void {
  writeLocal(MODE_KEY, mode);
  tell();
}

/** The first time on this device: who has workflows already keeps the view they
 * know, and who starts now begins with the simple one. */
export function beginUiMode(hasWorkflows: boolean): void {
  if (savedMode() === null) setUiMode(hasWorkflows ? 'advanced' : 'simple');
}

export function useUiMode(): UiMode {
  return useSyncExternalStore(subscribe, uiMode, uiMode);
}

export const useSimple = (): boolean => useUiMode() === 'simple';

export function workflowLook(): WorkflowLook {
  const saved = readLocal(LOOK_KEY);
  if (saved === 'steps' || saved === 'map') return saved;
  return uiMode() === 'simple' ? 'steps' : 'map';
}

export function setWorkflowLook(look: WorkflowLook): void {
  writeLocal(LOOK_KEY, look);
  tell();
}

export function useWorkflowLook(): WorkflowLook {
  return useSyncExternalStore(subscribe, workflowLook, workflowLook);
}
