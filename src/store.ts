import type { ReactNode } from 'react';
import { unfinished } from './lib/dashboard';
import { asWritten, entryWords } from './lib/language';
import { copyName, newId, sameContent } from './lib/workflow';
import { markExact, showsExactly } from './lib/exact-steps';
import { commandEdits } from './lib/memory';
import { create } from 'zustand';
import { getBackend, mayEdit, mayRun, pairedBrowser } from './lib/backend';
import {
  PERMISSION_DEFAULT_SETTING,
  readPermissionDefault,
  type AdapterInfo,
  type AgentProfile,
  type AppPermissionDefault,
} from './lib/agents';
import type { GitHubState, McpServerConfig } from './lib/integrations';
import { EVERYTHING, type Privacy, type PrivacySettings } from './lib/private-mode';
import {
  ABILITIES_SETTING,
  NO_ABILITIES,
  serializeAbilities,
  storedAbilities,
  type AppAbilities,
  type HostAbilities,
} from './lib/abilities';
import type { Preference, StoredGeneration, WorkflowTemplate } from './lib/generation';
import type { Notification, NotificationPrefs, Schedule, Watcher } from './lib/scheduler';
import type {
  RunStatus,
  StoredNodeResult,
  StoredRun,
  StoredWorkflow,
  ToolStatus,
  ValidationIssue,
  Workflow,
} from './lib/workflow';
import { errorMessage, isSaveConflict } from './lib/errors';
import type { BuildStart } from './lib/build-start';
import { readStartWishes, withStartWish, type StartWishes } from './lib/start-wishes';
import { isTextField } from './lib/shortcuts';
import { beginUiMode } from './lib/ui-mode';
import { recordStep, takeStep, validSteps, type UndoSteps } from './lib/undo';
import type { ReplaceReason } from './lib/workflow-history';
import { lacksInstaller, type UpdateCheck } from './lib/updates';
import { isWindowOpen } from './lib/windows';
import type { DemoId } from './lib/catch-demos';
import type { TemplateDomain } from './lib/template-domains';
import type { AlongsideTarget, Glance } from './lib/alongside';
import { offersMessages } from './lib/business-apps';
import {
  CHATS_AT_ONCE,
  type Chat,
  type ChatDraft,
  type MessageSource,
} from './lib/chats';
import type { LookoutTarget } from './lib/lookout';
import { LEFT_OUT, leftOut } from './lib/older-computer';
import { NO_DRAFTS, type TaskDrafts } from './lib/role-examples';
import { newTeachDraft, type TeachDraft } from './lib/taught';

/** One CLI's detection: running, its result, or why it failed. */
export type HostAbilitiesState =
  | { kind: 'detecting'; previous: HostAbilities | null }
  | { kind: 'done'; abilities: HostAbilities }
  | { kind: 'error'; message: string };

function currentAbilities(state: HostAbilitiesState | undefined): HostAbilities | null {
  if (state?.kind === 'done') return state.abilities;
  if (state?.kind === 'detecting') return state.previous;
  return null;
}

export interface UiNotice {
  id: string;
  content: ReactNode;
  variant?: 'info' | 'warn' | 'error';
  role?: 'status' | 'alert' | 'form';
  dismissLabel?: string;
  onDismiss?: () => void;
  group?: string;
  /** Plain text of the message; the same text and variant again updates this notice. */
  text?: string;
  /** It has a button to press, so it stays longer and can be closed. */
  offers?: boolean;
  /** It is about something else than an open window, so it waits behind it. */
  waits?: boolean;
  /** Bumped when the same message is published again, to restart its lifetime. */
  revision?: number;
}

export type WorkflowIntent =
  | {
      kind: 'generate';
      goal: string;
      profileId?: string;
      /** What Home adds to the text of its box, when the goal is from there. */
      homeNote?: string;
      /** Filled in here: the page to go back to when nothing is built. */
      from?: { view: View; templateQuery: string };
    }
  /** Ask an AI what to change so that a failed run works. */
  | { kind: 'repair'; workflowId: string; runId: string }
  | { kind: 'run' }
  /** Open the start form for a rehearsal, or the examples and their test. */
  | { kind: 'rehearse' }
  | { kind: 'examples' }
  /** Whether this step needs its AI. */
  | { kind: 'lessAi'; stepId: string }
  /** The workflow as a process, and what a change would do. */
  | { kind: 'whatIf' }
  | { kind: 'new' };

/** What was typed for the AI that drafts or changes a workflow. */
export interface TypedRequest {
  goal: string;
  dir: string;
  branch: string;
  inputs: string;
  /** How it starts, once the person chose that. Else the words say it. */
  start?: BuildStart | null;
}

export type AutomationIntent =
  | { kind: 'schedule'; schedule: Schedule }
  | {
      kind: 'watcher';
      workflowId: string;
      /** What is known already, such as from a template. */
      preset?: Partial<Watcher> & Pick<Watcher, 'kind'>;
      /** The other page saved no workflow, so there is nothing to tell when
       * the person closes the form. */
      nothingSaved?: true;
      /** The comparison that the person turns into this automation. */
      alongside?: string;
    };

export type View =
  | 'home'
  | 'advisor'
  | 'assistants'
  | 'workflows'
  | 'runs'
  | 'conversations'
  | 'inbox'
  | 'sent'
  | 'records'
  | 'apps'
  | 'keys'
  | 'websites'
  | 'tools'
  | 'agents'
  | 'automations'
  | 'templates'
  | 'memory'
  | 'runMemory'
  | 'usage'
  | 'settings';

export interface WorkflowSaveState {
  status: 'saving' | 'saved' | 'error';
  error: string | null;
  /** Someone else saved this workflow first, so saving again cannot work. */
  conflict?: boolean;
}

/**
 * The list that is there, when the new one says the same. A page that follows
 * a list asks for more when it changes, and in a paired browser a question can
 * count toward the allowance of the day.
 */
const sameOrNew = <T>(there: T, read: T): T =>
  JSON.stringify(there) === JSON.stringify(read) ? there : read;

