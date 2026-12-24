import {
  useGenerationProgress,
  GenerationProgress,
  GenerationTimings,
} from './GenerationProgress';
import { allNames, doneAgain, doneAgainAsBefore, goOn, showStarted } from '../lib/go-on';
import { canOnlyRead, canRehearse } from '../lib/rehearsal';
import { DraftChecks } from './DraftChecks';
import { StartRunDialog, UsageLimitsDialog, type StartMode } from './RunControls';
import { TouchDetails, TouchDialog } from './TouchLabel';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ADAPTER_LABELS,
  agentInstall,
  presetInstall,
  AGENT_SETUP_GUIDE,
  agentSignIn,
  installIsCommand,
  profilePreset,
  hasFullAccess,
  withAppDefault,
  withUniqueName,
  isCliAdapter,
  supportsProfileControls,
  BUILTIN_ADAPTERS,
  applySupportedSessions,
  createRoleProfile,
  roleProfileLabel,
  profilesForRole,
  profileInstalled,
  profileToolId,
  profileOptionLabel,
  roleLabel,
  type AgentProfile,
} from '../lib/agents';
import { CopyButton } from './CopyButton';
import type { McpServerConfig } from '../lib/integrations';
import { SimilarStarts } from './SimilarStarts';
import { StepAppPicker } from './StepAppPicker';
import { StepWorkflowPicker } from './StepWorkflowPicker';
import { OpenFromProject, SaveToProject } from './ProjectFiles';
import type { Imported } from './importWorkflow';
import { getBackend, mayEdit, mayRefresh, mayRun, pairedBrowser } from '../lib/backend';
import { EditOnly } from './EditOnly';
import { mergeActiveRuns, workflowHighlights } from '../lib/dashboard';
import { runFoldersLeaving } from '../lib/leaving-folders';
import { NESTED_CODES, workflowsUsing } from '../lib/nested';
import {
  DRAFTER_STORAGE_KEY,
  applyAssistancePreview,
  assistanceChanges,
  defaultDrafter,
  reviewAssignments,
  checkedApp,
  discoverApp,
  drafterOptions,
  drafterValue,
  liveDrafter,
  type DrafterChoice,
  assistanceRepoDir,
  resolveAssistanceProfile,
  type AssistanceMode,
  describeGeneratedStep,
  draftSources,
  suggestedPicks,
  parseInputDeclarations,
  generationRequest,
  changedReviewedHelpers,
  changedReviewedWorkflows,
  resolveGeneratorProfile,
  summarizeGenerationExplanation,
  type GenerationPreview,
  type ProjectMemoryContext,
} from '../lib/generation';
import {
  createAgentDemoWorkflow,
  createCommitPrWorkflow,
  copyName,
  createEmptyWorkflow,
  createReviewLoopDemoWorkflow,
  createReviewWorkflow,
  newId,
  sameContent,
  SETUP_ISSUE_CODES,
  validateWorkflowLocal,
  type ValidationIssue,
  type Workflow,
  type WorkflowNode,
  type StoredWorkflow,
} from '../lib/workflow';
import { selectActiveWorkflow, useAppStore, type WorkflowIntent } from '../store';
import { confirmDialog } from './ConfirmDialog';
import { DirPicker } from './DirPicker';
import { BranchPicker } from './BranchPicker';
import { NodeInspector } from './NodeInspector';
import { WorkflowCanvas, type WorkflowPanel } from './WorkflowCanvas';
import { Notice, useNoticeMessage } from './Notice';
import { ToolGrantNotice } from './ToolGrantNotice';
import { Modal } from './Modal';
import { readLocal, writeLocal } from '../lib/storage';
import { errorMessage } from '../lib/errors';
import { Segmented } from './Segmented';
import { JsonEditor, JsonView } from './JsonEditor';
import { WorkflowTransfer } from './WorkflowTransfer';
import { MenuButton, type MenuItem } from './Menu';
import { offerMissingHelpers } from './MissingHelpers';
import { Icon } from './Icon';
import { WorkflowHistory } from './WorkflowHistory';
import { isTextField, undoShortcutFor } from '../lib/shortcuts';
import { formatRelative, formatTime } from '../lib/time';
import type { WorkflowVersionContent } from '../lib/workflow-history';
import { useSystem } from './useSystem';

function explainGenerationError(raw: string): string {
  if (raw.includes('Ticket nodes need a ticketKey')) {
    return (
      'The AI proposed Ticket steps (great for Jira flows), but no Jira MCP server ' +
      'or ticket key is configured, so the proposal was rejected. Either: (1) set up ' +
      'Jira in Settings → Apps (MCP) and retry, or (2) rephrase ' +
      'the goal without tickets — e.g. “implement in branch X, review with Codex”. ' +
      `Details: ${raw}`
    );
  }
  if (raw.includes('was not found on PATH')) {
    return `${raw} Tip: set the full binary path in the Agent Profile, or install the CLI and choose Refresh in Settings → AI agents.`;
  }
  if (/not a model|unrecognized_model|unknown model/i.test(raw)) {
    return (
      'The generator profile names a model your installed CLI does not recognize. ' +
      'Open Settings → AI agents → that profile → Model: clear it (blank = CLI default, always valid) ' +
      'or type a name from `<cli> --help`. Orchevia passes the string through verbatim — ' +
      'only the CLI decides what exists. ' +
      `Details: ${raw}`
    );
  }
  return raw;
}

/// Max generator-goal length in characters — mirrors `MAX_GOAL_CHARS` in the
/// desktop backend (which also counts the inputs/repair context appended here).
const MAX_GOAL_CHARS = 12_000;
const MAX_REPAIR_ROUNDS = 3;

function DraftStepChoice({
  node,
  preview,
  choose,
  busy,
  drafter,
  previous,
  suggested,
}: {
  /** The draft made this choice, and the person did not change it. */
  suggested: boolean;
  previous?: WorkflowNode | undefined;
  node: WorkflowNode;
  preview: GenerationPreview;
  choose: (nodeId: string, id: string) => void;
  busy: boolean;
  drafter: AgentProfile | undefined;
}): React.JSX.Element | null {
  const profiles = useAppStore((s) => s.profiles);
  const tools = useAppStore((s) => s.tools);
  const permissionDefault = useAppStore((s) => s.agentPermissionDefault);
  const label = node.label ?? node.id;
  if (node.type === 'agent') {
    const current = profiles.find((p) => p.id === node.config.agentProfileId);
    const role =
      node.config.agentRole ??
      (preview.stepRoles && Object.hasOwn(preview.stepRoles, node.id)
        ? preview.stepRoles[node.id]
        : undefined);
    const willCreate =
      !previous &&
      node.config.agentRole !== undefined &&
      preview.unmappedRoles.includes(node.config.agentRole);
    const missing = current !== undefined && profileInstalled(current, tools) === false;
    const full = current
      ? hasFullAccess(withAppDefault(current, permissionDefault))
      : willCreate &&
        drafter &&
        supportsProfileControls(drafter.adapter) &&
        permissionDefault === 'fullAccess';
    return (
      <div className="draft-binding">
        <span className="field-label">{role ? roleLabel(role) : 'AI helper'}</span>
        {previous ? (
          <strong className="draft-helper-change">
            {profiles.find((p) => p.id === previous.config.agentProfileId)?.name ??
              roleLabel(previous.config.agentRole ?? 'Unassigned')}{' '}
            {previous.config.agentProfileId === current?.id && current
              ? `· ${roleLabel(previous.config.agentRole ?? 'Unassigned')} → ${roleLabel(role ?? 'Unassigned')}`
              : `→ ${current?.name ?? roleLabel(role ?? 'Unassigned')}`}
          </strong>
        ) : (
          <select
            aria-label={`AI helper for ${label}`}
            className="select"
            disabled={busy}
            value={current?.id ?? ''}
            onChange={(e) => choose(node.id, e.target.value)}
          >
            {current === undefined && (
              <option value="">
                {willCreate && drafter
                  ? `Create ${roleProfileLabel(drafter.adapter, role ?? '', tools)}`
                  : 'Choose a profile'}
              </option>
            )}
            {profilesForRole(profiles, role).map((p) => (
              <option key={p.id} value={p.id}>
                {profileOptionLabel(p)}
                {profileInstalled(p, tools) === false ? ' · not found' : ''}
              </option>
            ))}
          </select>
        )}
        {previous && !current && (
          <small className="draft-warning">
            Choose a helper for this step on the canvas before running.
          </small>
        )}
        {current?.bestFor && <small>{current.bestFor}</small>}
        {current && profilePreset(current)?.textOnly && (
          <small>Text only · use pasted input or a previous step’s answer.</small>
        )}
        {missing && (
          <small className="draft-warning">
            Tool not found. Choose another profile or install it before running.
          </small>
        )}
        {full && (
          <small className="draft-warning">
            Full access · this helper can run commands and change files without asking.
          </small>
        )}
      </div>
    );
  }
  if (node.type === 'workflow')
    return (
      <StepWorkflowPicker
        node={node}
        draft={preview.workflow}
        wanted={
          preview.stepWorkflows && Object.hasOwn(preview.stepWorkflows, node.id)
            ? preview.stepWorkflows[node.id]
            : undefined
        }
        suggested={suggested}
        busy={busy}
        onChange={(value) => choose(node.id, value)}
      />
    );
  if (!['ticket', 'mcp'].includes(node.type)) return null;
  return (
    <StepAppPicker
      node={node}
      discovery={preview}
      busy={busy}
      value={node.config.mcpServerId ?? ''}
      onChange={(value) => choose(node.id, value)}
    />
  );
}

/** What deleting a workflow does to others with a step that runs it. */
function usedBy(id: string, workflows: StoredWorkflow[]): string {
  const names = workflowsUsing(id, workflows).map((name) => `'${name}'`);
  if (names.length === 0) return '';
  const shown = names.slice(0, 3).join(', ');
  const more = names.length > 3 ? ` and ${String(names.length - 3)} more` : '';
  return names.length === 1
    ? ` A step of ${shown} runs it: that workflow cannot run until you choose another one there.`
    : ` Steps of ${shown}${more} run it: those workflows cannot run until you choose another one there.`;
}

/** Whether the access of this window includes an entry of the workflow menu. */
function allowedAction({ id }: MenuItem): boolean {
  if (mayEdit() || id === 'history' || id === 'touch') return true;
  return mayRun() && (id === 'dry' || id === 'run-options');
}

