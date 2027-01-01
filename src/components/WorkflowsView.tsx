import {
  useGenerationProgress,
  GenerationProgress,
  GenerationTimings,
} from './GenerationProgress';
import { allNames, doneAgain, doneAgainAsBefore, goOn, showStarted } from '../lib/go-on';
import { readableText } from '../lib/plain-condition';
import { canOnlyRead, canRehearse } from '../lib/rehearsal';
import { isElsewhere } from '../lib/ai-services';
import { BuildHelp, StartField, StartOffer } from './BuildWithAi';
import { startForDraft, startInText, type BuildStart } from '../lib/build-start';
import { HelpMark } from './HelpMark';
import { AlongsideCard } from './Alongside';
import { DraftAiShare } from './DraftAiShare';
import { DraftChecks } from './DraftChecks';
import { DraftConnections } from './DraftConnections';
import { DraftForAll } from './DraftForAll';
import { useAppConnections } from './useAppConnections';
import { withConnections } from '../lib/draft-connections';
import { likelyActions } from '../lib/likely-actions';
import { StartRunDialog, UsageLimitsDialog, type StartMode } from './RunControls';
import { PreflightDialog } from './Preflight';
import { OtherAiDialog } from './OtherAis';
import { TouchDetails, TouchDialog } from './TouchLabel';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
import { getBackend, lookAgain, mayEdit, mayRun, pairedBrowser } from '../lib/backend';
import { EditOnly } from './EditOnly';
import { mergeActiveRuns, workflowHighlights } from '../lib/dashboard';
import { statusWords, stepsText } from '../lib/run-status';
import { runFoldersLeaving } from '../lib/leaving-folders';
import { shown } from '../lib/language';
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
import { stepName } from '../lib/run-report';
import { CHANGED_MEANWHILE, tellLeftOut } from '../lib/save-step';
import {
  issueLine,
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
  realSteps,
  stepCount,
  stepMeta,
} from '../lib/workflow';
import { startsAloneText } from '../lib/templates';
import {
  changedElsewhere,
  selectActiveWorkflow,
  useAppStore,
  type WorkflowIntent,
  type TypedRequest,
} from '../store';
import { confirmDialog } from './ConfirmDialog';
import { DirPicker } from './DirPicker';
import { BranchPicker } from './BranchPicker';
import { NodeInspector } from './NodeInspector';
import { setWorkflowLook, useSimple, useWorkflowLook } from '../lib/ui-mode';
import { WorkflowCanvas, type WorkflowPanel } from './WorkflowCanvas';
import { Notice, useNoticeMessage } from './Notice';
import { ToolGrantNotice } from './ToolGrantNotice';
import { Fold } from './Fold';
import { Modal } from './Modal';
import { readLocal, writeLocal } from '../lib/storage';
import { errorMessage } from '../lib/errors';
import { Segmented } from './Segmented';
import { JsonEditor, JsonView } from './JsonEditor';
import { LessAi } from './LessAi';
import { WhatIf } from './WhatIf';
import { ImportReportDialog } from './ImportReport';
import { WorkflowTransfer, type FromN8nFile } from './WorkflowTransfer';
import { MenuButton, type MenuItem } from './Menu';
import { offerMissingHelpers } from './MissingHelpers';
import { Icon } from './Icon';
import { ExamplesPanel, ProposalTest } from './Examples';
import { OpenRoutine } from './OpenRoutine';
import { ShareRoutine } from './ShareRoutine';
import { emptySchedule } from './ScheduleEditor';
import { WorkflowHistory } from './WorkflowHistory';
import { isTextField, undoShortcutFor } from '../lib/shortcuts';
import { formatRelative, formatTime } from '../lib/time';
import { madeWorse } from '../lib/examples';
import { asExample } from '../lib/n8n-sample';
import { useRoutineFile } from '../lib/useRoutineFile';
import { useImportReport } from '../lib/useImportReport';
import { useQuietTest } from '../lib/useTrial';
import type { WorkflowVersionContent } from '../lib/workflow-history';
import { useSystem } from './useSystem';
import { Unsaved } from './useUnsaved';

function explainGenerationError(raw: string): string {
  if (raw.includes('Ticket nodes need a ticketKey')) {
    return (
      'The draft reads a ticket, but does not say which one. Name the ticket in your ' +
      'text, or write it without tickets. For Jira or Shortcut, add the app in ' +
      `Settings → Apps first. Details: ${raw}`
    );
  }
  if (raw.includes('was not found on PATH')) {
    return `${raw} Install the program and choose Look again in Settings → AI agents, or enter its full path there.`;
  }
  if (/not a model|unrecognized_model|unknown model/i.test(raw)) {
    return (
      'The AI that drafts has a model that its program does not know. Open it in ' +
      'Settings → AI agents and leave Model empty for its usual one, or enter ' +
      `another name. Details: ${raw}`
    );
  }
  return raw;
}

const askToDropDraft = (): Promise<boolean> =>
  confirmDialog({
    title: 'Throw this draft away?',
    message:
      'It is not saved. What you wrote stays, but the AI would have to make the draft again.',
    confirmLabel: 'Throw it away',
    cancelLabel: 'Keep it',
    danger: true,
  });

const NO_REQUEST: TypedRequest = { goal: '', dir: '', branch: '', inputs: '' };
/** A new workflow, a change of one, or its repair after a failed run. */
const requestKey = (workflowId = '', runId: string | null = null): string =>
  `${workflowId} ${runId ?? ''}`;

