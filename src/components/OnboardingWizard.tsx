import { useEffect, useMemo, useRef, useState } from 'react';
import { ProfilePlan } from './ProfilePlan';
import { getBackend } from '../lib/backend';
import {
  ADAPTERS,
  agentInstall,
  presetInstall,
  AGENT_SETUP_GUIDE,
  agentSignIn,
  installNeedsNode,
  profileInstalled,
  profilePreset,
  resolveRoleDefaults,
  CUSTOM_CLI_PRESETS,
  ROLE_LABELS,
  ROLE_PURPOSES,
  presetToolId,
  installIsCommand,
  profileFromPreset,
  serviceProfile,
  type AdapterKind,
  type AgentProfile,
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
  FEATURED_AI,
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
import { AI_SERVICES, aiService, type LocalAi } from '../lib/ai-services';
import { ChooseView } from './ModeSwitch';
import { AiServiceEditor } from './AiServiceFields';
import { DirPicker } from './DirPicker';
import { useAppStore } from '../store';
import { errorMessage } from '../lib/errors';
import { completeOnboarding } from '../lib/onboarding';
import { LeaveQuestions, type LeaveQuestion } from '../lib/windows';
import { findable, locale, shown } from '../lib/language';
import { inYourWords, madeFrom } from '../lib/your-words';
import { AgentAbilitiesPanel } from './AgentAbilities';
import { AgentPermissionsSettings } from './AgentPermissions';
import { LanguageSelect } from './LanguageSelect';
import { Modal } from './Modal';
import { Notice, useNoticeMessage } from './Notice';
import { SetupCheckPanel } from './SetupCheck';
import { confirmDialog } from './ConfirmDialog';
import { CopyButton } from './CopyButton';
import { McpEditor, McpServerCard, WorkspaceSection } from './EnvironmentView';
import { Icon } from './Icon';
import { Switch } from './Switch';
import type { System } from '../lib/system';
import { useSystem } from './useSystem';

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
/** The step that opens by itself, for who only wants that. */
export const WORK_STEP = STEPS.indexOf('Your work');

/** Each step's question, the heading people read first. */
const STEP_TITLES: Record<StepName, string> = {
  Welcome: 'Make Orchevia yours',
  'Your work': 'What kind of work do you do?',
  'Your AI': 'Which AI would you like to use?',
  'Your setup': 'Your AI helpers and workflows',
  Safety: 'How much may your AI do on its own?',
  Apps: 'Connect the apps you use',
  Ready: 'You’re ready',
};

type OnMessage = (text: string, variant?: 'info' | 'error') => void;

/** Render `code` spans inside help strings. */
function rich(text: string): React.ReactNode {
  const parts = shown(text).split('`');
  return parts.map((part, i) =>
    i % 2 === 1 ? <code key={i}>{part}</code> : <span key={i}>{part}</span>,
  );
}

/** How to open a terminal, for people who never have. */
const OPEN_TERMINAL: Record<System, string> = {
  macos: 'Open Terminal: press ⌘ Space, type Terminal, press Return.',
  windows: 'Open PowerShell: press the Windows key, type PowerShell, press Enter.',
  linux: 'Open a terminal: press Ctrl+Alt+T, or open Terminal from your apps.',
};

const GH_INSTALL_COMMAND: Record<System, string> = {
  macos: 'brew install gh',
  windows: 'winget install --id GitHub.cli --source winget',
  linux: 'sudo apt install gh',
};

function unique<T>(items: readonly T[]): T[] {
  return [...new Set(items)];
}

function toggled(items: readonly string[], id: string): string[] {
  return items.includes(id) ? items.filter((x) => x !== id) : [...items, id];
}

/** The CLI a subscription signs in to, as setup explains it. */
export function subscriptionCli(
  sub: AiSubscription,
  system: System | null = null,
): {
  name: string;
  toolId: string;
  signIn: string;
} {
  if (sub.adapter !== undefined)
    return {
      name: ADAPTERS[sub.adapter].name,
      toolId: sub.adapter,
      signIn: agentSignIn(sub.adapter, system),
    };
  const preset = CUSTOM_CLI_PRESETS.find((p) => p.id === sub.preset);
  return {
    name: preset?.name ?? sub.label,
    toolId: preset === undefined ? '' : presetToolId(preset),
    signIn: preset?.setup ?? '',
  };
}

function subscriptionInstall(sub: AiSubscription, system: System | null): string {
  if (sub.adapter !== undefined) return agentInstall(sub.adapter, system);
  const preset = CUSTOM_CLI_PRESETS.find((p) => p.id === sub.preset);
  return preset === undefined ? '' : presetInstall(preset, system);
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
                    .map((s) => `${s.items.toLocaleString(locale())} from ${s.name}`)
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

/** An AI service with a key, or a model that already runs here. */
function ConnectAi({
  onConnected,
}: {
  onConnected?: ((name: string) => void) | undefined;
}): React.JSX.Element {
  const profiles = useAppStore((s) => s.profiles);
  const refreshProfiles = useAppStore((s) => s.refreshProfiles);
  const [local, setLocal] = useState<LocalAi[]>([]);
  const [editing, setEditing] = useState<AgentProfile | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let shown = true;
    void getBackend()
      .findLocalAi()
      // A browser can be paired with an older computer.
      .catch(() => [])
      .then((found) => {
        if (shown) setLocal(found);
      });
    return () => {
      shown = false;
    };
  }, []);
  const connected = profiles.filter((p) => p.adapter === 'direct');
  const start = (id: string, model?: string): void => {
    const service = aiService(id) ?? AI_SERVICES[0];
    if (service === undefined) return;
    setError(null);
    setEditing({ ...serviceProfile(service, profiles), model });
  };
  const save = (profile: AgentProfile): void => {
    setSaving(true);
    void getBackend()
      .saveAgentProfile(profile)
      .then(() => refreshProfiles())
      .then(() => {
        setEditing(null);
        onConnected?.(profile.name);
      })
      .catch((err: unknown) => setError(errorMessage(err)))
      .finally(() => setSaving(false));
  };
  return (
    <section className="wizard-block" aria-labelledby="setup-connect-title">
      <h3 id="setup-connect-title">Or connect an AI and install nothing</h3>
      <p className="field-hint">
        Orchevia can talk to an AI service by itself. You need a key from the service, and
        you pay it for what you use. An AI that runs on this computer, such as Ollama or
        LM Studio, needs no key and costs nothing.
      </p>
      <div className="wizard-row">
        <button type="button" className="btn" onClick={() => start('')}>
          Connect with a key
        </button>
        {local.map((found) => (
          <button
            key={found.service}
            type="button"
            className="btn"
            onClick={() => start(found.service, found.models[0]?.id)}
          >
            Use {found.name} on this computer, free
          </button>
        ))}
      </div>
      {connected.length > 0 && (
        <ul className="helper-chips">
          {connected.map((profile) => (
            <li key={profile.id} className="is-have">
              <Icon name="check" size={14} />
              {profile.name}
            </li>
          ))}
        </ul>
      )}
      {editing !== null && (
        <Modal
          label="Connect an AI"
          closeLabel="Close"
          closeDisabled={saving}
          onClose={() => setEditing(null)}
        >
          {error !== null && (
            <Notice inline variant="error">
              {error}
            </Notice>
          )}
          <AiServiceEditor
            initial={editing}
            saving={saving}
            onCancel={() => setEditing(null)}
            onSave={save}
          />
        </Modal>
      )}
    </section>
  );
}

