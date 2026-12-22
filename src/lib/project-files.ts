import type { AgentProfile } from './agents';
import { nestedBelow, nestedSteps } from './nested';
import { fileBeside, isProjectFileName } from './project-file-name';
import { scrubSecrets } from './run-memory';
import { RISK_LABELS, workflowRisks, type RiskCategory } from './scheduler';
import { NODE_KIND_META, type StoredWorkflow, type Workflow } from './workflow';
import {
  decodeDocument,
  encodeDocument,
  type DeveloperWorkflow,
} from './workflow-document';

/**
 * Workflows in a project folder (`.orchevia/workflows/*.json`). The types and
 * texts mirror `project_files.rs`; the class below plays the folder in the
 * browser preview, which has no files.
 */

export type ProjectFileState =
  'new' | 'same' | 'fileChanged' | 'hereChanged' | 'bothChanged';

export interface ProjectFile {
  file: string;
  name: string;
  state: ProjectFileState;
  /** How many steps do something, without Start and End. */
  steps: number;
  /** Together with the workflows that its steps run. */
  risks: RiskCategory[];
  /** One of those was not found, so nobody can tell yet what it does. */
  missingWorkflow?: boolean;
  /** The workflow here that belongs to the file. */
  workflowId?: string;
  /** Names the content that was compared. Missing when it cannot be opened. */
  stamp?: string;
  /** Why the file cannot be opened. */
  problem?: string;
}

export interface ProjectFolder {
  /** The folder's real path. */
  folder: string;
  files: ProjectFile[];
  /** Only the first files are listed. */
  more: boolean;
}

/** A file as the person reviews and imports it. */
export interface ProjectFileContent {
  /** With the paths of this computer in place of `.` and `./…`. */
  text: string;
  /** Names exactly this content of the file. */
  stamp: string;
}

export interface ProjectLink {
  folder: string;
  file: string;
}

/** What a save would write, and what to know before the file is shared. */
export interface ProjectSave {
  text: string;
  /** Names exactly this text, for `saveProjectFile`. */
  stamp: string;
  notes: string[];
}

/** A workflow that got the version in its project folder, and a copy of its own. */
export interface ProjectTaken {
  stored: StoredWorkflow;
  copy: StoredWorkflow | null;
}

const FILE_CHANGED = 'The file changed while you looked at it. Look at it again.';

/** Same text as in `project_files.rs`. */
export const CHANGED_IN_FOLDER =
  'This workflow also changed in the project folder. Choose Use newer version or Keep mine as a copy.';

/** Shown with the risks of a file that runs a workflow nobody can check yet. */
const MISSING_WORKFLOW = 'Run a workflow that was not found, so review that one too';

/** What a file can do, in words. */
export function projectFileRisks(file: ProjectFile): string[] {
  const labels = file.risks.map((risk) => RISK_LABELS[risk]);
  return file.missingWorkflow === true ? [...labels, MISSING_WORKFLOW] : labels;
}

const MAX_FILES = 200;

/** A file name for a workflow: `Weekly notes` becomes `weekly-notes.json`. */
export function projectFileName(name: string): string {
  const slug = name
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .slice(0, 60)
    .replace(/^-+|-+$/g, '');
  return `${slug === '' ? 'workflow' : slug}.json`;
}

type Folders = {
  defaults?: { repoDir?: unknown };
  nodes?: { config?: { workingDir?: unknown } }[];
};

/** Change the folders a workflow names: its project folder and each step's. */
function changeFolders(document: unknown, change: (path: string) => string | null): void {
  const { defaults, nodes } = document as Folders;
  if (typeof defaults?.repoDir === 'string')
    defaults.repoDir = change(defaults.repoDir) ?? defaults.repoDir;
  for (const { config } of nodes ?? [])
    if (typeof config?.workingDir === 'string')
      config.workingDir = change(config.workingDir) ?? config.workingDir;
}

/** Change the workflows that steps run. */
function changeWorkflows(document: unknown, change: (id: string) => string | null): void {
  const { nodes } = document as { nodes?: { config?: { workflowId?: unknown } }[] };
  for (const { config } of nodes ?? [])
    if (typeof config?.workflowId === 'string')
      config.workflowId = change(config.workflowId) ?? config.workflowId;
}

const staysInside = (relative: string): boolean =>
  relative === '' || relative.split('/').every((part) => part !== '..' && part !== '.');

