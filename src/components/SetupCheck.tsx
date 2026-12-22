import { useEffect, useMemo, useState } from 'react';
import {
  currentSetup,
  readLastChecks,
  runSetupChecks,
  setupChange,
  useSetupCheckStore,
  type SetupChange,
} from '../lib/setup-checks';
import { formatRelative, formatTime } from '../lib/time';
import { useAppStore } from '../store';
import { getBackend } from '../lib/backend';
import type { ToolStatus } from '../lib/workflow';
import {
  profileToolId,
  setupCheckSummary,
  type AgentProfile,
  type SetupCheckReport,
  type SetupCheckStatus,
} from '../lib/agents';

const PILL: Record<SetupCheckStatus, string> = {
  passed: 'status-succeeded',
  warning: 'status-paused',
  failed: 'status-failed',
  skipped: 'status-cancelled',
};

const ITEM_WORD: Record<SetupCheckStatus, string> = {
  passed: 'OK',
  warning: 'Limited',
  failed: 'Failed',
  skipped: 'Skipped',
};

export const SETUP_CHECK_COST_NOTE =
  'Sends one short prompt with the profile, using your plan, and takes up to three minutes.';

/** Render `code` spans inside hints. */
function rich(text: string): React.ReactNode {
  return text
    .split('`')
    .map((part, i) => (i % 2 === 1 ? <code key={i}>{part}</code> : part));
}

/** A checklist of check items: an agent profile's or an MCP server's. */
export function CheckList({
  label,
  items,
}: {
  label: string;
  items: {
    id: string;
    label: string;
    status: SetupCheckStatus;
    detail: string;
    hint?: string;
  }[];
}): React.JSX.Element {
  return (
    <ul className="setup-check" aria-label={label}>
      {items.map((item) => (
        <li key={item.id} className="setup-check-item">
          <span className={`status-pill ${PILL[item.status]}`}>
            {ITEM_WORD[item.status]}
          </span>
          <div>
            <strong>{item.label}</strong>
            <div className="field-hint">{item.detail}</div>
            {item.hint !== undefined && (
              <div className="field-hint setup-check-hint">{rich(item.hint)}</div>
            )}
          </div>
        </li>
      ))}
    </ul>
  );
}

/** The checklist of one profile's setup check. */
export function SetupCheckResult({
  report,
}: {
  report: SetupCheckReport;
}): React.JSX.Element {
  return (
    <CheckList label={`Setup check for ${report.profileName}`} items={report.items} />
  );
}

export type SetupCheckState =
  | { kind: 'running' }
  | { kind: 'done'; report: SetupCheckReport; time?: string; changed?: SetupChange }
  /** From an earlier start of Orchevia: only the outcome is kept. */
  | { kind: 'previous'; status: SetupCheckStatus; time: string; changed?: SetupChange }
  | { kind: 'error'; message: string };

/** Look for the CLIs of these profiles again, and show what was found. */
async function findTools(profiles: readonly AgentProfile[]): Promise<ToolStatus[]> {
  const known = useAppStore.getState().checkedExecutables;
  await useAppStore.getState().refreshTools();
  // A program outside the usual places is looked at by its path.
  const paths = new Map<string, { adapter: AgentProfile['adapter']; path: string }>(
    profiles.flatMap((p) => {
      const path = p.executable?.trim() ?? '';
      return path === '' || profileToolId(p) !== null
        ? []
        : [[`${p.adapter} ${path}`, { adapter: p.adapter, path }] as const];
    }),
  );
  const found = await Promise.all(
    [...paths.values()].map(({ adapter, path }) =>
      getBackend()
        .inspectAgentExecutable(adapter, path)
        .catch(() => null),
    ),
  );
  const checked = found.filter((tool) => tool !== null);
  // What was found for the other profiles stays.
  const others = known.filter(({ id, path }) => !paths.has(`${id} ${path ?? ''}`));
  useAppStore.setState({ checkedExecutables: [...checked, ...others].slice(0, 32) });
  return [...useAppStore.getState().tools, ...checked];
}

