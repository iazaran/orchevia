/** Mirrors `check_name` in `project_files.rs`: a plain name, never a path. */
export function isProjectFileName(file: string): boolean {
  return (
    file.length > '.json'.length &&
    new TextEncoder().encode(file).length <= 120 &&
    file.endsWith('.json') &&
    !file.startsWith('.') &&
    // eslint-disable-next-line no-control-regex
    !/[\u0000-\u001f\u007f-\u009f/\\:]/.test(file)
  );
}

/**
 * The file next to it that a workflow file names in a step: `./triage.json`.
 * An id means something only on one computer.
 */
export function fileBeside(workflow: string): string | null {
  const text = workflow.trim();
  const file = text.startsWith('./') ? text.slice(2) : '';
  return isProjectFileName(file) ? file : null;
}
