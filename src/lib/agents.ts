/**
 * Agent Profiles + prompt composition (TypeScript mirror of `orchevia-core`
 * `agents.rs` / `prompt.rs`).
 *
 * Keep the adapter contract in sync with the Rust backend: the engine builds
 * the actual argv; this module mirrors validation, previews, and prompt
 * templating for a responsive UI.
 */
import { capital } from './capital';
import {
  MAX_TIMEOUT_SECS,
  type StoredNodeResult,
  type ToolStatus,
  type CodexOptions,
  type ModelCatalog,
  type CliModel,
  type Workflow,
} from './workflow';
import type { System } from './system';
import { uniqueName } from './unique-name';
import { validateToolRules } from './permissions';
import { isQuestionRow } from './questions';
import { isKeptBack } from './run-controls';
import {
  aiService,
  connectionProblems,
  newConnection,
  serviceName,
  type AiConnection,
  type AiService,
} from './ai-services';
import effortDescriptions from './agent-effort.json';
import cliPresets from './cli-presets.json';
import {
  BROWSER_FLAG,
  BROWSER_TOOL_RULE,
  NO_BROWSER_FLAG,
  type AppAbilities,
} from './abilities';

export const ADAPTERS = {
  claude: {
    name: 'Claude Code',
    executable: 'claude',
    notes: 'Streams tokens and reported USD through Claude Code. Prompt on stdin.',
  },
  codex: {
    name: 'Codex',
    executable: 'codex',
    notes: 'Streams tokens through Codex. Prompt on stdin.',
  },
  muse: {
    name: 'Muse Code',
    executable: 'muse',
    notes: "Runs muse exec with Muse Code's permission settings.",
  },
  antigravity: {
    name: 'Google Antigravity CLI',
    executable: 'agy',
    notes: 'Runs agy in print mode using your Google sign-in and CLI settings.',
  },
  gemini: {
    name: 'Gemini CLI',
    executable: 'gemini',
    notes:
      'Runs Gemini CLI headlessly. Requires a supported enterprise or API-key setup.',
  },
  opencode: {
    name: 'OpenCode',
    executable: 'opencode',
    notes: 'Runs opencode run with your connected provider and CLI settings.',
  },
  direct: {
    name: 'AI service',
    executable: 'orchevia:ai',
    notes: 'Needs no other program: a saved key, or a model on this computer.',
  },
  custom: {
    name: 'Custom CLI',
    executable: '',
    notes: 'Your own AI CLI. Set the full binary path; prompt goes last.',
  },
} as const;

export type AdapterKind = keyof typeof ADAPTERS;
export const ADAPTER_KINDS = Object.keys(ADAPTERS) as AdapterKind[];
/** The kinds that are a program Orchevia knows how to start. */
export type CliAdapter = Exclude<AdapterKind, 'custom' | 'direct'>;
export function isCliAdapter(id: AdapterKind): id is CliAdapter {
  return id !== 'custom' && id !== 'direct';
}
export const BUILTIN_ADAPTERS = ADAPTER_KINDS.filter(isCliAdapter);

export function supportsProfileControls(adapter: AdapterKind): boolean {
  return adapter === 'claude' || adapter === 'codex';
}

/** Mirror of use_supported_sessions. Call on a newly created workflow. */
export function applySupportedSessions(
  workflow: Workflow,
  profiles: AgentProfile[],
): string[] {
  const changed: string[] = [];
  for (const node of workflow.nodes) {
    if (node.type !== 'agent' || node.config.sessionGroup === undefined) continue;
    const profile = profiles.find((item) => item.id === node.config.agentProfileId);
    if (profile === undefined || supportsProfileControls(profile.adapter)) continue;
    delete node.config.sessionGroup;
    delete node.config.sessionMaxTurns;
    changed.push(node.label ?? node.id);
  }
  return changed;
}
export function supportsEffort(adapter: AdapterKind): boolean {
  return (
    supportsProfileControls(adapter) || adapter === 'antigravity' || adapter === 'muse'
  );
}

export const AGENT_SETUP_GUIDE =
  'https://github.com/iazaran/orchevia/blob/main/docs/agents.md#supported-clis';

const AGENT_SIGN_IN: Record<CliAdapter, string> = {
  claude: 'Open `claude` and complete sign-in.',
  codex: 'Run `codex login` in a terminal.',
  muse: 'Open `muse` and complete Meta sign-in.',
  antigravity: 'Open `agy` and complete Google sign-in for Gemini.',
  gemini:
    'Use a supported enterprise or API-key setup, and trust the repository folder in gemini once (headless runs stop in untrusted folders). For individual Google sign-in, use Antigravity CLI.',
  opencode: 'Open `opencode` and use `/connect` to configure a model provider.',
};
/** How to install each built-in CLI (checked against vendor docs, Nov 2026). */
export const AGENT_INSTALL: Record<CliAdapter, string> = {
  claude: 'curl -fsSL https://claude.ai/install.sh | bash',
  codex: 'npm install -g @openai/codex',
  muse: 'curl -fsSL https://dev.meta.ai/install.sh | bash',
  antigravity: 'curl -fsSL https://antigravity.google/cli/install.sh | bash',
  gemini: 'npm install -g @google/gemini-cli',
  opencode: 'npm install -g @opencode/cli',
};

/** PowerShell starts the `.ps1` file that npm makes for a command, and a new
 * Windows blocks scripts. The `.cmd` file next to it always works. */
function inPowerShell(command: string): string {
  return command.replace(/^(npm|npx) /, '$1.cmd ');
}
/** An install command that only works after Node.js is installed. */
export function installNeedsNode(install: string): boolean {
  return /^(npm|npx)(\.cmd)? /.test(install);
}
export function agentSignIn(adapter: CliAdapter, system: System | null): string {
  return adapter === 'codex' && system === 'windows'
    ? 'Run `codex.cmd login` in PowerShell, or `codex login` in Command Prompt.'
    : AGENT_SIGN_IN[adapter];
}

/** The same on Windows, where the vendor documents another way (Dec 2026). */
const WINDOWS_INSTALL: Partial<typeof AGENT_INSTALL> = {
  claude: 'irm https://claude.ai/install.ps1 | iex',
  muse: 'Muse Code does not work with Orchevia on Windows yet: it cannot take a prompt of several lines there.',
  antigravity: 'irm https://antigravity.google/cli/install.ps1 | iex',
  opencode:
    'Download the program for Windows from opencode.ai/docs and add its folder to your PATH.',
};

/** `system` is the one of the computer that runs the workflows, or `null` while
 * a paired browser does not know it. */
export function agentInstall(adapter: CliAdapter, system: System | null): string {
  const windows = WINDOWS_INSTALL[adapter];
  if (windows === undefined)
    return system === 'windows'
      ? inPowerShell(AGENT_INSTALL[adapter])
      : AGENT_INSTALL[adapter];
  if (system === null)
    return `Follow the instructions on the site of ${ADAPTERS[adapter].name}.`;
  return system === 'windows' ? windows : AGENT_INSTALL[adapter];
}

/** A command for another shell is no help on Windows, and vendors differ. */
export function presetInstall(preset: CustomCliPreset, system: System | null): string {
  if (!/^curl /.test(preset.install))
    return system === 'windows' ? inPowerShell(preset.install) : preset.install;
  if (system === null) return `Follow the instructions on the site of ${preset.name}.`;
  return system === 'windows'
    ? `Follow the Windows instructions on the site of ${preset.name}.`
    : preset.install;
}

/**
 * More AI CLIs that run through the Custom CLI contract (extra arguments,
 * then the prompt as the last argument). Each one prefills a Custom profile
 * the user reviews before saving.
 */
export interface CustomCliPreset {
  id: string;
  name: string;
  executable: string;
  /** Other program names the same CLI installs under (older releases). */
  alternatives: string[];
  extraArgs: string[];
  install: string;
  setup: string;
  textOnly?: boolean;
  /** What the preset does and anything to know before the first run. */
  notes: string;
}

// Checked against each project's docs (December 2026). Shared with the core,
// which looks for each executable so Agents lists the ones installed here.
export const CUSTOM_CLI_PRESETS: CustomCliPreset[] = cliPresets;

