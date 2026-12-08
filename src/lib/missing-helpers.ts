import {
  WELL_KNOWN_ROLES,
  adapterFromProfileName,
  createDefaultProfile,
  roleFromProfileName,
  roleProfileName,
  suggestedProfiles,
  withUniqueName,
  type AdapterKind,
  type AgentProfile,
  type WellKnownRole,
} from './agents';

/** An AI helper a workflow needs that this computer does not have yet. */
export interface NeededHelper {
  /** The name the workflow uses, or `<CLI> — <role>` when it names none. */
  name: string;
  role: WellKnownRole;
  adapter: AdapterKind;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function knownRole(value: unknown): WellKnownRole | null {
  return typeof value === 'string' &&
    (WELL_KNOWN_ROLES as readonly string[]).includes(value)
    ? (value as WellKnownRole)
    : null;
}

/**
 * The helpers a workflow's JSON (Simple or Advanced) names or needs that no
 * profile here can take: a named helper this computer lacks whose role has
 * no profile either (directly or through a fallback in `roleMap`), and a role
 * no profile serves. One helper per role; text that does not parse needs
 * none (saving reports the parse error). A helper runs on the CLI its name
 * says only when that CLI is `installed` here; otherwise on `fallback`, named
 * for that CLI and its role so the name never promises another CLI.
 */
export function helpersNeeded(
  text: string,
  profiles: readonly AgentProfile[],
  roleMap: Readonly<Record<string, string>>,
  fallback: AdapterKind,
  installed: readonly AdapterKind[] = [],
): NeededHelper[] {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return [];
  }
  if (!isObject(value) || !Array.isArray(value.nodes)) return [];
  const advanced = Object.hasOwn(value, 'schemaVersion');
  const needed: NeededHelper[] = [];
  for (const node of value.nodes) {
    if (!isObject(node) || node.type !== 'agent') continue;
    let name: string | null = null;
    let role: WellKnownRole | null;
    if (advanced) {
      const config = isObject(node.config) ? node.config : {};
      if (typeof config.agentProfileId === 'string' && config.agentProfileId !== '')
        continue;
      role = knownRole(config.agentRole);
    } else {
      if (typeof node.profileName === 'string' && node.profileName.trim() !== '')
        name = node.profileName.trim();
      if (name !== null && profiles.some((p) => p.name === name)) continue;
      role = knownRole(node.role) ?? (name === null ? null : roleFromProfileName(name));
    }
    if (role === null || Object.hasOwn(roleMap, role)) continue;
    if (needed.some((helper) => helper.role === role)) continue;
    const named = name === null ? null : adapterFromProfileName(name);
    const runs = named !== null && installed.includes(named);
    const adapter = runs ? named : fallback;
    needed.push({
      name:
        name !== null && (runs || named === null) ? name : roleProfileName(adapter, role),
      role,
      adapter,
    });
  }
  return needed;
}

/**
 * A profile for a needed helper: the recommended model for its role on its
 * CLI, under the name the workflow uses (made unique when another profile
 * already reads the same).
 */
export function helperProfile(
  helper: NeededHelper,
  existing: readonly AgentProfile[],
): AgentProfile {
  const suggested =
    suggestedProfiles([...existing], [helper.adapter], helper.adapter, [
      helper.role,
    ])[0] ?? createDefaultProfile(helper.adapter);
  return withUniqueName({ ...suggested, name: helper.name, role: helper.role }, [
    ...existing,
  ]);
}