interface AppState {
  view: View;
  workflows: StoredWorkflow[];
  activeWorkflowId: string | null;
  selectedNodeId: string | null;
  validation: ValidationIssue[];
  workflowSaveStates: Record<string, WorkflowSaveState>;
  /** Changes of this session that can be undone, per workflow. */
  undoSteps: Record<string, UndoSteps>;
  // Null on native desktop. Each change of connection invalidates outstanding
  // reads without changing any saved run, schedule or offline edit.
  pairedConnection: { online: boolean } | null;
  pairedLastSeen: number;
  setPairedConnection: (online: boolean, lastSeen: number) => void;
  runsCurrent: boolean;
  automationsCurrent: boolean;
  /** Whether the last look for messages got no answer from the computer. */
  notificationsLate: boolean;
  /** `activeRuns` is from an earlier look: the last one got no answer. */
  activeRunsLate: boolean;
  confirmedRunId: string | null;
  /** The runs whose steps this connection brought, also when the next ones are late. */
  broughtRuns: { ids: readonly string[]; connection: object | null };
  /** What was typed for the first task. It stays while an AI is connected. */
  taskDrafts: TaskDrafts;
  runs: StoredRun[];
  /**
   * Runs still pending, running or waiting, however old. `runs` is the newest
   * 100; these keep Home and the sidebar count right when an older run still
   * works or waits. Merge with `mergeActiveRuns` (lib/dashboard).
   */
  activeRuns: StoredRun[];
  activeRunId: string | null;
  runResults: Record<string, StoredNodeResult[]>;
  /** Run status seen when each cached result list was requested. A terminal
   * status that still matches the run means the cached results are final. */
  runResultStatus: Record<string, RunStatus>;
  tools: ToolStatus[];
  /** The first look for command-line tools has ended. */
  toolsChecked: boolean;
  /** Explicit paths checked by the user in this detection session. */
  checkedExecutables: ToolStatus[];
  adapters: AdapterInfo[];
  profiles: AgentProfile[];
  /** The settings of these as names, for a yes to ask them in a test. `null`: nobody
   * could read them, so there is nothing to say yes to. */
  aiMarks: Record<string, string> | null;
  /** App-wide agent permission level; `null` until the user chooses. */
  agentPermissionDefault: AppPermissionDefault | null;
  /** What Claude Code steps may use from the user's own setup (Environment). */
  agentAbilities: AppAbilities;
  /** Last detection of each CLI's own setup, this session. */
  hostAbilities: Partial<Record<'claude' | 'codex', HostAbilitiesState>>;
  knownFolders: string[];
  /** Where folderless steps run (`<root>/<Workflow name>`); null until known. */
  workspaceRoot: string | null;
  /** Display only. Pairing codes and drafts stay in Connected devices. */
  pendingOnlineDraft: string | null;
  workspaceSummary: {
    legacyDevice?: string;
    applied?: number;
    online?: { id: string; name: string; revision: number }[];
    appearance?: {
      theme: 'system' | 'dark' | 'light';
      collapsed: boolean;
      revision: number;
    } | null;
    account: string;
    status: string;
    lastSync: number | null;
    connected: boolean;
    /** Browsers that wait for approval here. */
    waiting?: number;
  } | null;
  /** The Templates filter, so Home's use-case tiles can open a domain. */
  templateDomain: TemplateDomain | 'all';
  setTemplateDomain: (domain: TemplateDomain | 'all') => void;
  /** The Templates search, so the command palette can open a template. */
  templateQuery: string;
  setTemplateQuery: (query: string) => void;
  /** The built-in template whose setup the page Templates opens next. */
  templateSetup: string | null;
  openTemplateSetup: (id: string) => void;
  /**
   * Something asked for from Home or the command palette that the Workflows
   * view does once when it opens: draft a goal, start the selected
   * workflow, or create a new one.
   */
  /** A schedule or watcher that another page began, for its form. */
  pendingAutomation: AutomationIntent | null;
  /** The connection that the next start with messages reads from. */
  messageSource: MessageSource | null;
  setMessageSource: (source: MessageSource | null) => void;
  /** The conversations, those that wait for the person first. */
  chats: Chat[];
  /** How many of them it reads. More only while the person looks at more. */
  chatsMost: number;
  setChatsMost: (most: number) => void;
  refreshChats: () => Promise<void>;
  /** Answers that are not sent yet, by conversation. */
  chatDrafts: Readonly<Record<string, ChatDraft>>;
  setChatDraft: (id: string, draft: ChatDraft | null) => void;
  /** The conversation that is open on its page. An empty text shows the list. */
  openChat: string;
  setOpenChat: (id: string) => void;
  setPendingAutomation: (intent: AutomationIntent | null) => void;
  /** How new workflows should start, until that is set up. */
  startWishes: StartWishes;
  setStartWish: (workflowId: string, start: BuildStart | null) => void;
  pendingIntent: WorkflowIntent | null;
  setPendingIntent: (intent: WorkflowIntent | null) => void;
  /** What is typed in the box of Home. It stays there while other pages are open. */
  homeTask: string;
  /** Keep the last example through edits so undoing one restores the file prompt. */
  homeExample: { text: string; instruction: string } | null;
  setHomeTask: (task: string, instruction?: string | null) => void;
  /** The files that go with it, with their full paths. */
  homeFiles: readonly string[];
  /** What is typed for the AI that drafts, by what it is about (`requestKey`). It
   * stays there while other pages are open, such as Settings to repair that AI. */
  typedRequests: Readonly<Record<string, TypedRequest>>;
  /** The task for an assistant that was left for one of its jobs, by assistant. */
  typedTasks: Readonly<Record<string, { task: string; files: string }>>;
  /** The task that is being started: Home can be left in the meantime. */
  startingTask: boolean;
  /** Whether the first screen with a ready sample is open (first start, Home). */
  firstResultOpen: boolean;
  setFirstResultOpen: (open: boolean) => void;
  /** Whether the setup wizard is open (first screen, Home, Settings, Search). */
  wizardOpen: boolean;
  /** The step of setup that opens first. */
  wizardFrom: number;
  setWizardOpen: (open: boolean, from?: number) => void;
  /** The window that connects an AI. It opens over what needs one, which stays. */
  connectAiOpen: boolean;
  setConnectAiOpen: (open: boolean) => void;
  /** The dialog that looks for work the person repeats. */
  repeatsOpen: boolean;
  setRepeatsOpen: (open: boolean) => void;
  /** The window that shows what is new in a folder or on a site. */
  lookout: LookoutTarget | null;
  setLookout: (target: LookoutTarget | null) => void;
  /** The window with the demos, and the one that it starts with. */
  demo: DemoId | null;
  setDemo: (demo: DemoId | null) => void;
  /** The workflows that work alongside the person, or did. */
  observations: Glance[];
  /** The window about one of them, or the one to begin. */
  alongside: AlongsideTarget | null;
  setAlongside: (target: AlongsideTarget | null) => void;
  refreshObservations: () => Promise<void>;
  /** The window with the business apps: the id of the one that it opens with, or
   * an empty text for all of them. */
  appsOpen: string | null;
  setAppsOpen: (app: string | null) => void;
  /** What Settings → Apps looks for in the list of all apps when it opens. */
  pendingAppSearch: string | null;
  setPendingAppSearch: (query: string | null) => void;
  /** The window that learns from examples, and what was written there. */
  teachOpen: boolean;
  setTeachOpen: (open: boolean) => void;
  teachDraft: TeachDraft;
  setTeachDraft: (draft: TeachDraft) => void;
  /** What the open page is for and how it works. */
  helpOpen: boolean;
  setHelpOpen: (open: boolean) => void;
  /** Whether the keyboard shortcuts sheet is open (?, Search, Settings). */
  shortcutsOpen: boolean;
  setShortcutsOpen: (open: boolean) => void;
  /** A memory the Memory page shows when it opens (from Runs or a run's chip). */
  pendingMemoryId: string | null;
  setPendingMemoryId: (id: string | null) => void;
  /**
   * A section a Settings page scrolls to when it opens: the element id, such
   * as `settings-updates` (General) or `agent-permissions` (Your AIs).
   */
  pendingSettingsSection: string | null;
  setPendingSettingsSection: (id: string | null) => void;
  mcpServers: McpServerConfig[];
  githubState: GitHubState | null;
  schedules: Schedule[];
  watchers: Watcher[];
  notifications: Notification[];
  notificationSnapshotLoaded: boolean;
  seenNotificationIds: number[];
  notificationPrefs: NotificationPrefs | null;
  backgroundMode: boolean;
  /** Last update check (Settings → General → Updates and the app banner). */
  updateCheck: UpdateCheck | null;
  updateError: string | null;
  updateChecking: boolean;
  builtinTemplates: WorkflowTemplate[];
  userTemplates: WorkflowTemplate[];
  preferences: Preference[];
  generations: StoredGeneration[];
  selectedEdgeId: string | null;
  overlayRunId: string | null;
  overlayWorkflow: Workflow | null;
  overlayResults: StoredNodeResult[];
  loading: boolean;
  error: string | null;
  uiNotices: UiNotice[];
  pushUiNotice: (notice: Omit<UiNotice, 'id'>) => void;
  removeUiNotice: (id: string) => void;

  setView: (view: View) => void;
  refreshAll: () => Promise<void>;
  refreshWorkflows: () => Promise<void>;
  refreshRuns: () => Promise<void>;
  refreshActiveRuns: () => Promise<void>;
  refreshTools: () => Promise<void>;
  /** Read the workspace root again (after Environment changes it). */
  refreshWorkspaceRoot: () => Promise<void>;
  refreshProfiles: () => Promise<void>;
  /** The AIs and what they may do, read now. Fails when that cannot be read. */
  agentsNow: () => Promise<
    Pick<AppState, 'profiles' | 'agentPermissionDefault' | 'agentAbilities'>
  >;
  /**
   * Switch `profiles` (their own level) back to following the app-wide agent
   * permission level, then save that level. Rejects with the backend error,
   * leaving the level unsaved if any profile could not be switched.
   */
  setAgentPermissionDefault: (
    level: AppPermissionDefault,
    profiles?: AgentProfile[],
  ) => Promise<void>;
  /** Save the app-wide abilities; rejects with the backend error. */
  setAgentAbilities: (abilities: AppAbilities) => Promise<void>;
  /** What may leave this computer for every workflow without its own choice. */
  privacy: PrivacySettings;
  refreshPrivacy: () => Promise<void>;
  savePrivacyDefault: (privacy: Privacy) => Promise<void>;
  /** Run the CLI's listing commands to see what it brings (no prompt). */
  detectHostAbilities: (adapter: 'claude' | 'codex') => Promise<void>;
  refreshIntegrations: (keepGitHub?: boolean) => Promise<void>;
  refreshAutomations: () => Promise<void>;
  refreshNotifications: () => Promise<void>;
  /**
   * Ask GitHub for the latest release. With `announce`, a newer version is
   * recorded once in the Inbox (and as a desktop notification when enabled).
   */
  checkForUpdates: (announce: boolean) => Promise<void>;
  refreshLibrary: () => Promise<void>;
  selectWorkflow: (id: string | null) => void;
  selectNode: (id: string | null) => void;
  selectEdge: (id: string | null) => void;
  openRunOnCanvas: (runId: string) => Promise<boolean>;
  openRunInRuns: (runId: string) => Promise<boolean>;
  /** The assistant whose page is open. `null`: all of them. */
  assistantOpen: string | null;
  setAssistantOpen: (id: string | null) => void;
  /** The table whose entries are shown. `null`: the first that has some. */
  recordsPlace: string | null;
  openRecords: (place: string | null) => void;
  refreshRunOverlay: () => Promise<void>;
  showRunOverlay: (runId: string | null) => Promise<void>;
  updateActiveWorkflow: (workflow: Workflow) => void;
  /** Go one change back or forward, and save the result like any other edit. */
  undoWorkflow: () => void;
  redoWorkflow: () => void;
  /**
   * `base` is the revision that `definition` was made from, when the editor
   * held it for a while. A newer one saved meanwhile is a conflict. With a
   * `reason`, `definition` replaces the workflow as a whole: edits still
   * waiting are saved first and that version is kept in its history.
   */
  saveActiveWorkflow: (
    definition?: Workflow,
    base?: string,
    reason?: ReplaceReason,
  ) => Promise<StoredWorkflow | undefined>;
  deleteWorkflow: (id: string) => Promise<boolean>;
  retryWorkflowSave: (id: string) => Promise<StoredWorkflow | undefined>;
  /**
   * End a save conflict: open the newer version and drop the edits made here,
   * or first keep those edits as a separate workflow and open that.
   */
  resolveSaveConflict: (id: string, choice: 'reload' | 'copy') => Promise<void>;
  setValidation: (issues: ValidationIssue[]) => void;
  selectRun: (id: string | null) => Promise<void>;
  setError: (message: string | null) => void;
}