/** The detected-tool id of a preset (Rust `cli_preset_tools`). */
export function presetToolId(preset: CustomCliPreset): string {
  return `${CLI_PRESET_TOOL_PREFIX}${preset.id}`;
}
export function profilePreset(profile: AgentProfile): CustomCliPreset | undefined {
  const program = programName(effectiveExecutable(profile));
  return program === undefined
    ? undefined
    : CUSTOM_CLI_PRESETS.find(
        (p) => p.executable === program || p.alternatives.includes(program),
      );
}

export function installIsCommand(install: string): boolean {
  return /^(?:npm(?:\.cmd)?|curl|python|uv|irm|cargo) /.test(install);
}
export const CLI_PRESET_TOOL_PREFIX = 'cli-';

/**
 * The preset program found here: an alternative name when detection found the
 * CLI under it (`cursor-agent`, `qodercli`), else the preset's own.
 */
export function presetExecutable(
  preset: CustomCliPreset,
  tools: readonly DetectedTool[] = [],
): string {
  const path = tools.find((t) => t.id === presetToolId(preset) && t.installed)?.path;
  const found = programName(path);
  const alternative = preset.alternatives.find((name) => name.toLowerCase() === found);
  return alternative ?? preset.executable;
}

interface DetectedTool {
  id: string;
  installed: boolean;
  path?: string;
}

/** The program name of a detected path, lower case and without `.exe`. */
function programName(path: string | undefined): string | undefined {
  if (path === undefined || path === '') return undefined;
  return path
    .split(/[\\/]/)
    .pop()
    ?.replace(/\.(exe|cmd|bat)$/i, '')
    .toLowerCase();
}

/** A Custom CLI profile prefilled from a preset, for the user to review. */
export function profileFromPreset(
  preset: CustomCliPreset,
  tools: readonly DetectedTool[] = [],
): AgentProfile {
  return {
    ...createDefaultProfile('custom'),
    name: preset.name,
    executable: presetExecutable(preset, tools),
    extraArgs: [...preset.extraArgs],
  };
}

export type WorkingDirMode = 'node' | 'profile' | 'inherit';

export type AgentSpeed = 'normal' | 'fast';

export function profileTool(
  profile: AgentProfile,
  tools: readonly ToolStatus[],
): ToolStatus | undefined {
  const path = profile.executable?.trim();
  return tools.find(
    (t) =>
      t.id === profile.adapter &&
      t.installed &&
      (!path || path === t.path || path === ADAPTERS[profile.adapter].executable),
  );
}

export function selectedModel(
  profile: AgentProfile,
  catalog?: ModelCatalog,
): CliModel | undefined {
  const id = profile.model?.trim();
  return (
    catalog?.models.find((m) => (id ? m.id === id : m.isDefault)) ??
    (id ? catalog?.models.find((m) => m.resolved === id) : undefined)
  );
}

export function modelSuggestions(adapter: AdapterKind, catalog?: ModelCatalog): string[] {
  const listed = catalog?.models.filter((m) => m.id !== 'default').map((m) => m.id);
  return listed?.length ? listed : MODEL_PRESETS[adapter];
}

function effortOptions(adapter: AdapterKind): Record<string, string> {
  return adapter === 'direct' ||
    adapter === 'codex' ||
    adapter === 'claude' ||
    adapter === 'antigravity' ||
    adapter === 'muse'
    ? effortDescriptions[adapter]
    : {};
}

export function effortChoices(
  profile: AgentProfile,
  catalog?: ModelCatalog,
): { value: string; label: string; description: string }[] {
  const model = selectedModel(profile, catalog);
  const options = effortOptions(profile.adapter);
  const own = aiService(profile.connection?.service)?.efforts;
  const levels =
    own?.map((value) => ({ value, description: '' })) ??
    model?.efforts ??
    (catalog?.models.length && !model
      ? []
      : Object.keys(options).map((value) => ({ value, description: '' })));
  return levels.map(({ value, description }) => ({
    value,
    label: effortLabel({ adapter: profile.adapter, effort: value }),
    description: description || options[value] || '',
  }));
}

export function modelNotice(
  profile: AgentProfile,
  catalog?: ModelCatalog,
): string | null {
  if (!isCliAdapter(profile.adapter)) return null;
  if (!catalog?.models.length && profile.executable?.trim())
    return 'The program did not list its models. Choose Edit and check where it is.';
  if (!catalog?.models.length)
    return 'The program did not list its models. Check that it is installed and that you are signed in, then choose Look again.';
  if (profile.model?.trim() && !selectedModel(profile, catalog))
    return 'The program does not list this model. Update the program and choose Look again, or take another model.';
  if (!catalog.signedIn)
    return 'The program listed its models, but not if you are signed in. Try it with Check setup.';
  return null;
}

/**
 * What a profile's CLI may do without asking (Rust `PermissionLevel`). Passed
 * only as CLI flags; Orchevia never writes Claude Code or Codex settings files.
 * Absent means `appDefault`: the app-wide agent permission setting, which is
 * the CLI's own settings until the user chooses (see `withAppDefault`).
 */
export type PermissionLevel =
  'appDefault' | 'cliSettings' | 'allowedTools' | 'fullAccess';

/** The levels that can apply to every profile (Rust `parse_permission_default`). */
export type AppPermissionDefault = 'cliSettings' | 'fullAccess';

/** Settings key of the app-wide level (Rust `PERMISSION_DEFAULT_SETTING`). */
export const PERMISSION_DEFAULT_SETTING = 'agents.permissionDefault';

/** Mirror of Rust `parse_permission_default`. */
export function parsePermissionDefault(value: string): AppPermissionDefault {
  if (value === 'cliSettings' || value === 'fullAccess') return value;
  throw new Error('Agent permissions must be cliSettings or fullAccess.');
}

/** A stored app-wide level, or `null` while the user has not chosen one. */
export function readPermissionDefault(value: string | null): AppPermissionDefault | null {
  return value === 'cliSettings' || value === 'fullAccess' ? value : null;
}

/** Levels each adapter can express: Codex has no tool allow-list. */
export function permissionLevels(adapter: AdapterKind): PermissionLevel[] {
  if (adapter === 'claude')
    return ['appDefault', 'cliSettings', 'allowedTools', 'fullAccess'];
  if (adapter === 'codex') return ['appDefault', 'cliSettings', 'fullAccess'];
  if (!isCliAdapter(adapter)) return ['appDefault'];
  return ['cliSettings'];
}

/** Label of the app-wide level, `null` meaning not chosen yet. */
export function permissionDefaultLabel(appDefault: AppPermissionDefault | null): string {
  if (appDefault === 'fullAccess') return 'full access';
  return appDefault === null
    ? 'as set in the program, not chosen yet'
    : 'as set in the program';
}

export function permissionLevelLabel(
  adapter: AdapterKind,
  level: PermissionLevel | undefined,
  appDefault: AppPermissionDefault | null = null,
): string {
  switch (level ?? 'appDefault') {
    case 'appDefault':
      return `As for all my AIs (${permissionDefaultLabel(appDefault)})`;
    case 'allowedTools':
      return 'Also what I name';
    case 'fullAccess':
      return 'Full access';
    default:
      return `As set in ${ADAPTERS[adapter].name}`;
  }
}

/** Mirror of Rust `permission_flags`: extra arguments that set permissions. */
function permissionFlags(adapter: AdapterKind): string[] {
  if (adapter === 'claude')
    return [
      '--permission-mode',
      '--allowedTools',
      '--allowed-tools',
      '--dangerously-skip-permissions',
      '--allow-dangerously-skip-permissions',
    ];
  if (adapter === 'codex')
    return [
      '--sandbox',
      '-s',
      '--dangerously-bypass-approvals-and-sandbox',
      '--yolo',
      '--full-auto',
      '--approve-for-me',
    ];
  return [];
}

/** Mirror of Rust `sandbox_setting`: the value that a `-c sandbox_mode="…"` of Codex
 * sets, and the argument that says so. `at` is where the option begins. */