/** This session's checks and the last ones before it, by profile id. */
export function useSetupChecks(profiles: readonly AgentProfile[]): {
  checks: Map<string, SetupCheckState>;
  run: (profileIds: string[]) => Promise<void>;
  busy: boolean;
} {
  const tools = useAppStore((s) => s.tools);
  const checked = useAppStore((s) => s.checkedExecutables);
  const permissions = useAppStore((s) => s.agentPermissionDefault);
  const abilities = useAppStore((s) => s.agentAbilities);
  const { busy, session, last } = useSetupCheckStore();
  useEffect(() => {
    if (!useSetupCheckStore.getState().busy)
      useSetupCheckStore.setState({ last: readLastChecks() });
  }, []);
  const setups = useMemo(
    () =>
      new Map(
        profiles.map((profile) => [
          profile.id,
          currentSetup(profile, [...tools, ...checked], permissions, abilities),
        ]),
      ),
    [profiles, tools, checked, permissions, abilities],
  );
  const checks = new Map<string, SetupCheckState>();
  for (const [id, setup] of setups) {
    const now = session[id];
    const saved = last[id];
    // An error is about the settings it ran with; other results stay, marked.
    if (now && now.state.kind !== 'done') {
      if (now.state.kind === 'running' || now.profile === setup.profile)
        checks.set(id, now.state);
      continue;
    }
    if (saved === undefined) continue;
    const changed = setupChange(saved.setup, setup);
    const mark = { time: saved.time, ...(changed === null ? {} : { changed }) };
    checks.set(
      id,
      now?.state.kind === 'done'
        ? { ...now.state, ...mark }
        : { kind: 'previous', status: saved.status, ...mark },
    );
  }
  const run = (ids: string[]): Promise<void> =>
    runSetupChecks(
      ids.flatMap((id) => {
        const setup = setups.get(id);
        return setup === undefined ? [] : [{ id, setup }];
      }),
      [...setups.keys()],
      async () => {
        const wanted = profiles.filter((p) => ids.includes(p.id));
        const found = await findTools(wanted);
        return new Map(
          wanted.map((p) => [p.id, currentSetup(p, found, permissions, abilities)]),
        );
      },
    );
  return { checks, run, busy };
}

const CHANGED: Record<SetupChange, string> = {
  profile: 'the profile changed since',
  cli: 'its CLI changed since',
  account: 'the signed-in account changed since',
};

/** A compact line for one check: what it means, or that it is running. */
export function SetupCheckStatusLine({
  state,
}: {
  state: SetupCheckState;
}): React.JSX.Element {
  if (state.kind === 'running')
    return (
      <span className="field-hint" role="status">
        Checking…
      </span>
    );
  if (state.kind === 'error')
    return (
      <span className="status-pill status-failed" title={state.message}>
        Check failed
      </span>
    );
  const status = state.kind === 'done' ? state.report.status : state.status;
  return (
    <>
      {state.changed === undefined ? (
        <span className={`status-pill ${PILL[status]}`}>{setupCheckSummary(status)}</span>
      ) : (
        <span className="status-pill status-paused">Check again</span>
      )}
      {state.time !== undefined && (
        <span className="field-hint setup-check-time" title={formatTime(state.time)}>
          Checked {formatRelative(state.time)}
          {state.changed !== undefined && ` · ${CHANGED[state.changed]}`}
        </span>
      )}
    </>
  );
}

/**
 * Check every profile in turn: used by Settings → AI agents and the setup wizard.
 * Nothing runs until the button is pressed.
 */
export function SetupCheckPanel({
  profiles,
}: {
  profiles: AgentProfile[];
}): React.JSX.Element {
  const { checks, run, busy } = useSetupChecks(profiles);
  // Each profile's own row shows its last check; this list is the answer to
  // the button.
  const [asked, setAsked] = useState(false);
  if (profiles.length === 0)
    return (
      <p className="field-hint">
        Create a profile for an AI CLI on this page, then check it here.
      </p>
    );
  return (
    <div className="setup-check-panel">
      <p className="field-hint section-hint">
        Proves each profile is signed in and can read and edit files in a headless run, at
        its permission level. Each check sends one short prompt with that profile, using
        your plan, and takes up to three minutes.
      </p>
      <div className="section-actions">
        <button
          className="btn"
          disabled={busy}
          onClick={() => {
            setAsked(true);
            void run(profiles.map((p) => p.id));
          }}
        >
          {busy ? 'Checking…' : 'Check every profile'}
        </button>
      </div>
      <ul className="setup-check-profiles">
        {(asked ? profiles : []).map((profile) => {
          const state = checks.get(profile.id);
          if (state === undefined) return null;
          return (
            <li key={profile.id}>
              <details open={state.kind === 'done' && state.report.status !== 'passed'}>
                <summary>
                  <span>{profile.name}</span> <SetupCheckStatusLine state={state} />
                </summary>
                {state.kind === 'done' && <SetupCheckResult report={state.report} />}
                {state.kind === 'error' && <p className="field-hint">{state.message}</p>}
              </details>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
