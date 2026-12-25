import { getBackend } from './backend';

/** More folders than this are not looked at to propose one. */
const MOST = 8;

/** The folder used last that is a Git repository, or '' when none is. A folder of
 * another workflow is no guess for one that needs a repository. */
export async function lastRepository(folders: readonly string[]): Promise<string> {
  for (const folder of folders.slice(0, MOST))
    try {
      await getBackend().gitBranches(folder);
      return folder;
    } catch {
      // No repository, or not there any more.
    }
  return '';
}
