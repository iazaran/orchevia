import { useEffect, useMemo, useRef, useState } from 'react';
import { getBackend } from '../lib/backend';
import {
  ADAPTERS,
  AGENT_INSTALL,
  AGENT_SETUP_GUIDE,
  AGENT_SIGN_IN,
  BUILTIN_ADAPTERS,
  CUSTOM_CLI_PRESETS,
  ROLE_LABELS,
  ROLE_PURPOSES,
  presetToolId,
  profileFromPreset,
  type AdapterKind,
  type WellKnownRole,
} from '../lib/agents';
import {
  MCP_PRESETS,
  matchMcpPreset,
  newMcpId,
  validateMcpServer,
  type McpServerConfig,
} from '../lib/integrations';
import {
  AI_SUBSCRIPTIONS,
  EMPTY_PROFILE,
  MAX_ROLES,
  PERSONAL_SETTING,
  WORK_APPS,
  WORK_ROLES,
  WORK_TOPICS,
  guessProfile,
  isWellKnownRole,
  notableTopics,
  parsePersonalProfile,
  profilesToCreate,
  recommendFor,
  roleTasks,
  serializePersonalProfile,
  type AiSubscription,
  type PersonalProfile,
  type WorkSignals,
} from '../lib/personal';
import { templateNeedsRepository, templateRoleSteps } from '../lib/templates';
import { DirPicker } from './DirPicker';
import { useAppStore } from '../store';
import { errorMessage } from '../lib/errors';
import { WHATS_NEW, WHATS_NEW_SETTING } from '../lib/whats-new';
import { AgentAbilitiesPanel } from './AgentAbilities';
import { AgentPermissionsSettings } from './AgentPermissions';
import { Modal } from './Modal';
import { Notice, useNoticeMessage } from './Notice';
import { SetupCheckPanel } from './SetupCheck';
import { confirmDialog } from './ConfirmDialog';
import { CopyButton } from './CopyButton';
import { McpEditor, McpServerCard, WorkspaceSection } from './EnvironmentView';
import { Icon } from './Icon';
import { Switch } from './Switch';

const STEPS = [
  'Welcome',
  'Your work',
  'Your AI',
  'Your setup',
  'Safety',
  'Apps',
  'Ready',
] as const;

type StepName = (typeof STEPS)[number];

/** Each step's question, the heading people read first. */
const STEP_TITLES: Record<StepName, string> = {
  Welcome: 'Make Orchevia yours',
  'Your work': 'What kind of work do you do?',
  'Your AI': 'Which AI do you already pay for?',
  'Your setup': 'Your AI helpers and workflows',
  Safety: 'How much may your AI do on its own?',
  Apps: 'Connect the apps you use',
  Ready: 'You’re ready',
};

type OnMessage = (text: string, variant?: 'info' | 'error') => void;

/** Render `code` spans inside help strings. */
function rich(text: string): React.ReactNode {
  const parts = text.split('`');
  return parts.map((part, i) =>
    i % 2 === 1 ? <code key={i}>{part}</code> : <span key={i}>{part}</span>,
  );
}

const IS_MAC = /mac/i.test(navigator.platform);

/** How to open a terminal on this computer, for people who never have. */
const OPEN_TERMINAL = IS_MAC
  ? 'Open Terminal: press ⌘ Space, type Terminal, press Return.'
  : 'Open a terminal: press Ctrl+Alt+T, or open Terminal from your apps.';

/** How to install the GitHub CLI on this computer's system. */
const GH_INSTALL_COMMAND = IS_MAC ? 'brew install gh' : 'sudo apt install gh';

function unique<T>(items: readonly T[]): T[] {
  return [...new Set(items)];
}

function toggled(items: readonly string[], id: string): string[] {
  return items.includes(id) ? items.filter((x) => x !== id) : [...items, id];
}

/** The CLI a subscription signs in to, as setup explains it. */
function subscriptionCli(sub: AiSubscription): {
  name: string;
  toolId: string;
  install: string;
  signIn: string;
} {
  if (sub.adapter !== undefined)
    return {
      name: ADAPTERS[sub.adapter].name,
      toolId: sub.adapter,
      install: AGENT_INSTALL[sub.adapter],
      signIn: AGENT_SIGN_IN[sub.adapter],
    };
  const preset = CUSTOM_CLI_PRESETS.find((p) => p.id === sub.preset);
  return {
    name: preset?.name ?? sub.label,
    toolId: preset === undefined ? '' : presetToolId(preset),
    install: preset?.install ?? '',
    signIn: preset?.notes ?? '',
  };
}

// ---------------------------------------------------------------- Your work

/** The history scan, kept by the wizard so it outlives a visit to its step. */
interface ScanState {
  scanning: boolean;
  signals: WorkSignals | null;
  error: string | null;
}