/** What floats over the page only calls: the whole text is in the Inbox. */
function calling(entry: { kind: string; title: string; body: string }): string {
  const [title, body] = [entry.title, entry.body].map((one) =>
    entryWords(entry.kind, one).replace(/\s+/g, ' ').trim(),
  );
  const text = `${title ?? ''}: ${body ?? ''}`;
  return asWritten(text.length <= 180 ? text : `${text.slice(0, 180).trimEnd()}…`);
}

/** Popup tone for a new Inbox entry. */
function noticeVariant(kind: string): 'info' | 'warn' | 'error' {
  if (['failure', 'schedule-blocked', 'schedule-failed', 'watcher-error'].includes(kind))
    return 'error';
  return 'warn';
}

let toolRefreshSequence = 0;
let navigationSequence = 0;
let overlayRequest = 0;
let overlayShown = 0;
let runsRefreshSequence = 0;
let activeRunsSequence = 0;
let automationsSequence = 0;
let workflowRefreshSequence = 0;
let runSelectionSequence = 0;
let notificationRefreshSequence = 0;
const workflowSaves = new Map<
  string,
  { promise: Promise<StoredWorkflow>; token: symbol; definition: Workflow }
>();
const workflowSaveTimers = new Map<string, ReturnType<typeof setTimeout>>();
const deletingWorkflows = new Set<string>();
const resolvingConflicts = new Set<string>();
/** Separate copies that a failed attempt started, by conflicting workflow. */
const conflictCopies = new Map<string, { id: string; updatedAt?: string }>();
/** Revisions that this window's own saves lead through, by workflow. */
const ownRevisions = new Map<string, Set<string>>();
/** Same text as the native check, so both are recognized as a conflict. */
const NEWER_VERSION =
  'A newer workflow was saved. Reload it or keep your edits as a separate copy.';
const CONFLICT_NOTICE =
  'This workflow was also changed somewhere else. Your edits are kept here. Choose Use newer version or Keep mine as a copy.';
/** Replacements whose reason has not reached the backend yet. */
const workflowReplacements = new Map<string, { reason: ReplaceReason }>();
/** The text field whose typing the newest undo step covers. */
let typing: { field: Element; workflowId: string } | null = null;

/** Whether this change continues the typing that the newest step covers. */
function continuesTyping(workflowId: string): boolean {
  const field = document.activeElement;
  if (field === null || !isTextField(field)) {
    typing = null;
    return false;
  }
  if (typing?.field === field && typing.workflowId === workflowId) return true;
  const started = { field, workflowId };
  typing = started;
  field.addEventListener(
    'blur',
    () => {
      if (typing === started) typing = null;
    },
    { once: true },
  );
  return false;
}

/** Without the entry of a workflow whose steps or state no longer apply. */
function without<T>(record: Record<string, T>, id: string): Record<string, T> {
  return Object.fromEntries(Object.entries(record).filter(([key]) => key !== id));
}
const NO_PRIVACY: PrivacySettings = { forAll: EVERYTHING, words: 0 };

