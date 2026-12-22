/**
 * Single error-to-message conversion. Every backend rejection surface uses
 * this instead of repeating the `instanceof` ternary — do not inline it.
 */
export function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * A workflow save was refused because someone else saved it first: another
 * window, a connected computer or a paired browser. The wording comes from
 * `save_workflow_version` (core) and the paired workspace (connection/paired.rs).
 */
export function isSaveConflict(message: string): boolean {
  return /A newer workflow was saved|Conflict: this item changed/.test(message);
}
