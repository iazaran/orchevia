/**
 * Rules for the newer watcher kinds (mirror of `orchevia-core` `watch.rs`).
 * `src/test/watchers.json` holds cases both test suites read.
 */

/** Control characters, line separators and the marks that reorder text. */
const INVISIBLE =
  // eslint-disable-next-line no-control-regex
  /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b\u200e\u200f\u2028-\u202e\u2060-\u206f\ufeff\ufff9-\ufffd]|[\u{e0000}-\u{e007f}]/u;

/** Whether a value from outside may become a workflow input: it is put into
 * commands and prompts as it is, so nothing a shell, a script or a template
 * would read as more than a name. Mirrors `safe_value`. */
export function safeValue(value: string): boolean {
  return (
    value.trim() !== '' &&
    new TextEncoder().encode(value).length <= 1024 &&
    !value.includes('{{') &&
    !value.includes('}}') &&
    !value.split(/\s/u).some((word) => word.length > 1 && word.startsWith('-')) &&
    !/[$`\\"';&|<>*?]/.test(value) &&
    !INVISIBLE.test(value)
  );
}

/** One detail of an event before it goes into a run. Mirrors
 * `safe_event_value`: `filePaths` is a JSON list, so its parts are checked. */
export function safeEventValue(name: string, value: string): boolean {
  if (name !== 'filePaths') return safeValue(value);
  let paths: unknown;
  try {
    paths = JSON.parse(value);
  } catch {
    return false;
  }
  return (
    Array.isArray(paths) &&
    paths.every((path) => typeof path === 'string' && safeValue(path))
  );
}

/** Mirrors `branch_problem` with `git::validate_branch_name`. */
export function branchProblem(branch: string): string | null {
  const valid =
    safeValue(branch) &&
    new TextEncoder().encode(branch).length <= 200 &&
    !/[\s{}~^:[]/u.test(branch) &&
    !branch.startsWith('-') &&
    !branch.includes('..') &&
    !branch.endsWith('/');
  return valid ? null : "Branch name is not valid. Write a name such as 'main'.";
}

/** Mirrors `label_problem`. */
export function labelProblem(label: string): string | null {
  return Array.from(label).length > 100 || label.includes(',') || INVISIBLE.test(label)
    ? 'Write one label, without commas.'
    : null;
}

/** Mirrors `pattern_problem`: `*.pdf`, or several with commas. */
export function patternProblem(pattern: string): string | null {
  if (Array.from(pattern).length > 200) return 'Name pattern is too long.';
  if (/[/\\]/.test(pattern))
    return "Name pattern must be a file name such as '*.pdf', without folders.";
  if (pattern.split(',').some((part) => part.trim() === ''))
    return "Name pattern has an empty part. Write patterns such as '*.pdf, *.docx'.";
  return null;
}