export function WorkflowsView(): React.JSX.Element {
  const online = useAppStore((s) => s.workspaceSummary?.online);
  const workflows = useAppStore((s) => s.workflows);
  const runs = useAppStore((s) => s.runs);
  const activeRuns = useAppStore((s) => s.activeRuns);
  const runsCurrent = useAppStore((s) => s.runsCurrent);
  const highlights = useMemo(
    () => workflowHighlights(runsCurrent ? mergeActiveRuns(runs, activeRuns) : []),
    [runs, activeRuns, runsCurrent],
  );
  const active = useAppStore(selectActiveWorkflow);
  const selectWorkflow = useAppStore((s) => s.selectWorkflow);
  const saveActiveWorkflow = useAppStore((s) => s.saveActiveWorkflow);
  const workflowSaveStates = useAppStore((s) => s.workflowSaveStates);
  const retryWorkflowSave = useAppStore((s) => s.retryWorkflowSave);
  const resolveSaveConflict = useAppStore((s) => s.resolveSaveConflict);
  const deleteWorkflow = useAppStore((s) => s.deleteWorkflow);
  const activeSaveState = active === null ? undefined : workflowSaveStates[active.id];
  const refreshWorkflows = useAppStore((s) => s.refreshWorkflows);
  const refreshRuns = useAppStore((s) => s.refreshRuns);
  const setView = useAppStore((s) => s.setView);
  const selectRun = useAppStore((s) => s.selectRun);
  const setValidation = useAppStore((s) => s.setValidation);
  const selectNode = useAppStore((s) => s.selectNode);
  const profiles = useAppStore((s) => s.profiles);
  const tools = useAppStore((s) => s.tools);
  const toolsChecked = useAppStore((s) => s.toolsChecked);
  const servers = useAppStore((s) => s.mcpServers);
  const preferences = useAppStore((s) => s.preferences);
  const refreshTools = useAppStore((s) => s.refreshTools);
  const [checkingTools, setCheckingTools] = useState(false);
  const chosenProfile = (role: string): string | null => {
    const value = preferences.find(
      (p) =>
        p.enabled &&
        p.scope === '*' &&
        ['accepted', 'manual'].includes(p.source) &&
        p.key === `role.${role}.profile`,
    )?.value;
    return typeof value === 'string' ? value : null;
  };
  const overlayRunId = useAppStore((s) => s.overlayRunId);
  const overlayRun = useAppStore((s) => s.runs.find((run) => run.id === s.overlayRunId));
  const overlayWorkflow = useAppStore((s) => s.overlayWorkflow);
  const selectedNodeId = useAppStore((s) => s.selectedNodeId);
  const selectedEdgeId = useAppStore((s) => s.selectedEdgeId);
  const undoSteps = useAppStore((s) =>
    s.activeWorkflowId === null ? undefined : s.undoSteps[s.activeWorkflowId],
  );
  const undoWorkflow = useAppStore((s) => s.undoWorkflow);
  const redoWorkflow = useAppStore((s) => s.redoWorkflow);
  const refreshRunOverlay = useAppStore((s) => s.refreshRunOverlay);
  const overlayResults = useAppStore((s) => s.overlayResults);
  const showRunOverlay = useAppStore((s) => s.showRunOverlay);
  const [showSamples, setShowSamples] = useState(false);
  const [runMessage, setRunMessage, runMessageVariant, runMessageEvent] =
    useNoticeMessage('warn');
  const overlayEnded =
    overlayRun !== undefined &&
    ['succeeded', 'failed', 'cancelled'].includes(overlayRun.status);
  useEffect(() => {
    if (overlayRunId === null) return;
    let refreshed = Date.now();
    const refresh = (): void => {
      refreshed = Date.now();
      refreshRunOverlay().then(
        () => {
          if (overlayEnded) clearInterval(timer);
        },
        (err: unknown) => {
          setRunMessage(errorMessage(err), 'error');
        },
      );
    };
    const timer = setInterval(() => {
      if (mayRefresh(refreshed)) refresh();
    }, 1500);
    // The last results of a run that ended can be newer than the last look.
    if (overlayEnded) refresh();
    return () => clearInterval(timer);
  }, [overlayRunId, overlayEnded, refreshRunOverlay, setRunMessage]);
  const [starting, setStarting] = useState(false);
  const [startMode, setStartMode] = useState<StartMode | null>(() =>
    useAppStore.getState().pendingIntent?.kind === 'run' && active !== null
      ? 'live'
      : null,
  );
  const [limitsOpen, setLimitsOpen] = useState(false);
  const [touchOpen, setTouchOpen] = useState(false);
  // Dismissing the declared-tools notice hides it for that workflow this session.
  const [grantNoticeHiddenFor, setGrantNoticeHiddenFor] = useState<string | null>(null);
  // Previously entered input values, kept per workflow so reopening the
  // start form restores them and switching workflows never leaks them.
  const [inputState, setInputState] = useState<{
    workflowId: string | null;
    values: Record<string, string>;
  }>({ workflowId: null, values: {} });
  const inputValues = inputState.workflowId === active?.id ? inputState.values : {};
  // Home and the command palette ask for one thing when they open this view.
  const [intent] = useState(() => useAppStore.getState().pendingIntent);
  /** The workflow to repair, when this view opens for that. */
  const [toRepair] = useState(() =>
    intent?.kind === 'repair'
      ? workflows.find((w) => w.id === intent.workflowId)?.definition
      : undefined,
  );
  const [goal, setGoal] = useState(intent?.kind === 'generate' ? intent.goal : '');
  // A new goal always starts without local project data. Only editing the
  // same request retains its folder, branch and input values.
  const [genRepoDir, setGenRepoDir] = useState(
    toRepair === undefined ? '' : assistanceRepoDir(toRepair),
  );
  const branchRequest = useRef(0);
  const [genBranch, setGenBranch] = useState(toRepair?.defaults?.branch ?? '');
  const [detectingGenBranch, setDetectingGenBranch] = useState(false);
  const [genRepoMsg, setGenRepoMsg, , genRepoMsgEvent] = useNoticeMessage('warn');
  const [memoryContext, setMemoryContext] = useState<ProjectMemoryContext | null>(null);
  const [memoryDirectory, setMemoryDirectory] = useState<string | null>(null);
  const [memoryError, setMemoryError, , memoryErrorEvent] = useNoticeMessage('warn');
  const [memoryLoading, setMemoryLoading] = useState(false);
  const [showGenerator, setShowGenerator] = useState(
    intent?.kind === 'generate' || toRepair !== undefined,
  );
  const [assistanceBase, setAssistanceBase] = useState<Workflow | null>(
    () => structuredClone(toRepair) ?? null,
  );
  const [assistanceMode, setAssistanceMode] = useState<AssistanceMode>(
    toRepair === undefined ? 'optimize' : 'repair',
  );
  /** The failed run that a repair is for. */
  const [repairedRun, setRepairedRun] = useState<string | null>(
    intent?.kind === 'repair' ? intent.runId : null,
  );
  // Who drafts: exactly what the picker shows (see `DrafterChoice`).
  const [drafterPick, setDrafterPick] = useState<string | null>(() =>
    intent?.kind === 'generate' && intent.profileId
      ? drafterValue({ kind: 'profile', id: intent.profileId })
      : null,
  );
  const [assistanceDefault, setAssistanceDefault] = useState<string | null>(null);
  const installedAdapters = BUILTIN_ADAPTERS.filter((a) =>
    tools.some((t) => t.id === a && t.installed),
  );
  // What a failed step printed goes only to an AI that is held to reading.
  const drafters = useMemo(
    () => (repairedRun === null ? profiles : profiles.filter(canOnlyRead)),
    [repairedRun, profiles],
  );
  const mayDraft = (choice: DrafterChoice): boolean =>
    repairedRun === null || choice.kind === 'profile' || canOnlyRead(choice);
  const drafter: DrafterChoice =
    liveDrafter(drafterPick, drafters) ??
    defaultDrafter(
      drafters,
      installedAdapters.filter((adapter) => mayDraft({ kind: 'new', adapter })),
      assistanceBase === null ? 'generate' : 'assist',
      {
        last: readLocal(DRAFTER_STORAGE_KEY),
        assistance: chosenProfile('workflowAssistance') ?? assistanceDefault,
        generator: chosenProfile('workflowGenerator'),
      },
      (p) => profileInstalled(p, tools),
    );
  const drafterRole =
    assistanceBase === null ? 'workflowGenerator' : 'workflowAssistance';
  const drafterProfile =
    drafter.kind === 'profile' ? profiles.find((p) => p.id === drafter.id) : undefined;
  const drafterAdapter =
    drafter.kind === 'new' ? drafter.adapter : drafterProfile?.adapter;
  // Before the first check ends, no tool is known to be installed or missing.
  const waitingForTools =
    tools.length === 0 &&
    !toolsChecked &&
    (drafter.kind === 'new' ||
      (drafterProfile !== undefined && profileToolId(drafterProfile) !== null));
  const missingDrafter =
    drafter.kind === 'new'
      ? tools.some((t) => t.id === drafter.adapter && !t.installed)
      : drafterProfile !== undefined && profileInstalled(drafterProfile, tools) === false;
  const system = useSystem();
  const drafterPreset =
    drafterProfile === undefined ? undefined : profilePreset(drafterProfile);
  const install =
    drafterAdapter !== undefined && isCliAdapter(drafterAdapter)
      ? agentInstall(drafterAdapter, system)
      : drafterPreset && presetInstall(drafterPreset, system);
  const signIn =
    drafterAdapter !== undefined && isCliAdapter(drafterAdapter)
      ? agentSignIn(drafterAdapter, system)
      : drafterPreset?.setup;
  const [generating, setGenerating] = useState(false);
  const [acceptingPreview, setAcceptingPreview] = useState(false);
  const [showGoalInputs, setShowGoalInputs] = useState(false);
  const [goalInputs, setGoalInputs] = useState('');
  const progress = useGenerationProgress();
  const [lastGenError, setLastGenError] = useState<string | null>(null);
  const [genError, setGenError, , genErrorEvent] = useNoticeMessage('error');

  useEffect(() => {
    if (!showGenerator) return;
    let cancelled = false;
    // Debounce typed repository paths and discard stale responses.
    const timer = setTimeout(() => {
      setMemoryLoading(true);
      setMemoryError(null);
      setMemoryContext(null);
      void getBackend()
        .getProjectMemoryContext(genRepoDir.trim() || undefined)
        .then((context) => {
          if (!cancelled) {
            setMemoryContext(context);
            setMemoryDirectory(genRepoDir.trim());
          }
        })
        .catch((error: unknown) => {
          if (!cancelled) {
            setMemoryError(errorMessage(error));
            setMemoryDirectory(genRepoDir.trim());
          }
        })
        .finally(() => {
          if (!cancelled) setMemoryLoading(false);
        });
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [showGenerator, genRepoDir, setMemoryError]);

  const assistanceTargetId = assistanceBase?.id;
  useEffect(() => {
    if (!showGenerator || assistanceTargetId === undefined) return;
    let cancelled = false;
    void getBackend()
      .getSetting('workflow.assistanceProfileId')
      .then((id) => {
        if (!cancelled && id !== null && profiles.some((p) => p.id === id))
          setAssistanceDefault(id);
      })
      .catch((err: unknown) => {
        if (!cancelled) setGenError(errorMessage(err));
      });
    return () => {
      cancelled = true;
    };
  }, [showGenerator, assistanceTargetId, profiles, setGenError]);

  const cancelBranchLookup = (): void => {
    branchRequest.current += 1;
    setDetectingGenBranch(false);
    setGenRepoMsg(null);
  };
  const resetRequest = (nextGoal = '', dir = '', branch = ''): void => {
    cancelBranchLookup();
    progress.reset();
    setGenRepoDir(dir);
    setGenBranch(branch);
    setGoal(nextGoal);
    setGoalInputs('');
    setShowGoalInputs(false);
    setGenError(null);
    setLastGenError(null);
    setRepairHint('');
    setRepairRound(0);
  };
  const closeGenerator = (): void => {
    if (generating || acceptingPreview) return;
    if (assistanceBase) resetRequest();
    else cancelBranchLookup();
    setShowGenerator(false);
    progress.reset();
    setAssistanceBase(null);
    setRepairedRun(null);
    setPreview(null);
    setGenError(null);
    setLastGenError(null);
    setRepairHint('');
    setRepairRound(0);
  };
  const [repairHint, setRepairHint] = useState('');
  const [repairRound, setRepairRound] = useState(0);
  const repairLimitReached = repairRound >= MAX_REPAIR_ROUNDS;
  const [proposal, setPreview] = useState<GenerationPreview | null>(null);
  const [draftedBy, setDraftedBy] = useState<AgentProfile>();
  const [picks, setPicks] = useState(new Map<string, string>());
  const suggested = useMemo(
    () =>
      proposal === null
        ? new Map<string, string>()
        : suggestedPicks(proposal, servers, workflows, assistanceBase),
    [proposal, servers, workflows, assistanceBase],
  );
  // An empty choice means "later" where Orchevia suggests something.
  const choose = (nodeId: string, id: string): void =>
    setPicks((before) => {
      const next = new Map(before);
      if (id === '' && !suggested.has(nodeId)) next.delete(nodeId);
      else next.set(nodeId, id);
      return next;
    });
  const resetChoice = (nodeId: string): void =>
    setPicks((before) => new Map([...before].filter(([id]) => id !== nodeId)));
  const preview = useMemo(
    () =>
      proposal === null
        ? null
        : reviewAssignments(
            proposal,
            new Map([...suggested, ...picks]),
            draftedBy,
            profiles,
            servers,
            assistanceBase,
            workflows,
          ),
    [proposal, picks, suggested, draftedBy, profiles, servers, assistanceBase, workflows],
  );
  const [appMessage, setAppMessage] = useState<{
    draft: GenerationPreview;
    text: string;
  } | null>(null);
  const [checkingApp, setCheckingApp] = useState<string | null>(null);
  const pendingApps = preview?.workflow.nodes.some(
    (node) =>
      (node.type === 'mcp' || node.type === 'ticket') &&
      !node.config.mcpServerId &&
      !assistanceBase?.nodes.some((old) => old.id === node.id),
  )
    ? servers.filter((s) => s.enabled && !checkedApp(preview, s))
    : [];
  const checkApp = (app: McpServerConfig): void => {
    if (!proposal || checkingApp !== null) return;
    const initial = proposal;
    setCheckingApp(app.id);
    setAppMessage(null);
    setGenError(null);
    void (async () => {
      try {
        const discovery = await discoverApp(
          getBackend(),
          app,
          initial,
          useAppStore.getState().refreshIntegrations,
        );
        setPreview((current) =>
          current === initial ? { ...initial, ...discovery } : current,
        );
      } catch (error) {
        setAppMessage({
          draft: initial,
          text: `Could not check ${app.name}. ${errorMessage(error)}`,
        });
      } finally {
        setCheckingApp(null);
      }
    })();
  };
  const requestInput = useRef<HTMLTextAreaElement>(null);
  const reviewTitle = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (showGenerator)
      (proposal?.generationId === undefined
        ? requestInput
        : reviewTitle
      ).current?.focus();
  }, [showGenerator, proposal?.generationId]);
  const refreshLibrary = useAppStore((s) => s.refreshLibrary);
  const knownFolders = useAppStore((s) => s.knownFolders);
  const [commitPrDir, setCommitPrDir] = useState('');
  const [commitPrBranch, setCommitPrBranch] = useState('');
  const [commitPrError, setCommitPrError, , commitPrErrorEvent] =
    useNoticeMessage('error');

  const refreshProfiles = useAppStore((s) => s.refreshProfiles);

  const { inputs: declaredInputs, problems: inputProblems } = useMemo(
    () => parseInputDeclarations(goalInputs),
    [goalInputs],
  );
  const request = useMemo(
    () => generationRequest(goal, declaredInputs, assistanceBase ? assistanceMode : null),
    [goal, declaredInputs, assistanceBase, assistanceMode],
  );
  const requestLength = useMemo(() => Array.from(request).length, [request]);

  const createWorkflow = (): void => {
    const wf = createEmptyWorkflow(`Untitled ${String(workflows.length + 1)}`);
    updateActiveWorkflowAfterCreate(wf);
  };

  /** Demo: Plan → Approve → Implement → Review. Maps roles to profiles by name. */
  const createDemoWorkflow = (): void => {
    const byRole = (role: string): string => {
      const found = profiles.find((p) => p.role === role);
      if (found !== undefined) return found.id;
      // Fall back to adapter defaults so the graph is still meaningful;
      // validation will flag unmapped profiles until the user edits them.
      if (role === 'deepReview') {
        return profiles.find((p) => p.adapter === 'codex')?.id ?? 'missing-codex-profile';
      }
      return profiles.find((p) => p.adapter === 'claude')?.id ?? 'missing-claude-profile';
    };
    const wf = createAgentDemoWorkflow({
      plan: byRole('planning'),
      implement: byRole('implementation'),
      review: byRole('deepReview'),
    });
    updateActiveWorkflowAfterCreate(wf);
  };

  /** Review-loop demo: parallel reviews + condition-guarded fix cycle. */
  const createLoopDemoWorkflow = (): void => {
    const codex =
      profiles.find((p) => p.adapter === 'codex')?.id ?? 'missing-codex-profile';
    const claude =
      profiles.find((p) => p.adapter === 'claude')?.id ?? 'missing-claude-profile';
    const wf = createReviewLoopDemoWorkflow({
      implement: profiles.find((p) => p.role === 'implementation')?.id ?? claude,
      reviewA: profiles.find((p) => p.role === 'fastReview')?.id ?? claude,
      reviewB: profiles.find((p) => p.role === 'deepReview')?.id ?? codex,
    });
    const fresh = applySupportedSessions(wf, profiles);
    updateActiveWorkflowAfterCreate(wf);
    if (fresh.length > 0)
      setRunMessage(
        `These steps use fresh sessions with the selected CLI: ${fresh.join(', ')}.`,
        'info',
      );
  };

  /** PR review demo: load PR → parallel reviews → condition → draft note. */
  const createReviewDemoWorkflow = (): void => {
    const codex =
      profiles.find((p) => p.adapter === 'codex')?.id ?? 'missing-codex-profile';
    const claude =
      profiles.find((p) => p.adapter === 'claude')?.id ?? 'missing-claude-profile';
    const wf = createReviewWorkflow({
      fastReview: profiles.find((p) => p.role === 'fastReview')?.id ?? claude,
      deepReview: profiles.find((p) => p.role === 'deepReview')?.id ?? codex,
    });
    updateActiveWorkflowAfterCreate(wf);
  };

  /** Native commit/PR quick flow: Start → status → commit → draft PR → End. */
  const createCommitPrDemoWorkflow = (): void => {
    const dir = commitPrDir.trim() !== '' ? commitPrDir.trim() : (knownFolders[0] ?? '');
    if (dir === '') {
      setCommitPrError('Pick a repository directory first (type it or Browse…).');
      return;
    }
    setCommitPrError(null);
    updateActiveWorkflowAfterCreate(createCommitPrWorkflow(dir, commitPrBranch.trim()));
    setShowSamples(false);
  };

  const openJsonEditor = (): void => {
    if (active === null) return;
    const session = ++jsonSession.current;
    setJsonBase(active.definition);
    setJsonRevision(active.updatedAt);
    setJsonError(null);
    setJsonEdited(false);
    setJsonModal(true);
    setJsonBusy(true);
    void (async () => {
      try {
        const encoded = await getBackend().encodeWorkflowDocument(active.definition);
        if (jsonSession.current !== session) return;
        setJsonText(encoded.json);
        setJsonIds(encoded.nodeIds);
        setJsonMode('simple');
      } catch (err) {
        if (jsonSession.current !== session) return;
        setJsonMode('raw');
        setJsonText(JSON.stringify(active.definition, null, 2));
        setJsonError(errorMessage(err));
      }
      setJsonBusy(false);
    })();
  };
  /** Close the JSON editor, asking first when it holds edits not saved. */
  const closeJson = (): void => {
    if (!jsonEdited) {
      setJsonModal(false);
      return;
    }
    void confirmDialog({
      title: 'Discard your JSON edits?',
      message: 'The workflow keeps its saved definition.',
      confirmLabel: 'Discard edits',
      danger: true,
    }).then((ok) => {
      if (ok) setJsonModal(false);
    });
  };
  const switchJsonMode = (mode: 'simple' | 'raw'): void => {
    const session = jsonSession.current;
    setJsonBusy(true);
    void (async () => {
      try {
        const backend = getBackend();
        const wf = await backend.decodeWorkflowDocument(
          jsonText,
          jsonBase ?? undefined,
          jsonIds,
        );
        const encoded = mode === 'raw' ? null : await backend.encodeWorkflowDocument(wf);
        if (jsonSession.current !== session) return;
        setJsonBase(wf);
        setJsonText(encoded?.json ?? JSON.stringify(wf, null, 2));
        if (encoded) setJsonIds(encoded.nodeIds);
        setJsonMode(mode);
        setJsonError(null);
      } catch (err) {
        if (jsonSession.current !== session) return;
        setJsonError(errorMessage(err));
      }
      setJsonBusy(false);
    })();
  };
  const saveJsonEditor = (): void => {
    const session = jsonSession.current;
    const id = jsonBase?.id;
    let parsed: Workflow | undefined;
    setJsonBusy(true);
    void (async () => {
      try {
        const backend = getBackend();
        // Decode first: a document that cannot save must not leave new
        // helpers behind. Missing helpers fall back to roles, so this works
        // without them; decode again once they exist to use them.
        parsed = await backend.decodeWorkflowDocument(
          jsonText,
          jsonBase ?? undefined,
          jsonIds,
        );
        const helpers = await offerMissingHelpers(jsonText);
        if (helpers.length > 0)
          parsed = await backend.decodeWorkflowDocument(
            jsonText,
            jsonBase ?? undefined,
            jsonIds,
          );
        const issues = await backend.validateWorkflow(parsed);
        const blocking = issues.filter((issue) => issue.severity === 'error');
        if (blocking.length > 0) {
          const ok = await confirmDialog({
            title: `Save with ${String(blocking.length)} validation error${blocking.length === 1 ? '' : 's'}?`,
            message: `${blocking[0]?.message ?? 'Validation failed.'} The workflow saves anyway but cannot run until fixed.`,
            confirmLabel: 'Save anyway',
          });
          if (!ok) return;
        }
        const stored = await saveActiveWorkflow(parsed, jsonRevision, 'json');
        if (!stored)
          throw new Error(
            'Workflow is no longer editable. Close JSON and select a saved workflow.',
          );
        await refreshWorkflows();
        selectWorkflow(stored.id);
        setValidation(issues);
        if (jsonSession.current === session) setJsonModal(false);
        const made =
          helpers.length === 0
            ? ''
            : ` Created ${helpers.length === 1 ? 'the AI helper' : 'AI helpers'} ${helpers.join(', ')}.`;
        setRunMessage(
          issues.length === 0
            ? `Saved '${stored.name}' from JSON — validation clean.${made}`
            : `Saved '${stored.name}' from JSON with ${String(issues.length)} validation note${issues.length === 1 ? '' : 's'}.${made}`,
          issues.length === 0 ? 'info' : 'warn',
        );
      } catch (err) {
        if (jsonSession.current !== session) return;
        const { workflows, workflowSaveStates } = useAppStore.getState();
        // Once these edits are the draft, the page asks what to do with them.
        // Before that, only this editor has them.
        const kept = workflows.some((w) => w.id === id && w.definition === parsed);
        if (kept && id !== undefined && workflowSaveStates[id]?.conflict)
          setJsonModal(false);
        else setJsonError(errorMessage(err));
      } finally {
        if (jsonSession.current === session) setJsonBusy(false);
      }
    })();
  };

  const importTransferred = async (
    wf: StoredWorkflow['definition'],
    notes: string[],
  ): Promise<void> => {
    const stored = await getBackend().saveWorkflow(wf);
    const intro = `Imported '${stored.name}' with ${String(wf.nodes.length)} steps.`;
    await showImported({ stored, intro, notes });
  };

  const showImported = async ({ stored, intro, notes }: Imported): Promise<void> => {
    await refreshWorkflows();
    selectWorkflow(stored.id);
    const issues = await getBackend()
      .validateWorkflow(stored.definition)
      .catch(() => []);
    setValidation(issues);
    setTransferOpen(false);
    setProjectDialog(null);
    const errors = issues.filter((issue) => issue.severity === 'error').length;
    const parts = [
      intro,
      notes.length > 0
        ? `${String(notes.length)} note${notes.length === 1 ? '' : 's'}: ${notes[0] ?? ''}`
        : '',
      errors > 0
        ? `${String(errors)} validation error${errors === 1 ? '' : 's'} to fix before it runs; select a step to see them.`
        : '',
    ].filter((part) => part !== '');
    setRunMessage(parts.join(' '), errors > 0 || notes.length > 0 ? 'warn' : 'info');
  };

  const updateActiveWorkflowAfterCreate = (wf: StoredWorkflow['definition']): void => {
    void getBackend()
      .saveWorkflow(wf)
      .then((stored) => {
        void refreshWorkflows().then(() => {
          selectWorkflow(stored.id);
        });
      })
      .catch((err: unknown) => {
        setRunMessage(errorMessage(err), 'error');
      });
  };

  /** Ask an AI to change this workflow, or to repair it after a failed run. */
  const improve = (workflow: Workflow, failedRun: string | null): void => {
    setAssistanceBase(structuredClone(workflow));
    setAssistanceMode(failedRun === null ? 'optimize' : 'repair');
    setRepairedRun(failedRun);
    resetRequest('', assistanceRepoDir(workflow), workflow.defaults?.branch ?? '');
    setPreview(null);
    setDrafterPick(null);
    setShowGenerator(true);
  };
  const repairAfter = (workflowId: string, runId: string): void => {
    const failed = useAppStore.getState().workflows.find((w) => w.id === workflowId);
    if (failed === undefined) setRunMessage('This workflow was deleted.', 'error');
    else improve(failed.definition, runId);
  };

  // The request Home or the palette made before this view opened is read by
  // the state above; it is cleared here once (StrictMode runs effects twice).
  const openedIntentDone = useRef(false);
  useEffect(() => {
    if (openedIntentDone.current) return;
    openedIntentDone.current = true;
    if (useAppStore.getState().pendingIntent !== null)
      useAppStore.getState().setPendingIntent(null);
    if (intent?.kind === 'new') createWorkflow();
    // Once, on open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Workflows with inputs open the form. Run options is always available
  // for reviewing limits or choosing a memory before starting.
  const openStartForm = (mode: StartMode): void => {
    // Read from the store: a palette request may have just selected another
    // workflow that this render has not seen yet.
    const active = selectActiveWorkflow(useAppStore.getState());
    if (active === null || starting) return;
    // Warm previously entered values with input defaults on first open.
    if (inputState.workflowId !== active.id) {
      const seeded: Record<string, string> = {};
      for (const input of active.definition.inputs ?? []) {
        seeded[input.name] = input.default ?? '';
      }
      setInputState({ workflowId: active.id, values: seeded });
    }
    setRunMessage(null);
    setStartMode(mode);
  };

  // A request made while this view is already open (the palette on
  // Workflows) is handled as it arrives.
  const handleIntent = (next: WorkflowIntent): void => {
    useAppStore.getState().setPendingIntent(null);
    if (next.kind === 'new') {
      createWorkflow();
    } else if (next.kind === 'run') {
      openStartForm('live');
    } else if (next.kind === 'repair') {
      repairAfter(next.workflowId, next.runId);
    } else {
      setAssistanceBase(null);
      setRepairedRun(null);
      setPreview(null);
      resetRequest(next.goal);
      setDrafterPick(
        next.profileId ? drafterValue({ kind: 'profile', id: next.profileId }) : null,
      );
      setShowGenerator(true);
    }
  };
  const handleIntentRef = useRef(handleIntent);
  useEffect(() => {
    handleIntentRef.current = handleIntent;
  });
  useEffect(
    () =>
      useAppStore.subscribe((state, previous) => {
        const next = state.pendingIntent;
        if (next !== null && next !== previous.pendingIntent)
          handleIntentRef.current(next);
      }),
    [],
  );

  const startFromDialog = async (
    inputs: Record<string, string>,
    options: import('../lib/run-controls').RunOptions,
  ): Promise<void> => {
    if (active === null) return;
    setStarting(true);
    try {
      const saveStatus = useAppStore.getState().workflowSaveStates[active.id]?.status;
      const saved =
        saveStatus === 'saving' || saveStatus === 'error'
          ? await saveActiveWorkflow()
          : undefined;
      // An undo while the start is being prepared must not change what runs.
      const version =
        saved ?? useAppStore.getState().workflows.find((w) => w.id === active.id);
      if (!active.definition.inputs?.length && startMode === null) {
        const blocking = (await getBackend().validateWorkflow(active.definition)).filter(
          (issue) => issue.severity === 'error',
        );
        if (blocking.length > 0)
          throw new Error(blocking.map((issue) => issue.message).join(' '));
      }
      const { runId } = await getBackend().runWorkflow(
        active.id,
        inputs,
        options,
        version?.updatedAt,
      );
      await refreshRuns();
      await selectRun(runId);
      setView('runs');
    } catch (err) {
      setRunMessage(errorMessage(err), 'error');
      throw err;
    } finally {
      setStarting(false);
    }
  };

  const settleConflict = (
    workflow: { id: string; name: string },
    choice: 'reload' | 'copy',
  ): void => {
    void (async () => {
      if (
        choice === 'reload' &&
        !(await confirmDialog({
          title: `Use the newer version of '${workflow.name}'?`,
          message:
            'The edits you made here since the last save are dropped. To keep them, choose Keep mine as a copy instead.',
          confirmLabel: 'Use newer version',
          danger: true,
        }))
      )
        return;
      await resolveSaveConflict(workflow.id, choice);
    })().catch((err: unknown) => {
      setRunMessage(errorMessage(err), 'error');
    });
  };

  const deleteActive = (): void => {
    if (active === null) return;
    const name = active.name;
    const id = active.id;
    const { schedules, watchers } = useAppStore.getState();
    const automations =
      schedules.filter((s) => s.workflowId === id).length +
      watchers.filter((w) => w.workflowId === id).length;
    const ask = (folders: string): Promise<boolean> =>
      confirmDialog({
        title: `Delete '${name}'?`,
        message: `Deleting removes this workflow and its run history${
          automations > 0
            ? `, and the ${String(automations)} schedule${automations === 1 ? '' : 's'} or watcher${automations === 1 ? '' : 's'} that run${automations === 1 ? 's' : ''} it`
            : ''
        }.${usedBy(id, workflows)} Cancel running or paused runs first.${folders}`,
        confirmLabel: 'Delete',
        danger: true,
      });
    void runFoldersLeaving(null, id)
      .then(ask)
      .then((ok) => {
        if (!ok) return;
        void deleteWorkflow(id)
          .then(() =>
            Promise.all([
              refreshWorkflows(),
              useAppStore.getState().refreshAutomations(),
            ]),
          )
          .catch((err: unknown) => {
            setRunMessage(errorMessage(err), 'error');
          });
      });
  };

  const repairRequest = useMemo(() => {
    const problems = [...(preview?.blocking ?? [])];
    if (lastGenError !== null && !problems.includes(lastGenError)) {
      problems.push(lastGenError);
    }
    const hint = repairHint.trim();
    const lines = problems.map((item) => `- ${item}`);
    if (hint !== '') lines.push(`User guidance: ${hint}`);
    if (!lines.length) return null;
    return generationRequest(
      goal,
      declaredInputs,
      assistanceBase ? assistanceMode : null,
      lines.join('\n'),
    );
  }, [
    preview,
    lastGenError,
    repairHint,
    goal,
    declaredInputs,
    assistanceBase,
    assistanceMode,
  ]);
  const repairLength = useMemo(
    () => (repairRequest ? Array.from(repairRequest).length : 0),
    [repairRequest],
  );
  const startRepair = (): void => {
    if (generating || acceptingPreview || repairLimitReached) return;
    if (!repairRequest) {
      setGenError(
        'Nothing to repair yet — describe the problem in the hint field first.',
      );
      return;
    }
    generateFromGoal(true);
  };

  const generateFromGoal = (repair = false): void => {
    if (generating || acceptingPreview) return;
    if (waitingForTools) {
      setGenError('Checking which AI tools are installed. Try again in a moment.');
      return;
    }
    if (missingDrafter || checkingTools || drafterAdapter === undefined) {
      setGenError('Install the selected AI tool or choose another profile.');
      return;
    }
    if (goal.trim() === '' && assistanceBase === null) {
      setGenError('Describe the goal first.');
      return;
    }
    if (!assistanceBase && inputProblems.length) {
      setShowGoalInputs(true);
      setGenError(`Check the workflow inputs. ${inputProblems[0] ?? ''}`);
      return;
    }
    const fullGoal = repair && repairRequest ? repairRequest : request;
    const count = repair ? repairLength : requestLength;
    if (count > MAX_GOAL_CHARS) {
      setGenError(
        `The limit is 12,000 characters including inputs and repair notes. Shorten the request by ${String(count - MAX_GOAL_CHARS)} characters and try again.`,
      );
      return;
    }
    const repoDir = genRepoDir.trim();
    const branch = genBranch.trim();
    cancelBranchLookup();
    if (!repair) setRepairRound(0);
    else {
      setRepairHint('');
      setRepairRound((r) => r + 1);
    }
    const attempt = progress.begin();
    let success = false;
    setGenerating(true);
    setRunMessage(null);
    setGenError(null);
    setLastGenError(null);
    setPreview(null);
    // Pick the AI, Orchevia handles the rest: reuse the generator profile for
    // this AI when one exists, otherwise create it on the spot.
    void (async () => {
      try {
        const backend = getBackend();
        let profileId = drafter.kind === 'profile' ? drafter.id : '';
        const existing =
          drafter.kind === 'new' ? await backend.listAgentProfiles() : profiles;
        if (attempt.cancelled()) return;
        if (drafter.kind === 'new') {
          // A profile made for this CLI since the picker opened is used, never a second.
          profileId =
            (assistanceBase === null
              ? resolveGeneratorProfile(existing, drafter.adapter)
              : resolveAssistanceProfile(existing, drafter.adapter)) ?? '';
        }
        if (profileId === '') {
          const fresh = withUniqueName(
            createRoleProfile(drafterAdapter, drafterRole, tools),
            existing,
          );
          const saved = await backend.saveAgentProfile(fresh);
          await refreshProfiles();
          profileId = saved.id;
          setDrafterPick(drafterValue({ kind: 'profile', id: saved.id }));
          setRunMessage(
            `Created '${saved.name}' for generation. Tune its model and effort in Settings → AI agents anytime.`,
            'info',
          );
        }
        if (assistanceBase === null) {
          writeLocal(
            DRAFTER_STORAGE_KEY,
            drafterValue({ kind: 'profile', id: profileId }),
          );
          if (repoDir !== '') writeLocal('orchevia.genRepo.v1', repoDir);
        }
        if (attempt.cancelled()) return;
        let savedBase: Workflow | null = null;
        if (assistanceBase !== null) {
          const state = useAppStore.getState();
          const current = state.workflows.find((w) => w.id === assistanceBase.id);
          if (state.activeWorkflowId !== assistanceBase.id || current === undefined)
            throw new Error(
              'Select the workflow used for assistance before requesting another preview.',
            );
          const saved = await saveActiveWorkflow(current.definition);
          if (!saved) throw new Error('The workflow is no longer editable.');
          savedBase = structuredClone(saved.definition);
          setAssistanceBase(savedBase);
        }
        if (attempt.cancelled()) return;
        const result = await backend.generateWorkflow(
          profileId,
          fullGoal,
          {
            ...((savedBase?.defaults?.repoDir ?? repoDir) === ''
              ? {}
              : { dir: savedBase?.defaults?.repoDir ?? repoDir }),
            ...((savedBase?.defaults?.branch ?? branch) === ''
              ? {}
              : { branch: savedBase?.defaults?.branch ?? branch }),
          },
          savedBase === null
            ? undefined
            : {
                workflowId: savedBase.id,
                mode: assistanceMode,
                ...(repairedRun !== null && { runId: repairedRun }),
              },
          attempt.control,
        );
        if (attempt.cancelled()) return;
        success = true;
        setPicks(new Map());
        setDraftedBy(useAppStore.getState().profiles.find((p) => p.id === profileId));
        setPreview({ ...result, mcpSources: result.mcpSources ?? servers });
      } catch (err) {
        if (attempt.cancelled()) return;
        const mapped = explainGenerationError(errorMessage(err));
        setLastGenError(mapped);
        setGenError(mapped);
      } finally {
        if (attempt.cancelled()) {
          setPreview(proposal);
          setRepairRound(repairRound);
          setRepairHint(repairHint);
          setLastGenError(lastGenError);
        }
        attempt.finish(success);
        setGenerating(false);
      }
    })();
  };

  /** The run that failed goes on, with the workflow as it is saved now. */
  const goOnWithRepaired = async (
    runId: string,
    version: string | null,
  ): Promise<void> => {
    const ways = await getBackend().waysOn(runId);
    const changed = version === null ? undefined : ways.changed;
    const again = changed ?? ways.again;
    if (
      again.length > 0 &&
      !(await confirmDialog({
        title: 'Do finished steps again?',
        message: `${version === null ? '' : 'The repair is saved. '}When the run goes on, ${
          changed === undefined ? doneAgainAsBefore(again) : doneAgain(again)
        }`,
        names: allNames(again),
        confirmLabel: 'Go on',
        cancelLabel: 'Not now',
      }))
    )
      return;
    const started = await goOn(runId, version);
    setView('runs');
    await showStarted(refreshRuns().then(() => selectRun(started)));
  };
  const goOnUnchanged = (): void => {
    if (repairedRun === null || acceptingPreview) return;
    setAcceptingPreview(true);
    goOnWithRepaired(repairedRun, null)
      .catch((err: unknown) => setGenError(errorMessage(err)))
      .finally(() => setAcceptingPreview(false));
  };

  const acceptPreview = (thenGoOn = false): void => {
    if (preview === null || acceptingPreview) return;
    const hard = preview.blocking;
    if (hard.length > 0) {
      setGenError(`Cannot accept: ${hard[0] ?? 'validation failed.'}`);
      return;
    }
    // Merge user-declared inputs (before-generate box wins on conflicts).
    const declared = assistanceBase === null ? declaredInputs : [];
    const mergedInputs = [...(preview.workflow.inputs ?? [])];
    for (const d of declared) {
      const entry = {
        name: d.name,
        ...(d.default !== undefined ? { default: d.default } : {}),
        required: d.required,
      };
      const ix = mergedInputs.findIndex((i) => i.name === d.name);
      if (ix >= 0) mergedInputs[ix] = { ...mergedInputs[ix], ...entry };
      else mergedInputs.push(entry);
    }
    const missingRoles = preview.unmappedRoles;
    const created: AgentProfile[] = [];
    let committed = false;
    setAcceptingPreview(true);
    void (async () => {
      try {
        const backend = getBackend();
        if (assistanceBase !== null) {
          const current = useAppStore
            .getState()
            .workflows.find((w) => w.id === assistanceBase.id);
          if (
            useAppStore.getState().activeWorkflowId !== assistanceBase.id ||
            current === undefined
          )
            throw new Error('Select the original workflow before applying assistance.');
          applyAssistancePreview(assistanceBase, current.definition, preview.workflow);
          const persisted = await backend.getWorkflow(assistanceBase.id);
          if (persisted === null)
            throw new Error('The original workflow no longer exists.');
          applyAssistancePreview(assistanceBase, persisted.definition, preview.workflow);
        }
        let workflow: Workflow = {
          ...structuredClone(preview.workflow),
          inputs: mergedInputs,
        };
        if (assistanceBase !== null) {
          const state = useAppStore.getState();
          const current = state.workflows.find((w) => w.id === assistanceBase.id);
          if (state.activeWorkflowId !== assistanceBase.id || current === undefined)
            throw new Error('Select the original workflow before applying assistance.');
          workflow = applyAssistancePreview(assistanceBase, current.definition, workflow);
        }
        for (const role of missingRoles) {
          const adapter = draftedBy?.adapter;
          if (adapter === undefined || !isCliAdapter(adapter))
            throw new Error('Choose a profile for each missing role before accepting.');
          const fresh = withUniqueName(createRoleProfile(adapter, role, tools), [
            ...profiles,
            ...created,
          ]);
          const saved = await backend.saveAgentProfile(fresh);
          created.push(saved);
          for (const node of workflow.nodes) {
            if (
              node.type === 'agent' &&
              node.config.agentRole === role &&
              !assistanceBase?.nodes.some((n) => n.id === node.id)
            ) {
              node.config.agentProfileId = saved.id;
              delete node.config.agentRole;
            }
          }
        }
        if (workflow.nodes.some((n) => n.type === 'agent' && n.config.agentProfileId)) {
          const changed = changedReviewedHelpers(
            workflow,
            [...profiles, ...created],
            await backend.listAgentProfiles(),
            assistanceBase,
          );
          if (changed.length) {
            if (!created.length) await refreshProfiles();
            throw new Error(
              `A selected helper changed for ${changed.map(({ step }) => `“${step}”`).join(', ')}. Review your choices again.`,
            );
          }
        }
        const bound = preview.workflow.nodes.filter(
          (n) =>
            (n.type === 'mcp' || n.type === 'ticket') &&
            n.config.mcpServerId !== undefined &&
            !assistanceBase?.nodes.some((old) => old.id === n.id),
        );
        if (bound.length > 0) {
          const current = await backend.listMcpServers();
          for (const node of bound) {
            const target = current.find((s) => s.id === node.config.mcpServerId);
            if (!target || !checkedApp(preview, target)) {
              await useAppStore.getState().refreshIntegrations();
              choose(node.id, '');
              throw new Error(
                `A selected app changed for “${node.label ?? node.id}”. Check it again or set it up later.`,
              );
            }
          }
        }
        if (workflow.nodes.some((n) => n.type === 'workflow' && n.config.workflowId)) {
          // The list here may hold edits that are not saved, but a run uses the
          // saved workflow.
          const states = useAppStore.getState().workflowSaveStates;
          const unsaved = workflows.find(
            (w) =>
              ['saving', 'error'].includes(states[w.id]?.status ?? '') &&
              workflow.nodes.some(
                (n) => n.type === 'workflow' && n.config.workflowId === w.id,
              ),
          );
          if (unsaved)
            throw new Error(
              `“${unsaved.name}” has changes that are not saved yet. Save it first, then accept this draft.`,
            );
          const changed = changedReviewedWorkflows(
            workflow,
            workflows,
            await backend.listWorkflows(),
            assistanceBase,
          );
          if (changed.length > 0) {
            for (const { id, gone } of changed) if (gone) choose(id, '');
            await refreshWorkflows();
            throw new Error(
              `The workflow to run changed for ${changed.map(({ step }) => `“${step}”`).join(', ')}. Review your choices again.`,
            );
          }
        }
        const fresh = applySupportedSessions(
          {
            ...workflow,
            nodes: workflow.nodes.filter(
              (n) => !assistanceBase?.nodes.some((old) => old.id === n.id),
            ),
          },
          created,
        );
        if (assistanceBase !== null) {
          const persisted = await backend.getWorkflow(assistanceBase.id);
          if (persisted === null)
            throw new Error('The original workflow no longer exists.');
          applyAssistancePreview(assistanceBase, persisted.definition, workflow);
          // Check after every setup await, immediately before the store captures this save.
          const state = useAppStore.getState();
          const current = state.workflows.find((w) => w.id === assistanceBase.id);
          if (
            state.activeWorkflowId !== assistanceBase.id ||
            state.overlayRunId !== null ||
            current === undefined
          )
            throw new Error(
              'Select the original editable workflow before applying assistance.',
            );
          workflow = applyAssistancePreview(assistanceBase, current.definition, workflow);
        }
        const stored =
          assistanceBase === null
            ? await backend.saveWorkflow(workflow)
            : await saveActiveWorkflow(workflow, undefined, 'refine');
        if (!stored) throw new Error('The workflow is no longer editable.');
        committed = true;
        if (created.length > 0) await refreshProfiles();
        await backend
          .markGenerationStatus(preview.generationId, 'accepted')
          .catch(() => {});
        void refreshLibrary();
        await refreshWorkflows();
        const currentState = useAppStore.getState();
        if (
          assistanceBase === null ||
          (currentState.activeWorkflowId === assistanceBase.id &&
            currentState.overlayRunId === null)
        )
          selectWorkflow(stored.id);
        const notes: string[] = [];
        if (fresh.length > 0) notes.push(`used fresh sessions for ${fresh.join(', ')}`);
        if (created.length > 0) {
          notes.push(
            `created profiles for missing roles: ${created.map((profile) => profile.name).join(', ')}`,
          );
        }
        if (bound.length > 0) notes.push('connected the selected apps');
        setPreview(null);
        resetRequest();
        // Back to the canvas: the new workflow is selected and ready to edit.
        setShowGenerator(false);
        setAssistanceBase(null);
        setRepairedRun(null);
        setRunMessage(
          notes.length > 0
            ? `Accepted '${stored.name}' (${notes.join('; ')}).`
            : `Accepted '${stored.name}' — open on the canvas for editing.`,
          'info',
        );
        if (thenGoOn && repairedRun !== null)
          await goOnWithRepaired(repairedRun, stored.updatedAt).catch((err: unknown) =>
            setRunMessage(
              `The repair is applied, but the run could not go on: ${errorMessage(err)}`,
              'error',
            ),
          );
      } catch (err) {
        // Only undo profiles made by this attempt, never an existing one.
        let message = errorMessage(err);
        if (!committed && created.length > 0) {
          const backend = getBackend();
          try {
            const saved = await backend.listWorkflows();
            for (const item of created) {
              if (
                !saved.some((w) =>
                  w.definition.nodes.some((n) => n.config.agentProfileId === item.id),
                )
              )
                await backend.deleteAgentProfile(item.id);
            }
            await refreshProfiles();
          } catch {
            message += ' Check Settings → AI agents for helpers left by this attempt.';
          }
        }
        setGenError(message);
      } finally {
        setAcceptingPreview(false);
      }
    })();
  };

  const discardPreview = (): void => {
    if (acceptingPreview) return;
    if (preview !== null) {
      void getBackend()
        .markGenerationStatus(preview.generationId, 'discarded')
        .catch(() => {});
    }
    setPreview(null);
    setGenError(null);
  };

  const [templateModal, setTemplateModal] = useState(false);
  const [jsonMode, setJsonMode] = useState<'simple' | 'raw'>('simple');
  const [jsonBase, setJsonBase] = useState<Workflow | null>(null);
  const [jsonRevision, setJsonRevision] = useState('');
  // Counts the openings. An answer for an earlier one changes nothing.
  const jsonSession = useRef(0);
  const [jsonIds, setJsonIds] = useState<Record<string, string>>({});
  const [jsonBusy, setJsonBusy] = useState(false);
  const [jsonModal, setJsonModal] = useState(false);
  const [transferOpen, setTransferOpen] = useState(false);
  const [projectDialog, setProjectDialog] = useState<
    { kind: 'open'; folder: string } | { kind: 'save'; workflow: StoredWorkflow } | null
  >(null);
  const [jsonText, setJsonText] = useState('');
  const [jsonEdited, setJsonEdited] = useState(false);
  const [jsonError, setJsonError, , jsonErrorEvent] = useNoticeMessage('error');
  const [templateName, setTemplateName] = useState('');
  const [templateCategory, setTemplateCategory] = useState('general');

  // What Use template will make of this workflow, saved as it is: setup it
  // asks for, and problems it refuses until they are fixed.
  const [templateSetup, setTemplateSetup] = useState<{
    setup: string[];
    blocking: string[];
  } | null>(null);
  const openSaveAsTemplate = (): void => {
    if (active === null) return;
    setTemplateName(`${active.name} (template)`);
    setTemplateCategory('general');
    setTemplateSetup(null);
    setTemplateModal(true);
    const definition = active.definition;
    const errors = (
      issues: ValidationIssue[],
    ): { setup: string[]; blocking: string[] } => {
      const unique = (setup: boolean): string[] => [
        ...new Set(
          issues
            .filter(
              (i) =>
                i.severity === 'error' &&
                // What only the workflows it runs can tell is finished later.
                [...SETUP_ISSUE_CODES, ...NESTED_CODES].includes(i.code) === setup,
            )
            .map((i) => i.message),
        ),
      ];
      return { setup: unique(true), blocking: unique(false) };
    };
    void getBackend()
      .validateWorkflow(definition)
      .then((issues) => {
        setTemplateSetup(errors(issues));
      })
      .catch(() => {
        setTemplateSetup(errors(validateWorkflowLocal(definition)));
      });
  };

  const saveAsTemplate = (): void => {
    if (active === null) return;
    if (templateName.trim() === '') {
      setRunMessage('Give the template a name first.');
      return;
    }
    const name = templateName.trim();
    const category = templateCategory.trim() === '' ? 'general' : templateCategory.trim();
    void saveActiveWorkflow(active.definition)
      .then((stored) => {
        if (!stored) throw new Error('The workflow is no longer editable.');
        return getBackend().saveWorkflowAsTemplate(stored.id, name, category);
      })
      .then(() => {
        setTemplateModal(false);
        const setup = templateSetup?.setup.length ?? 0;
        const blocking = templateSetup?.blocking.length ?? 0;
        const plural = (n: number, word: string): string =>
          `${String(n)} ${word}${n === 1 ? '' : 's'}`;
        setRunMessage(
          `Saved template '${name}' — find it under Templates → Mine.` +
            (blocking > 0
              ? ` Use template refuses it until ${plural(blocking, 'problem')} ${blocking === 1 ? 'is' : 'are'} fixed.`
              : setup > 0
                ? ` Using it will first ask for ${plural(setup, 'setup item')}.`
                : ''),
          blocking > 0 ? 'warn' : 'info',
        );
        void refreshLibrary();
      })
      .catch((err: unknown) => {
        setRunMessage(errorMessage(err), 'error');
      });
  };

  const generationError = genError !== null && (
    <Notice
      inline
      variant="error"
      eventId={genErrorEvent}
      style={{ marginTop: 8 }}
      onDismiss={() => {
        setGenError(null);
      }}
      dismissLabel="Dismiss generation error"
    >
      <span>{genError}</span>
    </Notice>
  );

  const repairHintField = (
    <div className="field" style={{ marginBottom: 0, flex: 1, minWidth: 220 }}>
      <label className="field-label" htmlFor="gen-repair-hint">
        Repair hint (sent with the blocking items)
      </label>
      <input
        id="gen-repair-hint"
        className="input generator-profile"
        placeholder="e.g. use agent nodes instead of shell commands…"
        value={repairHint}
        aria-describedby="repair-budget"
        aria-invalid={repairLength > MAX_GOAL_CHARS}
        onChange={(e) => {
          setRepairHint(e.target.value);
        }}
      />
      <small
        id="repair-budget"
        role="status"
        className={repairLength > MAX_GOAL_CHARS ? 'draft-warning' : 'field-hint'}
      >
        {repairLength > MAX_GOAL_CHARS
          ? `${String(repairLength - MAX_GOAL_CHARS)} over the limit of 12,000 characters with repair notes. ${preview ? 'Use Edit request to shorten' : 'Shorten'} the goal or inputs${repairHint.trim() ? ', or shorten the hint' : ''}.`
          : `${String(repairLength)} / ${String(MAX_GOAL_CHARS)} with repair notes`}
      </small>
    </div>
  );
  const repairButton = (
    <button
      className="btn"
      disabled={
        generating ||
        acceptingPreview ||
        repairLimitReached ||
        repairLength > MAX_GOAL_CHARS
      }
      onClick={startRepair}
    >
      {repairLimitReached
        ? 'Repair limit reached'
        : repairRound > 0
          ? `Ask AI to fix (round ${String(repairRound + 1)}/${String(MAX_REPAIR_ROUNDS)})`
          : 'Ask AI to fix it'}
    </button>
  );

  const repairing = assistanceBase !== null && assistanceMode === 'repair';
  const refinementChanges = useMemo(
    () =>
      assistanceBase && preview
        ? assistanceChanges(assistanceBase, preview.workflow)
        : null,
    [assistanceBase, preview],
  );
  const priorSteps = useMemo(
    () => new Map(assistanceBase?.nodes.map((n) => [n.id, n])),
    [assistanceBase],
  );
  const needsReview = (node: WorkflowNode): boolean => {
    const old = priorSteps.get(node.id);
    if (!old) return ['agent', 'ticket', 'mcp', 'workflow'].includes(node.type);
    return (
      node.type === 'agent' &&
      (node.config.agentProfileId !== old.config.agentProfileId ||
        node.config.agentRole !== old.config.agentRole)
    );
  };

  const [media] = useState(() =>
    typeof window.matchMedia === 'function'
      ? window.matchMedia('(max-width: 1100px)')
      : null,
  );
  const [compact, setCompact] = useState(media?.matches ?? false);
  const [picking, setPicking] = useState(false);
  const workflowKey = overlayRunId ?? active?.id;
  const [historyOpen, setHistoryOpen] = useState(false);
  /** An earlier version on the canvas, and the current one it was opened over. */
  const [version, setVersion] = useState<{
    content: WorkflowVersionContent;
    base: StoredWorkflow;
  } | null>(null);
  const [panel, setPanel] = useState<WorkflowPanel>('graph');
  const [panelKey, setPanelKey] = useState(workflowKey);
  if (panelKey !== workflowKey) {
    setPanelKey(workflowKey);
    setPanel('graph');
    setHistoryOpen(false);
    setVersion(null);
  }
  // Selecting a step to edit it brings its settings back.
  if (
    historyOpen &&
    version === null &&
    (selectedNodeId !== null || selectedEdgeId !== null)
  )
    setHistoryOpen(false);
  const panelSwitch = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!media) return;
    const change = (): void => {
      setCompact(media.matches);
      setPicking(false);
      setPanel('graph');
    };
    media.addEventListener('change', change);
    return () => media.removeEventListener('change', change);
  }, [media]);
  const current = overlayWorkflow ?? version?.content.definition ?? active?.definition;
  const showPanel = (next: WorkflowPanel): void => {
    setPanel(next);
    requestAnimationFrame(() =>
      panelSwitch.current
        ?.querySelector<HTMLElement>('[aria-checked="true"]')
        ?.focus({ preventScroll: true }),
    );
  };
  const canvasProps = compact ? { compact: { panel, show: showPanel } } : {};
  const closePicker = (): void => setPicking(false);
  const workflowList = (
    <div className="wf-list" aria-label="Workflow list">
      {online?.length ? (
        <details open={!workflows.length}>
          <summary>Online drafts ({online.length})</summary>
          {online.map((d) => (
            <button
              key={d.id}
              className="wf-card"
              onClick={() => {
                useAppStore.setState({ pendingOnlineDraft: d.id });
                useAppStore.getState().setPendingSettingsSection('settings-connected');
                setView('settings');
              }}
            >
              <div className="wf-card-name">
                <bdi>{d.name}</bdi>
              </div>
              <div className="wf-card-meta">Online version {d.revision}</div>
            </button>
          ))}
        </details>
      ) : null}
      {workflows.length === 0 && (
        <p className="field-hint">No local workflows yet — create one to begin.</p>
      )}
      {workflows.map((w) => {
        const highlight = highlights.get(w.id);
        return (
          <button
            key={w.id}
            className={`wf-card${w.id === active?.id ? ' selected' : ''}`}
            aria-current={w.id === active?.id ? 'true' : undefined}
            onClick={() => {
              selectWorkflow(w.id);
              setPicking(false);
              setPanel('graph');
            }}
          >
            <div className="wf-card-name">{w.name}</div>
            {highlight && highlight.activeCount > 0 && (
              <span className={'wf-activity status-' + highlight.run.status}>
                <span
                  className={'home-dot status-' + highlight.run.status}
                  aria-hidden="true"
                />
                {highlight.run.status === 'running' ? 'Running' : 'Paused'}
                {highlight.activeCount > 1 && ` +${String(highlight.activeCount - 1)}`}
              </span>
            )}
            <div className="wf-card-meta">
              {w.definition.nodes.length}{' '}
              {w.definition.nodes.length === 1 ? 'node' : 'nodes'} ·{' '}
              {w.definition.edges.length}{' '}
              {w.definition.edges.length === 1 ? 'edge' : 'edges'}
            </div>
          </button>
        );
      })}
    </div>
  );
  const generate = (): void => {
    setAssistanceBase(null);
    setPreview(null);
    setDrafterPick(null);
    setShowGenerator(true);
  };
  const refine = (): void => {
    if (active !== null) improve(active.definition, null);
  };
  const openProjectDialog = (kind: 'open' | 'save'): void => {
    void (async () => {
      // Files are compared with what is saved, so save the last edits first.
      const status = activeSaveState?.status;
      if (active !== null && (status === 'saving' || status === 'error'))
        await saveActiveWorkflow();
      const workflow = useAppStore.getState().workflows.find((w) => w.id === active?.id);
      if (kind === 'save') {
        if (workflow !== undefined) setProjectDialog({ kind, workflow });
        return;
      }
      const link = workflow
        ? await getBackend()
            .projectFileLink(workflow.id)
            .catch(() => null)
        : null;
      const folder = link?.folder ?? workflow?.definition.defaults?.repoDir ?? '';
      setProjectDialog({ kind, folder });
    })().catch((err: unknown) => {
      setRunMessage(errorMessage(err), 'error');
    });
  };
  const projectActions: MenuItem[] = [
    {
      id: 'project-open',
      label: 'Open from a project folder…',
      icon: 'folder',
      title: 'Import workflows that a team keeps in its project, for example in Git',
      onSelect: () => {
        openProjectDialog('open');
      },
    },
    {
      id: 'project-save',
      label: 'Save to project folder…',
      icon: 'folder',
      title: 'Write this workflow to a file in the project, to share it with a team',
      disabled: active === null,
      onSelect: () => {
        openProjectDialog('save');
      },
    },
  ];

  const openHistory = (): void => {
    // The last edits are part of the current version before others are opened.
    if (activeSaveState?.status === 'saving')
      void saveActiveWorkflow().catch(() => undefined);
    selectNode(null);
    setHistoryOpen(true);
    if (compact) showPanel('details');
  };
  const viewVersion = (content: WorkflowVersionContent | null): void => {
    selectNode(null);
    setVersion(content === null || active === null ? null : { content, base: active });
  };
  const restoreVersion = (): void => {
    if (active === null || version === null) return;
    const { content, base } = version;
    // The same content with a newer time is only this editor's own save.
    const from = sameContent(active.definition, base.definition)
      ? active.updatedAt
      : base.updatedAt;
    viewVersion(null);
    void saveActiveWorkflow({ ...content.definition, id: active.id }, from, 'restore')
      .then((stored) =>
        stored
          ? setRunMessage(
              `Restored the version from ${formatRelative(content.savedAt)}. Choose Undo to go back.`,
              'info',
            )
          : setRunMessage('This workflow cannot be changed right now.', 'error'),
      )
      // The store has shown why, and kept the restored version as the draft.
      .catch(() => undefined);
  };
  const copyVersion = async (): Promise<void> => {
    if (active === null || version === null) return;
    const { definition } = version.content;
    try {
      const stored = await getBackend().saveWorkflow(
        { ...definition, id: newId('wf'), name: copyName(definition.name) },
        undefined,
        active.id,
      );
      await refreshWorkflows();
      selectWorkflow(stored.id);
      setRunMessage(`Saved the earlier version as '${stored.name}'.`, 'info');
    } catch (err) {
      setRunMessage(errorMessage(err), 'error');
    }
  };
  const editing =
    active !== null && overlayRunId === null && version === null && mayEdit();
  const canUndo = editing && (undoSteps?.past.length ?? 0) > 0;
  const canRedo = editing && (undoSteps?.future.length ?? 0) > 0;
  const mac = /mac/i.test(navigator.platform);
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      // A text field undoes its own typing.
      if (event.defaultPrevented || isTextField(event.target)) return;
      const action = undoShortcutFor(event, mac);
      if (action === null || document.querySelector('[aria-modal="true"]') !== null)
        return;
      // Otherwise the browser undoes typing in a field that was left before.
      event.preventDefault();
      if (!editing) return;
      if (action === 'undo') undoWorkflow();
      else redoWorkflow();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [editing, mac, redoWorkflow, undoWorkflow]);
  const compactActions: MenuItem[] = compact
    ? [
        {
          id: 'undo',
          label: 'Undo',
          icon: 'undo',
          disabled: !canUndo,
          onSelect: undoWorkflow,
        },
        {
          id: 'redo',
          label: 'Redo',
          icon: 'redo',
          disabled: !canRedo,
          onSelect: redoWorkflow,
        },
        {
          id: 'rehearse',
          label: 'Rehearse',
          icon: 'eye',
          title: 'Real data and real AI, but nothing is sent or changed',
          disabled: active === null || starting,
          onSelect: () => openStartForm('rehearse'),
        },
        { id: 'new', label: 'New workflow', icon: 'plus', onSelect: createWorkflow },
        { id: 'generate', label: 'Generate', icon: 'sparkle', onSelect: generate },
        {
          id: 'refine',
          label: 'Refine',
          icon: 'wand',
          disabled: active === null,
          onSelect: refine,
        },
      ]
    : [];

  return (
    <>
      <div className="topbar workflow-topbar">
        <h1 className={compact ? 'sr-only' : undefined}>Workflows</h1>
        {compact && (
          <button
            className="workflow-choice"
            aria-haspopup="dialog"
            aria-label={'Choose workflow · ' + (current?.name ?? 'Workflows')}
            onClick={() => setPicking(true)}
          >
            <span>
              <strong>{current?.name ?? 'Choose workflow'}</strong>
              <small>
                {current ? (
                  <>
                    {current.nodes.length} {current.nodes.length === 1 ? 'step' : 'steps'}{' '}
                    · {current.edges.length}{' '}
                    {current.edges.length === 1 ? 'connection' : 'connections'}
                  </>
                ) : (
                  'Workflows'
                )}
              </small>
            </span>
          </button>
        )}
        <span className="topbar-sub">
          Design, then run — execution is always explicit.
        </span>
        <fieldset
          className="topbar-actions"
          style={{ border: 0, margin: 0, marginLeft: 'auto', padding: 0, minWidth: 0 }}
          disabled={overlayRunId !== null || version !== null}
        >
          <div className="btn-group" role="group" aria-label="Create">
            {!compact && mayEdit() && (
              <button className="btn" onClick={createWorkflow}>
                + New
              </button>
            )}
            {active !== null && overlayRunId === null && activeSaveState?.conflict && (
              <>
                <button
                  className="btn"
                  title="Open the version saved somewhere else and drop your edits here"
                  onClick={() => {
                    settleConflict(active, 'reload');
                  }}
                >
                  Use newer version
                </button>
                <button
                  className="btn btn-primary"
                  title="Save your edits as a separate workflow"
                  onClick={() => {
                    settleConflict(active, 'copy');
                  }}
                >
                  Keep mine as a copy
                </button>
              </>
            )}
            {active !== null &&
              overlayRunId === null &&
              activeSaveState?.status === 'error' &&
              !activeSaveState.conflict && (
                <button
                  className="btn"
                  onClick={() => {
                    void retryWorkflowSave(active.id).catch((err: unknown) =>
                      setRunMessage(errorMessage(err), 'error'),
                    );
                  }}
                >
                  Retry save
                </button>
              )}
            {!compact && mayEdit() && (
              <button
                className="btn"
                title="Draft a workflow from a goal using your own local AI CLI"
                onClick={generate}
              >
                ✦ Generate
              </button>
            )}
          </div>
          {!compact && mayEdit() && (
            <div className="btn-group" role="group" aria-label="Edit">
              <button
                className="btn btn-icon"
                aria-label="Undo"
                title={`Undo the last change (${mac ? '⌘Z' : 'Ctrl+Z'})`}
                disabled={!canUndo}
                onClick={undoWorkflow}
              >
                <Icon name="undo" />
              </button>
              <button
                className="btn btn-icon"
                aria-label="Redo"
                title={`Redo (${mac ? '⇧⌘Z' : 'Ctrl+Shift+Z'})`}
                disabled={!canRedo}
                onClick={redoWorkflow}
              >
                <Icon name="redo" />
              </button>
              <button
                className="btn"
                disabled={active === null}
                title="Preview changes to this workflow using your local AI"
                onClick={refine}
              >
                ✦ Refine
              </button>
            </div>
          )}
          {mayRun() && (
            <div className="btn-group" role="group" aria-label="Run">
              {!compact && (active === null || canRehearse(active.definition)) && (
                <button
                  className="btn"
                  disabled={active === null || starting}
                  title="Real data and real AI, but nothing is sent or changed"
                  onClick={() => openStartForm('rehearse')}
                >
                  Rehearse
                </button>
              )}
              <button
                className="btn btn-primary"
                onClick={() => {
                  if (active && !active.definition.inputs?.length) {
                    void startFromDialog({}, {}).catch((error: unknown) => {
                      useAppStore
                        .getState()
                        .pushUiNotice({ content: errorMessage(error), variant: 'error' });
                    });
                  } else openStartForm('live');
                }}
                disabled={active === null || starting}
              >
                {starting ? 'Starting…' : '▶ Run'}
              </button>
            </div>
          )}
          <MenuButton
            label="More workflow actions"
            className="btn btn-ghost btn-icon"
            allowed={allowedAction}
            items={[
              ...compactActions,
              {
                id: 'run-options',
                label: 'Run options…',
                disabled: active === null || starting,
                onSelect: () => openStartForm('live'),
              },
              {
                id: 'touch',
                label: 'What it can touch',
                icon: 'shield',
                title: 'What it sends, changes and reads, by name',
                disabled: active === null,
                onSelect: () => setTouchOpen(true),
              },
              {
                id: 'history',
                label: 'History',
                icon: 'history',
                title: 'See, restore or copy earlier versions of this workflow',
                disabled: active === null,
                onSelect: openHistory,
              },
              {
                id: 'samples',
                label: 'Samples…',
                icon: 'flask',
                title: 'Ready-made sample workflows to explore and adapt',
                onSelect: () => {
                  setShowSamples(true);
                },
              },
              {
                id: 'template',
                label: 'Save as template',
                icon: 'bookmark',
                disabled: active === null,
                onSelect: openSaveAsTemplate,
              },
              {
                id: 'transfer',
                label: 'Import / Export',
                icon: 'transfer',
                title: 'Export to n8n or Orchevia JSON, or import a workflow from either',
                onSelect: () => {
                  setTransferOpen(true);
                },
              },
              // Files of this computer are not for a paired browser.
              ...(pairedBrowser() ? [] : projectActions),
              {
                id: 'json',
                label: 'Edit as JSON',
                icon: 'code',
                title: 'View and edit this workflow as raw JSON',
                disabled: active === null,
                onSelect: openJsonEditor,
              },
              {
                id: 'limits',
                label: 'Usage limits',
                icon: 'gauge',
                title: "Edit this workflow's saved usage limits",
                disabled: active === null || starting,
                onSelect: () => {
                  setLimitsOpen(true);
                },
              },
              {
                id: 'delete',
                label: 'Delete workflow…',
                icon: 'trash',
                danger: true,
                disabled: active === null,
                onSelect: deleteActive,
              },
            ]}
          />
        </fieldset>
      </div>
      {transferOpen && (
        <WorkflowTransfer
          workflow={active?.definition ?? null}
          onClose={() => setTransferOpen(false)}
          onImport={importTransferred}
        />
      )}
      {projectDialog?.kind === 'open' && (
        <OpenFromProject
          initialFolder={projectDialog.folder}
          onClose={() => setProjectDialog(null)}
          onOpen={showImported}
        />
      )}
      {projectDialog?.kind === 'save' && (
        <SaveToProject
          workflow={projectDialog.workflow}
          onClose={() => setProjectDialog(null)}
          onOpen={showImported}
          onSaved={(path) => {
            setProjectDialog(null);
            setRunMessage(`Saved ${path}`);
          }}
        />
      )}
      {startMode !== null && active !== null && (
        <StartRunDialog
          key={`${active.id}-${startMode}`}
          workflow={active.definition}
          initialMode={startMode}
          initialInputs={inputValues}
          onInputsChange={(values) => {
            setInputState({ workflowId: active.id, values });
          }}
          onClose={() => setStartMode(null)}
          onStart={startFromDialog}
          onShowNode={(nodeId) => {
            setStartMode(null);
            selectNode(nodeId);
            if (compact) showPanel('details');
          }}
        />
      )}
      {touchOpen && active !== null && (
        <TouchDialog workflow={active.definition} onClose={() => setTouchOpen(false)} />
      )}
      {limitsOpen && active !== null && (
        <UsageLimitsDialog
          key={`limits-${active.id}`}
          workflow={active.definition}
          onClose={() => setLimitsOpen(false)}
          onSave={async (limits) => {
            const next = { ...active.definition };
            if (limits === undefined) delete next.limits;
            else next.limits = limits;
            await saveActiveWorkflow(next);
            await refreshWorkflows();
          }}
        />
      )}
      {runMessage !== null && (
        <Notice
          variant={runMessageVariant}
          eventId={runMessageEvent}
          onDismiss={() => {
            setRunMessage(null);
          }}
        >
          <span>{runMessage}</span>
        </Notice>
      )}
      {active !== null && overlayRunId === null && grantNoticeHiddenFor !== active.id && (
        <div className="workflow-grants">
          <ToolGrantNotice
            workflow={active.definition}
            onDismiss={() => {
              setGrantNoticeHiddenFor(active.id);
            }}
          />
        </div>
      )}
      {overlayRunId !== null && (
        <div style={{ padding: '12px 20px 0' }}>
          <Notice inline>
            {overlayRun?.execution?.options.dryRun ? 'DRY RUN · Simulated test. ' : ''}
            Read-only snapshot of run {overlayRunId} on canvas ({overlayResults.length}{' '}
            results).{' '}
            <button
              className="btn btn-ghost"
              onClick={() => {
                void showRunOverlay(null);
              }}
            >
              Edit saved workflow
            </button>
          </Notice>
        </div>
      )}
      {version !== null && (
        <div style={{ padding: '12px 20px 0' }}>
          <Notice inline>
            Read-only:{' '}
            <span title={formatTime(version.content.savedAt)}>
              the version from {formatRelative(version.content.savedAt)}
            </span>
            .{' '}
            <button className="btn btn-ghost" onClick={() => viewVersion(null)}>
              Back to editing
            </button>
          </Notice>
        </div>
      )}
      {showGenerator && (
        <Modal
          label={
            assistanceBase === null
              ? 'Generate workflow'
              : repairing
                ? 'Suggest a repair'
                : 'Refine workflow'
          }
          onClose={closeGenerator}
          closeLabel="Close generator"
          closeDisabled={generating || acceptingPreview}
          onBackdrop={closeGenerator}
          maxWidth={780}
          {...(preview === null ? {} : { className: 'generation-review-modal' })}
        >
          <div
            hidden={preview !== null}
            className="generator-panel"
            role="form"
            aria-label="Generate workflow"
          >
            <h2 className="modal-title" title={assistanceBase?.name}>
              {assistanceBase === null
                ? 'Generate workflow'
                : `${repairing ? 'Repair' : 'Refine'}: ${assistanceBase.name}`}
            </h2>
            <div className="modal-body">
              {repairing && (
                <p className="field-hint">
                  The AI reads this workflow and what the failed step said, and suggests
                  the smallest change that helps. You see it first: nothing changes before
                  you agree.
                </p>
              )}
              {assistanceBase !== null && !repairing && (
                <div className="field">
                  <label className="field-label" htmlFor="assistance-mode">
                    Change type
                  </label>
                  <select
                    id="assistance-mode"
                    className="input"
                    value={assistanceMode}
                    disabled={generating || acceptingPreview}
                    onChange={(e) => {
                      setAssistanceMode(e.target.value as AssistanceMode);
                      setPreview(null);
                    }}
                  >
                    <option value="optimize">Change steps and settings</option>
                    <option value="arrange">Arrange layout only</option>
                  </select>
                  <span className="field-hint">
                    Uses the saved workflow, repository instructions, accepted project
                    playbook and latest run from the same repository. Review the proposal
                    before applying.
                  </span>
                </div>
              )}
              <div className="generator-goal-head">
                <label className="generator-label" htmlFor="gen-goal">
                  {assistanceBase === null
                    ? 'Describe what you want to do'
                    : repairing
                      ? 'What do you know about it? (optional)'
                      : 'What should change? (optional)'}
                </label>
                <span
                  className="field-hint"
                  aria-live="polite"
                  title="Includes declared inputs. Repair notes also count when you ask for a fix."
                >
                  {requestLength > MAX_GOAL_CHARS && 'Over limit · '}
                  {String(requestLength)} / {String(MAX_GOAL_CHARS)}
                </span>
              </div>
              <textarea
                id="gen-goal"
                ref={requestInput}
                className="textarea generator-input"
                rows={4}
                placeholder={
                  assistanceBase === null
                    ? 'e.g. Every Monday, find five trending topics in my niche and draft a video outline for each. Or: implement DEV-1234, review it with a second AI, open a draft PR.'
                    : repairing
                      ? 'e.g. The price list has another name since Monday'
                      : 'e.g. Add an approval before publishing, and keep the summary under 200 words'
                }
                value={goal}
                readOnly={generating || acceptingPreview}
                onChange={(e) => setGoal(e.target.value)}
              />
              {assistanceBase === null && preview === null && !generating && (
                <SimilarStarts
                  goal={goal}
                  onOpenWorkflow={(id) => {
                    closeGenerator();
                    selectWorkflow(id);
                  }}
                />
              )}
              <div className="field generator-drafter">
                <label className="field-label" htmlFor="gen-drafter">
                  Who drafts it
                </label>
                <select
                  id="gen-drafter"
                  className="input"
                  value={drafterValue(drafter)}
                  disabled={generating || acceptingPreview}
                  onChange={(e) => {
                    setDrafterPick(e.target.value);
                  }}
                >
                  {drafters.length > 0 && (
                    <optgroup label="Your AI profiles">
                      {profilesForRole(drafters, drafterRole).map((profile) => (
                        <option
                          key={profile.id}
                          value={drafterValue({ kind: 'profile', id: profile.id })}
                        >
                          {profileOptionLabel(profile)}
                          {profileInstalled(profile, tools) === false
                            ? ' — not installed'
                            : ''}
                        </option>
                      ))}
                    </optgroup>
                  )}
                  {drafterOptions(drafters).some(
                    (o) => o.kind === 'new' && mayDraft(o),
                  ) && (
                    <optgroup label="Set up a new profile on">
                      {drafterOptions(drafters)
                        .filter(mayDraft)
                        .map((o) =>
                          o.kind === 'new' ? (
                            <option key={o.adapter} value={drafterValue(o)}>
                              {ADAPTER_LABELS[o.adapter]}
                              {installedAdapters.includes(o.adapter)
                                ? ''
                                : ' — not installed'}
                            </option>
                          ) : null,
                        )}
                    </optgroup>
                  )}
                </select>
              </div>
              {waitingForTools ? (
                <p className="field-hint" role="status">
                  Checking which AI tools are installed…
                </p>
              ) : missingDrafter ? (
                <Notice inline variant="warn">
                  <strong>AI tool not found.</strong> Choose another profile or install
                  this tool. Review any command before running it in a terminal.
                  {install &&
                    (installIsCommand(install) ? (
                      <div className="wizard-command">
                        <code>{install}</code>
                        <CopyButton className="btn btn-ghost btn-inline" text={install} />
                      </div>
                    ) : (
                      <p>{install}</p>
                    ))}
                  {signIn && <p>{signIn.replaceAll('`', '')}</p>}
                  <button
                    className="btn btn-inline"
                    disabled={checkingTools}
                    onClick={() => {
                      setCheckingTools(true);
                      setGenError(null);
                      void refreshTools()
                        .catch((err: unknown) => setGenError(errorMessage(err)))
                        .finally(() => setCheckingTools(false));
                    }}
                  >
                    {checkingTools ? 'Checking…' : 'Check again'}
                  </button>{' '}
                  <button
                    className="btn btn-ghost btn-inline"
                    onClick={() => {
                      void getBackend()
                        .openExternalUrl(AGENT_SETUP_GUIDE)
                        .catch((err: unknown) => setGenError(errorMessage(err)));
                    }}
                  >
                    Setup guide
                  </button>
                </Notice>
              ) : (
                <p className="field-hint generator-note">
                  {drafter.kind === 'new'
                    ? `Orchevia creates ${roleProfileLabel(drafter.adapter, drafterRole, tools)} and shows you the draft.`
                    : `${drafterProfile?.name ?? 'This profile'} drafts the workflow for you to review.`}{' '}
                  {draftSources(servers, workflows)}
                </p>
              )}
              <p className="field-hint generator-note">
                Name a profile or describe the job, language and audience. The drafting AI
                sees profile names, models, roles and “Best for” notes. You can change the
                helper for each new step.
              </p>
              <details
                className="gen-context"
                open={assistanceBase === null && (genRepoDir !== '' || showGoalInputs)}
              >
                <summary>More options: a folder or repository, branch, inputs</summary>
                <fieldset
                  disabled={assistanceBase !== null || generating || acceptingPreview}
                  style={{ border: 0, padding: 0, margin: 0 }}
                >
                  <DirPicker
                    id="gen-repo-dir"
                    label="Repository directory"
                    value={genRepoDir}
                    placeholder={knownFolders[0]}
                    onChange={(dir) => {
                      cancelBranchLookup();
                      if (dir.trim() !== genRepoDir.trim()) setGenBranch('');
                      setGenRepoDir(dir);
                    }}
                  />
                </fieldset>
                <details>
                  <summary className="field-hint">Included project memory</summary>
                  {memoryLoading || memoryDirectory !== genRepoDir.trim() ? (
                    <p className="field-hint">Loading project memory…</p>
                  ) : memoryError ? (
                    <Notice variant="warn" eventId={memoryErrorEvent}>
                      {memoryError}
                    </Notice>
                  ) : (
                    <pre className="log-block" style={{ maxHeight: 220 }}>
                      {memoryContext?.text ||
                        'No applicable accepted memory. Explicit goal instructions take precedence.'}
                    </pre>
                  )}
                </details>
                <div className="field" style={{ marginBottom: 0 }}>
                  <fieldset
                    disabled={assistanceBase !== null || generating || acceptingPreview}
                    style={{ border: 0, padding: 0, margin: 0 }}
                  >
                    <BranchPicker
                      id="gen-branch"
                      label="Branch (optional)"
                      repoDir={genRepoDir}
                      value={genBranch}
                      placeholder="feature/my-work (optional)"
                      onChange={(value) => {
                        cancelBranchLookup();
                        setGenBranch(value);
                      }}
                      action={
                        <button
                          className="btn btn-ghost"
                          disabled={detectingGenBranch || genRepoDir.trim() === ''}
                          title="Fill in the current branch of the repository above"
                          onClick={() => {
                            const dir = genRepoDir.trim();
                            if (dir === '') {
                              setGenRepoMsg('Set the repository directory first.');
                              return;
                            }
                            const attempt = ++branchRequest.current;
                            setDetectingGenBranch(true);
                            setGenRepoMsg(null);
                            void getBackend()
                              .gitCurrentBranch(dir)
                              .then((branch) => {
                                if (branchRequest.current === attempt)
                                  setGenBranch(branch);
                              })
                              .catch((err: unknown) => {
                                if (branchRequest.current === attempt)
                                  setGenRepoMsg(errorMessage(err));
                              })
                              .finally(() => {
                                if (branchRequest.current === attempt)
                                  setDetectingGenBranch(false);
                              });
                          }}
                        >
                          {detectingGenBranch ? 'Detecting…' : 'Detect current'}
                        </button>
                      }
                    />
                  </fieldset>
                  <span className="field-hint">
                    The AI is asked to inspect this folder without making changes. It runs
                    with the selected profile’s permissions. Leave the folder blank for
                    work like drafting an email from pasted notes.
                  </span>
                  {genRepoMsg !== null && (
                    <Notice variant="warn" eventId={genRepoMsgEvent}>
                      {genRepoMsg}
                    </Notice>
                  )}
                </div>
                {assistanceBase === null && (
                  <div className="field" style={{ marginTop: 10, marginBottom: 0 }}>
                    <button
                      className="btn btn-ghost"
                      onClick={() => {
                        setShowGoalInputs((v) => !v);
                      }}
                      aria-expanded={showGoalInputs}
                      title="Name the {{input.*}} values up front so the AI uses real ones"
                    >
                      {showGoalInputs
                        ? 'Hide inputs'
                        : declaredInputs.length > 0
                          ? `Inputs… (${String(declaredInputs.length)} declared)`
                          : 'Inputs… (optional)'}
                    </button>
                    {showGoalInputs && (
                      <div className="field" style={{ marginTop: 8, maxWidth: 640 }}>
                        <label className="field-label" htmlFor="gen-inputs">
                          Workflow inputs (one per line: NAME or NAME=default)
                        </label>
                        <textarea
                          id="gen-inputs"
                          className="textarea"
                          rows={3}
                          readOnly={generating || acceptingPreview}
                          value={goalInputs}
                          onChange={(e) => {
                            setGoalInputs(e.target.value);
                          }}
                          placeholder={'KEY\nTASK\nbranch=feature/my-work'}
                        />
                        <span className="field-hint">
                          The AI receives these names and defaults. Leave private values
                          blank and enter them when you run the workflow.
                        </span>
                        {inputProblems.length > 0 && (
                          <Notice inline variant="error" style={{ marginTop: 8 }}>
                            {inputProblems[0]}
                          </Notice>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </details>
              {preview === null && !generating && (
                <GenerationTimings history={progress.history} />
              )}
              {preview === null &&
                !generating &&
                progress.history.at(-1)?.outcome === 'Cancelled' && (
                  <p role="status">
                    Generation cancelled. Your request is ready to retry.
                  </p>
                )}
              {preview === null && lastGenError !== null && repairHintField}
            </div>
            <div className="modal-footer">
              {progress.live && (
                <GenerationProgress
                  attempt={progress.live}
                  cancel={progress.cancel}
                  problem={progress.problem}
                />
              )}
              {preview === null && generationError}
              {preview === null && lastGenError !== null && repairButton}
              {!generating && (
                <button
                  className="btn btn-primary btn-generate"
                  disabled={
                    acceptingPreview || missingDrafter || checkingTools || waitingForTools
                  }
                  onClick={() => generateFromGoal()}
                >
                  {assistanceBase === null
                    ? '✦ Generate'
                    : repairing
                      ? 'Suggest a repair'
                      : assistanceMode === 'arrange'
                        ? 'Preview arrangement'
                        : 'Preview changes'}
                </button>
              )}
            </div>
          </div>
          {preview !== null && (
            <div className="generation-review">
              <h2
                className="modal-title generation-review-title"
                ref={reviewTitle}
                tabIndex={-1}
                title={preview.proposalName}
              >
                Proposed: {preview.proposalName}
              </h2>
              <section
                className="modal-body generation-review-body"
                aria-label="Proposal details"
                tabIndex={0}
              >
                {generationError}
                <div className="preview-overview">
                  <div className="preview-metrics">
                    <span>{preview.workflow.nodes.length} steps</span>
                    <span>{preview.riskyNodes.length} can execute tools</span>
                  </div>
                  <p className="preview-summary">
                    {summarizeGenerationExplanation(preview.explanation) ||
                      'Review the proposed steps and required setup before accepting.'}
                  </p>
                  {preview.explanation.length > 220 && (
                    <details className="preview-details">
                      <summary>Read full generator explanation</summary>
                      <p>{preview.explanation}</p>
                    </details>
                  )}
                </div>
                <GenerationTimings history={progress.history} />
                <DraftChecks
                  preview={preview}
                  repoDir={
                    assistanceBase ? assistanceRepoDir(assistanceBase) : genRepoDir.trim()
                  }
                />
                {preview.blocking.length > 0 && (
                  <>
                    <Notice inline variant="error">
                      <strong>
                        Blocked ({preview.blocking.length}) — resolve or ask the AI to
                        fix:
                      </strong>
                      <ol className="preview-checklist">
                        {preview.blocking.map((b, i) => (
                          <li key={`${String(i)}-${b.slice(0, 24)}`}>{b}</li>
                        ))}
                      </ol>
                    </Notice>
                    {repairHintField}
                  </>
                )}
                {pendingApps.length > 0 && (
                  <details className="preview-details">
                    <summary>Apps still to check ({pendingApps.length})</summary>
                    {appMessage?.draft === proposal && (
                      <Notice inline variant="warn">
                        {appMessage.text}
                      </Notice>
                    )}
                    <p className="field-hint">
                      These apps were skipped, changed or didn’t respond. Check one to
                      list its tools without running a workflow. Then choose it on a
                      matching step.
                    </p>
                    <div className="wizard-row">
                      {pendingApps.map((app) => (
                        <button
                          type="button"
                          className="btn btn-inline"
                          key={app.id}
                          disabled={checkingApp !== null || acceptingPreview}
                          onClick={() => checkApp(app)}
                        >
                          {checkingApp === app.id ? 'Checking…' : `Check ${app.name}`}
                        </button>
                      ))}
                    </div>
                  </details>
                )}
                {preview.setupNeeded.length > 0 && (
                  <Notice inline variant="warn">
                    <strong>Setup before running ({preview.setupNeeded.length})</strong>
                    <ul className="preview-checklist">
                      {preview.setupNeeded.map((s, i) => (
                        <li key={`${String(i)}-${s.slice(0, 24)}`}>{s}</li>
                      ))}
                    </ul>
                  </Notice>
                )}
                <TouchDetails workflow={preview.workflow} />
                {refinementChanges !== null && (
                  <section
                    className="preview-section"
                    aria-label="Changes to this workflow"
                  >
                    <strong>Changes to this workflow</strong>
                    {refinementChanges.summary.length > 0 ? (
                      <ul className="preview-checklist">
                        {refinementChanges.summary.map((change) => (
                          <li key={change.field}>{change.text}</li>
                        ))}
                      </ul>
                    ) : (
                      refinementChanges.details.length === 0 && (
                        <p>
                          {repairing
                            ? 'None: a changed workflow would not help here. Read above what to do, then go on with the run.'
                            : 'No changes proposed.'}
                        </p>
                      )
                    )}
                    {refinementChanges.details.length > 0 && (
                      <details className="preview-details">
                        <summary>Exact changes (JSON)</summary>
                        <pre className="log-block">
                          {JSON.stringify(refinementChanges.details, null, 2)}
                        </pre>
                      </details>
                    )}
                  </section>
                )}
                <details
                  className="preview-section"
                  open={
                    refinementChanges === null ||
                    preview.workflow.nodes.some(needsReview) ||
                    undefined
                  }
                >
                  <summary>Proposed steps ({preview.workflow.nodes.length})</summary>
                  {picks.size > 0 && (
                    <p className="field-hint">
                      Your choices apply to this draft. Generating again starts a new
                      proposal.
                    </p>
                  )}
                  <ol className="preview-steps">
                    {preview.workflow.nodes.map((n) => {
                      const review = needsReview(n);
                      const detail =
                        review && n.type === 'agent'
                          ? ''
                          : describeGeneratedStep(n, profiles);
                      return (
                        <li key={n.id}>
                          <div className="preview-step-heading">
                            <strong>{n.label ?? n.id}</strong>
                            <span className="preview-step-type">{n.type}</span>
                          </div>
                          {detail !== '' && (
                            <span className="preview-step-detail" title={detail}>
                              {detail}
                            </span>
                          )}
                          {review && (
                            <>
                              <DraftStepChoice
                                node={n}
                                previous={priorSteps.get(n.id)}
                                preview={preview}
                                choose={choose}
                                busy={acceptingPreview}
                                drafter={draftedBy}
                                suggested={suggested.has(n.id) && !picks.has(n.id)}
                              />
                              {picks.has(n.id) && (
                                <button
                                  type="button"
                                  className="btn btn-ghost btn-inline"
                                  disabled={acceptingPreview}
                                  aria-label={`Reset choice for ${n.label ?? n.id}`}
                                  onClick={() => resetChoice(n.id)}
                                >
                                  Reset choice
                                </button>
                              )}
                            </>
                          )}
                        </li>
                      );
                    })}
                  </ol>
                </details>
                {preview.repairs.length > 0 && (
                  <details className="preview-details">
                    <summary>
                      Compiler notes and auto-fixes ({preview.repairs.length})
                    </summary>
                    <ul className="preview-checklist">
                      {preview.repairs.map((r, i) => (
                        <li key={`${String(i)}-${r.slice(0, 24)}`}>{r}</li>
                      ))}
                    </ul>
                  </details>
                )}
                {preview.unavailable.length > 0 && (
                  <p className="field-hint">Missing: {preview.unavailable.join('; ')}</p>
                )}
                {refinementChanges === null && (
                  <details className="preview-details">
                    <summary>Exact draft (JSON)</summary>
                    <pre className="log-block">
                      {JSON.stringify(preview.workflow, null, 2)}
                    </pre>
                  </details>
                )}
              </section>
              <div className="modal-footer generation-review-actions">
                <button
                  className="btn btn-ghost"
                  disabled={acceptingPreview}
                  onClick={discardPreview}
                >
                  Edit request
                </button>
                <button
                  className="btn"
                  disabled={acceptingPreview}
                  onClick={() => generateFromGoal()}
                >
                  Retry
                </button>
                {preview.blocking.length > 0 && repairButton}
                {(() => {
                  const hard = preview.blocking;
                  const autoCreatable = preview.unmappedRoles.length;
                  if (repairing && refinementChanges?.details.length === 0)
                    return (
                      <button
                        className="btn btn-primary"
                        disabled={acceptingPreview}
                        onClick={goOnUnchanged}
                      >
                        {acceptingPreview ? 'Starting…' : 'Go on with the run'}
                      </button>
                    );
                  if (repairing)
                    return (
                      <>
                        <button
                          className="btn"
                          disabled={hard.length > 0 || acceptingPreview}
                          onClick={() => acceptPreview()}
                        >
                          Only apply
                        </button>
                        <button
                          className="btn btn-primary"
                          disabled={hard.length > 0 || acceptingPreview}
                          onClick={() => acceptPreview(true)}
                        >
                          {acceptingPreview
                            ? 'Applying…'
                            : 'Apply and go on with the run'}
                        </button>
                      </>
                    );
                  return (
                    <button
                      className="btn btn-primary"
                      disabled={
                        hard.length > 0 ||
                        acceptingPreview ||
                        refinementChanges?.details.length === 0
                      }
                      title={
                        refinementChanges?.details.length === 0
                          ? 'No changes to apply'
                          : hard.length > 0
                            ? 'Resolve the blocking items above (or ask the AI to fix them)'
                            : autoCreatable > 0
                              ? 'Create missing profiles for new steps and open the workflow on the canvas'
                              : 'Open the workflow on the canvas for editing'
                      }
                      onClick={() => acceptPreview()}
                    >
                      {acceptingPreview
                        ? 'Applying…'
                        : hard.length === 0 && autoCreatable > 0
                          ? `Create ${String(autoCreatable)} profile${autoCreatable === 1 ? '' : 's'} & accept`
                          : assistanceBase === null
                            ? 'Accept & edit'
                            : 'Apply reviewed changes'}
                    </button>
                  );
                })()}
              </div>
            </div>
          )}
        </Modal>
      )}
      {showSamples && (
        <Modal
          label="Sample workflows"
          onClose={() => {
            setShowSamples(false);
          }}
          closeLabel="Close samples"
          onBackdrop={() => {
            setShowSamples(false);
          }}
        >
          <h2 className="modal-title">Sample workflows</h2>
          <div className="modal-body">
            <p className="field-hint">
              Starting points that use your Agent Profiles — created as editable copies,
              never run automatically. For full flows (ticket → draft PR), see Templates.
            </p>
            {(
              [
                {
                  name: 'Plan → Implement → Review',
                  detail:
                    'Claude plans, you approve the plan, Claude implements, Codex reviews.',
                  make: createDemoWorkflow,
                },
                {
                  name: 'Review loop (max 2 cycles)',
                  detail:
                    'Parallel Claude + Codex reviews with a condition-guarded fix cycle.',
                  make: createLoopDemoWorkflow,
                },
                {
                  name: 'Review pull request',
                  detail:
                    'Load a PR, review in parallel, post a draft note when actionable.',
                  make: createReviewDemoWorkflow,
                },
              ] as const
            ).map((sample) => (
              <div key={sample.name} className="tool-card" style={{ marginBottom: 8 }}>
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                  }}
                >
                  <strong>{sample.name}</strong>
                  <button
                    className="btn btn-primary"
                    onClick={() => {
                      setShowSamples(false);
                      sample.make();
                    }}
                  >
                    Create
                  </button>
                </div>
                <p className="field-hint" style={{ marginBottom: 0 }}>
                  {sample.detail}
                </p>
              </div>
            ))}
            <div className="tool-card" style={{ marginTop: 4, marginBottom: 8 }}>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                }}
              >
                <strong>Commit + PR quick flow</strong>
                <button className="btn btn-primary" onClick={createCommitPrDemoWorkflow}>
                  Create
                </button>
              </div>
              <p className="field-hint" style={{ marginBottom: 8 }}>
                Start → status → commit (asks commitMessage) → draft PR (asks prTitle) →
                End. Press Run, fill the two inputs, and walk away.
              </p>
              {commitPrError !== null && (
                <Notice
                  variant="error"
                  style={{ marginBottom: 8 }}
                  eventId={commitPrErrorEvent}
                >
                  {commitPrError}
                </Notice>
              )}
              <DirPicker
                id="samples-commitpr-dir"
                label="Repository directory"
                value={commitPrDir}
                placeholder={knownFolders[0]}
                onChange={setCommitPrDir}
              />
              <BranchPicker
                id="samples-commitpr-branch"
                label="Current branch (used as PR head)"
                repoDir={commitPrDir}
                value={commitPrBranch}
                placeholder="feature/my-work"
                onChange={setCommitPrBranch}
              />
            </div>
          </div>
          <div className="modal-footer">
            <button
              className="btn"
              onClick={() => {
                setShowSamples(false);
              }}
            >
              Close
            </button>
          </div>
        </Modal>
      )}
      {compact && current && (
        <div className="workflow-panels" ref={panelSwitch}>
          <Segmented<WorkflowPanel>
            label="Workflow view"
            className="segmented-fill"
            value={panel}
            onChange={setPanel}
            options={[
              { value: 'graph', label: 'Graph' },
              { value: 'steps', label: 'Steps (' + String(current.nodes.length) + ')' },
              { value: 'details', label: 'Details' },
            ]}
          />
        </div>
      )}
      <div
        className="view workflows-layout"
        style={{ padding: 0 }}
        data-panel={compact ? panel : undefined}
      >
        {!compact
          ? workflowList
          : picking && (
              <Modal
                label="Choose workflow"
                onClose={closePicker}
                onBackdrop={closePicker}
                maxWidth={460}
              >
                <h2 className="modal-title">Choose workflow</h2>
                <div className="modal-body workflow-picker">{workflowList}</div>
              </Modal>
            )}
        {overlayWorkflow !== null ? (
          <WorkflowCanvas
            key={overlayRunId}
            workflow={overlayWorkflow}
            readOnly
            {...canvasProps}
          />
        ) : version !== null ? (
          <WorkflowCanvas
            key={`version-${String(version.content.id)}`}
            workflow={version.content.definition}
            readOnly
            {...canvasProps}
          />
        ) : active !== null ? (
          <WorkflowCanvas
            key={active.id}
            workflow={active.definition}
            readOnly={!mayEdit()}
            {...canvasProps}
          />
        ) : (
          <div className="canvas-wrap">
            <div className="empty-state">
              <h2>No workflow selected</h2>
              <p>Create a workflow or pick one from the list.</p>
            </div>
          </div>
        )}
        {overlayWorkflow !== null ? (
          <aside className="inspector">
            <h2>Run node</h2>
            <p className="field-hint">
              Saved configuration and output; this view is read-only.
            </p>
            {selectedNodeId === null ? (
              <p>Select a node to inspect its result.</p>
            ) : (
              <>
                <h3>
                  {overlayWorkflow.nodes.find((n) => n.id === selectedNodeId)?.label ??
                    selectedNodeId}
                </h3>
                <details>
                  <summary>Configuration</summary>
                  <JsonView
                    value={
                      overlayWorkflow.nodes.find((n) => n.id === selectedNodeId)
                        ?.config ?? {}
                    }
                  />
                </details>
                {overlayResults
                  .filter((r) => r.nodeId === selectedNodeId)
                  .map((r) => (
                    <details key={r.id} open>
                      <summary>{r.status}</summary>
                      <pre
                        className="log-block"
                        style={{ maxHeight: 300, overflow: 'auto' }}
                      >
                        {r.stdout}
                        {r.stderr}
                        {r.error}
                      </pre>
                    </details>
                  ))}
              </>
            )}
          </aside>
        ) : historyOpen && active !== null ? (
          <WorkflowHistory
            workflow={active}
            viewed={version?.content ?? null}
            selectedNodeId={selectedNodeId}
            conflict={activeSaveState?.conflict === true}
            onView={viewVersion}
            onRestore={restoreVersion}
            onCopy={copyVersion}
            onClose={() => {
              viewVersion(null);
              setHistoryOpen(false);
            }}
          />
        ) : (
          <EditOnly>
            <NodeInspector />
          </EditOnly>
        )}
      </div>
      {jsonModal && active !== null && (
        <Modal
          label="Edit workflow as JSON"
          onClose={() => {
            closeJson();
          }}
          closeLabel="Close JSON editor"
          onBackdrop={() => {
            closeJson();
          }}
          maxWidth={760}
        >
          <h3 className="modal-title" title={active.name}>
            Edit “{active.name}” as JSON
          </h3>
          <div className="modal-body">
            <p className="field-hint">
              {jsonMode === 'simple'
                ? 'Simple document: readable keys, configuration and connections.'
                : 'Advanced runtime definition, including IDs and positions.'}{' '}
              Shape-checked on save; semantic validation runs too — errors ask before
              saving.
            </p>
            <div className="json-modal-mode">
              <Segmented
                label="JSON format"
                value={jsonMode}
                disabled={jsonBusy}
                options={[
                  {
                    value: 'simple',
                    label: 'Simple JSON',
                    title: 'Readable keys, configuration and connections',
                  },
                  {
                    value: 'raw',
                    label: 'Advanced JSON',
                    title: 'The full runtime definition with IDs and positions',
                  },
                ]}
                onChange={switchJsonMode}
              />
            </div>
            <div className="field">
              <label className="field-label" htmlFor="wf-json">
                Workflow JSON
              </label>
              <JsonEditor
                id="wf-json"
                rows={18}
                value={jsonText}
                onChange={(next) => {
                  setJsonText(next);
                  setJsonEdited(true);
                  setJsonError(null);
                }}
              />
            </div>
            {jsonError !== null && (
              <Notice
                variant="error"
                style={{ marginBottom: 12 }}
                eventId={jsonErrorEvent}
              >
                {jsonError}
              </Notice>
            )}
          </div>
          <div className="modal-footer">
            <button
              className="btn btn-primary"
              disabled={jsonBusy}
              onClick={saveJsonEditor}
            >
              Save JSON
            </button>
            <button
              className="btn btn-ghost"
              onClick={() => {
                closeJson();
              }}
            >
              Cancel
            </button>
          </div>
        </Modal>
      )}
      {templateModal && active !== null && (
        <Modal
          label="Save workflow as template"
          onClose={() => {
            setTemplateModal(false);
          }}
          closeLabel="Close save as template"
          onBackdrop={() => {
            setTemplateModal(false);
          }}
          maxWidth={480}
        >
          <h3 className="modal-title" title={active.name}>
            Save “{active.name}” as template
          </h3>
          <div className="modal-body">
            <p className="field-hint">
              Concrete profile references become portable role references where possible.
              Lands in Templates → Mine.
            </p>
            {templateSetup === null ? (
              <p className="field-hint" role="status">
                Checking what this workflow still needs…
              </p>
            ) : (
              <>
                {templateSetup.blocking.length > 0 && (
                  <Notice inline variant="warn" style={{ marginBottom: 12 }}>
                    <span>
                      You can save it now, but Use template refuses it until these are
                      fixed:
                    </span>
                    <ul
                      className="template-setup-list"
                      aria-label="Problems to fix before the template can be used"
                    >
                      {templateSetup.blocking.map((item) => (
                        <li key={item}>{item}</li>
                      ))}
                    </ul>
                  </Notice>
                )}
                {templateSetup.setup.length > 0 && (
                  <Notice inline style={{ marginBottom: 12 }}>
                    <span>Anyone using this template will first need to:</span>
                    <ul
                      className="template-setup-list"
                      aria-label="Setup the template needs"
                    >
                      {templateSetup.setup.map((item) => (
                        <li key={item}>{item}</li>
                      ))}
                    </ul>
                  </Notice>
                )}
              </>
            )}
            <div className="field">
              <label className="field-label" htmlFor="tpl-name">
                Template name
              </label>
              <input
                id="tpl-name"
                className="input"
                value={templateName}
                onChange={(e) => {
                  setTemplateName(e.target.value);
                }}
                placeholder={`${active.name} (template)`}
              />
            </div>
            <div className="field">
              <label className="field-label" htmlFor="tpl-category">
                Category
              </label>
              <input
                id="tpl-category"
                className="input"
                value={templateCategory}
                onChange={(e) => {
                  setTemplateCategory(e.target.value);
                }}
                placeholder="general"
              />
            </div>
          </div>
          <div className="modal-footer">
            <button
              className="btn btn-primary"
              disabled={templateName.trim() === ''}
              onClick={saveAsTemplate}
            >
              Save template
            </button>
            <button
              className="btn btn-ghost"
              onClick={() => {
                setTemplateModal(false);
              }}
            >
              Cancel
            </button>
          </div>
        </Modal>
      )}
    </>
  );
}