/** `.` and `./docs` in a file mean the project folder and a folder in it. */
export function toThisComputer(document: unknown, project: string): void {
  changeFolders(document, (path) => {
    const text = path.trim();
    if (text === '.') return project;
    if (!text.startsWith('./') || !staysInside(text.slice(2))) return null;
    return `${project}/${text.slice(2)}`.replace(/\/+$/, '');
  });
}

export function toAnyComputer(document: unknown, project: string): void {
  changeFolders(document, (path) => {
    const text = path.trim().replace(/\/+$/, '');
    if (text === project) return '.';
    const inside = text.startsWith(`${project}/`) ? text.slice(project.length + 1) : null;
    return inside === null || !staysInside(inside) ? null : `./${inside}`;
  });
}

function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted);
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value)
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([key, item]) => [key, sorted(item)]),
  );
}

const sameContent = (a: unknown, b: unknown): boolean =>
  JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));

function parse(text: string): unknown {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    throw new Error(`This is not valid JSON: ${String(error)}`, { cause: error });
  }
  const shape = value as { nodes?: unknown; edges?: unknown } | null;
  if (!Array.isArray(shape?.nodes) || shape.edges === undefined)
    throw new Error('This is not an Orchevia workflow.');
  return value;
}

interface Base {
  folder: string;
  file: string;
  /** The file and the workflow when both were last the same. */
  baseFile: string;
  baseWorkflow: Workflow;
}

export interface MockProjectData {
  files: [string, string][];
  links: [string, Base][];
}

interface Computer {
  workflows: () => StoredWorkflow[];
  profiles: () => AgentProfile[];
  roles: () => Promise<Record<string, string>>;
  changed: () => void;
}

/** Mirrors what `project_files.rs` does, with files that exist only here. */
export class MockProjectFiles {
  /** Text by full path. */
  private files = new Map<string, string>();
  private links = new Map<string, Base>();

  constructor(private readonly computer: Computer) {}

  data(): MockProjectData {
    return { files: [...this.files], links: [...this.links] };
  }
  restore(data: MockProjectData): void {
    this.files = new Map(data.files);
    this.links = new Map(data.links);
  }
  forget(workflowId: string): void {
    this.links.delete(workflowId);
  }
  /** What another person or Git does. */
  write(folder: string, file: string, text: string): void {
    this.files.set(this.path(this.project(folder), file), text);
    this.computer.changed();
  }

  private project(folder: string): string {
    const path = folder.trim();
    if (!path.startsWith('/')) throw new Error('Choose a folder with its full path.');
    return path.replace(/(?<=.)\/+$/, '');
  }
  private path(project: string, file: string): string {
    if (!isProjectFileName(file))
      throw new Error(
        'Give the file a plain name that ends in .json, such as weekly-notes.json.',
      );
    return `${project}/.orchevia/workflows/${file}`;
  }
  private localized(text: string, project: string): string {
    const document = parse(text);
    toThisComputer(document, project);
    changeWorkflows(document, (id) => this.idOf(project, fileBeside(id)));
    return sameContent(document, JSON.parse(text))
      ? text
      : JSON.stringify(document, null, 2);
  }
  private idOf(project: string, file: string | null): string | null {
    const links = [...this.links];
    const found = links.find(([, l]) => l.folder === project && l.file === file);
    return found?.[0] ?? null;
  }
  private fileOf(project: string, workflowId: string): string | null {
    const link = this.links.get(workflowId.trim());
    return link?.folder === project ? link.file : null;
  }
  /** Whether a file names a workflow by its id, although that one has a file. */
  private namesOnlyHere(text: string, project: string): boolean {
    let found = false;
    changeWorkflows(JSON.parse(text), (id) => {
      found ||= this.fileOf(project, id) !== null;
      return null;
    });
    return found;
  }
  private encode(workflow: Workflow, project: string, base?: Base): string {
    const document = JSON.parse(
      encodeDocument(workflow, this.computer.profiles()).json,
    ) as DeveloperWorkflow;
    toAnyComputer(document, project);
    changeWorkflows(document, (id) => {
      const file = this.fileOf(project, id);
      return file === null ? null : `./${file}`;
    });
    if (base !== undefined) keepHelperNames(document, workflow, base);
    for (const node of document.nodes)
      node.config = sorted(node.config) as typeof node.config;
    return `${JSON.stringify(document, null, 2)}\n`;
  }
  private stored(workflowId: string): StoredWorkflow {
    const stored = this.computer.workflows().find((w) => w.id === workflowId);
    if (stored === undefined) throw new Error('This workflow is no longer in Orchevia.');
    return stored;
  }

