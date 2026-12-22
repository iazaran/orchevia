/** Whether this window is on Windows. A paired browser can be on another
 * system than the computer that runs the workflows: see `useOnWindows`. */
export function windowOnWindows(): boolean {
  return /^win/i.test(navigator.platform);
}

/** A path for an empty field, as this system writes it: `/path/to/project`. */
export function examplePath(name: string): string {
  return windowOnWindows() ? `C:\\path\\to\\${name}` : `/path/to/${name}`;
}
