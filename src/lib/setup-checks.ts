import { create } from 'zustand';
import {
  profileToolId,
  resolveForRun,
  type AgentProfile,
  type AppPermissionDefault,
  type SetupCheckReport,
  type SetupCheckStatus,
} from './agents';
import type { AppAbilities } from './abilities';
import { getBackend } from './backend';
import { errorMessage } from './errors';
import { readLocal, writeLocal } from './storage';
import type { ToolStatus } from './workflow';

/** What a check depended on, as short codes: nothing readable is kept. */
export interface CheckedSetup {
  profile: string;
  /** Path and version of the CLI; absent while it is not known. */
  cli?: string;
  account?: string;
}

/** The last check of one profile. A record of the past, never a permission to
 * skip a check at run time. */
export interface LastCheck {
  setup: CheckedSetup;
  time: string;
  status: SetupCheckStatus;
}

export type SetupChange = 'profile' | 'cli' | 'account';

const KEY = 'orchevia.setupChecks.v1';
const STATUSES: readonly string[] = ['skipped', 'passed', 'warning', 'failed'];

/** A short code that changes with the text. Not a secret and not reversible. */
function code(text: string): string {
  let a = 0xdeadbeef;
  let b = 0x41c6ce57;
  for (let i = 0; i < text.length; i += 1) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 2654435761);
    b = Math.imul(b ^ c, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return [b, a].map((n) => (n >>> 0).toString(16).padStart(8, '0')).join('');
}

/** What a check of this profile depends on now. `tools` starts with the ones in
 * the usual places: one that was looked at by its path can have the same id. */
export function currentSetup(
  profile: AgentProfile,
  tools: readonly ToolStatus[],
  permissions: AppPermissionDefault | null,
  abilities: AppAbilities,
): CheckedSetup {
  // A rename or another role does not change what the CLI does.
  const {
    id: _id,
    name: _name,
    role: _role,
    bestFor: _bestFor,
    ...run
  } = resolveForRun(profile, permissions, abilities);
  void [_id, _name, _role, _bestFor];
  const settings = Object.entries(run)
    // Saving a form can turn an absent field into an empty one.
    .filter(
      ([, value]) =>
        value !== undefined &&
        value !== '' &&
        !(Array.isArray(value) && value.length === 0),
    )
    .sort(([a], [b]) => a.localeCompare(b));
  const setup: CheckedSetup = { profile: code(JSON.stringify(settings)) };
  const path = profile.executable?.trim() ?? '';
  const tool =
    tools.find((t) => path !== '' && t.path === path) ??
    tools.find((t) => t.id === profileToolId(profile));
  if (tool === undefined) return setup;
  // A version that could not be read this time is not another version.
  if (!tool.installed || tool.version !== undefined)
    setup.cli = code(JSON.stringify([tool.installed, tool.path, tool.version]));
  const account = tool.catalog;
  if (account !== undefined)
    setup.account = code(JSON.stringify([account.signedIn, account.accountTag]));
  return setup;
}

/** The first thing that differs from the check. Unknown parts do not count. */
export function setupChange(then: CheckedSetup, now: CheckedSetup): SetupChange | null {
  const differs = (a?: string, b?: string): boolean =>
    a !== undefined && b !== undefined && a !== b;
  if (then.profile !== now.profile) return 'profile';
  if (differs(then.account, now.account)) return 'account';
  return differs(then.cli, now.cli) ? 'cli' : null;
}

export function readLastChecks(): Record<string, LastCheck> {
  const found: Record<string, LastCheck> = Object.create(null) as Record<
    string,
    LastCheck
  >;
  try {
    const saved: unknown = JSON.parse(readLocal(KEY) ?? '{}');
    if (typeof saved !== 'object' || saved === null) return found;
    for (const [id, value] of Object.entries(saved)) {
      const check = value as Partial<LastCheck> | null;
      if (
        typeof check?.setup?.profile === 'string' &&
        typeof check.time === 'string' &&
        Number.isFinite(Date.parse(check.time)) &&
        STATUSES.includes(check.status ?? '')
      )
        found[id] = check as LastCheck;
    }
  } catch {
    // Damaged history counts as no history.
  }
  return found;
}

type Running =
  | { kind: 'running' }
  | { kind: 'done'; report: SetupCheckReport }
  | { kind: 'error'; message: string };

/** One list for every place that shows checks, so they never disagree. */
export const useSetupCheckStore = create<{
  busy: boolean;
  /** This session's checks, by profile id, with the settings they used. */
  session: Record<string, { profile: string; state: Running }>;
  last: Record<string, LastCheck>;
}>(() => ({ busy: false, session: {}, last: {} }));

/** The parts that were the same before and after a check. The CLI can update
 * itself, or the person can sign in elsewhere, while the check runs. */
function steady(before?: CheckedSetup, after?: CheckedSetup): Partial<CheckedSetup> {
  const found: Partial<CheckedSetup> = {};
  if (before?.cli !== undefined && before.cli === after?.cli) found.cli = before.cli;
  if (before?.account !== undefined && before.account === after?.account)
    found.account = before.account;
  return found;
}

/**
 * Check profiles one at a time and remember how each one ended. `look` finds
 * the CLI and the account of each profile again: what an earlier look found may
 * be old, and a result must not be kept under another account.
 */
export async function runSetupChecks(
  items: readonly { id: string; setup: CheckedSetup }[],
  known: readonly string[],
  look: () => Promise<ReadonlyMap<string, CheckedSetup>>,
): Promise<void> {
  const { getState, setState } = useSetupCheckStore;
  if (getState().busy) return;
  const show = (id: string, profile: string, state: Running): void => {
    setState((s) => ({ session: { ...s.session, [id]: { profile, state } } }));
  };
  // Not known is not a reason to skip the check.
  const find = (): ReturnType<typeof look> => look().catch(() => new Map());
  setState({ busy: true });
  try {
    const [first] = items;
    if (first !== undefined) show(first.id, first.setup.profile, { kind: 'running' });
    let before = await find();
    for (const { id, setup } of items) {
      show(id, setup.profile, { kind: 'running' });
      let state: Running;
      try {
        state = { kind: 'done', report: await getBackend().checkAgentSetup(id) };
      } catch (error) {
        state = { kind: 'error', message: errorMessage(error) };
      }
      const after = await find();
      const { profile } = setup;
      const checked = { profile, ...steady(before.get(id), after.get(id)) };
      before = after;
      show(id, profile, state);
      const others = Object.entries(getState().last).filter(
        ([key]) => key !== id && known.includes(key),
      );
      // A check that could not run says nothing about the setup.
      const last: Record<string, LastCheck> = Object.fromEntries(
        state.kind === 'done'
          ? [
              ...others,
              [
                id,
                {
                  setup: checked,
                  time: new Date().toISOString(),
                  status: state.report.status,
                },
              ],
            ]
          : others,
      );
      setState({ last });
      writeLocal(KEY, JSON.stringify(last));
    }
  } finally {
    setState({ busy: false });
  }
}