export const useAppStore = create<AppState>()((set, get) => ({
  view: 'home',
  workflows: [],
  activeWorkflowId: null,
  selectedNodeId: null,
  validation: [],
  workflowSaveStates: {},
  undoSteps: {},
  pairedConnection: null,
  pairedLastSeen: 0,
  runsCurrent: true,
  automationsCurrent: true,
  notificationsLate: false,
  activeRunsLate: false,
  confirmedRunId: null,
  broughtRuns: { ids: [], connection: null },
  taskDrafts: NO_DRAFTS,
  setPairedConnection: (online, lastSeen) => {
    if (get().pairedConnection?.online === online) {
      // Locked computers can still send heartbeats. A new timestamp should
      // not invalidate a cached read that began while already offline.
      if (!online && get().pairedLastSeen !== lastSeen) set({ pairedLastSeen: lastSeen });
      return;
    }
    set({
      pairedConnection: { online },
      pairedLastSeen: lastSeen,
      runsCurrent: false,
      automationsCurrent: false,
      confirmedRunId: null,
      activeRuns: [],
    });
  },
  runs: [],
  activeRuns: [],
  activeRunId: null,
  runResults: {},
  runResultStatus: {},
  tools: [],
  toolsChecked: false,
  checkedExecutables: [],
  adapters: [],
  profiles: [],
  aiMarks: null,
  agentPermissionDefault: null,
  agentAbilities: NO_ABILITIES,
  privacy: NO_PRIVACY,
  hostAbilities: {},
  knownFolders: [],
  workspaceRoot: null,
  pendingOnlineDraft: null,
  workspaceSummary: null,
  templateDomain: 'all',
  setTemplateDomain: (templateDomain) => {
    set({ templateDomain });
  },
  templateQuery: '',
  setTemplateQuery: (templateQuery) => {
    set({ templateQuery });
  },
  templateSetup: null,
  openTemplateSetup: (templateSetup) => {
    set({ templateSetup });
    get().setView('templates');
  },
  pendingMemoryId: null,
  setPendingMemoryId: (pendingMemoryId) => {
    set({ pendingMemoryId });
  },
  pendingSettingsSection: null,
  setPendingSettingsSection: (pendingSettingsSection) => {
    set({ pendingSettingsSection });
  },
  pendingAutomation: null,
  messageSource: null,
  setMessageSource: (messageSource) => {
    set({ messageSource });
  },
  chats: [],
  chatsMost: CHATS_AT_ONCE,
  setChatsMost: (chatsMost) => {
    set({ chatsMost });
  },
  refreshChats: async () => {
    // An older computer has none.
    if (!offersMessages()) return;
    const most = get().chatsMost;
    const chats = await getBackend()
      .listChats(most)
      .catch(() => null);
    // The person asked for more meanwhile: that answer is on its way.
    if (chats !== null && most === get().chatsMost)
      set({ chats: sameOrNew(get().chats, chats) });
  },
  chatDrafts: {},
  setChatDraft: (id, draft) => {
    const { [id]: _before, ...others } = get().chatDrafts;
    const empty = draft === null || (draft.text === '' && draft.file === null);
    set({ chatDrafts: empty ? others : { ...others, [id]: draft } });
  },
  openChat: '',
  setOpenChat: (openChat) => {
    set({ openChat });
  },
  setPendingAutomation: (pendingAutomation) => {
    if (pendingAutomation !== null && !mayEdit()) {
      get().pushUiNotice({ content: NOT_INCLUDED, variant: 'info' });
      return;
    }
    if (
      pendingAutomation?.kind === 'watcher' &&
      pendingAutomation.preset?.kind === 'newMessage' &&
      !offersMessages()
    ) {
      get().pushUiNotice({ content: OLDER_COMPUTER, variant: 'info' });
      return;
    }
    set({ pendingAutomation });
  },
  homeTask: '',
  homeExample: null,
  setHomeTask: (homeTask, instruction) => {
    if (instruction === undefined) set({ homeTask });
    else
      set({
        homeTask,
        homeExample: instruction === null ? null : { text: homeTask, instruction },
      });
  },
  homeFiles: [],
  typedRequests: {},
  typedTasks: {},
  startingTask: false,
  startWishes: readStartWishes(),
  setStartWish: (workflowId, start) => {
    set(({ startWishes }) => ({
      startWishes: withStartWish(startWishes, workflowId, start),
    }));
  },
  pendingIntent: null,
  setPendingIntent: (pendingIntent) => {
    const { kind } = pendingIntent ?? {};
    if (
      kind === 'run' || kind === 'rehearse' ? !mayRun() : kind !== undefined && !mayEdit()
    ) {
      get().pushUiNotice({ content: NOT_INCLUDED, variant: 'info' });
      return;
    }
    const { view, templateQuery } = get();
    set({
      pendingIntent:
        pendingIntent?.kind === 'generate' && view !== 'workflows'
          ? { ...pendingIntent, from: { view, templateQuery } }
          : pendingIntent,
    });
  },
  firstResultOpen: false,
  setFirstResultOpen: (firstResultOpen) => {
    set({ firstResultOpen: firstResultOpen && mayEdit() });
  },
  wizardOpen: false,
  wizardFrom: 0,
  setWizardOpen: (wizardOpen, wizardFrom = 0) => {
    set({ wizardOpen: wizardOpen && mayEdit(), wizardFrom });
  },
  connectAiOpen: false,
  setConnectAiOpen: (connectAiOpen) => {
    if (connectAiOpen && !mayEdit())
      get().pushUiNotice({ content: NOT_INCLUDED, variant: 'info' });
    else set({ connectAiOpen });
  },
  repeatsOpen: false,
  setRepeatsOpen: (repeatsOpen) => {
    set({ repeatsOpen });
  },
  lookout: null,
  setLookout: (lookout) => {
    set({ lookout: mayEdit() ? lookout : null });
  },
  demo: null,
  setDemo: (demo) => {
    set({ demo });
  },
  observations: [],
  alongside: null,
  setAlongside: (alongside) => {
    // Only the person at the computer, or with full access, says yes.
    if (alongside !== null && alongside.kind !== 'see' && !mayEdit()) {
      get().pushUiNotice({ content: NOT_INCLUDED, variant: 'info' });
      return;
    }
    set({ alongside });
  },
  refreshObservations: async () => {
    // An older computer has none, and a failed read says nothing about them.
    const observations = await getBackend()
      .listAlongside()
      .catch(() => null);
    if (observations !== null) set({ observations });
  },
  appsOpen: null,
  setAppsOpen: (app) => {
    set({ appsOpen: mayEdit() ? app : null });
  },
  pendingAppSearch: null,
  setPendingAppSearch: (pendingAppSearch) => {
    set({ pendingAppSearch });
  },
  teachOpen: false,
  setTeachOpen: (open) => {
    set({ teachOpen: open && mayEdit() });
  },
  teachDraft: newTeachDraft(),
  setTeachDraft: (teachDraft) => {
    set({ teachDraft });
  },
  helpOpen: false,
  setHelpOpen: (helpOpen) => {
    set({ helpOpen });
  },
  shortcutsOpen: false,
  setShortcutsOpen: (shortcutsOpen) => {
    set({ shortcutsOpen });
  },
  mcpServers: [],
  githubState: null,
  schedules: [],
  watchers: [],
  notifications: [],
  notificationSnapshotLoaded: false,
  seenNotificationIds: [],
  notificationPrefs: null,
  backgroundMode: false,
  updateCheck: null,
  updateError: null,
  updateChecking: false,
  builtinTemplates: [],
  userTemplates: [],
  preferences: [],
  generations: [],
  selectedEdgeId: null,
  overlayRunId: null,
  overlayWorkflow: null,
  overlayResults: [],
  loading: false,
  error: null,
  uiNotices: [],
  pushUiNotice: (notice) => {
    const text =
      notice.text ?? (typeof notice.content === 'string' ? notice.content.trim() : '');
    // The same message again (Load after choosing a repository already loaded
    // it, a save that fails twice, a poll that keeps failing) updates the
    // visible one and restarts its lifetime: no second copy, and a focused
    // Dismiss button keeps its focus. It is the newest again, so it is in front.
    const repeats = (n: UiNotice): boolean =>
      text !== '' &&
      n.text === text &&
      n.variant === notice.variant &&
      n.group === notice.group;
    const previous = get().uiNotices.find(repeats);
    const next: UiNotice = {
      ...notice,
      ...(text === '' ? {} : { text }),
      id: previous?.id ?? newId('notice'),
      ...(previous === undefined ? {} : { revision: (previous.revision ?? 0) + 1 }),
    };
    set((current) => {
      const kept = current.uiNotices.filter(
        (n) => n.id === next.id || !notice.group || n.group !== notice.group,
      );
      return {
        uiNotices: [...kept.filter((n) => n.id !== next.id && !repeats(n)), next],
      };
    });
    // The previous copy's onDismiss is not called: after a remount it belongs
    // to an unmounted <Notice> whose owner just set this same message again.
  },
  removeUiNotice: (id) => {
    set((current) => ({ uiNotices: current.uiNotices.filter((n) => n.id !== id) }));
  },

  setView: (view) => {
    if (!viewAllowed(view)) {
      const older = view === 'conversations' && !offersMessages();
      get().pushUiNotice({
        content: older ? OLDER_COMPUTER : NOT_INCLUDED,
        variant: 'info',
      });
      return;
    }
    navigationSequence++;
    // A search the palette filled in lasts for that visit to Templates.
    set(
      get().view === 'templates' && view !== 'templates'
        ? { view, templateQuery: '' }
        : { view },
    );
  },

  refreshAll: async () => {
    // A newly paired browser starts in Simple even if the computer has years
    // of history or cannot answer the first refresh.
    if (pairedBrowser()) beginUiMode([], 0);
    set({ loading: true, error: null });
    try {
      // These two run command-line tools, which can take seconds or wait for
      // a network. Every page works without them and fills in afterwards.
      void Promise.all([get().refreshTools(), get().refreshIntegrations()]).catch(
        (err: unknown) => {
          set({ error: errorMessage(err) });
        },
      );
      await Promise.all([
        get().refreshWorkflows(),
        get().refreshRuns(),
        get().refreshWorkspaceRoot(),
        get().refreshProfiles(),
        get().refreshAutomations(),
        get().refreshNotifications(),
        get().refreshLibrary(),
        get().refreshChats(),
      ]);
      if (!pairedBrowser()) beginUiMode(get().workflows, get().runs.length);
    } catch (err) {
      set({ error: errorMessage(err) });
    } finally {
      set({ loading: false });
    }
  },

  refreshWorkflows: async () => {
    const request = ++workflowRefreshSequence;
    const backend = getBackend();
    const before = new Map(get().workflows.map((w) => [w.id, w.definition]));
    const listed = await backend.listWorkflows();
    if (request !== workflowRefreshSequence) return;
    const current = get();
    const workflows = listed.map((stored) => {
      const draft = current.workflows.find((w) => w.id === stored.id);
      const status = current.workflowSaveStates[stored.id]?.status;
      return draft &&
        (status === 'saving' ||
          status === 'error' ||
          (before.has(stored.id) && before.get(stored.id) !== draft.definition))
        ? draft
        : stored;
    });
    // Failed/new local drafts remain available even when absent from a backend list.
    for (const draft of current.workflows) {
      const status = current.workflowSaveStates[draft.id]?.status;
      if (
        (status === 'saving' || status === 'error') &&
        !workflows.some((w) => w.id === draft.id)
      )
        workflows.push(draft);
    }
    const { activeWorkflowId } = current;
    const stillExists = workflows.some((w) => w.id === activeWorkflowId);
    set({
      workflows: sameOrNew(current.workflows, workflows),
      undoSteps: validSteps(current.undoSteps, current.workflows, workflows),
      activeWorkflowId: stillExists ? activeWorkflowId : (workflows[0]?.id ?? null),
    });
  },

  refreshRuns: async () => {
    const backend = getBackend();
    const request = ++runsRefreshSequence;
    const connection = get().pairedConnection;
    const current = (): boolean =>
      request === runsRefreshSequence && connection === get().pairedConnection;
    const runs = await backend.listRuns(100).catch((error: unknown) => {
      if (connection && current()) set({ runsCurrent: false, confirmedRunId: null });
      throw error;
    });
    if (!current()) return;
    // A directly opened older run may sit outside the recent list. Retain the
    // selection across refreshes so polling cannot remove it from under Runs.
    const showRuns = (updated: StoredRun[], confirmed = true): void => {
      const finished = new Set(
        updated
          .filter((run) => ['succeeded', 'failed', 'cancelled'].includes(run.status))
          .map((run) => 'approval:' + run.id),
      );
      set((current) => ({
        runs: sameOrNew(current.runs, updated),
        runsCurrent: connection === null || (connection.online && confirmed),
        uiNotices: current.uiNotices.filter((n) => !n.group || !finished.has(n.group)),
      }));
    };
    const selected = get().activeRunId;
    if (selected !== null && !runs.some((run) => run.id === selected)) {
      try {
        const retained = await backend.getRun(selected);
        if (!current()) return;
        if (get().activeRunId !== selected) {
          return;
        }
        showRuns(retained === null ? runs : [retained, ...runs]);
      } catch {
        if (!current()) return;
        // A transient fetch failure is not evidence that the selected run was
        // deleted. Keep its cached row instead of blanking its detail pane.
        const cached = get().runs.find((run) => run.id === selected);
        if (get().activeRunId === selected)
          showRuns(cached === undefined ? runs : [cached, ...runs], cached === undefined);
      }
      return;
    }
    showRuns(runs);
  },

  refreshActiveRuns: async () => {
    const connection = get().pairedConnection;
    if (connection && !connection.online) return;
    const request = ++activeRunsSequence;
    const current = (): boolean =>
      request === activeRunsSequence && connection === get().pairedConnection;
    const activeRuns = await getBackend()
      .listActiveRuns()
      .catch((error: unknown) => {
        if (connection && current()) set({ activeRunsLate: true });
        throw error;
      });
    if (current())
      set((now) => ({
        activeRuns: sameOrNew(now.activeRuns, activeRuns),
        activeRunsLate: false,
      }));
  },

  refreshTools: async () => {
    const backend = getBackend();
    const request = ++toolRefreshSequence;
    try {
      const tools = await backend.detectTools();
      if (request === toolRefreshSequence) set({ tools, checkedExecutables: [] });
    } finally {
      // A failed check ends the wait too: its error is shown. An older check
      // says nothing about the one that replaced it.
      if (request === toolRefreshSequence) set({ toolsChecked: true });
    }
  },

  refreshWorkspaceRoot: async () => {
    // Only shown as a hint: a backend without a home folder leaves it unknown.
    try {
      set({ workspaceRoot: await getBackend().workspaceRoot() });
    } catch {
      set({ workspaceRoot: null });
    }
  },

  refreshPrivacy: async () => {
    // A desktop before 1.2 has no such choice: everything goes, as always.
    const privacy = await getBackend()
      .privacySettings()
      .catch(() => NO_PRIVACY);
    set({ privacy });
  },

  savePrivacyDefault: async (privacy) => {
    await getBackend().savePrivacyDefault(privacy);
    await get().refreshPrivacy();
  },

  refreshProfiles: async () => {
    const backend = getBackend();
    void get().refreshPrivacy();
    try {
      // First these: an AI that changes in between is asked about again.
      const aiMarks = await backend.aiMarks().catch(() => null);
      const [profiles, adapters, knownFolders, permissionDefault, abilities] =
        await Promise.all([
          backend.listAgentProfiles(),
          backend.listAdapters(),
          backend.listKnownFolders(20).catch(() => [] as string[]),
          backend.getSetting(PERMISSION_DEFAULT_SETTING).catch(() => null),
          backend.getSetting(ABILITIES_SETTING).catch(() => null),
        ]);
      set({
        profiles: sameOrNew(get().profiles, profiles),
        aiMarks,
        adapters,
        knownFolders,
        agentPermissionDefault: readPermissionDefault(permissionDefault),
        agentAbilities: storedAbilities(abilities),
      });
    } catch {
      // Browser mock before profiles exist, or Tauri command missing in
      // older builds: profiles simply stay empty.
    }
  },

  agentsNow: async () => {
    const backend = getBackend();
    const aiMarks = await backend.aiMarks().catch(() => null);
    const [profiles, permissionDefault, abilities] = await Promise.all([
      backend.listAgentProfiles(),
      backend.getSetting(PERMISSION_DEFAULT_SETTING),
      backend.getSetting(ABILITIES_SETTING),
    ]);
    const now = {
      profiles,
      aiMarks,
      agentPermissionDefault: readPermissionDefault(permissionDefault),
      agentAbilities: storedAbilities(abilities),
    };
    set(now);
    return now;
  },

  setAgentPermissionDefault: async (level, profiles = []) => {
    const backend = getBackend();
    try {
      // Profiles first, the setting last: a failed save leaves the choice
      // unmade (so the question and its error stay on screen), and never
      // grants more than what was chosen.
      for (const profile of profiles)
        await backend.saveAgentProfile({ ...profile, permissionLevel: 'appDefault' });
      await backend.setSetting(PERMISSION_DEFAULT_SETTING, level);
      set({ agentPermissionDefault: level });
    } finally {
      await get().refreshProfiles();
    }
  },

  setAgentAbilities: async (abilities) => {
    await getBackend().setSetting(ABILITIES_SETTING, serializeAbilities(abilities));
    const aiMarks = await getBackend()
      .aiMarks()
      .catch(() => null);
    set({ agentAbilities: abilities, aiMarks });
  },

  detectHostAbilities: async (adapter) => {
    set((state) => ({
      hostAbilities: {
        ...state.hostAbilities,
        [adapter]: {
          kind: 'detecting',
          previous: currentAbilities(state.hostAbilities[adapter]),
        },
      },
    }));
    try {
      const abilities = await getBackend().detectAgentAbilities(adapter);
      set((state) => ({
        hostAbilities: { ...state.hostAbilities, [adapter]: { kind: 'done', abilities } },
      }));
    } catch (err) {
      set((state) => ({
        hostAbilities: {
          ...state.hostAbilities,
          [adapter]: { kind: 'error', message: errorMessage(err) },
        },
      }));
    }
  },

  refreshIntegrations: async (keepGitHub = false) => {
    const backend = getBackend();
    try {
      // A periodic browser refresh must not spawn the GitHub CLI.
      if (keepGitHub) {
        set({ mcpServers: await backend.listMcpServers() });
        return;
      }
      // The saved servers must not wait for the GitHub sign-in check.
      await Promise.all([
        backend.listMcpServers().then((mcpServers) => {
          set({ mcpServers });
        }),
        backend.githubState().then((githubState) => {
          set({ githubState });
        }),
      ]);
    } catch {
      // Mock or older backend: leave previous values.
    }
  },

  refreshAutomations: async () => {
    const backend = getBackend();
    const connection = get().pairedConnection;
    const request = ++automationsSequence;
    try {
      const [schedules, watchers, prefs, background, observations] = await Promise.all([
        backend.listSchedules().catch(() => null),
        backend.listWatchers().catch(() => null),
        backend.getNotificationPrefs().catch(() => null),
        backend.getSetting('background.mode').catch(() => undefined),
        // An older computer has none.
        backend.listAlongside().catch(() => null),
      ]);
      if (request !== automationsSequence || connection !== get().pairedConnection)
        return;
      set({
        // An unsuccessful read cannot tell us that an automation was deleted.
        schedules: schedules ?? get().schedules,
        watchers: watchers ?? get().watchers,
        automationsCurrent:
          (connection === null || connection.online) &&
          schedules !== null &&
          watchers !== null,
        // A failed read says nothing about them.
        observations: observations ?? get().observations,
        notificationPrefs: prefs ?? get().notificationPrefs,
        backgroundMode:
          background === undefined ? get().backgroundMode : background === '1',
      });
    } catch {
      // Mock backend: stay empty.
    }
  },

  refreshNotifications: async () => {
    const backend = getBackend();
    const request = ++notificationRefreshSequence;
    try {
      const notifications = await backend.listNotifications(100);
      if (request !== notificationRefreshSequence) return;
      const current = get();
      const seen = new Set(current.seenNotificationIds);
      const incoming = notifications.filter((n) => !n.read && !seen.has(n.id));
      for (const notification of notifications) seen.add(notification.id);
      set({
        notifications: sameOrNew(current.notifications, notifications),
        notificationsLate: false,
        seenNotificationIds: [...seen],
        notificationSnapshotLoaded: true,
      });
      // The first snapshot belongs to Inbox history; never replay it as popups.
      if (current.notificationSnapshotLoaded) {
        for (const notification of incoming.sort((a, b) => a.id - b.id)) {
          // The update banner already shows new releases, and a workflow that
          // works alongside the person is quiet: its line waits in the Inbox.
          const quiet = ['update', 'success', 'schedule-started', 'alongside'];
          if (quiet.includes(notification.kind)) continue;
          const approval = notification.kind === 'approval' && notification.runId;
          if (
            approval &&
            get().runs.some(
              (run) =>
                run.id === approval &&
                ['succeeded', 'failed', 'cancelled'].includes(run.status),
            )
          )
            continue;
          get().pushUiNotice({
            ...(approval ? { group: 'approval:' + approval } : {}),
            content: calling(notification),
            waits: true,
            // In the Inbox the entry itself is on the page, so this one goes
            // away by itself and does not stay in front of the buttons.
            variant: get().view === 'inbox' ? 'info' : noticeVariant(notification.kind),
          });
        }
      }
    } catch {
      if (request === notificationRefreshSequence && pairedBrowser() !== null)
        set({ notificationsLate: true });
    }
  },

  checkForUpdates: async (announce) => {
    if (get().updateChecking) return;
    set({ updateChecking: true });
    try {
      const backend = getBackend();
      const result = await backend.checkForUpdate();
      set({ updateCheck: result, updateError: null });
      // A later check announces a release that has no Windows installer yet.
      if (
        announce &&
        result.updateAvailable &&
        !lacksInstaller(result.latest, await backend.desktopInfo().catch(() => null))
      ) {
        const created = await backend
          .recordUpdateNotice(result.latest.version)
          .catch(() => false);
        if (created) await get().refreshNotifications();
      }
    } catch (err) {
      set({ updateError: errorMessage(err) });
    } finally {
      set({ updateChecking: false });
    }
  },

  refreshLibrary: async () => {
    const backend = getBackend();
    try {
      const [templates, preferences, generations] = await Promise.all([
        backend.listTemplates().catch(() => null),
        backend.listPreferences().catch(() => null),
        backend.listGenerations(50).catch(() => null),
      ]);
      // What got no answer stays as it was.
      set((now) => ({
        builtinTemplates: templates?.builtin ?? now.builtinTemplates,
        userTemplates: templates?.user ?? now.userTemplates,
        preferences: preferences ?? now.preferences,
        generations: generations ?? now.generations,
      }));
    } catch {
      // Mock backend: stay empty.
    }
  },

  selectWorkflow: (id) => {
    navigationSequence++;
    set({
      overlayRunId: null,
      overlayWorkflow: null,
      overlayResults: [],
      activeWorkflowId: id,
      selectedNodeId: null,
      selectedEdgeId: null,
      validation: [],
    });
  },

  selectNode: (id) => {
    set({ selectedNodeId: id, selectedEdgeId: null });
  },

  selectEdge: (id) => {
    set({ selectedEdgeId: id, selectedNodeId: null });
  },

  openRunOnCanvas: async (runId) => {
    const request = ++navigationSequence;
    const backend = getBackend();
    const connection = get().pairedConnection;
    const [run, workflow] = await Promise.all([
      backend.getRun(runId),
      backend.getRunWorkflow(runId),
    ]);
    // After the run, so the steps of a finished one are complete.
    const results = await backend.getRunResults(runId);
    if (run === null || workflow === null)
      throw new Error(`Unknown run '${runId}' or its saved workflow is unavailable.`);
    if (request !== navigationSequence || connection !== get().pairedConnection)
      return false;
    set({
      view: 'workflows',
      templateQuery: '',
      activeRunId: runId,
      activeWorkflowId: run.workflowId,
      overlayRunId: runId,
      overlayWorkflow: workflow,
      overlayResults: results,
      selectedNodeId: null,
      selectedEdgeId: null,
      validation: [],
      runs: [run, ...get().runs.filter((r) => r.id !== run.id)],
    });
    return true;
  },
  refreshRunOverlay: async () => {
    const { overlayRunId } = get();
    if (overlayRunId === null) return;
    const request = ++overlayRequest;
    const results = await getBackend().getRunResults(overlayRunId);
    // An answer that a later one overtook is older than what is on the screen.
    if (get().overlayRunId !== overlayRunId || request < overlayShown) return;
    overlayShown = request;
    set({ overlayResults: results });
  },
  showRunOverlay: async (runId) => {
    if (runId === null) {
      navigationSequence++;
      set({ overlayRunId: null, overlayWorkflow: null, overlayResults: [] });
      return;
    }
    await get().openRunOnCanvas(runId);
  },
  assistantOpen: null,
  setAssistantOpen: (assistantOpen) => {
    set({ assistantOpen });
  },
  recordsPlace: null,
  openRecords: (place) => {
    set({ recordsPlace: place });
    get().setView('records');
  },
  openRunInRuns: async (runId) => {
    // Inbox "Open run": show this exact run in Runs, not the canvas overlay.
    // Fetches by run ID so older runs outside listRuns(100) still resolve,
    // and runs whose workflow was deleted still open (the stored run row is
    // what Runs renders; its snapshot workflow loads like any selection).
    const request = ++navigationSequence;
    const selection = ++runSelectionSequence;
    const connection = get().pairedConnection;
    if (connection && !connection.online && get().runs.some((r) => r.id === runId)) {
      set({ view: 'runs', templateQuery: '', activeRunId: runId });
      return true;
    }
    const backend = getBackend();
    const run = await backend.getRun(runId);
    if (run === null) throw new Error(`Unknown run '${runId}'.`);
    if (
      connection !== get().pairedConnection ||
      request !== navigationSequence ||
      selection !== runSelectionSequence
    )
      return false;
    // Load before mounting Runs: its mount refresh selects the run again and
    // would otherwise invalidate this navigation before Inbox can mark read.
    const results = await backend.getRunResults(runId);
    if (
      connection !== get().pairedConnection ||
      request !== navigationSequence ||
      selection !== runSelectionSequence
    )
      return false;
    // A pending recent-list/retention fetch must not remove this older run.
    runsRefreshSequence++;
    set({
      view: 'runs',
      templateQuery: '',
      activeRunId: runId,
      confirmedRunId: runId,
      broughtRuns: withRun(get().broughtRuns, runId, connection),
      runs: [run, ...get().runs.filter((existing) => existing.id !== runId)],
      ...withResults(get(), runId, results, run.status),
    });
    return true;
  },

  updateActiveWorkflow: (edited) => {
    const before = editableWorkflow(edited.id);
    if (before === undefined) return;
    // From the moment that a step after an approval sends something, the approval
    // shows it. One that a person switched off by hand stays off.
    changeDraft(
      markExact(edited, (approval) => !showsExactly(before.definition, approval.id)),
    );
  },

  undoWorkflow: () => {
    takeUndoStep('undo');
  },
  redoWorkflow: () => {
    takeUndoStep('redo');
  },

  saveActiveWorkflow: async (definition, base, reason) => {
    const { activeWorkflowId, overlayRunId } = get();
    if (overlayRunId !== null || activeWorkflowId === null) return;
    if (definition !== undefined) {
      if (definition.id !== activeWorkflowId) return;
      const id = activeWorkflowId;
      refuseNewer(definition, base);
      if (reason !== undefined) {
        // The edits so far are the version to keep, so they are saved first. A
        // paired browser queues its saves in order and may be offline: do not
        // wait for them there. Edits that cannot be saved are not replaced:
        // they would exist nowhere once the app closes.
        let from = base;
        while (
          workflowSaveTimers.has(id) ||
          (!pairedBrowser() && get().workflowSaveStates[id]?.status === 'error')
        ) {
          if (deletingWorkflows.has(id)) return;
          const waiting = persistWorkflow(id);
          if (pairedBrowser()) {
            waiting.catch(() => undefined);
            continue;
          }
          const saved = await waiting;
          if (from !== undefined) from = saved?.updatedAt ?? from;
        }
        if (editableWorkflow(id) === undefined) return;
        refuseNewer(definition, from);
        workflowReplacements.set(id, { reason });
      }
      // A replacement is one step of its own, also from a focused text field.
      typing = null;
      // An earlier version comes back as it was.
      if (reason === 'restore') changeDraft(definition);
      else get().updateActiveWorkflow(definition);
      typing = null;
    }
    return persistWorkflow(activeWorkflowId);
  },

  deleteWorkflow: async (id) => {
    if (deletingWorkflows.has(id)) return false;
    deletingWorkflows.add(id);
    clearTimeout(workflowSaveTimers.get(id));
    workflowSaveTimers.delete(id);
    try {
      // A write already running cannot be cancelled. Wait for the entire queue
      // before deleting, and block fresh writes while the deletion is pending.
      await workflowSaves.get(id)?.promise.catch(() => {});
      const deleted = await getBackend().deleteWorkflow(id);
      if (!deleted)
        throw new Error(
          'Workflow could not be deleted. Check whether it has an active run.',
        );
      workflowRefreshSequence++;
      const current = get();
      const workflows = current.workflows.filter((w) => w.id !== id);
      workflowReplacements.delete(id);
      set({
        workflows,
        workflowSaveStates: without(current.workflowSaveStates, id),
        undoSteps: without(current.undoSteps, id),
        ...(current.activeWorkflowId === id
          ? {
              activeWorkflowId: workflows[0]?.id ?? null,
              selectedNodeId: null,
              selectedEdgeId: null,
              validation: [],
            }
          : {}),
      });
      return true;
    } catch (err: unknown) {
      set({
        workflowSaveStates: {
          ...get().workflowSaveStates,
          [id]: {
            status: 'error',
            error: 'Deletion failed; draft retained. ' + errorMessage(err),
          },
        },
      });
      throw err;
    } finally {
      deletingWorkflows.delete(id);
    }
  },

  retryWorkflowSave: async (id) => persistWorkflow(id),

  resolveSaveConflict: async (id, choice) => {
    if (resolvingConflicts.has(id)) return;
    resolvingConflicts.add(id);
    const backend = getBackend();
    const draft = (): Workflow | undefined =>
      get().workflows.find((w) => w.id === id)?.definition;
    // Trying again after a failure continues with the same copy, unless
    // someone has edited that one since: then it stays as it is.
    const startCopy = async (): Promise<{ id: string; updatedAt?: string }> => {
      const earlier = conflictCopies.get(id);
      if (earlier !== undefined) {
        const found = await backend.getWorkflow(earlier.id);
        // After a lost answer its revision is unknown. An untouched copy still
        // has the one it was created with.
        const expected = earlier.updatedAt ?? found?.createdAt;
        const edits = get().workflowSaveStates[earlier.id];
        if (
          found?.updatedAt === expected &&
          (edits === undefined || edits.status === 'saved')
        ) {
          if (found) earlier.updatedAt = found.updatedAt;
          return earlier;
        }
      }
      const next = { id: newId('wf') };
      conflictCopies.set(id, next);
      return next;
    };
    let copy: StoredWorkflow | null = null;
    let newer: StoredWorkflow | undefined;
    let sent: Workflow | undefined;
    try {
      const started = choice === 'copy' ? await startCopy() : null;
      let latest: Workflow | undefined;
      do {
        latest = draft();
        if (started !== null && latest !== undefined) {
          sent = latest;
          copy = await backend.saveWorkflow(
            { ...latest, id: started.id, name: copyName(latest.name) },
            started.updatedAt,
            id,
          );
          started.updatedAt = copy.updatedAt;
        }
        // The list also tells a paired browser which version it now edits.
        newer = (await backend.listWorkflows()).find((w) => w.id === id);
        // Edits can still arrive during both requests. Keep those too.
      } while (choice === 'copy' && draft() !== latest);
    } finally {
      resolvingConflicts.delete(id);
    }
    conflictCopies.delete(id);
    workflowRefreshSequence++;
    const current = get();
    const open = current.activeWorkflowId === id;
    const workflows = current.workflows.flatMap((w) =>
      w.id === id ? (newer ? [newer] : []) : w.id === copy?.id ? [] : [w],
    );
    // A refresh after an earlier try may have listed the copy already.
    if (copy) workflows.unshift(copy);
    workflowReplacements.delete(id);
    set({
      workflows,
      workflowSaveStates: without(current.workflowSaveStates, id),
      // Undoing further would bring back what the newer version replaced.
      undoSteps: without(current.undoSteps, id),
    });
    if (open) get().selectWorkflow(copy?.id ?? newer?.id ?? workflows[0]?.id ?? null);
    if (copy && sent && pairedBrowser() !== null && leftOut(sent, copy.definition))
      get().pushUiNotice({
        content: LEFT_OUT,
        variant: 'warn',
        group: saveMessages(copy.id),
      });
  },

  setValidation: (validation) => {
    set({ validation });
  },

  selectRun: async (id) => {
    const request = ++runSelectionSequence;
    runsRefreshSequence++;
    const connection = get().pairedConnection;
    set({ activeRunId: id });
    if (id === null || (connection && !connection.online)) return;
    const backend = getBackend();
    const status = get().runs.find((run) => run.id === id)?.status;
    const results = await backend.getRunResults(id).catch((error: unknown) => {
      if (
        connection &&
        request === runSelectionSequence &&
        connection === get().pairedConnection
      )
        set({ confirmedRunId: null });
      throw error;
    });
    if (
      request !== runSelectionSequence ||
      get().activeRunId !== id ||
      connection !== get().pairedConnection
    )
      return;
    set({
      confirmedRunId: id,
      broughtRuns: withRun(get().broughtRuns, id, connection),
      ...withResults(get(), id, results, status),
    });
  },

  setError: (error) => {
    set({ error });
  },
}));