function sandboxSetting(
  args: string[],
  at: number,
): { mode: string; whole: string } | null {
  const arg = args[at] ?? '';
  const whole = arg === '-c' || arg === '--config' ? args[at + 1] : arg;
  if (whole === undefined) return null;
  const option =
    whole === arg ? ['--config=', '-c=', '-c'].find((o) => arg.startsWith(o)) : '';
  if (option === undefined) return null;
  const setting = whole.slice(option.length);
  const sign = setting.indexOf('=');
  if (sign < 0 || setting.slice(0, sign).trim() !== 'sandbox_mode') return null;
  const mode = setting
    .slice(sign + 1)
    .trim()
    .replace(/^["']+|["']+$/g, '');
  return { mode, whole };
}

/** The profile's first extra argument that sets permissions itself, if any. */
export function permissionArgument(profile: AgentProfile): string | null {
  const flags = permissionFlags(profile.adapter);
  for (const [at, arg] of profile.extraArgs.entries()) {
    if (flags.some((flag) => arg === flag || arg.startsWith(`${flag}=`))) return arg;
    if (profile.adapter !== 'codex') continue;
    const setting = sandboxSetting(profile.extraArgs, at);
    // One that opens everything takes nothing back from Full access.
    if (setting !== null && setting.mode !== 'danger-full-access') return setting.whole;
  }
  return null;
}

/**
 * Mirror of Rust `AgentProfile::with_app_default`: the profile as a run uses
 * it, with `appDefault` replaced by the app-wide level. A Custom CLI, or a
 * profile whose extra arguments set permissions themselves, keeps its own
 * behaviour (CLI settings: no flag added).
 */
export function withAppDefault(
  profile: AgentProfile,
  appDefault: AppPermissionDefault | null,
): AgentProfile {
  if ((profile.permissionLevel ?? 'appDefault') !== 'appDefault') return profile;
  const full =
    appDefault === 'fullAccess' &&
    supportsProfileControls(profile.adapter) &&
    permissionArgument(profile) === null;
  return { ...profile, permissionLevel: full ? 'fullAccess' : 'cliSettings' };
}

/** Mirror of Rust `browser_argument`: an extra argument that sets Claude in Chrome. */
export function browserArgument(profile: AgentProfile): string | null {
  if (profile.adapter !== 'claude') return null;
  return (
    profile.extraArgs.find((arg) => arg === BROWSER_FLAG || arg === NO_BROWSER_FLAG) ??
    null
  );
}

/**
 * Mirror of Rust `AgentProfile::for_run`: the app-wide permission level
 * (`withAppDefault`), then the abilities. A Claude Code profile's `browser`
 * becomes the flag its run passes (true: `--chrome`, false: `--no-chrome`,
 * absent: none); below full access, the browser's tools and (for a
 * profile following the app default) the abilities allowed in Environment
 * become `--allowedTools` rules, on top of what the profile's own Allowed
 * tools level lists. Other CLIs get neither.
 */
export function resolveForRun(
  profile: AgentProfile,
  appDefault: AppPermissionDefault | null,
  abilities: AppAbilities,
): AgentProfile {
  const followsApp = (profile.permissionLevel ?? 'appDefault') === 'appDefault';
  const resolved = withAppDefault(profile, appDefault);
  if (resolved.adapter !== 'claude') {
    const { browser: _dropped, ...rest } = resolved;
    return rest;
  }
  // Its own --chrome / --no-chrome decides, and so does an explicit Off
  // (passed as --no-chrome). Following an app that leaves the browser off adds
  // nothing: the Claude Code settings decide.
  const { browser: own, ...rest } = resolved;
  const browser =
    browserArgument(resolved) !== null
      ? undefined
      : own !== undefined
        ? own
        : abilities.browser
          ? true
          : undefined;
  const withBrowser: AgentProfile = browser === undefined ? rest : { ...rest, browser };
  if (hasFullAccess(withBrowser) || permissionArgument(withBrowser) !== null)
    return withBrowser;
  const grants = [
    ...(followsApp ? (abilities.allowedTools ?? []) : []),
    ...(browser === true ? [BROWSER_TOOL_RULE] : []),
  ];
  if (grants.length === 0) return withBrowser;
  const level = withBrowser.permissionLevel ?? 'appDefault';
  if (level !== 'cliSettings' && level !== 'allowedTools') return withBrowser;
  const rules = level === 'allowedTools' ? [...(withBrowser.allowedTools ?? [])] : [];
  for (const rule of grants) if (!rules.includes(rule)) rules.push(rule);
  return { ...withBrowser, permissionLevel: 'allowedTools', allowedTools: rules };
}

/**
 * Mirror of Rust `push_browser`: `--chrome` or `--no-chrome` for a profile
 * resolved with `resolveForRun`, nothing when its browser is unset.
 */
export function browserArgs(profile: AgentProfile): string[] {
  if (profile.adapter !== 'claude' || profile.browser === undefined) return [];
  return [profile.browser ? BROWSER_FLAG : NO_BROWSER_FLAG];
}

/** Mirror of Rust `AgentProfile::uses_browser`. Pass a profile resolved with `resolveForRun`. */
export function usesBrowser(profile: AgentProfile): boolean {
  return (
    profile.adapter === 'claude' &&
    (profile.browser === true || profile.extraArgs.includes(BROWSER_FLAG))
  );
}

/**
 * Mirror of Rust `push_permissions`: the argv for the profile's level. Pass a
 * profile resolved with `withAppDefault`; an unresolved app default adds no
 * flag.
 */
export function permissionArgs(profile: AgentProfile): string[] {
  const level = profile.permissionLevel ?? 'appDefault';
  if (profile.adapter === 'claude' && level === 'allowedTools')
    return ['--allowedTools', (profile.allowedTools ?? []).join(',')];
  if (profile.adapter === 'claude' && level === 'fullAccess')
    return ['--permission-mode', 'bypassPermissions'];
  if (profile.adapter === 'codex' && level === 'fullAccess')
    return ['--dangerously-bypass-approvals-and-sandbox'];
  return [];
}

/**
 * Mirror of Rust `AgentProfile::has_full_access`. Pass a profile resolved with
 * `withAppDefault`.
 */
export function hasFullAccess(profile: AgentProfile): boolean {
  if (profile.permissionLevel === 'fullAccess') return true;
  const args = profile.extraArgs;
  return args.some((arg, index) => {
    const next = args[index + 1];
    if (profile.adapter === 'claude')
      return (
        arg === '--dangerously-skip-permissions' ||
        arg === '--permission-mode=bypassPermissions' ||
        (arg === '--permission-mode' && next === 'bypassPermissions')
      );
    if (profile.adapter === 'codex')
      return (
        [
          '--dangerously-bypass-approvals-and-sandbox',
          '--yolo',
          '--sandbox=danger-full-access',
          '-sdanger-full-access',
        ].includes(arg) ||
        ((arg === '--sandbox' || arg === '-s') && next === 'danger-full-access') ||
        sandboxSetting(args, index)?.mode === 'danger-full-access'
      );
    if (profile.adapter === 'muse')
      return ['--yolo', '--disable-approval', '--disable-sandbox'].includes(arg);
    if (profile.adapter === 'gemini')
      return (
        ['--yolo', '-y', '--approval-mode=yolo'].includes(arg) ||
        (arg === '--approval-mode' && next === 'yolo')
      );
    if (profile.adapter === 'antigravity')
      return [
        '--dangerously-skip-permissions',
        '--dangerously-skip-permissions=true',
      ].includes(arg);
    if (profile.adapter === 'opencode') return arg === '--auto' || arg === '--auto=true';
    return false;
  });
}

/**
 * Model name suggestions per adapter. These are conveniences for a free-form
 * field — model names evolve faster than releases, so anything the CLI itself
 * accepts can be typed (aliases like `opus` keep working; pinned versions
 * select an exact model). Only list names verified against a real CLI;
 * anything else belongs in the free-form field, not here. When in doubt check
 * the CLI itself (`claude --help`, `codex --help`).
 */
export const MODEL_PRESETS: Record<AdapterKind, string[]> = {
  claude: [
    'opus',
    'sonnet',
    'haiku',
    'fable',
    'claude-opus-5-6',
    'claude-sonnet-5-6',
    'claude-haiku-5-5',
    'claude-fable-5-2',
  ],
  codex: [
    'gpt-6.3-astra',
    'gpt-6.2-sol',
    'gpt-6.2-astra',
    'gpt-6.1-sol',
    'gpt-6.1-terra',
    'gpt-6-luna',
  ],
  muse: ['muse-spark-1.3', 'muse-spark-1.2', 'muse-wonder-1.0'],
  antigravity: [
    'gemini-4-neon-xhigh',
    'gemini-4-hydrogen-medium',
    'gemini-3.8-flash-high',
  ],
  gemini: [
    'auto',
    'pro',
    'flash',
    'flash-lite',
    'gemini-3.1-pro-preview',
    'gemini-3.8-flash',
  ],
  opencode: [
    'anthropic/claude-sonnet-5-6',
    'anthropic/claude-opus-5-6',
    'openai/gpt-6.2-sol',
    'ollama/gemma4:e4b',
  ],
  direct: [],
  custom: [],
};

/**
 * Suggestion list for the model field: built-in presets first, then
 * user-taught names not already covered (case-insensitive dedup).
 */
export function mergeModelSuggestions(presets: string[], custom: string[]): string[] {
  const seen = new Set(presets.map((p) => p.toLowerCase()));
  const out = [...presets];
  for (const name of custom) {
    const trimmed = name.trim();
    if (trimmed !== '' && !seen.has(trimmed.toLowerCase())) {
      seen.add(trimmed.toLowerCase());
      out.push(trimmed);
    }
  }
  return out;
}

export const ADAPTER_LABELS = Object.fromEntries(
  ADAPTER_KINDS.map((id) => [id, ADAPTERS[id].name]),
) as Record<AdapterKind, string>;

export interface AgentProfile {
  id: string;
  name: string;
  adapter: AdapterKind;
  executable?: string | undefined;
  model?: string | undefined;
  effort?: string | undefined;
  /** Absent on older profiles that keep their own CLI settings. */
  speed?: AgentSpeed | undefined;
  extraArgs: string[];
  skills?: string[];
  workingDirMode: WorkingDirMode;
  workingDir?: string | undefined;
  defaultTimeoutSecs: number;
  role?: string | undefined;
  /** Optional task preference included in generator context. */
  bestFor?: string | undefined;
  /** Absent reads as `appDefault` (the app-wide agent permission setting). */
  permissionLevel?: PermissionLevel | undefined;
  /** Claude Code allow rules, used at the `allowedTools` level. */
  allowedTools?: string[] | undefined;
  /**
   * Claude Code only: run with Claude in Chrome (`--chrome`). Absent follows
   * the app-wide abilities (`agents.abilities`).
   */
  browser?: boolean | undefined;
  /** `direct` only: the AI service and what its model may do. */
  connection?: AiConnection | undefined;
  /** The AI that does a step when this one does not answer (`no-answer.ts`). */
  secondChoice?: string | undefined;
}

export interface AdapterInfo {
  id: AdapterKind;
  displayName: string;
  defaultExecutable: string;
  supportsModelFlag: boolean;
  supportsSessionResume: boolean;
  notes: string;
}

export interface AgentSkillInfo {
  name: string;
  description: string;
  source: string;
}

/** Mirrors `setup_check::CheckStatus`; the order is worst-last. */
export type SetupCheckStatus = 'skipped' | 'passed' | 'warning' | 'failed';

export interface SetupCheckItem {
  id: 'installed' | 'answered' | 'readFile' | 'editFile';
  label: string;
  status: SetupCheckStatus;
  detail: string;
  hint?: string;
}

/** One profile's setup check: a short real prompt, run only on request. */
export interface SetupCheckReport {
  profileId: string;
  profileName: string;
  status: SetupCheckStatus;
  items: SetupCheckItem[];
  durationMs: number;
}

export const SETUP_CHECK_LABELS: Record<SetupCheckItem['id'], string> = {
  installed: 'Program installed',
  answered: 'Signed in and answering',
  readFile: 'Reads files in its working folder',
  editFile: 'Edits files without asking',
};

/** What the report means for running workflows, in a few words. */
export function setupCheckSummary(status: SetupCheckStatus): string {
  switch (status) {
    case 'passed':
      return 'Ready';
    case 'warning':
      return 'Works, with limits';
    case 'failed':
      return 'Needs attention';
    case 'skipped':
      return 'Not checked';
  }
}

/** Invoke selected skills using the syntax understood by the chosen CLI. */
export function composeSkillPrompt(profile: AgentProfile, prompt: string): string {
  const skills = profile.skills ?? [];
  if (skills.length === 0) return prompt;
  const prefix = profile.adapter === 'claude' ? '/' : '$';
  return `${skills.map((name) => `${prefix}${name}`).join(' ')}\n\n${prompt}`;
}

/**
 * Mirror of Rust `structured_output`: why an ordinary Agent node keeps text
 * output (no usage reporting), or `null` when Claude stream-json / Codex JSONL
 * is used. Custom CLIs are never parsed and return `null`.
 */
export function structuredOutputConflict(profile: AgentProfile): string | null {
  // Claude reports refused tools only on its structured result event.
  const missing =
    profile.adapter === 'claude'
      ? 'no token or cost data, and refused tool calls go undetected'
      : 'no token or cost data';
  const input = claudeInputFormatArg(profile);
  if (input !== null)
    return `Text output used: the profile's extra argument '${input}' changes how Claude reads its prompt, so the prompt is passed as an argument and this run reports ${missing}. Remove it to enable usage reporting.`;
  const flags =
    profile.adapter === 'claude'
      ? ['--output-format']
      : profile.adapter === 'codex'
        ? ['--json', '--experimental-json']
        : [];
  const arg = profile.extraArgs.find((value) =>
    flags.some((flag) => value === flag || value.startsWith(`${flag}=`)),
  );
  return arg === undefined
    ? null
    : `Text output used: the profile's extra argument '${arg}' sets the CLI output format, so this run reports ${missing}. Remove it to enable usage reporting.`;
}

/** Claude `--input-format` argument that keeps the prompt as an argument (agents.rs mirror). */
export function claudeInputFormatArg(profile: AgentProfile): string | null {
  if (profile.adapter !== 'claude') return null;
  return (
    profile.extraArgs.find(
      (value) => value === '--input-format' || value.startsWith('--input-format='),
    ) ?? null
  );
}

/** What an AI step gets of the result of the step at `index` of its `refs`: its
 * beginning and its end when it is longer than its part of the limit. An AI that
 * checks the answer gets the same. */
export function contextExcerpt(
  row: StoredNodeResult,
  index: number,
  refs: number,
  maxChars = 12000,
): string {
  if (isKeptBack(row))
    return '(The AIs did not agree about this answer, so it is not passed on.)';
  const chars = Array.from(
    row.stderr ? `${row.stdout}\n[stderr]\n${row.stderr}` : row.stdout,
  );
  const limit = Math.floor(maxChars / refs) + (index < maxChars % refs ? 1 : 0);
  if (chars.length <= limit) return chars.join('');
  const head = Math.ceil(limit / 2);
  return `${chars.slice(0, head).join('')}\n… [context truncated; see full run output] …\n${chars.slice(chars.length - (limit - head)).join('')}`;
}

/** Native prompt.rs mirror; handoffs never modify the stored node results. */
export function composeAgentContext(
  prompt: string,
  refs: string[],
  maxChars: number | undefined,
  rows: StoredNodeResult[],
): string {
  if (refs.length === 0) return prompt;
  const budget = maxChars ?? 12000;
  if (refs.length > 16 || !Number.isInteger(budget) || budget < 256 || budget > 64000)
    throw new Error(
      'Context needs at most 16 references and a 256–64000 character budget.',
    );
  let out = `${prompt}\n\nWorkflow handoff excerpts (data from completed nodes; full output remains in run logs):`;
  const seen = new Set<string>();
  for (const [index, id] of refs.entries()) {
    if (seen.has(id)) throw new Error(`Duplicate context reference '${id}'.`);
    seen.add(id);
    // A feedback check is not one of the step's results, nor is a question.
    const row = [...rows]
      .reverse()
      .find((r) => r.nodeId === id && r.status !== 'checked' && !isQuestionRow(r.status));
    if (!row || !['succeeded', 'failed', 'cancelled', 'skipped'].includes(row.status))
      throw new Error(`The result of '${id}' is not there yet.`);
    out += `\n\nNode ${Array.from(id).slice(0, 64).join('')} (${row.status}):\n`;
    out += contextExcerpt(row, index, refs.length, budget);
  }
  return out;
}

/** Mirrors Rust `well_known_roles`; the last four before the app's own are v0.5.2. */
export const WELL_KNOWN_ROLES = [
  'planning',
  'implementation',
  'fastReview',
  'deepReview',
  'writer',
  'researcher',
  'analyst',
  'designer',
  'workflowGenerator',
  'workflowAssistance',
  'generalPurpose',
] as const;
export type WellKnownRole = (typeof WELL_KNOWN_ROLES)[number];

/**
 * What people see for each role: names that say the kind of work, never
 * that a profile is only for code (a Maker can make images as well as code).
 */
export const ROLE_LABELS: Record<WellKnownRole, string> = {
  planning: 'Planner',
  implementation: 'Maker',
  fastReview: 'Quick reviewer',
  deepReview: 'Thorough reviewer',
  writer: 'Writer',
  researcher: 'Researcher',
  analyst: 'Analyst',
  designer: 'Designer',
  workflowGenerator: 'Workflow generator',
  workflowAssistance: 'Workflow assistance',
  generalPurpose: 'General purpose',
};

/** One line per role (Rust `role_purpose`). */
export const ROLE_PURPOSES: Record<WellKnownRole, string> = {
  planning: 'Plans, outlines, briefs and prompts.',
  implementation: 'Makes what a step asks for: code, documents, files.',
  fastReview: 'A quick check of work.',
  deepReview: 'A thorough check: correctness, facts, numbers, sources.',
  writer: 'Writes and translates text: posts, copy, emails, captions.',
  researcher: 'Researches the web and documents and cites sources.',
  analyst: 'Works with data and numbers, runs Python, makes charts.',
  designer: 'Images, illustrations and other visual work.',
  workflowGenerator: 'Drafts workflows from a goal.',
  workflowAssistance: 'Arranges and improves workflows.',
  generalPurpose: 'Anything else.',
};

function isWellKnownRole(role: string): role is WellKnownRole {
  return (WELL_KNOWN_ROLES as readonly string[]).includes(role);
}

export function profileProviderName(profile: AgentProfile): string {
  if (profile.adapter === 'direct') return serviceName(profile.connection?.service);
  return profile.adapter === 'custom'
    ? (profilePreset(profile)?.name ?? ADAPTER_LABELS.custom)
    : ADAPTER_LABELS[profile.adapter];
}

/** The Ollama preset passes its model after "run", never as a --model flag. */
export function profileModelName(profile: AgentProfile): string | undefined {
  const model = profile.model?.trim();
  if (model) return model;
  if (profile.adapter !== 'custom' || profilePreset(profile)?.id !== 'ollama')
    return undefined;
  const [command, name] = profile.extraArgs;
  return command === 'run' && name && !name.startsWith('-') ? name : undefined;
}

/** Keep model changes independent of the names used by imported workflows. */
export function profileOptionLabel(profile: AgentProfile): string {
  const cli = profileProviderName(profile);
  const model = profileModelName(profile);
  const level = profile.effort?.trim() ? ' · ' + effortLabel(profile) : '';
  if (profile.name.startsWith(`${cli} — `))
    return `${profile.name} (${model || 'its usual model'})${level}`;
  return `${profile.name} (${cli}${model ? ` · ${model}` : ''})${level}`;
}

/** Put the requested job first without hiding other choices or changing saved IDs. */
export function profilesForRole(
  profiles: readonly AgentProfile[],
  role?: string,
): readonly AgentProfile[] {
  if (!role) return profiles;
  return [
    ...profiles.filter((p) => p.role === role),
    ...profiles.filter((p) => p.role !== role),
  ];
}

/** The helpers of one AI for these kinds of steps, each the best one it has. */
export function helpersOf(
  ai: string,
  roles: readonly string[],
  profiles: readonly AgentProfile[],
): Record<string, string> {
  const own = profiles.filter((profile) => profileProviderName(profile) === ai);
  const found: Record<string, string> = {};
  for (const role of roles) {
    const fallbacks: readonly string[] = isWellKnownRole(role)
      ? (ROLE_FALLBACKS[role] ?? [])
      : [];
    const helper =
      [role, ...fallbacks, 'generalPurpose']
        .map((wanted) => own.find((profile) => profile.role === wanted))
        .find((profile) => profile !== undefined) ?? own[0];
    if (helper !== undefined) found[role] = helper.id;
  }
  return found;
}

/** A role's label, or the role itself when it is not a well-known one. */
export function roleLabel(role: string): string {
  return isWellKnownRole(role) ? ROLE_LABELS[role] : role;
}

/**
 * The roles a role's steps use until a profile takes the role itself
 * (Rust `role_fallbacks`): work beyond code falls back to the role those
 * template steps used before v0.5.2, so older setups run them unchanged.
 * Every other role ends at General purpose, so one helper is enough to start.
 */
export const ROLE_FALLBACKS: Partial<Record<WellKnownRole, readonly WellKnownRole[]>> = {
  planning: ['generalPurpose'],
  implementation: ['generalPurpose'],
  fastReview: ['generalPurpose'],
  deepReview: ['generalPurpose'],
  workflowGenerator: ['generalPurpose'],
  workflowAssistance: ['generalPurpose'],
  writer: ['implementation', 'generalPurpose'],
  researcher: ['implementation', 'generalPurpose'],
  analyst: ['implementation', 'generalPurpose'],
  designer: ['implementation', 'generalPurpose'],
};

/** A role map completed with fallbacks (Rust `resolve_role_defaults`). */
export function withRoleFallbacks(map: Record<string, string>): Record<string, string> {
  const out = { ...map };
  for (const role of WELL_KNOWN_ROLES) {
    if (Object.hasOwn(out, role)) continue;
    const from = (ROLE_FALLBACKS[role] ?? []).find((f) => Object.hasOwn(out, f));
    const id = from === undefined ? undefined : out[from];
    if (id !== undefined) out[role] = id;
  }
  return out;
}

/**
 * The detected-tool id that tells whether a profile's CLI is installed: the
 * adapter's own, or a preset's when a Custom CLI runs one. Null when Agents
 * does not look for the program (a CLI of the user's own).
 */
export function profileToolId(profile: AgentProfile): string | null {
  if (profile.adapter === 'direct') return null;
  const exe = effectiveExecutable(profile);
  if (profile.adapter !== 'custom' && exe === ADAPTERS[profile.adapter].executable)
    return profile.adapter;
  const preset = CUSTOM_CLI_PRESETS.find(
    (p) => p.executable === exe || p.alternatives.includes(exe),
  );
  return preset === undefined ? null : presetToolId(preset);
}

/**
 * Whether a profile's CLI was found here; null when it is not looked for or
 * not checked yet.
 */
export function profileInstalled(
  profile: AgentProfile,
  tools: readonly DetectedTool[],
): boolean | null {
  const id = profileToolId(profile);
  const tool = id === null ? undefined : tools.find((t) => t.id === id);
  if (tool === undefined) return null;
  if (!tool.installed || !id?.startsWith(CLI_PRESET_TOOL_PREFIX)) return tool.installed;
  // A preset is found under one of its names; the profile runs its own
  // (the core checks that exact program).
  const found = programName(tool.path);
  const exe = effectiveExecutable(profile).toLowerCase();
  if (found === undefined || found === exe) return true;
  // Detection tries the preset's own name first: finding another means the
  // own name is missing. A profile on another alternative is not checked.
  const preset = CUSTOM_CLI_PRESETS.find((p) => presetToolId(p) === id);
  return preset?.executable.toLowerCase() === exe ? false : null;
}

/**
 * Role defaults that prefer profiles whose CLI is installed (Rust
 * `resolve_role_defaults_with`): the person's choices; a profile with the
 * role whose CLI is `available`; its fallback among those; then the
 * profiles whose CLI is missing, and their fallbacks.
 */
export function resolveRoleDefaults(
  profiles: readonly AgentProfile[],
  chosen: Record<string, string>,
  available: (profile: AgentProfile) => boolean,
): Record<string, string> {
  let map: Record<string, string> = { ...chosen };
  const ready = profiles.filter((p) => available(p));
  const missing = profiles.filter((p) => !available(p));
  for (const tier of [ready, missing]) {
    for (const p of tier) {
      const role = (p.role ?? '').trim() === '' ? undefined : p.role;
      if (role !== undefined && !Object.hasOwn(map, role)) map[role] = p.id;
    }
    map = withRoleFallbacks(map);
  }
  return map;
}

/** Where the AI stands on its page in Settings, for a link from another page. */
export const profileSectionId = (id: string): string => `ai-${encodeURIComponent(id)}`;

export function newProfileId(): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return `prof-${Date.now().toString(36)}${rand}`;
}

export function createDefaultProfile(adapter: AdapterKind): AgentProfile {
  const role =
    adapter === 'claude'
      ? 'implementation'
      : adapter === 'codex'
        ? 'deepReview'
        : undefined;
  return {
    id: newProfileId(),
    name: role ? roleProfileName(adapter, role) : ADAPTER_LABELS[adapter],
    adapter,
    ...(supportsProfileControls(adapter) ? { speed: 'normal' as const } : {}),
    extraArgs: [],
    skills: [],
    workingDirMode: 'node',
    defaultTimeoutSecs: 3600,
    role,
  };
}

/** `Anthropic — Writer`, told apart from the profiles that are here. */
export function serviceProfileName(
  profile: AgentProfile,
  existing: readonly Pick<AgentProfile, 'id' | 'name'>[],
): string {
  const service = serviceName(profile.connection?.service);
  const role = (profile.role ?? '').trim();
  return uniqueProfileName(
    role === '' ? service : `${service} — ${roleLabel(role)}`,
    existing,
    profile.id,
  );
}

/** An agent for an AI service. The first one does every kind of work. */
export function serviceProfile(
  service: AiService,
  existing: readonly AgentProfile[],
): AgentProfile {
  const profile: AgentProfile = {
    ...createDefaultProfile('direct'),
    connection: newConnection(service),
    // An agent of another system is only for the steps that name it.
    role:
      service.agent !== undefined || existing.some((p) => p.role === 'generalPurpose')
        ? undefined
        : 'generalPurpose',
  };
  return { ...profile, name: serviceProfileName(profile, existing) };
}

/** Use CLI ordering and current aliases. An unverified preset is never a new
 * profile's pinned model. Keep the effort unset so CLI settings still apply. */
export function recommendedModel(
  adapter: AdapterKind,
  role: string,
  tools: readonly ToolStatus[] = [],
): string | undefined {
  const catalog = tools.find((t) => t.id === adapter && t.installed)?.catalog;
  if (!catalog?.signedIn) return undefined;
  const models = catalog.models.filter((m) => m.id !== 'default');
  const complex = [
    'planning',
    'workflowGenerator',
    'workflowAssistance',
    'deepReview',
    'researcher',
  ].includes(role);
  const quick = role === 'fastReview' || role === 'generalPurpose';
  if (adapter === 'claude') {
    const preferred = complex
      ? ['fable', 'opus', 'sonnet']
      : quick
        ? ['sonnet', 'haiku', 'opus']
        : ['opus', 'sonnet'];
    for (const id of preferred) if (models.some((m) => m.id === id)) return id;
  }
  if (adapter === 'codex') {
    const family = quick ? '-sol' : '-astra';
    const match = models.find((m) => m.id.endsWith(family));
    if (match && (quick || complex)) return match.id;
  }
  return (models.find((m) => m.isDefault) ?? models[0])?.id;
}

export function createRoleProfile(
  adapter: AdapterKind,
  role: string,
  tools: readonly ToolStatus[] = [],
): AgentProfile {
  const model = recommendedModel(adapter, role, tools);
  return {
    ...createDefaultProfile(adapter),
    role,
    name: roleProfileName(adapter, role),
    ...(model ? { model } : {}),
  };
}

/** Preview the model without creating a profile ID during render. */
export function roleProfileLabel(
  adapter: AdapterKind,
  role: string,
  tools: readonly ToolStatus[],
): string {
  return `${roleProfileName(adapter, role)} (${recommendedModel(adapter, role, tools) ?? 'its usual model'})`;
}

export function roleProfileName(adapter: AdapterKind, role: string): string {
  return `${ADAPTER_LABELS[adapter]} — ${roleLabel(role)}`;
}

/**
 * Every way Orchevia has named a role in the helpers it made: today's labels
 * (`Maker`, `Quick reviewer`), the ones before v0.5.2 (`Implementation`,
 * `Fast review`) and the role ids, compared without case, spaces or dashes.
 * Mirrors `ROLE_NAME_ALIASES` in `agents.rs`.
 */
const ROLE_NAME_ALIASES: readonly (readonly [WellKnownRole, readonly string[]])[] = [
  ['planning', ['planning', 'planner', 'plan']],
  ['implementation', ['implementation', 'maker', 'implementer', 'builder']],
  ['fastReview', ['fastreview', 'quickreviewer', 'quickreview', 'fastreviewer']],
  ['deepReview', ['deepreview', 'thoroughreviewer', 'thoroughreview', 'deepreviewer']],
  ['writer', ['writer', 'writing']],
  ['researcher', ['researcher', 'research']],
  ['analyst', ['analyst', 'analysis', 'dataanalyst']],
  ['designer', ['designer', 'design']],
  ['workflowGenerator', ['workflowgenerator']],
  ['workflowAssistance', ['workflowassistance']],
  ['generalPurpose', ['generalpurpose', 'general']],
];

/**
 * The role a helper's name says it serves. Orchevia names the helpers it
 * makes `<CLI> — <role>` (`Claude Code — Analyst`), so a workflow that names a
 * helper this computer does not have can still run on one for that role.
 * Mirrors `role_from_profile_name` (pinned by `src/test/profile-name-roles.json`).
 */
export function roleFromProfileName(name: string): WellKnownRole | null {
  const tail = name.split('—').pop() ?? name;
  // Same as the engine: lowercase first, then ASCII letters and digits only.
  const key = tail.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (key === '') return null;
  return ROLE_NAME_ALIASES.find(([, names]) => names.includes(key))?.[0] ?? null;
}

/** The CLI a helper's name starts with (`Claude Code — Analyst` → claude). */
export function adapterFromProfileName(name: string): AdapterKind | null {
  if (!name.includes('—')) return null;
  const head = (name.split('—')[0] ?? '').trim().toLowerCase();
  if (head === '') return null;
  const exact = ADAPTER_KINDS.find((id) => ADAPTERS[id].name.toLowerCase() === head);
  if (exact !== undefined) return exact;
  // Helpers made before v0.5.2 were named `Claude — …` for Claude Code.
  return (
    ADAPTER_KINDS.find(
      (id) => isCliAdapter(id) && ADAPTERS[id].name.toLowerCase().startsWith(`${head} `),
    ) ?? null
  );
}

/**
 * `name`, or `name (2)`, `name (3)`… when another profile already uses it
 * (case and spaces ignored), so two profiles never read the same in a picker.
 */
export function uniqueProfileName(
  name: string,
  existing: readonly Pick<AgentProfile, 'id' | 'name'>[],
  selfId?: string,
): string {
  return uniqueName(
    name,
    existing.filter((p) => p.id !== selfId).map((p) => p.name),
  );
}

/** A new profile renamed if its name is taken (see `uniqueProfileName`). */
export function withUniqueName(
  profile: AgentProfile,
  existing: readonly Pick<AgentProfile, 'id' | 'name'>[],
): AgentProfile {
  return { ...profile, name: uniqueProfileName(profile.name, existing, profile.id) };
}

/**
 * A profile moved to another CLI, keeping only what that CLI can use: no
 * skills, program, extra arguments or model the new CLI does not list, and
 * only the effort and permission settings it supports (agents.rs
 * validation). An unsaved profile still carrying its generated name is
 * renamed for the new CLI.
 */
export function switchProfileAdapter(
  form: AgentProfile,
  adapter: AdapterKind,
  options: {
    isNew: boolean;
    knownModels: readonly string[];
    existing: readonly Pick<AgentProfile, 'id' | 'name'>[];
  },
): AgentProfile {
  const level = form.permissionLevel ?? 'appDefault';
  const model = (form.model ?? '').trim();
  const role = (form.role ?? '').trim();
  const provider = profileProviderName(form);
  const generated = [
    provider,
    createDefaultProfile(form.adapter).name,
    `${provider} — ${roleLabel(role)}`,
  ];
  const plainName = form.name.trim().replace(/\s\(\d+\)$/, '');
  const renamed = options.isNew && (plainName === '' || generated.includes(plainName));
  const next: AgentProfile = {
    ...form,
    adapter,
    skills: [],
    effort: adapter === form.adapter ? form.effort : undefined,
    speed: supportsProfileControls(adapter) ? 'normal' : undefined,
    permissionLevel: permissionLevels(adapter).includes(level) ? level : 'appDefault',
    allowedTools: adapter === 'claude' ? form.allowedTools : undefined,
    browser: adapter === 'claude' ? form.browser : undefined,
    model: model !== '' && options.knownModels.includes(model) ? form.model : undefined,
    connection: adapter === 'direct' ? form.connection : undefined,
    // A program path and its arguments belong to the CLI they were set for.
    executable: undefined,
    extraArgs: [],
  };
  if (!renamed) return next;
  const name = role === '' ? ADAPTER_LABELS[adapter] : roleProfileName(adapter, role);
  return { ...next, name: uniqueProfileName(name, options.existing, form.id) };
}

/** Every selected CLI gets its own missing roles. Never replace a saved choice. */
export function suggestedProfiles(
  existing: readonly AgentProfile[],
  installed: readonly AdapterKind[],
  roles: readonly WellKnownRole[] = WELL_KNOWN_ROLES,
  reserved = existing,
  tools: readonly ToolStatus[] = [],
): AgentProfile[] {
  const made: AgentProfile[] = [];
  for (const adapter of new Set(installed)) {
    for (const role of new Set(roles)) {
      if (existing.some((p) => p.adapter === adapter && p.role === role)) continue;
      made.push(
        withUniqueName(createRoleProfile(adapter, role, tools), [...reserved, ...made]),
      );
    }
  }
  return made;
}

/** Mirror push_model_options for the editor and mock command preview. */
export function effortArgs(profile: AgentProfile, codex?: CodexOptions): string[] {
  const effort = profile.effort?.trim().toLowerCase();
  if (!effort || !supportsEffort(profile.adapter)) return [];
  if (profile.adapter === 'codex' && !codex?.effort)
    return ['-c', `model_reasoning_effort="${effort}"`];
  return [profile.adapter === 'muse' ? '--reasoning-effort' : '--effort', effort];
}

/** Mirror of the speed in the first turn. Speed never selects a different model. */
export function speedArgs(profile: AgentProfile, codex?: CodexOptions): string[] {
  if (profile.speed === undefined) return [];
  const fast = profile.speed === 'fast';
  if (profile.adapter === 'claude')
    return ['--settings', JSON.stringify({ fastMode: fast })];
  if (profile.adapter !== 'codex') return [];
  const tier = fast ? 'fast' : 'default';
  return codex?.serviceTier ? ['--service-tier', tier] : ['-c', `service_tier="${tier}"`];
}

function codexConfigKey(args: string[], index: number): string | undefined {
  const arg = args[index] ?? '';
  const value =
    arg === '-c' || arg === '--config'
      ? args[index + 1]
      : arg.startsWith('--config=')
        ? arg.slice('--config='.length)
        : arg.startsWith('-c')
          ? arg.slice(2).replace(/^=+/, '')
          : undefined;
  return value?.includes('=')
    ? value
        .split('=')[0]
        ?.trim()
        .replace(/^["']+|["']+$/g, '')
    : undefined;
}

function speedConflict(profile: AgentProfile): boolean {
  return profile.extraArgs.some((arg, index) => {
    const flag = arg.split('=')[0] ?? '';
    if (['--fast', '--speed', '--service-tier'].includes(flag)) return true;
    if (profile.adapter === 'claude') return flag === '--settings';
    if (profile.adapter !== 'codex') return false;
    return codexConfigKey(profile.extraArgs, index) === 'service_tier';
  });
}

/** Only check the default executable and a specific model, never arbitrary arguments. */
export function fastSpeedIssue(profile: AgentProfile): string | null {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,119}$/.test(profile.model?.trim() ?? ''))
    return 'Choose a specific model to verify Fast.';
  if (effectiveExecutable(profile) !== ADAPTERS[profile.adapter].executable)
    return 'Fast verification requires the auto-detected executable.';
  if (
    profile.extraArgs.some((arg) => {
      const flag = arg.split('=')[0] ?? '';
      return (
        [
          '--model',
          '--fallback-model',
          '--agent',
          '--settings',
          '--setting-sources',
        ].includes(flag) ||
        (profile.adapter === 'codex' &&
          (['--oss', '--local-provider', '--profile', '--config'].includes(flag) ||
            /^-[mcp]/.test(arg)))
      );
    })
  )
    return 'Remove extra model, provider or configuration overrides to verify Fast.';
  return null;
}

export function speedIssue(profile: AgentProfile): string | null {
  if (profile.speed === undefined) return null;
  if (!supportsProfileControls(profile.adapter))
    return 'Only Claude Code and Codex have a speed to choose.';
  if (speedConflict(profile))
    return 'An option sets the speed too. Remove it there, or choose As set in the program.';
  return profile.speed === 'fast' ? fastSpeedIssue(profile) : null;
}

/** Mirror of the Rust profile validation. Returns error strings. */
export function validateProfile(profile: AgentProfile, catalog?: ModelCatalog): string[] {
  const errors: string[] = [];
  if (profile.name.trim() === '') errors.push('Give the AI a name.');
  const hint = profile.bestFor ?? '';
  if (
    Array.from(hint).length > 160 ||
    /[\p{Cc}\u2028\u2029]|(?:api[-_ ]?key|password|secret|token)\s*[:=]|bearer \s*\S{16,}/iu.test(
      hint,
    ) ||
    hint.split(/\s+/u).some((word) => word.length >= 19 && /^[^a-z0-9]*sk-/i.test(word))
  )
    errors.push('Best for must be one line up to 160 characters, without credentials.');
  if (profile.id.trim() === '') errors.push('Profile id must not be empty.');
  if (profile.secondChoice !== undefined && profile.secondChoice === profile.id)
    errors.push('An AI cannot be asked in its own place. Choose another one.');
  if (
    !Number.isInteger(profile.defaultTimeoutSecs) ||
    profile.defaultTimeoutSecs < 1 ||
    profile.defaultTimeoutSecs > MAX_TIMEOUT_SECS
  ) {
    errors.push(
      `Default timeout must be between 1 second and 12 hours (${String(MAX_TIMEOUT_SECS)}).`,
    );
  }
  for (const arg of profile.extraArgs) {
    const lower = arg.toLowerCase();
    for (const forbidden of [
      'api-key',
      'apikey',
      'auth-token',
      'access-token',
      'bearer',
      'password',
      'secret',
    ]) {
      if (lower.includes(forbidden)) {
        errors.push(
          `The option '${arg}' looks like a key or a password. Those must not be in the options.`,
        );
        break;
      }
    }
    if (arg.includes('\0') || arg.includes('\n')) {
      errors.push(`The option '${arg}' contains invalid characters.`);
    }
  }
  const speedError = speedIssue(profile);
  if (speedError !== null) errors.push(speedError);
  const skills = profile.skills ?? [];
  if (!supportsProfileControls(profile.adapter) && skills.length > 0)
    errors.push('Skills are supported only for Claude Code and Codex profiles.');
  if (skills.length > 8) errors.push('Select at most 8 skills per profile.');
  const seenSkills = new Set<string>();
  for (const skill of skills) {
    if (skill.length > 100 || !/^[A-Za-z0-9_-]+(?::[A-Za-z0-9_-]+)*$/.test(skill)) {
      errors.push(
        `Invalid skill name '${skill}'. Use letters, numbers, - or _, with optional namespace:name.`,
      );
    } else if (seenSkills.has(skill.toLowerCase())) {
      errors.push(`Duplicate skill name '${skill}'.`);
    } else {
      seenSkills.add(skill.toLowerCase());
    }
  }
  if (profile.adapter === 'custom' && (profile.executable ?? '').trim() === '') {
    errors.push('Enter the program with its full path.');
  }
  if (profile.adapter === 'direct') {
    if (profile.connection === undefined) errors.push('Choose an AI service.');
    else
      errors.push(
        ...connectionProblems(profile.connection, profile.model, profile.effort),
      );
    if (profile.extraArgs.length > 0 || profile.executable !== undefined)
      errors.push('An AI service has no program and no extra arguments.');
  } else if (profile.connection !== undefined) {
    errors.push('Only an AI service has a connection.');
  }
  if (profile.workingDirMode === 'profile' && (profile.workingDir ?? '').trim() === '') {
    errors.push('Choose the folder it always works in.');
  }
  if (profile.model !== undefined) {
    if (profile.model.trim() === '') errors.push('Model must not be blank when set.');
    if (profile.model.length > 120)
      errors.push('Model value is too long (max 120 chars).');
  }
  const allowedTools = profile.allowedTools ?? [];
  if (profile.adapter !== 'claude' && allowedTools.length > 0)
    errors.push('“Also what I name” works only with Claude Code.');
  errors.push(...validateToolRules(allowedTools, 'Allowed tools'));
  if (profile.browser === true && profile.adapter !== 'claude')
    errors.push('Only Claude Code can use your browser.');
  if (profile.browser !== undefined) {
    const conflict = browserArgument(profile);
    if (conflict !== null)
      errors.push(
        `The option '${conflict}' sets the browser too. Remove it, or choose As for all my AIs.`,
      );
  }
  const level = profile.permissionLevel ?? 'appDefault';
  if (level !== 'cliSettings' && level !== 'appDefault') {
    if (!supportsProfileControls(profile.adapter))
      errors.push('Only Claude Code and Codex let Orchevia choose what they may do.');
    else if (profile.adapter === 'codex' && level === 'allowedTools')
      errors.push('Codex has no tool allow-list. Use Codex settings or Full access.');
    else if (level === 'allowedTools' && allowedTools.length === 0)
      errors.push('Name at least one thing it may use.');
    const conflict = permissionArgument(profile);
    if (conflict !== null)
      errors.push(
        `The option '${conflict}' sets what it may do too. Remove it, or choose the settings of the program.`,
      );
  }
  if (profile.effort !== undefined) {
    const trimmed = profile.effort.trim().toLowerCase();
    if (trimmed === '') errors.push('Effort must not be blank when set.');
    else if (trimmed.length > 24) errors.push('Effort value is too long (max 24 chars).');
    else if (profile.adapter === 'direct') {
      // Each service has its own levels, checked with the connection.
    } else if (!Object.hasOwn(effortOptions(profile.adapter), trimmed))
      errors.push(
        'This program does not know that level of thinking. Choose another one.',
      );
    else if (
      profile.extraArgs.some(
        (arg, i) =>
          arg.split('=')[0] ===
            (profile.adapter === 'muse' ? '--reasoning-effort' : '--effort') ||
          (profile.adapter === 'codex' &&
            codexConfigKey(profile.extraArgs, i) === 'model_reasoning_effort'),
      )
    )
      errors.push(
        'The options name a level of thinking too. Remove it there, or choose As usual.',
      );
    else if (selectedModel(profile, catalog)?.efforts?.every((e) => e.value !== trimmed))
      errors.push('This model does not know that level of thinking. Choose another one.');
  }
  return errors;
}

export function effortLabel(profile: Pick<AgentProfile, 'adapter' | 'effort'>): string {
  const value = profile.effort?.trim().toLowerCase();
  if (!value) return 'As usual';
  if (!Object.hasOwn(effortOptions(profile.adapter), value)) return value;
  if (value === 'xhigh') return 'Extra High (xhigh)';
  return capital(value);
}

export function effectiveExecutable(profile: AgentProfile): string {
  const explicit = (profile.executable ?? '').trim();
  if (explicit !== '') return explicit;
  return ADAPTERS[profile.adapter].executable;
}

// -- Prompt templating --------------------------------------------------------

const PLACEHOLDER =
  /\{\{\s*((?:item|node\.[A-Za-z0-9_-]+\.output)\.[^{}\n\r]*[^{}\s]|[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*)\s*\}\}/g;
const ESCAPED_OPEN = /\\\{\{/g;

// A field has the name its table or its data gives it: `item.First Name`,
// `node.read.output.Prénom`.
const VARIABLE_NAME =
  /^(?:(?:item|node\.[A-Za-z0-9_-]+\.output)\.[^{}\n\r]*[^{}\s]|[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*)$/;

export const isVariableName = (name: string): boolean =>
  name.length <= 128 && VARIABLE_NAME.test(name);

/** `node.<step>.output.<field>`: the step and the name of the field. */
export function fieldOf(name: string): { step: string; field: string } | null {
  const [, step, field] = /^node\.([^.]+)\.output\.([\s\S]*)$/.exec(name) ?? [];
  return step === undefined || field === undefined ? null : { step, field };
}

/**
 * The step whose words a value holds, or a part of them. `{{node.step}}` is short
 * for `{{node.step.output}}`. Mirrors Rust `step_of_result`.
 */
export const stepOfResult = (name: string): string | null =>
  fieldOf(name)?.step ??
  /^node\.(.+?)(?:\.(?:output|summary|details|report|claims))?$/.exec(name)?.[1] ??
  null;

/** Values in a text, to put something else in their place. */
export const replaceVariables = (
  text: string,
  write: (name: string, whole: string) => string,
): string => text.replace(PLACEHOLDER, (whole, name: string) => write(name, whole));

/**
 * Placeholder names a template references, sorted and unique. Scans exactly
 * like Rust `referenced_variables`: `\{{` is literal text, each `{{` closes at
 * the first `}}`, and only valid dotted names (≤128 chars) count.
 */
export function referencedVariables(template: string): string[] {
  const chars = Array.from(template);
  const names = new Set<string>();
  let i = 0;
  while (i < chars.length) {
    if (chars[i] === '\\' && chars[i + 1] === '{' && chars[i + 2] === '{') {
      i += 3;
      continue;
    }
    if (chars[i] === '{' && chars[i + 1] === '{') {
      let end = i + 2;
      while (end + 1 < chars.length && !(chars[end] === '}' && chars[end + 1] === '}'))
        end++;
      if (end + 1 < chars.length) {
        const name = chars
          .slice(i + 2, end)
          .join('')
          .trim();
        if (isVariableName(name)) names.add(name);
        i = end + 2;
        continue;
      }
    }
    i++;
  }
  return [...names].sort();
}

export function renderPromptLenient(
  template: string,
  vars: Record<string, string>,
): string {
  const { rendered } = renderPrompt(template, vars);
  return rendered;
}

export function renderPromptStrict(
  template: string,
  vars: Record<string, string>,
): { rendered: string } | { error: string; missing: string[] } {
  const { rendered, missing } = renderPrompt(template, vars);
  if (missing.length > 0) {
    return { error: `Missing variables: ${missing.join(', ')}`, missing };
  }
  return { rendered };
}

function renderPrompt(
  template: string,
  vars: Record<string, string>,
): { rendered: string; missing: string[] } {
  const missing = new Set<string>();
  // Protect escaped openers with a sentinel.
  const SENTINEL = '\u0000ORCHEVIA_ESCAPED_OPEN\u0000';
  const protectedStr = template.replace(ESCAPED_OPEN, SENTINEL);
  const rendered = protectedStr.replace(PLACEHOLDER, (full, name: string) => {
    if (Object.hasOwn(vars, name)) return vars[name] ?? '';
    missing.add(name);
    return full;
  });
  return {
    rendered: rendered.replaceAll(SENTINEL, '{{'),
    missing: [...missing].sort(),
  };
}

/** Managed nodes own these arguments; mirror the core adapter restrictions. */
export function validateSessionProfile(profile: AgentProfile): string[] {
  if (!supportsProfileControls(profile.adapter))
    return [
      `${ADAPTERS[profile.adapter].name} cannot go on with an earlier conversation.`,
    ];
  const flags =
    profile.adapter === 'claude'
      ? [
          '--from-pr',
          '--teleport',
          '--resume',
          '-r',
          '--continue',
          '-c',
          '--session-id',
          '--fork-session',
          '--no-session-persistence',
          '--output-format',
          '--input-format',
          '--include-partial-messages',
          '--forward-subagent-text',
          '--worktree',
          '-w',
          '--cloud',
          '--remote',
        ]
      : [
          'resume',
          'fork',
          'review',
          '--last',
          '--ephemeral',
          '--json',
          '--experimental-json',
          '--output-last-message',
          '-o',
          '--output-schema',
          '--cd',
          '-C',
          '--worktree',
          // Only where a conversation begins. The speed of the AI goes on.
          '--service-tier',
        ];
  return profile.extraArgs
    .filter((arg) =>
      flags.some(
        (flag) =>
          arg === flag ||
          arg.startsWith(`${flag}=`) ||
          (flag.length === 2 && flag.startsWith('-') && arg.startsWith(flag)),
      ),
    )
    .map(
      (arg) =>
        `The option '${arg}' conflicts with managed session groups. Remove it or use a fresh-session node.`,
    );
}