export function AiStep({
  chosen,
  onChange,
  alone,
}: {
  chosen: string[];
  onChange: (next: string[]) => void;
  /** Its own window, without the steps of setup before and after it. */
  alone?: {
    isConnected: (sub: AiSubscription) => boolean;
    onConnected: (name: string) => void;
  };
}): React.JSX.Element {
  const tools = useAppStore((s) => s.tools);
  const refreshTools = useAppStore((s) => s.refreshTools);
  const system = useSystem();
  const [query, setQuery] = useState('');
  const [more, setMore] = useState(false);
  const [status, setStatus] = useState('');
  const search = query.trim().toLowerCase();
  const [checking, setChecking] = useState(false);
  const [explain, setExplain] = useState(false);
  const connected = useAppStore((s) => s.profiles.some((p) => p.adapter === 'direct'));
  const installed = (toolId: string): boolean =>
    tools.some((t) => t.id === toolId && t.installed);

  const recheck = (): void => {
    setChecking(true);
    setStatus('');
    void refreshTools()
      .then(() => {
        const fresh = useAppStore.getState().tools;
        const found = AI_SUBSCRIPTIONS.filter(
          (s) =>
            chosen.includes(s.id) &&
            fresh.some((t) => t.id === subscriptionCli(s).toolId && t.installed),
        );
        setStatus(
          chosen.length === 0
            ? 'Checked this computer for AI tools.'
            : `Found ${String(found.length)} of ${String(chosen.length)} selected tools. Check the steps below.`,
        );
      })
      .catch((err: unknown) => {
        setStatus(errorMessage(err));
      })
      .finally(() => {
        setChecking(false);
      });
  };

  const visible = AI_SUBSCRIPTIONS.filter((sub) => {
    const cli = subscriptionCli(sub);
    if (search)
      return [
        sub.label,
        cli.name,
        sub.adapter,
        sub.preset,
        cli.toolId,
        findable(sub.plans),
        sub.adapter ? ADAPTERS[sub.adapter].executable : undefined,
      ].some((v) => v?.toLowerCase().includes(search));
    return (
      more ||
      FEATURED_AI.includes(sub) ||
      chosen.includes(sub.id) ||
      installed(cli.toolId)
    );
  });
  return (
    <>
      <div className="wizard-explain">
        {alone === undefined ? (
          <p>
            Choose a tool to see how to install it. Orchevia uses a small program of the
            AI on your computer. What is found here is selected for you. You can change
            this or skip ahead.
          </p>
        ) : (
          <p>
            Choose the AI that you have already. Orchevia uses a small program of it on
            your computer. When it is not here yet, you see how to install it.
          </p>
        )}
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
              <strong>You stay in control.</strong> Review each command before copying it.
              Orchevia never installs a tool for you.
            </li>
            <li>
              <strong>Check your plan.</strong> Some tools need a subscription, API key or
              local model. Your provider’s usage limits and charges apply.
            </li>
            <li>
              <strong>Know what’s shared.</strong> Workflows and run history stay here. A
              tool can send prompts and files to its provider.
            </li>
          </ul>
        )}
      </div>

      <div className="wizard-ai-search">
        <input
          type="search"
          className="input"
          aria-label="Find an AI tool"
          placeholder="Search by name, like ChatGPT, Codex or Ollama"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
          }}
        />
        <button
          className="btn btn-inline"
          type="button"
          aria-expanded={more}
          onClick={() => {
            setQuery('');
            setMore(!more);
          }}
        >
          {more ? 'Show fewer' : `All ${String(AI_SUBSCRIPTIONS.length)} tools`}
        </button>
      </div>
      {visible.length === 0 && (
        <p className="field-hint">
          No match. You can add any other program later, under Settings, AI agents.
        </p>
      )}
      <div className="choice-grid choice-grid-compact" role="group" aria-label="AI tools">
        {visible.map((sub) => {
          const cli = subscriptionCli(sub);
          const ready = installed(cli.toolId);
          return (
            <button
              key={sub.id}
              type="button"
              className="choice-card"
              aria-pressed={chosen.includes(sub.id)}
              onClick={() => {
                setStatus('');
                onChange(toggled(chosen, sub.id));
              }}
            >
              <span className="choice-card-text">
                <strong>{sub.label}</strong>
                <span>{sub.plans}</span>
              </span>
              {ready && (
                <span className="status-pill status-succeeded">
                  {alone?.isConnected(sub) === true ? 'Connected' : 'Found'}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {status && (
        <p role="status" className="field-hint">
          {status}
        </p>
      )}
      <div className="wizard-cli-list">
        {AI_SUBSCRIPTIONS.filter((sub) => chosen.includes(sub.id)).map((sub) => {
          const cli = subscriptionCli(sub, system);
          const ready = installed(cli.toolId);
          const install = subscriptionInstall(sub, system);
          const needsNode = installNeedsNode(install);
          const command = installIsCommand(install);
          const login = /`([^`]+)`/.exec(cli.signIn)?.[1];
          return (
            <section
              key={sub.id}
              className="tool-card wizard-card"
              aria-labelledby={`setup-cli-${sub.id}`}
            >
              <div className="wizard-card-head">
                <h3 id={`setup-cli-${sub.id}`}>
                  {sub.label === cli.name ? cli.name : `${sub.label}: ${cli.name}`}
                </h3>
                <span
                  className={`status-pill ${ready ? 'status-succeeded' : 'status-paused'}`}
                >
                  {ready ? 'Installed' : 'Not installed yet'}
                </span>
              </div>
              {ready ? (
                <p className="field-hint">
                  Found on this computer. Whether you are signed in shows when it first
                  works. {rich(cli.signIn)}
                </p>
              ) : (
                <ol className="wizard-steps wizard-steps-big">
                  {command && (
                    <li>
                      {system === null
                        ? 'Open a terminal on the computer that runs your workflows.'
                        : OPEN_TERMINAL[system]}
                    </li>
                  )}
                  {command ? (
                    <li>
                      Review this command, then paste it and press{' '}
                      {system === 'macos' ? 'Return' : 'Enter'}.
                      <div className="wizard-command">
                        <code>{install}</code>
                        <CopyButton className="btn btn-ghost btn-inline" text={install} />
                      </div>
                      {needsNode && (
                        <span className="field-hint">
                          Needs Node.js: if the terminal does not find npm, install the
                          LTS version from nodejs.org first.
                        </span>
                      )}
                    </li>
                  ) : (
                    <li>{rich(install)}</li>
                  )}
                  <li>{rich(cli.signIn)}</li>
                  <li>
                    {alone === undefined
                      ? 'Come back here and choose Check again.'
                      : 'Come back here and choose Connect.'}
                  </li>
                </ol>
              )}
              {login && (
                <CopyButton
                  className="btn btn-inline btn-ghost"
                  text={login}
                  label={`Copy “${login}”`}
                />
              )}
            </section>
          );
        })}
      </div>

      <div className="wizard-row">
        {alone === undefined && (
          <button className="btn" disabled={checking} onClick={recheck}>
            {checking ? 'Checking…' : 'Check again'}
          </button>
        )}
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

      <ConnectAi onConnected={alone?.onConnected} />

      {chosen.length === 0 && !connected && alone === undefined && (
        <p className="field-hint">
          No AI yet? You can try the First Workflow on the Ready step and add a tool later
          in Settings → AI agents.
        </p>
      )}
    </>
  );
}

// --------------------------------------------------------------- Your setup

export interface SetupResult {
  drafter: string | undefined;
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
  subs,
  explicitTools,
  preferred,
  setPreferred,
  profileAdapters,
  presets,
  recs,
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
  onEditAi,
  onMessage,
  apiRef,
  footer,
}: {
  footer: (submit: React.ReactNode) => React.ReactNode;
  profile: PersonalProfile;
  subs: AiSubscription[];
  explicitTools: boolean;
  preferred: string;
  setPreferred: (value: string) => void;
  profileAdapters: AdapterKind[];
  presets: (typeof CUSTOM_CLI_PRESETS)[number][];
  recs: ReturnType<typeof recommendFor>;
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
  onEditAi: () => void;
  onMessage: OnMessage;
  /** Filled in on every render for the wizard's Next button. */
  apiRef?: React.RefObject<SetupStepApi | null>;
}): React.JSX.Element {
  const profiles = useAppStore((s) => s.profiles);
  const tools = useAppStore((s) => s.tools);
  const builtinTemplates = useAppStore((s) => s.builtinTemplates);
  const refreshProfiles = useAppStore((s) => s.refreshProfiles);
  const refreshWorkflows = useAppStore((s) => s.refreshWorkflows);

  const offered = recs.templates
    .map((id) => builtinTemplates.find((t) => t.id === id))
    .filter((t): t is NonNullable<typeof t> => t !== undefined);
  const picked = offered.filter((t) => templatesPicked.includes(t.id));

  const installed = (toolId: string): boolean =>
    tools.some((t) => t.id === toolId && t.installed);
  const toolIds = new Set<string>([...profileAdapters, ...presets.map(presetToolId)]);
  // Suggested tools are where new helpers go. Existing helpers remain
  // eligible on every selected tool unless one was explicitly preferred.
  const selectedIds = preferred
    ? toolIds
    : new Set(subs.map((sub) => subscriptionCli(sub).toolId));
  const known =
    toolIds.size === 0
      ? profiles
      : profiles.filter((p) => {
          // Recognize a preset by filename, including paths and aliases. This
          // identifies the tool without claiming a pinned path was detected.
          const custom = p.adapter === 'custom' ? profilePreset(p) : undefined;
          const id = custom ? presetToolId(custom) : p.adapter;
          // Nothing has to be installed for it, but a tool that the person
          // prefers comes first.
          if (p.adapter === 'direct') return !preferred;
          return (
            selectedIds.has(id) &&
            (!installed(id) || profileInstalled(p, tools) !== false)
          );
        });
  const roles = unique<WellKnownRole>([
    ...recs.profileRoles,
    ...picked.flatMap((t) =>
      templateRoleSteps(t)
        .map((r) => r.role)
        .filter(isWellKnownRole),
    ),
  ]);
  const runsOn = [
    ...profileAdapters.map((a) => ADAPTERS[a].name),
    ...presets.map((p) => p.name),
  ].join(', ');

  const kinds = profile.roles
    .map((id) => WORK_ROLES.find((r) => r.id === id)?.label)
    .filter((l): l is string => l !== undefined);

  const needsRepo = picked.some(templateNeedsRepository);
  // Keep the preview and the save operation on exactly the same list.
  const newHelpers = profilesToCreate(
    known,
    profileAdapters,
    roles,
    presets.map((p) => profileFromPreset(p, tools)),
    profiles,
    tools,
  );
  const needsInstall = [...toolIds].some((id) => !installed(id));
  const nothingPicked = picked.length === 0 && ideasPicked.length === 0;
  const runSetUp = async (): Promise<boolean> => {
    if (busy) return true;
    onBusy(true);
    const backend = getBackend();
    try {
      const made = newHelpers;
      for (const item of made) await backend.saveAgentProfile(item);
      if (made.length > 0) await refreshProfiles();
      const defaults = await backend.roleMapDefault();
      const chosen = [...known, ...made];
      // Preserve existing defaults on the selected tools. A different
      // provider must not take over a new workflow silently.
      const ids = new Set(chosen.map((p) => p.id));
      const roleMap =
        !explicitTools || toolIds.size === 0
          ? defaults
          : resolveRoleDefaults(
              chosen,
              Object.fromEntries(
                Object.entries(defaults).filter(([, id]) => ids.has(id)),
              ),
              (p) => profileInstalled(p, tools) !== false,
            );
      const workflows: SetupResult['workflows'] = [];
      const problems: string[] = [];
      // Pressing again (or after an error) never adds a second copy.
      const existing = await backend.listWorkflows();
      // A template that works on a repository gets the folder the person
      // chose here; without one it lists it as a setup item.
      const repo = repoDir.trim();
      const addedHere = new Set(result?.workflows.map((w) => w.id) ?? []);
      let foldersSet = 0;
      for (const template of picked) {
        const stored = madeFrom(template, existing);
        if (stored !== undefined) {
          // Set up again after choosing the folder: give it to the code
          // workflows this setup added without one.
          if (
            repo !== '' &&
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
              problems.push(`${shown(template.name)}: ${errorMessage(err)}`);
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
          const stored = await backend.saveWorkflow(inYourWords(wf));
          workflows.push({ id: stored.id, name: stored.name });
        } catch (err) {
          problems.push(`${shown(template.name)}: ${errorMessage(err)}`);
        }
      }
      await backend.setSetting(
        PERSONAL_SETTING,
        serializePersonalProfile({ ...profile, ideas: ideasPicked }),
      );
      await refreshWorkflows();
      onResult({
        drafter:
          toolIds.size > 0 || chosen.some((p) => p.adapter === 'direct')
            ? roleMap.workflowGenerator
            : undefined,
        profiles: made.map((p) => p.name),
        workflows,
        problems,
      });
      // Keep the ticks on what was set up, not on the next suggestions.
      onTemplates(picked.map((t) => t.id));
      const parts = [
        made.length > 0
          ? `${String(made.length)} AI helper${made.length === 1 ? '' : 's'}`
          : null,
        workflows.length > 0
          ? `${String(workflows.length)} workflow${workflows.length === 1 ? '' : 's'}`
          : null,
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
      await refreshProfiles().catch(() => undefined);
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

  const body = (
    <div className="modal-body">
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
        {subs.length > 1 && (
          <label className="field">
            Use for these helpers
            <select
              className="input"
              value={preferred}
              disabled={busy}
              onChange={(e) => setPreferred(e.target.value)}
            >
              <option value="">
                {subs.some((s) => installed(subscriptionCli(s).toolId))
                  ? 'All selected tools found here'
                  : 'All selected tools'}
              </option>
              {subs.map((sub) => (
                <option key={sub.id} value={sub.id}>
                  {subscriptionCli(sub).name}
                  {installed(subscriptionCli(sub).toolId) ? '' : ' · not found'}
                </option>
              ))}
            </select>
          </label>
        )}
        {toolIds.size === 0 ? (
          <p className="field-hint">
            No new AI helpers will be created.{' '}
            {profiles.length === 0
              ? 'Try the First Workflow on Ready, or choose an AI to run steps that need one.'
              : 'The AIs that you have stay as they are.'}{' '}
            <button
              className="btn btn-inline btn-ghost"
              type="button"
              disabled={busy}
              onClick={onEditAi}
            >
              Choose an AI
            </button>
          </p>
        ) : (
          <p className="field-hint">
            AI helpers for your work, with <strong>{runsOn}</strong>.{' '}
            {newHelpers.length === 0
              ? 'These helpers are here already.'
              : `${String(newHelpers.length)} new ${newHelpers.length === 1 ? 'helper' : 'helpers'}.`}{' '}
            Change models in Settings → AI agents.
            {needsInstall && (
              <>
                {' '}
                This tool hasn’t been found. You can save helpers now and install it
                before running.{' '}
                <button
                  type="button"
                  className="btn btn-inline btn-ghost"
                  disabled={busy}
                  onClick={onEditAi}
                >
                  Show install steps
                </button>
              </>
            )}
          </p>
        )}
        {(toolIds.size > 0 || profiles.length > 0) && (
          <>
            <ul className="helper-chips">
              {roles.map((role) => {
                if (
                  !newHelpers.some((p) => p.role === role) &&
                  !known.some((p) => p.role === role)
                )
                  return null;
                const have = !newHelpers.some((p) => p.role === role);
                return (
                  <li
                    key={role}
                    className={have ? 'is-have' : undefined}
                    title={ROLE_PURPOSES[role]}
                  >
                    <Icon name={have ? 'check' : 'plus'} size={14} />
                    {ROLE_LABELS[role]}
                    <span className="sr-only">
                      {have ? ' (already set up)' : ' (new)'}
                    </span>
                  </li>
                );
              })}
            </ul>
            <ProfilePlan
              roles={roles}
              additions={newHelpers}
              existing={known}
              summary="What will each helper do?"
            />
          </>
        )}
      </section>

      {offered.length > 0 && (
        <section className="wizard-block" aria-labelledby="setup-ready-title">
          <h3 id="setup-ready-title">Ready-made workflows</h3>
          <p className="field-hint">
            Choose the ones you want. Nothing runs before you start it.
          </p>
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
                  <strong>{shown(template.name)}</strong>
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
                example="project"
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
            workflow yet, and that is fine. You can use your helpers later in a template
            or a new draft.
          </span>
        </div>
      )}

      {result !== null && (
        <span className="field-hint" role="status">
          ✓ {String(result.workflows.length)} workflow
          {result.workflows.length === 1 ? '' : 's'} and {String(result.profiles.length)}{' '}
          helper
          {result.profiles.length === 1 ? '' : 's'} added
        </span>
      )}
    </div>
  );
  return (
    <>
      {body}
      {footer(
        <button
          className={result ? 'btn' : 'btn btn-primary'}
          disabled={busy}
          onClick={setUp}
        >
          {busy
            ? 'Setting up…'
            : result !== null
              ? 'Set up again'
              : nothingPicked && newHelpers.length === 0
                ? 'Save my choices'
                : nothingPicked
                  ? 'Create my AI helpers'
                  : 'Set it up'}
        </button>,
      )}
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

const askWithoutApp = (): Promise<boolean> =>
  confirmDialog({
    title: 'Go on without this app?',
    message: 'It is not connected yet. To connect it, choose Save app first.',
    confirmLabel: 'Go on without it',
    cancelLabel: 'Stay',
  });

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
  const save = (server: McpServerConfig, expected?: McpServerConfig): void => {
    const errors = validateMcpServer(server);
    if (errors.length > 0) {
      onMessage(errors[0] ?? 'This app cannot be saved like this.', 'error');
      return;
    }
    void getBackend()
      .saveMcpServer(server, expected)
      .then(() => refreshIntegrations())
      .then(() => {
        setEditing((current) => (current === editing ? null : current));
        onMessage(`Saved '${server.name}'. Choose Check this app to see what it can do.`);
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
  const system = useSystem();
  const githubCommand =
    githubState?.installed === true
      ? 'gh auth login'
      : system !== null && GH_INSTALL_COMMAND[system];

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
              notAdded={askWithoutApp}
            />
          </div>
        ) : mcpServers.length === 0 ? (
          <div className="empty-inline">
            None yet. {String(MCP_PRESETS.length)} ready-made setups wait under Connect an
            app, here or later in Settings → Apps.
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
          {githubState !== null && !githubState.authenticated && githubCommand && (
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
  goal,
  onGoal,
  onDone,
  onMessage,
}: {
  result: SetupResult | null;
  ideas: string[];
  goal: string;
  onGoal: (goal: string) => void;
  onDone: () => Promise<boolean>;
  onMessage: OnMessage;
}): React.JSX.Element {
  const profiles = useAppStore((s) => s.profiles);
  const setView = useAppStore((s) => s.setView);
  const setPendingIntent = useAppStore((s) => s.setPendingIntent);
  const refreshWorkflows = useAppStore((s) => s.refreshWorkflows);
  const selectWorkflow = useAppStore((s) => s.selectWorkflow);
  const [busy, setBusy] = useState(false);
  const [check, setCheck] = useState(false);
  const tools = useAppStore((s) => s.tools);
  const chosen = profiles.find((p) => p.id === result?.drafter);
  const drafter =
    chosen && profileInstalled(chosen, tools) !== false ? chosen : undefined;
  const canDraft = profiles.some((p) => profileInstalled(p, tools) !== false);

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
        const stored = await getBackend().saveWorkflow(inYourWords(preview.workflow));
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
      setPendingIntent({
        kind: 'generate',
        goal: trimmed,
        ...(drafter ? { profileId: drafter.id } : {}),
      });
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
          {chosen && (
            <p className="field-hint">
              {drafter
                ? `Draft with ${drafter.name}. You can change it before generating.`
                : canDraft
                  ? `${chosen.name} wasn’t found. Choose another helper on the draft screen or go back to Your AI to install it.`
                  : `Install the tool for ${chosen.name} on Your AI, then choose Check again.`}
            </p>
          )}
          {canDraft ? (
            <button
              className="btn btn-inline btn-ghost"
              type="button"
              onClick={() =>
                onGoal(
                  'Ask me for my meeting notes. Turn them into a friendly follow-up email and an action list with owners and dates. Flag missing details and let me review the draft without sending it.',
                )
              }
            >
              Try meeting notes → follow-up email
            </button>
          ) : chosen ? null : (
            <p className="field-hint">
              Choose a tool on Your AI and create helpers on Your setup to draft your own
              workflow.
            </p>
          )}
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
              onGoal(e.target.value);
            }}
          />
          <button
            className="btn btn-build"
            disabled={!canDraft || goal.trim() === ''}
            title={canDraft ? undefined : 'Set up your AI first (Your setup step).'}
            onClick={() => {
              draft(goal);
            }}
          >
            Build with AI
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
  const [step, setStep] = useState(() => useAppStore.getState().wizardFrom);
  const [message, setMessage, messageVariant, messageEvent] = useNoticeMessage();
  const [profile, setProfile] = useState<PersonalProfile>(EMPTY_PROFILE);
  const [tasksTouched, setTasksTouched] = useState(false);
  const [pickedSubs, setPickedSubs] = useState<string[] | null>(null);
  const [pickedTemplates, setPickedTemplates] = useState<string[] | null>(null);
  const [pickedIdeas, setPickedIdeas] = useState<string[] | null>(null);
  const [result, setResult] = useState<SetupResult | null>(null);
  const [goal, setGoal] = useState('');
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
  // Whether it is known what the person said last time.
  const savedRead = useRef(false);
  // What the forms of this step ask before their text is lost.
  const questions = useRef(new Set<LeaveQuestion>());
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
        savedRead.current = raw === null || saved !== null;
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
  const subs = AI_SUBSCRIPTIONS.filter((s) => subscriptions.includes(s.id));
  // Prefer detected choices. A person with several tools can also pick
  // one for these helpers, without changing their saved defaults.
  const [preferred, setPreferred] = useState('');
  const ready = subs.filter((sub) => installed(subscriptionCli(sub).toolId));
  const pool = ready.length > 0 ? ready : subs;
  const selected = subs.find((sub) => sub.id === preferred);
  const candidates = selected ? [selected] : pool;
  const profileAdapters: AdapterKind[] = candidates.flatMap((s) =>
    s.adapter ? [s.adapter] : [],
  );
  const presets = CUSTOM_CLI_PRESETS.filter((p) =>
    candidates.some((s) => s.preset === p.id),
  );
  const textOnly =
    profileAdapters.length === 0 &&
    presets.length > 0 &&
    presets.every((p) => p.textOnly);
  const recs = useMemo(() => recommendFor(profile, textOnly), [profile, textOnly]);
  const [textTemplates, setTextTemplates] = useState<string[] | null>(null);
  const [textIdeas, setTextIdeas] = useState<string[] | null>(null);
  const templates =
    (textOnly ? textTemplates : pickedTemplates) ??
    recs.templates
      .filter((id) => {
        const template = builtinTemplates.find((t) => t.id === id);
        return template !== undefined && madeFrom(template, workflows) === undefined;
      })
      .slice(0, 4);
  const ideas = (textOnly ? textIdeas : pickedIdeas) ?? recs.ideas;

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
      // Saved even when emptied, so clearing every answer clears the profile. Empty
      // answers never replace saved ones that could not be read.
      if (savedRead.current || edited.current)
        await getBackend().setSetting(
          PERSONAL_SETTING,
          serializePersonalProfile({ ...profile, ideas }),
        );
      await completeOnboarding();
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
  /** A form that is still open in this step asks first. */
  const leave = (then: () => void): void => {
    const [ask] = questions.current;
    if (ask === undefined) then();
    else
      void ask().then((yes) => {
        if (yes) then();
      });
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
        ? 'Nothing is set up on this step yet. Creating your AI helpers is recommended: you can use them in a template or a new draft. Change them any time in Settings → AI agents.'
        : api.newHelpers === 0
          ? 'This adds the workflows that you picked. You can connect a missing AI before you run them.'
          : 'This adds your AI helpers and the workflows that you picked.',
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

  const footer = (submit?: React.ReactNode): React.JSX.Element => (
    <div className="modal-footer wizard-nav">
      <button
        className="btn btn-ghost"
        disabled={step === 0}
        onClick={() => leave(() => go(step - 1))}
      >
        Back
      </button>
      {submit}
      {step < STEPS.length - 1 ? (
        <button
          className={submit && !result ? 'btn' : 'btn btn-primary'}
          onClick={() =>
            leave(() => {
              if (current === 'Your setup') void leaveSetup(step + 1);
              else go(step + 1);
            })
          }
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
        style={{ marginInlineStart: 'auto' }}
        onClick={() => leave(finish)}
      >
        Skip setup
      </button>
    </div>
  );
  return (
    <Modal label="Orchevia setup" maxWidth={940} className="wizard">
      <div className="wizard-heading">
        <ol className="wizard-progress" aria-label="Setup steps">
          {STEPS.map((name, i) => (
            <li
              key={name}
              className={i < step ? 'is-done' : i === step ? 'is-current' : undefined}
            >
              <button
                type="button"
                aria-label={`Step ${String(i + 1)}: ${shown(name)}`}
                aria-current={i === step ? 'step' : undefined}
                onClick={() =>
                  leave(() => {
                    if (current === 'Your setup' && i > step) void leaveSetup(i);
                    else go(i);
                  })
                }
              >
                <span className="wizard-progress-dot" aria-hidden="true">
                  {i < step ? <Icon name="check" size={12} /> : String(i + 1)}
                </span>
                <span className="wizard-progress-text" aria-hidden="true">
                  {shown(name)}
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
      </div>
      {current === 'Your setup' ? (
        <SetupStep
          profile={profile}
          subs={subs}
          explicitTools={pickedSubs !== null || selected !== undefined}
          preferred={selected?.id ?? ''}
          setPreferred={setPreferred}
          profileAdapters={profileAdapters}
          presets={presets}
          recs={recs}
          templatesPicked={templates}
          onTemplates={textOnly ? setTextTemplates : setPickedTemplates}
          ideasPicked={ideas}
          onIdeas={textOnly ? setTextIdeas : setPickedIdeas}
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
                    drafter: next.drafter,
                  },
            );
          }}
          onEditAi={() => go(2)}
          onEditWork={() => {
            go(1);
          }}
          onMessage={onMessage}
          apiRef={setupApi}
          footer={footer}
        />
      ) : (
        <>
          <div className="modal-body" key={current}>
            {current === 'Welcome' && (
              <>
                <LanguageSelect
                  onError={(error) => {
                    setMessage(errorMessage(error), 'error');
                  }}
                />
                <p className="wizard-lead">
                  Turn a task you repeat into a workflow you can run again. Start with a
                  local example or choose AI helpers for your work.
                </p>
                <ChooseView />
                <ul className="wizard-points">
                  <li>
                    <strong>Tell it about your work.</strong> A YouTuber, a tour leader, a
                    salon owner and a developer each get helpers and workflows that fit.
                  </li>
                  <li>
                    <strong>Use the AI you have.</strong> Claude, ChatGPT, Gemini,
                    Copilot, Cursor and more. Your provider’s limits and charges apply.
                  </li>
                  <li>
                    <strong>See what happened.</strong> Read the result and open any files
                    the workflow made in Runs.
                  </li>
                </ul>
                <p className="field-hint">
                  Skip any step and return from Settings whenever you like.
                </p>
                <button type="button" className="btn" onClick={() => go(6)}>
                  Try a sample without AI
                </button>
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
              <AiStep
                chosen={subscriptions}
                onChange={(next) => {
                  setPickedSubs(next);
                  if (!next.includes(preferred)) setPreferred('');
                }}
              />
            )}

            {current === 'Safety' && <SafetyStep onMessage={onMessage} />}

            {current === 'Apps' && (
              <LeaveQuestions.Provider value={questions}>
                <ConnectStep
                  apps={profile.apps}
                  tools={recs.tools}
                  showGitHub={developer}
                  onMessage={onMessage}
                />
              </LeaveQuestions.Provider>
            )}

            {current === 'Ready' && (
              <ReadyStep
                result={result}
                ideas={ideas}
                goal={goal}
                onGoal={setGoal}
                onDone={complete}
                onMessage={onMessage}
              />
            )}
          </div>
          {footer()}
        </>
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
    </Modal>
  );
}
