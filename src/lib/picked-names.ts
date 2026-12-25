/**
 * Names of files and folders that cannot be used when a person picks them. A
 * path is kept as text, and an AI that asks before it reads gets a rule for
 * each file: a name that either of them would change is refused where it is
 * picked, and again before the run (Rust `path_name_problem` and `rule_sign`,
 * shared cases in `src/test/picked-names.json`).
 */
import {
  hasFullAccess,
  permissionArgument,
  withAppDefault,
  type AgentProfile,
  type AppPermissionDefault,
} from './agents';
import { t } from './language';
import { trimLikeRust } from './trim';
import { commandWorkingFolder, type Workflow } from './workflow';

const partsOf = (path: string): string[] => path.split(/[\\/]/);

/** Why this path would not stay the same as text, or `null`. */
export function pickedNameProblem(path: string): string | null {
  const parts = partsOf(path);
  const hidden = parts.find((part) => /\p{Cc}/u.test(part));
  if (hidden !== undefined)
    return t(
      'The name “{0}” has a hidden character in it, such as a line break. Rename it, then choose it again.',
      [
        hidden
          .split(/\p{Cc}/u)
          .filter((word) => word !== '')
          .join(' '),
      ],
    );
  const clean = trimLikeRust(path);
  if (clean === path) return null;
  const name = path.startsWith(clean) ? parts.at(-1) : parts[0];
  return t(
    'The name “{0}” begins or ends with a space. Rename it, then choose it again.',
    [name ?? path],
  );
}

/** The part of a path that no rule can name, and the sign that is why. */
export function ruleSign(path: string): { at: string; sign: string } | null {
  const isWindows = /^([A-Za-z]:[\\/]|\\\\)/.test(path);
  const open: string[] = [];
  for (const at of path.split(isWindows ? /[\\/]/ : '/'))
    for (const sign of at) {
      if ('*?[]{}\\�'.includes(sign)) return { at, sign };
      if (sign === '(') open.push(at);
      else if (sign === ')' && open.pop() === undefined) return { at, sign };
    }
  const at = open.pop();
  return at === undefined ? null : { at, sign: '(' };
}

/** Whether an AI has to be told that it may read a file outside of the folder
 * where it works (Rust `asks_first`). */
export function asksFirst(
  profile: AgentProfile,
  appDefault: AppPermissionDefault | null,
): boolean {
  const own = withAppDefault(profile, appDefault);
  return (
    own.adapter === 'claude' && !hasFullAccess(own) && permissionArgument(own) === null
  );
}

/** Why an AI could not be allowed to read this file and nothing else. */
export function ruleProblem(path: string): string | null {
  const found = ruleSign(path);
  return found === null
    ? null
    : t(
        'The name “{0}” has “{1}” in it, so this AI cannot be allowed to read it and nothing else. Rename it, then choose it again.',
        [found.at, found.sign],
      );
}

/** The same for a file that a run of this workflow starts with. In the folder
 * where the AI works it needs no rule. */
export function chosenFileProblem(
  path: string,
  workflow: Pick<Workflow, 'nodes' | 'defaults'>,
  profiles: readonly AgentProfile[],
  appDefault: AppPermissionDefault | null,
): string | null {
  const needsRule = workflow.nodes.some(({ config }) => {
    const profile = profiles.find((one) => one.id === config.agentProfileId);
    if (profile === undefined || !asksFirst(profile, appDefault)) return false;
    const folder = (commandWorkingFolder(config, workflow.defaults) ?? '').replace(
      /[/\\]+$/,
      '',
    );
    return folder === '' || !['/', '\\'].some((slash) => path.startsWith(folder + slash));
  });
  return needsRule ? ruleProblem(path) : null;
}