function WorkStep({
  profile,
  onChange,
  tasksTouched,
  scanState,
  onScan,
}: {
  profile: PersonalProfile;
  onChange: (next: PersonalProfile, touchedTasks?: boolean) => void;
  tasksTouched: boolean;
  scanState: ScanState;
  onScan: (options: { aiHistory: boolean; shellHistory: boolean }) => void;
}): React.JSX.Element {
  const [aiHistory, setAiHistory] = useState(true);
  const [shellHistory, setShellHistory] = useState(false);
  const { scanning, signals, error: scanError } = scanState;

  const withRoles = (roles: string[]): PersonalProfile => ({
    ...profile,
    roles,
    tasks: tasksTouched ? profile.tasks : unique(roles.flatMap(roleTasks)),
  });

  const topics = signals === null ? [] : notableTopics(signals);
  const found = signals?.sources.filter((s) => s.found && s.items > 0) ?? [];
  const atMax = profile.roles.length >= MAX_ROLES;

  return (
    <>
      <section className="wizard-scan" aria-labelledby="setup-scan-title">
        <div className="wizard-scan-head">
          <Icon name="sparkle" />
          <div>
            <h3 id="setup-scan-title">Let Orchevia suggest (optional)</h3>
            <p className="field-hint">
              It reads your past requests on this computer and counts their topics to
              suggest your answers. Nothing is sent anywhere, and only the answers you
              confirm are saved.
            </p>
          </div>
        </div>
        <div className="wizard-scan-options">
          <label className="check-row">
            <input
              type="checkbox"
              checked={aiHistory}
              onChange={(e) => {
                setAiHistory(e.target.checked);
              }}
            />
            My requests to Claude Code, Codex and Gemini CLI
          </label>
          <label className="check-row">
            <input
              type="checkbox"
              checked={shellHistory}
              onChange={(e) => {
                setShellHistory(e.target.checked);
              }}
            />
            My terminal history
          </label>
          <button
            className="btn"
            disabled={scanning || (!aiHistory && !shellHistory)}
            onClick={() => {
              onScan({ aiHistory, shellHistory });
            }}
          >
            {scanning ? 'Looking…' : 'Suggest from my history'}
          </button>
        </div>
        {scanError !== null && <p className="form-error">{scanError}</p>}
        {signals !== null && (
          <div className="wizard-scan-result" role="status">
            {found.length === 0 ? (
              <p className="field-hint">
                Nothing to go on yet: pick what fits you below.
              </p>
            ) : (
              <>
                <p className="field-hint">
                  Read{' '}
                  {found
                    .map((s) => `${s.items.toLocaleString()} from ${s.name}`)
                    .join(', ')}
                  .{' '}
                  {topics.length > 0
                    ? 'Mostly about:'
                    : 'Too little to tell: pick what fits you below.'}
                </p>
                {topics.length > 0 && (
                  <ul
                    className="topic-bars"
                    aria-label="What your history is mostly about"
                  >
                    {topics.map((t) => (
                      <li key={t.id}>
                        <span>{t.label}</span>
                        <span className="topic-bar" aria-hidden="true">
                          <span
                            style={{
                              width: `${String(Math.max(6, Math.round((t.share / (topics[0]?.share ?? 1)) * 100)))}%`,
                            }}
                          />
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </>
            )}
          </div>
        )}
      </section>

      <h3 className="wizard-section-title">
        I am a… <span className="field-hint">(up to {MAX_ROLES})</span>
      </h3>
      <div className="choice-grid" role="group" aria-label="Kinds of work">
        {WORK_ROLES.map((role) => {
          const on = profile.roles.includes(role.id);
          return (
            <button
              key={role.id}
              type="button"
              className="choice-card"
              aria-pressed={on}
              disabled={!on && atMax}
              onClick={() => {
                onChange(withRoles(toggled(profile.roles, role.id)));
              }}
            >
              <span className="choice-card-icon" aria-hidden="true">
                <Icon name={role.icon} />
              </span>
              <span className="choice-card-text">
                <strong>{role.label}</strong>
                <span>{role.blurb}</span>
              </span>
            </button>
          );
        })}
      </div>

      <h3 className="wizard-section-title">I want help with</h3>
      <div className="chip-toggles" role="group" aria-label="What you want help with">
        {WORK_TOPICS.map((topic) => (
          <button
            key={topic.id}
            type="button"
            className="chip-toggle"
            aria-pressed={profile.tasks.includes(topic.id)}
            onClick={() => {
              onChange({ ...profile, tasks: toggled(profile.tasks, topic.id) }, true);
            }}
          >
            {topic.label}
          </button>
        ))}
      </div>

      <h3 className="wizard-section-title">Apps I use</h3>
      <div className="chip-toggles" role="group" aria-label="Apps you use">
        {WORK_APPS.map((app) => (
          <button
            key={app.id}
            type="button"
            className="chip-toggle"
            aria-pressed={profile.apps.includes(app.id)}
            onClick={() => {
              onChange({ ...profile, apps: toggled(profile.apps, app.id) });
            }}
          >
            {app.label}
          </button>
        ))}
      </div>
    </>
  );
}

// ------------------------------------------------------------------ Your AI

function AiStep({
  chosen,
  onChange,
}: {
  chosen: string[];
  onChange: (next: string[]) => void;
}): React.JSX.Element {
  const tools = useAppStore((s) => s.tools);
  const refreshAll = useAppStore((s) => s.refreshAll);
  const [checking, setChecking] = useState(false);
  const [explain, setExplain] = useState(false);
  const installed = (toolId: string): boolean =>
    tools.some((t) => t.id === toolId && t.installed);

  const recheck = (): void => {
    setChecking(true);
    void refreshAll().finally(() => {
      setChecking(false);
    });
  };

  return (
    <>
      <div className="wizard-explain">
        <p>
          Orchevia works with the AI you already have. Each AI has a small app for the
          terminal, called a <strong>CLI</strong>: it comes with your plan and signs in
          with the same account. Orchevia hands it work and shows you the results here.
        </p>
        <button
          type="button"
          className="btn btn-ghost btn-inline"
          aria-expanded={explain}
          onClick={() => {
            setExplain((v) => !v);
          }}
        >
          {explain ? 'Less' : 'What does that mean for me?'}
        </button>
        {explain && (
          <ul className="wizard-points">
            <li>
              <strong>You set it up once.</strong> Paste one line in a terminal, sign in,
              and you never need to open the terminal again.
            </li>
            <li>
              <strong>No API keys, no extra bill.</strong> Work counts against your plan,
              like using the AI’s own app.
            </li>
            <li>
              <strong>It stays on your computer.</strong> The CLI talks to your AI;
              Orchevia keeps your workflows, runs and memory locally.
            </li>
          </ul>
        )}
      </div>

      <div
        className="choice-grid choice-grid-compact"
        role="group"
        aria-label="AI you pay for"
      >
        {AI_SUBSCRIPTIONS.map((sub) => {
          const cli = subscriptionCli(sub);
          const ready = installed(cli.toolId);
          return (
            <button
              key={sub.id}
              type="button"
              className="choice-card"
              aria-pressed={chosen.includes(sub.id)}
              onClick={() => {
                onChange(toggled(chosen, sub.id));
              }}
            >
              <span className="choice-card-text">
                <strong>{sub.label}</strong>
                <span>{sub.plans}</span>
              </span>
              {ready && <span className="status-pill status-succeeded">Ready</span>}
            </button>
          );
        })}
      </div>

      {chosen.length === 0 && (
        <p className="field-hint">
          Pick the AI you pay for. None yet? Claude (Pro) and ChatGPT (Plus) work best
          with Orchevia and include their CLI. You can also skip this and add one later in
          Settings → AI agents, where {String(CUSTOM_CLI_PRESETS.length)} more CLIs are
          ready to use.
        </p>
      )}

      <div className="wizard-cli-list">
        {AI_SUBSCRIPTIONS.filter((sub) => chosen.includes(sub.id)).map((sub) => {
          const cli = subscriptionCli(sub);
          const ready = installed(cli.toolId);
          const needsNode = cli.install.startsWith('npm ');
          return (
            <section
              key={sub.id}
              className="tool-card wizard-card"
              aria-labelledby={`setup-cli-${sub.id}`}
            >
              <div className="wizard-card-head">
                <h3 id={`setup-cli-${sub.id}`}>
                  {sub.label}: {cli.name}
                </h3>
                <span
                  className={`status-pill ${ready ? 'status-succeeded' : 'status-paused'}`}
                >
                  {ready ? 'Installed' : 'Not installed yet'}
                </span>
              </div>
              {ready ? (
                <p className="field-hint">
                  Found on this computer. If you have never used it, sign in once:{' '}
                  {rich(cli.signIn)}
                </p>
              ) : (
                <ol className="wizard-steps wizard-steps-big">
                  <li>{OPEN_TERMINAL}</li>
                  <li>
                    Paste this line and press Return:
                    <div className="wizard-command">
                      <code>{cli.install}</code>
                      <CopyButton
                        className="btn btn-ghost btn-inline"
                        text={cli.install}
                      />
                    </div>
                    {needsNode && (
                      <span className="field-hint">
                        Needs Node.js: if the terminal says “npm: command not found”,
                        install the LTS version from nodejs.org first.
                      </span>
                    )}
                  </li>
                  <li>Sign in: {rich(cli.signIn)}</li>
                  <li>Come back here and choose Check again.</li>
                </ol>
              )}
            </section>
          );
        })}
      </div>

      <div className="wizard-row">
        <button className="btn" disabled={checking} onClick={recheck}>
          {checking ? 'Checking…' : 'Check again'}
        </button>
        <button
          className="btn btn-ghost"
          onClick={() => {
            void getBackend()
              .openExternalUrl(AGENT_SETUP_GUIDE)
              .catch(() => undefined);
          }}
        >
          Step-by-step guide
        </button>
      </div>
    </>
  );
}

// --------------------------------------------------------------- Your setup

export interface SetupResult {
  profiles: string[];
  workflows: { id: string; name: string }[];
  problems: string[];
}

/**
 * What the Your setup step tells the wizard, so Next can offer to set up
 * before moving on: how many helpers and workflows are still to add, and the
 * setup itself (resolves false when it failed and said why).
 */
export interface SetupStepApi {
  newHelpers: number;
  picked: number;
  run: () => Promise<boolean>;
}

function SetupStep({
  profile,
  subscriptions,
  templatesPicked,
  onTemplates,
  ideasPicked,
  onIdeas,
  result,
  onResult,
  busy,
  onBusy,
  repoDir,
  onRepoDir,
  onEditWork,
  onMessage,
  apiRef,
}: {
  profile: PersonalProfile;
  subscriptions: string[];
  templatesPicked: string[];
  onTemplates: (ids: string[]) => void;
  ideasPicked: string[];
  onIdeas: (ideas: string[]) => void;
  result: SetupResult | null;
  onResult: (result: SetupResult) => void;
  /** Set up is running; kept by the wizard across visits to this step. */
  busy: boolean;
  onBusy: (busy: boolean) => void;
  /** The project folder for code workflows, kept by the wizard too. */
  repoDir: string;
  onRepoDir: (dir: string) => void;
  onEditWork: () => void;
  onMessage: OnMessage;
  /** Filled in on every render for the wizard's Next button. */
  apiRef?: React.RefObject<SetupStepApi | null>;
}): React.JSX.Element {
  const profiles = useAppStore((s) => s.profiles);
  const tools = useAppStore((s) => s.tools);
  const builtinTemplates = useAppStore((s) => s.builtinTemplates);
  const refreshAll = useAppStore((s) => s.refreshAll);
  const refreshWorkflows = useAppStore((s) => s.refreshWorkflows);

  const recs = useMemo(() => recommendFor(profile), [profile]);
  const offered = recs.templates
    .map((id) => builtinTemplates.find((t) => t.id === id))
    .filter((t): t is NonNullable<typeof t> => t !== undefined);
  const picked = offered.filter((t) => templatesPicked.includes(t.id));

  const installed = (toolId: string): boolean =>
    tools.some((t) => t.id === toolId && t.installed);
  const subs = AI_SUBSCRIPTIONS.filter((s) => subscriptions.includes(s.id));
  // Of the More-CLIs AIs chosen (Copilot, Cursor…), one found here first.
  const chosenPresets = subs.flatMap((s) => {
    const found = CUSTOM_CLI_PRESETS.find((p) => p.id === s.preset);
    return found === undefined ? [] : [found];
  });
  const preset =
    chosenPresets.find((p) => installed(presetToolId(p))) ?? chosenPresets[0];
  // CLIs the person pays for and has here first; when none of those is here
  // (a chosen More-CLIs one such as Copilot counts), other built-in CLIs
  // found here that no subscription covers (OpenCode, Gemini CLI); then the
  // ones they pay for but have not installed yet.
  const covered = new Set(AI_SUBSCRIPTIONS.map((s) => s.adapter));
  const chosenHere = subs.flatMap((s) =>
    s.adapter !== undefined && installed(s.adapter) ? [s.adapter] : [],
  );
  const presetHere = preset !== undefined && installed(presetToolId(preset));
  const adapters = unique<AdapterKind>([
    ...chosenHere,
    ...(chosenHere.length > 0 || presetHere
      ? []
      : BUILTIN_ADAPTERS.filter((a) => !covered.has(a) && installed(a))),
    ...subs.flatMap((s) => (s.adapter !== undefined ? [s.adapter] : [])),
  ]);
  // Profiles go on CLIs found here, so the workflows added now can run; a CLI
  // that is only paid for counts when none is installed yet (Claude Code when
  // nothing is chosen at all).
  const ready = adapters.filter((a) => installed(a));
  const profileAdapters: AdapterKind[] =
    ready.length > 0
      ? ready
      : presetHere
        ? []
        : adapters.length > 0
          ? adapters
          : preset !== undefined
            ? []
            : ['claude'];
  const roles = unique<WellKnownRole>([
    ...recs.profileRoles,
    ...picked.flatMap((t) =>
      templateRoleSteps(t)
        .map((r) => r.role)
        .filter(isWellKnownRole),
    ),
  ]);
  const runsOn =
    profileAdapters.length > 0
      ? profileAdapters.map((a) => ADAPTERS[a].name).join(', ')
      : (preset?.name ?? 'the AI CLIs found later');

  const kinds = profile.roles
    .map((id) => WORK_ROLES.find((r) => r.id === id)?.label)
    .filter((l): l is string => l !== undefined);

  const needsRepo = picked.some(templateNeedsRepository);
  // Helpers still to create: the chips marked new below.
  const newHelpers = roles.filter((role) => !profiles.some((p) => p.role === role));
  const nothingPicked = picked.length === 0 && ideasPicked.length === 0;
  const runSetUp = async (): Promise<boolean> => {
    if (busy) return true;
    onBusy(true);
    const backend = getBackend();
    try {
      const made = profilesToCreate(
        profiles,
        profileAdapters,
        roles,
        profileAdapters.length === 0 && preset !== undefined
          ? profileFromPreset(preset, tools)
          : undefined,
      );
      for (const item of made) await backend.saveAgentProfile(item);
      await refreshAll();
      const roleMap = await backend.roleMapDefault();
      const workflows: SetupResult['workflows'] = [];
      const problems: string[] = [];
      // Pressing again (or after an error) never adds a second copy.
      const existing = await backend.listWorkflows();
      const have = new Set(existing.map((w) => w.name));
      // A template that works on a repository gets the folder the person
      // chose here; without one it lists it as a setup item.
      const repo = repoDir.trim();
      const addedHere = new Set(result?.workflows.map((w) => w.id) ?? []);
      let foldersSet = 0;
      for (const template of picked) {
        if (have.has(template.name)) {
          // Set up again after choosing the folder: give it to the code
          // workflows this setup added without one.
          const stored = existing.find((w) => w.name === template.name);
          if (
            repo !== '' &&
            stored !== undefined &&
            addedHere.has(stored.id) &&
            templateNeedsRepository(template) &&
            (stored.definition.defaults?.repoDir ?? '').trim() === ''
          ) {
            try {
              await backend.saveWorkflow({
                ...stored.definition,
                defaults: { ...stored.definition.defaults, repoDir: repo },
              });
              foldersSet += 1;
            } catch (err) {
              problems.push(`${template.name}: ${errorMessage(err)}`);
            }
          }
          continue;
        }
        try {
          const preview = await backend.instantiateTemplate(template.id, true, roleMap);
          const wf =
            repo !== '' && templateNeedsRepository(template)
              ? {
                  ...preview.workflow,
                  defaults: { ...preview.workflow.defaults, repoDir: repo },
                }
              : preview.workflow;
          const stored = await backend.saveWorkflow(wf);
          workflows.push({ id: stored.id, name: stored.name });
        } catch (err) {
          problems.push(`${template.name}: ${errorMessage(err)}`);
        }
      }
      await backend.setSetting(
        PERSONAL_SETTING,
        serializePersonalProfile({ ...profile, ideas: ideasPicked }),
      );
      await refreshWorkflows();
      onResult({ profiles: made.map((p) => p.name), workflows, problems });
      // Keep the ticks on what was set up, not on the next suggestions.
      onTemplates(picked.map((t) => t.id));
      const parts = [
        made.length > 0 ? `${String(made.length)} AI helpers` : null,
        workflows.length > 0 ? `${String(workflows.length)} workflows` : null,
        foldersSet > 0
          ? `the project folder to ${String(foldersSet)} code workflow${foldersSet === 1 ? '' : 's'}`
          : null,
      ].filter((p): p is string => p !== null);
      onMessage(
        parts.length > 0
          ? `Added ${parts.join(' and ')}.${problems.length > 0 ? ` Not added: ${problems.join('; ')}` : ''}`
          : 'Everything here was already set up.',
        problems.length > 0 ? 'error' : 'info',
      );
      // Something was left out: stay, so the message about it is read.
      return problems.length === 0;
    } catch (err) {
      onMessage(errorMessage(err), 'error');
      // What did save is listed now, so trying again adds only the rest.
      await refreshAll().catch(() => undefined);
      return false;
    } finally {
      onBusy(false);
    }
  };
  const setUp = (): void => {
    void runSetUp();
  };
  useEffect(() => {
    if (apiRef === undefined) return;
    apiRef.current = {
      newHelpers: newHelpers.length,
      picked: picked.length,
      run: runSetUp,
    };
  });

  return (
    <>
      <p className="wizard-lead">
        {kinds.length > 0 ? (
          <>
            Picked for <strong>{kinds.join(', ')}</strong>.{' '}
          </>
        ) : (
          <>A general setup: tell Orchevia about your work for a closer fit. </>
        )}
        <button type="button" className="btn btn-ghost btn-inline" onClick={onEditWork}>
          Change
        </button>
      </p>

      <section className="wizard-block" aria-labelledby="setup-helpers-title">
        <h3 id="setup-helpers-title">AI helpers</h3>
        <p className="field-hint">
          Each helper is your AI with a job. They run on {runsOn}; change any of them
          later in Settings → AI agents.
        </p>
        <ul className="helper-chips">
          {roles.map((role) => {
            const have = profiles.some((p) => p.role === role);
            return (
              <li
                key={role}
                className={have ? 'is-have' : undefined}
                title={ROLE_PURPOSES[role]}
              >
                <Icon name={have ? 'check' : 'plus'} size={14} />
                {ROLE_LABELS[role]}
                <span className="sr-only">{have ? ' (already set up)' : ' (new)'}</span>
              </li>
            );
          })}
        </ul>
      </section>

      {offered.length > 0 && (
        <section className="wizard-block" aria-labelledby="setup-ready-title">
          <h3 id="setup-ready-title">Ready-made workflows</h3>
          <p className="field-hint">Added now, ready to run. No AI time to set up.</p>
          <div className="pick-list">
            {offered.map((template) => (
              <label key={template.id} className="pick-row">
                <input
                  type="checkbox"
                  checked={templatesPicked.includes(template.id)}
                  onChange={() => {
                    onTemplates(toggled(templatesPicked, template.id));
                  }}
                />
                <span>
                  <strong>{template.name}</strong>
                  <span className="field-hint">
                    {template.description}
                    {templateNeedsRepository(template) &&
                      repoDir.trim() === '' &&
                      ' Needs your project folder.'}
                  </span>
                </span>
              </label>
            ))}
          </div>
          {needsRepo && (
            <div className="wizard-repo">
              <DirPicker
                id="setup-repo-dir"
                label="Project folder for the code workflows (optional)"
                value={repoDir}
                placeholder="/path/to/your/project"
                onChange={onRepoDir}
              />
              <p className="field-hint">
                The Git folder they work on. Leave it empty to choose it in the workflow
                before its first run.
              </p>
            </div>
          )}
        </section>
      )}

      {recs.ideas.length > 0 && (
        <section className="wizard-block" aria-labelledby="setup-ideas-title">
          <h3 id="setup-ideas-title">Made for you by your AI</h3>
          <p className="field-hint">
            Your AI builds each one in about five minutes. They wait on Home under For
            you; build them when you like.
          </p>
          <div className="pick-list">
            {recs.ideas.map((idea) => (
              <label key={idea} className="pick-row">
                <input
                  type="checkbox"
                  checked={ideasPicked.includes(idea)}
                  onChange={() => {
                    onIdeas(toggled(ideasPicked, idea));
                  }}
                />
                <span>{idea}</span>
              </label>
            ))}
          </div>
        </section>
      )}

      {nothingPicked && newHelpers.length > 0 && result === null && (
        <div className="wizard-recommend" role="note">
          <span className="wizard-recommend-icon" aria-hidden="true">
            <Icon name="sparkle" size={18} />
          </span>
          <span>
            <strong>Recommended: create your AI helpers now.</strong> You picked no
            workflow yet, and that is fine. With your helpers ready, anything you add
            later, from Templates, a file or a draft, runs straight away.
          </span>
        </div>
      )}

      <div className="wizard-row">
        <button className="btn btn-primary" disabled={busy} onClick={setUp}>
          {busy
            ? 'Setting up…'
            : result !== null
              ? 'Set up again'
              : nothingPicked
                ? 'Create my AI helpers'
                : 'Set it up'}
        </button>
        {result !== null && (
          <span className="field-hint" role="status">
            ✓ {String(result.workflows.length)} workflows and{' '}
            {String(result.profiles.length)} helpers added
          </span>
        )}
      </div>
    </>
  );
}

// ------------------------------------------------------------------- Safety

function SafetyStep({ onMessage }: { onMessage: OnMessage }): React.JSX.Element {
  const [desktop, setDesktop] = useState<boolean | null>(null);
  const [more, setMore] = useState(false);
  useEffect(() => {
    let alive = true;
    getBackend()
      .getSetting('notifications.os')
      .then((value) => {
        if (alive) setDesktop(value === '1');
      })
      .catch(() => {
        if (alive) setDesktop(false);
      });
    return () => {
      alive = false;
    };
  }, []);
  const setOs = (on: boolean): void => {
    setDesktop(on);
    void getBackend()
      .setSetting('notifications.os', on ? '1' : '0')
      .catch((err: unknown) => {
        setDesktop(!on);
        onMessage(errorMessage(err), 'error');
      });
  };
  return (
    <>
      <p className="field-hint">
        Workflows run while you do other things, so your AI cannot stop to ask for
        permission: what it may not do, it skips, and the step fails. Approval steps still
        wait for you, and nothing runs until you press ▶ Run.
      </p>
      <AgentPermissionsSettings idPrefix="setup-permissions" />
      <section className="tool-card wizard-card" aria-labelledby="setup-alerts-title">
        <div className="wizard-card-head">
          <h3 id="setup-alerts-title">Alerts</h3>
          <Switch
            checked={desktop === true}
            onChange={setOs}
            label="Also send system desktop notifications"
            onText="Desktop notifications on"
            offText="Desktop notifications off"
            disabled={desktop === null}
          />
        </div>
        <p className="field-hint">
          Approvals, failures and important findings always land in the Inbox. Turn this
          on to see them on your desktop too.
        </p>
      </section>
      <WorkspaceSection idPrefix="setup" />
      <button
        type="button"
        className="btn btn-ghost"
        aria-expanded={more}
        onClick={() => {
          setMore((v) => !v);
        }}
      >
        <Icon name="settings" size={15} /> {more ? 'Hide' : 'Show'} what your AI brings
        along (browser, connectors)
      </button>
      {more && <AgentAbilitiesPanel />}
    </>
  );
}

// --------------------------------------------------------------------- Apps

function ConnectStep({
  apps,
  tools,
  showGitHub,
  onMessage,
}: {
  apps: string[];
  /** Free setups for the person's kind of work (`Recommendations.tools`). */
  tools: string[];
  showGitHub: boolean;
  onMessage: OnMessage;
}): React.JSX.Element {
  const githubState = useAppStore((s) => s.githubState);
  const mcpServers = useAppStore((s) => s.mcpServers);
  const refreshIntegrations = useAppStore((s) => s.refreshIntegrations);
  const [editing, setEditing] = useState<McpServerConfig | null>(null);
  const [checking, setChecking] = useState(false);

  const recheck = (): void => {
    setChecking(true);
    void refreshIntegrations().finally(() => {
      setChecking(false);
    });
  };
  const save = (server: McpServerConfig): void => {
    const errors = validateMcpServer(server);
    if (errors.length > 0) {
      onMessage(errors[0] ?? 'Invalid server.', 'error');
      return;
    }
    void getBackend()
      .saveMcpServer(server)
      .then(() => refreshIntegrations())
      .then(() => {
        setEditing(null);
        onMessage(
          `Saved '${server.name}'. Choose Check server to start it and list its tools.`,
        );
      })
      .catch((err: unknown) => {
        onMessage(errorMessage(err), 'error');
      });
  };
  const remove = (id: string, name: string): void => {
    void confirmDialog({
      title: `Remove the app '${name}'?`,
      message: "Workflows that use it won't run until you add it back.",
      confirmLabel: 'Remove',
      danger: true,
    }).then((ok) => {
      if (!ok) return;
      return getBackend()
        .deleteMcpServer(id)
        .then(() => refreshIntegrations())
        .catch((err: unknown) => {
          onMessage(errorMessage(err), 'error');
        });
    });
  };

  const inUse = new Set(
    mcpServers
      .map((s) => matchMcpPreset(s)?.id)
      .filter((id): id is string => id !== undefined),
  );
  // The apps they use, then free tools for their kind of work.
  const suggested = [
    ...WORK_APPS.filter((app) => apps.includes(app.id)).map((app) => ({
      key: app.id,
      label: app.label,
      preset: MCP_PRESETS.find((p) => p.id === app.mcp),
    })),
    ...tools
      .filter((id) => !WORK_APPS.some((app) => apps.includes(app.id) && app.mcp === id))
      .map((id) => {
        const preset = MCP_PRESETS.find((p) => p.id === id);
        return {
          key: id,
          label: preset === undefined ? id : `${preset.name} (free, no account)`,
          preset,
        };
      }),
  ].filter(
    (
      entry,
    ): entry is { key: string; label: string; preset: (typeof MCP_PRESETS)[number] } =>
      entry.preset !== undefined,
  );

  const github =
    githubState === null
      ? { tone: 'status-paused', label: 'Checking', text: 'Looking for the GitHub CLI…' }
      : !githubState.installed
        ? {
            tone: 'status-cancelled',
            label: 'Not found',
            text: 'Install the GitHub CLI to use GitHub steps (pull requests, checks, comments).',
          }
        : !githubState.authenticated
          ? {
              tone: 'status-paused',
              label: 'Not signed in',
              text: 'Installed. Sign in once in a terminal, then check again.',
            }
          : {
              tone: 'status-succeeded',
              label: 'Signed in',
              text: `GitHub steps run as ${githubState.user ?? 'your account'}.`,
            };
  const githubCommand =
    githubState?.installed === true ? 'gh auth login' : GH_INSTALL_COMMAND;

  return (
    <div className="wizard-connect">
      <p className="field-hint">
        Connected apps let your workflows read and act in them: your mail, docs, tickets
        or designs. Orchevia fills in the setup and shows how to sign in; your sign-ins
        stay with you. Connectors you already use in Claude or Codex need nothing here.
      </p>
      {editing === null && suggested.length > 0 && (
        <div className="app-connect-list" role="group" aria-label="Your apps">
          {suggested.map(({ key, label, preset }) => {
            const done = inUse.has(preset.id);
            return (
              <div key={key} className="app-connect">
                <span>
                  <strong>{label}</strong>
                  <span className="field-hint">{preset.summary}</span>
                </span>
                {done ? (
                  <span className="status-pill status-succeeded">Connected</span>
                ) : (
                  <button
                    className="btn"
                    onClick={() => {
                      setEditing({
                        id: newMcpId(),
                        name: preset.name,
                        command: preset.command,
                        args: [...preset.args],
                        enabled: true,
                      });
                    }}
                  >
                    Connect {preset.name}
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}

      <section className="wizard-mcp" aria-labelledby="setup-mcp-title">
        <div className="wizard-card-head">
          <h3 id="setup-mcp-title">Connected apps ({mcpServers.length})</h3>
          {editing === null && (
            <button
              className="btn btn-primary"
              onClick={() => {
                setEditing({
                  id: newMcpId(),
                  name: '',
                  command: '',
                  args: [],
                  enabled: true,
                });
              }}
            >
              + Connect an app
            </button>
          )}
        </div>
        {editing !== null ? (
          <div className="wizard-mcp-editor">
            <McpEditor
              idPrefix="setup-mcp"
              initial={editing}
              servers={mcpServers}
              onCancel={() => {
                setEditing(null);
              }}
              onSave={save}
            />
          </div>
        ) : mcpServers.length === 0 ? (
          <div className="empty-inline">
            None yet. {String(MCP_PRESETS.length)} ready-made setups wait under Connect an
            app, here or later in Settings → Apps (MCP).
          </div>
        ) : (
          <div className="tool-grid">
            {mcpServers.map((server) => (
              <McpServerCard
                key={[server.id, server.command, ...server.args].join('\n')}
                server={server}
                onEdit={(next) => {
                  setEditing({ ...next, args: [...next.args] });
                }}
                onDelete={() => {
                  remove(server.id, server.name);
                }}
              />
            ))}
          </div>
        )}
      </section>

      {showGitHub && (
        <section className="tool-card wizard-card" aria-labelledby="setup-github-title">
          <div className="wizard-card-head">
            <h3 id="setup-github-title">GitHub</h3>
            <span className={`status-pill ${github.tone}`}>{github.label}</span>
          </div>
          <p className="field-hint">{github.text}</p>
          {githubState !== null && !githubState.authenticated && (
            <div className="wizard-command">
              <code>{githubCommand}</code>
              <CopyButton className="btn btn-ghost btn-inline" text={githubCommand} />
            </div>
          )}
          <button className="btn" disabled={checking} onClick={recheck}>
            {checking ? 'Checking…' : 'Check again'}
          </button>
        </section>
      )}
    </div>
  );
}

// -------------------------------------------------------------------- Ready

function ReadyStep({
  result,
  ideas,
  onDone,
  onMessage,
}: {
  result: SetupResult | null;
  ideas: string[];
  onDone: () => Promise<boolean>;
  onMessage: OnMessage;
}): React.JSX.Element {
  const profiles = useAppStore((s) => s.profiles);
  const setView = useAppStore((s) => s.setView);
  const setPendingIntent = useAppStore((s) => s.setPendingIntent);
  const refreshWorkflows = useAppStore((s) => s.refreshWorkflows);
  const selectWorkflow = useAppStore((s) => s.selectWorkflow);
  const [goal, setGoal] = useState('');
  const [busy, setBusy] = useState(false);
  const [check, setCheck] = useState(false);
  const canDraft = profiles.length > 0;

  const open = (id: string): void => {
    void onDone().then((done) => {
      if (!done) return;
      selectWorkflow(id);
      setView('workflows');
    });
  };
  const tryFirstWorkflow = (): void => {
    setBusy(true);
    void (async () => {
      try {
        const preview = await getBackend().instantiateTemplate('first-workflow', true);
        const stored = await getBackend().saveWorkflow(preview.workflow);
        await refreshWorkflows();
        if (!(await onDone())) return;
        selectWorkflow(stored.id);
        setView('workflows');
      } catch (err) {
        onMessage(errorMessage(err), 'error');
      } finally {
        setBusy(false);
      }
    })();
  };
  const draft = (text: string): void => {
    const trimmed = text.trim();
    if (trimmed === '') return;
    void onDone().then((done) => {
      if (!done) return;
      setPendingIntent({ kind: 'generate', goal: trimmed });
      setView('workflows');
    });
  };

  return (
    <>
      <p className="wizard-lead">
        Workflows run only when you press ▶ Run, approvals wait for you, and schedules
        stay off until you turn them on. Reopen this setup anytime from Settings.
      </p>
      {result !== null && result.workflows.length > 0 && (
        <section className="wizard-block" aria-labelledby="setup-yours-title">
          <h3 id="setup-yours-title">Your workflows</h3>
          <ul className="ready-list">
            {result.workflows.map((wf) => (
              <li key={wf.id}>
                <span>{wf.name}</span>
                <button
                  className="btn btn-inline"
                  aria-label={`Open ${wf.name}`}
                  onClick={() => {
                    open(wf.id);
                  }}
                >
                  Open
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
      {ideas.length > 0 && canDraft && (
        <section className="wizard-block" aria-labelledby="setup-build-title">
          <h3 id="setup-build-title">Build one with your AI now</h3>
          <ul className="ready-list">
            {ideas.map((idea) => (
              <li key={idea}>
                <span>{idea}</span>
                <button
                  className="btn btn-inline"
                  aria-label={`Build: ${idea}`}
                  onClick={() => {
                    draft(idea);
                  }}
                >
                  Build
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
      <div className="wizard-start-grid">
        <section className="tool-card wizard-card" aria-labelledby="setup-goal-title">
          <h3 id="setup-goal-title">Describe something else</h3>
          <label className="sr-only" htmlFor="setup-goal">
            What you want done
          </label>
          <textarea
            id="setup-goal"
            className="input"
            rows={3}
            value={goal}
            placeholder="e.g. Every Friday, sum up this week’s sales from my sheet and draft a short update"
            onChange={(e) => {
              setGoal(e.target.value);
            }}
          />
          <button
            className="btn"
            disabled={!canDraft || goal.trim() === ''}
            title={canDraft ? undefined : 'Set up your AI first (Your setup step).'}
            onClick={() => {
              draft(goal);
            }}
          >
            Draft a workflow
          </button>
        </section>
        <section className="tool-card wizard-card" aria-labelledby="setup-first-title">
          <h3 id="setup-first-title">Try the First Workflow</h3>
          <p className="field-hint">
            A local command and an approval: no AI or sign-in needed. It opens ready for ▶
            Run.
          </p>
          <button className="btn" disabled={busy} onClick={tryFirstWorkflow}>
            Create and open it
          </button>
        </section>
      </div>
      {profiles.length > 0 && (
        <>
          <button
            type="button"
            className="btn btn-ghost"
            aria-expanded={check}
            onClick={() => {
              setCheck((v) => !v);
            }}
          >
            {check ? 'Hide' : 'Check'} that your AI answers (optional)
          </button>
          {check && <SetupCheckPanel profiles={profiles} />}
        </>
      )}
    </>
  );
}

// ------------------------------------------------------------------- Wizard

export function OnboardingWizard({
  onClose,
}: {
  onClose: () => void;
}): React.JSX.Element {
  const tools = useAppStore((s) => s.tools);
  const workflows = useAppStore((s) => s.workflows);
  const builtinTemplates = useAppStore((s) => s.builtinTemplates);
  const githubState = useAppStore((s) => s.githubState);
  const [step, setStep] = useState(0);
  const [message, setMessage, messageVariant, messageEvent] = useNoticeMessage();
  const [profile, setProfile] = useState<PersonalProfile>(EMPTY_PROFILE);
  const [tasksTouched, setTasksTouched] = useState(false);
  const [pickedSubs, setPickedSubs] = useState<string[] | null>(null);
  const [pickedTemplates, setPickedTemplates] = useState<string[] | null>(null);
  const [pickedIdeas, setPickedIdeas] = useState<string[] | null>(null);
  const [result, setResult] = useState<SetupResult | null>(null);
  // Kept here, not in the steps, so leaving a step and coming back neither
  // starts a second setup nor lets an old scan overwrite newer answers.
  const [settingUp, setSettingUp] = useState(false);
  const [repoDir, setRepoDir] = useState('');
  const [scanState, setScanState] = useState<ScanState>({
    scanning: false,
    signals: null,
    error: null,
  });
  const edited = useRef(false);
  const setupApi = useRef<SetupStepApi | null>(null);
  const latest = useRef({ profile, tasksTouched });
  useEffect(() => {
    latest.current = { profile, tasksTouched };
  });
  // A step change from a button inside the step (Next, Back, Change) removes
  // that button: move focus to the new step's title instead of the page.
  const titleRef = useRef<HTMLHeadingElement>(null);
  const stepMoved = useRef(false);
  useEffect(() => {
    if (!stepMoved.current) return;
    stepMoved.current = false;
    const active = document.activeElement;
    if (active === null || active === document.body) titleRef.current?.focus();
  }, [step]);

  // Reopened setup starts from what the person said last time.
  useEffect(() => {
    let alive = true;
    void getBackend()
      .getSetting(PERSONAL_SETTING)
      .then((raw) => {
        const saved = parsePersonalProfile(raw);
        if (!alive || saved === null || edited.current) return;
        setTasksTouched(saved.tasks.length > 0);
        setProfile(saved);
        if (saved.ideas.length > 0) setPickedIdeas(saved.ideas);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);

  const installed = (toolId: string): boolean =>
    tools.some((t) => t.id === toolId && t.installed);
  const subscriptions =
    pickedSubs ??
    AI_SUBSCRIPTIONS.filter((s) => installed(subscriptionCli(s).toolId)).map((s) => s.id);
  const recs = useMemo(() => recommendFor(profile), [profile]);
  const names = new Set(workflows.map((w) => w.name));
  const templates =
    pickedTemplates ??
    recs.templates
      .filter((id) => {
        const template = builtinTemplates.find((t) => t.id === id);
        return template !== undefined && !names.has(template.name);
      })
      .slice(0, 4);
  const ideas = pickedIdeas ?? recs.ideas;

  const changeProfile = (
    next: PersonalProfile,
    touchedTasks = false,
    keepPicks = false,
  ): void => {
    // Compared with the latest answers, since a scan calls this late.
    const before = latest.current.profile;
    edited.current = true;
    if (touchedTasks) setTasksTouched(true);
    latest.current = {
      profile: next,
      tasksTouched: touchedTasks || latest.current.tasksTouched,
    };
    setProfile(next);
    // New kinds of work bring their own suggestions, unless the change came
    // from a scan that ended after the person had picked.
    if (
      !keepPicks &&
      (next.roles.join() !== before.roles.join() ||
        next.tasks.join() !== before.tasks.join())
    ) {
      setPickedTemplates(null);
      setPickedIdeas(null);
    }
  };

  // The scan can take a while: its guess fills in only what is still empty
  // when it ends, never what the person chose meanwhile, on any step.
  const scan = (options: { aiHistory: boolean; shellHistory: boolean }): void => {
    setScanState((state) => ({ ...state, scanning: true, error: null }));
    void getBackend()
      .scanWorkSignals(options)
      .then((found) => {
        setScanState({ scanning: false, signals: found, error: null });
        const guess = guessProfile(found);
        if (guess.roles.length === 0 && guess.tasks.length === 0) return;
        const now = latest.current;
        const roles = now.profile.roles.length > 0 ? now.profile.roles : guess.roles;
        changeProfile(
          {
            ...now.profile,
            roles,
            tasks: now.tasksTouched
              ? now.profile.tasks
              : unique([...guess.tasks, ...roles.flatMap(roleTasks)]),
          },
          false,
          true,
        );
      })
      .catch((err: unknown) => {
        setScanState((state) => ({
          ...state,
          scanning: false,
          error: errorMessage(err),
        }));
      });
  };

  /** Save the choices and close; false (with a message) when saving failed. */
  const complete = async (): Promise<boolean> => {
    try {
      // Saved even when emptied, so clearing every answer clears the profile.
      await getBackend().setSetting(
        PERSONAL_SETTING,
        serializePersonalProfile({ ...profile, ideas }),
      );
      const backend = getBackend();
      // First setup: everything is new, so there is no "What's new" to show.
      if ((await backend.getSetting('onboarding.completed')) !== '1')
        await backend.setSetting(WHATS_NEW_SETTING, WHATS_NEW.version);
      await backend.setSetting('onboarding.completed', '1');
      onClose();
      return true;
    } catch (err) {
      setMessage(errorMessage(err), 'error');
      return false;
    }
  };
  const finish = (): void => {
    void complete();
  };
  const current: StepName = STEPS[step] ?? 'Welcome';
  const go = (next: number, keepMessage = false): void => {
    stepMoved.current = true;
    if (!keepMessage) setMessage(null);
    setStep(Math.max(0, Math.min(STEPS.length - 1, next)));
  };
  const onMessage: OnMessage = (text, variant) => {
    setMessage(text, variant);
  };
  // Leaving Your setup forward (Next or a later step's dot) before anything
  // was set up: offer to do it first, as the recommended choice, so nobody
  // leaves setup without AI helpers.
  const leaveSetup = async (next: number): Promise<void> => {
    const api = setupApi.current;
    if (result !== null || settingUp || api === null) {
      go(next);
      return;
    }
    if (api.newHelpers === 0 && api.picked === 0) {
      go(next);
      return;
    }
    const helpersOnly = api.picked === 0;
    const ok = await confirmDialog({
      title: helpersOnly
        ? 'Create your AI helpers first?'
        : 'Set up what you picked first?',
      message: helpersOnly
        ? 'Nothing is set up on this step yet. Creating your AI helpers is recommended: any workflow you add later, from Templates, a file or a draft, then runs straight away. Change them any time in Settings → AI agents.'
        : 'Nothing is set up on this step yet. Setting it up now adds your AI helpers and the workflows you picked, ready to run.',
      confirmLabel: helpersOnly ? 'Create my AI helpers' : 'Set it up',
      cancelLabel: 'Skip for now',
    });
    if (!ok) {
      go(next);
      return;
    }
    // Stay when it failed or left something out; otherwise carry the
    // "Added …" message onto the next step.
    if (await api.run()) go(next, true);
  };
  const developer =
    profile.roles.some((r) => r === 'developer' || r === 'techLead') ||
    profile.apps.includes('github') ||
    githubState?.installed === true;

  return (
    <Modal label="Orchevia setup" maxWidth={940}>
      <div className="wizard">
        <ol className="wizard-progress" aria-label="Setup steps">
          {STEPS.map((name, i) => (
            <li
              key={name}
              className={i < step ? 'is-done' : i === step ? 'is-current' : undefined}
            >
              <button
                type="button"
                aria-label={`Step ${String(i + 1)}: ${name}`}
                aria-current={i === step ? 'step' : undefined}
                onClick={() => {
                  if (current === 'Your setup' && i > step) void leaveSetup(i);
                  else go(i);
                }}
              >
                <span className="wizard-progress-dot" aria-hidden="true">
                  {i < step ? <Icon name="check" size={12} /> : String(i + 1)}
                </span>
                <span className="wizard-progress-text" aria-hidden="true">
                  {name}
                </span>
              </button>
            </li>
          ))}
        </ol>

        <p className="wizard-eyebrow">
          Step {step + 1} of {STEPS.length}
        </p>
        <h2 className="wizard-title" ref={titleRef} tabIndex={-1}>
          {STEP_TITLES[current]}
        </h2>

        {current === 'Welcome' && (
          <>
            <p className="wizard-lead">
              Orchevia turns the AI you already pay for into a team that does your
              recurring work: it plans, makes, checks and reports back, on a schedule or
              when you press Run. Everything stays on this computer.
            </p>
            <ul className="wizard-points">
              <li>
                <strong>Tell it about your work.</strong> A YouTuber, a tour leader, a
                salon owner and a developer each get helpers and workflows that fit.
              </li>
              <li>
                <strong>Use the AI you have.</strong> Claude, ChatGPT, Gemini, Copilot,
                Cursor and more, with your own sign-in: no API keys, no new bill.
              </li>
              <li>
                <strong>Get results, not chats.</strong> Each run ends in a short report
                with tables and the files it made.
              </li>
            </ul>
            <p className="field-hint">
              About three minutes. Skip any step: everything can be changed later in
              Settings.
            </p>
          </>
        )}

        {current === 'Your work' && (
          <WorkStep
            profile={profile}
            tasksTouched={tasksTouched}
            onChange={changeProfile}
            scanState={scanState}
            onScan={scan}
          />
        )}

        {current === 'Your AI' && (
          <AiStep chosen={subscriptions} onChange={setPickedSubs} />
        )}

        {current === 'Your setup' && (
          <SetupStep
            profile={profile}
            subscriptions={subscriptions}
            templatesPicked={templates}
            onTemplates={setPickedTemplates}
            ideasPicked={ideas}
            onIdeas={setPickedIdeas}
            result={result}
            busy={settingUp}
            onBusy={setSettingUp}
            repoDir={repoDir}
            onRepoDir={setRepoDir}
            onResult={(next) => {
              // Setting up again adds only what is missing: keep what the
              // first press added in the summary and on the last step.
              setResult((prev) =>
                prev === null
                  ? next
                  : {
                      profiles: [...prev.profiles, ...next.profiles],
                      workflows: [...prev.workflows, ...next.workflows],
                      problems: next.problems,
                    },
              );
            }}
            onEditWork={() => {
              go(1);
            }}
            onMessage={onMessage}
            apiRef={setupApi}
          />
        )}

        {current === 'Safety' && <SafetyStep onMessage={onMessage} />}

        {current === 'Apps' && (
          <ConnectStep
            apps={profile.apps}
            tools={recs.tools}
            showGitHub={developer}
            onMessage={onMessage}
          />
        )}

        {current === 'Ready' && (
          <ReadyStep
            result={result}
            ideas={ideas}
            onDone={complete}
            onMessage={onMessage}
          />
        )}

        {message !== null && (
          <Notice
            variant={messageVariant}
            eventId={messageEvent}
            onDismiss={() => setMessage(null)}
          >
            {message}
          </Notice>
        )}

        <div className="wizard-nav">
          <button
            className="btn btn-ghost"
            disabled={step === 0}
            onClick={() => {
              go(step - 1);
            }}
          >
            Back
          </button>
          {step < STEPS.length - 1 ? (
            <button
              className="btn btn-primary"
              onClick={() => {
                if (current === 'Your setup') void leaveSetup(step + 1);
                else go(step + 1);
              }}
            >
              {step === 0 ? 'Get started' : 'Next'}
            </button>
          ) : (
            <button className="btn btn-primary" onClick={finish}>
              Finish setup
            </button>
          )}
          <button
            className="btn btn-ghost"
            style={{ marginLeft: 'auto' }}
            onClick={finish}
          >
            Skip setup
          </button>
        </div>
      </div>
    </Modal>
  );
}
