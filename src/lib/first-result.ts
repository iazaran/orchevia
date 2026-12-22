import {
  ADAPTERS,
  createDefaultProfile,
  recommendedModel,
  roleProfileName,
  withUniqueName,
  type AgentProfile,
} from './agents';
import type { ToolStatus, Workflow } from './workflow';

/** The built-in templates the first screen runs: all of them only read. */
export type SampleId = 'explain-project' | 'change-report' | 'computer-check';

/**
 * The AI tools the first screen offers: Orchevia knows whether they are
 * signed in and can hold them to reading with their own options.
 */
const READER_ARGS = {
  claude: ['--tools', 'Read,Glob,Grep', '--strict-mcp-config'],
  codex: ['--sandbox', 'read-only'],
} as const;

export type ReaderAdapter = keyof typeof READER_ARGS;

export interface ReaderTool {
  adapter: ReaderAdapter;
  name: string;
  signedIn: boolean;
}

/** The installed tools that can run the AI sample, signed-in ones first. */
export function readerTools(tools: readonly ToolStatus[]): ReaderTool[] {
  return (Object.keys(READER_ARGS) as ReaderAdapter[])
    .flatMap((adapter) => {
      const tool = tools.find((t) => t.id === adapter && t.installed);
      return tool === undefined
        ? []
        : [
            {
              adapter,
              name: ADAPTERS[adapter].name,
              signedIn: tool.catalog?.signedIn === true,
            },
          ];
    })
    .sort((a, b) => Number(b.signedIn) - Number(a.signedIn));
}

/**
 * The role of the helper that runs the AI sample. It is not one of the roles
 * templates ask for, so a later setup still creates those helpers.
 */
export const READER_ROLE = 'reader';

/** Reads files and nothing else, whatever the app-wide permission level is. */
function createReader(
  adapter: ReaderAdapter,
  tools: readonly ToolStatus[],
): AgentProfile {
  const model = recommendedModel(adapter, 'generalPurpose', tools);
  return {
    ...createDefaultProfile(adapter),
    name: roleProfileName(adapter, 'Reader'),
    role: READER_ROLE,
    extraArgs: [...READER_ARGS[adapter]],
    permissionLevel: 'cliSettings',
    ...(adapter === 'claude' ? { browser: false } : {}),
    ...(model === undefined ? {} : { model }),
  };
}

/** The reader made earlier, unless it was changed since, or a new one. */
export function readerProfile(
  adapter: ReaderAdapter,
  profiles: readonly AgentProfile[],
  tools: readonly ToolStatus[],
): { profile: AgentProfile; isNew: boolean } {
  const fresh = createReader(adapter, tools);
  const same = profiles.find(
    (p) =>
      p.role === READER_ROLE &&
      p.adapter === adapter &&
      p.permissionLevel === fresh.permissionLevel &&
      p.browser === fresh.browser &&
      p.workingDirMode === fresh.workingDirMode &&
      (p.executable ?? '').trim() === '' &&
      JSON.stringify(p.extraArgs) === JSON.stringify(fresh.extraArgs),
  );
  return same === undefined
    ? { profile: withUniqueName(fresh, profiles), isNew: true }
    : { profile: same, isNew: false };
}

/** Which sample runs, from what is known before the click. */
export function sampleFor(ai: boolean, folder: string, hasGit: boolean): SampleId {
  if (ai) return 'explain-project';
  return folder !== '' && hasGit ? 'change-report' : 'computer-check';
}

/** The sample's workflow for the chosen folder and helper. */
export function prepareSample(
  workflow: Workflow,
  sample: SampleId,
  folder: string,
  readerId: string | null,
): Workflow {
  return {
    ...workflow,
    ...(sample === 'computer-check'
      ? {}
      : { defaults: { ...workflow.defaults, repoDir: folder } }),
    nodes: workflow.nodes.map((node) =>
      node.type === 'agent' && readerId !== null
        ? { ...node, config: { ...node.config, agentProfileId: readerId } }
        : node,
    ),
  };
}

/** A folder the backend can open: a full path, on any system. */
export function isFullPath(path: string): boolean {
  return path.startsWith('/') || /^[A-Za-z]:[\\/]/.test(path);
}
