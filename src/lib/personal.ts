/**
 * Setup for the person's own work (v0.6.0): what they do, what they want help
 * with and which apps they use, guessed from a local look at their AI CLI and
 * shell histories when they ask (`scan_work_signals`, Rust
 * `work_signals.rs`), then confirmed by them. Turns into AI profiles to
 * create, ready-made workflows to add at once and ideas their own AI can make
 * into workflows later. The catalog is shared with Rust:
 * `work-profiles.json`.
 */
import catalog from './work-profiles.json';
import {
  CUSTOM_CLI_PRESETS,
  ROLE_LABELS,
  WELL_KNOWN_ROLES,
  newProfileId,
  profilePreset,
  suggestedProfiles,
  withUniqueName,
  type AdapterKind,
  type CliAdapter,
  type AgentProfile,
  type WellKnownRole,
} from './agents';
import type { IconName } from '../components/Icon';

/** What to look at; each is the person's choice (Rust `ScanOptions`). */
export interface ScanOptions {
  aiHistory: boolean;
  shellHistory: boolean;
}

export interface SignalSource {
  id: string;
  name: string;
  found: boolean;
  /** Prompts (AI CLIs) or commands (shell) read from it. */
  items: number;
}

export interface TopicSignal {
  id: string;
  promptHits: number;
  commandHits: number;
}

export interface ProgramCount {
  name: string;
  count: number;
}

/** Counts only: no prompt or command text (Rust `WorkSignals`). */
export interface WorkSignals {
  sources: SignalSource[];
  topics: TopicSignal[];
  programs: ProgramCount[];
  prompts: number;
  commands: number;
  projects: number;
}

export interface WorkTopic {
  id: string;
  label: string;
}

export interface WorkRole {
  id: string;
  label: string;
  blurb: string;
  icon: IconName;
  /** How much each topic says about this kind of work. */
  topics: Record<string, number>;
  /** The kinds of AI profile this work uses. */
  profileRoles: WellKnownRole[];
  /** Built-in templates that fit, best first. */
  templates: string[];
  /** Goals the person's own AI can make into a workflow (≈5 minutes each). */
  ideas: string[];
  /** Free MCP setups for this work that need no account (flights, weather). */
  mcp?: string[];
}

export interface WorkApp {
  id: string;
  label: string;
  /** The MCP setup (`MCP_PRESETS` id) that connects it. */
  mcp: string;
  topics: string[];
}

export const WORK_TOPICS: readonly WorkTopic[] = catalog.topics.map(({ id, label }) => ({
  id,
  label,
}));
export const WORK_ROLES: readonly WorkRole[] = catalog.roles as WorkRole[];
export const WORK_APPS: readonly WorkApp[] = catalog.apps;

/** The setting that keeps the person's answers (Rust `PERSONAL_SETTING`). */
export const PERSONAL_SETTING = 'personal.profile';
/** Room for the answers and a dozen ideas (Rust `MAX_PERSONAL_BYTES`). */
export const MAX_PERSONAL_BYTES = 8000;

/** Mirror of Rust `validate_personal_setting`: an object of text lists. */
export function validatePersonalSetting(value: string): void {
  const invalid = 'What you do must be a JSON object of text lists.';
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new Error(invalid);
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed))
    throw new Error(invalid);
  const object = parsed as Record<string, unknown>;
  for (const key of ['roles', 'tasks', 'apps', 'ideas']) {
    const items = object[key];
    if (items === undefined) continue;
    if (!Array.isArray(items) || !items.every((i) => typeof i === 'string'))
      throw new Error(invalid);
  }
}
/** The most kinds of work one person picks. */
export const MAX_ROLES = 3;

/** What the person told setup about their work. */
export interface PersonalProfile {
  roles: string[];
  tasks: string[];
  apps: string[];
  /** Ideas they chose to make with their AI later, shown on Home. */
  ideas: string[];
}

export const EMPTY_PROFILE: PersonalProfile = {
  roles: [],
  tasks: [],
  apps: [],
  ideas: [],
};