  async list(chosen: string): Promise<ProjectFolder> {
    const project = this.project(chosen);
    const start = `${project}/.orchevia/workflows/`;
    const names = [...this.files.keys()]
      .filter((path) => path.startsWith(start))
      .map((path) => path.slice(start.length))
      .sort();
    const roles = await this.computer.roles();
    const profiles = this.computer.profiles();
    const asFile = (workflow: Workflow): string | null => {
      try {
        return this.encode(workflow, project);
      } catch {
        return null;
      }
    };
    const here = this.computer
      .workflows()
      .map((stored) => ({ stored, text: asFile(stored.definition) }));
    const open = (file: string): Workflow =>
      decodeDocument(
        this.localized(this.files.get(start + file) ?? '', project),
        profiles,
        roles,
      );
    // What a step runs after an import: a workflow here, or else the file beside
    // it that is not here yet.
    const find = (id: string): Workflow | undefined => {
      const file = fileBeside(id);
      if (file === null)
        return this.computer.workflows().find((w) => w.id === id)?.definition;
      try {
        return open(file);
      } catch {
        return undefined;
      }
    };
    const files = names.slice(0, MAX_FILES).map((file): ProjectFile => {
      const text = this.files.get(start + file) ?? '';
      let workflow: Workflow;
      try {
        workflow = open(file);
      } catch (error) {
        const problem = error instanceof Error ? error.message : String(error);
        return { file, name: file, state: 'new', steps: 0, risks: [], problem };
      }
      const same = asFile(workflow);
      const link = [...this.links].find(
        ([, base]) => base.folder === project && base.file === file,
      );
      const mine = link && here.find(({ stored }) => stored.id === link[0]);
      const twin =
        same === null ? undefined : here.find(({ text: other }) => other === same);
      let state: ProjectFileState = twin === undefined ? 'new' : 'same';
      if (link !== undefined && mine !== undefined) {
        const fileChanged = !sameContent(JSON.parse(text), JSON.parse(link[1].baseFile));
        const hereChanged =
          !sameContent(essence(mine.stored.definition), essence(link[1].baseWorkflow)) ||
          this.namesOnlyHere(link[1].baseFile, project);
        if (fileChanged && hereChanged) {
          state = same !== null && mine.text === same ? 'same' : 'bothChanged';
          // Compare with this from now on.
          if (state === 'same') this.remember(mine.stored.id, project, file, text);
        } else state = fileChanged ? 'fileChanged' : hereChanged ? 'hereChanged' : 'same';
      }
      const workflowId = (mine ?? twin)?.stored.id;
      const missing: string[] = [];
      const below = nestedBelow(workflow, (id) => {
        const found = find(id);
        if (found === undefined) missing.push(id);
        return found;
      });
      return {
        file,
        name: workflow.name,
        state,
        steps: workflow.nodes.filter((n) => n.type !== 'start' && n.type !== 'end')
          .length,
        risks: workflowRisks(workflow, profiles, below.values()),
        ...(missing.length > 0 ? { missingWorkflow: true } : {}),
        stamp: text,
        ...(workflowId === undefined ? {} : { workflowId }),
      };
    });
    return { folder: project, files, more: names.length > MAX_FILES };
  }

  read(folder: string, file: string): ProjectFileContent {
    const project = this.project(folder);
    const text = this.files.get(this.path(project, file));
    if (text === undefined) throw new Error('The file is gone. Open the folder again.');
    return { text: this.localized(text, project), stamp: text };
  }

  /** Refuse a file whose content is not the one with this stamp any more. */
  check(folder: string, file: string, stamp: string): void {
    if (this.files.get(this.path(this.project(folder), file)) !== stamp)
      throw new Error(FILE_CHANGED);
  }

  link(workflowId: string, folder: string, file: string, stamp: string): void {
    this.check(folder, file, stamp);
    this.remember(workflowId, this.project(folder), file, stamp);
  }

