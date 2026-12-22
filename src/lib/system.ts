export type System = 'linux' | 'macos' | 'windows';

/** The system of this window, for its keyboard. A paired browser can be on
 * another system than the computer that runs the workflows: see `useSystem`. */
export function windowSystem(): System {
  if (/^win/i.test(navigator.platform)) return 'windows';
  return /mac/i.test(navigator.platform) ? 'macos' : 'linux';
}

/** A path for an empty field, as that system writes it: `/path/to/project`. */
export function examplePath(name: string, system: System | null): string {
  if (system === null) return 'Full path';
  return system === 'windows' ? `C:\\path\\to\\${name}` : `/path/to/${name}`;
}