function strings(value: unknown, known?: ReadonlySet<string>, max = 40): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string') continue;
    const text = item.trim();
    if (text === '' || text.length > 400 || out.includes(text)) continue;
    if (known !== undefined && !known.has(text)) continue;
    out.push(text);
    if (out.length >= max) break;
  }
  return out;
}

const ROLE_IDS = new Set(WORK_ROLES.map((r) => r.id));
const TOPIC_IDS = new Set(WORK_TOPICS.map((t) => t.id));
const APP_IDS = new Set(WORK_APPS.map((a) => a.id));

/** A saved profile, dropping anything unknown; null when nothing is saved. */
export function parsePersonalProfile(raw: string | null): PersonalProfile | null {
  if (raw === null || raw.trim() === '') return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return null;
    const value = parsed as Record<string, unknown>;
    return {
      roles: strings(value.roles, ROLE_IDS, MAX_ROLES),
      tasks: strings(value.tasks, TOPIC_IDS),
      apps: strings(value.apps, APP_IDS),
      ideas: strings(value.ideas, undefined, 12),
    };
  } catch {
    return null;
  }
}

export function serializePersonalProfile(profile: PersonalProfile): string {
  return JSON.stringify({
    roles: strings(profile.roles, ROLE_IDS, MAX_ROLES),
    tasks: strings(profile.tasks, TOPIC_IDS),
    apps: strings(profile.apps, APP_IDS),
    ideas: strings(profile.ideas, undefined, 12),
  });
}

/**
 * How much each topic came up, 0–1: the share of prompts that mention it,
 * and the share of commands that run its programs (prompts weigh more:
 * they say what the work is, programs say how it is done).
 */
export function topicShares(signals: WorkSignals): Map<string, number> {
  const shares = new Map<string, number>();
  const prompts = signals.prompts;
  const commands = signals.commands;
  for (const topic of signals.topics) {
    const fromPrompts = prompts > 0 ? topic.promptHits / prompts : null;
    const fromCommands = commands > 0 ? topic.commandHits / commands : null;
    const share =
      fromPrompts !== null && fromCommands !== null
        ? 0.75 * fromPrompts + 0.25 * fromCommands
        : (fromPrompts ?? fromCommands ?? 0);
    shares.set(topic.id, Math.min(1, share));
  }
  return shares;
}

/** Every kind of work with how well the signals fit it, best first. */
export function rankRoles(signals: WorkSignals): { id: string; score: number }[] {
  const shares = topicShares(signals);
  return WORK_ROLES.filter((role) => role.id !== 'other')
    .map((role) => {
      let weighted = 0;
      let total = 0;
      for (const [topic, weight] of Object.entries(role.topics)) {
        weighted += weight * (shares.get(topic) ?? 0);
        total += weight;
      }
      return { id: role.id, score: total > 0 ? weighted / total : 0 };
    })
    .sort((a, b) => b.score - a.score);
}

/** The topics worth showing: those in at least 3% of the work, most first. */
export function notableTopics(
  signals: WorkSignals,
  limit = 6,
): { id: string; label: string; share: number }[] {
  const shares = topicShares(signals);
  return WORK_TOPICS.map((t) => ({ ...t, share: shares.get(t.id) ?? 0 }))
    .filter((t) => t.share >= 0.03)
    .sort((a, b) => b.share - a.share)
    .slice(0, limit);
}

/**
 * Setup's guess, for the person to confirm: the best-fitting kind of work,
 * a second one when it fits nearly as well, and the notable topics. Nothing
 * when the histories held too little to tell.
 */
export function guessProfile(signals: WorkSignals): { roles: string[]; tasks: string[] } {
  if (signals.prompts + signals.commands < 10) return { roles: [], tasks: [] };
  const ranked = rankRoles(signals).filter((r) => r.score > 0.02);
  const best = ranked[0];
  const roles =
    best === undefined
      ? []
      : ranked
          .filter((r) => r.score >= best.score * 0.8)
          .slice(0, 2)
          .map((r) => r.id);
  return { roles, tasks: notableTopics(signals).map((t) => t.id) };
}