/** A run whose steps came. Those that came over another connection are too old. */
function withRun(
  before: AppState['broughtRuns'],
  id: string,
  connection: object | null,
): AppState['broughtRuns'] {
  const ids = before.connection === connection ? before.ids : [];
  return { ids: ids.includes(id) ? ids : [...ids, id], connection };
}

/** How many runs that ended keep their steps, besides the open one. Without a
 * connection a browser can only show what it has, so it keeps more. */
const KEPT_RESULTS = { here: 5, elsewhere: 20 };

/** The steps of a run, together with those of the runs that were open lately. */
function withResults(
  { runs, activeRunId, runResults, runResultStatus, pairedConnection }: AppState,
  id: string,
  results: StoredNodeResult[],
  status: RunStatus | undefined,
): Pick<AppState, 'runResults' | 'runResultStatus'> {
  // Identical results keep their identity so views and findings do not redo work.
  const cached = runResults[id] ?? [];
  const same = runResults[id] !== undefined && sameNodeResults(cached, results);
  const statuses =
    status === undefined || runResultStatus[id] === status
      ? runResultStatus
      : { ...runResultStatus, [id]: status };
  if (same) return { runResults, runResultStatus: statuses };
  const live = new Set(runs.filter(unfinished).map((run) => run.id));
  const ended = Object.keys(runResults).filter(
    (one) => one !== id && one !== activeRunId && !live.has(one),
  );
  const most = pairedConnection === null ? KEPT_RESULTS.here : KEPT_RESULTS.elsewhere;
  const gone = new Set(ended.slice(0, Math.max(0, ended.length - most)));
  const kept = <T>(all: Record<string, T>): Record<string, T> =>
    Object.fromEntries(
      Object.entries(all).filter(([one]) => one !== id && !gone.has(one)),
    );
  const { [id]: known } = statuses;
  return {
    // The newest is the last one, so the oldest goes first. A step that did not
    // change stays the same one.
    runResults: {
      ...kept(runResults),
      [id]: results.map((row, at) => {
        const before = cached[at];
        return before !== undefined && sameNodeResults([before], [row]) ? before : row;
      }),
    },
    runResultStatus: { ...kept(statuses), ...(known !== undefined && { [id]: known }) },
  };
}