/** What was typed for a new workflow, unless `goal` asks for something else. */
const keptRequest = (goal: string): TypedRequest | undefined => {
  const kept = useAppStore.getState().typedRequests[requestKey()];
  return goal === '' || goal === kept?.goal.trim() ? kept : undefined;
};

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
  const label = stepName(node.id, node);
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
            Choose an AI in this step before you run it.
          </small>
        )}
        {current?.bestFor && <small>{current.bestFor}</small>}
        {current && profilePreset(current)?.textOnly && (
          <small>
            It reads and writes texts only: what you paste, or what a step before gave.
          </small>
        )}
        {missing && (
          <small className="draft-warning">
            Its program is not on this computer. Choose another AI, or install it first.
          </small>
        )}
        {full && (
          <small className="draft-warning">
            It may do everything on this computer without asking you.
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
  const some = names.slice(0, 3).join(', ');
  const all = names.length > 3 ? `${some} and ${String(names.length - 3)} more` : some;
  return names.length === 1
    ? ` A step of ${all} runs it: that workflow cannot run until you choose another one there.`
    : ` Steps of ${all} run it: those workflows cannot run until you choose another one there.`;
}

/** Holds the workflow of the moment when a window opened. What the window makes
 * of it is saved on that version: when another device has saved a newer one
 * since, the person chooses, and nothing is written over. */
function AsOpened({
  workflow,
  children,
}: {
  workflow: StoredWorkflow;
  children: (opened: StoredWorkflow) => React.JSX.Element;
}): React.JSX.Element {
  const [opened] = useState(workflow);
  return children(opened);
}

/** Whether the access of this window includes an entry of the workflow menu. */
function allowedAction({ id }: MenuItem): boolean {
  if (
    mayEdit() ||
    ['history', 'touch', 'preflight', 'import-report', 'alongside'].includes(id)
  )
    return true;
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
  const imports = useImportReport(active?.id ?? null);
  const routineFile = useRoutineFile(active?.id ?? null);
  const selectWorkflow = useAppStore((s) => s.selectWorkflow);
  const saveActiveWorkflow = useAppStore((s) => s.saveActiveWorkflow);
  const workflowSaveStates = useAppStore((s) => s.workflowSaveStates);
  const retryWorkflowSave = useAppStore((s) => s.retryWorkflowSave);
  const resolveSaveConflict = useAppStore((s) => s.resolveSaveConflict);
  const deleteWorkflow = useAppStore((s) => s.deleteWorkflow);
  const activeSaveState = active === null ? undefined : workflowSaveStates[active.id];
  const refreshWorkflows = useAppStore((s) => s.refreshWorkflows);
  const setView = useAppStore((s) => s.setView);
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
  const overlayWaits = overlayRun?.status === 'paused';
  useEffect(() => {
    if (overlayRunId === null) return;
    const refresh = (): void => {
      refreshRunOverlay().then(
        () => {
          if (overlayEnded) stop();
        },
        (err: unknown) => {
          setRunMessage(errorMessage(err), 'error');
        },
      );
    };
    // Nothing moves in a run that waits for somebody.
    const stop = lookAgain(refresh, overlayWaits ? 5000 : 1500);
    // The last results of a run that ended can be newer than the last look.
    if (overlayEnded) refresh();
    return stop;
  }, [overlayRunId, overlayEnded, overlayWaits, refreshRunOverlay, setRunMessage]);
  const [starting, setStarting] = useState(false);
  const [startMode, setStartMode] = useState<StartMode | null>(() => {
    const asked = useAppStore.getState().pendingIntent?.kind;
    if (active === null) return null;
    return asked === 'run' ? 'live' : asked === 'rehearse' ? 'rehearse' : null;
  });
  const [limitsOpen, setLimitsOpen] = useState(false);
  const [touchOpen, setTouchOpen] = useState(false);
  const [otherAisOpen, setOtherAisOpen] = useState(false);
  const [sharing, setSharing] = useState(false);
  /** A file from somebody else, and the workflow that was made of it. */
  const [routine, setRoutine] = useState<{
    file: string;
    workflowId: string | null;
  } | null>(null);
  const [preflightOpen, setPreflightOpen] = useState(false);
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
  const [historyOpen, setHistoryOpen] = useState(false);
  const [examplesOpen, setExamplesOpen] = useState(intent?.kind === 'examples');
  const [whatIfOpen, setWhatIfOpen] = useState(intent?.kind === 'whatIf');
  const [lessAiStep, setLessAiStep] = useState(
    intent?.kind === 'lessAi' ? intent.stepId : null,
  );
  const [panel, setPanel] = useState<WorkflowPanel>(
    intent?.kind === 'examples' ? 'details' : 'steps',
  );
  /** The workflow to repair, when this view opens for that. */
  const [toRepair] = useState(() =>
    intent?.kind === 'repair'
      ? workflows.find((w) => w.id === intent.workflowId)?.definition
      : undefined,
  );
  /** The request that was typed before another page was opened. */
  const [kept] = useState(() =>
    intent?.kind === 'repair'
      ? useAppStore.getState().typedRequests[requestKey(intent.workflowId, intent.runId)]
      : keptRequest(intent?.kind === 'generate' ? intent.goal : ''),
  );
  const [goal, setGoal] = useState(
    intent?.kind === 'generate' && intent.goal !== '' ? intent.goal : (kept?.goal ?? ''),
  );
  // The words say when it starts until the person chooses.
  const [startPick, setStartPick] = useState<BuildStart | null>(kept?.start ?? null);
  const start = useMemo(() => startPick ?? startInText(goal), [startPick, goal]);
  // A new goal always starts without local project data. Only editing the
  // same request retains its folder, branch and input values.
  const [genRepoDir, setGenRepoDir] = useState(
    toRepair === undefined ? (kept?.dir ?? '') : assistanceRepoDir(toRepair),
  );
  const branchRequest = useRef(0);
  const [genBranch, setGenBranch] = useState(
    toRepair === undefined ? (kept?.branch ?? '') : (toRepair.defaults?.branch ?? ''),
  );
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
  // What a failed step printed goes only to an AI that is held to reading. An
  // agent of another system only does steps.
  const drafters = useMemo(
    () =>
      profiles.filter(
        (one) =>
          !isElsewhere(one.connection) && (repairedRun === null || canOnlyRead(one)),
      ),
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
  /** Nothing to choose from: the window that connects an AI comes first. */
  const noAi = missingDrafter && drafters.length === 0 && installedAdapters.length === 0;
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
  const [goalInputs, setGoalInputs] = useState(kept?.inputs ?? '');
  const [showGoalInputs, setShowGoalInputs] = useState(goalInputs !== '');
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
  const resetRequest = (
    nextGoal = '',
    dir = '',
    branch = '',
    start: BuildStart | null = null,
  ): void => {
    cancelBranchLookup();
    setStartPick(start);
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
  /** Where a new workflow was asked for, when that was on another page. */
  const askedFrom = useRef(intent?.kind === 'generate' ? intent : null);
  const typedRequest = useRef({ key: '', request: NO_REQUEST });
  useEffect(() => {
    typedRequest.current = {
      key: requestKey(assistanceBase?.id, repairedRun),
      request: {
        goal,
        dir: genRepoDir,
        branch: genBranch,
        inputs: goalInputs,
        start: startPick,
      },
    };
  });
  const keepRequest = useCallback((request?: TypedRequest): void => {
    const now = typedRequest.current;
    useAppStore.setState(({ typedRequests }) => ({
      typedRequests: { ...typedRequests, [now.key]: request ?? now.request },
    }));
  }, []);
  // Settings, where the AI is repaired, is another page.
  useEffect(() => () => keepRequest(), [keepRequest]);
  /** Back to what is typed for a new workflow, after a change of another one. */
  const openNewRequest = (): void => {
    const typed = useAppStore.getState().typedRequests[requestKey()] ?? NO_REQUEST;
    resetRequest(typed.goal, typed.dir, typed.branch, typed.start);
    setGoalInputs(typed.inputs);
    setShowGoalInputs(typed.inputs !== '');
  };
  /** Nothing was built: back to the page before, with what the person typed. */
  const goBack = (): void => {
    const asked = askedFrom.current;
    askedFrom.current = null;
    if (asked?.from === undefined) return;
    const app = useAppStore.getState();
    const { homeNote } = asked;
    if (homeNote !== undefined) {
      const text = goal.endsWith(homeNote)
        ? goal.slice(0, goal.length - homeNote.length)
        : goal;
      if (text.trim() !== app.homeTask.trim()) app.setHomeTask(text);
    }
    setView(asked.from.view);
    if (asked.from.view === 'templates') app.setTemplateQuery(asked.from.templateQuery);
    // The window gives the focus back to a button that is gone by now.
    if (homeNote !== undefined)
      requestAnimationFrame(() => document.getElementById('home-goal')?.focus());
  };
  const closeGenerator = (): void => {
    if (generating || acceptingPreview) return;
    keepRequest();
    goBack();
    if (assistanceBase) openNewRequest();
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
  // The connection of each app in the draft, by the id of the app.
  const [accounts, setAccounts] = useState(new Map<string, string>());
  // Only for a draft: a browser that cannot make one may not read them.
  const { connections, reload: reloadConnections } = useAppConnections(showGenerator);
  const resetChoice = (nodeId: string): void =>
    setPicks((before) => new Map([...before].filter(([id]) => id !== nodeId)));
  const reviewed = useMemo(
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
  const preview = useMemo(
    () =>
      reviewed === null
        ? null
        : {
            ...reviewed,
            workflow: withConnections(
              reviewed.workflow,
              assistanceBase,
              connections ?? [],
              accounts,
            ),
          },
    [reviewed, assistanceBase, connections, accounts],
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
    () =>
      generationRequest(
        goal,
        declaredInputs,
        assistanceBase ? assistanceMode : null,
        null,
        startForDraft(start),
      ),
    [goal, declaredInputs, assistanceBase, assistanceMode, start],
  );
  const requestLength = useMemo(() => Array.from(request).length, [request]);

  const createWorkflow = (): void => {
    const wf = createEmptyWorkflow(shown(`Untitled ${String(workflows.length + 1)}`));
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
    if (fresh.length > 0) setRunMessage(startsAloneText(fresh), 'info');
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
    const dir = commitPrDir.trim();
    if (dir === '') {
      setCommitPrError('Choose the folder of the repository first.');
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
    setJsonText('');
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
      title: 'Leave without saving?',
      message: 'The workflow stays as it was saved.',
      confirmLabel: 'Leave',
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
            title: `Save with ${String(blocking.length)} ${blocking.length === 1 ? 'problem' : 'problems'}?`,
            message: `${blocking[0] === undefined ? '' : `${issueLine(parsed, blocking[0])} `}You can save it, but it cannot run until this is fixed.`,
            confirmLabel: 'Save anyway',
          });
          if (!ok) return;
        }
        const stored = await saveActiveWorkflow(parsed, jsonRevision, 'json');
        if (!stored)
          throw new Error(
            'This workflow cannot be changed any more. Close this and choose another one.',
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
            ? `Saved '${stored.name}'. It can run.${made}`
            : `Saved '${stored.name}', with ${String(issues.length)} ${issues.length === 1 ? 'note' : 'notes'} about it.${made}`,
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
    from?: FromN8nFile,
  ): Promise<void> => {
    const stored = await getBackend().saveWorkflow(wf);
    tellLeftOut(wf, stored);
    if (from !== undefined) {
      const { report, pinned } = from;
      const problems: string[] = [];
      const keep = (work: Promise<unknown>): Promise<void> =>
        work.then(
          () => undefined,
          (err: unknown) => void problems.push(errorMessage(err)),
        );
      // The workflow is saved. The person sees the report in any case.
      await keep(getBackend().saveImportReport(stored.id, report));
      if (pinned !== undefined)
        await keep(getBackend().saveExample(asExample(pinned, stored.id)));
      await showImported({
        stored,
        // The report opens and says it.
        intro: '',
        notes: [...problems, ...notes],
      });
      showReport({ workflowId: stored.id, report });
      return;
    }
    const count = stepCount(wf);
    const intro =
      count === 1
        ? `Imported '${stored.name}' with 1 step.`
        : `Imported '${stored.name}' with ${String(count)} steps.`;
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
        ? `${String(errors)} ${errors === 1 ? 'thing' : 'things'} to fix before it can run. Choose a step to see more.`
        : '',
    ].filter((part) => part !== '');
    setRunMessage(
      parts.length === 0 ? null : parts.join(' '),
      errors > 0 || notes.length > 0 ? 'warn' : 'info',
    );
  };

  const openShare = (): void => {
    void (async () => {
      // The file is made of what is saved, so save the last edits first.
      const status = activeSaveState?.status;
      if (status === 'saving' || status === 'error') await saveActiveWorkflow();
      setTransferOpen(false);
      setSharing(true);
    })().catch((err: unknown) => {
      setTransferOpen(false);
      setRunMessage(errorMessage(err), 'error');
    });
  };
  const addRoutine = async (file: string): Promise<void> => {
    const stored = await getBackend().addRoutine(file);
    await showImported({ stored, intro: `Added '${stored.name}'.`, notes: [] });
    setRoutine({ file, workflowId: stored.id });
  };
  const repeatRoutine = (by: 'schedule' | 'watcher'): void => {
    const added = workflows.find(({ id }) => id === routine?.workflowId);
    if (added === undefined) return;
    setRoutine(null);
    const store = useAppStore.getState();
    store.setPendingAutomation(
      by === 'schedule'
        ? { kind: 'schedule', schedule: emptySchedule(added) }
        : { kind: 'watcher', workflowId: added.id },
    );
    store.setView('automations');
  };

  const updateActiveWorkflowAfterCreate = (wf: StoredWorkflow['definition']): void => {
    void getBackend()
      .saveWorkflow(wf)
      .then((stored) => {
        tellLeftOut(wf, stored);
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
    keepRequest();
    askedFrom.current = null;
    setAssistanceBase(structuredClone(workflow));
    setAssistanceMode(failedRun === null ? 'optimize' : 'repair');
    setRepairedRun(failedRun);
    const typed =
      useAppStore.getState().typedRequests[requestKey(workflow.id, failedRun)];
    resetRequest(
      typed?.goal,
      assistanceRepoDir(workflow),
      workflow.defaults?.branch ?? '',
    );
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
    if (intent?.kind === 'lessAi') selectNode(intent.stepId);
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
    } else if (next.kind === 'rehearse') {
      openStartForm('rehearse');
    } else if (next.kind === 'examples') {
      selectNode(null);
      setHistoryOpen(false);
      setExamplesOpen(true);
      setPanel('details');
    } else if (next.kind === 'repair') {
      repairAfter(next.workflowId, next.runId);
    } else if (next.kind === 'whatIf') {
      setWhatIfOpen(true);
    } else if (next.kind === 'lessAi') {
      selectNode(next.stepId);
      setLessAiStep(next.stepId);
    } else {
      setAssistanceBase(null);
      setRepairedRun(null);
      setPreview(null);
      askedFrom.current = next;
      const same = keptRequest(next.goal);
      resetRequest(same?.goal ?? next.goal, same?.dir, same?.branch, same?.start);
      setGoalInputs(same?.inputs ?? '');
      setShowGoalInputs(same !== undefined && same.inputs !== '');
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
      // Only what the person saw starts, and not what came in while it was checked.
      if (changedElsewhere(active, version)) throw new Error(CHANGED_MEANWHILE);
      if (!active.definition.inputs?.length && startMode === null) {
        const blocking = (await getBackend().validateWorkflow(active.definition)).filter(
          (issue) => issue.severity === 'error',
        );
        const [first] = blocking;
        if (first !== undefined) {
          // One thing at a time: the step opens, and the canvas lists the rest.
          const here = useAppStore.getState().activeWorkflowId === active.id;
          if (first.nodeId !== undefined && here) {
            selectNode(first.nodeId);
            if (compact) showPanel('details');
          }
          const left = blocking.length - 1;
          throw new Error(
            `${issueLine(active.definition, first)}${left > 0 ? ` After that, ${String(left)} more ${left === 1 ? 'thing' : 'things'} to finish.` : ''}`,
          );
        }
      }
      const { runId } = await getBackend().runWorkflow(
        active.id,
        inputs,
        options,
        version?.updatedAt,
      );
      await showStarted(runId);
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
        message: `Deleting removes this workflow and its run history.${
          automations === 0
            ? ''
            : automations === 1
              ? ' The automation that starts it goes too.'
              : ` The ${String(automations)} automations that start it go too.`
        }${usedBy(id, workflows)} Cancel running or paused runs first.${folders}`,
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
      startForDraft(start),
    );
  }, [
    preview,
    lastGenError,
    repairHint,
    goal,
    declaredInputs,
    assistanceBase,
    assistanceMode,
    start,
  ]);
  const repairLength = useMemo(
    () => (repairRequest ? Array.from(repairRequest).length : 0),
    [repairRequest],
  );
  const startRepair = (): void => {
    if (generating || acceptingPreview || repairLimitReached) return;
    if (!repairRequest) {
      setGenError('Say first what should be different.');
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
      setGenError('Install the program of this AI, or choose another AI.');
      return;
    }
    if (goal.trim() === '' && assistanceBase === null) {
      setGenError('Describe the goal first.');
      return;
    }
    if (!assistanceBase && inputProblems.length) {
      setShowGoalInputs(true);
      setGenError(`Look at what the workflow asks. ${inputProblems[0] ?? ''}`);
      return;
    }
    const fullGoal = repair && repairRequest ? repairRequest : request;
    const count = repair ? repairLength : requestLength;
    if (count > MAX_GOAL_CHARS) {
      setGenError(
        `This is too long. Make it ${String(count - MAX_GOAL_CHARS)} characters shorter and try again.`,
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
            `Added '${saved.name}', which drafts your workflows. You can change it under Settings, AI agents.`,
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
              'Go back to the workflow that this is about, then try again.',
            );
          const saved = await saveActiveWorkflow(current.definition);
          if (!saved) throw new Error('This workflow cannot be changed any more.');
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
          savedBase !== null && assistanceMode === 'arrange'
            ? []
            : likelyActions(`${goal}\n${repair ? repairHint : ''}`, connections ?? []),
        );
        if (attempt.cancelled()) return;
        success = true;
        setPicks(new Map());
        setAccounts(new Map());
        void reloadConnections();
        setDraftedBy(useAppStore.getState().profiles.find((p) => p.id === profileId));
        setPreview({ ...result, mcpSources: result.mcpSources ?? servers });
      } catch (err) {
        if (attempt.cancelled()) return;
        const mapped = explainGenerationError(errorMessage(err));
        setLastGenError(mapped);
        setGenError(
          proposal === null
            ? mapped
            : `The new try did not work, so you still have the draft from before. ${mapped}`,
        );
      } finally {
        // A draft takes minutes: it stays until a new one is there.
        if (attempt.cancelled() || (!success && proposal !== null)) {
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
    await showStarted(started);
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
      setGenError(`This draft cannot be used yet: ${hard[0] ?? 'something is missing.'}`);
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
            throw new Error(
              'Go back to the workflow that this is about, then try again.',
            );
          applyAssistancePreview(assistanceBase, current.definition, preview.workflow);
          const persisted = await backend.getWorkflow(assistanceBase.id);
          if (persisted === null) throw new Error('That workflow is not there any more.');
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
            throw new Error(
              'Go back to the workflow that this is about, then try again.',
            );
          workflow = applyAssistancePreview(assistanceBase, current.definition, workflow);
        }
        for (const role of missingRoles) {
          const adapter = draftedBy?.adapter;
          if (adapter === undefined || !isCliAdapter(adapter))
            throw new Error('Choose an AI for each kind of work first.');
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
              `The AI changed for ${changed.map(({ step }) => `“${step}”`).join(', ')}. Review your choices again.`,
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
                `A selected app changed for “${stepName(node.id, node)}”. Check it again or set it up later.`,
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
          if (persisted === null) throw new Error('That workflow is not there any more.');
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
              'Go back to the workflow that this is about, then try again.',
            );
          workflow = applyAssistancePreview(assistanceBase, current.definition, workflow);
        }
        const stored =
          assistanceBase === null
            ? await backend.saveWorkflow(workflow)
            : await saveActiveWorkflow(workflow, undefined, 'refine');
        if (!stored) throw new Error('This workflow cannot be changed any more.');
        committed = true;
        if (assistanceBase === null) {
          tellLeftOut(workflow, stored);
          useAppStore.getState().setStartWish(stored.id, start);
          setStartPick(null);
        }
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
        if (fresh.length > 0)
          notes.push(
            fresh.length === 1
              ? `${fresh.join('')} starts without an earlier conversation`
              : `${fresh.join(', ')} start without an earlier conversation`,
          );
        if (created.length > 0) {
          notes.push(`added ${created.map((profile) => profile.name).join(', ')}`);
        }
        if (bound.length > 0) notes.push('connected the selected apps');
        setPreview(null);
        keepRequest(NO_REQUEST);
        if (askedFrom.current?.homeNote !== undefined) {
          currentState.setHomeTask('', null);
          useAppStore.setState({ homeFiles: [] });
        }
        askedFrom.current = null;
        openNewRequest();
        // Back to the canvas: the new workflow is selected and ready to edit.
        setShowGenerator(false);
        setAssistanceBase(null);
        setRepairedRun(null);
        setRunMessage(
          notes.length > 0
            ? `'${stored.name}' is ready (${notes.join('; ')}).`
            : `'${stored.name}' is ready. Look at it, then choose Run.`,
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
            message += ' Settings, AI agents, may now have an AI that you do not need.';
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
  const [templateSaving, setTemplateSaving] = useState(false);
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
            .map((i) => issueLine(definition, i)),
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
    if (active === null || templateSaving) return;
    if (templateName.trim() === '') {
      setRunMessage('Give the template a name first.');
      return;
    }
    const name = templateName.trim();
    const category = templateCategory.trim() === '' ? 'general' : templateCategory.trim();
    setTemplateSaving(true);
    void saveActiveWorkflow(active.definition)
      .then((stored) => {
        if (!stored) throw new Error('This workflow cannot be changed any more.');
        return getBackend().saveWorkflowAsTemplate(stored.id, name, category);
      })
      .then(() => {
        setTemplateModal(false);
        const setup = templateSetup?.setup.length ?? 0;
        const blocking = templateSetup?.blocking.length ?? 0;
        const next =
          blocking === 1
            ? ' It can be used once 1 problem is fixed.'
            : blocking > 1
              ? ` It can be used once ${String(blocking)} problems are fixed.`
              : setup === 1
                ? ' Who uses it is first asked for 1 thing to set up.'
                : setup > 1
                  ? ` Who uses it is first asked for ${String(setup)} things to set up.`
                  : '';
        setRunMessage(
          `Saved the template '${name}'. It is under Templates, Mine.${next}`,
          blocking > 0 ? 'warn' : 'info',
        );
        void refreshLibrary();
      })
      .catch((err: unknown) => {
        setRunMessage(errorMessage(err), 'error');
      })
      .finally(() => setTemplateSaving(false));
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
      dismissLabel="Close this message"
    >
      <span>{genError}</span>
    </Notice>
  );

  const repairHintField = (
    <div className="field" style={{ marginBottom: 0, flex: 1, minWidth: 220 }}>
      <label className="field-label" htmlFor="gen-repair-hint">
        What should be different? (goes to the AI with the problems)
      </label>
      <input
        id="gen-repair-hint"
        className="input generator-profile"
        placeholder="For example: let an AI do it, without a command"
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
          ? `${String(repairLength - MAX_GOAL_CHARS)} characters too long. ${preview ? 'Go back and shorten' : 'Shorten'} what you wrote${repairHint.trim() ? ', or the words above' : ''}.`
          : `${String(repairLength)} of ${String(MAX_GOAL_CHARS)} characters`}
      </small>
    </div>
  );
  /** For who has a program already or wants to install it by hand. */
  const installHelp = (
    <details className="gen-context">
      <summary>
        Install{' '}
        {drafterPreset?.name ??
          (drafterAdapter === undefined ? 'it' : ADAPTER_LABELS[drafterAdapter])}{' '}
        yourself
      </summary>
      {install &&
        (installIsCommand(install) ? (
          <>
            <p>Read the command before you run it in a terminal.</p>
            <div className="wizard-command">
              <code>{install}</code>
              <CopyButton className="btn btn-ghost btn-inline" text={install} />
            </div>
          </>
        ) : (
          <p>{install}</p>
        ))}
      {signIn && <p>{shown(signIn).replaceAll('`', '')}</p>}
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
    </details>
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
        ? 'No more tries'
        : repairRound > 0
          ? `Ask the AI to fix it (try ${String(repairRound + 1)} of ${String(MAX_REPAIR_ROUNDS)})`
          : 'Ask the AI to fix it'}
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
  const simple = useSimple();
  const [picking, setPicking] = useState(false);
  const workflowKey = overlayRunId ?? active?.id;
  const { warning, dismiss: settleWarning } = useQuietTest(active);
  const { report: importReport, open: reportOpen, show: showReport } = imports;
  /** An earlier version on the canvas, and the current one it was opened over. */
  const [version, setVersion] = useState<{
    content: WorkflowVersionContent;
    base: StoredWorkflow;
  } | null>(null);
  const [panelKey, setPanelKey] = useState(workflowKey);
  if (panelKey !== workflowKey) {
    setPanelKey(workflowKey);
    setPanel('steps');
    setHistoryOpen(false);
    setExamplesOpen(false);
    setVersion(null);
  }
  // Selecting a step to edit it brings its settings back.
  if (examplesOpen && (selectedNodeId !== null || selectedEdgeId !== null))
    setExamplesOpen(false);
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
      setPanel('steps');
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
  const look = useWorkflowLook();
  const canvasProps = compact
    ? { compact: { panel, show: showPanel } }
    : { wide: { look, show: setWorkflowLook } };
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
        <p className="field-hint">No workflows here yet. Make one to begin.</p>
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
              setPanel('steps');
            }}
          >
            <div className="wf-card-name" dir="auto" title={w.name}>
              {w.name}
            </div>
            {highlight && highlight.activeCount > 0 && (
              <span className={'wf-activity status-' + highlight.run.status}>
                <span
                  className={'home-dot status-' + highlight.run.status}
                  aria-hidden="true"
                />
                {statusWords(highlight.run.status)}
                {highlight.activeCount > 1 && ` +${String(highlight.activeCount - 1)}`}
              </span>
            )}
            <div className="wf-card-meta">{stepsText(w.definition.nodes)}</div>
          </button>
        );
      })}
    </div>
  );
  const generate = (): void => {
    askedFrom.current = null;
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
    setExamplesOpen(false);
    setHistoryOpen(true);
    if (compact) showPanel('details');
  };
  const observation = useAppStore((s) =>
    s.observations.find((one) => one.observation.workflowId === active?.id),
  );
  const openAlongside = (): void => {
    if (active === null) return;
    useAppStore
      .getState()
      .setAlongside(
        observation === undefined
          ? { kind: 'begin', workflowId: active.id }
          : { kind: 'see', id: observation.observation.id },
      );
  };
  const openExamples = (): void => {
    selectNode(null);
    setHistoryOpen(false);
    setExamplesOpen(true);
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
  const newActions: MenuItem[] = [
    {
      id: 'from-template',
      label: 'Begin with a template',
      icon: 'templates',
      onSelect: () => useAppStore.getState().setView('templates'),
    },
    {
      id: 'teach',
      label: 'Teach by example',
      icon: 'wand',
      title: 'Show two answers, and Orchevia finds the rule. It needs no AI.',
      onSelect: () => useAppStore.getState().setTeachOpen(true),
    },
    {
      id: 'new',
      label: 'Empty, I add the steps',
      icon: 'plus',
      onSelect: createWorkflow,
    },
  ];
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
          title: 'Real data and real AI, but messages and changes are held back',
          disabled: active === null || starting,
          onSelect: () => openStartForm('rehearse'),
        },
        { id: 'new', label: 'New workflow', icon: 'plus', onSelect: createWorkflow },
        {
          id: 'teach',
          label: 'Teach by example',
          icon: 'wand',
          title: 'Show two answers, and Orchevia finds the rule. It needs no AI.',
          onSelect: () => useAppStore.getState().setTeachOpen(true),
        },
        { id: 'generate', label: 'Build with AI', icon: 'sparkle', onSelect: generate },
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
        {!compact && <HelpMark />}
        {compact && (
          <button
            className="workflow-choice"
            aria-haspopup="dialog"
            aria-label={'Choose workflow · ' + (current?.name ?? 'Workflows')}
            onClick={() => setPicking(true)}
          >
            <span>
              <strong dir="auto">{current?.name ?? 'Choose workflow'}</strong>
              <small>
                {current ? (
                  <>
                    {stepCount(current)} {stepCount(current) === 1 ? 'step' : 'steps'}
                  </>
                ) : (
                  'Workflows'
                )}
              </small>
            </span>
          </button>
        )}
        <span className="topbar-sub">
          Nothing runs until you choose Run, or a start that you set up.
        </span>
        <fieldset
          className="topbar-actions"
          style={{
            border: 0,
            margin: 0,
            marginInlineStart: 'auto',
            padding: 0,
            minWidth: 0,
          }}
          disabled={overlayRunId !== null || version !== null}
        >
          {warning !== null && !examplesOpen && (
            <button
              className="btn examples-warning"
              title="See what your last change does to your examples"
              onClick={openExamples}
            >
              <Icon name="alert" />
              {madeWorse(warning).length === 1
                ? '1 example comes out differently'
                : `${String(madeWorse(warning).length)} examples come out differently`}
            </button>
          )}
          <div className="btn-group" role="group" aria-label="Create">
            {!compact &&
              mayEdit() &&
              (simple ? (
                <MenuButton label="New workflow" className="btn" items={newActions}>
                  + New
                </MenuButton>
              ) : (
                <button className="btn" onClick={createWorkflow}>
                  + New
                </button>
              ))}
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
            {mayEdit() && (
              <button
                className={compact ? 'btn btn-icon btn-build' : 'btn btn-build'}
                aria-label={compact ? 'Build with AI' : undefined}
                title="Describe your work, and your AI builds the workflow"
                onClick={generate}
              >
                {compact ? <Icon name="sparkle" /> : '✦ Build with AI'}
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
                data-help="workflow-refine"
                disabled={active === null}
                title="Say what should change, and your AI suggests it"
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
                  data-help="workflow-rehearse"
                  disabled={active === null || starting}
                  title="Real data and real AI, but messages and changes are held back"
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
                id: 'preflight',
                label: 'Check before running',
                icon: 'checkCircle',
                title: 'Look for what would stop it, without starting it',
                disabled: active === null,
                onSelect: () => setPreflightOpen(true),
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
                id: 'examples',
                label: 'Examples and tests',
                icon: 'flask',
                title: 'Try changes on past work before they count',
                disabled: active === null,
                onSelect: openExamples,
              },
              {
                id: 'what-if',
                rare: true,
                label: 'What if',
                icon: 'gauge',
                title: 'See where work waits, and what a change would do',
                disabled: active === null,
                onSelect: () => setWhatIfOpen(true),
              },
              // Whoever may only look sees a comparison, and begins none.
              ...(observation === undefined && !mayEdit()
                ? []
                : [
                    {
                      id: 'alongside',
                      label: 'Work alongside me',
                      icon: 'eye' as const,
                      title: 'Compare what it would do with what you do yourself',
                      disabled: active === null,
                      onSelect: openAlongside,
                    },
                  ]),
              ...(importReport === null
                ? []
                : [
                    {
                      id: 'import-report',
                      label: 'Report of the import',
                      icon: 'transfer' as const,
                      title: 'What came from n8n, and what is left to do',
                      onSelect: () => imports.setOpen(true),
                    },
                  ]),
              ...(routineFile === null || active === null
                ? []
                : [
                    {
                      id: 'routine-file',
                      label: 'What its file says',
                      icon: 'transfer' as const,
                      title: 'Its examples, what it needs, and what is left to do',
                      onSelect: () =>
                        setRoutine({ file: routineFile, workflowId: active.id }),
                    },
                  ]),
              {
                id: 'other-ais',
                rare: true,
                label: 'Let other AIs use it',
                icon: 'agents',
                title: 'Claude Desktop, Codex, Cursor and others can start it then',
                disabled: active === null,
                onSelect: () => setOtherAisOpen(true),
              },
              {
                id: 'share-routine',
                label: 'Share with examples',
                icon: 'users',
                title: 'One file that shows somebody else what it does and that it works',
                disabled: active === null,
                onSelect: openShare,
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
                title: 'Take it to another computer or to n8n, or bring one from there',
                onSelect: () => {
                  setTransferOpen(true);
                },
              },
              // Files of this computer are not for a paired browser.
              ...(pairedBrowser()
                ? []
                : projectActions.map((item) => ({ ...item, rare: true }))),
              {
                id: 'json',
                rare: true,
                label: 'Edit as JSON',
                icon: 'code',
                title: 'See and change the workflow as text, for developers',
                disabled: active === null,
                onSelect: openJsonEditor,
              },
              {
                id: 'limits',
                label: 'Usage limits',
                icon: 'gauge',
                title: 'How much one run may use',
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
          onShare={openShare}
          onRoutine={(file) => {
            setTransferOpen(false);
            setRoutine({ file, workflowId: null });
          }}
        />
      )}
      {sharing && active !== null && (
        <ShareRoutine
          key={`share-${active.id}`}
          workflow={active}
          onClose={() => setSharing(false)}
          onOpenExamples={() => {
            setSharing(false);
            openExamples();
          }}
        />
      )}
      {routine !== null && (
        <OpenRoutine
          file={routine.file}
          added={workflows.find(({ id }) => id === routine.workflowId) ?? null}
          onAdd={() => addRoutine(routine.file)}
          onChange={(workflow) => saveActiveWorkflow(workflow)}
          onRun={() => {
            setRoutine(null);
            openStartForm('live');
          }}
          onRepeat={repeatRoutine}
          onShowNode={(nodeId) => {
            setRoutine(null);
            selectNode(nodeId);
            if (compact) showPanel('details');
          }}
          onClose={() => setRoutine(null)}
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
      {preflightOpen && active !== null && (
        <PreflightDialog
          workflow={active.definition}
          by={{ kind: 'person', inputs: inputValues }}
          onClose={() => setPreflightOpen(false)}
          onShowNode={(nodeId) => {
            selectNode(nodeId);
            if (compact) showPanel('details');
          }}
        />
      )}
      {reportOpen && importReport !== null && active !== null && (
        <ImportReportDialog
          key={`import-${active.id}`}
          workflow={active}
          report={importReport}
          onChange={(report) => showReport({ workflowId: active.id, report })}
          onShow={(nodeId) => {
            imports.setOpen(false);
            selectNode(nodeId);
            if (compact) showPanel('details');
          }}
          onClose={() => imports.setOpen(false)}
        />
      )}
      {otherAisOpen && active !== null && (
        <OtherAiDialog workflow={active} onClose={() => setOtherAisOpen(false)} />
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
      {active !== null && overlayRunId === null && version === null && (
        <StartOffer workflow={active} />
      )}
      {overlayRunId !== null && (
        <div style={{ padding: '12px 20px 0' }}>
          <Notice inline>
            {overlayRun?.execution?.options.dryRun
              ? 'Dry run: you wrote the results, and nothing ran. '
              : ''}
            {overlayResults.length === 1
              ? `You see run ${overlayRunId} (1 result).`
              : `You see run ${overlayRunId} (${String(overlayResults.length)} results).`}{' '}
            <button
              className="btn btn-ghost"
              onClick={() => {
                void showRunOverlay(null);
              }}
            >
              Edit the workflow
            </button>
          </Notice>
        </div>
      )}
      {version !== null && (
        <div style={{ padding: '12px 20px 0' }}>
          <Notice inline>
            Only to look at:{' '}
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
              ? 'Build with AI'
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
            aria-label="Build with AI"
          >
            <h2 className="modal-title" title={assistanceBase?.name}>
              {assistanceBase === null
                ? 'Build with AI'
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
                    The AI gets the saved workflow, what Orchevia knows about the project
                    and the last run. You see its suggestion first.
                  </span>
                </div>
              )}
              <div className="generator-goal-head">
                <label className="generator-label" htmlFor="gen-goal">
                  {assistanceBase === null
                    ? 'Describe your work in your own words'
                    : repairing
                      ? 'What do you know about it? (optional)'
                      : 'What should change? (optional)'}
                </label>
                {/* Only near the end: few people ever write so much. */}
                {requestLength > MAX_GOAL_CHARS * 0.8 && (
                  <span
                    className="field-hint"
                    aria-live="polite"
                    title="The start and what the workflow asks count too."
                  >
                    {requestLength > MAX_GOAL_CHARS && 'Too long · '}
                    {String(requestLength)} / {String(MAX_GOAL_CHARS)}
                  </span>
                )}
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
              {assistanceBase === null && (
                <>
                  <StartField
                    start={start}
                    disabled={generating || acceptingPreview}
                    onStart={setStartPick}
                  />
                  <BuildHelp
                    goal={goal}
                    disabled={generating || acceptingPreview}
                    onGoal={(next) => {
                      setGoal(next);
                      requestInput.current?.focus();
                    }}
                  />
                </>
              )}
              {assistanceBase === null && preview === null && !generating && (
                <SimilarStarts
                  goal={goal}
                  onOpenWorkflow={(id) => {
                    askedFrom.current = null;
                    closeGenerator();
                    selectWorkflow(id);
                  }}
                />
              )}
              {!noAi && (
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
                      <optgroup label="Your AIs">
                        {profilesForRole(drafters, drafterRole).map((profile) => (
                          <option
                            key={profile.id}
                            value={drafterValue({ kind: 'profile', id: profile.id })}
                          >
                            {profileOptionLabel(profile)}
                            {profileInstalled(profile, tools) === false
                              ? ' (not on this computer)'
                              : ''}
                          </option>
                        ))}
                      </optgroup>
                    )}
                    {drafterOptions(drafters).some(
                      (o) => o.kind === 'new' && mayDraft(o),
                    ) && (
                      <optgroup label="Add an AI that is on this computer">
                        {drafterOptions(drafters)
                          .filter(mayDraft)
                          .map((o) =>
                            o.kind === 'new' ? (
                              <option key={o.adapter} value={drafterValue(o)}>
                                {ADAPTER_LABELS[o.adapter]}
                                {installedAdapters.includes(o.adapter)
                                  ? ''
                                  : ' (not on this computer)'}
                              </option>
                            ) : null,
                          )}
                      </optgroup>
                    )}
                  </select>
                </div>
              )}
              {waitingForTools ? (
                <p className="field-hint" role="status">
                  Checking which AI tools are installed…
                </p>
              ) : missingDrafter ? (
                noAi ? (
                  installHelp
                ) : (
                  <Notice inline variant="warn">
                    <p>
                      <strong>The program of this AI is not on this computer.</strong>{' '}
                      Choose another one above, or connect an AI.
                    </p>
                    {installHelp}
                  </Notice>
                )
              ) : (
                <p className="field-hint generator-note">
                  {drafter.kind === 'new'
                    ? `Orchevia adds ${roleProfileLabel(drafter.adapter, drafterRole, tools)}, and you see the draft first.`
                    : `${drafterProfile?.name ?? 'This AI'} drafts it, and you see the draft first.`}{' '}
                  {draftSources(servers, workflows)}
                </p>
              )}
              <p className="field-hint generator-note">
                You can name an AI, or say what the work is, for whom and in which
                language. The one that drafts sees the names of your AIs, their models,
                their kind of work and your notes on what they are good at.
              </p>
              <Fold
                className="gen-context"
                open={assistanceBase === null && (genRepoDir !== '' || showGoalInputs)}
              >
                <summary>More options: a folder, a branch, what it asks</summary>
                <fieldset
                  disabled={assistanceBase !== null || generating || acceptingPreview}
                  style={{ border: 0, padding: 0, margin: 0 }}
                >
                  <DirPicker
                    id="gen-repo-dir"
                    label="Folder of the project"
                    value={genRepoDir}
                    onChange={(dir) => {
                      cancelBranchLookup();
                      if (dir.trim() !== genRepoDir.trim()) setGenBranch('');
                      setGenRepoDir(dir);
                    }}
                  />
                </fieldset>
                <details>
                  <summary className="field-hint">
                    What Orchevia knows about this project
                  </summary>
                  {memoryLoading || memoryDirectory !== genRepoDir.trim() ? (
                    <p className="field-hint">Reading what Orchevia knows about it…</p>
                  ) : memoryError ? (
                    <Notice variant="warn" eventId={memoryErrorEvent}>
                      {memoryError}
                    </Notice>
                  ) : (
                    <pre className="log-block" style={{ maxHeight: 220 }}>
                      {memoryContext?.text ||
                        shown('Nothing yet. What you write above always comes first.')}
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
                          title="Take the branch that the folder is on"
                          onClick={() => {
                            const dir = genRepoDir.trim();
                            if (dir === '') {
                              setGenRepoMsg('Choose the folder of the project first.');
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
                          {detectingGenBranch ? 'Looking…' : 'Take the current one'}
                        </button>
                      }
                    />
                  </fieldset>
                  <span className="field-hint">
                    The AI is told to look at this folder and change nothing. What it may
                    do is set for the AI above. Leave it empty for work without a folder,
                    such as a mail from your notes.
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
                      title="What the workflow should ask each time"
                    >
                      {showGoalInputs
                        ? 'Hide what it asks'
                        : declaredInputs.length > 0
                          ? `What it asks (${String(declaredInputs.length)})`
                          : 'What it asks (optional)'}
                    </button>
                    {showGoalInputs && (
                      <div className="field" style={{ marginTop: 8, maxWidth: 640 }}>
                        <label className="field-label" htmlFor="gen-inputs">
                          One per line: NAME, or NAME=usual answer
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
                          The AI reads these names and answers. Leave out what is private:
                          you fill it in when you run the workflow.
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
              </Fold>
              {preview === null && !generating && (
                <GenerationTimings history={progress.history} />
              )}
              {preview === null &&
                !generating &&
                progress.history.at(-1)?.outcome === 'Cancelled' && (
                  <p role="status">Stopped. What you wrote is still here.</p>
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
              {noAi && !waitingForTools && (
                <Notice inline>
                  An AI builds the steps, and none is connected yet. What you wrote stays
                  here.
                </Notice>
              )}
              {!generating && missingDrafter && !waitingForTools && (
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => {
                    // The one that is connected then drafts it.
                    setDrafterPick(null);
                    useAppStore.getState().setConnectAiOpen(true);
                  }}
                >
                  Connect an AI
                </button>
              )}
              {!generating && (!missingDrafter || waitingForTools) && (
                <button
                  className={`btn ${assistanceBase === null ? 'btn-build' : 'btn-primary'} btn-generate`}
                  disabled={acceptingPreview || checkingTools || waitingForTools}
                  onClick={() => generateFromGoal()}
                >
                  {assistanceBase === null
                    ? '✦ Build it'
                    : repairing
                      ? 'Suggest a repair'
                      : assistanceMode === 'arrange'
                        ? 'Show the new layout'
                        : 'Show the changes'}
                </button>
              )}
            </div>
          </div>
          {preview !== null && (
            <div className="generation-review">
              <Unsaved changed ask={askToDropDraft} />
              <h2
                className="modal-title generation-review-title"
                ref={reviewTitle}
                tabIndex={-1}
                title={preview.proposalName}
                dir="auto"
              >
                Draft: {preview.proposalName}
              </h2>
              <section
                className="modal-body generation-review-body"
                aria-label="About the draft"
                tabIndex={0}
              >
                {generationError}
                <div className="preview-overview">
                  <div className="preview-metrics">
                    <span>
                      {stepCount(preview.workflow) === 1
                        ? '1 step'
                        : `${String(stepCount(preview.workflow))} steps`}
                    </span>
                    <span>
                      {preview.riskyNodes.length === 1
                        ? '1 can change something'
                        : `${String(preview.riskyNodes.length)} can change something`}
                    </span>
                  </div>
                  <p className="preview-summary" dir="auto">
                    {summarizeGenerationExplanation(preview.explanation) ||
                      'Look at the steps and what is still missing before you use it.'}
                  </p>
                  {preview.explanation.length > 220 && (
                    <details className="preview-details">
                      <summary>Read all that the AI said</summary>
                      <p dir="auto">{preview.explanation}</p>
                    </details>
                  )}
                  <DraftAiShare draft={preview.workflow} />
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
                        Blocked ({preview.blocking.length}). Fix them, or ask the AI:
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
                      These apps gave no answer yet. Check one to see its tools: the app
                      starts for a moment, and none of its tools is used. Then choose it
                      on its step.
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
                {connections !== null && (
                  <DraftConnections
                    draft={preview.workflow}
                    base={assistanceBase}
                    connections={connections}
                    chosen={accounts}
                    busy={acceptingPreview}
                    reload={reloadConnections}
                    onChoose={(app, connection) =>
                      setAccounts((before) => new Map(before).set(app, connection))
                    }
                  />
                )}
                <DraftForAll draft={preview.workflow} />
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
                        <summary>The exact changes (JSON)</summary>
                        <pre className="log-block">
                          {JSON.stringify(refinementChanges.details, null, 2)}
                        </pre>
                      </details>
                    )}
                  </section>
                )}
                {assistanceBase !== null &&
                  !repairing &&
                  (refinementChanges?.details.length ?? 0) > 0 && (
                    <ProposalTest proposed={preview.workflow} current={assistanceBase} />
                  )}
                <details
                  className="preview-section"
                  open={
                    refinementChanges === null ||
                    preview.workflow.nodes.some(needsReview) ||
                    undefined
                  }
                >
                  <summary>Steps ({stepCount(preview.workflow)})</summary>
                  {picks.size > 0 && (
                    <p className="field-hint">
                      Your choices are for this draft. A new draft starts without them.
                    </p>
                  )}
                  <ol className="preview-steps">
                    {realSteps(preview.workflow).map((n) => {
                      const review = needsReview(n);
                      const detail =
                        review && n.type === 'agent'
                          ? ''
                          : readableText(
                              preview.workflow,
                              describeGeneratedStep(n, profiles),
                            );
                      return (
                        <li key={n.id}>
                          <div className="preview-step-heading">
                            <strong>{n.label ?? n.id}</strong>
                            <span className="preview-step-type">{stepMeta(n).label}</span>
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
                                  aria-label={`Undo the choice for ${n.label ?? n.id}`}
                                  onClick={() => resetChoice(n.id)}
                                >
                                  Undo the choice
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
                    <summary>What Orchevia corrected ({preview.repairs.length})</summary>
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
                    <summary>The exact draft (JSON)</summary>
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
                  Change what you wrote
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
                            ? 'Fix the problems above first, or ask the AI'
                            : autoCreatable > 0
                              ? 'Add the AIs that are missing and open the workflow'
                              : 'Open the workflow'
                      }
                      onClick={() => acceptPreview()}
                    >
                      {acceptingPreview
                        ? 'Applying…'
                        : hard.length === 0 && autoCreatable > 0
                          ? `Add ${autoCreatable === 1 ? 'one AI' : `${String(autoCreatable)} AIs`} and use it`
                          : assistanceBase === null
                            ? 'Use this draft'
                            : 'Make these changes'}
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
              Small workflows for software work, to look at and change. Nothing runs by
              itself. The Templates page has many more, for every kind of work.
            </p>
            {(
              [
                {
                  name: 'Plan → Implement → Review',
                  detail:
                    'Claude makes a plan, you say yes, Claude does it, Codex checks it.',
                  make: createDemoWorkflow,
                },
                {
                  name: 'Check and correct, up to twice',
                  detail:
                    'Claude and Codex check the work at the same time. What they find is corrected and checked again.',
                  make: createLoopDemoWorkflow,
                },
                {
                  name: 'Check a pull request',
                  detail:
                    'Reads a pull request, lets two AIs check it, and drafts a comment when there is something to say.',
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
                  <strong>{shown(sample.name)}</strong>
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
                <strong>Commit and open a pull request</strong>
                <button className="btn btn-primary" onClick={createCommitPrDemoWorkflow}>
                  Create
                </button>
              </div>
              <p className="field-hint" style={{ marginBottom: 8 }}>
                Asks for a message and a title, then commits and opens a draft pull
                request.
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
                label="Folder of the project"
                value={commitPrDir}
                onChange={setCommitPrDir}
              />
              <BranchPicker
                id="samples-commitpr-branch"
                label="The branch you are on"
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
              { value: 'steps', label: 'Steps' },
              { value: 'map', label: 'Map' },
              { value: 'details', label: 'Details' },
            ]}
          />
        </div>
      )}
      {active !== null && <AlongsideCard workflowId={active.id} />}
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
            <h2>This run</h2>
            <p className="field-hint">
              What this step was set to and what it gave. Nothing can be changed here.
            </p>
            {selectedNodeId === null ? (
              <p>Select a step to see its result.</p>
            ) : (
              <>
                <h3>
                  {overlayWorkflow.nodes.find((n) => n.id === selectedNodeId)?.label ??
                    selectedNodeId}
                </h3>
                <details>
                  <summary>Its settings</summary>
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
                      <summary>{statusWords(r.status)}</summary>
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
        ) : examplesOpen && active !== null ? (
          <ExamplesPanel
            key={active.id}
            workflow={active}
            warning={warning}
            onSettled={settleWarning}
            onUse={async (changed) =>
              (await saveActiveWorkflow(changed, undefined, 'examples')) !== undefined
            }
            onClose={() => setExamplesOpen(false)}
          />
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
      {whatIfOpen && active !== null && (
        <AsOpened key={active.id} workflow={active}>
          {(opened) => (
            <WhatIf
              workflow={opened.definition}
              onUse={async (changed) =>
                (await saveActiveWorkflow(changed, opened.updatedAt, 'whatIf')) !==
                undefined
              }
              onLessAi={(stepId) => {
                selectNode(stepId);
                setLessAiStep(stepId);
              }}
              onClose={() => setWhatIfOpen(false)}
            />
          )}
        </AsOpened>
      )}
      {lessAiStep !== null && active !== null && (
        <AsOpened key={`${active.id} ${lessAiStep}`} workflow={active}>
          {(opened) => (
            <LessAi
              workflow={opened.definition}
              stepId={lessAiStep}
              onUse={async (changed) =>
                (await saveActiveWorkflow(changed, opened.updatedAt, 'examples')) !==
                undefined
              }
              onClose={() => setLessAiStep(null)}
            />
          )}
        </AsOpened>
      )}
      {jsonModal && active !== null && (
        <Modal
          label="The workflow as text"
          onClose={() => {
            closeJson();
          }}
          closeLabel="Close the text"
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
                ? 'The short form: steps, settings and connections.'
                : 'The full form, with ids and places on the map.'}{' '}
              Orchevia checks it when you save, and asks you when something would not
              work.
            </p>
            <div className="json-modal-mode">
              <Segmented
                label="Which form"
                value={jsonMode}
                disabled={jsonBusy}
                options={[
                  {
                    value: 'simple',
                    label: 'Simple JSON',
                    title: 'Steps, settings and connections',
                  },
                  {
                    value: 'raw',
                    label: 'Advanced JSON',
                    title: 'Everything, with ids and places on the map',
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
                // What is typed now would be lost when the answer comes.
                readOnly={jsonBusy}
                allowEmpty={jsonBusy}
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
              className="btn btn-ghost"
              onClick={() => {
                closeJson();
              }}
            >
              Cancel
            </button>
            <button
              className="btn btn-primary"
              disabled={jsonBusy}
              onClick={saveJsonEditor}
            >
              Save JSON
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
              The template names the kind of work of each AI, not your own AIs, so others
              can use it too. You find it under Templates, Mine.
            </p>
            {templateSetup === null ? (
              <p className="field-hint" role="status">
                Checking what this workflow still needs…
              </p>
            ) : (
              <>
                {templateSetup.blocking.length > 0 && (
                  <Notice inline variant="warn" style={{ marginBottom: 12 }}>
                    <span>You can save it now. It can be used once these are fixed:</span>
                    <ul
                      className="template-setup-list"
                      aria-label="What to fix before the template can be used"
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
                      aria-label="What the template needs"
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
              className="btn btn-ghost"
              onClick={() => {
                setTemplateModal(false);
              }}
            >
              Cancel
            </button>
            <button
              className="btn btn-primary"
              disabled={templateName.trim() === '' || templateSaving}
              onClick={saveAsTemplate}
            >
              Save template
            </button>
          </div>
        </Modal>
      )}
    </>
  );
}