/** The topics a kind of work is mostly about (weight 2 or more). */
export function roleTasks(roleId: string): string[] {
  const role = WORK_ROLES.find((r) => r.id === roleId);
  if (role === undefined) return [];
  return Object.entries(role.topics)
    .filter(([, weight]) => weight >= 2)
    .map(([topic]) => topic);
}

export interface Recommendations {
  /** Profile kinds to have, in order (always ends with the workflow builder). */
  profileRoles: WellKnownRole[];
  /** Built-in template ids to add at once. */
  templates: string[];
  /** Goals for the person's AI to make into workflows later. */
  ideas: string[];
  /** MCP setups for the apps they use. */
  mcp: string[];
  /** Free MCP setups for their kind of work, beyond the apps (v0.6.0). */
  tools: string[];
}

/**
 * What setup offers for this work. Chosen kinds of work come first; a task
 * no chosen kind covers brings the templates of the kind that is most about
 * it.
 */
export function recommendFor(
  profile: PersonalProfile,
  textOnly = false,
): Recommendations {
  const roles = profile.roles
    .map((id) => WORK_ROLES.find((r) => r.id === id))
    .filter((r): r is WorkRole => r !== undefined);
  const covered = new Set(roles.flatMap((r) => Object.keys(r.topics)));
  for (const task of profile.tasks) {
    if (covered.has(task)) continue;
    const best = WORK_ROLES.filter((r) => r.id !== 'other' && !roles.includes(r))
      .map((r) => ({ role: r, weight: r.topics[task] ?? 0 }))
      .filter((r) => r.weight > 0)
      .sort((a, b) => b.weight - a.weight)[0];
    if (best !== undefined) {
      roles.push(best.role);
      for (const topic of Object.keys(best.role.topics)) covered.add(topic);
    }
  }
  if (roles.length === 0) {
    const other = WORK_ROLES.find((r) => r.id === 'other');
    if (other !== undefined) roles.push(other);
  }
  const unique = <T>(items: T[]): T[] => [...new Set(items)];
  // Interleave so each chosen kind of work gets its best templates first.
  const templates: string[] = [];
  const longest = Math.max(0, ...roles.map((r) => r.templates.length));
  for (let i = 0; i < longest; i++)
    for (const role of roles) {
      const id = role.templates[i];
      if (id !== undefined && !templates.includes(id)) templates.push(id);
    }
  return {
    // Tool capabilities affect which templates to offer, not the jobs a person can name.
    profileRoles: unique([
      ...roles.flatMap((r) => r.profileRoles),
      'workflowGenerator' as const,
    ]),
    templates: textOnly ? ['quick-follow-up'] : templates.slice(0, 8),
    ideas: textOnly
      ? [
          'Ask for text to summarize, then give me three key points in the same language. Use only pasted text and return the answer directly.',
        ]
      : unique(roles.flatMap((r) => r.ideas)).slice(0, 6),
    mcp: unique(
      profile.apps
        .map((id) => WORK_APPS.find((a) => a.id === id)?.mcp)
        .filter((id): id is string => id !== undefined),
    ),
    tools: unique(roles.flatMap((r) => r.mcp ?? [])),
  };
}

/** Combine the built-in CLIs and selected presets without losing preset arguments. */
export function profilesToCreate(
  existing: AgentProfile[],
  adapters: readonly AdapterKind[],
  roles: readonly WellKnownRole[],
  presets: readonly AgentProfile[] = [],
  // A saved profile on another or unavailable tool still reserves its name.
  reserved = existing,
  tools: readonly import('./workflow').ToolStatus[] = [],
): AgentProfile[] {
  const made = suggestedProfiles(existing, adapters, roles, reserved, tools);
  for (const preset of presets) {
    const cli = profilePreset(preset);
    for (const role of roles) {
      const taken = [...existing, ...made];
      if (
        taken.some(
          (p) =>
            p.role === role &&
            p.adapter === 'custom' &&
            (p.executable === preset.executable ||
              (cli && profilePreset(p)?.id === cli.id)),
        )
      )
        continue;
      made.push(
        withUniqueName(
          {
            ...preset,
            id: newProfileId(),
            name: `${preset.name} — ${ROLE_LABELS[role]}`,
            role,
          },
          [...reserved, ...made],
        ),
      );
    }
  }
  return made;
}