/** Every field of every row matches (output, attempts, usage, timing, recovery). */
export function sameNodeResults(a: StoredNodeResult[], b: StoredNodeResult[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((left, index) => {
    const right = b[index];
    if (right === undefined) return false;
    const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
    for (const key of keys) {
      if (
        !Object.is(
          (left as unknown as Record<string, unknown>)[key],
          (right as unknown as Record<string, unknown>)[key],
        )
      )
        return false;
    }
    return true;
  });
}

export function selectActiveWorkflow(state: AppState): StoredWorkflow | null {
  return state.workflows.find((w) => w.id === state.activeWorkflowId) ?? null;
}

const NOT_INCLUDED =
  'The access of this browser does not include this. Change it on the computer, in Connected devices.';
/** A browser can be newer than the computer that it works with. */
const OLDER_COMPUTER =
  'Conversations need a newer Orchevia on your computer. Update it there.';
/** Pages that show something without changing it. */
const SHOWN: readonly View[] = [
  'home',
  'advisor',
  'assistants',
  'workflows',
  'runs',
  'automations',
  'conversations',
  'inbox',
  'sent',
  'records',
  'settings',
  'usage',
];
/** Whether the menu has Conversations. Only who talks with customers through
 * Orchevia needs it, and a search finds it for everybody else. */
export const showsConversations = ({
  view,
  chats,
  watchers,
}: Pick<AppState, 'view' | 'chats' | 'watchers'>): boolean =>
  offersMessages() &&
  (view === 'conversations' ||
    chats.length > 0 ||
    watchers.some(({ kind }) => kind === 'newMessage'));

/** Whether this window offers a page. A paired browser may have less access, and
 * its computer may be older. */
export function viewAllowed(view: View): boolean {
  if (view === 'conversations' && !offersMessages()) return false;
  return mayEdit() || SHOWN.includes(view);
}

/** The open workflow, unless a run is shown or it is being deleted. */
function editableWorkflow(id: string): StoredWorkflow | undefined {
  if (!mayEdit()) return undefined;
  const { overlayRunId, activeWorkflowId, workflows } = useAppStore.getState();
  if (overlayRunId !== null || id !== activeWorkflowId || deletingWorkflows.has(id))
    return undefined;
  return workflows.find((w) => w.id === id);
}

/**
 * Whether a workflow is another one than `seen`, which was on the screen: somebody else
 * changed it, or a computer with an older Orchevia dropped a part of it. What this window
 * saved itself comes back without its empty fields: that is no change.
 */
export function changedElsewhere(
  seen: StoredWorkflow,
  now: StoredWorkflow | undefined,
): boolean {
  if (now === undefined) return true;
  const own = ownRevisions.get(seen.id);
  if (own?.has(seen.updatedAt) && own.has(now.updatedAt))
    return leftOut(seen.definition, now.definition);
  return !sameContent(now.definition, seen.definition);
}

/**
 * Keep `definition` as a conflicting draft when the list already shows a
 * version newer than the one it was made from. Saving on top of that version
 * would drop it without asking.
 */
function refuseNewer(definition: Workflow, base: string | undefined): void {
  const { id, name } = definition;
  const state = useAppStore.getState();
  const current = state.workflows.find((w) => w.id === id);
  if (base === undefined || current === undefined || current.updatedAt === base) return;
  const own = ownRevisions.get(id);
  if (own?.has(base) && own.has(current.updatedAt)) return;
  useAppStore.setState({
    workflows: state.workflows.map((w) =>
      w.id === id ? { ...w, name, definition, updatedAt: base } : w,
    ),
    workflowSaveStates: {
      ...state.workflowSaveStates,
      [id]: { status: 'error', error: NEWER_VERSION, conflict: true },
    },
    // The steps lead to the newer version, not to this draft.
    undoSteps: without(state.undoSteps, id),
  });
  state.pushUiNotice({ content: CONFLICT_NOTICE, variant: 'error' });
  throw new Error(NEWER_VERSION);
}

/** Show a changed draft and save it shortly after the last change. */
/** A change that Undo takes back. */
function changeDraft(workflow: Workflow): void {
  const before = editableWorkflow(workflow.id);
  if (before === undefined) return;
  const { undoSteps } = useAppStore.getState();
  const earlier = undoSteps[workflow.id];
  const continues = continuesTyping(workflow.id);
  const steps = recordStep(earlier, before.definition, workflow, continues);
  // A first key that changed nothing made no step for the next to continue.
  if (!continues && steps === earlier) typing = null;
  useAppStore.setState({ undoSteps: { ...undoSteps, [workflow.id]: steps } });
  replaceDraft(workflow);
}

/** What the last save of a workflow says. The next one takes its place. */
const saveMessages = (id: string): string => `workflow-save:${id}`;

function replaceDraft(workflow: Workflow): void {
  const { id, name } = workflow;
  const { workflows, workflowSaveStates, uiNotices } = useAppStore.getState();
  useAppStore.setState({
    // “Saved” that still waits behind a window is about an older draft now.
    ...(isWindowOpen() && {
      uiNotices: uiNotices.filter(
        (one) => one.waits !== true || one.group !== saveMessages(id),
      ),
    }),
    workflows: workflows.map((w) =>
      w.id === id ? { ...w, name, definition: workflow } : w,
    ),
  });
  // Keep collecting edits during a conflict, but do not try to save them
  // until the person has chosen a version.
  if (workflowSaveStates[id]?.conflict) return;
  useAppStore.setState({
    workflowSaveStates: {
      ...workflowSaveStates,
      [id]: { status: 'saving', error: null },
    },
  });
  clearTimeout(workflowSaveTimers.get(id));
  workflowSaveTimers.set(
    id,
    setTimeout(() => {
      workflowSaveTimers.delete(id);
      void persistWorkflow(id).catch(() => {});
    }, 350),
  );
}

/** Save what the editor still holds. Returns the workflows that could not be
 * saved, such as one that was also changed somewhere else. */
export async function saveOpenEdits(): Promise<string[]> {
  const failed: string[] = [];
  const { workflowSaveStates, workflows } = useAppStore.getState();
  for (const { id, name } of workflows) {
    const status = workflowSaveStates[id]?.status;
    if (status !== 'saving' && status !== 'error') continue;
    await persistWorkflow(id).catch(() => failed.push(name));
  }
  return failed;
}

function takeUndoStep(direction: 'undo' | 'redo'): void {
  const state = useAppStore.getState();
  const id = state.activeWorkflowId;
  const steps = id === null ? undefined : state.undoSteps[id];
  const current = id === null ? undefined : editableWorkflow(id);
  if (id === null || steps === undefined || current === undefined) return;
  typing = null;
  const step = takeStep(steps, current.definition, direction);
  const { selectedNodeId, selectedEdgeId } = state;
  useAppStore.setState({
    undoSteps: {
      ...state.undoSteps,
      // Only steps without a difference were left in this direction.
      [id]: step?.steps ?? { ...steps, [direction === 'undo' ? 'past' : 'future']: [] },
    },
    ...(step && {
      selectedNodeId: step.workflow.nodes.some((n) => n.id === selectedNodeId)
        ? selectedNodeId
        : null,
      selectedEdgeId: step.workflow.edges.some((e) => e.id === selectedEdgeId)
        ? selectedEdgeId
        : null,
    }),
  });
  if (step) replaceDraft(step.workflow);
}

/** All editor mutations share this queue, including saves after changing views. */
async function persistWorkflow(id: string): Promise<StoredWorkflow | undefined> {
  if (deletingWorkflows.has(id)) return;
  clearTimeout(workflowSaveTimers.get(id));
  workflowSaveTimers.delete(id);
  const active = useAppStore.getState().workflows.find((w) => w.id === id);
  if (active === undefined) return;
  // It would be refused again. The two conflict choices stay on screen.
  const known = useAppStore.getState().workflowSaveStates[id];
  if (known?.conflict) throw new Error(known.error ?? NEWER_VERSION);
  const workflow = active.definition;
  const replacement = workflowReplacements.get(id);
  const pending = workflowSaves.get(id);
  if (pending?.definition === workflow) return pending.promise;
  const backend = getBackend();
  const navigation = navigationSequence;
  const token = Symbol();
  const status = (state: WorkflowSaveState): void => {
    useAppStore.setState((current) => ({
      workflowSaveStates: { ...current.workflowSaveStates, [id]: state },
    }));
  };
  status({ status: 'saving', error: null });
  const saving: Promise<StoredWorkflow> = (async () => {
    // A paired save is chained in the durable browser outbox. Waiting here
    // would leave every subsequent offline edit only in this tab's memory.
    const earlier = pairedBrowser()
      ? undefined
      : await pending?.promise.catch(() => undefined);
    const previous = await backend.getWorkflow(id);
    const before = previous ? structuredClone(previous.definition) : null;
    // An earlier save in this queue may already have named the replacement.
    const reason =
      replacement !== undefined && workflowReplacements.get(id) === replacement
        ? replacement.reason
        : undefined;
    const base = earlier?.updatedAt ?? active.updatedAt;
    const stored = await backend.saveWorkflow(
      workflow,
      base,
      ...(reason === undefined ? [] : [undefined, reason]),
    );
    if (workflowReplacements.get(id) === replacement) workflowReplacements.delete(id);
    const own = ownRevisions.get(id);
    if (own?.has(base)) own.add(stored.updatedAt);
    else ownRevisions.set(id, new Set([base, stored.updatedAt]));
    // Carry a completed save's revision forward at once. The next keystroke
    // or undo may supersede its content while validation still runs.
    useAppStore.setState((s) => ({
      workflows: s.workflows.map((w) =>
        w.id === id && w.updatedAt === base ? { ...w, updatedAt: stored.updatedAt } : w,
      ),
    }));
    const validation = await backend.validateWorkflow(workflow).catch((err: unknown) => {
      useAppStore.setState({
        error: 'Workflow saved. Validation failed: ' + errorMessage(err),
      });
      return null;
    });
    const current = useAppStore.getState();
    const unchanged = current.workflows.find((w) => w.id === id)?.definition === workflow;
    if (unchanged && workflowSaves.get(id)?.token === token) {
      useAppStore.setState({
        workflows: current.workflows.map((w) => (w.id === stored.id ? stored : w)),
        ...(validation !== null &&
        navigation === navigationSequence &&
        current.activeWorkflowId === id &&
        current.overlayRunId === null
          ? { validation }
          : {}),
      });
      status({ status: 'saved', error: null });
      current.pushUiNotice(
        pairedBrowser() !== null && leftOut(workflow, stored.definition)
          ? { content: LEFT_OUT, variant: 'warn', group: saveMessages(id) }
          : { content: 'Saved', group: saveMessages(id), waits: true },
      );
    }
    if (before && stored.definition.defaults?.repoDir?.trim()) {
      try {
        const context = await backend.getProjectMemoryContext(
          stored.definition.defaults.repoDir,
        );
        const observations = commandEdits(before, stored.definition, context.scope);
        if (observations.length) {
          await backend.observeEdits(observations);
          await useAppStore.getState().refreshLibrary();
        }
      } catch (err: unknown) {
        useAppStore.setState({
          error: 'Workflow saved. Memory observation failed: ' + errorMessage(err),
        });
      }
    }
    return stored;
  })();
  workflowSaves.set(id, { promise: saving, token, definition: workflow });
  try {
    return await saving;
  } catch (err: unknown) {
    if (
      workflowSaves.get(id)?.token === token &&
      useAppStore.getState().workflows.find((w) => w.id === id)?.definition === workflow
    ) {
      const conflict = isSaveConflict(errorMessage(err));
      status({
        status: 'error',
        error: errorMessage(err),
        ...(conflict ? { conflict } : {}),
      });
      useAppStore.getState().pushUiNotice({
        content: conflict ? CONFLICT_NOTICE : 'Save failed: ' + errorMessage(err),
        variant: 'error',
        group: saveMessages(id),
      });
    }
    throw err;
  } finally {
    if (workflowSaves.get(id)?.token === token) workflowSaves.delete(id);
  }
}
