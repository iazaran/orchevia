/** Paths of the computer that runs the workflows: Linux, macOS or Windows. */

/** `/work`, `C:\work`, `C:/work` or `\\server\work`. */
export function isFullPath(path: string): boolean {
  return /^(?:\/|\\\\|[A-Za-z]:[\\/])/.test(path);
}

/** A file or folder in `folder`, with the separator that the folder has. */
export function joinPath(folder: string, name: string): string {
  const separator = /^[^/]*\\/.test(folder) ? '\\' : '/';
  return folder.replace(/[\\/]+$/, '') + separator + name;
}