/** Whether a role named by a template is one setup can make a profile for. */
export function isWellKnownRole(role: string): role is WellKnownRole {
  return (WELL_KNOWN_ROLES as readonly string[]).includes(role);
}

/** An AI tool offered during setup. */
export interface AiSubscription {
  id: string;
  label: string;
  /** A plan hint or the program name. */
  plans: string;
  /** The built-in CLI… */
  adapter?: CliAdapter;
  /** …or the More-CLIs preset (`CUSTOM_CLI_PRESETS` id). */
  preset?: string;
}

// Keep familiar account names up front. The full catalog remains searchable.
export const FEATURED_AI: readonly AiSubscription[] = [
  {
    id: 'claude',
    label: 'Claude',
    plans: 'Pro, Max, Ultra, Team or Enterprise',
    adapter: 'claude',
  },
  {
    id: 'chatgpt',
    label: 'ChatGPT',
    plans: 'Plus, Pro, Business, Edu or Enterprise',
    adapter: 'codex',
  },
  {
    id: 'google',
    label: 'Google Gemini',
    plans: 'Your Google account; Google AI plans raise the limits',
    adapter: 'antigravity',
  },
  {
    id: 'copilot',
    label: 'GitHub Copilot',
    plans: 'Copilot Pro, Pro+, Business or Enterprise',
    preset: 'copilot',
  },
  { id: 'cursor', label: 'Cursor', plans: 'Any Cursor plan', preset: 'cursor' },
  { id: 'meta', label: 'Meta AI', plans: 'Your Meta account', adapter: 'muse' },
];

export const AI_SUBSCRIPTIONS: readonly AiSubscription[] = [
  ...FEATURED_AI,
  {
    id: 'opencode',
    label: 'OpenCode',
    plans: 'Choose a model provider',
    adapter: 'opencode',
  },
  {
    id: 'gemini',
    label: 'Gemini CLI',
    plans: 'Enterprise or API key',
    adapter: 'gemini',
  },
  ...CUSTOM_CLI_PRESETS.filter((p) => !FEATURED_AI.some((s) => s.preset === p.id)).map(
    (p) => ({ id: `preset-${p.id}`, label: p.name, plans: p.executable, preset: p.id }),
  ),
];

/** The demo counts the browser preview shows (it reads no files). */
export function demoWorkSignals(options: ScanOptions): WorkSignals {
  const sources: SignalSource[] = [];
  if (options.aiHistory)
    sources.push(
      { id: 'claude', name: 'Claude Code', found: true, items: 184 },
      { id: 'codex', name: 'Codex', found: true, items: 57 },
      { id: 'gemini', name: 'Gemini CLI', found: false, items: 0 },
    );
  if (options.shellHistory)
    sources.push({ id: 'shell', name: 'Terminal history', found: true, items: 1200 });
  const prompts = options.aiHistory ? 241 : 0;
  const commands = options.shellHistory ? 1200 : 0;
  const hits: Record<string, [number, number]> = {
    video: [96, 140],
    writing: [88, 6],
    marketing: [61, 0],
    research: [42, 0],
    design: [30, 45],
    communication: [22, 0],
    code: [12, 80],
  };
  const topics = WORK_TOPICS.map((t) => {
    const [p, c] = hits[t.id] ?? [0, 0];
    return {
      id: t.id,
      promptHits: options.aiHistory ? p : 0,
      commandHits: options.shellHistory ? c : 0,
    };
  }).sort((a, b) => b.promptHits + b.commandHits - (a.promptHits + a.commandHits));
  return {
    sources,
    topics,
    programs: options.shellHistory
      ? [
          { name: 'ffmpeg', count: 96 },
          { name: 'yt-dlp', count: 44 },
          { name: 'git', count: 40 },
          { name: 'magick', count: 31 },
        ]
      : [],
    prompts,
    commands,
    projects: options.aiHistory ? 6 : 0,
  };
}