  private remember(workflowId: string, folder: string, file: string, text: string): void {
    const baseWorkflow = structuredClone(this.stored(workflowId).definition);
    // A file belongs to one workflow.
    for (const [id, base] of this.links)
      if (base.folder === folder && base.file === file) this.links.delete(id);
    this.links.set(workflowId, { folder, file, baseFile: text, baseWorkflow });
    // Workflows that were opened first may have a step that waits for this file.
    for (const [id, base] of this.links) {
      if (base.folder !== folder || id === workflowId) continue;
      const stored = this.computer.workflows().find((w) => w.id === id);
      for (const waiting of [stored?.definition, base.baseWorkflow])
        if (waiting !== undefined)
          changeWorkflows(waiting, (step) =>
            fileBeside(step) === file ? workflowId : null,
          );
    }
    this.computer.changed();
  }

  linked(workflowId: string): ProjectLink | null {
    const link = this.links.get(workflowId);
    return link === undefined ? null : { folder: link.folder, file: link.file };
  }

  preview(workflowId: string, folder: string, file: string): ProjectSave {
    const project = this.project(folder);
    const there = this.files.get(this.path(project, file));
    const link = this.links.get(workflowId);
    const base = link?.folder === project && link.file === file ? link : undefined;
    const text = this.encode(this.stored(workflowId).definition, project, base);
    const like = (other: string): boolean =>
      there === other ||
      (there !== undefined && sameContent(JSON.parse(there), JSON.parse(other)));
    if (there !== undefined && !(base && like(base.baseFile)) && !like(text))
      throw new Error(
        base === undefined
          ? `${file} is already in this folder. Choose another name, or use Open from a project folder.`
          : CHANGED_IN_FOLDER,
      );
    const notes: string[] = [];
    if (scrubSecrets(text) !== text)
      notes.push(
        'The file seems to contain a key or a password. Remove it before you share the file.',
      );
    if (text.includes(project))
      notes.push(
        'The file names folders of this computer. Other people do not have them.',
      );
    const { definition } = this.stored(workflowId);
    for (const { node, id } of nestedSteps(definition)) {
      if (id === '' || fileBeside(id) !== null || this.fileOf(project, id) !== null)
        continue;
      const other = this.computer.workflows().find((w) => w.id === id);
      const step = node.label?.trim() || NODE_KIND_META[node.type].label;
      notes.push(
        `The step “${step}” runs ${other ? `“${other.name}”` : 'a workflow'}, which is not in this folder. Save that one here first, so that other people get both.`,
      );
    }
    if (there !== undefined && 'schemaVersion' in (JSON.parse(there) as object))
      notes.push(
        'The file becomes Orchevia Simple JSON, so its first difference in Git is large.',
      );
    return { text, stamp: text, notes };
  }

  save(workflowId: string, folder: string, file: string, stamp: string): void {
    const { text } = this.preview(workflowId, folder, file);
    if (text !== stamp)
      throw new Error(
        'This workflow changed while you looked at it. Read the new preview, then save again.',
      );
    const project = this.project(folder);
    this.files.set(this.path(project, file), text);
    this.remember(workflowId, project, file, text);
  }
}

/** A workflow without what a file does not keep: where steps are on the canvas. */
function essence(workflow: Workflow): unknown {
  return {
    ...workflow,
    nodes: workflow.nodes.map((node) => ({ ...node, position: undefined })),
  };
}

/**
 * Everyone names their AI helpers differently. A step whose helper did not
 * change here keeps the names that are in the file.
 */
function keepHelperNames(
  document: DeveloperWorkflow,
  workflow: Workflow,
  base: Base,
): void {
  const file = JSON.parse(base.baseFile) as DeveloperWorkflow;
  if ('schemaVersion' in file) return;
  document.nodes.forEach((node, index) => {
    const here = workflow.nodes[index];
    const before = base.baseWorkflow.nodes.find((old) => old.id === here?.id);
    const named = file.nodes.find(
      (old) => old.key === node.key && old.type === node.type,
    );
    if (
      before === undefined ||
      named === undefined ||
      before.config.agentProfileId !== here?.config.agentProfileId ||
      before.config.agentRole !== here?.config.agentRole
    )
      return;
    delete node.role;
    delete node.profileName;
    const { role, profileName } = named;
    // In the order of an export.
    const { config, ...rest } = node;
    document.nodes[index] = {
      ...rest,
      ...(role === undefined ? {} : { role }),
      ...(profileName === undefined ? {} : { profileName }),
      config,
    };
  });
}
