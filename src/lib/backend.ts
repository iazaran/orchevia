import { stepLabel } from './run-report';
import type { OutsideAction, OutsideKind, WhichActions } from './actions';
import {
  exactIn,
  wordsOf,
  type ExactApproval,
  type ExactEdit,
  type PlannedAction,
  type Reviewed,
} from './exact';
import { factParts, type Evidence, type ReadSource, type TextCheck } from './fact-check';
import { isAbout } from './claims';
import { textHash } from './text-hash';
import { actsByItself, outsideKind } from './exact-steps';
import { earlierIn, handOver, timeOf, type Known, type MockLine } from './mock-earlier';
import { mockChange, mockDecide, mockExact, type MockKnown } from './mock-exact';
import {
  aiService,
  connectionAddress,
  connectionHost,
  connectionShown,
  mayAct,
  type AgentCard,
  type AiConnection,
  type AiModel,
  type LocalAi,
} from './ai-services';
import type { DraftResource, ResourceState } from './draft-review';
import { MockOtherAis } from './mock-other-ais';
import { MockPrivacy } from './mock-private';
import { OTHER_AIS_KIND, type OtherAis } from './other-ais';
import {
  conflictsIn,
  copyConflict,
  privacyBelow,
  providerOf,
  stricter,
  type AiPreview,
  type Hidden,
  type Privacy,
  type PrivacySettings,
  type SentText,
} from './private-mode';
import {
  checkNested,
  isNestedRun,
  MAX_NESTED_DEPTH,
  listItems,
  endsEarly,
  nestedBelow,
  changedBelow,
  asProgress,
  nestedProgress,
  nestedSaveProblem,
  nestedSteps,
  strictSources,
  type NestedItemResult,
  type NestedOrigin,
  type NestedProgress,
  type WorkflowLookup,
} from './nested';
import { goesOn, secondForStep, secondOf, standsInOf, type Why } from './no-answer';
import {
  LIMITED_ABOVE,
  MAX_NESTED_RUNS,
  activeItem,
  failureText,
  limitsBelow,
  nestedOutcome,
  nestedTotal,
  openStep,
  resultRow,
  simulatedFixtures,
  strictRow,
  textOf,
} from './mock-nested';
import {
  validateRunOptions,
  changedSteps,
  LEFT_OUT,
  passedBy,
  sameWays,
  type Again,
  type WaysOn,
  recoveryPlan,
  recoveryInvalidated,
  currentResults,
  correctedSteps,
  downstreamClosure,
  isCarried,
  isEffectful,
  isPractice,
  isPrivate,
  isRecord,
  resultMetadata,
  replayGraph,
  reportedSpend,
  resolveLimits,
  countAgentAttempts,
  DISPATCHED_STATUSES,
  isDispatchedRecord,
  adapterCapabilities,
  type AdapterCapabilities,
  type RunOptions,
  type RecoveryChoice,
  type RecoveryPlan,
  isKeptBack,
  stoppedHere,
  type ResolvedLimits,
  type RunExecution,
  type RunWorktree,
  type LeftBehind,
  type LookedAt,
  type WorktreeRemoval,
} from './run-controls';
import {
  canCheckAnswers,
  NEEDS_A_CHECKER,
  opinionOn,
  opinionPart,
  validDecision,
  type MissingChecker,
} from './second-opinion';
import {
  checkAnswer,
  decidedFor,
  draftIn,
  draftMark,
  pretend,
  sampleMark,
  takeOver,
  type PretendAis,
} from './mock-opinions';
import { reportedSeverity } from './severity';
import { shellQuote } from './n8n-shell';
import { missingIn, stoppedText } from './unfinished';
import { errorMessage } from './errors';
import {
  projectScope,
  projectKey,
  projectContext,
  validatePreference,
  validateObservation,
  observeEdit,
  type DetectedCommand,
} from './memory';
import {
  builtinTemplates,
  instantiateTemplateLocal,
  importTemplateDocument,
  validateTemplate,
} from './templates';
import type { TriedSample } from './template-example';
import { takenFrom, type ChosenSource } from './template-source';
import { readLocal, writeLocal } from './storage';
import {
  MockSharedReports,
  type SharedReport,
  type SharedReports,
} from './shared-reports';
import {
  allowedRounds,
  ANSWERED,
  ASKING,
  FEEDBACK_CHECK,
  isQuestionRow,
  historySection,
  parseQuestions,
  protocolSection,
  roundOf,
  validateAnswers,
  visitHistory,
  type Answer,
  type QuestionRound,
} from './questions';
import { brokenIn, checksOn, checksSection } from './checks';
import {
  judgeOf,
  mailsOfRun,
  originsOfRun,
  problemOf,
  type MockJudge,
} from './mock-checks';
import {
  buildMemoryEntry,
  cleanMemoryName,
  entriesToFold,
  limitSummary,
  memoryAgentSection,
  memoryEntryHeadline,
  memoryNameKey,
  memoryNeedsCompaction,
  memoryProblem,
  memoryStamp,
  memorySummaryLimit,
  oneLine,
  renderMemory,
  resolveRunMemoryName,
  MEMORY_DEFAULT_BUDGET_CHARS,
  MEMORY_KEEP_LATEST,
  MEMORY_MAX_ENTRIES,
  type Memory,
  type MemoryDetail,
  type MemoryEntry,
  type RunMemory,
} from './run-memory';
import {
  FINAL_RESULT_SECTION,
  finalStepIds,
  resultStepIds,
  practiceNote,
  sharedReportText,
} from './run-report';
import {
  canOpenFile,
  isListedRunFile,
  commandRunPaths,
  creatorSeries,
  requestedRunPaths,
  returnedRunPaths,
  fileKindOf,
  MAX_RUN_FILES,
  MAX_TEXT_BYTES,
  MAX_MEDIA_BYTES,
  MEDIA_TOOLS,
  MAX_WORKSPACE_ROOT_BYTES,
  validateWorkspaceRoot,
  WORKSPACE_ROOT_SETTING,
  workspaceFolder,
  type RunFile,
  type RunFilePreview,
  type RunFiles,
} from './outputs';
import {
  correctionPlan,
  DEFAULT_CORRECTION_ROUNDS,
  feedbackTarget,
  GUARD_NODE,
  isCheckpoint,
  correctionFinished,
  MAX_FEEDBACK_PER_RUN,
  OPEN_STATUSES,
  parseDecision,
  ROUND_NODE,
  validateFeedbackText,
  type FeedbackStatus,
  type RunFeedback,
} from './feedback';
import {
  issueLine,
  comparisonJson,
  sameContent,
  resolveRunInputs,
  isMotif,
  validateMotif,
  isPublicationStep,
  type WorkflowNode,
} from './workflow';
import {
  MockWorkspace,
  previewLocal,
  type SharePreview,
  type WorkspaceAction,
  type WorkspaceView,
} from './connected';
import {
  encodeDocument,
  decodeDocument,
  type DocumentSession,
} from './workflow-document';
/**
 * Backend abstraction.
 *
 * In the Tauri desktop app, calls go to Rust commands via `@tauri-apps/api`.
 * In a plain browser (`pnpm dev` without Tauri), a local mock backed by
 * `localStorage` keeps the UI fully usable for development.
 */
/* eslint-disable @typescript-eslint/require-await -- MockBackend implements the
   async Backend interface with synchronous logic by design. */
import {
  composeSkillPrompt,
  structuredOutputConflict,
  ADAPTERS,
  ADAPTER_KINDS,
  BUILTIN_ADAPTERS,
  CUSTOM_CLI_PRESETS,
  presetToolId,
  supportsProfileControls,
  applySupportedSessions,
  claudeInputFormatArg,
  composeAgentContext,
  renderPromptStrict,
  renderPromptLenient,
  validateSessionProfile,
  effectiveExecutable,
  referencedVariables,
  validateProfile,
  profileTool,
  permissionArgs,
  parsePermissionDefault,
  readPermissionDefault,
  resolveForRun,
  browserArgs,
  effortArgs,
  speedArgs,
  speedIssue,
  stepOfResult,
  PERMISSION_DEFAULT_SETTING,
  profileInstalled,
  resolveRoleDefaults,
  type AdapterInfo,
  type AgentProfile,
  type AppPermissionDefault,
  type AgentSkillInfo,
  SETUP_CHECK_LABELS,
  type SetupCheckReport,
  type AdapterKind,
} from './agents';
import { evalCondition } from './conditions';
import {
  ABILITIES_SETTING,
  mockHostAbilities,
  parseAbilitiesSetting,
  storedAbilities,
  type AppAbilities,
  type HostAbilities,
} from './abilities';
import {
  validateMcpServer,
  matchMcpPreset,
  type GitHubState,
  type McpServerConfig,
  type McpToolInfo,
  type RememberedTools,
  type McpCheckReport,
  MCP_CHECK_LABELS,
} from './integrations';
import type {
  EditObservation,
  GenerationPreview,
  GenerationControl,
  GenerationEvent,
  WorkflowAssistance,
  InstantiationPreview,
  Preference,
  ProjectMemoryContext,
  StoredGeneration,
  WorkflowTemplate,
} from './generation';
import {
  isGithubKind,
  oneTimeSpent,
  sameSettings,
  prepareScheduleSave,
  prepareWatcherSave,
  resolveAutomationInputs,
  nestedTrustError,
  scheduleTrustError,
  validateSchedule,
  isWebKind,
  normalizeWatcher,
  validateWatcher,
  validateWatcherScope,
  workflowRisks,
} from './scheduler';
import { upcoming } from './schedule-times';
import {
  allowedExternalUrl,
  webLinkOk,
  fetchUpdateCheck,
  isNewer,
  parseVersion,
  readUpdateCheck,
  type DesktopInfo,
  type UpdateCheck,
} from './updates';
import {
  keepVersion,
  type KeptVersion,
  type ReplaceReason,
  type WorkflowVersion,
  type WorkflowVersionContent,
} from './workflow-history';
import { KEEP_AWAKE_SETTING, parseKeepAwake } from './keep-awake';
import type { BackupSummary } from './backup';
import type { StartProblem } from './start-problem';
import {
  MockProjectFiles,
  type MockProjectData,
  type ProjectFileContent,
  type ProjectFolder,
  type ProjectLink,
  type ProjectSave,
  type ProjectTaken,
} from './project-files';
import {
  accessLabel,
  levelAllows,
  type AccessLevel,
  type BrowserActivity,
} from './access';
import type { AlertAddress, AlertChannel } from './alerts';
import {
  checkFacts,
  factVerdict,
  HANDLED_SINCE,
  MAX_SEEN_ITEMS,
  resultFields,
  runDataChange,
} from './data-change';
import {
  isOutlookMailbox,
  mailboxProblems,
  mentions,
  safeValue,
  watchedAddressProblem,
  type Mailbox,
  type WatchLook,
} from './watch';
import {
  cleanHost,
  keyEnding,
  keyMayGoTo,
  KEYS_SETTING,
  keyNameProblem,
  MAX_KEY_HOSTS,
  MAX_KEYS,
  type KeyInfo,
} from './keys';
import { mockFindServices, mockOpenService, mockServiceAction } from './mock-services';
import { mockRegistryApps, type RegistryApp } from './app-registry';
import { mockWebAnswer } from './mock-web';
import { appAbout, MockBusiness, sampleAppValues } from './mock-business';
import { MockChats, type Arriving } from './mock-chats';
import {
  CHATS_AT_ONCE,
  type Chat,
  type ChatLine,
  type ChatRoom,
  type ChatState,
  type OpenedChat,
  type ReceiverInfo,
} from './chats';
import {
  appResult,
  appVars,
  type AppAction,
  type AppConnection,
  type NewAppConnection,
  type SavedAppConnection,
  type TriedAppAction,
} from './business-apps';
import { MockWebsites, WEBSITES_SETTING, type StoredWebsite } from './mock-website';
import {
  readingText,
  type ReadOutcome,
  type ShowingAction,
  type ShowingNow,
  type WebsiteDraft,
  type WebsiteExportInfo,
  type WebsiteShowing,
} from './web-export';
import {
  choicesOf,
  getsOtherValues,
  isDone,
  itemOf,
  leavesAMark,
  stepOf,
  TOP,
  withEarlier,
  type History,
  type Way,
} from './earlier';
import type { ActionForm, FoundActions, ServiceInfo } from './services';
import {
  keptAbout,
  MockRecords,
  sampleKept,
  type StoredRecord,
  type TableSince,
} from './mock-records';
import {
  checkedAbout,
  mockChecked,
  mockTryInvoice,
  mockTryNew,
  NO_DATA,
  NOT_MADE,
  sampleChecked,
} from './mock-invoices';
import { mockMessage, mockShownStep } from './mock-rehearsal';
import { MAX_SHORTCUTS_BYTES, parseShortcuts, SHORTCUTS_SETTING } from './home-shortcuts';
import { aiMark, named } from './ai-mark';
import { MockTrials, untested } from './mock-trials';
import { MockRoutines } from './mock-routines';
import type {
  MadeRoutine,
  MadeUpWord,
  OpenedRoutine,
  RoutineProof,
  RoutineWish,
} from './routine';
import {
  exampleDay,
  type Allowed,
  type Contender,
  type Example,
  type Judged,
  type Trial,
  type TrialRun,
} from './examples';
import {
  mockBenefit,
  MockPilots,
  type BenefitHost,
  type MockPilotData,
} from './mock-benefit';
import type { Pilot, PilotChange, PilotResult } from './pilot';
import type {
  AdvisorChange,
  AdvisorState,
  AdvisorLooked,
  Evidence as AdvisorEvidence,
  Place as AdvisorPlace,
  Split,
} from './advisor';
import { splitProcess } from './advisor-steps';
import { MockAdvisor, type MockAdvisorData } from './mock-advisor';
import {
  MAX_WORK_VALUE_BYTES,
  parseWorkValue,
  WORK_VALUE_SETTING,
  type Benefit,
  type BenefitRequest,
} from './benefit';
import { lookAt } from './mock-what-if';
import type { WhatIf, WhatIfRequest } from './what-if';
import { MockAssistants, type MockAssistantsData } from './mock-assistants';
import type {
  AssistantChanged,
  AssistantSetUp,
  AssistantView,
  Assistants,
  Business,
  ChosenTable,
  SeenColumn,
} from './assistants';
import {
  MockAlongside,
  ONLY_DRAFTS,
  type MockAlongsideData,
  type Place,
} from './mock-alongside';
import type {
  AlongsidePlan,
  AlongsideRun,
  AlongsideTerms,
  AlongsideView,
  Glance,
  ItemView,
  Say,
} from './alongside';
import type {
  RecordCheck,
  RecordDecided,
  RecordDecision,
  RecordReview,
  RecordsWaiting,
} from './record-review';
import { noticeText, type Typed } from './records';
import { mockPreflight } from './mock-preflight';
import {
  TOLD_SETTING,
  type Finding,
  type PreflightReport,
  type Starter,
  type StartWarning,
} from './preflight';
import { fitsReport, readReport, type ImportReport } from './import-report';
import { demoRepeatedWork, type RepeatedWork, type RepeatSource } from './repeated-work';
import {
  ASKED,
  askedIn,
  askedOf,
  sameQuestion,
  STANDING_SETTING,
  standingOf,
  TIMES,
  type ApprovalHabit,
  type Asked,
  type Standing,
  type StandingEnd,
} from './standing';
import { setupProblem, waitText } from './plain-steps';
import { MockOutlook, mockMails } from './mock-outlook';
import type { Looked, Lookout, Missed, PlaceKind, Repeat } from './lookout';
import { MockLookouts, type MockLookoutData } from './mock-lookout';
import {
  draftOf,
  type DraftNow,
  type OutlookAccount,
  type OutlookApp,
  type OutlookFolder,
  type OutlookSetup,
} from './outlook';
import {
  NO_CHANGES,
  UNDO_SETTING,
  type ChosenFile,
  type FileChange,
  type OtherRun,
  type RunChanges,
} from './file-changes';
import {
  addressActs,
  canOnlyRead,
  commandOnlyReads,
  dependsOnUnknown,
  hasNoAnswer,
  heldBack,
  NEEDS_A_READER,
  shownReason,
  shownSteps,
  unknownAnswers,
  unknownNames,
  type ShownReason,
} from './rehearsal';
import { noTry, webRequestAddress, type WebAnswer, type WebRequest } from './web-request';
import { version as appVersion } from '../../package.json';
import { runReviewFindings } from './review';
import type { Evidence as RunEvidence } from './evidence';
import { simulatedEvidence, simulatedPrivateText } from './mock-evidence';
import type { PrivateText } from './share-copy';
import {
  bindWorktree,
  hasWorktree,
  moved,
  previewWorktree,
  sharedWorktree,
} from './worktree';
import { MAX_FOUND_RUNS, runMatches, type RunFilter } from './run-search';
import type {
  GroupedFinding,
  Notification,
  NotificationPrefs,
  RiskCategory,
  Schedule,
  ScheduleKind,
  Watcher,
} from './scheduler';
import type {
  StoredNodeResult,
  StoredRun,
  StoredWorkflow,
  ToolStatus,
  ValidationIssue,
  Workflow,
} from './workflow';
import {
  checksFacts,
  commandArgv,
  commandWorkingFolder,
  createSampleWorkflow,
  validateWorkflowLocal,
  MAX_ATTEMPTS_LIMIT,
  reachableFrom,
} from './workflow';
import type { UsageFilter, UsageProviderDay, UsageSummary } from './usage';
import {
  BUDGET_SETTING,
  countsForBudget,
  parseBudget,
  type BudgetStatus,
} from './budget';
import { localDay, localMinute, runMoment, type RunStamp } from './dashboard';
import { AGAIN_SETTING, MAX_AGAIN_BYTES, readAgain } from './first-use';
import { BY_HAND_SETTING, MAX_BY_HAND_BYTES, readByHand } from './time-back';
import {
  INVOICE_VALUES,
  listedFiles,
  ONLY_IN_APP,
  toldOfInvoices,
  type InvoiceRules,
  type InvoiceWork,
  type TriedInvoice,
  type TriedNew,
} from './invoice-step';
import {
  fileList,
  filePath,
  filePaths,
  fileTemplates,
  isTableFile,
  isTooLong,
  notReadHere,
  textsOfFiles,
  TOO_LONG_TOGETHER,
  keepsRecords,
  MAX_FILES_LISTED,
  needsCare,
  numberedPath,
  RECORD_VALUES,
  tooLong,
  writesFile,
} from './file-step';
import {
  isReviewOp,
  mockReviewStep,
  reviewVars,
  sampleReviewed,
  withReviewWords,
  type ReviewOp,
} from './review-step';
import { wholeTask } from './ai-rules';
import { inResults, languageOfResults, linesInResults } from './answer-language';
import {
  currentLanguage,
  hasWordsOf,
  isLanguage,
  LANGUAGE_SETTING,
  loadWordsOf,
  parseLanguageSetting,
  type Language,
} from './language';
import { appLanguage, languageOfStep } from './answer-language-prompt';
import { makesValue, type Origins } from './outside';
import { rowsFor, tableFile, type NewRows } from './table-file';
import {
  MAX_PERSONAL_BYTES,
  PERSONAL_SETTING,
  demoWorkSignals,
  validatePersonalSetting,
  type ScanOptions,
  type WorkSignals,
} from './personal';
import { WHATS_NEW_SETTING } from './whats-new';
import {
  IMPORTANT_CHANGES_SETTING,
  MAX_IMPORTANT_CHANGES_BYTES,
} from './important-changes';
import {
  emptyUsageSummary,
  parsePlans,
  recordedPlanProvider,
  emptyUsageCoverage,
  measuredUsage,
  addUsageCoverage,
  validateUsageSetting,
} from './usage';

/** Mirrors `budget::Spent` by provider. */
type SpentByProvider = Record<string, { usd: number; unknown: number }>;
const DELETED_SPENDING = 'usage.budgetDeleted';
/** Nothing waits for an answer any more (`EngineError::NotPaused`). */
const DECIDED_ALREADY =
  'This was decided already, or the run goes on. Load it again to see it as it is now.';

export interface Backend {
  workspaceAction(action: WorkspaceAction): Promise<WorkspaceView>;
  workspacePreview(workflowId: string): Promise<SharePreview>;
  encodeWorkflowDocument(workflow: Workflow): Promise<DocumentSession>;
  decodeWorkflowDocument(
    json: string,
    base?: Workflow,
    nodeIds?: Record<string, string>,
  ): Promise<Workflow>;
  /** The workflow files in a project folder, compared with the workflows here. */
  listProjectFiles(folder: string): Promise<ProjectFolder>;
  readProjectFile(folder: string, file: string): Promise<ProjectFileContent>;
  /** Remember that a workflow was just imported from the file with this stamp. */
  linkProjectFile(
    workflowId: string,
    folder: string,
    file: string,
    stamp: string,
  ): Promise<void>;
  projectFileLink(workflowId: string): Promise<ProjectLink | null>;
  /** What a save would write. Refuses what `saveProjectFile` refuses. */
  previewProjectSave(
    workflowId: string,
    folder: string,
    file: string,
  ): Promise<ProjectSave>;
  /**
   * Write what the preview with this stamp showed. Never replaces a file that
   * changed in the folder.
   */
  saveProjectFile(
    workflowId: string,
    folder: string,
    file: string,
    stamp: string,
  ): Promise<void>;
  /**
   * Replace a workflow with the content of its file that has this stamp. `copy`
   * is saved too, as a new workflow. Everything happens, or nothing.
   */
  takeProjectFile(
    workflow: Workflow,
    expectedUpdatedAt: string,
    copy: Workflow | null,
    link: ProjectLink,
    stamp: string,
  ): Promise<ProjectTaken>;
  listWorkflows(): Promise<StoredWorkflow[]>;
  getWorkflow(id: string): Promise<StoredWorkflow | null>;
  /**
   * `copyOf` names the workflow that this new one was copied from. `reason`
   * names a change that always keeps the version before it.
   */
  saveWorkflow(
    workflow: Workflow,
    expectedUpdatedAt?: string,
    copyOf?: string,
    reason?: ReplaceReason,
  ): Promise<StoredWorkflow>;
  /** Earlier versions, newest first, without their content. */
  listWorkflowVersions(workflowId: string): Promise<WorkflowVersion[]>;
  /** Null once a version is no longer kept. */
  getWorkflowVersion(
    workflowId: string,
    versionId: number,
  ): Promise<WorkflowVersionContent | null>;
  deleteWorkflow(id: string): Promise<boolean>;
  validateWorkflow(workflow: Workflow): Promise<ValidationIssue[]>;
  detectTools(): Promise<ToolStatus[]>;
  checkDraftResources(
    repoDir: string,
    resources: DraftResource[],
  ): Promise<ResourceState[]>;
  inspectAgentExecutable(adapter: AdapterKind, executable: string): Promise<ToolStatus>;
  /**
   * `updatedAt` names the version to run; another one is refused. `rehearsed`
   * names a rehearsal, and only what was rehearsed starts.
   */
  runWorkflow(
    workflowId: string,
    inputs?: Record<string, string>,
    options?: RunOptions,
    updatedAt?: string,
    rehearsed?: string,
  ): Promise<{ runId: string }>;
  /**
   * Does a task now, once. Its workflow joins the list only when the person
   * keeps it, by saving it under the same id. `doTask` in `do-once.ts` calls it.
   */
  doOnce(workflow: Workflow): Promise<{ runId: string }>;
  previewRecovery(runId: string): Promise<RecoveryPlan>;
  /**
   * Go on where a failed run stopped, in a new run: finished steps keep their
   * results. `changed` uses the workflow as it is saved now, in the version
   * `updatedAt` that the person saw. `goOn` in `go-on.ts` calls it.
   */
  goOnWithRun(
    runId: string,
    changed: boolean,
    requestId: string,
    updatedAt?: string,
  ): Promise<{ runId: string }>;
  /**
   * Go on after a check of the person stopped the answer of an AI step, with
   * `words` as its answer. It counts this one time. `goOnWithWords` in
   * `go-on.ts` calls it.
   */
  goOnWithWords(
    runId: string,
    nodeId: string,
    words: string,
    requestId: string,
  ): Promise<{ runId: string }>;
  /** What each way on from a failed run does again. */
  waysOn(runId: string): Promise<WaysOn>;
  recoverRun(
    runId: string,
    choices: Record<string, RecoveryChoice>,
    fingerprint: string,
    requestId: string,
  ): Promise<{ runId: string }>;
  continueSpendRun(runId: string, expectedPauseId: number, limit?: number): Promise<void>;
  /**
   * Feedback on a step of a running or paused run. Stored at once and
   * handled at the run's next checkpoint (a publishing step, an approval or
   * the end); `late` once the run started publishing.
   */
  submitStepFeedback(
    runId: string,
    nodeId: string,
    text: string,
    resultId?: number,
  ): Promise<RunFeedback>;
  listRunFeedback(runId: string): Promise<RunFeedback[]>;
  /** Continue a run paused for feedback as it is. */
  continueFeedbackRun(runId: string, expectedPauseId: number): Promise<void>;
  /**
   * The person's answers to the questions an AI step asked (`resultId` is
   * its asking row). Recorded at once; the run continues when it was
   * waiting only for them (v0.5.3).
   */
  answerQuestions(runId: string, resultId: number, answers: Answer[]): Promise<void>;
  continueUsageRun(
    runId: string,
    expectedPauseId: number,
    extension?: number,
  ): Promise<void>;
  usageSummary(filter?: UsageFilter): Promise<UsageSummary>;
  /** The monthly budget and what this month has cost so far. */
  budgetStatus(): Promise<BudgetStatus>;
  /**
   * Status and times of every run started at or after `since` (RFC 3339),
   * newest first: Home's figures count the whole window, never the capped
   * recent list.
   */
  runStamps(since: string): Promise<RunStamp[]>;
  adapterCapabilities(): Promise<AdapterCapabilities[]>;
  cancelRun(runId: string): Promise<boolean>;
  approveRun(
    runId: string,
    approved: boolean,
    note?: string,
    expectedApprovalId?: number,
    /** For an approval that shows the exact text: what the person saw. */
    reviewed?: Reviewed,
  ): Promise<void>;
  /** Compare what an exact approval shows with how everything is now. */
  lookAgain(runId: string, approvalId: number): Promise<ExactApproval>;
  /** Compare changed words of one action with the sources of its checks. */
  checkWords(runId: string, approvalId: number, edit: ExactEdit): Promise<TextCheck[]>;
  /** Run the steps again whose source changed, then ask again. */
  checkNewVersion(runId: string, approvalId: number): Promise<void>;
  /** What steps sent or changed outside Orchevia, newest first. */
  listOutsideActions(which: WhichActions): Promise<OutsideAction[]>;
  /** The person looked, and says whether it is there. */
  settleOutsideAction(id: number, happened: boolean): Promise<OutsideAction>;
  /** What the import of a workflow kept, and what is still to do. */
  importReport(workflowId: string): Promise<ImportReport | null>;
  /** Make the file of a workflow for somebody else, as far as nothing is left to
   * decide. The person saves it. */
  makeRoutine(workflowId: string, wish: RoutineWish): Promise<MadeRoutine>;
  /** Read such a file. Nothing of it is saved, and nothing of it runs. */
  openRoutine(file: string): Promise<OpenedRoutine>;
  /** Go through its examples, without anything of this computer. */
  tryRoutine(file: string): Promise<RoutineProof>;
  /** Add its workflow, with nothing on and nothing chosen. */
  addRoutine(file: string): Promise<StoredWorkflow>;
  /** Give a workflow that a template just made its made-up examples. Says how
   * many there are. */
  addTemplateSamples(workflowId: string, templateId: string): Promise<number>;
  /** Go through the first made-up example of a template. Nothing is saved, asked
   * or sent. */
  tryTemplateSample(templateId: string): Promise<TriedSample>;
  /** The file that a workflow came from. */
  routineFile(workflowId: string): Promise<string | null>;
  /** The values of an example that look private, with a made-up one for each. */
  exampleWords(id: string): Promise<MadeUpWord[]>;
  /** A new example with other values. The real one stays as it is. */
  makeUpExample(id: string, name: string, words: MadeUpWord[]): Promise<Example>;
  saveImportReport(workflowId: string, report: ImportReport): Promise<void>;
  /** The past work that changes of a workflow are tested on, without the
   * answers of its steps. */
  listExamples(workflowId: string): Promise<Example[]>;
  /** The settings of each AI as a name, for a yes to ask it in a test. */
  aiMarks(): Promise<Record<string, string>>;
  /** Keep a run that is over as an example. */
  keepExample(runId: string): Promise<Example>;
  saveExample(example: Example): Promise<Example>;
  deleteExample(id: string): Promise<boolean>;
  /** Test a workflow on its examples; `before` is what it was. Nothing is sent
   * or changed. No `examples`: all that are on. */
  startTrial(
    workflow: Workflow,
    before: Workflow | null,
    examples: string[],
    allowed: Allowed,
    /** This test is one of a comparison. */
    contender?: Contender,
  ): Promise<Trial>;
  allowTrial(trialId: string, allowed: Allowed): Promise<Trial>;
  stopTrial(trialId: string): Promise<Trial | null>;
  getTrial(trialId: string): Promise<Trial | null>;
  listTrials(workflowId: string): Promise<Trial[]>;
  judgeCase(trialId: string, exampleId: string, judged: Judged | null): Promise<Trial>;
  /** From now on, what came out of the test is what is right. */
  acceptCase(trialId: string, exampleId: string): Promise<Example>;
  /** The assistants that are set up, and what they know about the business. */
  listAssistants(): Promise<Assistants>;
  /** Make the workflows of the chosen jobs. Nothing starts. */
  setUpAssistant(plan: AssistantSetUp): Promise<AssistantView>;
  /** It counts from the next run of every job. `id`: with what only this one
   * knows. */
  saveBusinessKnowledge(
    business: Business,
    id: string | null,
    extra: string,
  ): Promise<Assistants>;
  /** The columns of a table on the computer. Nothing of it is kept. */
  lookAtTable(path: string): Promise<SeenColumn[]>;
  chooseAssistantTable(chosen: ChosenTable): Promise<Assistants>;
  /** Turn off what starts its jobs, or turn on again what this turned off. */
  pauseAssistant(id: string, paused: boolean): Promise<AssistantChanged>;
  removeAssistant(id: string, keepWorkflows: boolean): Promise<Assistants>;
  /** One run of a normal workflow, with what the assistant knows. */
  giveAssistantTask(
    id: string,
    task: string,
    files: string[],
  ): Promise<{ runId: string }>;
  /** What a workflow would read, ask and hold back while it works alongside the
   * person. Starts nothing. */
  alongsideTerms(plan: AlongsidePlan): Promise<AlongsideTerms>;
  /** The yes to exactly these terms. `keep`: the comparison of before goes on. */
  startAlongside(
    plan: AlongsidePlan,
    fingerprint: string,
    keep: boolean,
  ): Promise<Glance>;
  listAlongside(): Promise<Glance[]>;
  getAlongside(id: string): Promise<AlongsideView | null>;
  /** What the person says that they did with an item. */
  answerAlongside(id: string, itemId: string, say: Say): Promise<ItemView>;
  /** Their own version becomes an example for tests. */
  keepAlongsideExample(id: string, itemId: string): Promise<Example>;
  pasteAlongside(id: string, text: string): Promise<Glance>;
  /** Nothing new is read. The comparison stays. */
  stopAlongside(id: string): Promise<Glance>;
  /** Really deletes the comparison with every text in it. */
  discardAlongside(id: string): Promise<boolean>;
  /** The automation `watcherId` takes over. `work`: it also works with what came
   * during the comparison. */
  handOverAlongside(id: string, watcherId: string, work: boolean): Promise<Glance>;
  /** The tables with entries that wait for the person. */
  listWaitingRecords(): Promise<RecordsWaiting[]>;
  /** The entries of one table, beside the table as it is now. */
  reviewRecords(place: string): Promise<RecordReview>;
  /** What a correction would do, also to the other entries. Saves nothing. */
  checkRecord(id: number, values: Typed): Promise<RecordCheck>;
  /** Do what the person decided, each only when it is still as they saw it. */
  decideRecords(decisions: RecordDecision[]): Promise<RecordDecided[]>;
  /** What the person did before with the approval that a run waits for. */
  approvalHabit(runId: string): Promise<ApprovalHabit | null>;
  /** After a yes: let this approval go on by itself the next times. */
  letApprovalPass(runId: string, nodeId: string): Promise<Standing>;
  /** Ask for this approval again from the next run on. */
  askAgain(workflowId: string, nodeId: string): Promise<void>;
  /** The approvals of a workflow that go on by themselves for now. */
  standingApprovals(workflowId: string): Promise<Standing[]>;
  getRun(runId: string): Promise<StoredRun | null>;
  getRunWorkflow(runId: string): Promise<Workflow | null>;
  /** The workflows that it runs, as they were when the first run began. */
  runDefinitions(runId: string): Promise<Workflow[]>;
  listRuns(limit?: number): Promise<StoredRun[]>;
  /** Runs still pending, running or waiting, however old, newest first. */
  listActiveRuns(): Promise<StoredRun[]>;
  /** Search the whole run history, newest first. */
  searchRuns(filter: RunFilter): Promise<StoredRun[]>;
  getRunResults(runId: string): Promise<StoredNodeResult[]>;
  /** The active report links of this computer, newest first. */
  listSharedReports(): Promise<SharedReports>;
  /**
   * Encrypt the report of a finished run on this computer and make a link that
   * anyone can open for 1, 7 or 30 days. `resultId` is the result shown as the
   * report.
   */
  shareRunReport(runId: string, resultId: number, days: number): Promise<SharedReport>;
  deleteSharedReport(id: string): Promise<void>;
  /** The folder under which folderless steps run, in `<root>/<Workflow name>`. */
  workspaceRoot(): Promise<string>;
  /** Verified deliverables, newest first. */
  listRunFiles(runId: string): Promise<RunFiles>;
  /** Other files that changed in the run's folders while it worked. */
  listChangedFiles(runId: string): Promise<RunFiles>;
  /** What a run, with the ones it started, did to the files of its folders. */
  runChanges(runId: string): Promise<RunChanges>;
  /** What is certain about a run, with the files as they are now. Asks no
   * service. */
  runEvidence(runId: string): Promise<RunEvidence>;
  /** A workflow as a process, and what changes would do to it. */
  whatIf(request: WhatIfRequest): Promise<WhatIf>;
  /** What the work of a period brought, from the real runs. */
  whatItBrought(request: BenefitRequest): Promise<Benefit>;
  /** Newest first. */
  listPilots(): Promise<Pilot[]>;
  /** Where a pilot stands, or how it ended. */
  pilotResult(id: string): Promise<PilotResult>;
  /** Resolves to null when the pilot is deleted. */
  changePilot(change: PilotChange): Promise<Pilot | null>;
  /** What the advisor knows so far. Nothing is looked at for it. */
  getAdvice(): Promise<AdvisorState>;
  /** The lines behind one task, if the person kept them. */
  advisorEvidence(task: string): Promise<AdvisorEvidence[]>;
  /** One look at the one place that the person allows with it. */
  lookWithAdvisor(place: AdvisorPlace, keep: boolean): Promise<AdvisorLooked>;
  /** End a look or a question to an AI. */
  stopAdvisor(): Promise<boolean>;
  changeAdvice(change: AdvisorChange): Promise<AdvisorState>;
  /** Really deletes everything that the advisor kept. */
  forgetAdvice(): Promise<AdvisorState>;
  /** The steps of a described process, by rules on this computer. */
  splitProcess(text: string): Promise<Split>;
  readProcessDocument(path: string): Promise<string>;
  /** The same by an AI. `to` is whom the person said yes to. */
  splitProcessWithAi(profileId: string, text: string, to: string): Promise<Split>;
  /** The same after asking GitHub whether its pull requests changed. */
  lookAtEvidenceAgain(runId: string): Promise<RunEvidence>;
  /** What a person may not want to show in a text, before they share it. */
  findPrivateText(text: string, known: PrivateText[]): Promise<PrivateText[]>;
  /** Put files back as before the run, or (`again`) take that back. */
  putFilesBack(runId: string, files: ChosenFile[], again: boolean): Promise<RunChanges>;
  /** Bytes that the copies for undoing take. */
  undoSpace(): Promise<number>;
  /** One of the run's files for preview: text, or base64 media. */
  readRunFile(runId: string, path: string): Promise<RunFilePreview>;
  /** Open one of the run's documents or media files, or (`reveal`) its folder. */
  openRunFile(runId: string, path: string, reveal: boolean): Promise<void>;
  /** Save the complete output to a user-chosen file, or null on cancellation. */
  saveRunFile(runId: string, path: string): Promise<string | null>;
  /**
   * Remove a finished run's own worktree when Git has everything in it.
   * Ignored files keep it until `ignoredToo`.
   */
  removeRunWorktree(runId: string, ignoredToo: boolean): Promise<WorktreeRemoval>;
  /** Show a run's own worktree in the file manager. */
  openRunWorktree(runId: string): Promise<void>;
  /**
   * The worktree folders that deleting a run, or all runs of a workflow, or
   * with neither clearing the finished ones, removes only when Git has
   * everything in them. The runs that its steps started have folders too.
   */
  runWorktreeFolders(runId: string | null, workflowId?: string): Promise<string[]>;
  /** Copies of projects that runs left on this computer, the oldest first. */
  leftBehind(): Promise<LeftBehind[]>;
  /** The size of one of them and whether it may go. This can take a while. */
  lookAtLeftBehind(path: string): Promise<LookedAt>;
  /** Remove one of them when Git has everything in it at that moment. */
  removeLeftBehind(path: string): Promise<WorktreeRemoval>;
  /** Show one of them in the file manager. */
  openLeftBehind(path: string): Promise<void>;
  deleteRun(runId: string): Promise<boolean>;
  clearFinishedRuns(): Promise<{ removed: number; kept: number }>;
  previewCommand(executable: string, args: string[]): Promise<string>;
  listAdapters(): Promise<AdapterInfo[]>;
  listAgentProfiles(): Promise<AgentProfile[]>;
  listAgentSkills(adapter: AdapterKind, workingDir?: string): Promise<AgentSkillInfo[]>;
  /** Check signed-in model availability using CLI metadata only, without a prompt. */
  verifyAgentSpeed(adapter: AdapterKind, model: string): Promise<void>;
  saveAgentProfile(profile: AgentProfile): Promise<AgentProfile>;
  deleteAgentProfile(id: string): Promise<boolean>;
  previewAgentCommand(
    profileId: string,
    promptTemplate: string,
    workingDir?: string,
  ): Promise<{
    executable: string;
    args: string[];
    preview: string;
    referencedVariables: string[];
  }>;
  /** Sends one short real prompt with the profile; only on user request. */
  checkAgentSetup(profileId: string): Promise<SetupCheckReport>;
  /**
   * What Claude Code or Codex brings from the user's own setup. Runs the
   * CLI's listing commands only (no prompt), each bounded at a minute.
   */
  detectAgentAbilities(adapter: 'claude' | 'codex'): Promise<HostAbilities>;
  /**
   * How the person already works (v0.6.0): topic and program counts from
   * their own AI CLI and shell histories, read on this computer only when
   * they ask. No text is kept or sent; nothing chosen reads nothing.
   */
  scanWorkSignals(options: ScanOptions): Promise<WorkSignals>;
  /** What the person asked an AI several times. Null when no file was picked. */
  findRepeatedWork(source: RepeatSource): Promise<RepeatedWork | null>;
  listKnownFolders(limit?: number): Promise<string[]>;
  listCustomModels(adapter: string): Promise<string[]>;
  saveCustomModels(adapter: string, models: string[]): Promise<string[]>;
  gitCurrentBranch(workingDir: string): Promise<string>;
  gitBranches(workingDir: string): Promise<{ current: string; branches: string[] }>;
  listMcpServers(): Promise<McpServerConfig[]>;
  saveMcpServer(
    server: McpServerConfig,
    expected?: McpServerConfig,
  ): Promise<McpServerConfig>;
  deleteMcpServer(id: string): Promise<boolean>;
  mcpListTools(serverId: string): Promise<McpToolInfo[]>;
  /** What each saved app could do when it was last asked, by its id. Starts nothing. */
  rememberedMcpTools(): Promise<Record<string, RememberedTools>>;
  /** Check a server on request; never calls a tool. Cancel with `cancelMcpCheck`. */
  mcpCheckServer(serverId: string): Promise<McpCheckReport>;
  cancelMcpCheck(serverId: string): Promise<boolean>;
  mcpEnvPresent(names: string[]): Promise<{ name: string; present: boolean }[]>;
  githubState(): Promise<GitHubState>;
  listSchedules(): Promise<Schedule[]>;
  saveSchedule(schedule: Schedule, expected?: Schedule): Promise<Schedule>;
  deleteSchedule(id: string): Promise<boolean>;
  fireScheduleNow(id: string): Promise<{ runId: string }>;
  schedulePreview(
    kind: ScheduleKind,
    timezone: string,
    count?: number,
  ): Promise<string[]>;
  listWatchers(): Promise<Watcher[]>;
  saveWatcher(watcher: Watcher, expected?: Watcher): Promise<Watcher>;
  watcherScopeIssues(watcher: Watcher): Promise<string[]>;
  /** What the site, page or mailbox of a watcher holds now. Nothing starts. */
  tryWatcher(watcher: Watcher): Promise<WatchLook>;
  deleteWatcher(id: string): Promise<boolean>;
  /** What is in a folder or on a site now, and what came since the last look. */
  lookForNew(kind: PlaceKind, place: string): Promise<Looked>;
  listLookouts(): Promise<Lookout[]>;
  forgetLookout(kind: PlaceKind, place: string): Promise<void>;
  /** Tell by itself from now on. A second call finds the first automation. */
  repeatLookout(kind: PlaceKind, place: string): Promise<Repeat>;
  /** What came while a watcher was paused. Nothing is recorded or started. */
  missedByWatcher(id: string): Promise<Missed>;
  /** `tell`: also what came in the pause. Otherwise it starts from now. */
  resumeWatcher(id: string, tell: boolean, expected?: Watcher): Promise<Watcher>;
  workflowRisks(workflow: Workflow): Promise<RiskCategory[]>;
  /**
   * What the workflow needs and does not find. Reads only. `programs` also
   * asks the programs that Orchevia knows for their version.
   */
  preflight(workflow: Workflow, by: Starter, programs: boolean): Promise<PreflightReport>;
  /** The same for what is saved, which a browser that may only look can ask. */
  preflightSaved(
    workflowId: string,
    automation?: { schedule: string } | { watcher: string },
  ): Promise<PreflightReport>;
  /** After a click: whether the services in `seen` answer. */
  preflightConnect(workflow: Workflow, by: Starter, seen: string[]): Promise<Finding[]>;
  /** The problems of schedules and watchers that are in the Inbox. */
  startWarnings(): Promise<StartWarning[]>;
  /** Which workflows other AIs may start, and how another app finds them. */
  otherAis(): Promise<OtherAis>;
  /** Let other AIs start a workflow, or no longer. */
  switchOtherAi(workflowId: string, on: boolean): Promise<OtherAis>;
  /** How many runs other AIs may start in a day. */
  saveOtherAiLimit(perDay: number): Promise<OtherAis>;
  /** What may leave this computer for every workflow without its own choice. */
  privacySettings(): Promise<PrivacySettings>;
  savePrivacyDefault(privacy: Privacy): Promise<void>;
  /** "Always hide these words". Only for the person at the computer. */
  ownHiddenWords(): Promise<string[]>;
  saveOwnHiddenWords(words: string[]): Promise<string[]>;
  /** The text that the AI of a step gets, as a run would send it now. */
  previewAiText(
    workflow: Workflow,
    nodeId: string,
    inputs: Record<string, string>,
  ): Promise<AiPreview>;
  /** The values behind its stand-ins. Only for the person at the computer. */
  previewHiddenValues(
    workflow: Workflow,
    nodeId: string,
    inputs: Record<string, string>,
  ): Promise<Hidden[]>;
  /** What the AI of one try of a step really got. */
  sentToAi(runId: string, resultId: number): Promise<SentText[]>;
  /** The values behind its stand-ins. Only for the person at the computer. */
  hiddenFromAi(runId: string, resultId: number): Promise<Hidden[]>;
  getRunFindings(runId: string): Promise<GroupedFinding[]>;
  listNotifications(limit?: number, unreadOnly?: boolean): Promise<Notification[]>;
  markNotificationRead(id: number): Promise<void>;
  markAllNotificationsRead(): Promise<void>;
  getNotificationPrefs(): Promise<NotificationPrefs>;
  setNotificationPrefs(prefs: NotificationPrefs): Promise<void>;
  getSetting(key: string): Promise<string | null>;
  setSetting(key: string, value: string): Promise<void>;
  /** Tray, platform and install facts for Background mode and Updates. */
  desktopInfo(): Promise<DesktopInfo>;
  /** Services outside the app that get approvals and failures. */
  listAlertChannels(): Promise<AlertChannel[]>;
  /** What paired browsers did here, newest first; of one browser or of all. */
  listBrowserActivity(browser: string | null, limit: number): Promise<BrowserActivity[]>;
  /** Add (empty id) or change one; null keeps its stored address. */
  saveAlertChannel(
    channel: AlertChannel,
    address: AlertAddress | null,
  ): Promise<AlertChannel>;
  deleteAlertChannel(id: string): Promise<void>;
  testAlertChannel(id: string): Promise<void>;
  /** Saved keys of online services: names and addresses, never a value. */
  /** Online services by name: those that come with the app, then the public directory. */
  findServices(query: string): Promise<ServiceInfo[]>;
  /** What a service can do. `source` is the address of its description. */
  openService(source: string, query: string): Promise<FoundActions>;
  /**
   * The form of an action. Null when nobody `asked` and its description would
   * have to be read from a website that Orchevia does not know.
   */
  serviceAction(source: string, id: string, asked: boolean): Promise<ActionForm | null>;
  /** Apps of the public MCP registry, which nobody at Orchevia has checked. */
  findRegistryApps(query: string): Promise<RegistryApp[]>;
  /** The models that an AI service offers, newest first. */
  listAiModels(connection: AiConnection): Promise<AiModel[]>;
  /** What an agent of another system says about itself. It gets no task. */
  lookUpAgent(connection: AiConnection): Promise<AgentCard>;
  /** AI programs that answer on this computer right now. */
  findLocalAi(): Promise<LocalAi[]>;
  listKeys(): Promise<KeyInfo[]>;
  /** Add or change one; null keeps its stored value. */
  saveKey(name: string, value: string | null, hosts: string[]): Promise<KeyInfo>;
  /** Let a key go to one more address, next to those it may go to now. */
  allowKeyHost(name: string, host: string): Promise<KeyInfo>;
  deleteKey(name: string): Promise<void>;
  /** Whether this computer can sign in to Outlook. */
  outlookSetup(): Promise<OutlookSetup>;
  /** Use the registration of a company, or none of one's own. */
  saveOutlookApp(own: OutlookApp): Promise<OutlookSetup>;
  listOutlookAccounts(): Promise<OutlookAccount[]>;
  /**
   * Start a sign-in and give Microsoft's page to open. `account` signs in to
   * the same mailbox again, `more` asks for more than mail. Empty in the
   * preview, which contacts nobody.
   */
  beginOutlookSignIn(account?: string, more?: string[]): Promise<string>;
  /** Wait for the person in the browser. Null when it was cancelled. */
  finishOutlookSignIn(): Promise<OutlookAccount | null>;
  cancelOutlookSignIn(): Promise<void>;
  /** Look whether the mailbox can be read now. */
  checkOutlookAccount(id: string): Promise<OutlookAccount>;
  disconnectOutlookAccount(id: string): Promise<void>;
  listOutlookFolders(id: string): Promise<OutlookFolder[]>;
  /** Whether a draft that a step wrote still waits. */
  lookAtReplyDraft(runId: string, resultId: number): Promise<DraftNow>;
  /** Connections to business apps, never with a key (v1.2.0). */
  listAppConnections(): Promise<AppConnection[]>;
  /** Look whether the key opens the app, and keep both. */
  saveAppConnection(connection: NewAppConnection): Promise<SavedAppConnection>;
  /** Look whether it still works, and which companies it opens. */
  checkAppConnection(app: string, name: string): Promise<SavedAppConnection>;
  chooseAppCompany(app: string, name: string, company: string): Promise<AppConnection>;
  /** Forget a connection and its key. */
  removeAppConnection(app: string, name: string): Promise<void>;
  /**
   * Start the sign-in of an app that has no key to paste, and give its page to
   * open. Empty in the preview, which contacts nobody.
   */
  beginAppSignIn(connection: NewAppConnection): Promise<string>;
  /** Wait for the person in the browser. Null when it was cancelled. */
  finishAppSignIn(): Promise<SavedAppConnection | null>;
  cancelAppSignIn(): Promise<void>;
  /** Do a reading action once, to see what comes back. */
  tryAppAction(action: AppAction, vars: Record<string, string>): Promise<TriedAppAction>;
  /** Conversations with customers, those that wait for the person first
   * (v1.5.0). `find`: only those with these words in a name, the service or any
   * message. */
  listChats(most?: number, find?: string): Promise<Chat[]>;
  /** One of them with its newest messages. Null: it is gone. */
  openChat(id: string, most: number): Promise<OpenedChat | null>;
  /** The person looked at it. `newest` is the newest message that the page
   * showed: one that came meanwhile stays new. */
  chatSeen(id: string, newest?: number): Promise<void>;
  /** Answer by hand. The conversation then belongs to the person. */
  answerChat(id: string, text: string, file: string | null): Promise<void>;
  /** Take it over, or give it back to the workflows. Whether it changed. */
  setChatState(id: string, answers: ChatState): Promise<boolean>;
  deleteChat(id: string): Promise<boolean>;
  /** Fetch a file that came with a message, and open it or show its folder. */
  openChatFile(
    id: string,
    message: number,
    place: number,
    reveal: boolean,
  ): Promise<void>;
  /** How the collecting goes for each connection. */
  chatLines(): Promise<ChatLine[]>;
  /** The channels of a connection, for the choice in an automation. */
  chatRooms(app: string, account: string): Promise<ChatRoom[]>;
  /** Where Meta and Microsoft send messages to. Null: not set up. */
  messageReceiver(): Promise<ReceiverInfo | null>;
  /** The token is used once and kept nowhere. */
  setUpMessageReceiver(token: string): Promise<ReceiverInfo>;
  /** How many messages wait there. */
  checkMessageReceiver(): Promise<number>;
  removeMessageReceiver(): Promise<void>;
  /** Lists on websites that the person showed once (v1.2.0). */
  listWebsiteExports(): Promise<WebsiteExportInfo[]>;
  renameWebsiteExport(id: string, name: string): Promise<void>;
  /** Delete one, with its sign-in. */
  deleteWebsiteExport(id: string): Promise<void>;
  /** Read one now, for the person to look at. */
  runWebsiteExport(id: string): Promise<ReadOutcome>;
  cancelWebsiteExport(): Promise<void>;
  /** Save what was read as a table; null when the person cancelled. */
  saveWebsiteTable(
    name: string,
    columns: string[],
    rows: string[][],
  ): Promise<string | null>;
  /**
   * Open a website in a window of its own, to show a list in it: a new one by
   * its address, or a saved one again. `signIn`: only to sign in to that one.
   */
  startWebsiteShowing(
    address: string | null,
    id: string | null,
    signIn: boolean,
  ): Promise<WebsiteShowing>;
  /** How the showing is now; null when there is none. */
  websiteShowing(): Promise<ShowingNow | null>;
  websiteShowingAction(action: ShowingAction): Promise<void>;
  saveWebsiteExport(draft: WebsiteDraft): Promise<WebsiteExportInfo>;
  stopWebsiteShowing(): Promise<void>;
  /** Send the request of a step once, to see what comes back. */
  tryWebRequest(request: WebRequest, vars: Record<string, string>): Promise<WebAnswer>;
  /** Read an e-invoice in the editor: a pasted text, or a file in base64.
   * Without either, the sample that comes with the app. */
  tryInvoice(
    name: string,
    text: string,
    file: string | null,
    rules: InvoiceRules,
  ): Promise<TriedInvoice>;
  /** Make an e-invoice from sample data in the editor. Nothing is saved.
   * `hasLanguage`: the workflow has a language of the results, so its columns can
   * have names in every language. */
  tryNewInvoice(
    text: string,
    invoice: InvoiceWork,
    hasLanguage: boolean,
  ): Promise<TriedNew>;
  /** How many items a step with "Only new items" remembers. */
  seenItems(workflowId: string, nodeId: string): Promise<number>;
  /** Let every item count as new again; returns how many it remembered. */
  forgetItems(workflowId: string, nodeId: string): Promise<number>;
  /** Start Orchevia when the person signs in to this computer, or stop. */
  setStartAtLogin(enabled: boolean): Promise<void>;
  /** Quit the app (the only way out of background mode without a tray). */
  quitApp(): Promise<void>;
  /** Open one of Orchevia's own GitHub pages in the browser. */
  openExternalUrl(url: string): Promise<void>;
  /** Open a web or mail link the person clicked and confirmed. */
  openLink(url: string): Promise<void>;
  /**
   * Save text (a run report) where the person picks in the Save dialog. A
   * name that ends in `.html` makes a web page, any other one Markdown.
   * Resolves to the saved path, or null when they cancelled.
   */
  saveTextAs(suggestedName: string, text: string): Promise<string | null>;
  /** Ask GitHub for the latest release. */
  checkForUpdate(): Promise<UpdateCheck>;
  /** Announce a newer version once (Inbox + desktop when enabled). */
  recordUpdateNotice(version: string): Promise<boolean>;
  /** Download the signed `version`, replace this copy and restart. Only for
   * `DesktopInfo.inPlaceUpdates` copies with no workflow running. */
  installUpdate(version: string): Promise<void>;
  /** Save everything to one file the person picks; null when cancelled. */
  saveBackup(): Promise<string | null>;
  /** Pick and check a backup; null when cancelled. Changes nothing yet. */
  chooseBackup(automatic: boolean): Promise<BackupSummary | null>;
  discardBackup(): Promise<void>;
  /** Restart with the chosen backup. */
  restoreBackup(): Promise<void>;
  /** Why the database could not be opened; null in an app that has started. The
   * three below work only while there is such a problem. */
  startProblem(): Promise<StartProblem | null>;
  /** Check a copy from `StartProblem.copies`. Changes nothing yet. */
  chooseAutomaticCopy(name: string): Promise<BackupSummary>;
  startAgain(): Promise<void>;
  /** Set the damaged file aside and restart without workflows. */
  startEmpty(): Promise<void>;
  diagnosticsBundle(): Promise<string>;
  roleMapDefault(): Promise<Record<string, string>>;
  listTemplates(): Promise<{ builtin: WorkflowTemplate[]; user: WorkflowTemplate[] }>;
  saveUserTemplate(template: WorkflowTemplate): Promise<WorkflowTemplate>;
  saveWorkflowAsTemplate(
    workflowId: string,
    name: string,
    category?: string,
  ): Promise<WorkflowTemplate>;
  deleteUserTemplate(id: string): Promise<boolean>;
  exportTemplate(id: string, builtin: boolean): Promise<string>;
  importTemplate(json: string): Promise<WorkflowTemplate>;
  instantiateTemplate(
    id: string,
    builtin: boolean,
    roleMap?: Record<string, string>,
    source?: ChosenSource | null,
  ): Promise<InstantiationPreview>;
  generateWorkflow(
    profileId: string,
    goal: string,
    repo?: { dir?: string; branch?: string },
    assistance?: WorkflowAssistance,
    control?: GenerationControl,
    /** Ready actions of apps that share words with the goal: `likelyActions`. */
    likely?: readonly string[],
  ): Promise<GenerationPreview>;
  cancelGeneration(requestId: string): Promise<boolean>;
  markGenerationStatus(id: string, status: string): Promise<void>;
  listGenerations(limit?: number): Promise<StoredGeneration[]>;
  getProjectMemoryContext(repoDir?: string): Promise<ProjectMemoryContext>;
  /**
   * Suggest test/lint/build commands and conventions from the repository's
   * manifest files (package.json, Cargo.toml, Makefile, …). Reads only;
   * the browser preview has no file access and suggests nothing.
   */
  detectProjectCommands(repoDir: string): Promise<DetectedCommand[]>;
  saveProjectPreference(
    repoDir: string,
    field: string,
    value: Preference['value'],
    note: string,
  ): Promise<Preference>;
  listPreferences(): Promise<Preference[]>;
  savePreference(preference: Preference): Promise<Preference>;
  deletePreference(key: string): Promise<boolean>;
  resetMemory(): Promise<void>;
  exportMemory(): Promise<string>;
  importMemory(json: string): Promise<number>;
  observeEdits(observations: EditObservation[]): Promise<Preference[]>;
  // -- Run memory (v0.5.0) ---------------------------------------------------
  /** Every memory, most recently used first. */
  listMemories(): Promise<Memory[]>;
  /** A memory, its entries (oldest first) and what the next run receives. */
  getMemory(id: string): Promise<MemoryDetail | null>;
  /** Create (new id) or update a memory's name, summary and settings. */
  saveMemory(memory: Memory): Promise<Memory>;
  deleteMemory(id: string): Promise<boolean>;
  deleteMemoryEntry(memoryId: string, entryId: number): Promise<boolean>;
  /**
   * Add a finished run to a memory, created if the name is new. `entry` is
   * null when the run was already in it.
   */
  rememberRun(runId: string, memoryName: string): Promise<RememberedRun>;
  /** Fold older entries into the summary now with the memory's summarizer. */
  summarizeMemory(id: string, profileId?: string): Promise<Memory>;
  /**
   * Called when closing the window or the tray's Quit would stop running runs:
   * the app confirms, then quits with `quitApp` or calls `cancelQuit`. Returns
   * the unsubscribe. The browser preview never quits, so it never calls.
   */
  onQuitRequested(handler: (running: number) => void): () => void;
  cancelQuit(): Promise<void>;
}

/** What remembering a run did. */
export interface RememberedRun {
  memory: Memory;
  entry: MemoryEntry | null;
}

function isTauri(): boolean {
  return (
    typeof window !== 'undefined' &&
    ('__TAURI_INTERNALS__' in window || '__TAURI__' in window)
  );
}

/** Where this browser stands on the paired computer. */
export interface BrowserAlerts {
  enabled: boolean;
  /** Why the last alert did not arrive. */
  lastError: string | null;
}

/** Alerts that the computer sends to this browser itself. */
export interface DeviceAlertState {
  enabled: boolean;
  /** Why the last alert did not arrive. */
  lastError?: string | null;
  /** Why this browser cannot show alerts now, and what to do about it. */
  blocked?: string;
  /** Alerts work here after the person adds the app to the Home Screen. */
  needsApp?: boolean;
  /** Another computer that sends its alerts to this browser now. */
  elsewhere?: string;
}
export interface DeviceAlerts {
  read: () => Promise<DeviceAlertState>;
  /** Call it directly from a click: browsers only then ask the person. */
  turnOn: () => Promise<DeviceAlertState>;
  turnOff: () => Promise<DeviceAlertState>;
  /** The computer sends a sample approval to this browser. */
  test: () => Promise<void>;
}
export interface PairedBrowser {
  email: string;
  /** Missing when the computer is too old to send alerts to a browser. */
  alerts?: DeviceAlerts;
  /** What this browser may do. Older computers know only full control. */
  level?: AccessLevel;
  invoke: (
    cmd: string,
    args: Record<string, unknown>,
    progress?: GenerationControl['onProgress'],
  ) => Promise<unknown>;
  refreshDelayMs?: () => number;
  devices: () => void;
  recover: () => Promise<void>;
  dismiss: () => Promise<void>;
  status: () => string;
  subscribe: (changed: () => void) => () => void;
  device: string;
  scope: string;
}
let paired: PairedBrowser | null = null;
export function pairedBrowser(): PairedBrowser | null {
  return paired;
}
/** Whether a view that looks again and again may do so now; `last` is when it did
 * before. None while nobody can see the page. In a paired browser every look goes
 * through the service: fewer when little of the day's allowance is left. */
export function mayRefresh(last: number): boolean {
  if (document.hidden) return false;
  return paired === null || Date.now() - last >= (paired.refreshDelayMs?.() ?? 0);
}
/** Look again every `every` milliseconds while somebody can see the page, and at
 * once when they come back to it. Returns how it stops. */
export function lookAgain(look: () => void, every: number): () => void {
  let last = Date.now();
  const again = (): void => {
    if (!mayRefresh(last)) return;
    last = Date.now();
    look();
  };
  const timer = setInterval(again, every);
  document.addEventListener('visibilitychange', again);
  return () => {
    clearInterval(timer);
    document.removeEventListener('visibilitychange', again);
  };
}
/** What this window may do. The desktop app itself may do everything. */
export function accessLevel(): AccessLevel {
  return paired?.level ?? 'full';
}
/** Whether to offer changes to workflows, agents, automations and settings. */
export function mayEdit(): boolean {
  return accessLevel() === 'full';
}
/** Whether to offer starting, cancelling and approving runs. */
export function mayRun(): boolean {
  return accessLevel() !== 'view';
}
export function usePairedComputer(browser: PairedBrowser): void {
  paired = browser;
  cached = new TauriBackend();
}
class TauriBackend implements Backend {
  workspaceAction(action: WorkspaceAction): Promise<WorkspaceView> {
    return this.invoke('workspace_action', { action });
  }
  workspacePreview(workflowId: string): Promise<SharePreview> {
    return this.invoke('workspace_preview', { workflowId });
  }
  private async invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
    if (paired) {
      const level = accessLevel();
      // A copy goes to the device of the browser. For a file the page asks the
      // computer to read it, and the computer checks that.
      if (!['save_text_as', 'save_run_file'].includes(cmd) && !levelAllows(level, cmd))
        throw new Error(
          `This browser is set to “${accessLabel(level)}”, which does not include this. Change it in Connected devices on the computer.`,
        );
      return (await paired.invoke(cmd, args ?? {})) as T;
    }
    const { invoke } = await import('@tauri-apps/api/core');
    return invoke<T>(cmd, args);
  }

  encodeWorkflowDocument(workflow: Workflow): Promise<DocumentSession> {
    return this.invoke('encode_workflow_document', { workflow });
  }
  decodeWorkflowDocument(
    json: string,
    base?: Workflow,
    nodeIds?: Record<string, string>,
  ): Promise<Workflow> {
    return this.invoke('decode_workflow_document', { json, base, nodeIds });
  }
  listProjectFiles(folder: string): Promise<ProjectFolder> {
    return this.invoke('list_project_files', { folder });
  }
  readProjectFile(folder: string, file: string): Promise<ProjectFileContent> {
    return this.invoke('read_project_file', { folder, file });
  }
  linkProjectFile(
    workflowId: string,
    folder: string,
    file: string,
    stamp: string,
  ): Promise<void> {
    return this.invoke('link_project_file', { workflowId, folder, file, stamp });
  }
  projectFileLink(workflowId: string): Promise<ProjectLink | null> {
    return this.invoke('project_file_link', { workflowId });
  }
  previewProjectSave(
    workflowId: string,
    folder: string,
    file: string,
  ): Promise<ProjectSave> {
    return this.invoke('preview_project_save', { workflowId, folder, file });
  }
  saveProjectFile(
    workflowId: string,
    folder: string,
    file: string,
    stamp: string,
  ): Promise<void> {
    return this.invoke('save_project_file', { workflowId, folder, file, stamp });
  }
  takeProjectFile(
    workflow: Workflow,
    expectedUpdatedAt: string,
    copy: Workflow | null,
    { folder, file }: ProjectLink,
    stamp: string,
  ): Promise<ProjectTaken> {
    return this.invoke('take_project_file', {
      workflow,
      expectedUpdatedAt,
      copy,
      folder,
      file,
      stamp,
    });
  }
  listWorkflows(): Promise<StoredWorkflow[]> {
    return this.invoke('list_workflows');
  }
  getWorkflow(id: string): Promise<StoredWorkflow | null> {
    return this.invoke('get_workflow', { id });
  }
  saveWorkflow(
    workflow: Workflow,
    expectedUpdatedAt?: string,
    copyOf?: string,
    reason?: ReplaceReason,
  ): Promise<StoredWorkflow> {
    return this.invoke('save_workflow', {
      workflow,
      expectedUpdatedAt,
      ...(copyOf === undefined ? {} : { copyOf }),
      ...(reason === undefined ? {} : { reason }),
    });
  }
  listWorkflowVersions(workflowId: string): Promise<WorkflowVersion[]> {
    return this.invoke('list_workflow_versions', { workflowId });
  }
  getWorkflowVersion(
    workflowId: string,
    versionId: number,
  ): Promise<WorkflowVersionContent | null> {
    return this.invoke('get_workflow_version', { workflowId, versionId });
  }
  deleteWorkflow(id: string): Promise<boolean> {
    return this.invoke('delete_workflow', { id });
  }
  validateWorkflow(workflow: Workflow): Promise<ValidationIssue[]> {
    return this.invoke('validate_workflow_cmd', { workflow });
  }
  checkDraftResources(
    repoDir: string,
    resources: DraftResource[],
  ): Promise<ResourceState[]> {
    return this.invoke('check_draft_resources', { repoDir, resources });
  }
  detectTools(): Promise<ToolStatus[]> {
    return this.invoke('detect_tools');
  }
  inspectAgentExecutable(adapter: AdapterKind, executable: string): Promise<ToolStatus> {
    return this.invoke('inspect_agent_executable', { adapter, executable });
  }
  runWorkflow(
    workflowId: string,
    inputs?: Record<string, string>,
    options?: RunOptions,
    updatedAt?: string,
    rehearsed?: string,
  ): Promise<{ runId: string }> {
    return this.invoke('run_workflow', {
      workflowId,
      inputs: inputs ?? {},
      options: options ?? {},
      updatedAt: updatedAt ?? null,
      // Only sent when it is used: a browser refuses names it does not know.
      ...(rehearsed !== undefined && { rehearsed }),
    });
  }
  doOnce(workflow: Workflow): Promise<{ runId: string }> {
    return this.invoke('do_once', { workflow });
  }
  goOnWithRun(
    runId: string,
    changed: boolean,
    requestId: string,
    updatedAt?: string,
  ): Promise<{ runId: string }> {
    return this.invoke('go_on_with_run', {
      runId,
      changed,
      requestId,
      updatedAt: updatedAt ?? null,
    });
  }
  goOnWithWords(
    runId: string,
    nodeId: string,
    words: string,
    requestId: string,
  ): Promise<{ runId: string }> {
    return this.invoke('go_on_with_words', { runId, nodeId, words, requestId });
  }
  waysOn(runId: string): Promise<WaysOn> {
    return this.invoke('ways_on', { runId });
  }

  approvalHabit(runId: string): Promise<ApprovalHabit | null> {
    return this.invoke('approval_habit', { runId });
  }

  letApprovalPass(runId: string, nodeId: string): Promise<Standing> {
    return this.invoke('let_approval_pass', { runId, nodeId });
  }

  askAgain(workflowId: string, nodeId: string): Promise<void> {
    return this.invoke('ask_again', { workflowId, nodeId });
  }

  standingApprovals(workflowId: string): Promise<Standing[]> {
    return this.invoke('standing_approvals', { workflowId });
  }

  runDefinitions(runId: string): Promise<Workflow[]> {
    return this.invoke('run_definitions', { runId });
  }
  previewRecovery(runId: string): Promise<RecoveryPlan> {
    return this.invoke('preview_recovery', { runId });
  }
  recoverRun(
    runId: string,
    choices: Record<string, RecoveryChoice>,
    fingerprint: string,
    requestId: string,
  ): Promise<{ runId: string }> {
    return this.invoke('recover_run', { runId, choices, fingerprint, requestId });
  }
  continueSpendRun(
    runId: string,
    expectedPauseId: number,
    limit?: number,
  ): Promise<void> {
    return this.invoke('continue_spend_run', {
      runId,
      expectedPauseId,
      limit: limit ?? null,
    });
  }
  continueUsageRun(
    runId: string,
    expectedPauseId: number,
    extension?: number,
  ): Promise<void> {
    return this.invoke('continue_usage_run', {
      runId,
      expectedPauseId,
      extension: extension ?? null,
    });
  }
  submitStepFeedback(
    runId: string,
    nodeId: string,
    text: string,
    resultId?: number,
  ): Promise<RunFeedback> {
    return this.invoke('submit_step_feedback', {
      runId,
      nodeId,
      resultId: resultId ?? null,
      text,
    });
  }
  listRunFeedback(runId: string): Promise<RunFeedback[]> {
    return this.invoke('list_run_feedback', { runId });
  }
  continueFeedbackRun(runId: string, expectedPauseId: number): Promise<void> {
    return this.invoke('continue_feedback_run', { runId, expectedPauseId });
  }
  answerQuestions(runId: string, resultId: number, answers: Answer[]): Promise<void> {
    return this.invoke('answer_step_questions', { runId, resultId, answers });
  }
  budgetStatus(): Promise<BudgetStatus> {
    return this.invoke('budget_status');
  }
  usageSummary(filter?: UsageFilter): Promise<UsageSummary> {
    return this.invoke('usage_summary', { filter: filter ?? null });
  }
  runStamps(since: string): Promise<RunStamp[]> {
    return this.invoke('run_stamps', { since });
  }
  adapterCapabilities(): Promise<AdapterCapabilities[]> {
    return this.invoke('adapter_capabilities');
  }
  cancelRun(runId: string): Promise<boolean> {
    return this.invoke('cancel_run', { runId });
  }
  approveRun(
    runId: string,
    approved: boolean,
    note?: string,
    expectedApprovalId?: number,
    reviewed?: Reviewed,
  ): Promise<void> {
    return this.invoke('approve_run', {
      runId,
      approved,
      note: note ?? null,
      expectedApprovalId: expectedApprovalId ?? null,
      // A desktop before 1.2.0 knows no such value.
      ...(reviewed !== undefined && { reviewed }),
    });
  }
  lookAgain(runId: string, approvalId: number): Promise<ExactApproval> {
    return this.invoke('look_again', { runId, approvalId });
  }
  checkWords(runId: string, approvalId: number, edit: ExactEdit): Promise<TextCheck[]> {
    return this.invoke('check_words', { runId, approvalId, edit });
  }
  checkNewVersion(runId: string, approvalId: number): Promise<void> {
    return this.invoke('check_new_version', { runId, approvalId });
  }
  listOutsideActions(which: WhichActions): Promise<OutsideAction[]> {
    return this.invoke('list_outside_actions', { which });
  }
  settleOutsideAction(id: number, happened: boolean): Promise<OutsideAction> {
    return this.invoke('settle_outside_action', { id, happened });
  }
  makeRoutine(workflowId: string, wish: RoutineWish): Promise<MadeRoutine> {
    return this.invoke('make_routine', { workflowId, wish });
  }
  openRoutine(file: string): Promise<OpenedRoutine> {
    return this.invoke('open_routine', { file });
  }
  tryRoutine(file: string): Promise<RoutineProof> {
    return this.invoke('try_routine', { file });
  }
  addRoutine(file: string): Promise<StoredWorkflow> {
    return this.invoke('add_routine', { file });
  }
  addTemplateSamples(workflowId: string, templateId: string): Promise<number> {
    return this.invoke('add_template_samples', { workflowId, templateId });
  }
  tryTemplateSample(templateId: string): Promise<TriedSample> {
    return this.invoke('try_template_sample', { templateId });
  }
  routineFile(workflowId: string): Promise<string | null> {
    return this.invoke('routine_file', { workflowId });
  }
  exampleWords(id: string): Promise<MadeUpWord[]> {
    return this.invoke('example_words', { id });
  }
  makeUpExample(id: string, name: string, words: MadeUpWord[]): Promise<Example> {
    return this.invoke('make_up_example', { id, name, words });
  }
  async importReport(workflowId: string): Promise<ImportReport | null> {
    return readReport(await this.invoke('get_import_report', { workflowId }));
  }
  saveImportReport(workflowId: string, report: ImportReport): Promise<void> {
    return this.invoke('save_import_report', { workflowId, report });
  }
  listExamples(workflowId: string): Promise<Example[]> {
    return this.invoke('list_examples', { workflowId });
  }

  aiMarks(): Promise<Record<string, string>> {
    return this.invoke('ai_marks');
  }
  keepExample(runId: string): Promise<Example> {
    return this.invoke('keep_example', { runId });
  }
  saveExample(example: Example): Promise<Example> {
    return this.invoke('save_example', { example });
  }
  deleteExample(id: string): Promise<boolean> {
    return this.invoke('delete_example', { id });
  }
  startTrial(
    workflow: Workflow,
    before: Workflow | null,
    examples: string[],
    allowed: Allowed,
    contender?: Contender,
  ): Promise<Trial> {
    return this.invoke('start_trial', {
      workflow,
      before,
      examples,
      allowed,
      contender: contender ?? null,
    });
  }
  allowTrial(trialId: string, allowed: Allowed): Promise<Trial> {
    return this.invoke('allow_trial', { trialId, allowed });
  }
  stopTrial(trialId: string): Promise<Trial | null> {
    return this.invoke('stop_trial', { trialId });
  }
  getTrial(trialId: string): Promise<Trial | null> {
    return this.invoke('get_trial', { trialId });
  }
  listTrials(workflowId: string): Promise<Trial[]> {
    return this.invoke('list_trials', { workflowId });
  }
  judgeCase(trialId: string, exampleId: string, judged: Judged | null): Promise<Trial> {
    return this.invoke('judge_case', { trialId, exampleId, judged });
  }
  acceptCase(trialId: string, exampleId: string): Promise<Example> {
    return this.invoke('accept_case', { trialId, exampleId });
  }
  listAssistants(): Promise<Assistants> {
    return this.invoke('list_assistants');
  }
  setUpAssistant(plan: AssistantSetUp): Promise<AssistantView> {
    return this.invoke('set_up_assistant', { plan });
  }
  saveBusinessKnowledge(
    business: Business,
    id: string | null,
    extra: string,
  ): Promise<Assistants> {
    return this.invoke('save_business_knowledge', { business, id, extra });
  }
  lookAtTable(path: string): Promise<SeenColumn[]> {
    return this.invoke('look_at_table', { path });
  }
  chooseAssistantTable(chosen: ChosenTable): Promise<Assistants> {
    return this.invoke('choose_assistant_table', { chosen });
  }
  pauseAssistant(id: string, paused: boolean): Promise<AssistantChanged> {
    return this.invoke('pause_assistant', { id, paused });
  }
  removeAssistant(id: string, keepWorkflows: boolean): Promise<Assistants> {
    return this.invoke('remove_assistant', { id, keepWorkflows });
  }
  giveAssistantTask(
    id: string,
    task: string,
    files: string[],
  ): Promise<{ runId: string }> {
    return this.invoke('give_assistant_task', { id, task, files });
  }
  alongsideTerms(plan: AlongsidePlan): Promise<AlongsideTerms> {
    return this.invoke('alongside_terms', { plan });
  }
  startAlongside(
    plan: AlongsidePlan,
    fingerprint: string,
    keep: boolean,
  ): Promise<Glance> {
    return this.invoke('start_alongside', { plan, fingerprint, keep });
  }
  listAlongside(): Promise<Glance[]> {
    return this.invoke('list_alongside');
  }
  getAlongside(id: string): Promise<AlongsideView | null> {
    return this.invoke('get_alongside', { id });
  }
  answerAlongside(id: string, itemId: string, say: Say): Promise<ItemView> {
    return this.invoke('answer_alongside', { id, itemId, say });
  }
  keepAlongsideExample(id: string, itemId: string): Promise<Example> {
    return this.invoke('keep_alongside_example', { id, itemId });
  }
  pasteAlongside(id: string, text: string): Promise<Glance> {
    return this.invoke('paste_alongside', { id, text });
  }
  stopAlongside(id: string): Promise<Glance> {
    return this.invoke('stop_alongside', { id });
  }
  discardAlongside(id: string): Promise<boolean> {
    return this.invoke('discard_alongside', { id });
  }
  handOverAlongside(id: string, watcherId: string, work: boolean): Promise<Glance> {
    return this.invoke('hand_over_alongside', { id, watcherId, work });
  }
  listWaitingRecords(): Promise<RecordsWaiting[]> {
    return this.invoke('list_waiting_records');
  }
  reviewRecords(place: string): Promise<RecordReview> {
    return this.invoke('review_records', { place });
  }
  checkRecord(id: number, values: Typed): Promise<RecordCheck> {
    return this.invoke('check_record', { id, values });
  }
  decideRecords(decisions: RecordDecision[]): Promise<RecordDecided[]> {
    return this.invoke('decide_records', { decisions });
  }
  getRun(runId: string): Promise<StoredRun | null> {
    return this.invoke('get_run', { runId });
  }
  getRunWorkflow(runId: string): Promise<Workflow | null> {
    return this.invoke('get_run_workflow', { runId });
  }
  listRuns(limit = 50): Promise<StoredRun[]> {
    return this.invoke('list_runs', { limit });
  }
  listActiveRuns(): Promise<StoredRun[]> {
    return this.invoke('list_active_runs');
  }
  searchRuns(filter: RunFilter): Promise<StoredRun[]> {
    return this.invoke('search_runs', { filter });
  }
  listSharedReports(): Promise<SharedReports> {
    return this.invoke('list_shared_reports');
  }
  shareRunReport(runId: string, resultId: number, days: number): Promise<SharedReport> {
    return this.invoke('share_run_report', { runId, resultId, days });
  }
  deleteSharedReport(id: string): Promise<void> {
    return this.invoke('delete_shared_report', { id });
  }
  getRunResults(runId: string): Promise<StoredNodeResult[]> {
    return this.invoke('get_run_results', { runId });
  }
  workspaceRoot(): Promise<string> {
    return this.invoke('workspace_root');
  }
  listRunFiles(runId: string): Promise<RunFiles> {
    return this.invoke('list_run_files', { runId });
  }

  listChangedFiles(runId: string): Promise<RunFiles> {
    return this.invoke('list_changed_files', { runId });
  }
  runChanges(runId: string): Promise<RunChanges> {
    return this.invoke('run_changes', { runId });
  }
  runEvidence(runId: string): Promise<RunEvidence> {
    return this.invoke('run_evidence', { runId });
  }
  whatIf(request: WhatIfRequest): Promise<WhatIf> {
    return this.invoke('what_if', { request });
  }
  whatItBrought(request: BenefitRequest): Promise<Benefit> {
    return this.invoke('what_it_brought', { request });
  }
  listPilots(): Promise<Pilot[]> {
    return this.invoke('list_pilots');
  }
  pilotResult(id: string): Promise<PilotResult> {
    return this.invoke('pilot_result', { id });
  }
  changePilot(change: PilotChange): Promise<Pilot | null> {
    return this.invoke('change_pilot', { change });
  }
  getAdvice(): Promise<AdvisorState> {
    return this.invoke('get_advice');
  }
  advisorEvidence(task: string): Promise<AdvisorEvidence[]> {
    return this.invoke('advisor_evidence', { task });
  }
  lookWithAdvisor(place: AdvisorPlace, keep: boolean): Promise<AdvisorLooked> {
    return this.invoke('look_with_advisor', { place, keep });
  }
  stopAdvisor(): Promise<boolean> {
    return this.invoke('stop_advisor');
  }
  changeAdvice(change: AdvisorChange): Promise<AdvisorState> {
    return this.invoke('change_advice', { change });
  }
  forgetAdvice(): Promise<AdvisorState> {
    return this.invoke('forget_advice');
  }
  splitProcess(text: string): Promise<Split> {
    return this.invoke('split_process', { text });
  }
  readProcessDocument(path: string): Promise<string> {
    return this.invoke('read_process_document', { path });
  }
  splitProcessWithAi(profileId: string, text: string, to: string): Promise<Split> {
    return this.invoke('split_process_with_ai', { ask: { profileId, text, to } });
  }
  lookAtEvidenceAgain(runId: string): Promise<RunEvidence> {
    return this.invoke('look_at_evidence_again', { runId });
  }
  findPrivateText(text: string, known: PrivateText[]): Promise<PrivateText[]> {
    return this.invoke('find_private_text', { text, known });
  }
  putFilesBack(runId: string, files: ChosenFile[], again: boolean): Promise<RunChanges> {
    return this.invoke('put_files_back', { runId, files, again });
  }
  undoSpace(): Promise<number> {
    return this.invoke('undo_space');
  }
  readRunFile(runId: string, path: string): Promise<RunFilePreview> {
    return this.invoke('read_run_file', { runId, path });
  }
  openRunFile(runId: string, path: string, reveal: boolean): Promise<void> {
    return this.invoke('open_run_file', { runId, path, reveal });
  }
  saveRunFile(runId: string, path: string): Promise<string | null> {
    return this.invoke('save_run_file', { runId, path });
  }

  removeRunWorktree(runId: string, ignoredToo: boolean): Promise<WorktreeRemoval> {
    return this.invoke('remove_run_worktree', { runId, ignoredToo });
  }
  openRunWorktree(runId: string): Promise<void> {
    return this.invoke('open_run_worktree', { runId });
  }
  runWorktreeFolders(runId: string | null, workflowId?: string): Promise<string[]> {
    return this.invoke('run_worktree_folders', {
      runId,
      workflowId: workflowId ?? null,
    });
  }
  leftBehind(): Promise<LeftBehind[]> {
    return this.invoke('left_behind');
  }
  lookAtLeftBehind(path: string): Promise<LookedAt> {
    return this.invoke('look_at_left_behind', { path });
  }
  removeLeftBehind(path: string): Promise<WorktreeRemoval> {
    return this.invoke('remove_left_behind', { path });
  }
  openLeftBehind(path: string): Promise<void> {
    return this.invoke('open_left_behind', { path });
  }
  deleteRun(runId: string): Promise<boolean> {
    return this.invoke('delete_run', { runId });
  }
  clearFinishedRuns(): Promise<{ removed: number; kept: number }> {
    return this.invoke('clear_finished_runs');
  }
  previewCommand(executable: string, args: string[]): Promise<string> {
    return this.invoke('preview_command', { executable, args });
  }
  listAdapters(): Promise<AdapterInfo[]> {
    return this.invoke('list_adapters');
  }
  listAgentProfiles(): Promise<AgentProfile[]> {
    return this.invoke('list_agent_profiles');
  }
  listAgentSkills(adapter: AdapterKind, workingDir?: string): Promise<AgentSkillInfo[]> {
    return this.invoke('list_agent_skills', { adapter, workingDir });
  }
  verifyAgentSpeed(adapter: AdapterKind, model: string): Promise<void> {
    return this.invoke('verify_agent_speed', { adapter, model });
  }
  saveAgentProfile(profile: AgentProfile): Promise<AgentProfile> {
    return this.invoke('save_agent_profile', { profile });
  }
  deleteAgentProfile(id: string): Promise<boolean> {
    return this.invoke('delete_agent_profile', { id });
  }
  previewAgentCommand(
    profileId: string,
    promptTemplate: string,
    workingDir?: string,
  ): Promise<{
    executable: string;
    args: string[];
    preview: string;
    referencedVariables: string[];
  }> {
    return this.invoke('preview_agent_command', {
      profileId,
      promptTemplate,
      workingDir,
    });
  }
  checkAgentSetup(profileId: string): Promise<SetupCheckReport> {
    return this.invoke('check_agent_setup', { profileId });
  }
  detectAgentAbilities(adapter: 'claude' | 'codex'): Promise<HostAbilities> {
    return this.invoke('detect_agent_abilities', { adapter });
  }
  scanWorkSignals(options: ScanOptions): Promise<WorkSignals> {
    return this.invoke('scan_work_signals', { options });
  }
  findRepeatedWork(source: RepeatSource): Promise<RepeatedWork | null> {
    return this.invoke('find_repeated_work', { source });
  }
  listKnownFolders(limit = 20): Promise<string[]> {
    return this.invoke('list_known_folders', { limit });
  }
  listCustomModels(adapter: string): Promise<string[]> {
    return this.invoke('list_custom_models', { adapter });
  }
  saveCustomModels(adapter: string, models: string[]): Promise<string[]> {
    return this.invoke('save_custom_models', { adapter, models });
  }
  gitCurrentBranch(workingDir: string): Promise<string> {
    return this.invoke('git_current_branch', { workingDir });
  }
  gitBranches(workingDir: string): Promise<{ current: string; branches: string[] }> {
    return this.invoke('git_branches', { workingDir });
  }
  listMcpServers(): Promise<McpServerConfig[]> {
    return this.invoke('list_mcp_servers');
  }
  saveMcpServer(
    server: McpServerConfig,
    expected?: McpServerConfig,
  ): Promise<McpServerConfig> {
    return this.invoke('save_mcp_server', { server, ...(expected && { expected }) });
  }
  deleteMcpServer(id: string): Promise<boolean> {
    return this.invoke('delete_mcp_server', { id });
  }
  mcpCheckServer(serverId: string): Promise<McpCheckReport> {
    return this.invoke('mcp_check_server', { serverId });
  }
  cancelMcpCheck(serverId: string): Promise<boolean> {
    return this.invoke('cancel_mcp_check', { serverId });
  }
  mcpListTools(serverId: string): Promise<McpToolInfo[]> {
    return this.invoke('mcp_list_tools', { serverId });
  }
  rememberedMcpTools(): Promise<Record<string, RememberedTools>> {
    return this.invoke('remembered_mcp_tools');
  }
  mcpEnvPresent(names: string[]): Promise<{ name: string; present: boolean }[]> {
    return this.invoke('mcp_env_present', { names });
  }
  githubState(): Promise<GitHubState> {
    return this.invoke('github_state');
  }
  listSchedules(): Promise<Schedule[]> {
    return this.invoke('list_schedules');
  }
  saveSchedule(schedule: Schedule, expected?: Schedule): Promise<Schedule> {
    return this.invoke('save_schedule', { schedule, ...(expected && { expected }) });
  }
  deleteSchedule(id: string): Promise<boolean> {
    return this.invoke('delete_schedule', { id });
  }
  fireScheduleNow(id: string): Promise<{ runId: string }> {
    return this.invoke('fire_schedule_now', { id });
  }
  schedulePreview(kind: ScheduleKind, timezone: string, count = 3): Promise<string[]> {
    return this.invoke('schedule_preview', { kind, timezone, count });
  }
  listWatchers(): Promise<Watcher[]> {
    return this.invoke('list_watchers');
  }
  saveWatcher(watcher: Watcher, expected?: Watcher): Promise<Watcher> {
    return this.invoke('save_watcher', { watcher, ...(expected && { expected }) });
  }
  watcherScopeIssues(watcher: Watcher): Promise<string[]> {
    return this.invoke('watcher_scope_issues', { watcher });
  }
  tryWatcher(watcher: Watcher): Promise<WatchLook> {
    return this.invoke('try_watcher', { watcher });
  }
  deleteWatcher(id: string): Promise<boolean> {
    return this.invoke('delete_watcher', { id });
  }
  lookForNew(kind: PlaceKind, place: string): Promise<Looked> {
    return this.invoke('look_for_new', { kind, place });
  }
  listLookouts(): Promise<Lookout[]> {
    return this.invoke('list_lookouts');
  }
  forgetLookout(kind: PlaceKind, place: string): Promise<void> {
    return this.invoke('forget_lookout', { kind, place });
  }
  repeatLookout(kind: PlaceKind, place: string): Promise<Repeat> {
    return this.invoke('repeat_lookout', { kind, place });
  }
  missedByWatcher(id: string): Promise<Missed> {
    return this.invoke('missed_by_watcher', { id });
  }
  resumeWatcher(id: string, tell: boolean, expected?: Watcher): Promise<Watcher> {
    return this.invoke('resume_watcher', { id, tell, expected });
  }
  workflowRisks(workflow: Workflow): Promise<RiskCategory[]> {
    return this.invoke('workflow_risks', { workflow });
  }
  preflight(
    workflow: Workflow,
    by: Starter,
    programs: boolean,
  ): Promise<PreflightReport> {
    return this.invoke('preflight', { workflow, by, programs });
  }
  preflightSaved(
    workflowId: string,
    automation?: { schedule: string } | { watcher: string },
  ): Promise<PreflightReport> {
    return this.invoke('preflight_saved', {
      workflowId,
      scheduleId: automation && 'schedule' in automation ? automation.schedule : null,
      watcherId: automation && 'watcher' in automation ? automation.watcher : null,
    });
  }
  preflightConnect(workflow: Workflow, by: Starter, seen: string[]): Promise<Finding[]> {
    return this.invoke('preflight_connect', { workflow, by, seen });
  }
  startWarnings(): Promise<StartWarning[]> {
    return this.invoke('start_warnings', {});
  }
  otherAis(): Promise<OtherAis> {
    return this.invoke('other_ais');
  }
  switchOtherAi(workflowId: string, on: boolean): Promise<OtherAis> {
    return this.invoke('switch_other_ai', { workflowId, on });
  }
  saveOtherAiLimit(perDay: number): Promise<OtherAis> {
    return this.invoke('save_other_ai_limit', { perDay });
  }
  privacySettings(): Promise<PrivacySettings> {
    return this.invoke('privacy_settings');
  }
  savePrivacyDefault(privacy: Privacy): Promise<void> {
    return this.invoke('save_privacy_default', { privacy });
  }
  ownHiddenWords(): Promise<string[]> {
    return this.invoke('own_hidden_words');
  }
  saveOwnHiddenWords(words: string[]): Promise<string[]> {
    return this.invoke('save_own_hidden_words', { words });
  }
  previewAiText(
    workflow: Workflow,
    nodeId: string,
    inputs: Record<string, string>,
  ): Promise<AiPreview> {
    return this.invoke('preview_ai_text', { workflow, nodeId, inputs });
  }
  previewHiddenValues(
    workflow: Workflow,
    nodeId: string,
    inputs: Record<string, string>,
  ): Promise<Hidden[]> {
    return this.invoke('preview_hidden_values', { workflow, nodeId, inputs });
  }
  sentToAi(runId: string, resultId: number): Promise<SentText[]> {
    return this.invoke('sent_to_ai', { runId, resultId });
  }
  hiddenFromAi(runId: string, resultId: number): Promise<Hidden[]> {
    return this.invoke('hidden_from_ai', { runId, resultId });
  }
  getRunFindings(runId: string): Promise<GroupedFinding[]> {
    return this.invoke('get_run_findings', { runId });
  }
  listNotifications(limit = 50, unreadOnly = false): Promise<Notification[]> {
    return this.invoke('list_notifications', { limit, unreadOnly });
  }
  markNotificationRead(id: number): Promise<void> {
    return this.invoke('mark_notification_read', { id });
  }
  markAllNotificationsRead(): Promise<void> {
    return this.invoke('mark_all_notifications_read');
  }
  getNotificationPrefs(): Promise<NotificationPrefs> {
    return this.invoke('get_notification_prefs');
  }
  setNotificationPrefs(prefs: NotificationPrefs): Promise<void> {
    return this.invoke('set_notification_prefs', { prefs });
  }
  getSetting(key: string): Promise<string | null> {
    return this.invoke('get_setting', { key });
  }
  setSetting(key: string, value: string): Promise<void> {
    return this.invoke('set_setting', { key, value });
  }
  desktopInfo(): Promise<DesktopInfo> {
    return this.invoke('desktop_info');
  }
  listBrowserActivity(browser: string | null, limit: number): Promise<BrowserActivity[]> {
    return this.invoke('list_browser_activity', { browser, limit });
  }
  listAlertChannels(): Promise<AlertChannel[]> {
    return this.invoke('list_alert_channels');
  }
  saveAlertChannel(
    channel: AlertChannel,
    address: AlertAddress | null,
  ): Promise<AlertChannel> {
    return this.invoke('save_alert_channel', { channel, address });
  }
  deleteAlertChannel(id: string): Promise<void> {
    return this.invoke('delete_alert_channel', { id });
  }
  testAlertChannel(id: string): Promise<void> {
    return this.invoke('test_alert_channel', { id });
  }
  findServices(query: string): Promise<ServiceInfo[]> {
    return this.invoke('find_services', { query });
  }
  openService(source: string, query: string): Promise<FoundActions> {
    return this.invoke('open_service', { source, query });
  }
  serviceAction(source: string, id: string, asked: boolean): Promise<ActionForm | null> {
    return this.invoke('service_action', { source, id, asked });
  }
  findRegistryApps(query: string): Promise<RegistryApp[]> {
    return this.invoke('find_registry_apps', { query });
  }
  listAiModels(connection: AiConnection): Promise<AiModel[]> {
    return this.invoke('list_ai_models', { connection });
  }
  lookUpAgent(connection: AiConnection): Promise<AgentCard> {
    return this.invoke('look_up_agent', { connection });
  }
  findLocalAi(): Promise<LocalAi[]> {
    return this.invoke('find_local_ai');
  }
  listKeys(): Promise<KeyInfo[]> {
    return this.invoke('list_keys');
  }
  saveKey(name: string, value: string | null, hosts: string[]): Promise<KeyInfo> {
    return this.invoke('save_key', { name, value, hosts });
  }
  allowKeyHost(name: string, host: string): Promise<KeyInfo> {
    return this.invoke('allow_key_host', { name, host });
  }
  deleteKey(name: string): Promise<void> {
    return this.invoke('delete_key', { name });
  }
  outlookSetup(): Promise<OutlookSetup> {
    return this.invoke('outlook_setup');
  }
  saveOutlookApp(own: OutlookApp): Promise<OutlookSetup> {
    return this.invoke('save_outlook_app', { own });
  }
  listOutlookAccounts(): Promise<OutlookAccount[]> {
    return this.invoke('list_outlook_accounts');
  }
  beginOutlookSignIn(account?: string, more?: string[]): Promise<string> {
    return this.invoke('begin_outlook_sign_in', {
      account: account ?? null,
      more: more ?? null,
    });
  }
  finishOutlookSignIn(): Promise<OutlookAccount | null> {
    return this.invoke('finish_outlook_sign_in');
  }
  cancelOutlookSignIn(): Promise<void> {
    return this.invoke('cancel_outlook_sign_in');
  }
  checkOutlookAccount(id: string): Promise<OutlookAccount> {
    return this.invoke('check_outlook_account', { id });
  }
  disconnectOutlookAccount(id: string): Promise<void> {
    return this.invoke('disconnect_outlook_account', { id });
  }
  listOutlookFolders(id: string): Promise<OutlookFolder[]> {
    return this.invoke('list_outlook_folders', { id });
  }
  lookAtReplyDraft(runId: string, resultId: number): Promise<DraftNow> {
    return this.invoke('look_at_reply_draft', { runId, resultId });
  }
  listAppConnections(): Promise<AppConnection[]> {
    return this.invoke('list_app_connections');
  }
  saveAppConnection(connection: NewAppConnection): Promise<SavedAppConnection> {
    return this.invoke('save_app_connection', { connection });
  }
  checkAppConnection(app: string, name: string): Promise<SavedAppConnection> {
    return this.invoke('check_app_connection', { app, name });
  }
  chooseAppCompany(app: string, name: string, company: string): Promise<AppConnection> {
    return this.invoke('choose_app_company', { app, name, company });
  }
  removeAppConnection(app: string, name: string): Promise<void> {
    return this.invoke('remove_app_connection', { app, name });
  }
  beginAppSignIn(connection: NewAppConnection): Promise<string> {
    return this.invoke('begin_app_sign_in', { connection });
  }
  finishAppSignIn(): Promise<SavedAppConnection | null> {
    return this.invoke('finish_app_sign_in');
  }
  cancelAppSignIn(): Promise<void> {
    return this.invoke('cancel_app_sign_in');
  }
  tryAppAction(action: AppAction, vars: Record<string, string>): Promise<TriedAppAction> {
    return this.invoke('try_app_action', { action, vars });
  }
  listChats(most?: number, find?: string): Promise<Chat[]> {
    return this.invoke('list_chats', { most: most ?? null, find: find ?? null });
  }
  openChat(id: string, most: number): Promise<OpenedChat | null> {
    return this.invoke('open_chat', { id, most });
  }
  chatSeen(id: string, newest?: number): Promise<void> {
    return this.invoke('chat_seen', { id, newest: newest ?? null });
  }
  answerChat(id: string, text: string, file: string | null): Promise<void> {
    return this.invoke('answer_chat', { id, text, file });
  }
  setChatState(id: string, answers: ChatState): Promise<boolean> {
    return this.invoke('set_chat_state', { id, answers });
  }
  deleteChat(id: string): Promise<boolean> {
    return this.invoke('delete_chat', { id });
  }
  openChatFile(
    id: string,
    message: number,
    place: number,
    reveal: boolean,
  ): Promise<void> {
    return this.invoke('open_chat_file', { id, message, place, reveal });
  }
  chatLines(): Promise<ChatLine[]> {
    return this.invoke('chat_lines');
  }
  chatRooms(app: string, account: string): Promise<ChatRoom[]> {
    return this.invoke('chat_rooms', { app, account });
  }
  messageReceiver(): Promise<ReceiverInfo | null> {
    return this.invoke('message_receiver');
  }
  setUpMessageReceiver(token: string): Promise<ReceiverInfo> {
    return this.invoke('set_up_message_receiver', { token });
  }
  checkMessageReceiver(): Promise<number> {
    return this.invoke('check_message_receiver');
  }
  removeMessageReceiver(): Promise<void> {
    return this.invoke('remove_message_receiver');
  }
  listWebsiteExports(): Promise<WebsiteExportInfo[]> {
    return this.invoke('list_website_exports');
  }
  renameWebsiteExport(id: string, name: string): Promise<void> {
    return this.invoke('rename_website_export', { id, name });
  }
  deleteWebsiteExport(id: string): Promise<void> {
    return this.invoke('delete_website_export', { id });
  }
  runWebsiteExport(id: string): Promise<ReadOutcome> {
    return this.invoke('run_website_export', { id });
  }
  cancelWebsiteExport(): Promise<void> {
    return this.invoke('cancel_website_export');
  }
  saveWebsiteTable(
    name: string,
    columns: string[],
    rows: string[][],
  ): Promise<string | null> {
    return this.invoke('save_website_table', { name, columns, rows });
  }
  startWebsiteShowing(
    address: string | null,
    id: string | null,
    signIn: boolean,
  ): Promise<WebsiteShowing> {
    return this.invoke('start_website_showing', { address, id, signIn });
  }
  websiteShowing(): Promise<ShowingNow | null> {
    return this.invoke('website_showing');
  }
  websiteShowingAction(action: ShowingAction): Promise<void> {
    return this.invoke('website_showing_action', { action });
  }
  saveWebsiteExport(draft: WebsiteDraft): Promise<WebsiteExportInfo> {
    return this.invoke('save_website_export', { draft });
  }
  stopWebsiteShowing(): Promise<void> {
    return this.invoke('stop_website_showing');
  }
  tryWebRequest(request: WebRequest, vars: Record<string, string>): Promise<WebAnswer> {
    return this.invoke('try_web_request', { request, vars });
  }
  tryInvoice(
    name: string,
    text: string,
    file: string | null,
    rules: InvoiceRules,
  ): Promise<TriedInvoice> {
    return this.invoke('try_invoice', { name, text, file, rules });
  }
  tryNewInvoice(
    text: string,
    invoice: InvoiceWork,
    hasLanguage: boolean,
  ): Promise<TriedNew> {
    return this.invoke('try_new_invoice', { text, invoice, hasLanguage });
  }
  seenItems(workflowId: string, nodeId: string): Promise<number> {
    return this.invoke('seen_items', { workflowId, nodeId });
  }
  forgetItems(workflowId: string, nodeId: string): Promise<number> {
    return this.invoke('forget_items', { workflowId, nodeId });
  }
  setStartAtLogin(enabled: boolean): Promise<void> {
    return this.invoke('set_start_at_login', { enabled });
  }
  quitApp(): Promise<void> {
    return this.invoke('quit_app');
  }
  openLink(url: string): Promise<void> {
    if (paired) {
      if (!webLinkOk(url))
        return Promise.reject(new Error('This link cannot be opened.'));
      window.open(url, '_blank', 'noopener,noreferrer');
      return Promise.resolve();
    }
    return this.invoke('open_link', { url });
  }
  saveTextAs(suggestedName: string, text: string): Promise<string | null> {
    return this.invoke('save_text_as', { suggestedName, text });
  }
  openExternalUrl(url: string): Promise<void> {
    if (paired && allowedExternalUrl(url)) return this.openLink(url);
    return this.invoke('open_external_url', { url });
  }
  // The installed window may not contact GitHub itself (see the CSP in
  // `tauri.conf.json`), so the native side asks for it.
  async checkForUpdate(): Promise<UpdateCheck> {
    return readUpdateCheck(appVersion, await this.invoke('latest_release'));
  }
  recordUpdateNotice(version: string): Promise<boolean> {
    return this.invoke('record_update_notice', { version });
  }
  saveBackup(): Promise<string | null> {
    return this.invoke('save_backup');
  }
  chooseBackup(automatic: boolean): Promise<BackupSummary | null> {
    return this.invoke('choose_backup', { automatic });
  }
  discardBackup(): Promise<void> {
    return this.invoke('discard_backup');
  }
  restoreBackup(): Promise<void> {
    return this.invoke('restore_backup');
  }
  startProblem(): Promise<StartProblem | null> {
    return this.invoke('start_problem');
  }
  chooseAutomaticCopy(name: string): Promise<BackupSummary> {
    return this.invoke('choose_automatic_copy', { name });
  }
  startAgain(): Promise<void> {
    return this.invoke('start_again');
  }
  startEmpty(): Promise<void> {
    return this.invoke('start_empty');
  }
  installUpdate(version: string): Promise<void> {
    return this.invoke('install_update', { version });
  }
  diagnosticsBundle(): Promise<string> {
    return this.invoke('diagnostics_bundle');
  }
  roleMapDefault(): Promise<Record<string, string>> {
    return this.invoke('role_map_default');
  }
  listTemplates(): Promise<{ builtin: WorkflowTemplate[]; user: WorkflowTemplate[] }> {
    return this.invoke('list_templates');
  }
  saveUserTemplate(template: WorkflowTemplate): Promise<WorkflowTemplate> {
    return this.invoke('save_user_template', { template });
  }
  saveWorkflowAsTemplate(
    workflowId: string,
    name: string,
    category?: string,
  ): Promise<WorkflowTemplate> {
    return this.invoke('save_workflow_as_template', { workflowId, name, category });
  }
  deleteUserTemplate(id: string): Promise<boolean> {
    return this.invoke('delete_user_template', { id });
  }
  exportTemplate(id: string, builtin: boolean): Promise<string> {
    return this.invoke('export_template', { id, builtin });
  }
  importTemplate(json: string): Promise<WorkflowTemplate> {
    return this.invoke('import_template', { json });
  }
  instantiateTemplate(
    id: string,
    builtin: boolean,
    roleMap?: Record<string, string>,
    source: ChosenSource | null = null,
  ): Promise<InstantiationPreview> {
    return this.invoke('instantiate_template', { id, builtin, roleMap, source });
  }
  cancelGeneration(requestId: string): Promise<boolean> {
    return this.invoke('cancel_generation', { requestId });
  }
  async generateWorkflow(
    profileId: string,
    goal: string,
    repo?: { dir?: string; branch?: string },
    assistance?: WorkflowAssistance,
    control?: GenerationControl,
    likely: readonly string[] = [],
  ): Promise<GenerationPreview> {
    const request = {
      requestId: control?.requestId ?? null,
      profileId,
      goal,
      repoDir: repo?.dir ?? null,
      branch: repo?.branch ?? null,
      assistance: assistance ?? null,
    };
    if (paired)
      return (await paired.invoke(
        'generate_workflow',
        // Beside the request: an older Orchevia refuses what it does not know there.
        { request, likely },
        control?.onProgress,
      )) as GenerationPreview;
    const { Channel } = await import('@tauri-apps/api/core');
    const progress = new Channel<GenerationEvent>();
    if (control) progress.onmessage = control.onProgress;
    return this.invoke('generate_workflow', { request, likely, progress });
  }
  markGenerationStatus(id: string, status: string): Promise<void> {
    return this.invoke('mark_generation_status', { id, status });
  }
  listGenerations(limit = 50): Promise<StoredGeneration[]> {
    return this.invoke('list_generations', { limit });
  }
  getProjectMemoryContext(repoDir?: string): Promise<ProjectMemoryContext> {
    return this.invoke('get_project_memory_context', { repoDir: repoDir ?? null });
  }
  detectProjectCommands(repoDir: string): Promise<DetectedCommand[]> {
    return this.invoke('detect_project_commands', { repoDir });
  }
  saveProjectPreference(
    repoDir: string,
    field: string,
    value: Preference['value'],
    note: string,
  ): Promise<Preference> {
    return this.invoke('save_project_preference', { repoDir, field, value, note });
  }
  listPreferences(): Promise<Preference[]> {
    return this.invoke('list_preferences');
  }
  savePreference(preference: Preference): Promise<Preference> {
    return this.invoke('save_preference', { preference });
  }
  deletePreference(key: string): Promise<boolean> {
    return this.invoke('delete_preference', { key });
  }
  resetMemory(): Promise<void> {
    return this.invoke('reset_memory');
  }
  exportMemory(): Promise<string> {
    return this.invoke('export_memory');
  }
  importMemory(json: string): Promise<number> {
    return this.invoke('import_memory', { json });
  }
  observeEdits(observations: EditObservation[]): Promise<Preference[]> {
    return this.invoke('observe_edits', { observations });
  }
  listMemories(): Promise<Memory[]> {
    return this.invoke('list_memories');
  }
  getMemory(id: string): Promise<MemoryDetail | null> {
    return this.invoke('get_memory', { id });
  }
  saveMemory(memory: Memory): Promise<Memory> {
    return this.invoke('save_memory', { memory });
  }
  deleteMemory(id: string): Promise<boolean> {
    return this.invoke('delete_memory', { id });
  }
  deleteMemoryEntry(memoryId: string, entryId: number): Promise<boolean> {
    return this.invoke('delete_memory_entry', { memoryId, entryId });
  }
  rememberRun(runId: string, memoryName: string): Promise<RememberedRun> {
    return this.invoke('remember_run', { runId, memoryName });
  }
  summarizeMemory(id: string, profileId?: string): Promise<Memory> {
    return this.invoke('summarize_memory', { id, profileId: profileId ?? null });
  }
  onQuitRequested(handler: (running: number) => void): () => void {
    if (paired) return () => {};
    let unlisten: (() => void) | null = null;
    let disposed = false;
    void import('@tauri-apps/api/event')
      .then(({ listen }) =>
        listen<{ running: number }>('orchevia://quit-requested', (event) => {
          handler(event.payload.running);
        }),
      )
      .then((stop) => {
        if (disposed) stop();
        else unlisten = stop;
      })
      .catch(() => undefined);
    return () => {
      disposed = true;
      unlisten?.();
    };
  }
  cancelQuit(): Promise<void> {
    return this.invoke('cancel_quit');
  }
}

/** Display-only command line for the browser mock (the core shell-escapes). */
/** The run's spend target: the resolved limit, else the run option. */
function spendLimitOf(execution: RunExecution): number | undefined {
  return (
    execution.resolvedLimits?.spendLimitUsd ??
    execution.options.spendLimitUsd ??
    undefined
  );
}

function mockCommandPreview(executable: string, args: string[]): string {
  return [executable, ...args].map(shellQuote).join(' ');
}

/**
 * What a Command step runs, as the engine records it: arguments rendered with
 * the run's variables, a relative script joined to the working folder.
 */
function mockStepCommand(
  workflow: Workflow,
  runId: string,
  node: Workflow['nodes'][number],
  inputs: Record<string, string>,
  day = localDay(Date.now()),
): string {
  const vars: Record<string, string> = {
    'run.id': runId,
    ...runMoment(Date.now(), day),
    'workflow.id': workflow.id,
    'workflow.name': workflow.name,
  };
  for (const [name, value] of Object.entries(inputs)) vars['input.' + name] = value;
  const args = (node.config.args ?? []).map((arg) => {
    const rendered = renderPromptStrict(arg, vars);
    return 'rendered' in rendered ? rendered.rendered : arg;
  });
  const [executable = '', ...rest] = commandArgv(
    { ...node.config, args },
    commandWorkingFolder(node.config, workflow.defaults),
  );
  return mockCommandPreview(executable, rest);
}

/**
 * Browser-only development backend. Persists workflows in localStorage and
 * simulates command execution deterministically (no processes spawned).
 */
/** A file a mock step "wrote", with what its preview shows. */
/** What a recovery starts from. */
interface MockRecovery {
  source: StoredRun;
  workflow: Workflow;
  rows: StoredNodeResult[];
  /** Steps whose results do not stand: changed since, or their files undone. */
  changed: string[];
  /** The steps whose files the person put back. */
  undone: Set<string>;
  /** Approvals before a step that is not as it was. */
  askedAgain: Set<string>;
  /** The steps that succeeded at least once, whatever became of their files. */
  worked: Set<string>;
  below: Workflow[] | undefined;
}

/** An approval that goes on by itself, with what the person agreed to. */
interface MockStanding extends Standing {
  workflowId: string;
  asked: Asked;
  /** The yes that it rests on. One yes is enough for one time. */
  by: string;
  /** `stopped`: the person wants to be asked, and knows it. */
  ended?: StandingEnd | 'stopped';
}

/** Use another version of the workflow, and of those below it (`Recovery::change_to`). */
function changeTo(
  from: MockRecovery,
  now: Workflow,
  thenBelow: readonly Workflow[],
  nowBelow: readonly Workflow[],
): void {
  const passed = passedBy(from.rows);
  const other = [
    ...changedSteps(from.workflow, now),
    ...changedBelow(now, thenBelow, nowBelow, isDifferent),
  ].filter((id) => passed.get(id) !== false || !sameWays(from.workflow, now, id));
  from.changed = [...from.changed, ...other];
  // A yes was for what came after it then.
  from.askedAgain = new Set(
    now.nodes
      .filter((node) => node.type === 'approval')
      .map((node) => node.id)
      .filter((id) => {
        const after = downstreamClosure(now, new Set([id]));
        return other.some((one) => after.has(one));
      }),
  );
  from.workflow = now;
}

/** Like `changeTo`, when anything is not as it was. */
function toVersion(
  from: MockRecovery,
  workflow: Workflow,
  then: readonly Workflow[],
  now: readonly Workflow[],
): void {
  if (!sameContent(from.workflow, workflow) || !sameContent(then, now))
    changeTo(from, workflow, then, now);
}

/** The steps whose results a recovery does not use (`with_choices`). */
function otherChoices(
  rows: StoredNodeResult[],
  choices: Record<string, RecoveryChoice>,
): string[] {
  const passed = passedBy(rows);
  return Object.entries(choices)
    .filter(([id, choice]) => {
      const leftOut = passed.get(id);
      return choice !== 'reuse' && leftOut !== false && !(choice === 'skip' && leftOut);
    })
    .map(([id]) => id);
}

const CHANGED_BEFORE_START =
  'This workflow changed just before the start. Check it, then run it again.';

/** Whether a run would do something else with the second one. */
const isDifferent = (before: Workflow, now: Workflow): boolean =>
  before.nodes.length !== now.nodes.length || changedSteps(before, now).length > 0;

type MockRunFile = RunFile & {
  /** The step that made it. */
  nodeId?: string;
  text?: string;
  base64?: string;
  mime?: string;
  /** When the run wrote it first and last. A later write has a larger number. */
  since?: number;
  until?: number;
};
const sinceOf = (file: MockRunFile): number => file.since ?? Date.parse(file.modifiedAt);
const untilOf = (file: MockRunFile): number => file.until ?? Date.parse(file.modifiedAt);

/** Review prompts ask for these blocks; a mock review reports nothing. */
const MOCK_REVIEW_MARK = '```finding block';

/** Where the browser preview pretends folderless steps run. */
const MOCK_WORKSPACE_ROOT = '~/Documents/Orchevia';

/** Reuse the same output claims for old mock records and simulated writes. */
function mockOutputPaths(
  workflow: Workflow,
  node: WorkflowNode,
  run: StoredRun,
): string[] {
  const vars: Record<string, string> = { 'workflow.id': workflow.id, 'run.id': run.id };
  for (const [name, value] of Object.entries(run.inputs ?? {})) {
    if (value.length <= 255 && !/\s/.test(value)) vars[`input.${name}`] = value;
  }
  const render = (text: string): string => renderPromptLenient(text, vars);
  if (node.type === 'agent') {
    const prompt = node.config.prompt ?? '';
    const examples = creatorSeries(prompt, 2);
    return requestedRunPaths(render(prompt)).filter((name) => !examples.includes(name));
  }
  return commandRunPaths((node.config.args ?? []).map(render), run.id);
}

function relativeOutput(name: string, folder: string): string | null {
  const relative = name.startsWith(folder + '/') ? name.slice(folder.length + 1) : name;
  return isListedRunFile(relative)
    ? relative
        .split('/')
        .filter((part) => part !== '' && part !== '.')
        .join('/')
    : null;
}

function mockFileText(name: string, step: string, author: string): string {
  if (name.toLowerCase().endsWith('.csv')) return 'item,value\nexample,1\n';
  if (name.toLowerCase().endsWith('.json')) return '{ "preview": true }\n';
  return `# ${name}\n\nWritten by ${author} in the step **${step}** (browser preview: no agent ran, so this is placeholder text).\n\n- The desktop app shows the real file here.\n- Open it, or show it in its folder, from this panel.\n`;
}

function mockImageSvg(name: string, step: string): string {
  const safe = (text: string): string =>
    text.replace(/[<>&"']/g, (c) => `&#${String(c.charCodeAt(0))};`);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="400" viewBox="0 0 640 400"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#6d5dfc"/><stop offset="1" stop-color="#22c3a6"/></linearGradient></defs><rect width="640" height="400" fill="url(#g)"/><text x="40" y="190" font-family="sans-serif" font-size="34" fill="#fff">${safe(name)}</text><text x="40" y="236" font-family="sans-serif" font-size="18" fill="#eef">${safe(step)} (browser preview)</text></svg>`;
}

class MockBackend implements Backend {
  private appTools = new Map<string, RememberedTools & { setup: string }>();
  private workspace = new MockWorkspace();
  private sharedReports = new MockSharedReports();
  async workspacePreview(workflowId: string): Promise<SharePreview> {
    const stored = this.workflows.get(workflowId);
    if (!stored) throw new Error('Workflow no longer available.');
    return previewLocal(stored.definition);
  }
  workspaceAction(action: WorkspaceAction): Promise<WorkspaceView> {
    return this.workspace.act(
      action,
      (id) => this.workspacePreview(id),
      (w) => this.saveWorkflow(w),
      [...this.workflows.values()],
    );
  }
  private preferences = new Map<string, Preference>();
  private observations = new Map<string, number>();
  private userTemplates = new Map<string, WorkflowTemplate>();
  private workflows = new Map<string, StoredWorkflow>();
  private versions = new Map<string, KeptVersion[]>();
  /** What an import kept, by workflow (`imports.rs`). */
  private imports = new Map<string, ImportReport>();
  private versionCounter = 1;
  private runs: StoredRun[] = [];
  private results = new Map<string, StoredNodeResult[]>();
  private runWorkflows = new Map<string, Workflow>();
  private recoverySeeds = new Map<string, StoredNodeResult[]>();
  private feedback = new Map<string, RunFeedback[]>();
  /** Files mock steps "wrote", with preview content where there is one. */
  private runFiles = new Map<string, MockRunFile[]>();
  /** Files that the person took back, by the run that made them. */
  private undoneFiles = new Map<string, MockRunFile[]>();
  /** Runs whose copies are gone, or that never had any. */
  private withoutCopies = new Set<string>();
  /** The workflows below a run as they were when it started, by its id. */
  private nestedDefinitions = new Map<string, Workflow[]>();
  private feedbackCounter = 1;
  private recoveryRequests = new Map<
    string,
    { source: string; choices: Record<string, RecoveryChoice>; runId: string }
  >();
  private profiles = new Map<string, AgentProfile>();
  private mcpServers = new Map<string, McpServerConfig>();
  private schedules = new Map<string, Schedule>();
  private watchers = new Map<string, Watcher>();
  private notificationPrefs: NotificationPrefs | null = null;
  /** Inbox entries (newest id last); dev data and tests can seed them. */
  private notifications: Notification[] = [];
  /** Run memory (v0.5.0). */
  private memories = new Map<string, Memory>();
  private memoryEntries = new Map<string, MemoryEntry[]>();
  private memoryEntryCounter = 1;
  /** What "Only new items" let through, by workflow and step. */
  private seen = new Map<string, { item: string; runId: string }[]>();
  /** What the simulated steps sent or changed (`actions.rs`). */
  private outside: MockLine[] = [];
  /** Entries of a table that wait, and those that are settled. */
  private records = new MockRecords({
    read: (place) => this.mockDisk().get(place)?.text ?? null,
    write: (place, content, rows) => {
      for (const { keeper, title, line } of rows) {
        const run = this.runs.find((one) => one.id === keeper.runId);
        const node = this.runWorkflows
          .get(keeper.runId)
          ?.nodes.find((one) => one.id === keeper.nodeId);
        if (run !== undefined && node !== undefined)
          this.wentOut(run, node, 'file', { target: place, title, content: line });
      }
      const [first] = rows;
      if (first !== undefined)
        this.mockWrite(first.keeper.runId, first.keeper.nodeId, place, content);
    },
  });
  private counter = 1;
  private timers = new Map<string, ReturnType<typeof setTimeout>>();

  constructor() {
    this.load();
    if (this.workflows.size === 0) {
      const sample = createSampleWorkflow();
      const now = new Date().toISOString();
      this.workflows.set(sample.id, {
        id: sample.id,
        name: sample.name,
        definition: sample,
        createdAt: now,
        updatedAt: now,
      });
      this.persist();
    }
  }

  async encodeWorkflowDocument(workflow: Workflow): Promise<DocumentSession> {
    return encodeDocument(workflow, [...this.profiles.values()]);
  }
  async decodeWorkflowDocument(
    json: string,
    base?: Workflow,
    nodeIds?: Record<string, string>,
  ): Promise<Workflow> {
    return decodeDocument(
      json,
      [...this.profiles.values()],
      await this.roleMapDefault(),
      base,
      nodeIds,
    );
  }
  /** Public so that tests and dev data can write files as a colleague would. */
  readonly projectFiles = new MockProjectFiles({
    workflows: () => [...this.workflows.values()],
    profiles: () => [...this.profiles.values()],
    roles: () => this.roleMapDefault(),
    changed: () => {
      this.persist();
    },
  });
  async listProjectFiles(folder: string): Promise<ProjectFolder> {
    return this.projectFiles.list(folder);
  }
  async readProjectFile(folder: string, file: string): Promise<ProjectFileContent> {
    return this.projectFiles.read(folder, file);
  }
  async linkProjectFile(
    workflowId: string,
    folder: string,
    file: string,
    stamp: string,
  ): Promise<void> {
    this.projectFiles.link(workflowId, folder, file, stamp);
  }
  async projectFileLink(workflowId: string): Promise<ProjectLink | null> {
    return this.projectFiles.linked(workflowId);
  }
  async previewProjectSave(
    workflowId: string,
    folder: string,
    file: string,
  ): Promise<ProjectSave> {
    return this.projectFiles.preview(workflowId, folder, file);
  }
  async saveProjectFile(
    workflowId: string,
    folder: string,
    file: string,
    stamp: string,
  ): Promise<void> {
    this.projectFiles.save(workflowId, folder, file, stamp);
  }
  async takeProjectFile(
    workflow: Workflow,
    expectedUpdatedAt: string,
    copy: Workflow | null,
    { folder, file }: ProjectLink,
    stamp: string,
  ): Promise<ProjectTaken> {
    this.projectFiles.check(folder, file, stamp);
    // First the change that can be refused.
    const stored = await this.saveWorkflow(
      workflow,
      expectedUpdatedAt,
      undefined,
      'json',
    );
    const kept = copy === null ? null : await this.saveWorkflow(copy);
    this.projectFiles.link(stored.id, folder, file, stamp);
    return { stored, copy: kept };
  }
  private storageKey(): string {
    return 'orchevia.mock-backend.v1';
  }

  private load(): void {
    try {
      const raw = readLocal(this.storageKey());
      if (raw === null) return;
      const data = JSON.parse(raw) as {
        workflows: StoredWorkflow[];
        versions?: [string, KeptVersion[]][];
        versionCounter?: number;
        imports?: [string, ImportReport][];
        runs?: StoredRun[];
        results?: [string, StoredNodeResult[]][];
        runWorkflows?: [string, Workflow][];
        recoverySeeds?: [string, StoredNodeResult[]][];
        feedback?: [string, RunFeedback[]][];
        runFiles?: [string, MockRunFile[]][];
        undoneFiles?: [string, MockRunFile[]][];
        withoutCopies?: string[];
        nestedDefinitions?: [string, Workflow[]][];
        feedbackCounter?: number;
        recoveryRequests?: [
          string,
          { source: string; choices: Record<string, RecoveryChoice>; runId: string },
        ][];
        counter?: number;
        profiles?: AgentProfile[];
        settings?: [string, string][];
        mcpServers?: McpServerConfig[];
        templates?: WorkflowTemplate[];
        preferences?: Preference[];
        observations?: [string, number][];
        schedules?: Schedule[];
        watchers?: Watcher[];
        notificationPrefs?: NotificationPrefs;
        notifications?: Notification[];
        memories?: Memory[];
        memoryEntries?: [string, MemoryEntry[]][];
        memoryEntryCounter?: number;
        examples?: Example[];
        routines?: [string, string][];
        trials?: Trial[];
        seen?: [string, { item: string; runId: string }[]][];
        outside?: OutsideAction[];
        records?: StoredRecord[];
        projectFiles?: MockProjectData;
        lookouts?: MockLookoutData;
        pilots?: MockPilotData;
        advisor?: MockAdvisorData;
        alongside?: MockAlongsideData;
        assistants?: MockAssistantsData;
      };
      if (data.assistants) this.assistants.restore(data.assistants);
      if (data.pilots) this.pilots.restore(data.pilots);
      if (data.advisor) this.advisor.restore(data.advisor);
      if (data.lookouts) this.lookouts.restore(data.lookouts);
      if (data.projectFiles) this.projectFiles.restore(data.projectFiles);
      this.versions = new Map(data.versions ?? []);
      this.trials.examples = data.examples ?? [];
      this.imports = new Map(data.imports ?? []);
      this.routines.files = new Map(data.routines ?? []);
      // Nobody goes on with a test that was at work.
      this.trials.trials = (data.trials ?? []).map((trial) => ({
        ...trial,
        state: trial.state === 'running' ? 'stopped' : trial.state,
      }));
      this.versionCounter = data.versionCounter ?? 1;
      this.runs = data.runs ?? [];
      this.results = new Map(data.results ?? []);
      this.runWorkflows = new Map(data.runWorkflows ?? []);
      this.recoverySeeds = new Map(data.recoverySeeds ?? []);
      this.feedback = new Map(data.feedback ?? []);
      this.runFiles = new Map(data.runFiles ?? []);
      this.undoneFiles = new Map(data.undoneFiles ?? []);
      this.withoutCopies = new Set(data.withoutCopies ?? []);
      this.nestedDefinitions = new Map(data.nestedDefinitions ?? []);
      this.feedbackCounter = data.feedbackCounter ?? 1;
      this.recoveryRequests = new Map(data.recoveryRequests ?? []);
      this.counter = data.counter ?? this.runs.length + 1;
      const interrupted: string[] = [];
      for (const run of this.runs)
        if (run.status === 'running') {
          interrupted.push(run.id);
          run.status = 'failed';
          run.finishedAt = new Date().toISOString();
          this.closeOpenFeedback(
            run.id,
            'Orchevia restarted before this feedback was handled. Go on with the run to handle it there.',
          );
          for (const row of this.results.get(run.id) ?? []) {
            if (row.status !== 'running') continue;
            // A feedback check and a second opinion are never a visit of their step.
            row.status = isCheckOf(row) ? 'checked' : 'failed';
            row.finishedAt = run.finishedAt;
            row.error = 'Application restarted before this attempt completed.';
            row.durationMs = Math.max(
              0,
              Date.parse(row.finishedAt) - Date.parse(row.startedAt),
            );
          }
        }
      this.closeOrphanedRuns();
      for (const p of data.preferences ?? []) {
        validatePreference(p);
        this.preferences.set(p.key, p);
      }
      this.observations = new Map(data.observations ?? []);
      for (const t of data.templates ?? []) this.userTemplates.set(t.id, t);
      for (const w of data.workflows) this.workflows.set(w.id, w);
      for (const p of data.profiles ?? []) this.profiles.set(p.id, p);
      for (const [key, value] of data.settings ?? []) this.settings.set(key, value);
      for (const s of data.mcpServers ?? []) this.mcpServers.set(s.id, s);
      for (const s of data.schedules ?? []) this.schedules.set(s.id, s);
      for (const w of data.watchers ?? []) this.watchers.set(w.id, w);
      this.notificationPrefs = data.notificationPrefs ?? null;
      this.notifications = data.notifications ?? [];
      for (const m of data.memories ?? []) this.memories.set(m.id, m);
      this.memoryEntries = new Map(data.memoryEntries ?? []);
      this.memoryEntryCounter = data.memoryEntryCounter ?? 1;
      this.seen = new Map(data.seen ?? []);
      this.outside = data.outside ?? [];
      this.records.rows = data.records ?? [];
      if (data.alongside) this.alongside.restore(data.alongside);
      // Runs a reload stopped still add their notes (as the engine at start).
      for (const id of interrupted) this.recordMockRunMemory(id);
    } catch {
      // Corrupt dev storage: start fresh.
    }
  }

  private persist(): void {
    try {
      writeLocal(
        this.storageKey(),
        JSON.stringify({
          runs: this.runs,
          results: [...this.results.entries()],
          runWorkflows: [...this.runWorkflows.entries()],
          recoverySeeds: [...this.recoverySeeds.entries()],
          feedback: [...this.feedback.entries()],
          runFiles: [...this.runFiles.entries()],
          undoneFiles: [...this.undoneFiles.entries()],
          withoutCopies: [...this.withoutCopies],
          ...(this.nestedDefinitions.size === 0
            ? {}
            : { nestedDefinitions: [...this.nestedDefinitions.entries()] }),
          feedbackCounter: this.feedbackCounter,
          recoveryRequests: [...this.recoveryRequests.entries()],
          counter: this.counter,
          ...(this.trials.examples.length === 0
            ? {}
            : { examples: this.trials.examples, trials: this.trials.trials }),
          ...(this.imports.size === 0 ? {} : { imports: [...this.imports.entries()] }),
          ...(this.routines.files.size === 0
            ? {}
            : { routines: [...this.routines.files.entries()] }),
          preferences: [...this.preferences.values()],
          observations: [...this.observations.entries()],
          templates: [...this.userTemplates.values()],
          workflows: [...this.workflows.values()],
          ...(this.versions.size === 0
            ? {}
            : {
                versions: [...this.versions.entries()],
                versionCounter: this.versionCounter,
              }),
          profiles: [...this.profiles.values()],
          settings: [...this.settings.entries()],
          mcpServers: [...this.mcpServers.values()],
          schedules: [...this.schedules.values()],
          watchers: [...this.watchers.values()],
          ...(this.notificationPrefs === null
            ? {}
            : { notificationPrefs: this.notificationPrefs }),
          ...(this.notifications.length === 0
            ? {}
            : { notifications: this.notifications }),
          ...(this.memories.size === 0
            ? {}
            : {
                memories: [...this.memories.values()],
                memoryEntries: [...this.memoryEntries.entries()],
                memoryEntryCounter: this.memoryEntryCounter,
              }),
          ...(this.seen.size === 0 ? {} : { seen: [...this.seen.entries()] }),
          ...(this.outside.length === 0 ? {} : { outside: this.outside }),
          ...(this.records.rows.length === 0 ? {} : { records: this.records.rows }),
          projectFiles: this.projectFiles.data(),
          lookouts: this.lookouts.data(),
          pilots: this.pilots.data(),
          advisor: this.advisor.data(),
          ...(this.alongside.data().length === 0
            ? {}
            : { alongside: this.alongside.data() }),
          ...(this.assistants.isEmpty() ? {} : { assistants: this.assistants.data() }),
        }),
      );
    } catch {
      // Storage full/blocked: non-fatal in dev.
    }
  }

  async listWorkflows(): Promise<StoredWorkflow[]> {
    return [...this.workflows.values()].sort((a, b) =>
      b.updatedAt.localeCompare(a.updatedAt),
    );
  }

  async getWorkflow(id: string): Promise<StoredWorkflow | null> {
    return this.workflows.get(id) ?? null;
  }

  async listWorkflowVersions(workflowId: string): Promise<WorkflowVersion[]> {
    return (this.versions.get(workflowId) ?? []).map(({ id, reason, savedAt }) => ({
      id,
      reason,
      savedAt,
    }));
  }

  async getWorkflowVersion(
    workflowId: string,
    versionId: number,
  ): Promise<WorkflowVersionContent | null> {
    const kept = this.versions.get(workflowId)?.find((v) => v.id === versionId);
    if (!kept) return null;
    const { id, reason, savedAt, definition } = kept;
    return structuredClone({ id, reason, savedAt, definition });
  }

  /** The snapshot a run stored equals this version of its workflow. */
  private usedByRun(stored: StoredWorkflow): boolean {
    const content = comparisonJson(stored.definition);
    return this.runs.some(
      (run) =>
        run.workflowId === stored.id &&
        run.startedAt >= stored.updatedAt &&
        comparisonJson(this.runWorkflows.get(run.id)) === content,
    );
  }

  async saveWorkflow(
    workflow: Workflow,
    expectedUpdatedAt?: string,
    _copyOf?: string,
    reason?: ReplaceReason,
  ): Promise<StoredWorkflow> {
    const existing = this.workflows.get(workflow.id);
    if (expectedUpdatedAt && existing?.updatedAt !== expectedUpdatedAt)
      throw new Error(
        'A newer workflow was saved. Reload it or keep your edits as a separate copy.',
      );
    const problem = nestedSaveProblem(workflow, this.savedWorkflow);
    if (problem !== null) throw new Error(problem);
    if (existing && JSON.stringify(existing.definition) === JSON.stringify(workflow))
      return existing;
    if (existing && reason === 'once')
      throw new Error(
        'This task is kept already. Open it on the Workflows page to change it.',
      );
    const now = new Date(
      Math.max(Date.now(), existing ? Date.parse(existing.updatedAt) + 1 : 0),
    ).toISOString();
    const stored: StoredWorkflow = {
      id: workflow.id,
      name: workflow.name,
      definition: workflow,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    if (existing) {
      const kept = keepVersion(this.versions.get(workflow.id) ?? [], existing, workflow, {
        id: this.versionCounter++,
        reason: reason === 'once' ? undefined : reason,
        ran: this.usedByRun(existing),
        now,
      });
      if (kept.length > 0) this.versions.set(workflow.id, kept);
    }
    this.workflows.set(workflow.id, stored);
    this.persist();
    await this.others.settle();
    return stored;
  }

  private mayDeleteWorkflow(id: string): void {
    if (
      this.runs.some(
        (run) =>
          run.workflowId === id && (run.status === 'running' || run.status === 'paused'),
      )
    ) {
      throw new Error(
        `Workflow '${id}' has running or paused runs; cancel them before deleting.`,
      );
    }
    const needing = this.runs.find(
      (run) =>
        (run.status === 'running' || run.status === 'paused') &&
        this.nestedDefinitions.get(run.id)?.some((w) => w.id === id) === true,
    );
    if (needing !== undefined)
      throw new Error(
        `A run of '${this.runWorkflows.get(needing.id)?.name ?? needing.workflowId}' still needs this workflow. Let it finish or cancel it before deleting.`,
      );
  }
  async deleteWorkflow(id: string): Promise<boolean> {
    this.mayDeleteWorkflow(id);
    const removed = this.workflows.delete(id);
    if (removed) {
      this.trials.forget(id);
      this.alongside.forget(id);
      this.imports.delete(id);
      this.routines.files.delete(id);
      this.projectFiles.forget(id);
      this.versions.delete(id);
      // Its schedules and watchers go with it (mirrors the engine).
      for (const [key, schedule] of this.schedules)
        if (schedule.workflowId === id) this.schedules.delete(key);
      for (const [key, watcher] of this.watchers)
        if (watcher.workflowId === id) this.watchers.delete(key);
    }
    this.removeRuns(this.runs.filter((run) => run.workflowId === id));
    this.persist();
    return removed;
  }

  async validateWorkflow(workflow: Workflow): Promise<ValidationIssue[]> {
    return [
      ...validateWorkflowLocal(workflow),
      ...checkNested(workflow, this.savedWorkflow),
    ];
  }

  private savedWorkflow: WorkflowLookup = (id) => this.workflows.get(id)?.definition;

  /** What an automation needs to know about the workflows below its own. */
  private workflowsBelow(workflow: Workflow): Workflow[] {
    return [...nestedBelow(workflow, this.savedWorkflow).values()];
  }

  async inspectAgentExecutable(
    adapter: AdapterKind,
    executable: string,
  ): Promise<ToolStatus> {
    const tool = (await this.detectTools()).find(
      (t) => t.id === adapter && t.installed && t.path === executable,
    );
    if (!tool)
      throw new Error('Executable not found. Check the full path and try again.');
    return tool;
  }
  async checkDraftResources(
    _repoDir: string,
    resources: DraftResource[],
  ): Promise<ResourceState[]> {
    if (resources.length > 512)
      throw new Error('Too many dependencies to verify. Review the draft manually.');
    const tools = await this.detectTools();
    return resources.map((r) => {
      const tool =
        r.kind === 'tool'
          ? tools.find((t) => t.id === r.name || t.path === r.name)
          : undefined;
      return !tool ? 'unverified' : tool.installed ? 'found' : 'missing';
    });
  }
  async detectTools(): Promise<ToolStatus[]> {
    return [
      {
        id: 'git',
        displayName: 'Git',
        installed: true,
        version: 'git version 2.x (mock)',
      },
      { id: 'gh', displayName: 'GitHub CLI', installed: false },
      ...BUILTIN_ADAPTERS.map((id) => ({
        id,
        displayName: ADAPTERS[id].name,
        installed: false,
      })),
      ...MEDIA_TOOLS.map(({ id, name }) => ({
        id,
        displayName: name,
        installed: false,
      })),
      // Preset CLIs are only looked up, never started (Rust `cli_preset_tools`).
      ...CUSTOM_CLI_PRESETS.map((preset) => ({
        id: presetToolId(preset),
        displayName: preset.name,
        installed: false,
      })),
    ];
  }

  async runWorkflow(
    workflowId: string,
    inputs?: Record<string, string>,
    options?: RunOptions,
    updatedAt?: string,
    rehearsed?: string,
  ): Promise<{ runId: string }> {
    const wf = this.workflows.get(workflowId);
    if (wf === undefined) throw new Error(`Unknown workflow '${workflowId}'.`);
    if (updatedAt !== undefined && updatedAt !== wf.updatedAt)
      throw new Error(CHANGED_BEFORE_START);
    if (rehearsed !== undefined) this.checkRehearsed(rehearsed, wf.definition);
    return { runId: this.startRun(wf, inputs, options ?? {}) };
  }

  async doOnce(workflow: Workflow): Promise<{ runId: string }> {
    if (
      this.workflows.has(workflow.id) ||
      this.runs.some((run) => run.workflowId === workflow.id)
    )
      throw new Error('This task was started already. Look for it in Runs.');
    const file = { name: workflow.name, path: '' };
    return {
      runId: this.startRun({ definition: workflow }, undefined, {}, undefined, file),
    };
  }

  /** Only what was rehearsed runs for real (`check_rehearsed`). */
  private checkRehearsed(rehearsal: string, workflow: Workflow): void {
    const run = this.runs.find((r) => r.id === rehearsal);
    if (run?.execution?.alongside !== undefined) throw new Error(ONLY_DRAFTS);
    const then = this.runWorkflows.get(rehearsal);
    const text = (w: Workflow): string => JSON.stringify({ ...w, updatedAt: '' });
    const kept = run === undefined ? undefined : this.nestedDefinitions.get(run.id);
    const below = this.workflowsBelow(workflow);
    const same =
      run?.execution?.options.rehearsal === true &&
      run.workflowId === workflow.id &&
      then !== undefined &&
      text(then) === text(workflow) &&
      (kept?.length ?? 0) === below.length &&
      below.every((now) => kept?.some((before) => text(before) === text(now)));
    if (!same)
      throw new Error(
        'This workflow, or one that it runs, changed after the rehearsal. Rehearse it again.',
      );
  }

  /** What has to be right before a run starts. Gives the workflows below. */
  private checkStart(
    workflow: Workflow,
    inputs: Record<string, string> | undefined,
    runOptions: RunOptions,
    nested: boolean,
    trial = false,
  ): Workflow[] {
    validateRunOptions(workflow, runOptions);
    const below = nested ? [] : this.workflowsBelow(workflow);
    const structural = [
      ...validateWorkflowLocal(workflow),
      ...(nested ? [] : checkNested(workflow, this.savedWorkflow)),
    ].filter(
      (i) =>
        i.severity === 'error' &&
        // A test answers from the example and never looks into the project.
        !(trial && i.code === 'git-dir-required'),
    );
    if (structural.length)
      throw new Error(structural.map((i) => issueLine(workflow, i)).join(' '));
    // A step of a test that is really done says itself what it lacks.
    const top = this.privacy.of(workflow);
    const chosen = privacyBelow(top, below, this.privacy.forAll());
    if (runOptions.dryRun !== true && !trial)
      for (const each of [workflow, ...below]) {
        const privacy = chosen.get(each.id) ?? top;
        // A rehearsal needs nothing for the steps it only shows.
        const shown =
          runOptions.rehearsal === true
            ? shownSteps(each, [...this.profiles.values()])
            : undefined;
        for (const node of each.nodes) {
          if (shown?.has(node.id) === true) continue;
          const problem =
            setupProblem(
              node,
              this.keys(),
              [],
              this.outlook.accounts(),
              this.websites.list(),
              this.apps.list(),
            ) ??
            (!isMotif(each) && this.replaced(node, privacy) !== null
              ? null
              : this.missingForAgent(node)) ??
            this.missingCheckers(node)[0]?.message ??
            null;
          if (problem !== null) throw new Error(problem);
        }
        const refused = this.privacyProblem(each, privacy, shown);
        if (refused !== null) throw new Error(refused);
        const copy = copyConflict(privacy, each, runOptions.rehearsal);
        if (copy !== null) throw new Error(`${copy.problem} ${copy.fix}`);
      }
    if (isMotif(workflow)) {
      validateMotif(
        workflow,
        resolveRunInputs(workflow.inputs ?? [], inputs, runOptions.dryRun),
      );
      for (const node of workflow.nodes.filter((n) => n.type === 'agent')) {
        const c = node.config;
        const profile = this.profiles.get(c.agentProfileId ?? '');
        if (
          !runOptions.dryRun &&
          (profile?.adapter !== 'claude' ||
            (profile.executable && profile.executable.split('/').at(-1) !== 'claude'))
        )
          throw new Error(
            'A summary by Motif needs an AI of Claude Code that starts the program claude. Choose the local report of Motif to do without an AI.',
          );
      }
    }
    const contextIssues = validateWorkflowLocal(workflow).filter(
      (issue) =>
        issue.severity === 'error' &&
        issue.code.startsWith('agent-') &&
        /session|context/.test(issue.code),
    );
    if (contextIssues.length)
      throw new Error(contextIssues.map((issue) => issueLine(workflow, issue)).join(' '));
    for (const node of workflow.nodes) {
      if (
        runOptions.dryRun ||
        node.type !== 'agent' ||
        node.config.sessionGroup === undefined
      )
        continue;
      const profile = this.profiles.get(node.config.agentProfileId ?? '');
      if (!profile) throw new Error('Unknown Agent Profile.');
      const errors = validateSessionProfile(profile);
      if (errors.length) throw new Error(errors.join(' '));
    }
    return below;
  }

  /** `nested` names the step of another run that starts this one. */
  private startRun(
    wf: { definition: Workflow },
    given: Record<string, string> | undefined,
    runOptions: RunOptions,
    nested?: { origin: NestedOrigin; limits: ResolvedLimits },
    file?: RunExecution['file'],
    past?: { trial: TrialRun; memory: RunMemory | undefined },
    beside?: AlongsideRun,
  ): string {
    const workflowId = wf.definition.id;
    // An example has its own values, and nothing of this business.
    const inputs =
      past === undefined ? this.assistants.filled(wf.definition, given ?? {}) : given;
    // What a step of such a run starts belongs to the same observation.
    const above = this.runs.find((run) => run.id === nested?.origin.parentRunId);
    const alongside = beside ?? above?.execution?.alongside;
    if (alongside !== undefined && runOptions.rehearsal !== true)
      throw new Error(ONLY_DRAFTS);
    const below = this.checkStart(
      wf.definition,
      inputs,
      runOptions,
      nested !== undefined,
      past !== undefined,
    );
    const effectiveInputs = resolveRunInputs(
      wf.definition.inputs ?? [],
      inputs,
      runOptions.dryRun,
    );
    const motif = isMotif(wf.definition);
    // Steps without a folder share the workflow's workspace folder: one
    // open run there at a time (mirrors the engine).
    const workspace =
      runOptions.dryRun === true ? null : this.mockWorkspaceOf(wf.definition);
    if ((workspace !== null && !runOptions.rehearsal) || (motif && !runOptions.dryRun))
      this.ensureMockWorkspaceFree(workflowId, wf.definition.name);
    const once = file?.path === '';
    if (!runOptions.dryRun && !runOptions.rehearsal)
      this.ensureMockTaskFolderFree(wf.definition, workspace ?? undefined, once);
    // A dry run simulates steps, so it neither reads nor adds to memory.
    let memory: RunMemory | null = past?.memory ?? null;
    if (runOptions.dryRun !== true && !motif && past === undefined) {
      const name = resolveRunMemoryName(
        wf.definition,
        runOptions.memory,
        effectiveInputs,
      );
      // A rehearsal reads a memory that exists, and never starts one.
      const known = (wanted: string): boolean =>
        [...this.memories.values()].some(
          (item) => memoryNameKey(item.name) === memoryNameKey(wanted),
        );
      if (name !== null && (runOptions.rehearsal !== true || known(name))) {
        const found = this.ensureMockMemory(name);
        const entries = [...(this.memoryEntries.get(found.id) ?? [])].sort(
          (a, b) => a.createdAt.localeCompare(b.createdAt) || a.id - b.id,
        );
        memory = {
          id: found.id,
          name: found.name,
          text: renderMemory(this.withCounts(found), entries),
        };
      }
    }
    const runId = `run-mock-${String(this.counter++)}`;
    const worktree =
      runOptions.dryRun === true || runOptions.rehearsal === true || motif
        ? undefined
        : wf.definition.defaults?.worktree !== true
          ? sharedWorktree(wf.definition, this.worktreesAbove(nested?.origin.parentRunId))
          : previewWorktree(
              wf.definition,
              runId,
              mockTicketKey(
                effectiveInputs.ticket ??
                  effectiveInputs.ticketKey ??
                  effectiveInputs.ticket_key ??
                  '',
              ),
              this.mockRoot(),
            );
    const run: StoredRun = {
      id: runId,
      workflowId,
      execution: {
        options: structuredClone(runOptions),
        // Core start path mirrors native resolution: saved workflow limits
        // merged with per-run overrides, snapshotted into the run.
        resolvedLimits: nested?.limits ?? resolveLimits(wf.definition.limits, runOptions),
        consumedAgentAttempts: 0,
        ...(nested === undefined ? {} : { nested: nested.origin }),
        ...(workspace === null ? {} : { workspace }),
        ...(worktree === undefined ? {} : { worktree }),
        ...(memory === null ? {} : { memory }),
        ...(file === undefined ? {} : { file }),
        ...(once && { wholeAnswer: true }),
        ...(past === undefined ? {} : { trial: past.trial }),
        ...(alongside === undefined ? {} : { alongside }),
        language: this.languageAtStart(nested?.origin.parentRunId),
      },
      status: 'running',
      startedAt: new Date().toISOString(),
      inputs: effectiveInputs,
    };
    this.runs.unshift(run);
    this.results.set(runId, []);
    const snapshot = this.asKept(wf.definition);
    this.runWorkflows.set(runId, snapshot);
    if (below.length > 0)
      this.nestedDefinitions.set(
        runId,
        below.map((one) => this.asKept(one)),
      );
    // Simulate async execution node by node.
    this.persist();
    void this.simulate(snapshot, runId);
    return runId;
  }

  /** The one of the run above, else the one of the app now (`with_language`). */
  private languageAtStart(above: string | undefined): string {
    const parent = this.runs.find((run) => run.id === above);
    const now = this.settings.has(LANGUAGE_SETTING)
      ? appLanguage(this.settings)
      : currentLanguage().language;
    return parent?.execution?.language ?? now;
  }

  /** The first run above this one, or the run itself. */
  private firstRun(run: StoredRun): StoredRun {
    let first = run;
    for (;;) {
      const parentId = first.execution?.nested?.parentRunId;
      const parent = this.runs.find((r) => r.id === parentId);
      if (parent === undefined) return first;
      first = parent;
    }
  }

  private runsBelow(runId: string): StoredRun[] {
    const children = this.runs.filter(
      (run) => run.execution?.nested?.parentRunId === runId,
    );
    return children.flatMap((run) => [run, ...this.runsBelow(run.id)]);
  }

  /** What the runs below used; they count for this run's limits too. */
  private usedBelow(runId: string): { attempts: number; usd: number } {
    const used = { attempts: 0, usd: 0 };
    for (const run of this.runsBelow(runId)) {
      const workflow = this.runWorkflows.get(run.id);
      if (workflow === undefined || run.execution?.options.dryRun === true) continue;
      const rows = this.results.get(run.id) ?? [];
      used.attempts += countAgentAttempts(workflow, rows);
      used.usd += reportedSpend(workflow, rows).reportedUsd;
    }
    return used;
  }

  /** What a run used, with the runs below it. */
  private usedWith(runId: string): { attempts: number; usd: number } {
    const used = this.usedBelow(runId);
    const workflow = this.runWorkflows.get(runId);
    if (workflow === undefined) return used;
    const rows = this.results.get(runId) ?? [];
    return {
      attempts: used.attempts + countAgentAttempts(workflow, rows),
      usd: used.usd + reportedSpend(workflow, rows).reportedUsd,
    };
  }

  /**
   * The runs above a run count what it uses. Those with too little left for
   * `more` get as much with it (`raised_above`). Refuses "no limit" below a
   * run that has one, before anything changes.
   */
  private raiseAbove(
    run: StoredRun,
    limit: 'maxAgentAttempts' | 'spendLimitUsd',
    more: number | undefined,
  ): void {
    const raised: [RunExecution, number][] = [];
    let id = run.execution?.nested?.parentRunId;
    while (id !== undefined) {
      const above = this.runs.find((r) => r.id === id)?.execution;
      const now = above?.resolvedLimits?.[limit];
      if (above !== undefined && now !== undefined) {
        if (more === undefined) throw new Error(LIMITED_ABOVE);
        const used = this.usedWith(id);
        const needed =
          limit === 'spendLimitUsd'
            ? used.usd + more
            : Math.min(used.attempts + more, MAX_ATTEMPTS_LIMIT);
        if (needed > now) raised.push([above, needed]);
      }
      id = above?.nested?.parentRunId;
    }
    for (const [execution, value] of raised) {
      execution.resolvedLimits = { ...execution.resolvedLimits, [limit]: value };
      execution.options[limit] = value;
    }
  }

  /**
   * A run that waits for the person, but whose first run was interrupted, ended
   * with it. It failed, so that recovering the first run goes on there.
   */
  private closeOrphanedRuns(): void {
    const open = ['running', 'paused'];
    for (;;) {
      const orphan = this.runs.find((run) => {
        const id = run.execution?.nested?.parentRunId;
        const parent = this.runs.find((r) => r.id === id);
        return (
          run.status === 'paused' && parent !== undefined && !open.includes(parent.status)
        );
      });
      if (orphan === undefined) return;
      orphan.status = 'failed';
      orphan.finishedAt = new Date().toISOString();
      this.closeOpenFeedback(
        orphan.id,
        'The run was cancelled before this feedback was handled.',
      );
      const rows = this.results.get(orphan.id) ?? [];
      for (const row of rows) if (row.status === 'running') row.status = 'cancelled';
      // Not saved from here: the rest of the data is still being read.
      rows.push({
        id: rows.length + 1,
        runId: orphan.id,
        nodeId: 'run',
        status: 'failed',
        stdout: '',
        stderr: '',
        startedAt: orphan.finishedAt,
        finishedAt: orphan.finishedAt,
        error:
          'Application restarted while the run that started this one was in progress.',
      });
      this.results.set(orphan.id, rows);
    }
  }

  /** A run ended: what it started ends with it (`Engine::end_nested`). */
  private endNestedRuns(runId: string): void {
    for (const child of this.runs.filter(
      (run) =>
        run.execution?.nested?.parentRunId === runId &&
        (run.status === 'running' || run.status === 'paused'),
    ))
      this.cancelRunNow(child);
    for (const row of this.results.get(runId) ?? [])
      if (openStep([row], row.nodeId) !== null) {
        row.status = 'cancelled';
        row.finishedAt = new Date().toISOString();
        row.error = 'The run ended before this step did.';
      }
  }

  /** Go on with runs whose own run no longer waits for the person. */
  private resumeWaitingParents(): void {
    for (const run of [...this.runs]) {
      const execution = run.execution;
      if (run.status !== 'paused' || execution?.childPause === undefined) continue;
      const waits = this.runs.some(
        (r) => r.execution?.nested?.parentRunId === run.id && r.status === 'paused',
      );
      const workflow = this.runWorkflows.get(run.id);
      if (waits || workflow === undefined) continue;
      delete execution.childPause;
      delete execution.questionsPause;
      run.status = 'running';
      delete run.finishedAt;
      void this.simulate(workflow, run.id);
    }
  }

  /** Steps whose own run waits for the person. */
  private heldSteps(workflow: Workflow, runId: string): Set<string> {
    const rows = this.results.get(runId) ?? [];
    return new Set(
      nestedSteps(workflow)
        .map(({ node }) => node.id)
        .filter((id) => {
          const open = openStep(rows, id);
          const child = open && activeItem(open.progress)?.runId;
          return this.runs.find((r) => r.id === child)?.status === 'paused';
        }),
    );
  }

  private nestedUsesAi(run: StoredRun, node: WorkflowNode): boolean {
    const kept = this.nestedDefinitions.get(this.firstRun(run).id) ?? [];
    const find: WorkflowLookup = (id) => kept.find((w) => w.id === id);
    const target = find((node.config.workflowId ?? '').trim());
    if (target === undefined) return false;
    return [target, ...nestedBelow(target, find).values()].some((w) =>
      w.nodes.some((n) => n.type === 'agent'),
    );
  }

  /**
   * A step that runs another workflow (`nested.rs`): go on until its current
   * item ended or waits for the person. The caller comes back for the next.
   */
  private async mockNestedStep(
    run: StoredRun,
    workflow: Workflow,
    node: WorkflowNode,
  ): Promise<void> {
    const rows = this.results.get(run.id) ?? [];
    const kept = this.nestedDefinitions.get(this.firstRun(run).id) ?? [];
    const target = kept.find((w) => w.id === (node.config.workflowId ?? '').trim());
    const fail = (message: string): void => {
      this.pushResult(run.id, node.id, 'failed', '').error = message;
    };
    if (target === undefined) {
      fail('The workflow this step runs is not there any more. Choose another one.');
      return;
    }
    const vars = mockVariables(
      workflow,
      run,
      rows.filter((row) => row.status !== 'running'),
      run.inputs ?? {},
    );
    let open = openStep(rows, node.id);
    if (open === null) {
      let items: string[] | undefined;
      if (node.config.forEach !== undefined) {
        const text = renderPromptStrict(node.config.forEach, vars);
        if ('error' in text) {
          fail(`The list has no value for: ${text.missing.join(', ')}.`);
          return;
        }
        const list = listItems(text.rendered);
        if ('error' in list) {
          fail(list.error);
          return;
        }
        // A step that did not run made no list, not an empty one.
        const skipped = referencedVariables(node.config.forEach)
          .map(stepOfResult)
          .find((id) => id !== null && vars[`node.${id}.status`] === 'skipped');
        if (list.items.length === 0 && skipped != null) {
          const label = workflow.nodes.find((n) => n.id === skipped)?.label ?? skipped;
          fail(`There is no list: '${label}' was skipped in this run.`);
          return;
        }
        items = list.items;
      }
      const progress: NestedProgress = {
        workflowId: target.id,
        workflowName: target.name,
        ...(items === undefined ? {} : { items }),
        onItemFailure: node.config.onItemFailure ?? 'stop',
        results: [],
      };
      open = { row: this.startResult(run.id, node.id, ''), progress };
    }
    const { row, progress } = open;
    const save = (): void => {
      row.structuredJson = JSON.stringify({ ...resultMetadata(row), nested: progress });
      this.persist();
    };
    const total = nestedTotal(progress);
    if (activeItem(progress) === undefined && progress.results.length < total) {
      const index = progress.results.length;
      progress.results.push(
        await this.startMockItem(run, node, row, progress, target, vars, index),
      );
      save();
    }
    const active = activeItem(progress);
    if (active?.runId !== undefined) {
      const childId = active.runId;
      const child = (): StoredRun | undefined => this.runs.find((r) => r.id === childId);
      while (child()?.status === 'running' && run.status === 'running')
        await new Promise((resolve) => setTimeout(resolve, 50));
      if (run.status !== 'running') return;
      const status = child()?.status;
      const childRows = this.results.get(childId) ?? [];
      if (status === 'paused') active.status = 'paused';
      else if (status === 'succeeded') {
        active.status = 'succeeded';
        this.takeResult(childId, target, active);
      } else {
        const held = heldBack(childRows);
        if (held > 0) active.heldBack = held;
        active.status = 'failed';
        active.error =
          status === undefined
            ? 'The run is not there any more.'
            : status === 'cancelled'
              ? 'The run was cancelled.'
              : failureText(childRows);
        if (status === 'failed' && childRows.some(stoppedHere)) active.stopped = true;
      }
      save();
      if (status === 'paused') return;
    }
    if (!endsEarly(progress) && progress.results.length < total) return;
    const outcome = nestedOutcome(progress);
    // The outputs are in the step's result now.
    if (progress.items !== undefined)
      for (const item of progress.results) delete item.output;
    this.completeResult(row, outcome.status, outcome.output);
    if (outcome.error !== undefined) row.error = outcome.error;
    if (run.execution?.options.dryRun === true)
      row.structuredJson = JSON.stringify({ ...resultMetadata(row), simulated: true });
    if (progress.results.some((item) => item.unknown === true))
      row.structuredJson = JSON.stringify({
        ...resultMetadata(row),
        unknownAnswer: true,
      });
    save();
  }

  /** Start the run of one item, or say why it cannot (`start_item`). */
  private async startMockItem(
    run: StoredRun,
    node: WorkflowNode,
    row: StoredNodeResult,
    progress: NestedProgress,
    target: Workflow,
    vars: Record<string, string>,
    index: number,
  ): Promise<NestedItemResult> {
    const failed = (error: string): NestedItemResult => ({ status: 'failed', error });
    if (!this.workflows.has(target.id))
      return failed(`'${target.name}' was deleted, so it cannot run.`);
    const item = progress.items?.[index];
    const values =
      item === undefined ? vars : { ...vars, item, itemIndex: String(index + 1) };
    const inputs: Record<string, string> = {};
    const above = this.runWorkflows.get(run.id);
    const origins = above === undefined ? undefined : this.mockOrigins(above, run);
    const made: string[] = [];
    const theirs: string[] = [];
    const mails = above === undefined ? undefined : mailsOfRun(above, run, vars);
    for (const [name, template] of Object.entries(node.config.workflowInputs ?? {})) {
      if (template.trim() === '') continue;
      const value = renderPromptStrict(template, values);
      if ('error' in value)
        return failed(
          `The input '${name}' has no value for: ${value.missing.join(', ')}.`,
        );
      inputs[name] = value.rendered;
      if (origins !== undefined && makesValue(origins, template, node.config.forEach))
        made.push(name);
      if (mails?.has(template, node.config.forEach) === true) theirs.push(name);
    }
    const earlier = this.earlierRun(run, node, row, progress, target, inputs, index);
    if (earlier === 'deleted')
      return failed(
        'This item succeeded before, but its run was deleted, so its result is gone. Start a new run to do it again.',
      );
    const way = earlier === null ? 'afresh' : this.wayOf(earlier);
    if (earlier !== null && way === 'keep') {
      const kept: NestedItemResult = {
        runId: earlier.id,
        status: 'succeeded',
        reused: true,
      };
      this.takeResult(earlier.id, target, kept);
      return kept;
    }
    if (this.runsBelow(this.firstRun(run).id).length >= MAX_NESTED_RUNS)
      return failed(
        `This run already started ${String(MAX_NESTED_RUNS)} runs of other workflows, the most it can.`,
      );
    const dryRun = run.execution?.options.dryRun === true;
    const own = resolveLimits(target.limits, {});
    const used = this.usedWith(run.id);
    for (;;) {
      if (run.status !== 'running') return failed('The run was cancelled.');
      const refused = dryRun ? null : this.approvalProblem(run);
      if (refused !== null) return failed(refused);
      const busy = this.runs.filter(
        (r) =>
          r.workflowId === target.id &&
          (r.status === 'running' || r.status === 'paused') &&
          !isPractice(r),
      );
      // A folder in use by a run that goes on is waited for; one that waits
      // for the person is not.
      if (dryRun || busy.length === 0 || this.mockWorkspaceOf(target) === null) break;
      if (busy.some((r) => r.status === 'paused'))
        return failed(
          `Another run of '${target.name}' waits for you and keeps its folder. Finish or cancel that run first.`,
        );
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    const nested = {
      origin: {
        parentRunId: run.id,
        nodeId: node.id,
        resultId: row.id,
        index,
        total: nestedTotal(progress),
        ...(item === undefined ? {} : { item: item.slice(0, 120) }),
        ...(made.length === 0 ? {} : { made }),
        ...(theirs.length === 0 ? {} : { theirs }),
      },
      limits: dryRun ? own : limitsBelow(own, run.execution?.resolvedLimits ?? {}, used),
    };
    try {
      // A failed item goes on where it stopped, in its folder. When that folder
      // is gone, the item starts from its first step, but never when that would
      // do something once more.
      if (earlier !== null && way === 'goOn') {
        const problem = this.folderProblem(earlier, target, run.id);
        if (problem === null)
          return {
            runId: this.continueNested(earlier, target, nested),
            status: 'running',
          };
        if (this.didSomething(earlier.id))
          return failed(
            `${problem} Starting this item from its first step would do its finished steps twice.`,
          );
      }
      const runId = this.startRun(
        { definition: target },
        inputs,
        dryRun
          ? { dryRun, fixtures: simulatedFixtures(target, this.decides(nested.origin)) }
          : run.execution?.options.rehearsal === true
            ? { rehearsal: true }
            : {},
        nested,
      );
      return { runId, status: 'running' };
    } catch (error) {
      return failed(errorMessage(error));
    }
  }

  /** Why a failed item cannot go on in its folder, or null. */
  private folderProblem(
    source: StoredRun,
    target: Workflow,
    parentRunId: string,
  ): string | null {
    try {
      this.recoveredWorktree(source, target, source.id, parentRunId);
      return null;
    } catch (error) {
      return errorMessage(error);
    }
  }

  /** Whether starting this run again would do something a second time, also in
   * the runs that it started and that failed. */
  private didSomething(runId: string, depth = 0): boolean {
    const nodes = this.runWorkflows.get(runId)?.nodes;
    if (nodes === undefined || depth > MAX_NESTED_DEPTH) return true;
    const { rows, worked } = this.history(runId);
    return (
      nodes.some((node) => worked.has(node.id) && leavesAMark(node)) ||
      rows
        .flatMap((row) => nestedProgress(row)?.results ?? [])
        .some((item) =>
          item.runId === undefined
            ? item.status === 'succeeded'
            : this.didSomething(item.runId, depth + 1),
        )
    );
  }

  /**
   * The results of a run, with those that it was to take from the runs before
   * it and did not get to (`earlier.rs`).
   */
  private history(runId: string): History {
    let rows = this.results.get(runId) ?? [];
    const current = currentResults(rows);
    const worked = new Set(
      current.filter((row) => row.status === 'succeeded').map((row) => row.nodeId),
    );
    const run = this.runs.find((r) => r.id === runId);
    const source = this.runs.find((r) => r.id === run?.execution?.recoveredFrom);
    if (run === undefined || source === undefined) return { rows, worked };
    const before = this.history(source.id);
    const corrected = correctedSteps(rows);
    const choices = choicesOf(run);
    const found: StoredNodeResult[] = [];

    // Results that it was to use again, and answers of the person.
    const seeds = this.recoverySeeds.get(runId) ?? [];
    for (const step of new Set(seeds.map((row) => row.nodeId))) {
      const own = current.filter((row) => row.nodeId === step);
      const last = own.at(-1);
      if (corrected.has(step) || (last !== undefined && !isDone(last))) continue;
      const used = own.filter(isDone).length;
      found.push(...seeds.filter((row) => row.nodeId === step).slice(used));
    }

    // The items of a list that were done, or stopped half way.
    const workflow = this.runWorkflows.get(runId);
    for (const { node } of workflow === undefined ? [] : nestedSteps(workflow)) {
      if (
        choices[node.id] === 'reuse' ||
        corrected.has(node.id) ||
        this.worksOnNewResults(run, node.id, rows)
      )
        continue;
      const earlier = currentResults(before.rows).filter((r) => r.nodeId === node.id);
      const last = earlier.at(-1);
      if (last === undefined) continue;
      // The person chose to do all of it again, unless its files are gone.
      if (last.status === 'succeeded' && !this.undoneSteps(source).includes(node.id))
        continue;
      const own = current.filter((row) => row.nodeId === node.id);
      const mine = own.at(-1);
      if (mine === undefined) {
        found.push(...earlier);
        continue;
      }
      const [old, now] = [nestedProgress(last), nestedProgress(mine)];
      if (own.length !== earlier.length || old === null || now === null) continue;
      const nested = withEarlier(now, old);
      if (nested !== null)
        rows = rows.map((row) =>
          row.id === mine.id
            ? {
                ...row,
                structuredJson: JSON.stringify({ ...resultMetadata(row), nested }),
              }
            : row,
        );
    }
    // What it was to do again and did not get to.
    for (const [step, choice] of Object.entries(choices))
      if (
        choice !== 'reuse' &&
        before.worked.has(step) &&
        !rows.some((row) => row.nodeId === step)
      )
        worked.add(step);
    for (const row of found) if (row.status === 'succeeded') worked.add(row.nodeId);
    return { rows: [...rows, ...found], worked };
  }

  /** What a run that goes on does with the run that an item had (`way_of`). */
  private wayOf(run: StoredRun): Way {
    // Without its files, a finished item is not finished any more.
    if (run.status === 'succeeded')
      return this.undoneSteps(run).length === 0 ? 'keep' : 'afresh';
    return run.status === 'failed' && this.history(run.id).rows.length > 0
      ? 'goOn'
      : 'afresh';
  }

  /** Every step of an item that worked, when it starts afresh (`all_of`). */
  private allOf(item: NestedItemResult, above: Again, depth: number): Again[] {
    if (item.runId === undefined) return [];
    const workflow = this.runWorkflows.get(item.runId);
    // Its run was deleted. It worked, and nobody knows more.
    if (workflow === undefined)
      return item.status === 'succeeded'
        ? [{ id: above.id.replace(/\/$/, ''), name: above.name.replace(/: $/, '') }]
        : [];
    const { rows, worked } = this.history(item.runId);
    return workflow.nodes
      .filter((node) => isEffectful(node.type))
      .flatMap((node) => {
        const step = stepOf(above, node);
        if (worked.has(node.id)) return [step];
        const last = currentResults(rows).filter((row) => row.nodeId === node.id);
        const progress = nestedProgress(last.at(-1));
        if (progress === null || depth > MAX_NESTED_DEPTH) return [];
        return progress.results.flatMap((one, index) =>
          this.allOf(one, itemOf(step, progress, index), depth + 1),
        );
      });
  }

  /** Whether a strict condition above reads this run's result (`decides`). */
  private decides(origin: NestedOrigin): boolean {
    const workflow = this.runWorkflows.get(origin.parentRunId);
    if (origin.item !== undefined || workflow === undefined) return false;
    if (strictSources(workflow).has(origin.nodeId)) return true;
    if (!finalStepIds(workflow).has(origin.nodeId)) return false;
    const parent = this.runs.find((r) => r.id === origin.parentRunId);
    const above = parent?.execution?.nested;
    return above !== undefined && this.decides(above);
  }

  /** Take what a run that succeeded gives to the step above (`take_result`). */
  private takeResult(runId: string, target: Workflow, item: NestedItemResult): void {
    const row = this.resultRow(runId, target);
    item.output = textOf(row);
    if (row !== undefined && hasNoAnswer(row)) item.unknown = true;
    const held = heldBack(this.results.get(runId) ?? []);
    if (held > 0) item.heldBack = held;
  }

  private resultRow(runId: string, target: Workflow): StoredNodeResult | undefined {
    const workflow = this.runWorkflows.get(runId) ?? target;
    const rows = this.results.get(runId) ?? [];
    const origin = this.runs.find((r) => r.id === runId)?.execution?.nested;
    return origin !== undefined && this.decides(origin)
      ? strictRow(workflow, rows)
      : resultRow(workflow, rows);
  }

  /**
   * An automation was approved with what the workflows below it could do. A
   * profile may have got more rights since the run started (`still_approved`).
   */
  private approvalProblem(run: StoredRun): string | null {
    const first = this.firstRun(run);
    const { automationKind: kind, automationId: id = '' } = first.inputs ?? {};
    const below = this.nestedDefinitions.get(first.id) ?? [];
    const automation =
      kind === 'schedule'
        ? this.schedules.get(id)
        : kind === 'watcher'
          ? this.watchers.get(id)
          : undefined;
    return automation === undefined || below.length === 0
      ? null
      : nestedTrustError(below, this.effectiveProfiles(), automation.approvedRisks ?? []);
  }

  /** The worktrees of the runs above, the nearest first (`worktrees_above`). */
  private worktreesAbove(parentRunId: string | undefined): RunWorktree[] {
    const found: RunWorktree[] = [];
    for (let id = parentRunId; id !== undefined;) {
      const execution = this.runs.find((r) => r.id === id)?.execution;
      if (execution?.worktree !== undefined) found.push(execution.worktree);
      id = execution?.nested?.parentRunId;
    }
    return found;
  }

  /** A step before this one ran again, or was corrected (`works_on_new_results`). */
  private worksOnNewResults(
    run: StoredRun,
    nodeId: string,
    now: StoredNodeResult[],
  ): boolean {
    if (correctedSteps(now).has(nodeId)) return true;
    const choices = run.execution?.recoveryChoices ?? {};
    const again = now
      .filter((row) => row.status !== 'skipped' && row.nodeId !== nodeId)
      .filter((row) => choices[row.nodeId] === 'replay')
      .map((row) => row.nodeId);
    const workflow = this.runWorkflows.get(run.id);
    if (again.length === 0) return false;
    return (
      workflow === undefined || downstreamClosure(workflow, new Set(again)).has(nodeId)
    );
  }

  /** The run this item had in the run that this one recovers. */
  private earlierRun(
    run: StoredRun,
    node: WorkflowNode,
    row: StoredNodeResult,
    progress: NestedProgress,
    target: Workflow,
    inputs: Record<string, string>,
    index: number,
  ): StoredRun | 'deleted' | null {
    const source = run.execution?.recoveredFrom;
    if (source === undefined) return null;
    const now = this.results.get(run.id) ?? [];
    if (this.worksOnNewResults(run, node.id, now)) return null;
    // Only the visit that the failed run ended in is continued.
    const visit = now.filter((r) => r.nodeId === node.id && r.id < row.id).length;
    // What a feedback correction replaced there does not count as a visit.
    const before = currentResults(this.history(source).rows).filter(
      (r) => r.nodeId === node.id,
    );
    if (before.length !== visit + 1) return null;
    // The step had succeeded, so the person chose to do all of it again. Only
    // when they put back files of some items, the others are kept.
    const failed = this.runs.find((r) => r.id === source);
    if (
      before.at(-1)?.status === 'succeeded' &&
      (failed === undefined || !this.undoneSteps(failed).includes(node.id))
    )
      return null;
    const earlier = nestedProgress(before.at(-1));
    const result = earlier?.results[index];
    if (
      earlier === null ||
      result?.runId === undefined ||
      earlier.workflowId !== target.id ||
      earlier.items?.[index] !== progress.items?.[index]
    )
      return null;
    const child = this.runs.find((r) => r.id === result.runId);
    // Doing it again could publish something twice.
    if (child === undefined) return result.status === 'succeeded' ? 'deleted' : null;
    return sameContent(
      child.inputs ?? {},
      resolveRunInputs(target.inputs ?? [], this.assistants.filled(target, inputs)),
    )
      ? child
      : null;
  }

  private async simulate(workflow: Workflow, runId: string): Promise<void> {
    try {
      const told = languageOfMockResults(
        workflow,
        this.runs.find((run) => run.id === runId),
      );
      if (told !== undefined && !hasWordsOf(told)) await loadWordsOf(told);
      await this.simulateInner(workflow, runId);
    } catch (error) {
      const run = this.runs.find((r) => r.id === runId);
      if (run?.status === 'running') {
        run.status = 'failed';
        run.finishedAt = new Date().toISOString();
        this.pushResult(runId, 'run', 'failed', '').error = errorMessage(error);
      }
    } finally {
      const status = this.runs.find((r) => r.id === runId)?.status;
      if (status === 'failed')
        this.closeOpenFeedback(
          runId,
          'The run failed before this feedback was handled. Go on with the run to handle it there.',
        );
      if (status === 'cancelled')
        this.closeOpenFeedback(
          runId,
          'The run was cancelled before this feedback was handled.',
        );
      // A finished run adds its notes to the memory it continued.
      if (status === 'succeeded' || status === 'failed') this.recordMockRunMemory(runId);
      if (status !== 'running' && status !== 'paused') this.endNestedRuns(runId);
      this.releaseMockWorktree(runId);
      this.persist();
      this.resumeWaitingParents();
    }
  }
  private async simulateInner(workflow: Workflow, runId: string): Promise<void> {
    // Static reachability includes every condition branch. Only disconnected
    // nodes are skipped here; approval replay preserves their existing rows.
    const reachable = new Set<string>();
    const start = workflow.nodes.find((node) => node.type === 'start');
    const pending = start ? [start.id] : [];
    while (pending.length > 0) {
      const id = pending.pop();
      if (id === undefined || reachable.has(id)) continue;
      reachable.add(id);
      for (const edge of workflow.edges) {
        if (edge.source === id) pending.push(edge.target);
      }
    }
    for (const node of workflow.nodes) {
      if (
        !reachable.has(node.id) &&
        !(this.results.get(runId) ?? []).some((row) => row.nodeId === node.id)
      ) {
        this.pushResult(runId, node.id, 'skipped', '');
      }
    }
    for (;;) {
      const run = this.runs.find((r) => r.id === runId);
      if (run === undefined || run.status !== 'running') return;
      const results = this.results.get(runId) ?? [];
      const graph = replayGraph(workflow, results);
      if (graph.error) throw new Error(graph.error);
      for (const id of graph.skipped) this.pushResult(runId, id, 'skipped', '');
      // A step that runs a workflow holds other such steps until its whole list
      // is done and, with an attempt limit, AI steps.
      const held = this.heldSteps(workflow, runId);
      const begun = new Set(
        nestedSteps(workflow)
          .map(({ node }) => node.id)
          .filter((id) => openStep(results, id) !== null),
      );
      if (begun.size > 0) {
        const limited =
          run.execution?.resolvedLimits?.maxAgentAttempts !== undefined &&
          run.execution.options.dryRun !== true;
        graph.ready = graph.ready.filter((id) => {
          if (begun.has(id)) return !held.has(id);
          const type = workflow.nodes.find((n) => n.id === id)?.type;
          return type !== 'workflow' && !(limited && type === 'agent');
        });
      }
      // Everything that could run has: the rest waits for answers, or for a
      // run that a step started.
      if (graph.ready.length === 0 && (graph.asking.length > 0 || held.size > 0)) {
        this.pauseForPerson(run, graph.asking.length > 0);
        return;
      }
      // Feedback checkpoints, as in the engine: other ready work first, then
      // the waiting feedback, before any publishing step, approval or end.
      let nodeId = graph.ready[0];
      const nodeOf = (id: string): WorkflowNode | undefined =>
        workflow.nodes.find((n) => n.id === id);
      if (this.feedbackWaiting(runId) || this.finishedCorrections(runId) > 0) {
        const others = graph.ready.filter((id) => !isCheckpoint(nodeOf(id)));
        if (others.length > 0) nodeId = others[0];
        else {
          if (this.mockFeedbackRound(workflow, run) === 'pause') return;
          continue;
        }
      } else if (
        (this.feedback.get(runId) ?? []).some((item) => item.status === 'correcting')
      ) {
        // Publishing and finishing wait for corrections in progress, as the
        // engine's cutoff claim does. Only a real dispatch publishes: a step
        // recovery skips or reuses goes on.
        const corrected = correctedSteps(results);
        const free = graph.ready.filter((id) => {
          const step = nodeOf(id);
          const choice = corrected.has(id)
            ? undefined
            : run.execution?.recoveryChoices?.[id];
          return (
            step === undefined ||
            !isPublicationStep(step) ||
            choice === 'skip' ||
            choice === 'reuse'
          );
        });
        if (free.length > 0) nodeId = free[0];
        else {
          // Nothing else can run: the corrections cannot run before this
          // step, so the person decides.
          const open = (this.feedback.get(runId) ?? [])
            .filter((item) => item.status === 'correcting')
            .map((item) => item.id);
          this.updateFeedback(open, {
            status: 'needs-attention',
            decision:
              graph.ready.length === 0
                ? 'Its correction could not run before the run finished.'
                : 'Its correction could not run before the next publishing step.',
          });
          continue;
        }
      }
      if (nodeId === undefined) {
        if (run.execution) {
          run.execution.feedback ??= {};
          run.execution.feedback.closed = true;
        }
        break;
      }
      const node = workflow.nodes.find((n) => n.id === nodeId);
      if (!node) continue;

      const execution = run.execution;
      // A step that a rehearsal only shows starts nothing and costs nothing.
      const why =
        execution?.options.rehearsal === true
          ? this.shownIn(workflow, run, node, results)
          : null;
      // A step that is not finished ends every kind of run (`unfinished` in the
      // engine). A test on past work can go on with the answer of n8n.
      const isOpen = missingIn(node) !== undefined;
      const tested = isOpen
        ? (this.trials.knownAnswer(run, node, results) ?? {
            status: 'failed',
            answer: '',
            about: { notDispatched: true },
          })
        : this.testedAnswer(workflow, run, node, results, why);
      if (tested !== null) {
        const row = this.pushResult(runId, nodeId, tested.status, tested.answer);
        row.durationMs = 0;
        row.structuredJson = JSON.stringify(tested.about);
        if (tested.error !== undefined) row.error = tested.error;
        if (isOpen && tested.status === 'failed') row.error = stoppedText(node);
        await new Promise((resolve) => setTimeout(resolve, 0));
        continue;
      }
      // Reuse and skip choices stop applying once a feedback correction
      // reruns the step (`superseded_by_corrections` in the engine).
      const superseded = correctedSteps(results).has(nodeId);
      const choice = superseded ? undefined : execution?.recoveryChoices?.[nodeId];
      const spend = reportedSpend(workflow, results, execution?.options.dryRun);
      const below = this.usedBelow(runId);
      spend.reportedUsd += below.usd;
      // Going on with a run that is already started starts nothing new.
      const open = openStep(results, nodeId);
      const collecting = open !== null && activeItem(open.progress) !== undefined;
      const spendLimit = execution && spendLimitOf(execution);
      if (
        typeof spendLimit === 'number' &&
        spend.reportedUsd >= spendLimit &&
        isEffectful(node.type) &&
        why === null &&
        !collecting &&
        !decidedFor(results, nodeId) &&
        choice !== 'reuse' &&
        choice !== 'skip'
      ) {
        this.pauseForSpend(run, spend.reportedUsd);
        return;
      }
      // Enforced Agent-attempt budget (mock mirrors native dispatch gating).
      // Simulated dry runs never consume the budget.
      const usageMax = execution?.resolvedLimits?.maxAgentAttempts;
      if (
        usageMax !== undefined &&
        execution?.options.dryRun !== true &&
        why === null &&
        !decidedFor(results, nodeId) &&
        (node.type === 'agent' ||
          (node.type === 'workflow' && !collecting && this.nestedUsesAi(run, node))) &&
        choice !== 'reuse' &&
        choice !== 'skip'
      ) {
        const consumed =
          countAgentAttempts(workflow, this.results.get(runId) ?? []) + below.attempts;
        if (execution) execution.consumedAgentAttempts = consumed;
        if (consumed >= usageMax && execution) {
          this.pauseForUsage(run, consumed, usageMax);
          return;
        }
      }
      // Only a real dispatch publishes, once the guards let it run: a skipped
      // or reused step never opens the cutoff.
      if (
        isPublicationStep(node) &&
        run.execution &&
        run.execution.options.rehearsal !== true &&
        choice !== 'skip' &&
        choice !== 'reuse'
      ) {
        run.execution.feedback ??= {};
        run.execution.feedback.publicationStarted ??= {
          nodeId,
          label: node.label ?? nodeId,
          at: new Date().toISOString(),
        };
      }
      if (isEffectful(node.type) && choice === 'skip') {
        this.pushResult(runId, nodeId, 'skipped', '').error = LEFT_OUT;
        continue;
      }
      const seed = this.recoverySeeds.get(runId)?.filter((r) => r.nodeId === nodeId)[
        graph.visits.get(nodeId) ?? 0
      ];
      const carried = !superseded && isCarried(node) && seed !== undefined;
      if (carried && node.type === 'data' && !isPractice(run)) {
        const key = `${workflow.id}/${nodeId}`;
        const known = this.seen.get(key) ?? [];
        const own = known.filter((item) => item.runId === seed.runId);
        const others = this.seenBefore(workflow.id, nodeId, runId);
        if (own.some(({ item }) => others.has(item))) throw new Error(HANDLED_SINCE);
        this.seen.set(key, [...known, ...own.map((item) => ({ ...item, runId }))]);
      }
      if (carried || (isEffectful(node.type) && choice === 'reuse')) {
        if (!seed)
          throw new Error('No reusable result for this visit; choose replay instead.');
        const row = this.pushResult(runId, nodeId, 'succeeded', seed.stdout);
        row.stderr = seed.stderr;
        row.durationMs = 0;
        const metadata = resultMetadata(seed);
        delete metadata.agentSession;
        delete metadata.agentUsage;
        delete metadata.agentActivity;
        row.structuredJson = JSON.stringify({
          ...metadata,
          reusedFrom: { runId: seed.runId, resultId: seed.id },
        });
        continue;
      }
      if (why !== null) {
        try {
          const { answer, about } = this.shownStep(workflow, run, node, results, why);
          const status = node.type === 'approval' ? 'approved' : 'succeeded';
          const row = this.pushResult(runId, nodeId, status, answer);
          row.durationMs = 0;
          row.structuredJson = JSON.stringify(about);
        } catch (error) {
          this.pushResult(runId, nodeId, 'failed', '').error = errorMessage(error);
        }
        await new Promise((resolve) => setTimeout(resolve, 0));
        continue;
      }
      // Without a result of its own, a step that runs a workflow goes through
      // it, as a dry run too.
      if (
        node.type === 'workflow' &&
        !(
          execution?.options.dryRun === true &&
          execution.options.fixtures?.[nodeId] !== undefined
        )
      ) {
        await this.mockNestedStep(run, workflow, node);
        continue;
      }
      if (isEffectful(node.type) && execution?.options.dryRun) {
        const offset = results.filter(
          (r) =>
            r.nodeId === nodeId && ['succeeded', 'failed', 'retrying'].includes(r.status),
        ).length;
        const policy = node.config.retry;
        const attempts = Math.min(10, Math.max(1, policy?.maxAttempts ?? 1));
        for (let attempt = 1; attempt <= attempts; attempt++) {
          const fixture = execution.options.fixtures?.[nodeId]?.[offset + attempt - 1];
          if (!fixture) {
            const row = this.pushResult(runId, nodeId, 'failed', '');
            row.error =
              'Missing fixture for this visit/attempt. No real tool was executed.';
            break;
          }
          const status =
            fixture.status === 'succeeded'
              ? 'succeeded'
              : attempt === attempts
                ? 'failed'
                : 'retrying';
          // A sample answer is tested like a real one.
          const now = mockVariables(workflow, run, results, run.inputs ?? {});
          const judge =
            status === 'succeeded' && node.type === 'agent'
              ? judgeOf(workflow, node, now, mailsOfRun(workflow, run, now))
              : null;
          const broken = judge?.broken(fixture.stdout ?? '') ?? [];
          const row = this.pushResult(
            runId,
            nodeId,
            broken.length > 0 ? 'failed' : status,
            fixture.stdout ?? '',
          );
          if (broken.length > 0) row.error = problemOf(broken, false);
          row.stderr = fixture.stderr ?? '';
          row.attempt = attempt;
          row.durationMs = 0;
          row.exitCode = fixture.exitCode ?? (status === 'succeeded' ? 0 : 1);
          row.structuredJson = JSON.stringify({
            ...fixture.structured,
            simulated: true,
            // What a Command step would have run (never looked up).
            ...(node.type === 'command'
              ? { command: mockStepCommand(workflow, runId, node, run.inputs ?? {}) }
              : {}),
            ...(judge === null ? {} : { checks: judge.mark(broken) }),
            ...(status === 'succeeded'
              ? {
                  ...sampleMark(node, [...this.profiles.values()]),
                  ...sampleKept(node, row.stdout),
                  ...sampleChecked(node, row.stdout),
                  ...sampleReviewed(node, row.stdout),
                }
              : {}),
            ...(status === 'succeeded' && node.config.appAction !== undefined
              ? appAbout(
                  node.config.appAction,
                  sampleAppValues(node.config.appAction, row.stdout),
                )
              : {}),
            ...this.correctionMeta(runId, nodeId),
          });
          if (status !== 'retrying') break;
          const delay = Math.min(
            60000,
            (policy?.delayMs ?? 0) * (policy?.backoff ? 2 ** (attempt - 1) : 1),
          );
          await new Promise((resolve) => setTimeout(resolve, delay));
          if (this.runs.find((r) => r.id === runId)?.status !== 'running') return;
        }
        await new Promise((resolve) => setTimeout(resolve, 0));
        continue;
      }
      if (node.type === 'approval') {
        // A yes to exact words does not count for another run.
        const isExact = node.config.exact === true && !isPractice(run);
        if (seed && !superseded && !isExact) {
          const row = this.pushResult(runId, nodeId, 'approved', seed.stdout);
          row.structuredJson = JSON.stringify({
            reusedFrom: { runId: seed.runId, resultId: seed.id },
          });
          continue;
        }
        const fixtures = execution?.options.dryRun
          ? execution.options.fixtures?.[nodeId]
          : undefined;
        if (fixtures) {
          const fixture = fixtures[graph.visits.get(nodeId) ?? 0];
          if (!fixture) throw new Error('Missing approval fixture for this visit.');
          if (fixture.status !== 'paused') {
            this.pushResult(runId, nodeId, fixture.status, fixture.stdout ?? '');
            continue;
          }
        }
        const standing =
          superseded || execution?.options.dryRun === true || node.config.exact === true
            ? null
            : this.standingPass(run, nodeId);
        if (standing !== null) {
          const row = this.pushResult(runId, nodeId, 'approved', '');
          row.structuredJson = JSON.stringify({ standing });
          this.persist();
          continue;
        }
        const exact =
          node.config.exact === true ? this.exactNow(workflow, run, nodeId) : null;
        // All of it went out in an earlier try, so there is nothing to ask.
        if (
          exact !== null &&
          exact.blocked === undefined &&
          exact.later === undefined &&
          exact.actions.length > 0 &&
          exact.actions.every((action) => action.done === true)
        ) {
          const row = this.pushResult(runId, nodeId, 'approved', '');
          row.structuredJson = JSON.stringify({ exact, sent: true });
          this.persist();
          continue;
        }
        run.status = 'paused';
        // Like the core: the approval's message is the paused row's error.
        const paused = this.pushResult(runId, nodeId, 'paused', '');
        if (exact !== null) paused.structuredJson = JSON.stringify({ exact });
        else if (!isPractice(run))
          paused.structuredJson = JSON.stringify({ asked: this.askedNow(run) });
        const vars = mockVariables(workflow, run, results, run.inputs ?? {});
        paused.error = approvalText(node.config.message ?? '', vars);
        this.persist();
        return;
      }
      if (node.type === 'condition') {
        let outcome: boolean;
        try {
          outcome =
            node.config.condition === undefined ||
            evalCondition(
              node.config.condition,
              mockVariables(workflow, run, results, run.inputs ?? {}),
              languageOfMockResults(workflow, run),
            );
        } catch (error) {
          this.pushResult(runId, nodeId, 'failed', '').error =
            `Condition error: ${errorMessage(error)}`;
          continue;
        }
        // Like the engine's condition rows: the branch is also structured.
        const row = this.pushResult(runId, nodeId, 'succeeded', String(outcome));
        row.structuredJson = JSON.stringify({ branch: String(outcome) });
        continue;
      }
      if (
        node.type === 'http' ||
        node.type === 'data' ||
        node.type === 'wait' ||
        node.type === 'message' ||
        node.type === 'file'
      ) {
        await this.mockPlainStep(workflow, run, node);
        if (this.runs.find((r) => r.id === runId)?.status !== 'running') return;
        continue;
      }
      if (
        node.type === 'git' ||
        node.type === 'github' ||
        node.type === 'ticket' ||
        node.type === 'mcp'
      ) {
        await new Promise((resolve) => {
          this.timers.set(runId, setTimeout(resolve, 350));
        });
        const stillRunning = this.runs.find((r) => r.id === runId)?.status === 'running';
        if (!stillRunning) return;
        if (node.type === 'git' && node.config.gitOp?.op === 'activity') {
          const history = run.inputs?.motifWorkflow?.trim() ?? '';
          if (history && (history === workflow.id || !this.workflows.has(history))) {
            const row = this.pushResult(runId, nodeId, 'failed', '');
            row.error =
              'Run history unavailable. Choose another existing workflow ID or clear the source.';
            run.status = 'failed';
            run.finishedAt = new Date().toISOString();
            this.persist();
            return;
          }
          const gh = run.inputs?.motifGitHub?.trim() ?? '';
          const scope = JSON.stringify([
            node.config.workingDir?.trim() || workflow.defaults?.repoDir,
            gh,
            history,
          ]);
          const previous = this.runs
            .filter(
              (r) =>
                r.workflowId === workflow.id &&
                r.status === 'succeeded' &&
                !r.execution?.options.dryRun,
            )
            .map((r) =>
              this.results
                .get(r.id)
                ?.find(
                  (v) => v.nodeId === nodeId && resultMetadata(v).motifScope === scope,
                ),
            )
            .find((v) => v !== undefined);
          const prior = previous ? resultMetadata(previous).motifKeys : [];
          const recent = this.runs
            .filter((r) => history !== '' && r.workflowId === history && r.finishedAt)
            .slice(0, 20);
          const changes = [
            ['commit', 'Sample commit (browser mock)'],
            ...(gh ? [['pr', 'Sample pull request (browser mock)']] : []),
            ...recent.map((r) => [r.id, r.id + ' · ' + r.status]),
          ];
          const fresh = changes.filter(
            ([key]) => !Array.isArray(prior) || !prior.includes(key),
          );
          const limit = Number(run.inputs?.motifLimit ?? '0');
          const used = this.runs
            .filter((r) => r.workflowId === workflow.id && !r.execution?.options.dryRun)
            .reduce(
              (sum, r) =>
                sum +
                (this.results.get(r.id) ?? []).filter(
                  (row) =>
                    row.status !== 'skipped' &&
                    Date.parse(row.startedAt) >= Date.now() - 86400000 &&
                    this.runWorkflows
                      .get(r.id)
                      ?.nodes.some((n) => n.type === 'agent' && n.id === row.nodeId),
                ).length,
              0,
            );
          const summarize = fresh.length > 0 && used < limit;
          let text =
            fresh.length === 0
              ? '**No changes since the last successful check.** No AI summary requested.'
              : fresh.map(([, label]) => '- ' + (label ?? '')).join('\n');
          if (summarize) text = '## Changes to summarize\n\n' + text;
          else if (fresh.length && run.inputs?.motifLimit !== undefined)
            text +=
              limit === 0
                ? '\n\nAI summary disabled.'
                : '\n\nAI summary skipped. The 24-hour limit was reached.';
          const row = this.pushResult(runId, nodeId, 'succeeded', text);
          row.structuredJson = JSON.stringify({
            provenance: 'git',
            motifScope: scope,
            motifKeys: changes.map(([key]) => key),
            motifSummary: summarize,
          });
          continue;
        }
        if (node.type === 'ticket') {
          const key = renderPromptStrict(
            node.config.ticketKey ?? '',
            mockVariables(workflow, run, results, run.inputs ?? {}),
          );
          if ('error' in key) {
            const row = this.pushResult(runId, nodeId, 'failed', '');
            row.error = key.error;
            run.status = 'failed';
            run.finishedAt = new Date().toISOString();
            return;
          }
          const ticketKey = mockTicketKey(key.rendered);
          const row = this.pushResult(
            runId,
            nodeId,
            'succeeded',
            `Mock ticket ${ticketKey} (browser mock, no remote lookup).`,
          );
          row.structuredJson = JSON.stringify({
            simulated: true,
            ticket: {
              key: ticketKey,
              title: `Mock ticket ${ticketKey}`,
              description: 'Simulated ticket details.',
              status: 'Mock',
              url: '',
              acceptanceCriteria: [],
            },
          });
        } else if (
          node.type === 'github' &&
          (node.config.githubOp?.op === 'issueDetails' ||
            node.config.githubOp?.op === 'commentIssue')
        ) {
          const op = node.config.githubOp;
          // Number 0 reads the issueNumber input like the engine: leading
          // '#' marks dropped, then a whole number above 0.
          const raw = (run.inputs?.issueNumber ?? '').trim().replace(/^#+/, '');
          const fromInput = /^\+?\d+$/.test(raw) ? Number(raw) : 0;
          const value = op.number > 0 ? op.number : fromInput;
          if (!(value > 0) || !Number.isSafeInteger(value)) {
            const row = this.pushResult(runId, nodeId, 'failed', '');
            row.error = 'Issue number is 0: provide inputs.issueNumber.';
            run.status = 'failed';
            run.finishedAt = new Date().toISOString();
            this.persist();
            return;
          }
          const number = String(value);
          if (op.op === 'commentIssue') {
            this.mockOutsideWork(workflow, run, node);
            this.pushResult(
              runId,
              nodeId,
              'succeeded',
              `Comment on issue #${number} (browser mock, nothing posted).`,
            );
            continue;
          }
          // Shaped like a Ticket step, as in the engine: {{ticket.*}} works.
          const row = this.pushResult(
            runId,
            nodeId,
            'succeeded',
            `#${number} Mock issue ${number} (browser mock, no remote lookup).`,
          );
          row.structuredJson = JSON.stringify({
            simulated: true,
            ticket: {
              key: `#${number}`,
              title: `Mock issue ${number}`,
              description: 'Simulated issue details.',
              status: 'open',
              url: '',
              acceptanceCriteria: [],
            },
          });
        } else if (node.type === 'github' && isReviewOp(node.config.githubOp)) {
          this.mockReview(workflow, run, node, node.config.githubOp);
        } else {
          if (node.type === 'github') this.mockOutsideWork(workflow, run, node);
          this.pushResult(
            runId,
            nodeId,
            'succeeded',
            `mock-integration$ ${node.type} node (browser mock, no processes spawned).`,
          );
        }
        continue;
      }
      if (node.type === 'agent') {
        if (
          isMotif(workflow) &&
          !results.some(
            (r) =>
              r.status === 'succeeded' &&
              resultMetadata(r).motifSummary === true &&
              !resultMetadata(r).reusedFrom,
          )
        ) {
          const row = this.pushResult(runId, nodeId, 'failed', '');
          row.error = 'No fresh changes or Motif summary allowance exhausted.';
          run.status = 'failed';
          run.finishedAt = new Date().toISOString();
          this.persist();
          return;
        }
        // What the first AI did is done, so nothing of it happens again.
        if (this.goesOnChecking(workflow, run, node, superseded)) {
          if (!(await this.checkedByOthers(workflow, run, node))) return;
          continue;
        }
        const says = 'Agent is running (browser mock).';
        const worked = async (): Promise<boolean> => {
          await new Promise((resolve) => {
            this.timers.set(runId, setTimeout(resolve, 350));
          });
          return this.runs.find((r) => r.id === runId)?.status === 'running';
        };
        let live = this.startResult(runId, nodeId, says);
        if (!(await worked())) return;
        // An AI without its key does not answer, so its second choice does the step.
        const other = isMotif(workflow)
          ? null
          : this.replaced(node, this.privacyOfRun(run));
        if (other !== null) {
          const { why } = other;
          const [first, by] = [other.first, other.by].map(({ id, name }) => ({
            id,
            name,
          }));
          this.completeResult(live, 'retrying', '');
          live.error = goesOn(why, other.first, other.by);
          live.structuredJson = JSON.stringify({
            notDispatched: true,
            noAnswer: { why, first, next: by },
          });
          live = this.startResult(runId, nodeId, says);
          live.structuredJson = JSON.stringify({ standsIn: { why, first, by } });
          if (!(await worked())) return;
        }
        const profileId = other?.by.id ?? node.config.agentProfileId ?? '';
        const profile = this.profiles.get(profileId);
        if (profile === undefined) {
          this.completeResult(
            live,
            'failed',
            `The AI '${profileId}' is not there any more (mock).`,
          );
          const failed = this.runs.find((r) => r.id === runId);
          if (failed !== undefined) {
            failed.status = 'failed';
            failed.finishedAt = new Date().toISOString();
          }
          return;
        }
        try {
          const rows = this.results.get(runId) ?? [];
          const run = this.runs.find((r) => r.id === runId);
          const vars = mockVariables(
            workflow,
            run ?? runId,
            rows.filter((row) => row.id !== live.id),
            run?.inputs ?? {},
          );
          const rendered = renderPromptStrict(wholeTask(workflow.defaults, node), vars);
          if ('error' in rendered) throw new Error(rendered.error);
          let prompt = composeAgentContext(
            rendered.rendered,
            node.config.contextRefs ?? [],
            node.config.contextMaxChars,
            rows,
          );
          // What earlier runs did, when this run continues a memory.
          const runMemory = run?.execution?.memory;
          if (runMemory !== undefined && node.config.includeMemory !== false)
            prompt += memoryAgentSection(runMemory);
          // The workflow's last word gets a short, formatted result.
          // A strict condition above reads the reply: no summary may follow it.
          // The reply of a task that is done once is the answer itself.
          const origin = run?.execution?.nested;
          const resultStep =
            run?.execution?.file?.path !== '' &&
            resultStepIds(workflow).has(nodeId) &&
            (origin === undefined || !this.decides(origin));
          prompt += checksSection(checksOn(node));
          const language = languageOfStep(
            workflow,
            node,
            vars,
            rows.filter((row) => row.id !== live.id),
            languageOfApp(run) ?? appLanguage(this.settings),
            run && this.mockOrigins(workflow, run),
          );
          if (language !== null) {
            prompt += language.text;
            live.structuredJson = JSON.stringify({
              ...resultMetadata(live),
              language: language.asked,
            });
          }
          if (resultStep) prompt += FINAL_RESULT_SECTION;
          // The questions this visit asked with their answers, then whether
          // it may ask (more), as the engine writes them.
          const history = visitHistory(rows, nodeId);
          prompt += historySection(history);
          let questionRound: number | null = null;
          if (node.config.askQuestions === true) {
            const allowed = allowedRounds(node.config.maxQuestionRounds);
            prompt += protocolSection(history.length, allowed);
            if (history.length < allowed) questionRound = history.length + 1;
          }
          if (node.config.sessionGroup !== undefined) {
            const errors = validateSessionProfile(profile);
            if (errors.length) throw new Error(errors.join(' '));
            const group = renderPromptStrict(node.config.sessionGroup, vars);
            if ('error' in group) throw new Error(group.error);
            if (
              !group.rendered.trim() ||
              Array.from(group.rendered).length > 256 ||
              /[\0\r\n]/.test(group.rendered)
            )
              throw new Error(
                'Session group must be 1-256 characters without line breaks.',
              );
            // Browser-only approximation: normalize path components, not filesystem symlinks.
            const dir =
              profile.workingDirMode === 'profile'
                ? profile.workingDir
                : profile.workingDirMode === 'inherit'
                  ? ''
                  : (node.config.workingDir ?? workflow.defaults?.repoDir);
            // Who would be asked in its place says nothing about its conversation.
            const { secondChoice: _, ...knownAs } = profile;
            const key = JSON.stringify([
              Object.fromEntries(
                Object.entries(knownAs).sort(([a], [b]) => a.localeCompare(b)),
              ),
              mockDirectory(dir ?? ''),
              group.rendered,
            ]);
            const previous = rows
              .filter((row) => row.id !== live.id)
              .slice()
              .reverse()
              .map((row) => {
                try {
                  return {
                    row,
                    data: JSON.parse(row.structuredJson ?? '{}') as {
                      agentSession?: {
                        key: string;
                        id: string;
                        usable: boolean;
                        turn: number;
                      };
                    },
                  };
                } catch {
                  return { row, data: {} };
                }
              })
              .find((entry) => entry.data.agentSession?.key === key);
            const prior = previous?.data.agentSession;
            // A turn that asked questions continues in the same session.
            const reused =
              (previous?.row.status === 'succeeded' || previous?.row.status === ASKING) &&
              prior?.usable === true &&
              prior.turn > 0 &&
              prior.turn < (node.config.sessionMaxTurns ?? 4);
            live.structuredJson = JSON.stringify({
              ...resultMetadata(live),
              simulated: true,
              agentSession: {
                key,
                group: group.rendered,
                id: reused ? prior.id : `mock-session-${String(this.counter++)}`,
                turn: reused ? prior.turn + 1 : 1,
                reused,
                usable: true,
              },
            });
          }
          if (run !== undefined)
            live.structuredJson = JSON.stringify({
              ...resultMetadata(live),
              privacy: this.privacy.ask(
                this.firstRun(run).id,
                runId,
                live.id,
                prompt,
                Object.values(vars),
                profile,
                this.privacyOfRun(run),
              ),
            });
          const correction = this.correctionMeta(runId, nodeId);
          const corrects = (this.feedback.get(runId) ?? []).filter(
            (item) => item.status === 'correcting' && item.targetNodeId === nodeId,
          );
          if (correction.correction !== undefined)
            live.structuredJson = JSON.stringify({
              ...resultMetadata(live),
              ...correction,
            });
          // The mock asks on a step's first round only, so the answer form
          // can be tried in the browser.
          const reply =
            questionRound === 1 ? mockQuestionsReply(node.label ?? nodeId) : null;
          const asked = reply === null ? null : parseQuestions(reply);
          if (reply !== null && asked !== null && questionRound !== null) {
            const round: QuestionRound = {
              round: questionRound,
              ...(asked.intro === '' ? {} : { intro: asked.intro }),
              items: asked.questions,
            };
            this.completeResult(
              live,
              ASKING,
              `${reply}\n(browser mock, profile '${profile.name}')`,
            );
            const acts = run !== undefined && actsByItself(node) && !isPractice(run);
            if (acts) {
              const prompted = { target: 'this computer', content: prompt };
              this.wentOut(run, node, 'program', {
                ...prompted,
                state: 'uncertain',
                proof: 'none',
                problem:
                  'The AI asked you something, and it may have done a part of its work before that.',
              });
            }
            live.structuredJson = JSON.stringify({
              ...resultMetadata(live),
              questions: round,
              ...(acts && { sent: this.outside.at(-1)?.id }),
            });
            continue;
          }
          live.structuredJson = JSON.stringify({
            ...resultMetadata(live),
            ...aiMark(this.effective(profileId) ?? profile),
          });
          this.recordMockFiles(runId, workflow, node, live, profile.name);
          // The answer of the person was the yes to start it again.
          const open = this.outside.find(
            (one) =>
              one.runId === runId &&
              one.nodeId === nodeId &&
              one.kind === 'program' &&
              one.state === 'uncertain',
          );
          if (open !== undefined && run !== undefined) {
            open.state = 'again';
            const { target, content } = open;
            this.wentOut(run, node, 'program', { target, content, proof: 'program' });
          }
          // Other AIs only look at what this one wrote.
          const alone = opinionOn(node) === null;
          const echo = alone ? `mock-agent$ ${profile.adapter} "${prompt}"\n` : '';
          const said = `${
            correction.correction !== undefined
              ? 'Applied the feedback'
              : prompt.includes(MOCK_REVIEW_MARK)
                ? 'Nothing to report: no agent ran'
                : 'Hello from Orchevia'
          } (browser mock, profile '${profile.name}').${
            resultStep ? mockResult(node.label ?? nodeId, profile.name) : ''
          }`;
          const judge = judgeOf(
            workflow,
            node,
            vars,
            mailsOfRun(workflow, run, vars),
            profile,
          );
          if (judge === null) this.completeResult(live, 'succeeded', echo + said);
          else if (!(await this.judged(live, judge, echo, said))) return;
          if (!alone && run !== undefined) {
            const last = (this.results.get(runId) ?? []).at(-1);
            if (last?.nodeId !== nodeId || last.status !== 'succeeded') continue;
            const before = rows.filter((row) => row.id !== live.id);
            const feedback = corrects.map(({ text }) => text.trim()).join('\n\n');
            const key = this.trials.firstQuestion(workflow, run, node, before, profileId);
            last.status = 'checked';
            last.structuredJson = JSON.stringify({
              ...resultMetadata(last),
              secondOpinion: draftMark(before, nodeId, key, feedback),
            });
            if (!(await this.checkedByOthers(workflow, run, node))) return;
          }
        } catch (error) {
          this.completeResult(live, 'failed', '');
          live.error = errorMessage(error);
          const run = this.runs.find((r) => r.id === runId);
          if (run) {
            run.status = 'failed';
            run.finishedAt = new Date().toISOString();
          }
          this.persist();
          return;
        }
        continue;
      }
      if (node.type === 'command') {
        const command = mockStepCommand(workflow, runId, node, run.inputs ?? {});
        const prefix = `mock$ ${command}`;
        const live = this.startResult(runId, nodeId, prefix + '\n');
        live.structuredJson = JSON.stringify({ command });
        await new Promise((resolve) => {
          this.timers.set(runId, setTimeout(resolve, 350));
        });
        if (this.runs.find((r) => r.id === runId)?.status !== 'running') return;
        this.recordMockFiles(runId, workflow, node, live, 'a command');
        this.completeResult(
          live,
          'succeeded',
          prefix + '\nHello from Orchevia (browser mock, no process spawned).',
        );
        continue;
      }
      await new Promise((resolve) => {
        // Nobody watches the steps of a test on past work or of a suggestion.
        const shown = isPrivate({ execution }) ? 0 : 350;
        this.timers.set(runId, setTimeout(resolve, shown));
      });
      const stillRunning = this.runs.find((r) => r.id === runId)?.status === 'running';
      if (!stillRunning) return;
      this.pushResult(runId, nodeId, 'succeeded', '');
    }
    const run = this.runs.find((r) => r.id === runId);
    if (run !== undefined && run.status === 'running') {
      run.status = 'succeeded';
      run.finishedAt = new Date().toISOString();
      // Persist consumption with the terminal state (approvals and restarts
      // never reset the budget; recovery starts a new one).
      if (run.execution) {
        const snapshot = this.runWorkflows.get(runId);
        if (snapshot)
          run.execution.consumedAgentAttempts =
            countAgentAttempts(snapshot, this.results.get(runId) ?? []) +
            this.usedBelow(runId).attempts;
      }
    }
  }

  /** What the pretend AIs say about an answer. */
  opinions: PretendAis = pretend;

  /** Whether an answer of this visit waits for the opinions about it, in this run
   * or in the one that it goes on with. */
  private goesOnChecking(
    workflow: Workflow,
    run: StoredRun,
    node: WorkflowNode,
    corrected: boolean,
  ): boolean {
    if (opinionOn(node) === null) return false;
    const rows = this.results.get(run.id) ?? [];
    if (draftIn(rows, node.id) !== undefined) return true;
    if (corrected) return false;
    const old = draftIn(this.rowsBefore(run), node.id);
    if (old === undefined) return false;
    const mark = resultMetadata(old).secondOpinion;
    // Another AI than the step names can have written it.
    const own = node.config.agentProfileId ?? '';
    const writer = standsInOf(old)?.by.id ?? own;
    const first = this.profiles.get(own);
    const second = first && secondOf(first, [...this.profiles.values()]);
    if (writer !== own && second?.id !== writer) return false;
    const key = this.trials.firstQuestion(workflow, run, node, rows, writer);
    if (!isRecord(mark) || mark.key !== key) return false;
    takeOver(old, (status, stdout) => this.pushResult(run.id, node.id, status, stdout));
    return true;
  }

  /** The rows of the run that this one goes on with. */
  private rowsBefore(run: StoredRun): StoredNodeResult[] {
    return this.results.get(run.execution?.recoveredFrom ?? '') ?? [];
  }

  /** Mirrors `opinion::check`. False when the run was stopped meanwhile. */
  private async checkedByOthers(
    workflow: Workflow,
    run: StoredRun,
    node: WorkflowNode,
  ): Promise<boolean> {
    const rows = (): StoredNodeResult[] => this.results.get(run.id) ?? [];
    const vars = mockVariables(workflow, run, rows(), run.inputs ?? {});
    const most = run.execution?.resolvedLimits?.maxAgentAttempts;
    const push = (status: string, stdout: string): StoredNodeResult =>
      this.pushResult(run.id, node.id, status, stdout);
    const ended = await checkAnswer({
      workflow,
      node,
      vars,
      memory: run.execution?.memory,
      judge: judgeOf(workflow, node, vars, mailsOfRun(workflow, run, vars)),
      rows,
      before: this.rowsBefore(run),
      files: (this.runFiles.get(run.id) ?? []).some((file) => file.nodeId === node.id),
      profiles: this.effectiveProfiles(),
      ais: this.opinions,
      nameOf: named,
      push,
      changed: (ai) => this.trials.changed(run, ai),
      ask: (ai, text) => {
        const used =
          countAgentAttempts(workflow, rows()) + this.usedBelow(run.id).attempts;
        if (most !== undefined && used >= most) return null;
        const row = this.startResult(run.id, node.id, '');
        const told = this.privacy.ask(
          this.firstRun(run).id,
          run.id,
          row.id,
          text,
          Object.values(vars),
          ai,
          this.privacyOfRun(run),
        );
        row.structuredJson = JSON.stringify({ privacy: told });
        return row;
      },
      wait: async () => {
        this.persist();
        await new Promise((resolve) => {
          this.timers.set(run.id, setTimeout(resolve, 350));
        });
        return this.runs.find(({ id }) => id === run.id)?.status === 'running';
      },
      untested:
        run.execution?.trial === undefined
          ? null
          : (why) => {
              const { status, answer, about } = untested(node, why);
              push(status, answer).structuredJson = JSON.stringify(about);
            },
    });
    return ended !== 'stopped';
  }

  /** Test an answer against the checks of the person. One that breaks them is
   * written once more. False when the run was stopped in the meantime. */
  private async judged(
    live: StoredNodeResult,
    judge: MockJudge,
    echo: string,
    reply: string,
  ): Promise<boolean> {
    const tell = (row: StoredNodeResult, answer: string, may: boolean): boolean => {
      const broken = judge.broken(answer);
      const more = may && broken.length > 0;
      this.completeResult(
        row,
        broken.length === 0 ? 'succeeded' : more ? 'retrying' : 'failed',
        echo + answer,
      );
      row.structuredJson = JSON.stringify({
        ...resultMetadata(row),
        checks: judge.mark(broken),
      });
      if (broken.length > 0) row.error = problemOf(broken, more);
      return more;
    };
    if (!tell(live, reply, judge.mayAskAgain)) return true;
    live.attempt = 1;
    const { runId, nodeId } = live;
    const next = this.startResult(runId, nodeId, 'Agent is running (browser mock).');
    next.attempt = 2;
    await new Promise((resolve) => {
      this.timers.set(runId, setTimeout(resolve, 350));
    });
    if (this.runs.find((r) => r.id === runId)?.status !== 'running') return false;
    const { checks: _first, ...about } = resultMetadata(live);
    next.structuredJson = JSON.stringify(about);
    tell(next, judge.again(reply), false);
    return true;
  }

  private startResult(runId: string, nodeId: string, stdout: string): StoredNodeResult {
    const list = this.results.get(runId) ?? [];
    const result: StoredNodeResult = {
      id: list.length + 1,
      runId,
      nodeId,
      status: 'running',
      stdout,
      stderr: '',
      startedAt: new Date().toISOString(),
    };
    list.push(result);
    this.results.set(runId, list);
    this.persist();
    return result;
  }

  private completeResult(result: StoredNodeResult, status: string, stdout: string): void {
    result.status = status;
    result.stdout = stdout;
    result.finishedAt = new Date().toISOString();
    if (status === 'succeeded') result.exitCode = 0;
    // A mock reviewer echoes its prompt, which explains the severity scale
    // ("P1 for wrong behavior"), before a one-line reply. Real agents never
    // return the prompt, so only that reply reports a severity.
    const review = stdout.startsWith('mock-agent$ ') && stdout.includes(MOCK_REVIEW_MARK);
    const severity = reportedSeverity(
      review ? (stdout.split('\n').at(-1) ?? '') : stdout,
    );
    if (severity !== null) {
      const data: unknown = JSON.parse(result.structuredJson ?? '{}');
      result.structuredJson = JSON.stringify({
        ...(typeof data === 'object' && data !== null ? data : {}),
        severity,
      });
    }
  }

  private pushResult(
    runId: string,
    nodeId: string,
    status: string,
    stdout: string,
  ): StoredNodeResult {
    const list = this.results.get(runId) ?? [];
    const result: StoredNodeResult = {
      id: list.length + 1,
      runId,
      nodeId,
      status,
      stdout,
      stderr: '',
      startedAt: new Date().toISOString(),
      finishedAt: new Date().toISOString(),
    };
    if (status === 'succeeded') {
      result.exitCode = 0;
    }
    list.push(result);
    this.results.set(runId, list);
    this.persist();
    return result;
  }

  async previewRecovery(runId: string): Promise<RecoveryPlan> {
    const run = this.runs.find((r) => r.id === runId);
    if (!run || run.status !== 'failed')
      throw new Error('Only failed runs can be recovered.');
    if (run.execution?.alongside !== undefined) throw new Error(ONLY_DRAFTS);
    if (isNestedRun(run))
      throw new Error(
        'A step of another run started this one. Recover that run: it keeps the items that succeeded and continues the one that failed.',
      );
    const workflow = this.runWorkflows.get(runId);
    if (!workflow) throw new Error('Run snapshot is unavailable.');
    const { rows } = this.history(runId);
    return recoveryPlan(run, workflow, rows, this.undoneSteps(run));
  }
  async recoverRun(
    runId: string,
    choices: Record<string, RecoveryChoice>,
    fingerprint: string,
    requestId: string,
  ): Promise<{ runId: string }> {
    this.checkRequestId(requestId);
    const plan = await this.previewRecovery(runId);
    if (
      plan.fingerprint !== fingerprint ||
      Object.keys(choices).length !== plan.nodes.length
    )
      throw new Error('Recovery plan changed or a step decision is missing.');
    const from = this.recoveryOf(runId);
    return { runId: this.recoverNow(from, plan, choices, requestId) };
  }

  async goOnWithRun(
    runId: string,
    changed: boolean,
    requestId: string,
    updatedAt?: string,
  ): Promise<{ runId: string }> {
    this.checkRequestId(requestId);
    await this.previewRecovery(runId);
    const from = this.recoveryOf(runId);
    if (changed) {
      const stored = this.workflows.get(from.source.workflowId);
      if (stored === undefined) throw new Error('The workflow was deleted.');
      if (updatedAt !== undefined && updatedAt !== stored.updatedAt)
        throw new Error(CHANGED_BEFORE_START);
      const saved = stored.definition;
      const options = from.source.execution?.options ?? {};
      this.checkStart(saved, from.source.inputs, options, false);
      this.checkSamePlace(saved, from.source);
      from.source = {
        ...from.source,
        inputs: resolveRunInputs(saved.inputs ?? [], from.source.inputs, options.dryRun),
        execution: {
          ...from.source.execution,
          options,
          resolvedLimits: resolveLimits(saved.limits, options),
        },
      };
      const below = this.workflowsBelow(saved);
      changeTo(from, saved, from.below ?? [], below);
      from.below = below;
    }
    const { plan, choices } = this.keepWhatStands(from);
    return { runId: this.recoverNow(from, plan, choices, requestId) };
  }

  async goOnWithWords(
    runId: string,
    nodeId: string,
    words: string,
    requestId: string,
  ): Promise<{ runId: string }> {
    this.checkRequestId(requestId);
    if (words.trim() === '') throw new Error('Write the words to go on with.');
    if (Array.from(words).length > 200_000) throw new Error('This text is too long.');
    await this.previewRecovery(runId);
    const from = this.recoveryOf(runId);
    const at = from.rows.map((one) => one.nodeId).lastIndexOf(nodeId);
    const row = from.rows[at];
    if (row === undefined) throw new Error('This step has no answer any more.');
    const broken = row.status === 'failed' ? brokenIn(row) : [];
    if (broken.length === 0) throw new Error('No check of yours stopped this step.');
    const { checks, severity: _severity, ...about } = resultMetadata(row);
    const { broken: _broken, ...mark } = checks as Record<string, unknown>;
    const severity = reportedSeverity(words);
    const { error: _error, ...rest } = row;
    const { source, workflow } = from;
    const node = workflow.nodes.find((one) => one.id === nodeId);
    const edited = words.trim() !== row.stdout.trim();
    const vars = mockVariables(
      workflow,
      source,
      from.rows.slice(0, at),
      source.inputs ?? {},
    );
    // Other words are tested again, so that the result tells about them.
    const judge =
      edited && node !== undefined
        ? judgeOf(workflow, node, vars, mailsOfRun(workflow, source, vars))
        : null;
    const now = judge?.broken(words) ?? [];
    const { broken: _now, ...tested } = judge?.mark(now) ?? {};
    const passed: StoredNodeResult = {
      ...rest,
      status: 'succeeded',
      stdout: words,
      structuredJson: JSON.stringify({
        ...about,
        ...(severity !== null && { severity }),
        checks:
          judge === null
            ? { ...mark, letPass: { rules: broken, edited, browser: null } }
            : {
                ...tested,
                letPass: { before: broken, rules: now, edited, browser: null },
              },
      }),
    };
    from.rows = from.rows.map((one) => (one === row ? passed : one));
    const { plan, choices } = this.keepWhatStands(from);
    if ((choices[nodeId] ?? 'reuse') !== 'reuse')
      throw new Error(
        'A step before this one has to run again, so its answer cannot be kept. Go on without your words.',
      );
    return { runId: this.recoverNow(from, plan, choices, requestId) };
  }

  async waysOn(runId: string): Promise<WaysOn> {
    await this.previewRecovery(runId);
    const from = this.recoveryOf(runId);
    const then = from.below ?? [];
    const again = this.doneAgain(from, then, TOP, 0);
    const saved = this.workflows.get(from.source.workflowId)?.definition;
    if (saved === undefined) return { again };
    const now = this.workflowsBelow(saved);
    const same =
      !isDifferent(from.workflow, saved) &&
      then.length === now.length &&
      now.every((one) => then.some((w) => w.id === one.id && !isDifferent(w, one)));
    if (same) return { again };
    changeTo(from, saved, then, now);
    return { again, changed: this.doneAgain(from, now, TOP, 0) };
  }

  /**
   * The steps that worked and that a recovery does again, also in the runs of
   * its steps that go on (`done_again`). Their ids and names begin with `above`.
   */
  private doneAgain(
    from: MockRecovery,
    now: readonly Workflow[],
    above: Again,
    depth: number,
  ): Again[] {
    const { choices } = this.keepWhatStands(from);
    const passed = passedBy(from.rows);
    const replays = Object.keys(choices).filter(
      (id) => choices[id] === 'replay' && !passed.has(id),
    );
    const past = currentResults(from.rows);
    const found: Again[] = [];
    for (const node of from.workflow.nodes) {
      if (choices[node.id] !== 'replay') continue;
      const step = stepOf(above, node);
      const runsOthers = node.type === 'workflow';
      const others = new Set(replays.filter((id) => id !== node.id));
      const isNew = downstreamClosure(from.workflow, others).has(node.id);
      // With the files of some items put back, the others are kept.
      const byItem = runsOthers && !isNew && from.undone.has(node.id);
      if (from.worked.has(node.id) && !byItem) {
        found.push(step);
        continue;
      }
      if (!runsOthers || depth > MAX_NESTED_DEPTH) continue;
      const visits = past
        .filter((row) => row.nodeId === node.id)
        .flatMap((row) => nestedProgress(row) ?? []);
      // Only the last visit goes on.
      const anew = isNew || visits.length > 1;
      for (const progress of visits)
        progress.results.forEach((item, index) => {
          const names = itemOf(step, progress, index);
          const run = this.runs.find((r) => r.id === item.runId);
          // It says that it cannot go on, instead of starting again.
          if (run === undefined && !anew) return;
          const target = now.find((w) => w.id === node.config.workflowId);
          const parent = run?.execution?.nested?.parentRunId ?? '';
          const started: [Workflow | undefined, Workflow | undefined] = [
            this.runWorkflows.get(parent),
            this.runWorkflows.get(run?.id ?? ''),
          ];
          const way =
            run === undefined ||
            target === undefined ||
            anew ||
            getsOtherValues(started, [from.workflow, target], node.id)
              ? 'afresh'
              : this.wayOf(run);
          if (way === 'afresh') found.push(...this.allOf(item, names, depth));
          else if (way === 'goOn' && run !== undefined && target !== undefined) {
            const below = this.recoveryOf(run.id);
            const then = this.nestedDefinitions.get(this.firstRun(run).id) ?? [];
            toVersion(below, target, then, now);
            found.push(...this.doneAgain(below, now, names, depth + 1));
          }
        });
    }
    return [...new Map(found.map((one) => [one.id, one])).values()];
  }

  /** The files of the finished steps have to be there (`check_change`). */
  private checkSamePlace(workflow: Workflow, source: StoredRun): void {
    const now = previewWorktree(workflow, source.id, '', this.mockRoot());
    const then = source.execution?.worktree;
    if (now?.path === undefined || isPractice(source)) return;
    if (then?.path === undefined || then.repo !== now.repo)
      throw new Error(
        'The workflow now works in a separate copy of the project, and this run began somewhere else. Start a new run instead.',
      );
  }

  private checkRequestId(requestId: string): void {
    if (!requestId.trim() || new TextEncoder().encode(requestId).length > 200)
      throw new Error('Recovery request id is required (up to 200 characters).');
  }

  /**
   * The steps of a run whose files the person put back as they were before
   * (`undone_steps`).
   */
  private undoneSteps(run: StoredRun): string[] {
    const found = new Set<string>();
    const own = new Set<string>();
    for (let next: StoredRun | undefined = run; next !== undefined;) {
      const { id, execution }: StoredRun = next;
      for (const nodeId of this.stepsWithUndoneFiles(id))
        if (!own.has(nodeId)) found.add(nodeId);
      const did = new Set((this.results.get(id) ?? []).map((row) => row.nodeId));
      for (const [step, choice] of Object.entries(execution?.recoveryChoices ?? {}))
        // It can have stopped before it got there.
        if (choice !== 'reuse' && did.has(step)) own.add(step);
      next = this.runs.find((r) => r.id === execution?.recoveredFrom);
    }
    return [...found];
  }

  /** Also those of the runs that a step started, which are that step's. */
  private stepsWithUndoneFiles(runId: string): string[] {
    const own = this.undoneFiles.get(runId) ?? [];
    const below = this.runs
      .map((run) => ({ run, origin: run.execution?.nested }))
      .filter(({ origin }) => origin?.parentRunId === runId)
      .filter(({ run }) => this.hasUndoneFiles(run.id));
    return [
      ...own.flatMap(({ nodeId }) => nodeId ?? []),
      ...below.flatMap(({ origin }) => origin?.nodeId ?? []),
    ];
  }

  private hasUndoneFiles = (runId: string): boolean =>
    [runId, ...this.runsBelow(runId).map((run) => run.id)].some(
      (id) => (this.undoneFiles.get(id) ?? []).length > 0,
    );

  /** A failed run with all that a recovery takes from it. */
  private recoveryOf(runId: string): MockRecovery {
    const source = this.runs.find((r) => r.id === runId);
    const workflow = this.runWorkflows.get(runId);
    if (source?.status !== 'failed' || !workflow)
      throw new Error('Source run is unavailable.');
    const { rows, worked } = this.history(runId);
    const undone = this.undoneSteps(source);
    return {
      source,
      workflow,
      rows,
      changed: undone,
      undone: new Set(undone),
      askedAgain: new Set(),
      worked,
      below: this.nestedDefinitions.get(runId),
    };
  }

  /** Every step whose result still stands keeps it (`keep_what_stands`). */
  private keepWhatStands({ source, workflow, rows, changed }: MockRecovery): {
    plan: RecoveryPlan;
    choices: Record<string, RecoveryChoice>;
  } {
    const plan = recoveryPlan(source, workflow, rows, changed);
    const passed = passedBy(rows);
    const choices: Record<string, RecoveryChoice> = {};
    for (const node of plan.nodes)
      choices[node.nodeId] = node.choices.includes('reuse')
        ? 'reuse'
        : !node.affected && passed.get(node.nodeId) === true
          ? 'skip'
          : 'replay';
    // A step that uses the work of one that runs again runs again too.
    for (;;) {
      const stale = recoveryPlan(source, workflow, rows, [
        ...changed,
        ...otherChoices(rows, choices),
      ]).nodes.filter((n) => n.affected && choices[n.nodeId] !== 'replay');
      if (stale.length === 0) return { plan, choices };
      for (const node of stale) choices[node.nodeId] = 'replay';
    }
  }

  /** Continue a failed run that a step started (`Engine::continue_nested`). */
  private continueNested(
    source: StoredRun,
    workflow: Workflow,
    nested: { origin: NestedOrigin; limits: ResolvedLimits },
  ): string {
    const from = this.recoveryOf(source.id);
    const below = (run: StoredRun | undefined): Workflow[] =>
      (run && this.nestedDefinitions.get(this.firstRun(run).id)) ?? [];
    const then = below(source);
    const now = below(this.runs.find((r) => r.id === nested.origin.parentRunId));
    toVersion(from, workflow, then, now);
    const { plan, choices } = this.keepWhatStands(from);
    return this.recoverNow(from, plan, choices, `step-${String(this.counter)}`, nested);
  }

  /** The worktree a recovery works in, or why it cannot (`for_recovery`). */
  private recoveredWorktree(
    source: StoredRun,
    target: Workflow,
    newId: string,
    parentRunId?: string,
  ): RunWorktree | undefined {
    const worktree = source.execution?.worktree;
    if (worktree === undefined) {
      // The changed workflow asks for one and cannot have it: say why.
      const now = previewWorktree(target, newId, '', this.mockRoot());
      return now?.path === undefined ? now : undefined;
    }
    if (worktree.shared === true) {
      const above = this.worktreesAbove(parentRunId);
      if (!above.some((other) => hasWorktree(other) && other.path === worktree.path))
        throw new Error('The run that starts this one works in another folder now.');
      return structuredClone(worktree);
    }
    // Never made: there is nothing in it to go on with.
    if (worktree.path !== undefined && worktree.created !== true)
      return previewWorktree(target, newId, '', this.mockRoot());
    // The same worktree, with the files of the steps it reuses.
    if (worktree.removed !== undefined)
      throw new Error(
        'The worktree of this run was removed, so the run cannot continue in it. Start a new run instead.',
      );
    if (worktree.path !== undefined && this.worktreeInUse(worktree.path))
      throw new Error(
        'Another run still works in the worktree of this run. Let it finish, or cancel it first.',
      );
    return structuredClone(worktree);
  }

  private recoverNow(
    { source, workflow, rows, changed: notAsBefore, askedAgain, below }: MockRecovery,
    plan: RecoveryPlan,
    choices: Record<string, RecoveryChoice>,
    requestId: string,
    nested?: { origin: NestedOrigin; limits: ResolvedLimits },
  ): string {
    const runId = plan.sourceRunId;
    if (rows.length === 0) throw new Error('Run has no recorded history.');
    for (const node of plan.nodes)
      if (!node.choices.includes(choices[node.nodeId] ?? ('invalid' as RecoveryChoice)))
        throw new Error(`Invalid recovery decision for '${node.label}'.`);
    const changed = [...otherChoices(rows, choices), ...notAsBefore];
    const expanded = recoveryPlan(source, workflow, rows, changed);
    if (expanded.nodes.some((n) => n.affected && choices[n.nodeId] === 'reuse'))
      throw new Error('Cannot reuse output that depends on replayed or skipped work.');
    const existing = this.recoveryRequests.get(requestId);
    if (existing) {
      if (
        existing.source !== runId ||
        Object.keys(existing.choices).length !== Object.keys(choices).length ||
        Object.entries(choices).some(([id, choice]) => existing.choices[id] !== choice)
      )
        throw new Error('Recovery request already used with different decisions.');
      return existing.runId;
    }
    const childId = `run-mock-${String(this.counter++)}`;
    // A reused publishing step stands for what the failed run already
    // published: the new run starts past its cutoff, as in the engine.
    // A rehearsal published nothing.
    const reusedPublication = isPractice(source)
      ? undefined
      : workflow.nodes.find((n) => isPublicationStep(n) && choices[n.id] === 'reuse');
    // The recovery works where the failed run left its files, and waits for
    // another open run in that folder (mirrors the engine).
    // A run from before 0.4.0 recorded no folder and gets today's.
    const workspace =
      source.execution?.options.dryRun === true
        ? undefined
        : (source.execution?.workspace ?? this.mockWorkspaceOf(workflow) ?? undefined);
    if ((workspace !== undefined || isMotif(workflow)) && !isPractice(source))
      this.ensureMockWorkspaceFree(source.workflowId, workflow.name);
    const once = source.execution?.file?.path === '';
    if (!isPractice(source)) this.ensureMockTaskFolderFree(workflow, workspace, once);
    const worktree = this.recoveredWorktree(
      source,
      workflow,
      childId,
      nested?.origin.parentRunId,
    );
    const execution = {
      options: structuredClone(source.execution?.options ?? {}),
      recoveredFrom: runId,
      recoveryChoices: { ...choices },
      ...(workspace === undefined ? {} : { workspace }),
      ...(worktree === undefined ? {} : { worktree }),
      ...(nested === undefined ? {} : { nested: nested.origin }),
      // What it takes over is written in this one.
      language: source.execution?.language ?? this.languageAtStart(undefined),
      // A file, or a task that was done once, stays what it is.
      ...(source.execution?.file === undefined
        ? {}
        : { file: { ...source.execution.file } }),
      ...(once && { wholeAnswer: true }),
      // The same memory text: a recovery continues what the failed run knew.
      ...(source.execution?.memory === undefined
        ? {}
        : { memory: structuredClone(source.execution.memory) }),
      // Recovery is new execution under the same effective limits; reused
      // results are never re-charged.
      resolvedLimits:
        nested?.limits ?? structuredClone(source.execution?.resolvedLimits ?? {}),
      consumedAgentAttempts: 0,
      ...(reusedPublication
        ? {
            feedback: {
              publicationStarted: {
                nodeId: reusedPublication.id,
                label: reusedPublication.label ?? reusedPublication.id,
                at: new Date().toISOString(),
              },
            },
          }
        : {}),
    };
    this.runs.unshift({
      id: childId,
      workflowId: source.workflowId,
      status: 'running',
      startedAt: new Date().toISOString(),
      inputs: { ...source.inputs },
      execution,
    });
    this.results.set(childId, []);
    this.runWorkflows.set(childId, this.asKept(workflow));
    if (below !== undefined && below.length > 0)
      this.nestedDefinitions.set(
        childId,
        below.map((one) => this.asKept(one)),
      );
    // A feedback correction superseded the results before it.
    const current = currentResults(rows);
    const invalidated = recoveryInvalidated(workflow, current, changed);
    const kept = (
      row: StoredNodeResult,
      fits: (node: WorkflowNode) => boolean,
    ): boolean =>
      !invalidated.has(row.nodeId) &&
      workflow.nodes.some((n) => n.id === row.nodeId && fits(n));
    this.recoverySeeds.set(
      childId,
      structuredClone(
        current.filter(
          (r) =>
            (r.status === 'succeeded' &&
              (choices[r.nodeId] === 'reuse' || kept(r, isCarried))) ||
            // Nobody looked when it went on by itself, so this run asks.
            (r.status === 'approved' &&
              kept(r, (n) => n.type === 'approval') &&
              standingOf(r) === null &&
              !askedAgain.has(r.nodeId)),
        ),
      ),
    );
    this.recoveryRequests.set(requestId, {
      source: runId,
      choices: { ...choices },
      runId: childId,
    });
    // Feedback the failed run never handled moves to the new run.
    const now = new Date().toISOString();
    this.feedback.set(
      childId,
      (this.feedback.get(runId) ?? [])
        .filter((item) => item.status === 'not-processed')
        .map((item) => ({
          id: this.feedbackCounter++,
          runId: childId,
          nodeId: item.nodeId,
          text: item.text,
          status: 'pending',
          decision: '',
          correctionResultIds: [],
          carriedFrom: item.id,
          acknowledged: false,
          createdAt: now,
          updatedAt: now,
        })),
    );
    this.persist();
    void this.simulate(workflow, childId);
    return childId;
  }
  async continueSpendRun(
    runId: string,
    expectedPauseId: number,
    limit?: number,
  ): Promise<void> {
    const run = this.runs.find((r) => r.id === runId);
    const execution = run?.execution;
    const pause = execution?.spendPause;
    if (run?.status !== 'paused' || !pause || pause.id !== expectedPauseId)
      throw new Error(DECIDED_ALREADY);
    if (limit !== undefined && (!Number.isFinite(limit) || limit <= pause.reportedUsd))
      throw new Error('New spend limit must exceed the current reported total.');
    const workflow = this.runWorkflows.get(runId);
    if (!workflow) throw new Error('Run snapshot is unavailable.');
    this.raiseAbove(
      run,
      'spendLimitUsd',
      limit === undefined ? undefined : limit - pause.reportedUsd,
    );
    execution.resolvedLimits ??= {};
    if (limit === undefined) {
      delete execution.resolvedLimits.spendLimitUsd;
      delete execution.options.spendLimitUsd;
    } else {
      execution.resolvedLimits.spendLimitUsd = limit;
      execution.options.spendLimitUsd = limit;
    }
    delete execution.spendPause;
    run.status = 'running';
    delete run.finishedAt;
    this.pushResult(runId, '__spend_guard', 'guardContinued', '');
    this.persist();
    void this.simulate(workflow, runId);
  }

  async continueUsageRun(
    runId: string,
    expectedPauseId: number,
    extension?: number,
  ): Promise<void> {
    const run = this.runs.find((r) => r.id === runId);
    const execution = run?.execution;
    const pause = execution?.usagePause;
    if (run?.status !== 'paused' || !pause || pause.id !== expectedPauseId)
      throw new Error(DECIDED_ALREADY);
    if (
      extension !== undefined &&
      (!Number.isInteger(extension) ||
        extension <= pause.consumedAttempts ||
        extension > MAX_ATTEMPTS_LIMIT)
    )
      throw new Error(
        'New attempt budget must be a whole number exceeding the attempts already consumed.',
      );
    const workflow = this.runWorkflows.get(runId);
    if (!workflow) throw new Error('Run snapshot is unavailable.');
    this.raiseAbove(
      run,
      'maxAgentAttempts',
      extension === undefined ? undefined : extension - pause.consumedAttempts,
    );
    execution.resolvedLimits ??= {};
    if (extension === undefined) {
      delete execution.resolvedLimits.maxAgentAttempts;
      delete execution.options.maxAgentAttempts;
    } else {
      execution.resolvedLimits.maxAgentAttempts = extension;
      execution.options.maxAgentAttempts = extension;
    }
    delete execution.usagePause;
    run.status = 'running';
    delete run.finishedAt;
    this.pushResult(runId, '__usage_guard', 'guardContinued', '');
    this.persist();
    void this.simulate(workflow, runId);
  }

  async submitStepFeedback(
    runId: string,
    nodeId: string,
    text: string,
    resultId?: number,
  ): Promise<RunFeedback> {
    const trimmed = validateFeedbackText(text);
    const run = this.runs.find((r) => r.id === runId);
    if (run === undefined) throw new Error(`Unknown run: ${runId}`);
    if (run.status !== 'running' && run.status !== 'paused')
      throw new Error(
        'This run has finished; feedback can only be added while it is running or paused.',
      );
    if (run.execution?.feedback?.closed === true)
      throw new Error('This run is finishing; feedback can no longer change it.');
    const list = this.feedback.get(runId) ?? [];
    if (list.length >= MAX_FEEDBACK_PER_RUN)
      throw new Error(
        `A run accepts at most ${String(MAX_FEEDBACK_PER_RUN)} feedback messages.`,
      );
    const rows = this.results.get(runId) ?? [];
    if (
      nodeId.startsWith('__') ||
      nodeId === 'run' ||
      !rows.some((r) => r.nodeId === nodeId && r.status !== 'skipped')
    )
      throw new Error('Feedback can be added to a step once it has started.');
    if (
      resultId !== undefined &&
      !rows.some((r) => r.id === resultId && r.nodeId === nodeId)
    )
      throw new Error('That result does not belong to this step of this run.');
    const started = run.execution?.feedback?.publicationStarted;
    const now = new Date().toISOString();
    const item: RunFeedback = {
      id: this.feedbackCounter++,
      runId,
      nodeId,
      ...(resultId === undefined ? {} : { resultId }),
      text: trimmed,
      status: started === undefined ? 'pending' : 'late',
      decision:
        started === undefined
          ? ''
          : `Arrived after "${started.label}" started publishing. What was already published cannot be recalled, so this feedback is recorded but not applied in this run.`,
      correctionResultIds: [],
      acknowledged: false,
      createdAt: now,
      updatedAt: now,
    };
    this.feedback.set(runId, [...list, item]);
    this.persist();
    return structuredClone(item);
  }

  async listRunFeedback(runId: string): Promise<RunFeedback[]> {
    return structuredClone(this.feedback.get(runId) ?? []);
  }

  async continueFeedbackRun(runId: string, expectedPauseId: number): Promise<void> {
    const run = this.runs.find((r) => r.id === runId);
    const pause = run?.execution?.feedback?.pause;
    if (
      run?.status !== 'paused' ||
      pause?.id !== expectedPauseId ||
      !run.execution?.feedback
    )
      throw new Error(DECIDED_ALREADY);
    const workflow = this.runWorkflows.get(runId);
    if (!workflow) throw new Error('Run snapshot is unavailable.');
    delete run.execution.feedback.pause;
    for (const item of this.feedback.get(runId) ?? [])
      if (item.status === 'needs-attention') item.acknowledged = true;
    run.status = 'running';
    delete run.finishedAt;
    this.pushResult(runId, GUARD_NODE, 'guardContinued', '');
    this.persist();
    void this.simulate(workflow, runId);
  }

  /** Mirrors `SqliteDb::answer_questions` and `Engine::claim_answers`. */
  async answerQuestions(
    runId: string,
    resultId: number,
    answers: Answer[],
  ): Promise<void> {
    const run = this.runs.find((r) => r.id === runId);
    if (run === undefined) throw new Error(`unknown run: ${runId}`);
    if (run.status !== 'running' && run.status !== 'paused')
      throw new Error('This run is no longer waiting for answers.');
    const rows = this.results.get(runId) ?? [];
    const asked = rows.find((r) => r.id === resultId);
    if (asked === undefined) throw new Error('These questions are not part of this run.');
    if (
      asked.status !== ASKING ||
      rows.some(
        (r) =>
          r.nodeId === asked.nodeId && r.id > resultId && r.status !== FEEDBACK_CHECK,
      )
    )
      throw new Error('These questions were already answered.');
    const round = roundOf(asked);
    if (round === null) throw new Error('These questions could not be read.');
    const tidy =
      opinionPart(asked) === null
        ? validateAnswers(round.items, answers)
        : validDecision(round.items, answers);
    const row = this.pushResult(runId, asked.nodeId, ANSWERED, '');
    row.structuredJson = JSON.stringify({ answers: tidy, questionsResultId: resultId });
    const resume = run.status === 'paused' && run.execution?.questionsPause !== undefined;
    if (resume && run.execution) {
      delete run.execution.questionsPause;
      // Checked again, and set again if that run still waits.
      delete run.execution.childPause;
      run.status = 'running';
      delete run.finishedAt;
    }
    this.persist();
    const workflow = this.runWorkflows.get(runId);
    if (resume && workflow) void this.simulate(workflow, runId);
  }

  /** Mirrors `SqliteDb::pause_for_questions`. */
  private pauseForPerson(run: StoredRun, asking: boolean): void {
    const now = new Date().toISOString();
    const child = this.runs.find(
      (r) => r.execution?.nested?.parentRunId === run.id && r.status === 'paused',
    );
    if (run.execution && asking) run.execution.questionsPause = { since: now };
    const workflow = this.runWorkflows.get(run.id);
    if (run.execution && workflow)
      run.execution.consumedAgentAttempts =
        countAgentAttempts(workflow, this.results.get(run.id) ?? []) +
        this.usedBelow(run.id).attempts;
    if (run.execution && child)
      run.execution.childPause = { runId: child.id, since: now };
    run.status = 'paused';
    run.finishedAt = now;
    this.persist();
  }

  /** Mirrors `has_waiting_feedback`. */
  /** Mirrors `has_waiting_feedback`: to check, or needing the person. */
  private feedbackWaiting(runId: string): boolean {
    return (this.feedback.get(runId) ?? []).some(
      (item) =>
        item.status === 'pending' ||
        item.status === 'checking' ||
        (item.status === 'needs-attention' && !item.acknowledged),
    );
  }

  /** Mirrors `finished_corrections`: corrections whose step ran again. */
  private finishedCorrections(runId: string): number {
    const rows = this.results.get(runId) ?? [];
    return (this.feedback.get(runId) ?? []).filter(
      (item) => item.status === 'correcting' && correctionFinished(item, rows),
    ).length;
  }

  private updateFeedback(
    ids: number[],
    patch: Partial<
      Pick<
        RunFeedback,
        'status' | 'decision' | 'targetNodeId' | 'checkResultId' | 'round'
      >
    > & {
      correctionResultId?: number;
    },
  ): void {
    const now = new Date().toISOString();
    for (const list of this.feedback.values())
      for (const item of list) {
        if (!ids.includes(item.id)) continue;
        if (patch.status !== undefined) item.status = patch.status;
        if (patch.decision !== undefined) item.decision = patch.decision;
        if (patch.targetNodeId !== undefined) item.targetNodeId = patch.targetNodeId;
        if (patch.checkResultId !== undefined) item.checkResultId = patch.checkResultId;
        if (patch.round !== undefined) item.round = patch.round;
        if (
          patch.correctionResultId !== undefined &&
          !item.correctionResultIds.includes(patch.correctionResultId)
        )
          item.correctionResultIds.push(patch.correctionResultId);
        item.updatedAt = now;
      }
  }

  /** Mirrors `close_open_feedback`. */
  private closeOpenFeedback(runId: string, reason: string): void {
    const open = (this.feedback.get(runId) ?? [])
      .filter((item) => OPEN_STATUSES.includes(item.status))
      .map((item) => item.id);
    if (open.length > 0)
      this.updateFeedback(open, { status: 'not-processed', decision: reason });
  }

  /** The `correction` metadata a step's rows carry while it is corrected. */
  private correctionMeta(runId: string, nodeId: string): Record<string, unknown> {
    const items = (this.feedback.get(runId) ?? []).filter(
      (item) => item.status === 'correcting' && item.targetNodeId === nodeId,
    );
    if (items.length === 0) return {};
    return {
      correction: {
        feedbackIds: items.map((item) => item.id),
        round: Math.max(...items.map((item) => item.round ?? 0)),
      },
    };
  }

  /**
   * The browser preview's feedback round, mirroring `Engine::feedback_round`.
   * A dry run reads `feedback:<step>` fixtures; otherwise, with no agent to
   * ask, the check says so and treats the feedback as needing a change.
   */
  /** Pause before work past the run's spend target, as the engine does. */
  private pauseForSpend(run: StoredRun, reportedUsd: number): void {
    const pause = this.pushResult(run.id, '__spend_guard', 'guardPaused', '');
    if (run.execution) run.execution.spendPause = { id: pause.id, reportedUsd };
    run.status = 'paused';
    this.persist();
  }

  /** Pause before an agent attempt past the run's budget, as the engine does. */
  private pauseForUsage(run: StoredRun, consumed: number, limit: number): void {
    const pause = this.pushResult(run.id, '__usage_guard', 'guardPaused', '');
    if (run.execution) {
      run.execution.consumedAgentAttempts = consumed;
      run.execution.usagePause = {
        id: pause.id,
        consumedAttempts: consumed,
        limitAttempts: limit,
      };
    }
    run.status = 'paused';
    this.persist();
  }

  private mockFeedbackRound(workflow: Workflow, run: StoredRun): 'continue' | 'pause' {
    const runId = run.id;
    const rows = this.results.get(runId) ?? [];
    const label = (id: string): string =>
      workflow.nodes.find((n) => n.id === id)?.label ?? id;
    const items = this.feedback.get(runId) ?? [];
    // Corrections whose step ran again; one still to run stays open.
    for (const item of items.filter(
      (i) => i.status === 'correcting' && correctionFinished(i, rows),
    )) {
      const target = item.targetNodeId ?? '';
      const correction = [...rows].reverse().find((row) => {
        const meta = resultMetadata(row).correction;
        return (
          row.nodeId === target &&
          ['succeeded', 'failed', 'cancelled', 'skipped'].includes(row.status) &&
          typeof meta === 'object' &&
          meta !== null &&
          Array.isArray((meta as { feedbackIds?: unknown }).feedbackIds) &&
          (meta as { feedbackIds: unknown[] }).feedbackIds.includes(item.id)
        );
      });
      if (correction?.status === 'succeeded')
        this.updateFeedback([item.id], {
          status: 'addressed',
          decision: `Corrected by "${label(target)}"; the steps that use its work run again after it.`,
          correctionResultId: correction.id,
        });
      else
        this.updateFeedback([item.id], {
          status: 'needs-attention',
          decision:
            correction === undefined
              ? `The correction by "${label(target)}" did not run: the run took another route.`
              : `The correction by "${label(target)}" did not finish${correction.error ? `: ${correction.error}` : ''}.`,
          ...(correction === undefined ? {} : { correctionResultId: correction.id }),
        });
    }
    const pending = items.filter(
      (i) => i.status === 'pending' || i.status === 'checking',
    );
    const execution = run.execution;
    if (pending.length > 0 && execution !== undefined) {
      execution.feedback ??= {};
      const rounds = execution.feedback.rounds ?? 0;
      const limit =
        execution.resolvedLimits?.maxCorrectionRounds ?? DEFAULT_CORRECTION_ROUNDS;
      if (rounds >= limit) {
        this.updateFeedback(
          pending.map((i) => i.id),
          {
            status: 'needs-attention',
            decision: `This run already made ${String(rounds)} correction round${rounds === 1 ? '' : 's'}, the most its workflow allows. Continue as it is, or cancel and start again.`,
          },
        );
      } else {
        const groups = new Map<string, RunFeedback[]>();
        const ran = (id: string): boolean =>
          rows.some((r) => r.nodeId === id && ['succeeded', 'failed'].includes(r.status));
        for (const item of pending) {
          const target = feedbackTarget(workflow, item.nodeId, ran);
          if (target === null)
            this.updateFeedback([item.id], {
              status: 'needs-attention',
              decision:
                'No AI step before this step can act on feedback, so it cannot be checked or applied automatically.',
            });
          else groups.set(target, [...(groups.get(target) ?? []), item]);
        }
        const order = (id: string): number =>
          workflow.nodes.findIndex((n) => n.id === id);
        const round = rounds + 1;
        const changed: string[] = [];
        const changedIds: number[] = [];
        // Why the round stopped before checking every group, as in the
        // engine: changes already decided still start their round; unchecked
        // feedback stays pending for the next pass.
        let stopped:
          | { kind: 'spend'; usd: number }
          | { kind: 'usage'; consumed: number; limit: number }
          | null = null;
        const spendLimit = spendLimitOf(execution);
        const usageMax = execution.resolvedLimits?.maxAgentAttempts;
        for (const [target, group] of [...groups].sort(
          ([a], [b]) => order(a) - order(b),
        )) {
          const ids = group.map((i) => i.id);
          // Every check is an agent attempt: never past a reached spend
          // target or the attempt budget, even partway through a round.
          const sofar = this.results.get(runId) ?? [];
          const spent = reportedSpend(workflow, sofar, execution.options.dryRun);
          if (typeof spendLimit === 'number' && spent.reportedUsd >= spendLimit) {
            stopped = { kind: 'spend', usd: spent.reportedUsd };
            break;
          }
          const consumed = countAgentAttempts(workflow, sofar);
          if (
            execution.options.dryRun !== true &&
            usageMax !== undefined &&
            consumed >= usageMax
          ) {
            stopped = { kind: 'usage', consumed, limit: usageMax };
            break;
          }
          let text: string;
          let failed = false;
          let checkRow: StoredNodeResult;
          if (execution.options.dryRun === true) {
            const used = rows.filter(
              (r) => r.nodeId === target && resultMetadata(r).feedbackCheck !== undefined,
            ).length;
            const fixture = execution.options.fixtures?.[`feedback:${target}`]?.[used];
            text = fixture?.stdout ?? '';
            failed = fixture === undefined || fixture.status !== 'succeeded';
            checkRow = this.pushResult(runId, target, 'checked', text);
            if (fixture === undefined)
              checkRow.error =
                'Missing feedback-check fixture. No real tool was executed.';
          } else {
            text =
              'Browser preview: no agent ran, so this feedback is treated as needing a change.\n```orchevia-feedback\n' +
              JSON.stringify({
                decision: 'change',
                explanation: 'Browser preview: no agent checked this.',
                change: group.map((i) => i.text).join(' '),
              }) +
              '\n```';
            checkRow = this.pushResult(runId, target, 'checked', text);
          }
          const decision = failed
            ? ({ kind: 'unclear', reason: 'The check did not finish.' } as const)
            : parseDecision(text);
          checkRow.structuredJson = JSON.stringify({
            // Like any agent attempt: only a dry run's is simulated.
            ...(execution.options.dryRun === true ? { simulated: true } : {}),
            feedbackCheck: {
              feedbackIds: ids,
              decision: decision.kind,
              explanation:
                decision.kind === 'unclear' ? decision.reason : decision.explanation,
              change: decision.kind === 'change' ? decision.change : '',
            },
          });
          const status: FeedbackStatus =
            decision.kind === 'satisfied'
              ? 'satisfied'
              : decision.kind === 'change'
                ? 'correcting'
                : 'needs-attention';
          if (decision.kind === 'change') {
            changed.push(target);
            changedIds.push(...ids);
          }
          this.updateFeedback(ids, {
            status,
            targetNodeId: target,
            decision:
              decision.kind === 'satisfied'
                ? decision.explanation || 'The check found the work already does this.'
                : decision.kind === 'change'
                  ? decision.change || decision.explanation
                  : decision.reason,
            checkResultId: checkRow.id,
            ...(decision.kind === 'change' ? { round } : {}),
          });
        }
        if (changed.length > 0) {
          const { roots, affected, refreshed } = correctionPlan(workflow, changed);
          const marker = this.pushResult(
            runId,
            ROUND_NODE,
            'correcting',
            `Correction round ${String(round)}: ${roots.map((id) => `"${label(id)}"`).join(', ')} runs again with the feedback, then ${String(affected.length)} step${affected.length === 1 ? '' : 's'} that use${affected.length === 1 ? 's' : ''} its work.`,
          );
          marker.structuredJson = JSON.stringify({
            feedbackRound: {
              round,
              targets: changed,
              roots,
              affected,
              refreshed,
              feedbackIds: changedIds,
            },
          });
          execution.feedback.rounds = round;
          this.persist();
        }
        if (stopped?.kind === 'spend') {
          this.pauseForSpend(run, stopped.usd);
          return 'pause';
        }
        if (stopped?.kind === 'usage') {
          this.pauseForUsage(run, stopped.consumed, stopped.limit);
          return 'pause';
        }
        if (changed.length > 0) return 'continue';
      }
    }
    // Feedback that arrived during a check is still pending: the next pass
    // handles it. Only feedback that needs the person pauses the run.
    const attention = (this.feedback.get(runId) ?? []).filter(
      (i) => i.status === 'needs-attention' && !i.acknowledged,
    ).length;
    if (attention > 0) {
      const reason = `${String(attention)} feedback message${attention === 1 ? '' : 's'} need${attention === 1 ? 's' : ''} your attention before this run publishes or finishes. Read ${attention === 1 ? 'it' : 'them'} on the steps, then continue as it is or cancel the run.`;
      const guard = this.pushResult(runId, GUARD_NODE, 'guardPaused', '');
      guard.error = reason;
      if (execution !== undefined) {
        execution.feedback ??= {};
        execution.feedback.pause = { id: guard.id, reason };
      }
      run.status = 'paused';
      run.finishedAt = new Date().toISOString();
      this.persist();
      return 'pause';
    }
    this.persist();
    return 'continue';
  }

  async runStamps(since: string): Promise<RunStamp[]> {
    // Same acceptance as the core's RFC 3339 parse (and usageSummary here).
    const parts =
      /^(\d{4})-(\d{2})-(\d{2})T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.exec(
        since,
      );
    const from = Date.parse(since);
    const lastDay = parts
      ? new Date(Date.UTC(Number(parts[1]), Number(parts[2]), 0)).getUTCDate()
      : 0;
    if (
      !parts ||
      !Number.isFinite(from) ||
      Number(parts[3]) < 1 ||
      Number(parts[3]) > lastDay
    )
      throw new Error("Invalid 'since' date; use RFC 3339.");
    return this.runs
      .filter((run) => {
        // A run with the runs its steps started counts once.
        if (isNestedRun(run) || isPrivate(run)) return false;
        const started = Date.parse(run.startedAt);
        return Number.isFinite(started) && started >= from;
      })
      .sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt))
      .map((run) => ({
        workflowId: run.workflowId,
        status: run.status,
        startedAt: run.startedAt,
        ...(isPractice(run) && { practice: true }),
        ...(run.status === 'failed' && !isPractice(run) && { failedRunId: run.id }),
        ...(run.finishedAt === undefined ? {} : { finishedAt: run.finishedAt }),
      }));
  }

  async budgetStatus(): Promise<BudgetStatus> {
    const month = new Date().toISOString().slice(0, 7);
    const plans = parsePlans(this.settings.get('usage.plans') ?? null);
    const budget = parseBudget(this.settings.get(BUDGET_SETTING) ?? '');
    const status: BudgetStatus = { month, spentUsd: 0, unknownAttempts: 0 };
    if (budget !== null) status.budget = budget;
    for (const [provider, spent] of [
      ...Object.entries(this.spentBy(this.runs, month)),
      ...Object.entries(this.deletedSpending(month)),
    ]) {
      if (!countsForBudget(plans, provider)) continue;
      status.spentUsd += spent.usd;
      status.unknownAttempts += spent.unknown;
    }
    return status;
  }

  /** What the attempts of a month cost by provider; mirrors `budget::collect`. */
  private spentBy(runs: StoredRun[], month: string): SpentByProvider {
    const all: SpentByProvider = {};
    for (const row of runs.flatMap((run) => this.results.get(run.id) ?? [])) {
      const usage = resultMetadata(row).agentUsage;
      if (
        !row.startedAt.startsWith(month) ||
        row.status === 'running' ||
        !isDispatchedRecord(row) ||
        typeof usage !== 'object' ||
        usage === null
      )
        continue;
      const {
        adapter,
        planProvider,
        reported_cost_usd: cost,
      } = usage as Record<string, unknown>;
      const provider =
        recordedPlanProvider(
          typeof adapter === 'string' ? adapter : 'unknown',
          planProvider,
        ) ?? '';
      const spent = (all[provider] ??= { usd: 0, unknown: 0 });
      if (typeof cost === 'number' && Number.isFinite(cost) && cost >= 0)
        spent.usd += cost;
      else spent.unknown += 1;
    }
    return all;
  }

  private deletedSpending(month: string): SpentByProvider {
    const saved = this.settings.get(DELETED_SPENDING);
    if (saved === undefined) return {};
    const deleted = JSON.parse(saved) as { month: string; providers: SpentByProvider };
    return deleted.month === month ? deleted.providers : {};
  }

  /** Deleting runs makes no room in the budget; mirrors `remember_deleted`. */
  private rememberSpending(runs: StoredRun[]): void {
    const month = new Date().toISOString().slice(0, 7);
    const leaving = Object.entries(this.spentBy(runs, month));
    if (leaving.length === 0) return;
    const providers = this.deletedSpending(month);
    for (const [provider, spent] of leaving) {
      const sum = (providers[provider] ??= { usd: 0, unknown: 0 });
      sum.usd += spent.usd;
      sum.unknown += spent.unknown;
    }
    this.settings.set(DELETED_SPENDING, JSON.stringify({ month, providers }));
  }

  usageSummary(filter?: UsageFilter): Promise<UsageSummary> {
    return this.summarizeUsage(filter);
  }

  private async summarizeUsage(filter?: UsageFilter): Promise<UsageSummary> {
    const summary = emptyUsageSummary();
    const applied = filter ?? {};
    const boundary = (value: string | undefined, name: string): number | undefined => {
      if (value === undefined) return undefined;
      const parts =
        /^(\d{4})-(\d{2})-(\d{2})T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.exec(
          value,
        );
      const time = Date.parse(value);
      const lastDay = parts
        ? new Date(Date.UTC(Number(parts[1]), Number(parts[2]), 0)).getUTCDate()
        : 0;
      if (
        !parts ||
        !Number.isFinite(time) ||
        Number(parts[3]) < 1 ||
        Number(parts[3]) > lastDay
      )
        throw new Error(`Invalid '${name}' date; use RFC 3339.`);
      return time;
    };
    const fromTime = boundary(applied.from, 'from');
    const toTime = boundary(applied.to, 'to');
    if (applied.from !== undefined) summary.from = applied.from;
    if (applied.to !== undefined) summary.to = applied.to;
    summary.timezone = applied.timezone ?? 'UTC';
    const days = new Map<string, (typeof summary.days)[number]>();
    const workflows = new Map<string, (typeof summary.byWorkflow)[number]>();
    const models = new Map<string, (typeof summary.byModel)[number]>();
    const profiles = new Map<string | null, (typeof summary.byProfile)[number]>();
    const providerDays = new Map<string, UsageProviderDay>();
    const planProviders = new Map<string, string | undefined>();
    let scanned = 0;
    for (const run of this.runs) {
      const started = Date.parse(run.startedAt);
      if (fromTime !== undefined && started < fromTime) continue;
      if (toTime !== undefined && started >= toTime) continue;
      // Runs outside the workflow and run filters still add to each
      // provider-day's total agent time, which splits a plan's daily fee.
      const inScope =
        ((applied.workflowIds?.length ?? 0) === 0 ||
          applied.workflowIds?.includes(run.workflowId) === true) &&
        ((applied.runIds?.length ?? 0) === 0 ||
          applied.runIds?.includes(run.id) === true);
      const dry = run.execution?.options.dryRun === true;
      if (dry && !inScope) continue;
      const day = new Date(started).toISOString().slice(0, 10);
      const snapshot = this.runWorkflows.get(run.id);
      const workflowName = snapshot?.name ?? run.workflowId;
      const agentIds = new Set(
        (snapshot?.nodes ?? []).filter((n) => n.type === 'agent').map((n) => n.id),
      );
      const agentProfiles = new Map(
        (snapshot?.nodes ?? [])
          .filter((n) => n.type === 'agent')
          .map((n) => [
            n.id,
            n.config.agentProfileId?.trim() ? n.config.agentProfileId : null,
          ]),
      );
      const rows = this.results.get(run.id) ?? [];
      const seenResults = new Set<number>();
      const runProfiles = new Set<string | null>();
      let runAttempts = 0;
      let runUsd = 0;
      let runUnknown = 0;
      let runIn = 0;
      let runOut = 0;
      for (const row of rows) {
        const meta = resultMetadata(row);
        const simulated = meta.simulated === true;
        const reused = meta.reusedFrom !== undefined;
        const isAgent =
          agentIds.has(row.nodeId) ||
          meta.agentUsage !== undefined ||
          meta.agentSession !== undefined;
        // Same precedence as the core: a non-agent row counts as reused before
        // simulated; an agent row counts as simulated first.
        if (!isAgent) {
          if (inScope && reused) summary.totals.reusedResults += 1;
          else if (inScope && simulated) summary.totals.simulatedResults += 1;
          continue;
        }
        if (simulated) {
          if (inScope) summary.totals.simulatedResults += 1;
          continue;
        }
        if (reused) {
          if (inScope) summary.totals.reusedResults += 1;
          continue;
        }
        if (
          dry ||
          !DISPATCHED_STATUSES.includes(row.status) ||
          meta.notDispatched === true ||
          seenResults.has(row.id)
        )
          continue;
        seenResults.add(row.id);
        const usage: Record<string, unknown> | null =
          typeof meta.agentUsage === 'object' && meta.agentUsage !== null
            ? (meta.agentUsage as Record<string, unknown>)
            : null;
        const adapterValue = usage?.adapter;
        const adapter =
          typeof adapterValue === 'string' && adapterValue.trim() !== ''
            ? adapterValue
            : 'unknown';
        const modelValue = usage?.model;
        const model =
          typeof modelValue === 'string' && modelValue.trim() !== ''
            ? modelValue
            : 'unknown';
        const planProvider = recordedPlanProvider(adapter, usage?.planProvider);
        const planLabel =
          planProvider?.startsWith('profile:') === true &&
          typeof usage?.planLabel === 'string' &&
          usage.planLabel.trim() !== ''
            ? usage.planLabel
            : undefined;
        if (planProvider !== undefined && planProviders.get(planProvider) === undefined)
          planProviders.set(planProvider, planLabel);
        const providerKey = JSON.stringify([day, adapter, planProvider]);
        const providerDay = providerDays.get(providerKey) ?? {
          day,
          adapter,
          ...(planProvider === undefined ? {} : { planProvider }),
          agentAttempts: 0,
          durationMs: 0,
          reportedUsd: 0,
          reportedUsdAttempts: 0,
          allAgentAttempts: 0,
          allDurationMs: 0,
        };
        providerDays.set(providerKey, providerDay);
        providerDay.allAgentAttempts += 1;
        providerDay.allDurationMs += row.durationMs ?? 0;
        if (
          !inScope ||
          ((applied.adapters?.length ?? 0) > 0 && !applied.adapters?.includes(adapter)) ||
          ((applied.planProviders?.length ?? 0) > 0 &&
            (planProvider === undefined ||
              !applied.planProviders?.includes(planProvider))) ||
          ((applied.models?.length ?? 0) > 0 && !applied.models?.includes(model))
        )
          continue;
        if (providerDay.planLabel === undefined && planLabel !== undefined)
          providerDay.planLabel = planLabel;
        providerDay.agentAttempts += 1;
        providerDay.durationMs += row.durationMs ?? 0;
        runAttempts += 1;
        const metrics = measuredUsage(usage, adapter);
        runIn += metrics.inputTokens;
        runOut += metrics.outputTokens;
        summary.totals.cachedInputTokens += metrics.cachedInputTokens;
        summary.totals.cacheReadInputTokens += metrics.cacheReadInputTokens;
        summary.totals.cacheCreationInputTokens += metrics.cacheCreationInputTokens;
        summary.totals.reasoningOutputTokens += metrics.reasoningOutputTokens;
        addUsageCoverage(summary.totals.coverage, metrics.coverage);
        const costValue = usage?.reported_cost_usd;
        const cost =
          typeof costValue === 'number' && Number.isFinite(costValue) && costValue >= 0
            ? costValue
            : null;
        if (cost === null) {
          summary.totals.unknownUsdAttempts += 1;
          runUnknown += 1;
        } else {
          providerDay.reportedUsd += cost;
          providerDay.reportedUsdAttempts += 1;
          summary.totals.reportedUsd += cost;
          summary.totals.reportedUsdAttempts += 1;
          runUsd += cost;
          if (summary.recentAttemptUsd.length < 500) summary.recentAttemptUsd.push(cost);
        }
        const tools = metrics.observedToolCalls;
        const subs = metrics.observedSubagents;
        summary.totals.observedToolCalls += tools;
        summary.totals.observedSubagents += subs;
        if (adapter === 'unknown' || model === 'unknown')
          summary.totals.unknownModelAttempts += 1;
        if (row.status === 'failed') summary.totals.failedAttempts += 1;
        if (row.status === 'retrying') summary.totals.retriedAttempts += 1;
        // An AI that only checked the answer of a step is another one.
        const checked = isRecord(meta.secondOpinion) ? meta.secondOpinion.by : undefined;
        const profileId =
          typeof checked === 'string'
            ? checked
            : (standsInOf(row)?.by.id ?? agentProfiles.get(row.nodeId) ?? null);
        const profile: (typeof summary.byProfile)[number] = profiles.get(profileId) ?? {
          profileId,
          runs: 0,
          agentAttempts: 0,
          totalDurationMs: 0,
          reportedUsd: 0,
          reportedUsdAttempts: 0,
          unknownUsdAttempts: 0,
        };
        if (!runProfiles.has(profileId)) {
          runProfiles.add(profileId);
          profile.runs += 1;
        }
        profile.agentAttempts += 1;
        profile.totalDurationMs += row.durationMs ?? 0;
        if (profile.lastRunAt === undefined || started > Date.parse(profile.lastRunAt))
          profile.lastRunAt = run.startedAt;
        if (cost !== null) {
          profile.reportedUsd += cost;
          profile.reportedUsdAttempts += 1;
        } else profile.unknownUsdAttempts += 1;
        profiles.set(profileId, profile);
        const modelKey = `${adapter}::${model}`;
        const entry =
          models.get(modelKey) ??
          models
            .set(modelKey, {
              adapter,
              model,
              agentAttempts: 0,
              inputTokens: 0,
              outputTokens: 0,
              reportedUsd: 0,
              reportedUsdAttempts: 0,
              unknownUsdAttempts: 0,
              observedToolCalls: 0,
              observedSubagents: 0,
              cachedInputTokens: 0,
              cacheReadInputTokens: 0,
              cacheCreationInputTokens: 0,
              reasoningOutputTokens: 0,
              coverage: emptyUsageCoverage(),
            })
            .get(modelKey);
        if (entry) {
          entry.agentAttempts += 1;
          entry.inputTokens += metrics.inputTokens;
          entry.outputTokens += metrics.outputTokens;
          entry.cachedInputTokens += metrics.cachedInputTokens;
          entry.cacheReadInputTokens += metrics.cacheReadInputTokens;
          entry.cacheCreationInputTokens += metrics.cacheCreationInputTokens;
          entry.reasoningOutputTokens += metrics.reasoningOutputTokens;
          addUsageCoverage(entry.coverage, metrics.coverage);
          if (cost !== null) {
            entry.reportedUsd += cost;
            entry.reportedUsdAttempts += 1;
          } else entry.unknownUsdAttempts += 1;
          entry.observedToolCalls += tools;
          entry.observedSubagents += subs;
        }
      }
      if (!inScope) continue;
      scanned += 1;
      if (
        dry ||
        (runAttempts === 0 &&
          ((applied.adapters?.length ?? 0) > 0 || (applied.models?.length ?? 0) > 0))
      )
        continue;
      summary.totals.runs += 1;
      summary.totals.agentAttempts += runAttempts;
      summary.totals.inputTokens += runIn;
      summary.totals.outputTokens += runOut;
      const dayEntry =
        days.get(day) ??
        days
          .set(day, {
            day,
            runs: 0,
            agentAttempts: 0,
            reportedUsd: 0,
            inputTokens: 0,
            outputTokens: 0,
          })
          .get(day);
      if (dayEntry) {
        dayEntry.runs += 1;
        dayEntry.agentAttempts += runAttempts;
        dayEntry.reportedUsd += runUsd;
        dayEntry.inputTokens += runIn;
        dayEntry.outputTokens += runOut;
      }
      const wfEntry =
        workflows.get(run.workflowId) ??
        workflows
          .set(run.workflowId, {
            workflowId: run.workflowId,
            workflowName,
            runs: 0,
            agentAttempts: 0,
            reportedUsd: 0,
            unknownUsdAttempts: 0,
          })
          .get(run.workflowId);
      if (wfEntry) {
        wfEntry.runs += 1;
        wfEntry.agentAttempts += runAttempts;
        wfEntry.reportedUsd += runUsd;
        wfEntry.unknownUsdAttempts += runUnknown;
      }
    }
    summary.days = [...days.values()].sort((a, b) => (a.day < b.day ? -1 : 1));
    summary.byWorkflow = [...workflows.values()].sort(
      (a, b) =>
        b.agentAttempts - a.agentAttempts || (a.workflowName < b.workflowName ? -1 : 1),
    );
    summary.byModel = [...models.values()].sort(
      (a, b) =>
        b.agentAttempts - a.agentAttempts ||
        (a.adapter < b.adapter
          ? -1
          : a.adapter > b.adapter
            ? 1
            : a.model < b.model
              ? -1
              : 1),
    );
    summary.byProfile = [...profiles.values()].sort(
      (a, b) =>
        b.agentAttempts - a.agentAttempts ||
        (a.profileId === b.profileId
          ? 0
          : a.profileId === null
            ? -1
            : b.profileId === null
              ? 1
              : a.profileId < b.profileId
                ? -1
                : 1),
    );
    const compareKey = (a: string, b: string): number => {
      if (a === b) return 0;
      return a < b ? -1 : 1;
    };
    summary.providerDays = [...providerDays.values()]
      .filter((entry) => entry.agentAttempts > 0)
      .sort(
        (a, b) =>
          compareKey(a.day, b.day) ||
          compareKey(a.adapter, b.adapter) ||
          compareKey(a.planProvider ?? '', b.planProvider ?? ''),
      );
    summary.availablePlanProviders = [...planProviders]
      .sort(([a], [b]) => compareKey(a, b))
      .map(([id, label]) => ({ id, ...(label === undefined ? {} : { label }) }));
    summary.runsScanned = scanned;
    return summary;
  }

  async adapterCapabilities(): Promise<AdapterCapabilities[]> {
    return ADAPTER_KINDS.map(adapterCapabilities);
  }

  async cancelRun(runId: string): Promise<boolean> {
    const run = this.runs.find((r) => r.id === runId);
    if (run === undefined || (run.status !== 'running' && run.status !== 'paused'))
      return false;
    this.cancelRunNow(run);
    this.persist();
    this.resumeWaitingParents();
    return true;
  }

  private cancelRunNow(run: StoredRun): void {
    const runId = run.id;
    const timer = this.timers.get(runId);
    if (timer !== undefined) clearTimeout(timer);
    const checked = new Set<string>();
    for (const row of this.results.get(runId) ?? []) {
      if (row.status === 'running') {
        row.status = isCheckOf(row) ? 'checked' : 'cancelled';
        row.finishedAt = new Date().toISOString();
        if (isCheckOf(row)) row.error = 'Cancelled by user.';
        if (opinionPart(row) !== null) checked.add(row.nodeId);
      }
    }
    // The step whose answer was being checked was stopped, and not only that.
    for (const nodeId of checked) {
      const row = this.pushResult(runId, nodeId, 'cancelled', '');
      row.error = 'Cancelled by user.';
      row.structuredJson = JSON.stringify({ notDispatched: true });
    }
    run.status = 'cancelled';
    run.finishedAt = new Date().toISOString();
    this.closeOpenFeedback(
      runId,
      'The run was cancelled before this feedback was handled.',
    );
    this.endNestedRuns(runId);
    this.releaseMockWorktree(runId);
  }

  async approveRun(
    runId: string,
    approved: boolean,
    note?: string,
    expectedApprovalId?: number,
    reviewed?: Reviewed,
  ): Promise<void> {
    const run = this.runs.find((r) => r.id === runId);
    if (
      run === undefined ||
      run.status !== 'paused' ||
      run.execution?.spendPause !== undefined ||
      run.execution?.usagePause !== undefined ||
      run.execution?.feedback?.pause !== undefined ||
      run.execution?.questionsPause !== undefined ||
      run.execution?.childPause !== undefined
    ) {
      throw new Error(DECIDED_ALREADY);
    }
    const list = this.results.get(runId) ?? [];
    const paused = [...list].reverse().find((r) => r.status === 'paused');
    if (paused === undefined) throw new Error('No pending approval.');
    if (expectedApprovalId !== undefined && paused.id !== expectedApprovalId) {
      throw new Error('Approval changed. Refresh the run before deciding.');
    }
    const asked = askedIn(paused);
    const shown = exactIn(paused);
    const exact =
      shown === null || !approved ? null : mockDecide(shown, reviewed, this.keptEvidence);
    const decision = this.pushResult(
      runId,
      paused.nodeId,
      approved ? 'approved' : 'rejected',
      note ?? '',
    );
    // What the yes stands for goes on with it.
    if (exact !== null) decision.structuredJson = JSON.stringify({ exact });
    else if (asked !== null) decision.structuredJson = JSON.stringify({ asked });
    if (!approved) {
      run.status = 'failed';
      run.finishedAt = new Date().toISOString();
      this.closeOpenFeedback(
        runId,
        'The approval was rejected before this feedback was handled. Go on with the run to handle it there.',
      );
      this.endNestedRuns(runId);
      this.persist();
      this.resumeWaitingParents();
      return;
    }
    run.status = 'running';
    const workflow =
      this.runWorkflows.get(runId) ?? this.workflows.get(run.workflowId)?.definition;
    if (workflow === undefined) throw new Error('Workflow no longer exists.');
    void this.simulate(workflow, runId);
    this.resumeWaitingParents();
  }

  /** What waits for a yes, with the words that go out (`engine/exact.rs`). */
  private exactNow(workflow: Workflow, run: StoredRun, nodeId: string): ExactApproval {
    const vars = mockVariables(
      workflow,
      run,
      this.results.get(run.id) ?? [],
      run.inputs ?? {},
    );
    return mockExact(
      workflow,
      nodeId,
      vars,
      (node) =>
        node.type === 'file' ? this.mockFilePlace(workflow, run, node, vars) : '',
      (node) => this.mcpServers.get(node.config.mcpServerId ?? '')?.name,
      this.outlook.accounts(),
      [],
      this.checksBefore(workflow, run, nodeId, vars),
      (node) => {
        if (!keepsRecords(node)) return undefined;
        const { text = '', records } = node.config.file ?? {};
        const rendered = renderPromptStrict(text, vars);
        if ('error' in rendered) throw new Error(rendered.error);
        const place = this.mockFilePlace(workflow, run, node, vars);
        return this.records.preview(place, records ?? { fields: [] }, rendered.rendered);
      },
      (node) => this.apps.plan(node.config, vars),
      (action) => this.earlierTries(run, action),
    );
  }

  /** What the runs before this one did (`engine/earlier.rs`). The preview has no
   * service to look at. */
  private earlierTries(run: StoredRun, action: PlannedAction): Partial<PlannedAction> {
    const lines = earlierIn(this.known, this.outside, run.id, action.nodeId);
    const open = lines.filter((one) => one.state === 'uncertain');
    if (open.length > 0)
      return {
        earlier: open.map(({ id, url }) => ({
          line: id,
          found: 'nobodyKnows',
          ...(url !== '' && { url }),
        })),
      };
    // A file can be gone again, and a program can do something else this time.
    const done = lines.some(
      (one) =>
        one.state === 'confirmed' &&
        !['file', 'program'].includes(one.kind) &&
        one.kind === action.kind &&
        one.content === wordsOf(action),
    );
    return done ? { done } : {};
  }

  /** What texts were compared with, by its name (`fact_sources`). */
  private readonly evidence = new Map<string, Evidence>();
  private readonly keptEvidence = (check: TextCheck): Evidence | undefined =>
    this.evidence.get(check.evidence ?? '');

  private keepEvidence(evidence: Evidence): string {
    const name = textHash(JSON.stringify(evidence));
    this.evidence.set(name, evidence);
    return name;
  }

  /** The checks before an approval, made again (`Facts::before`). */
  private checksBefore(
    workflow: Workflow,
    run: StoredRun,
    approval: string,
    vars: Record<string, string>,
  ): MockKnown[] {
    return workflow.nodes.flatMap((node) => {
      const change = node.config.data;
      const row = [...(this.results.get(run.id) ?? [])]
        .reverse()
        .find((one) => one.nodeId === node.id);
      if (
        change === undefined ||
        !checksFacts(node) ||
        row?.status !== 'succeeded' ||
        !reachableFrom(workflow, node.id).has(approval)
      )
        return [];
      const read = this.mockSources(workflow, run, node, vars);
      const { text, evidence } = checkFacts(
        change,
        vars,
        read,
        mailsOfRun(workflow, run, vars),
      );
      return [
        {
          nodeId: node.id,
          step: stepLabel(node.id, node.label),
          draft: text,
          source: change.source,
          passed: row.stdout === 'PASS',
          evidence,
          name: this.keepEvidence(evidence),
        },
      ];
    });
  }

  /** Files that the preview made itself. It reads no real ones, and no mails. */
  private mockSources(
    workflow: Workflow,
    run: StoredRun,
    node: WorkflowNode,
    vars: Record<string, string>,
  ): ReadSource {
    return (source, about) => {
      const cannot = (why: string): Error =>
        new Error(`The source '${source.name}' cannot be read: ${why}`);
      if (source.from === 'mail') throw cannot('The preview has no mailbox.');
      if (source.from === 'folder' && about.trim() === '')
        throw new Error(
          `It is not known whom the text is about, so nothing was looked up in '${source.name}'.`,
        );
      const file = { action: 'read' as const, path: source.text ?? '' };
      const place = this.mockFilePlace(
        workflow,
        run,
        { ...node, type: 'file', config: { ...node.config, file } },
        vars,
      );
      const files = [...this.mockDisk().values()].filter((one) =>
        source.from === 'folder'
          ? one.folder === place && isAbout(`${one.relPath} ${one.text ?? ''}`, about)
          : one.path === place,
      );
      if (files.length === 0 && source.from === 'file')
        throw cannot('The preview cannot read the files of this computer.');
      return files.map((one) => ({
        name: source.from === 'folder' ? `${source.name}: ${one.relPath}` : source.name,
        text: one.text ?? '',
        at: one.modifiedAt,
        saved: true,
        ...(source.theirs === true && { theirs: true }),
      }));
    };
  }

  private waitsExactly(
    runId: string,
    approvalId: number,
  ): { run: StoredRun; workflow: Workflow; row: StoredNodeResult } {
    const run = this.runs.find((r) => r.id === runId);
    const row = this.results.get(runId)?.at(-1);
    const workflow = this.runWorkflows.get(runId);
    if (
      run?.status !== 'paused' ||
      workflow === undefined ||
      row?.id !== approvalId ||
      exactIn(row) === null
    )
      throw new Error('This was decided meanwhile. Load it again.');
    return { run, workflow, row };
  }

  async lookAgain(runId: string, approvalId: number): Promise<ExactApproval> {
    const { run, workflow, row } = this.waitsExactly(runId, approvalId);
    const shown = exactIn(row);
    // The preview has no GitHub, so what was read stays as it is.
    const now =
      shown?.sources === undefined ? this.exactNow(workflow, run, row.nodeId) : shown;
    row.structuredJson = JSON.stringify({ exact: now });
    this.persist();
    return now;
  }

  async checkWords(
    runId: string,
    approvalId: number,
    edit: ExactEdit,
  ): Promise<TextCheck[]> {
    const { row } = this.waitsExactly(runId, approvalId);
    const action = exactIn(row)?.actions.find((one) => one.nodeId === edit.nodeId);
    if (action === undefined)
      throw new Error('This text belongs to no action of this approval.');
    return mockChange(action, edit, this.keptEvidence).checks ?? [];
  }

  async checkNewVersion(runId: string, approvalId: number): Promise<void> {
    const { run, workflow, row } = this.waitsExactly(runId, approvalId);
    const shown = exactIn(row);
    if (shown?.again === undefined)
      throw new Error('This run cannot check the new version. Start it again.');
    row.structuredJson = JSON.stringify({
      exact: this.exactNow(workflow, run, row.nodeId),
    });
    this.persist();
  }

  async listOutsideActions({
    runId,
    uncertain,
    before,
    limit,
  }: WhichActions): Promise<OutsideAction[]> {
    return this.outside
      .filter(
        (one) =>
          (runId === undefined || one.runId === runId) &&
          (uncertain !== true || one.state === 'uncertain') &&
          (before === undefined || one.id < before),
      )
      .sort((a, b) => b.id - a.id)
      .slice(0, limit ?? 100)
      .map(({ family: _family, ...one }) => ({
        ...one,
        workflowName: this.workflows.get(one.workflowId)?.name ?? '',
      }));
  }

  async settleOutsideAction(id: number, happened: boolean): Promise<OutsideAction> {
    const line = this.outside.find((one) => one.id === id);
    if (line?.state !== 'uncertain')
      throw new Error(
        'This is settled already. Load the page again to see it as it is now.',
      );
    line.state = happened ? 'confirmed' : 'failed';
    line.proof = 'person';
    line.problem = happened ? '' : 'You looked, and it did not happen.';
    line.updatedAt = new Date().toISOString();
    this.persist();
    return line;
  }

  async listWaitingRecords(): Promise<RecordsWaiting[]> {
    return this.records.waiting();
  }

  async reviewRecords(place: string): Promise<RecordReview> {
    return structuredClone(this.records.review(place));
  }

  async checkRecord(id: number, values: Typed): Promise<RecordCheck> {
    return structuredClone(this.records.check(id, values));
  }

  async decideRecords(decisions: RecordDecision[]): Promise<RecordDecided[]> {
    const done = this.records.decide(decisions);
    this.persist();
    return done;
  }

  /** The words that a person said yes to for this step (`exact::standing`). */
  private approvedWords(runId: string, nodeId: string): PlannedAction | null {
    const rows = this.results.get(runId) ?? [];
    const row = [...rows]
      .reverse()
      .find(
        (one) =>
          one.status === 'approved' &&
          exactIn(one)?.actions.some((action) => action.nodeId === nodeId) === true,
      );
    if (row === undefined) return null;
    if (rows.some((one) => one.nodeId === nodeId && one.id > row.id)) return null;
    return exactIn(row)?.actions.find((action) => action.nodeId === nodeId) ?? null;
  }

  private get known(): Known {
    return { runs: this.runs, rowsOf: (id) => this.results.get(id) ?? [] };
  }

  /** Whether the approval said that an earlier try did this. */
  private isDoneBefore(run: StoredRun, node: WorkflowNode): boolean {
    return this.approvedWords(run.id, node.id)?.done === true;
  }

  /** The line of the record for a simulated step (`actions.rs`). */
  private wentOut(
    run: StoredRun,
    node: WorkflowNode,
    kind: OutsideKind,
    about: Pick<OutsideAction, 'target' | 'content'> & Partial<OutsideAction>,
  ): void {
    if (isPractice(run) || this.isDoneBefore(run, node)) return;
    const now = new Date().toISOString();
    this.outside.push({
      runId: run.id,
      workflowId: run.workflowId,
      workflowName: '',
      nodeId: node.id,
      step: stepLabel(node.id, node.label),
      visit: timeOf(this.known, run.id, node.id),
      part: '',
      account: '',
      title: '',
      revision: '',
      state: 'confirmed',
      proof: 'answer',
      externalId: '',
      url: '',
      problem: '',
      approvalId: null,
      createdAt: now,
      updatedAt: now,
      ...about,
      kind,
      id: Math.max(0, ...this.outside.map((one) => one.id)) + 1,
    });
  }

  /** The approvals that go on by themselves, and those that did. */
  private standing(): MockStanding[] {
    return JSON.parse(this.settings.get(STANDING_SETTING) ?? '[]') as MockStanding[];
  }

  private setStanding(list: MockStanding[]): void {
    this.settings.set(STANDING_SETTING, JSON.stringify(list));
    this.persist();
  }

  /** What a yes in this run stands for (`standing::asked`). */
  private askedNow(run: StoredRun): Asked | null {
    const own = this.runWorkflows.get(run.id);
    if (own === undefined) return null;
    // A run that another one started works with what that one began with.
    const kept = this.nestedDefinitions.get(this.firstRun(run).id) ?? [];
    const below = nestedBelow(own, (id) => kept.find((one) => one.id === id));
    const all = [own, ...below.values()];
    const origin = run.execution?.nested;
    const parent = this.runs.find((one) => one.id === origin?.parentRunId);
    return askedOf(
      all,
      run.inputs ?? {},
      this.rightsOf(all),
      // What comes after the answer is also up to the workflow above.
      origin === undefined
        ? undefined
        : {
            nodeId: origin.nodeId,
            asked: parent === undefined ? null : this.askedNow(parent),
          },
    );
  }

  /** Everything beside the workflows that decides what their steps may do. */
  private rightsOf(workflows: Workflow[]): unknown {
    const profiles = this.effectiveProfiles();
    const steps = workflows.flatMap((workflow) => workflow.nodes);
    // The second choice of an AI can do its step in its place.
    const asked = steps.flatMap((s) => {
      const first = profiles.find((one) => one.id === s.config.agentProfileId);
      const second = first && secondOf(first, profiles)?.id;
      return [s.config.agentProfileId ?? [], second ?? []].flat();
    });
    const agents = [...new Set(asked)]
      .sort()
      .map((id) => [id, profiles.find((profile) => profile.id === id) ?? null] as const);
    const connections = agents.flatMap(([, profile]) => profile?.connection ?? []);
    const apps = [
      ...new Set([
        ...steps.flatMap((s) => s.config.mcpServerId ?? []),
        ...connections.flatMap((connection) => connection.apps ?? []),
      ]),
    ]
      .sort()
      .map((id) => [id, this.mcpServers.get(id) ?? null] as const);
    const names = new Set([
      ...connections.flatMap((connection) => connection.key ?? []),
      ...apps.flatMap(([, app]) => Object.values(app?.keys ?? {})),
      ...steps.flatMap((s) => s.config.http?.auth?.key.trim() ?? []),
    ]);
    const keys = this.keys().filter((key) => names.has(key.name));
    return { agents, apps, keys };
  }

  /** What the person decided about an approval, newest first. */
  private decisionsOf(
    workflowId: string,
    nodeId: string,
  ): { id: string; runId: string; plainYes: boolean; asked: Asked | null }[] {
    return this.runs
      .filter((run) => run.workflowId === workflowId && !isPractice(run))
      .flatMap((run) => this.results.get(run.id) ?? [])
      .filter(
        (row) =>
          row.nodeId === nodeId &&
          ['approved', 'rejected'].includes(row.status) &&
          resultMetadata(row).reusedFrom === undefined &&
          standingOf(row) === null,
      )
      .sort((a, b) => (b.finishedAt ?? '').localeCompare(a.finishedAt ?? ''))
      .map((row) => ({
        id: `${row.runId} ${String(row.id)}`,
        runId: row.runId,
        plainYes: row.status === 'approved' && row.stdout.trim() === '',
        asked: askedIn(row),
      }));
  }

  private approvedInARow(
    asked: Asked | null,
    workflowId: string,
    nodeId: string,
  ): number {
    const decisions = this.decisionsOf(workflowId, nodeId).slice(0, 20);
    const other = decisions.findIndex(
      (one) => !one.plainYes || !sameQuestion(one.asked, asked),
    );
    return other === -1 ? decisions.length : other;
  }

  async approvalHabit(runId: string): Promise<ApprovalHabit | null> {
    const run = this.runs.find((r) => r.id === runId);
    const row = this.results.get(runId)?.at(-1);
    if (run === undefined || row?.status !== 'paused' || isPractice(run)) return null;
    const inARow = this.approvedInARow(askedIn(row), run.workflowId, row.nodeId);
    const ended = this.standing().find(
      (one) => one.workflowId === run.workflowId && one.nodeId === row.nodeId,
    )?.ended;
    return {
      nodeId: row.nodeId,
      inARow,
      offered: inARow + 1 >= ASKED,
      times: TIMES,
      ...(ended !== undefined && ended !== 'stopped' && { ended }),
    };
  }

  async letApprovalPass(runId: string, nodeId: string): Promise<Standing> {
    const run = this.runs.find((r) => r.id === runId);
    const newest = run && this.decisionsOf(run.workflowId, nodeId)[0];
    const asked = newest?.asked ?? null;
    if (
      run === undefined ||
      newest?.runId !== runId ||
      asked === null ||
      this.approvedInARow(asked, run.workflowId, nodeId) < ASKED
    )
      throw new Error('Approve it a few times in a row first.');
    const { workflowId } = run;
    const isThis = (one: MockStanding): boolean =>
      one.workflowId === workflowId && one.nodeId === nodeId;
    if (this.standing().some((one) => isThis(one) && one.by === newest.id))
      throw new Error('This yes was used already. Approve it once more first.');
    const standing = { nodeId, left: TIMES, since: new Date().toISOString() };
    this.setStanding([
      ...this.standing().filter(
        (one) => this.workflows.has(one.workflowId) && !isThis(one),
      ),
      { ...standing, workflowId, asked, by: newest.id },
    ]);
    return standing;
  }

  /** Whether a run that went on by itself went wrong since then. */
  private wentWrong(one: MockStanding): boolean {
    return this.runs
      .filter((run) => run.workflowId === one.workflowId)
      .filter((run) =>
        this.results.get(run.id)?.some((row) => standingOf(row)?.since === one.since),
      )
      .some(
        (run) =>
          run.status === 'failed' ||
          run.status === 'cancelled' ||
          this.undoneSteps(run).length > 0,
      );
  }

  /** Before runs leave the history: what went wrong in them still counts. */
  private rememberWhatWentWrong(): void {
    const list = this.standing();
    const wrong = list.filter((one) => one.ended === undefined && this.wentWrong(one));
    if (wrong.length === 0) return;
    for (const one of wrong) one.ended = 'wrong';
    this.setStanding(list);
  }

  /** Whether a run may go on without asking, which uses one of the times. */
  private standingPass(run: StoredRun, nodeId: string): Standing | null {
    const list = this.standing();
    const one = list.find(
      (entry) =>
        entry.workflowId === run.workflowId &&
        entry.nodeId === nodeId &&
        entry.ended === undefined,
    );
    if (one === undefined) return null;
    const now = this.askedNow(run);
    if (now?.does !== one.asked.does) one.ended = 'changed';
    else if (now.with !== one.asked.with) one.ended = 'more';
    else if (this.wentWrong(one)) one.ended = 'wrong';
    if (one.ended === undefined) {
      one.left -= 1;
      if (one.left === 0) one.ended = 'used';
      this.setStanding(list);
      return { nodeId, left: one.left, since: one.since };
    }
    this.setStanding(list);
    return null;
  }

  /** The yes that it rested on is used up. */
  async askAgain(workflowId: string, nodeId: string): Promise<void> {
    this.setStanding(
      this.standing().map((one) =>
        one.workflowId === workflowId && one.nodeId === nodeId
          ? { ...one, ended: 'stopped' }
          : one,
      ),
    );
  }

  async standingApprovals(workflowId: string): Promise<Standing[]> {
    return this.standing()
      .filter((one) => one.workflowId === workflowId && one.ended === undefined)
      .map(({ nodeId, left, since }) => ({ nodeId, left, since }));
  }

  async getRun(runId: string): Promise<StoredRun | null> {
    const run = this.runs.find((r) => r.id === runId);
    if (run === undefined) return null;
    const { notReady } = this.listed(run);
    return structuredClone({ ...run, ...(notReady !== undefined && { notReady }) });
  }
  async runDefinitions(runId: string): Promise<Workflow[]> {
    const run = this.runs.find((r) => r.id === runId);
    const kept = run && this.nestedDefinitions.get(this.firstRun(run).id);
    return structuredClone(kept ?? []);
  }

  async getRunWorkflow(runId: string): Promise<Workflow | null> {
    const run = this.runs.find((r) => r.id === runId);
    if (run === undefined) return null;
    return structuredClone(
      this.runWorkflows.get(runId) ??
        this.workflows.get(run.workflowId)?.definition ??
        null,
    );
  }
  /** A run of a list, with why its text is not ready (`NOT_READY`). */
  private listed(run: StoredRun): StoredRun {
    const waits = run.status === 'paused' ? this.results.get(run.id)?.at(-1) : undefined;
    const notReady = exactIn(waits)?.notReady;
    return { ...withoutMemoryText(run), ...(notReady !== undefined && { notReady }) };
  }

  async listRuns(limit = 50): Promise<StoredRun[]> {
    return this.runs
      .filter((run) => !isNestedRun(run) && !isPrivate(run))
      .slice(0, limit)
      .map((run) => this.listed(run));
  }

  async listActiveRuns(): Promise<StoredRun[]> {
    return this.runs
      .filter((run) => ['pending', 'running', 'paused'].includes(run.status))
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
      .map((run) => this.listed(run));
  }

  async searchRuns(filter: RunFilter): Promise<StoredRun[]> {
    return this.runs
      .filter((run) => !isPrivate(run))
      .filter((run) =>
        runMatches(run, filter, [
          this.workflows.get(run.workflowId)?.name,
          this.runWorkflows.get(run.id)?.name,
        ]),
      )
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
      .slice(0, Math.min(Math.max(filter.limit, 1), MAX_FOUND_RUNS))
      .map((run) => this.listed(run));
  }

  async getRunResults(runId: string): Promise<StoredNodeResult[]> {
    return this.results.get(runId) ?? [];
  }

  async listSharedReports(): Promise<SharedReports> {
    return this.sharedReports.list(this.workspace.sharing());
  }
  async shareRunReport(
    runId: string,
    resultId: number,
    days: number,
  ): Promise<SharedReport> {
    const run = this.runs.find((r) => r.id === runId);
    if (run === undefined) throw new Error('This run is no longer in Orchevia.');
    if (this.privacyOfRun(run).mayLeave === 'local')
      throw new Error(
        'Nothing of this run may leave this computer, so its report gets no link. You can copy the text or save it as a file.',
      );
    const row = this.results.get(runId)?.find((r) => r.id === resultId);
    return this.sharedReports.create(
      this.workspace.sharing(),
      {
        runId,
        title:
          this.workflows.get(run.workflowId)?.name ??
          this.runWorkflows.get(runId)?.name ??
          run.workflowId,
        text: row && sharedReportText(row.stdout, practiceNote(run.execution?.options)),
        finished: ['succeeded', 'failed', 'cancelled'].includes(run.status),
        finishedAt: run.finishedAt ?? null,
      },
      days,
    );
  }
  async deleteSharedReport(id: string): Promise<void> {
    this.sharedReports.delete(this.workspace.sharing(), id);
  }

  async workspaceRoot(): Promise<string> {
    return this.mockRoot();
  }

  private mockRoot(): string {
    const saved = (this.settings.get(WORKSPACE_ROOT_SETTING) ?? '').trim();
    return saved === '' ? MOCK_WORKSPACE_ROOT : saved;
  }

  /** Simulate only requested outputs. A read in the prompt creates nothing. */
  private recordMockFiles(
    runId: string,
    workflow: Workflow,
    node: WorkflowNode,
    row: StoredNodeResult,
    author: string,
  ): void {
    const run = this.runs.find((r) => r.id === runId);
    if (run === undefined) return;
    const bound = bindWorktree(workflow, run.execution?.worktree);
    const folder = this.mockStepFolder(
      bound,
      bound.nodes.find((n) => n.id === node.id) ?? node,
      run.execution?.workspace,
    );
    row.structuredJson = JSON.stringify({ ...resultMetadata(row), outputFolder: folder });
    if (folder === null) return;
    const series = creatorSeries(
      node.config.prompt ?? '',
      Number(run.inputs?.count ?? 2),
    );
    const names = new Set(
      [
        ...mockOutputPaths(workflow, node, run),
        ...series.filter(
          (name) =>
            !name.endsWith('.png') || !series.includes(name.replace(/\.png$/, '.svg')),
        ),
      ]
        .map((path) => relativeOutput(path, folder))
        .filter((name) => name !== null),
    );
    if (names.size === 0) return;
    // Same name in another folder is another file.
    const files = (this.runFiles.get(runId) ?? []).filter(
      (f) => f.folder !== folder || !names.has(f.relPath),
    );
    const label = node.label ?? node.id;
    for (const name of names) {
      const kind = fileKindOf(name);
      const wrote = this.wroteNow(runId, `${folder}/${name}`);
      const file: MockRunFile = {
        path: `${folder}/${name}`,
        folder,
        relPath: name,
        size: 0,
        modifiedAt: new Date().toISOString(),
        kind,
        nodeId: node.id,
        ...wrote,
      };
      if (kind === 'markdown' || kind === 'text') {
        file.text = mockFileText(name, label, author);
        file.size = new TextEncoder().encode(file.text).length;
      } else if (kind === 'image') {
        const svg = mockImageSvg(name, label);
        const bytes = new TextEncoder().encode(svg);
        file.base64 = btoa(
          Array.from(bytes, (byte) => String.fromCharCode(byte)).join(''),
        );
        file.mime = 'image/svg+xml';
        file.size = bytes.length;
      }
      files.push(file);
    }
    this.runFiles.set(runId, files);
  }

  /** When a run wrote a file, together with its writes before. */
  private wroteNow(runId: string, path: string): { since: number; until: number } {
    const all = [...this.runFiles.values(), ...this.undoneFiles.values()].flat();
    const until = Math.max(Date.now(), ...all.map((file) => untilOf(file) + 1));
    const before = this.runFiles.get(runId)?.find((file) => file.path === path);
    return { since: before === undefined ? until : sinceOf(before), until };
  }

  /** One open run per workspace folder (mirrors `ensure_workspace_free`). */
  private ensureMockWorkspaceFree(workflowId: string, name: string): void {
    if (
      this.runs.some(
        (r) =>
          r.workflowId === workflowId &&
          (r.status === 'running' || r.status === 'paused') &&
          !isPractice(r),
      )
    )
      throw new Error(
        `'${name}' already has a run open in its workspace folder. Let it finish, or cancel it, before starting another, or give the workflow a project folder.`,
      );
  }

  /** One open run in the folder of a task (mirrors `ensure_task_folder_free`). */
  private ensureMockTaskFolderFree(
    workflow: Workflow,
    workspace: string | undefined,
    once: boolean,
  ): void {
    const foldersOf = (one: Workflow, own: string | undefined): string[] =>
      [...one.nodes.map((node) => node.config.workingDir), own]
        .map((folder) => (folder ?? '').trim())
        .filter((folder) => folder !== '');
    const folders = foldersOf(workflow, workspace);
    for (const run of this.runs) {
      const other = this.runWorkflows.get(run.id);
      if (
        other !== undefined &&
        (run.status === 'running' || run.status === 'paused') &&
        !isPractice(run) &&
        (once || run.execution?.file?.path === '') &&
        foldersOf(other, run.execution?.workspace).some((one) => folders.includes(one))
      )
        throw new Error(
          `'${other.name}' already has a run open in its workspace folder. Let it finish, or cancel it, before starting another.`,
        );
    }
  }

  /** Where a task that is done once works. The preview knows a folder by the files
   * that a run wrote there. */
  private mockTaskFolder(runId: string): string | null {
    const run = this.runs.find((one) => one.id === runId);
    if (run?.execution?.file?.path !== '') return null;
    const own = this.runWorkflows
      .get(runId)
      ?.nodes.map((node) => (node.config.workingDir ?? '').trim())
      .find((folder) => folder !== '');
    const folder = own ?? run.execution.workspace;
    const files = [...this.runFiles.values()].flat();
    return folder !== undefined && files.some((file) => file.folder === folder)
      ? folder
      : null;
  }

  /** A folderless step that really works in the workspace (mirrors `step_uses_workspace`). */
  private mockStepUsesWorkspace(workflow: Workflow, node: WorkflowNode): boolean {
    if (!['command', 'agent', 'file'].includes(node.type)) return false;
    if ((node.config.workingDir ?? '').trim() !== '') return false;
    if ((workflow.defaults?.repoDir ?? '').trim() !== '') return false;
    if (node.type !== 'agent') return true;
    const profile = this.profiles.get(node.config.agentProfileId ?? '');
    const second = profile && secondOf(profile, [...this.profiles.values()]);
    return [profile, second ?? profile].some(
      (one) => one === undefined || one.workingDirMode === 'node',
    );
  }

  /** The workspace folder a new run records, or null when no step uses it. */
  private mockWorkspaceOf(workflow: Workflow): string | null {
    const uses = workflow.nodes.some((n) => this.mockStepUsesWorkspace(workflow, n));
    return uses
      ? workspaceFolder(
          (this.settings.get(WORKSPACE_ROOT_SETTING) ?? '').trim() || MOCK_WORKSPACE_ROOT,
          workflow.name,
          workflow.id,
        )
      : null;
  }

  /** Where a step runs, as the engine resolves it; null for the app's folder. */
  private mockStepFolder(
    workflow: Workflow,
    node: WorkflowNode,
    recorded?: string,
  ): string | null {
    const own = (node.config.workingDir ?? '').trim();
    const project = (workflow.defaults?.repoDir ?? '').trim();
    if (node.type === 'agent') {
      const profile = this.profiles.get(node.config.agentProfileId ?? '');
      if (profile?.workingDirMode === 'profile')
        return (profile.workingDir ?? '').trim() || null;
      if (profile?.workingDirMode === 'inherit') return null;
    }
    return own || project || recorded || this.mockWorkspaceOf(workflow);
  }

  /** Rebuild the evidence from each executed step. Previously persisted mock
   * files include incidental mentions, including read-only source files.
   * With `others`, list those files instead: changed, but no named result. */
  private mockOutputs(runId: string, others = false): RunFiles {
    const run = this.runs.find((r) => r.id === runId);
    if (run === undefined) throw new Error('Run not found.');
    const worktree = run.execution?.worktree;
    const snapshot =
      this.runWorkflows.get(runId) ?? this.workflows.get(run.workflowId)?.definition;
    const workflow =
      snapshot === undefined ? undefined : bindWorktree(snapshot, worktree);
    // The files of a removed worktree are in Git; nothing there is missing.
    const gone = worktree?.removed === undefined ? undefined : worktree.path;
    if (
      workflow === undefined ||
      isMotif(workflow) ||
      run.execution?.options.dryRun === true
    )
      return { folders: [], files: [], truncated: false };
    const roots = new Set<string>();
    const requested = new Set<string>();
    const optional = new Set<string>();
    const inputs = new Set<string>();
    for (const row of this.results.get(runId) ?? []) {
      if (
        !['running', 'succeeded', 'failed', 'cancelled', 'retrying'].includes(row.status)
      )
        continue;
      const node = workflow.nodes.find((n) => n.id === row.nodeId);
      if (
        node === undefined ||
        (node.type !== 'agent' && node.type !== 'command' && node.type !== 'file')
      )
        continue;
      const meta = resultMetadata(row);
      if (node.type === 'file' && meta.outputFolder === undefined) continue;
      if (
        meta.reusedFrom !== undefined ||
        meta.feedbackCheck !== undefined ||
        (meta.notDispatched === true && opinionPart(row)?.part !== 'result')
      )
        continue;
      const folder =
        'outputFolder' in meta
          ? meta.outputFolder
          : this.mockStepFolder(workflow, node, run.execution?.workspace);
      if (typeof folder !== 'string' || /(?:^|\/)[^/]*\.git(?:\/|$)/i.test(folder))
        continue;
      if (gone !== undefined && `${folder}/`.startsWith(`${gone}/`)) continue;
      roots.add(folder);
      for (const input of workflow.inputs ?? []) {
        const value = run.inputs?.[input.name];
        if (input.kind === 'file' && value !== undefined)
          inputs.add(value.startsWith('/') ? value : `${folder}/${value}`);
      }
      const prompt = node.config.prompt ?? '';
      // The simulated command line/prompt is an echo, never a real reply.
      const stdout = /^mock(?:-agent)?\$ /.test(row.stdout) ? '' : row.stdout;
      const names = returnedRunPaths(
        stdout,
        meta,
        prompt.includes('end by listing the files you wrote'),
      );
      if (this.runWorkflows.has(runId)) {
        names.push(...mockOutputPaths(workflow, node, run));
        for (const name of creatorSeries(prompt, Number(run.inputs?.count ?? 2)))
          optional.add(`${folder}/${name}`);
      }
      for (const name of names) {
        const relative = relativeOutput(name, folder);
        if (relative !== null) requested.add(`${folder}/${relative}`);
      }
    }
    const project = (workflow.defaults?.repoDir ?? '').trim();
    const displays = [...roots];
    if (
      project !== '' &&
      !roots.has(project) &&
      displays.some((dir) => dir.startsWith(project + '/'))
    )
      displays.push(project);
    const folders = displays
      .filter((folder) => !displays.some((other) => folder.startsWith(other + '/')))
      .sort();
    const files: RunFile[] = [];
    for (const file of this.runFiles.get(runId) ?? []) {
      if (
        !roots.has(file.folder) ||
        !isListedRunFile(file.relPath) ||
        inputs.has(file.path)
      )
        continue;
      if (file.path !== `${file.folder}/${file.relPath}`) continue;
      const named =
        requested.has(file.path) ||
        optional.has(file.path) ||
        file.relPath.startsWith(`outputs/${runId}/`);
      if (named === others) continue;
      const folder = folders.find((f) => file.path.startsWith(f + '/'));
      if (folder === undefined) continue;
      const relPath = file.path.slice(folder.length + 1);
      if (relPath.toLowerCase().split('/').includes('inputs')) continue;
      files.push({
        path: file.path,
        folder,
        relPath,
        kind: fileKindOf(file.path),
        modifiedAt: file.modifiedAt,
        size: file.size,
      });
      requested.delete(file.path);
    }
    files.sort(
      (a, b) => b.modifiedAt.localeCompare(a.modifiedAt) || a.path.localeCompare(b.path),
    );
    const missing: string[] = [];
    if (!others && ['succeeded', 'failed', 'cancelled'].includes(run.status)) {
      for (const path of requested) {
        const folder = folders.find((f) => path.startsWith(f + '/'));
        if (folder === undefined || inputs.has(path)) continue;
        const relPath = path.slice(folder.length + 1);
        if (!relPath.toLowerCase().split('/').includes('inputs')) missing.push(relPath);
        if (missing.length >= MAX_RUN_FILES) break;
      }
    }
    return {
      folders,
      files: files.slice(0, MAX_RUN_FILES),
      truncated: files.length > MAX_RUN_FILES,
      ...(missing.length > 0 ? { missing } : {}),
    };
  }

  async listRunFiles(runId: string): Promise<RunFiles> {
    return { ...this.mockOutputs(runId), taskFolder: this.mockTaskFolder(runId) };
  }

  async listChangedFiles(runId: string): Promise<RunFiles> {
    return this.mockOutputs(runId, true);
  }

  /** A run with those it started, unless nothing is kept for it (`undo.rs`). */
  private undoableRuns(runId: string): StoredRun[] {
    const run = this.runs.find((r) => r.id === runId);
    if (run === undefined) throw new Error('This run is not there any more.');
    const first = this.firstRun(run);
    if (
      this.settings.get(UNDO_SETTING) === '0' ||
      isPractice(first) ||
      this.withoutCopies.has(first.id)
    )
      return [];
    return [first, ...this.runsBelow(first.id)].filter(
      (r) => !hasWorktree(r.execution?.worktree),
    );
  }

  async runChanges(runId: string): Promise<RunChanges> {
    const runs = this.undoableRuns(runId);
    // The rows of another run would go with a table that both wrote.
    const other = (file: MockRunFile): OtherRun | undefined => {
      const [last] = [...this.runFiles]
        .filter(([id]) => !runs.some((run) => run.id === id))
        .flatMap(([id, all]) => all.map((one) => ({ id, one })))
        .filter(({ one }) => one.path === file.path && untilOf(one) > sinceOf(file))
        .sort((a, b) => untilOf(b.one) - untilOf(a.one));
      if (last === undefined) return undefined;
      const { workflowId } = this.runs.find(({ id }) => id === last.id) ?? {};
      return {
        runId: last.id,
        name: this.workflows.get(workflowId ?? '')?.name ?? '',
        at: last.one.modifiedAt,
        isLater: sinceOf(last.one) >= untilOf(file),
      };
    };
    const files = (
      from: Map<string, MockRunFile[]>,
      state: 'ready' | 'undone',
    ): FileChange[] =>
      runs
        .flatMap((run) => from.get(run.id) ?? [])
        .map((file): FileChange => {
          const { path, folder, relPath, modifiedAt } = file;
          const beside = state === 'ready' ? other(file) : undefined;
          return {
            path,
            folder,
            relPath,
            seen: state === 'undone' ? '-' : modifiedAt,
            // The preview only simulates files that a step makes.
            kind: 'new',
            state: beside === undefined ? state : 'later',
            ...(beside !== undefined && { other: beside }),
          };
        });
    const all = [...files(this.runFiles, 'ready'), ...files(this.undoneFiles, 'undone')];
    return {
      ...NO_CHANGES,
      files: all.sort((a, b) => a.path.localeCompare(b.path)),
    };
  }

  async whatIf(request: WhatIfRequest): Promise<WhatIf> {
    const automatic = [
      ...this.schedules.values(),
      // Runs for different pull requests go on beside each other.
      ...[...this.watchers.values()].filter(
        ({ kind }) => !isGithubKind(kind) || kind === 'newIssue',
      ),
    ].filter(({ enabled }) => enabled);
    return lookAt(
      {
        workflow: (id) => this.workflows.get(id)?.definition,
        ais: [...this.profiles.values()],
        runs: this.runs,
        rows: (runId) => this.results.get(runId) ?? [],
        definition: (runId) => this.runWorkflows.get(runId),
        inTurn: (workflow) =>
          workflow.nodes.some((node) => this.mockStepUsesWorkspace(workflow, node))
            ? 'folder'
            : automatic.some(({ workflowId }) => workflowId === workflow.id)
              ? 'automation'
              : undefined,
        entries: (workflowId) =>
          this.records.rows.filter((one) => one.workflowId === workflowId),
      },
      structuredClone(request),
      new Date(),
    );
  }

  private readonly benefitHost: BenefitHost = {
    workflow: (id) => this.workflows.get(id)?.definition,
    // The list of runs is another one after a restart.
    runs: () => this.runs,
    rows: (runId) => this.results.get(runId) ?? [],
    definition: (runId) =>
      this.runWorkflows.get(runId) ??
      this.workflows.get(this.runs.find((run) => run.id === runId)?.workflowId ?? '')
        ?.definition,
    feedback: (runId) => this.feedback.get(runId) ?? [],
    repaired: async (runId) => {
      const { checks } = await this.runEvidence(runId);
      const own = checks.filter(
        ({ kind, byAi, repairedAt }) =>
          byAi !== true &&
          repairedAt !== undefined &&
          ['tests', 'command', 'online', 'yours', 'invoices'].includes(kind),
      );
      return new Set(own.map(({ nodeId }) => nodeId)).size;
    },
    plans: () => parsePlans(this.settings.get('usage.plans') ?? null),
    byHand: () => this.settings.get(BY_HAND_SETTING),
    value: () => this.settings.get(WORK_VALUE_SETTING),
  };
  private readonly pilots = new MockPilots(this.benefitHost);

  async whatItBrought(request: BenefitRequest): Promise<Benefit> {
    return structuredClone(await mockBenefit(this.benefitHost, request));
  }

  async listPilots(): Promise<Pilot[]> {
    return this.pilots.list();
  }

  pilotResult(id: string): Promise<PilotResult> {
    return this.pilots.result(id, new Date());
  }

  async changePilot(change: PilotChange): Promise<Pilot | null> {
    const changed = await this.pilots.change(structuredClone(change), new Date());
    this.persist();
    return changed;
  }

  private readonly advisor = new MockAdvisor({
    benefit: this.benefitHost,
    workflows: () => [...this.workflows.values()],
    pilot: async (workflowId) => {
      const pilot = this.pilots.list().find((one) => one.workflowId === workflowId);
      if (pilot === undefined) return undefined;
      return (await this.pilots.result(pilot.id, new Date())).judged.conclusion;
    },
    changed: () => {
      this.persist();
    },
  });

  getAdvice(): Promise<AdvisorState> {
    return this.advisor.state(Date.now());
  }

  async advisorEvidence(task: string): Promise<AdvisorEvidence[]> {
    return structuredClone(this.advisor.lines(task));
  }

  lookWithAdvisor(place: AdvisorPlace, keep: boolean): Promise<AdvisorLooked> {
    return this.advisor.look(structuredClone(place), keep, Date.now());
  }

  async stopAdvisor(): Promise<boolean> {
    return this.advisor.stop();
  }

  changeAdvice(change: AdvisorChange): Promise<AdvisorState> {
    return this.advisor.change(structuredClone(change), Date.now());
  }

  forgetAdvice(): Promise<AdvisorState> {
    return this.advisor.forget(Date.now());
  }

  async splitProcess(text: string): Promise<Split> {
    return splitProcess(text);
  }

  async readProcessDocument(path: string): Promise<string> {
    if (!/\.(txt|md|markdown|text|docx)$/iu.test(path.trim()))
      throw new Error(
        'This file cannot be read as text. Choose a .txt, .md or .docx file, or paste the text.',
      );
    // The browser preview opens no file.
    return 'Orders by phone:\n1. Write down the order\n2. Check the stock\n3. Send the confirmation\n4. File the order';
  }

  async splitProcessWithAi(profileId: string, text: string, to: string): Promise<Split> {
    const profile = this.profiles.get(profileId);
    if (profile === undefined)
      throw new Error('This AI is not there any more. Choose another one.');
    const { name, here } = providerOf(profile);
    if (this.privacy.forAll().mayLeave === 'local' && !here)
      throw new Error(
        `The AI '${profile.name}' sends its texts to ${name}, and here nothing may leave this computer. Choose an AI on this computer, such as Ollama or LM Studio.`,
      );
    if (name !== to)
      throw new Error(
        `This AI sends its texts to ${name} now. Look at it again and say yes to that first.`,
      );
    return this.advisor.askAi(text);
  }

  async runEvidence(runId: string): Promise<RunEvidence> {
    const run = this.runs.find((r) => r.id === runId);
    const workflow = await this.getRunWorkflow(runId);
    if (run === undefined || workflow === null)
      throw new Error('This run is not there any more.');
    return structuredClone(
      simulatedEvidence({
        run,
        workflow,
        rows: this.results.get(runId) ?? [],
        outside: this.outside
          .filter((one) => one.runId === runId)
          .sort((a, b) => a.id - b.id),
        feedback: this.feedback.get(runId) ?? [],
        files: isPractice(run) ? [] : (this.runFiles.get(runId) ?? []),
      }),
    );
  }

  /** The preview knows no GitHub, so there is nobody to ask. */
  lookAtEvidenceAgain(runId: string): Promise<RunEvidence> {
    return this.runEvidence(runId);
  }

  async findPrivateText(text: string, known: PrivateText[]): Promise<PrivateText[]> {
    return simulatedPrivateText(text, known);
  }

  async putFilesBack(
    runId: string,
    chosen: ChosenFile[],
    again: boolean,
  ): Promise<RunChanges> {
    const runs = this.undoableRuns(runId);
    if (runs.some((run) => run.status === 'running' || run.status === 'paused'))
      throw new Error('Wait until the run has ended.');
    const [from, to] = again
      ? [this.undoneFiles, this.runFiles]
      : [this.runFiles, this.undoneFiles];
    const now = await this.runChanges(runId);
    const isNow = ({ path, seen }: ChosenFile): boolean =>
      now.files.some((file) => file.path === path && file.seen === seen);
    const stays = now.files.filter(({ other }) => other !== undefined && !again);
    const paths = chosen
      .filter((file) => isNow(file) && !stays.some(({ path }) => path === file.path))
      .map((file) => file.path);
    const problems = now.files
      .filter((file) => chosen.some((c) => c.path === file.path))
      .filter((file) => !paths.includes(file.path))
      .map((file) => ({
        relPath: file.relPath,
        problem: chosen.some((c) => c.path === file.path && isNow(c))
          ? file.other?.isLater === false
            ? 'Another run changed it at the same time, and that would be lost.'
            : 'Another run changed it after this one, and that would be lost. Undo that run first.'
          : 'It changed after this list was made. Look at it again first.',
      }));
    for (const run of runs) {
      const files = from.get(run.id) ?? [];
      const moved = files.filter((file) => paths.includes(file.path));
      if (moved.length === 0) continue;
      from.set(
        run.id,
        files.filter((file) => !moved.includes(file)),
      );
      to.set(run.id, [...(to.get(run.id) ?? []), ...moved]);
    }
    this.persist();
    return { ...(await this.runChanges(runId)), problems };
  }

  async undoSpace(): Promise<number> {
    // Every simulated file is new, so there is only a copy of those put back.
    return [...this.undoneFiles.values()]
      .flat()
      .reduce((sum, file) => sum + file.size, 0);
  }

  private mockRunFile(runId: string, path: string): MockRunFile {
    const listed = [false, true].some((others) =>
      this.mockOutputs(runId, others).files.some((f) => f.path === path),
    );
    const file = (this.runFiles.get(runId) ?? []).find((f) => f.path === path);
    if (!listed || file === undefined)
      throw new Error('This file is no longer available in this run.');
    return file;
  }

  async readRunFile(runId: string, path: string): Promise<RunFilePreview> {
    const file = this.mockRunFile(runId, path);
    const preview: RunFilePreview = {
      path: file.path,
      kind: file.kind,
      mime: file.mime ?? (file.kind === 'markdown' ? 'text/markdown' : 'text/plain'),
      size: file.size,
      truncated: false,
    };
    if (file.text !== undefined) {
      const bytes = new TextEncoder().encode(file.text);
      preview.text = new TextDecoder().decode(bytes.subarray(0, MAX_TEXT_BYTES));
      preview.truncated = bytes.length > MAX_TEXT_BYTES;
    } else if (file.base64 !== undefined) {
      preview.truncated =
        file.size > MAX_MEDIA_BYTES ||
        file.base64.length > 4 * Math.ceil(MAX_MEDIA_BYTES / 3);
      if (!preview.truncated) preview.base64 = file.base64;
    }
    return preview;
  }

  async saveRunFile(runId: string, path: string): Promise<string | null> {
    const file = this.mockRunFile(runId, path);
    if (file.text === undefined && file.base64 === undefined)
      throw new Error('The browser preview has no file content to save.');
    const data =
      file.base64 === undefined
        ? (file.text ?? '')
        : Uint8Array.from(atob(file.base64), (ch) => ch.charCodeAt(0));
    const name = file.path.split('/').pop() ?? 'output';
    return this.downloadCopy(
      name,
      new Blob([data], { type: file.mime ?? 'application/octet-stream' }),
    );
  }

  async openRunFile(runId: string, path: string, reveal: boolean): Promise<void> {
    this.mockRunFile(runId, path);
    if (!reveal && !canOpenFile(path))
      throw new Error(
        'Orchevia opens documents, images, audio and video only. Use Show in folder for other files.',
      );
    throw new Error('Opening files is available in the desktop app.');
  }

  private endedWorktree(runId: string): RunWorktree {
    const run = this.runs.find((r) => r.id === runId);
    if (run === undefined) throw new Error('Run not found.');
    const worktree = run.execution?.worktree;
    if (worktree === undefined || !hasWorktree(worktree))
      throw new Error('This run has no worktree.');
    return worktree;
  }

  private worktreeInUse(path: string | undefined): boolean {
    return this.runs.some(
      (r) =>
        r.execution?.worktree?.path === path &&
        (r.status === 'running' || r.status === 'paused'),
    );
  }

  /** The preview has no files, so Git always has everything in a worktree. */
  private removeMockWorktree(worktree: RunWorktree): void {
    const runs = this.runs.filter((r) => r.execution?.worktree?.path === worktree.path);
    const owner = runs.find((r) => r.id === worktree.owner) ?? runs[0];
    const branch = this.runWorkflows
      .get(owner?.id ?? '')
      ?.nodes.flatMap(({ config: { gitOp } }) =>
        gitOp?.op === 'branchCreate' ? [gitOp.name] : [],
      )
      .pop()
      ?.replace(
        /\{\{input\.(\w+)\}\}/g,
        (_, name: string) => owner?.inputs?.[name] ?? '',
      );
    const removed = {
      at: new Date().toISOString(),
      commit: 'mock',
      ...(branch === undefined || branch === '' ? {} : { branch }),
    };
    for (const { execution } of runs)
      if (execution?.worktree)
        execution.worktree = {
          ...worktree,
          ...(execution.worktree.shared === undefined
            ? {}
            : { shared: execution.worktree.shared }),
          removed,
        };
  }

  /**
   * Mirrors `worktree::release`: a failed run keeps it for its recovery, or for
   * the recovery of the first run above it.
   */
  private releaseMockWorktree(runId: string): void {
    const run = this.runs.find((r) => r.id === runId);
    if (run === undefined) return;
    const over = (r: StoredRun): boolean =>
      r.status === 'succeeded' || r.status === 'cancelled';
    const above = run.execution?.nested?.parentRunId;
    if (
      !over(run) &&
      (run.status !== 'failed' || above === undefined || !over(this.firstRun(run)))
    )
      return;
    const worktree = run.execution?.worktree;
    if (worktree !== undefined && hasWorktree(worktree)) {
      if (worktree.shared === true) {
        if (above !== undefined) this.releaseMockWorktree(above);
      } else if (!this.worktreeInUse(worktree.path)) this.removeMockWorktree(worktree);
    }
    if (above !== undefined) return;
    for (const child of this.runsBelow(runId)) {
      const own = child.execution?.worktree;
      if (own !== undefined && own.shared !== true && hasWorktree(own))
        this.releaseMockWorktree(child.id);
    }
  }

  async runWorktreeFolders(runId: string | null, workflowId?: string): Promise<string[]> {
    const first =
      runId !== null
        ? this.runs.filter((r) => r.id === runId)
        : workflowId !== undefined
          ? this.runs.filter((r) => r.workflowId === workflowId)
          : this.finishedRuns();
    const leaving = new Set(
      first.flatMap((r) => [r.id, ...this.runsBelow(r.id).map((below) => below.id)]),
    );
    const staying = new Set(
      this.runs.filter((r) => !leaving.has(r.id)).map((r) => r.execution?.worktree?.path),
    );
    const folders = this.runs.flatMap((r) => {
      const worktree = r.execution?.worktree;
      return leaving.has(r.id) &&
        worktree?.path !== undefined &&
        worktree.shared !== true &&
        hasWorktree(worktree) &&
        !staying.has(worktree.path)
        ? [worktree.path]
        : [];
    });
    return [...new Set(folders)].sort();
  }

  async removeRunWorktree(runId: string, _ignoredToo: boolean): Promise<WorktreeRemoval> {
    const worktree = this.endedWorktree(runId);
    if (worktree.shared === true)
      throw new Error(
        'This worktree belongs to the run that started this one. Remove it there.',
      );
    if (this.worktreeInUse(worktree.path))
      throw new Error(
        'A run still works in this worktree. Let it finish, or cancel it first.',
      );
    this.removeMockWorktree(worktree);
    this.persist();
    return { removed: true };
  }

  async openRunWorktree(runId: string): Promise<void> {
    this.endedWorktree(runId);
    throw new Error('Opening folders is available in the desktop app.');
  }

  /** Mirrors `left_behind::list`. No run is forgotten here without its copy. */
  async leftBehind(): Promise<LeftBehind[]> {
    const last = new Map<string, StoredRun>();
    for (const run of this.runs) {
      const worktree = run.execution?.worktree;
      if (worktree?.path === undefined || !hasWorktree(worktree)) continue;
      const known = last.get(worktree.path);
      if (
        worktree.shared !== true &&
        (known === undefined || known.startedAt < run.startedAt)
      )
        last.set(worktree.path, run);
    }
    const stays = (path: string, run: StoredRun): string | undefined => {
      const there = this.runs.filter((r) => r.execution?.worktree?.path === path);
      if (there.some((r) => r.status === 'paused'))
        return 'A run that waits for you works in it.';
      if (this.worktreeInUse(path)) return 'A run still works in it.';
      const first = this.firstRun(run).status;
      return run.status === 'failed' && first !== 'succeeded' && first !== 'cancelled'
        ? 'Its run failed and can still go on there. If you do not need that, remove the worktree on the page of the run.'
        : undefined;
    };
    return [...last]
      .map(([path, run]) => {
        const reason = stays(path, run);
        const workflow = this.runWorkflows.get(run.id)?.name;
        return {
          path,
          repo: run.execution?.worktree?.repo ?? '',
          runId: run.id,
          ...(workflow === undefined ? {} : { workflow }),
          madeAt: run.startedAt,
          ...(reason === undefined ? {} : { stays: reason }),
        };
      })
      .sort((a, b) => a.madeAt.localeCompare(b.madeAt));
  }

  private async leftAt(path: string): Promise<LeftBehind> {
    const found = (await this.leftBehind()).find((one) => one.path === path);
    if (found === undefined)
      throw new Error(
        'This folder is not there any more, or something else took its place.',
      );
    return found;
  }

  async lookAtLeftBehind(path: string): Promise<LookedAt> {
    const { stays } = await this.leftAt(path);
    // The preview has no files.
    return { ...(stays === undefined ? {} : { stays }), bytes: 0, whole: true };
  }

  async removeLeftBehind(path: string): Promise<WorktreeRemoval> {
    const { stays, runId } = await this.leftAt(path);
    if (stays !== undefined) return { removed: false, reason: stays };
    this.removeMockWorktree(this.endedWorktree(runId ?? ''));
    this.persist();
    return { removed: true };
  }

  async openLeftBehind(path: string): Promise<void> {
    await this.leftAt(path);
    throw new Error('Opening folders is available in the desktop app.');
  }

  async deleteRun(runId: string): Promise<boolean> {
    const run = this.runs.find((r) => r.id === runId);
    if (run === undefined) return false;
    if (isNestedRun(run))
      throw new Error(
        'A step of another run started this one. Delete that run to delete both.',
      );
    if (run.status === 'running' || run.status === 'paused') {
      throw new Error(
        `Run '${runId}' is still ${run.status}; cancel it before deleting.`,
      );
    }
    if (this.recoveredByOpenRuns().has(runId))
      throw new Error(
        'A run that recovers this one is not finished. Let it finish or cancel it before deleting.',
      );
    this.removeRuns([run]);
    this.persist();
    return true;
  }

  /**
   * The failed runs that an open run recovers, with those that they recovered:
   * it still reads which of their items are done.
   */
  private recoveredByOpenRuns(): Set<string> {
    const found = new Set<string>();
    const open = this.runs.filter((r) => r.status === 'running' || r.status === 'paused');
    for (const run of open) {
      let id = run.execution?.recoveredFrom;
      while (id !== undefined && !found.has(id)) {
        found.add(id);
        const source = this.runs.find((r) => r.id === id);
        id = source?.execution?.recoveredFrom;
      }
    }
    return found;
  }

  /** Runs that **Clear finished** deletes; those that a step started stay. */
  private finishedRuns(): StoredRun[] {
    const needed = this.recoveredByOpenRuns();
    return this.runs.filter(
      (r) =>
        r.status !== 'running' &&
        r.status !== 'paused' &&
        !isNestedRun(r) &&
        !needed.has(r.id),
    );
  }

  /** Remove runs with the runs that their steps started. */
  private removeRuns(runs: StoredRun[]): void {
    this.rememberWhatWentWrong();
    const ids = new Set(
      runs.flatMap((run) => [run.id, ...this.runsBelow(run.id).map((r) => r.id)]),
    );
    this.rememberSpending(this.runs.filter((run) => ids.has(run.id)));
    // A deleted run counts as a good one, so what a failed one let through
    // goes with it.
    const lost = new Set(
      this.runs
        .filter((run) => ids.has(run.id) && ['failed', 'cancelled'].includes(run.status))
        .map((run) => run.id),
    );
    for (const [key, items] of this.seen)
      this.seen.set(
        key,
        items.filter((item) => !lost.has(item.runId)),
      );
    this.outside = handOver(this.known, this.outside, ids);
    this.tieOver(ids);
    this.runs = this.runs.filter((run) => !ids.has(run.id));
    for (const id of ids) this.removeRunHistory(id);
  }

  /** Whoever went on from a run that is deleted goes on from the one before it. */
  private tieOver(gone: ReadonlySet<string>): void {
    const from = new Map(this.runs.map((run) => [run.id, run.execution?.recoveredFrom]));
    for (const { id, execution } of this.runs) {
      let before = execution?.recoveredFrom;
      if (execution === undefined || before === undefined || gone.has(id)) continue;
      for (const known = new Set<string>(); gone.has(before) && !known.has(before);) {
        known.add(before);
        // The first one of all. Its name stays the name of the family.
        before = from.get(before) ?? before;
      }
      execution.recoveredFrom = before;
      for (const request of this.recoveryRequests.values())
        if (request.runId === id) request.source = before;
    }
  }

  private removeRunHistory(runId: string): void {
    this.feedback.delete(runId);
    this.runFiles.delete(runId);
    this.undoneFiles.delete(runId);
    this.results.delete(runId);
    this.runWorkflows.delete(runId);
    this.nestedDefinitions.delete(runId);
    this.recoverySeeds.delete(runId);
    for (const [requestId, request] of this.recoveryRequests) {
      if (request.runId === runId) this.recoveryRequests.delete(requestId);
    }
  }

  async clearFinishedRuns(): Promise<{ removed: number; kept: number }> {
    const finished = this.finishedRuns();
    this.removeRuns(finished);
    const known = new Set(this.runs.map((run) => run.id));
    for (const id of [...this.results.keys()])
      if (!known.has(id)) this.removeRunHistory(id);
    this.persist();
    return {
      removed: finished.length,
      kept: this.runs.filter((run) => !isNestedRun(run) && !isPrivate(run)).length,
    };
  }

  async previewCommand(executable: string, args: string[]): Promise<string> {
    return mockCommandPreview(executable, args);
  }

  async listAdapters(): Promise<AdapterInfo[]> {
    return ADAPTER_KINDS.map((id) => ({
      id,
      displayName: ADAPTERS[id].name,
      defaultExecutable: ADAPTERS[id].executable,
      supportsModelFlag: true,
      supportsSessionResume: supportsProfileControls(id),
      notes: ADAPTERS[id].notes,
    }));
  }

  async listAgentProfiles(): Promise<AgentProfile[]> {
    return [...this.profiles.values()].sort((a, b) => {
      // SQLite uses BINARY name order; locale collation chooses different defaults.
      const encoder = new TextEncoder();
      const left = encoder.encode(a.name);
      const right = encoder.encode(b.name);
      for (let i = 0; i < Math.min(left.length, right.length); i++) {
        const difference = (left[i] ?? 0) - (right[i] ?? 0);
        if (difference !== 0) return difference;
      }
      return left.length - right.length;
    });
  }

  async listAgentSkills(
    _adapter: AdapterKind,
    _workingDir?: string,
  ): Promise<AgentSkillInfo[]> {
    // The browser mock has no native filesystem access. Names can still be entered manually.
    return [];
  }

  async verifyAgentSpeed(_adapter: AdapterKind, _model: string): Promise<void> {
    throw new Error(
      'Use the desktop app to verify Fast availability for this account and model.',
    );
  }

  async saveAgentProfile(profile: AgentProfile): Promise<AgentProfile> {
    const errors = validateProfile(
      profile,
      profileTool(profile, await this.detectTools())?.catalog,
    );
    if (errors.length > 0) throw new Error(`Invalid agent profile: ${errors.join('; ')}`);
    if (profile.speed === 'fast')
      await this.verifyAgentSpeed(profile.adapter, profile.model?.trim() ?? '');
    this.profiles.set(profile.id, profile);
    this.persist();
    return profile;
  }

  /** Mirror of `SqliteDb::agent_permission_default`. */
  private permissionDefault(): AppPermissionDefault {
    return (
      readPermissionDefault(this.settings.get(PERMISSION_DEFAULT_SETTING) ?? null) ??
      'cliSettings'
    );
  }

  /** Mirror of `SqliteDb::agent_app_settings` abilities. */
  private abilities(): AppAbilities {
    return storedAbilities(this.settings.get(ABILITIES_SETTING) ?? null);
  }

  /** Mirror of `SqliteDb::list_effective_agent_profiles`. */
  private effectiveProfiles(): AgentProfile[] {
    const appDefault = this.permissionDefault();
    const abilities = this.abilities();
    return [...this.profiles.values()].map((p) =>
      resolveForRun(p, appDefault, abilities),
    );
  }

  /** An AI with the settings that a run would use. */
  private effective(id: string): AgentProfile | undefined {
    return this.effectiveProfiles().find((one) => one.id === id);
  }

  async deleteAgentProfile(id: string): Promise<boolean> {
    const removed = this.profiles.delete(id);
    for (const profile of this.profiles.values())
      if (profile.secondChoice === id) delete profile.secondChoice;
    // A memory that summarized with it goes back to shortening older runs.
    for (const memory of this.memories.values())
      if (memory.summarizerProfileId === id) delete memory.summarizerProfileId;
    this.persist();
    return removed;
  }

  async previewAgentCommand(
    profileId: string,
    promptTemplate: string,
  ): Promise<{
    executable: string;
    args: string[];
    preview: string;
    referencedVariables: string[];
  }> {
    const stored = this.profiles.get(profileId);
    if (stored === undefined)
      throw new Error(`The AI '${profileId}' is not there any more.`);
    const profile = resolveForRun(stored, this.permissionDefault(), this.abilities());
    const error = validateProfile(profile)[0];
    if (error) throw new Error(error);
    const speedError = speedIssue(profile);
    if (speedError !== null) throw new Error(speedError);
    const exe = effectiveExecutable(profile);
    // Like commands.rs: a prompt that is not written yet still previews the
    // command, with a placeholder in its place.
    const effectivePrompt = composeSkillPrompt(
      profile,
      promptTemplate.trim() === ''
        ? 'prompt preview (unresolved variables shown verbatim)'
        : promptTemplate,
    );
    if (profile.connection !== undefined) {
      const { connection, model = '' } = profile;
      return {
        executable: exe,
        args: [JSON.stringify({ connection, model, effort: profile.effort ?? null })],
        preview: connectionShown(connection, model.trim()),
        referencedVariables: referencedVariables(promptTemplate),
      };
    }
    if (
      !supportsProfileControls(profile.adapter) &&
      new TextEncoder().encode(effectivePrompt).length > 120 * 1024
    ) {
      throw new Error(
        `${ADAPTERS[profile.adapter].name} takes prompts as a command argument. Shorten the prompt, reduce the step's context character limit, or clear Include the run's memory on this step (or lower the memory's budget). The prompt must fit in 120 KiB.`,
      );
    }
    const codex = profileTool(profile, await this.detectTools())?.catalog?.codexOptions;
    // Mirrors agents.rs build_agent_command: Claude/Codex read the prompt from
    // stdin, structured unless the profile's own arguments pick a format.
    const structured =
      supportsProfileControls(profile.adapter) &&
      structuredOutputConflict(profile) === null;
    // Claude profiles with their own --input-format keep the argument prompt.
    const argumentPrompt = claudeInputFormatArg(profile) !== null;
    const args: string[] =
      profile.adapter === 'claude'
        ? [
            '-p',
            ...(argumentPrompt ? [effectivePrompt] : []),
            '--output-format',
            ...(structured ? ['stream-json', '--verbose'] : ['text']),
          ]
        : profile.adapter === 'codex'
          ? structured
            ? ['exec', '--json']
            : ['exec']
          : profile.adapter === 'muse'
            ? ['exec']
            : profile.adapter === 'opencode'
              ? ['run']
              : [];
    if ((profile.model ?? '').trim() !== '') {
      args.push('--model', (profile.model ?? '').trim());
    }
    args.push(
      ...effortArgs(profile, codex),
      ...speedArgs(profile, codex),
      ...permissionArgs(profile),
      ...browserArgs(profile),
    );
    if (profile.adapter === 'codex' && !structured) args.push('-');
    args.push(...profile.extraArgs);
    if (profile.adapter === 'codex' && structured) args.push('-');
    if (profile.adapter === 'custom') args.push(effectivePrompt);
    if (profile.adapter === 'muse' || profile.adapter === 'opencode')
      args.push('--', effectivePrompt);
    if (profile.adapter === 'gemini' || profile.adapter === 'antigravity') {
      const flag = profile.adapter === 'gemini' ? '--prompt' : '--print';
      args.push('--output-format', 'text', `${flag}=${effectivePrompt}`);
    }
    const stdinNote =
      !supportsProfileControls(profile.adapter) || argumentPrompt
        ? []
        : [`<prompt via stdin, ${String(Array.from(effectivePrompt).length)} chars>`];
    return {
      executable: exe,
      args,
      preview: [mockCommandPreview(exe, args), ...stdinNote].join(' '),
      referencedVariables: referencedVariables(promptTemplate),
    };
  }

  async checkAgentSetup(profileId: string): Promise<SetupCheckReport> {
    const profile = this.profiles.get(profileId);
    if (profile === undefined)
      throw new Error(`The AI '${profileId}' is not there any more.`);
    // The browser preview runs no CLI, so the check stops at the first item,
    // as the desktop app does for a missing executable.
    const exe = effectiveExecutable(profile);
    return {
      profileId: profile.id,
      profileName: profile.name,
      status: 'failed',
      items: [
        {
          id: 'installed',
          label: SETUP_CHECK_LABELS.installed,
          status: 'failed',
          detail: `'${exe}' was not found: the browser preview runs no CLI.`,
          hint: 'Run the desktop app to check this profile.',
        },
        ...(['answered', 'readFile', 'editFile'] as const).map((id) => ({
          id,
          label: SETUP_CHECK_LABELS[id],
          status: 'skipped' as const,
          detail: 'Needs the program first.',
        })),
      ],
      durationMs: 0,
    };
  }

  async detectAgentAbilities(adapter: 'claude' | 'codex'): Promise<HostAbilities> {
    // The browser preview runs no CLI: it shows demo data, marked as such.
    return mockHostAbilities(adapter);
  }

  async scanWorkSignals(options: ScanOptions): Promise<WorkSignals> {
    // The browser preview reads no files: demo counts, in the same shape and
    // with the same rule that nothing chosen reads nothing.
    return demoWorkSignals(options);
  }

  async findRepeatedWork(source: RepeatSource): Promise<RepeatedWork | null> {
    return demoRepeatedWork(source, Date.now());
  }

  async listKnownFolders(): Promise<string[]> {
    return [];
  }

  // Mirrors commands.rs custom_models_key/parse_custom_models: stored as a
  // setting, so the lists survive a reload.
  private customModelsKey(adapter: string): string {
    const name = adapter.trim().toLowerCase();
    if (!Object.hasOwn(ADAPTERS, name)) throw new Error('Unknown adapter.');
    return `models.custom.${name}`;
  }

  private cleanCustomModels(models: string[]): string[] {
    if (models.length > 50) throw new Error('At most 50 custom models per adapter.');
    const cleaned: string[] = [];
    for (const model of models) {
      const name = model.trim();
      if (name === '') continue;
      // Rust counts bytes.
      if (new TextEncoder().encode(name).length > 120)
        throw new Error('Model names must be at most 120 characters.');
      if (!cleaned.includes(name)) cleaned.push(name);
    }
    return cleaned;
  }

  async listCustomModels(adapter: string): Promise<string[]> {
    const stored = this.settings.get(this.customModelsKey(adapter));
    return stored === undefined
      ? []
      : this.cleanCustomModels(JSON.parse(stored) as string[]);
  }

  async saveCustomModels(adapter: string, models: string[]): Promise<string[]> {
    const key = this.customModelsKey(adapter);
    const cleaned = this.cleanCustomModels(models);
    this.settings.set(key, JSON.stringify(cleaned));
    this.persist();
    return cleaned;
  }

  async gitCurrentBranch(): Promise<string> {
    throw new Error('Branch detection needs the desktop app (browser mock).');
  }

  async gitBranches(): Promise<{ current: string; branches: string[] }> {
    throw new Error('Branch listing needs the desktop app (browser mock).');
  }

  async listMcpServers(): Promise<McpServerConfig[]> {
    return [...this.mcpServers.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  async saveMcpServer(
    server: McpServerConfig,
    expected?: McpServerConfig,
  ): Promise<McpServerConfig> {
    if (expected !== undefined && !sameContent(this.mcpServers.get(server.id), expected))
      throw new Error('Nothing was saved. Close this form to see how it is now.');
    // Like db.rs upsert_mcp_server.
    const errors = validateMcpServer(server);
    if (errors.length > 0) throw new Error(`Invalid MCP server: ${errors.join('; ')}`);
    this.mcpServers.set(server.id, server);
    this.persist();
    return server;
  }

  async deleteMcpServer(id: string): Promise<boolean> {
    const removed = this.mcpServers.delete(id);
    this.persist();
    return removed;
  }

  async mcpListTools(serverId: string): Promise<McpToolInfo[]> {
    const server = this.mcpServers.get(serverId);
    if (!server) throw new Error(`Unknown MCP server '${serverId}'.`);
    const preset = matchMcpPreset(server);
    const tools = preset?.tools.length
      ? preset.tools.map(({ name, args }) => ({
          name,
          description: `Mock tool (browser dev). ${args}`,
        }))
      : [{ name: 'example_tool', description: 'Mock tool (browser dev).' }];
    this.appTools.set(serverId, {
      setup: JSON.stringify([server.command, server.args]),
      tools: tools.map(({ name, description }) => ({ name, about: description })),
      checkedAt: new Date().toISOString(),
    });
    return tools;
  }

  /** Like db.rs: a list from another command or other arguments says nothing. */
  async rememberedMcpTools(): Promise<Record<string, RememberedTools>> {
    return Object.fromEntries(
      [...this.appTools].flatMap(([id, { setup, tools, checkedAt }]) => {
        const server = this.mcpServers.get(id);
        const now = server && JSON.stringify([server.command, server.args]);
        return setup === now ? [[id, { tools, checkedAt }]] : [];
      }),
    );
  }

  async mcpCheckServer(serverId: string): Promise<McpCheckReport> {
    const server = this.mcpServers.get(serverId);
    if (server === undefined) throw new Error(`Unknown MCP server '${serverId}'.`);
    // The browser preview starts no programs, so the check stops at the
    // first item, as the desktop app does for a program it cannot find.
    return {
      serverId,
      serverName: server.name,
      status: 'failed',
      items: [
        {
          id: 'found',
          label: MCP_CHECK_LABELS.found,
          status: 'failed',
          detail: `'${server.command}' was not found: the browser preview starts no programs.`,
          hint: 'Run the desktop app to check this server.',
        },
        ...(['started', 'listed', 'required'] as const).map((id) => ({
          id,
          label: MCP_CHECK_LABELS[id],
          status: 'skipped' as const,
          detail: 'Not checked: the program was not found.',
        })),
      ],
      tools: [],
      durationMs: 0,
    };
  }

  async cancelMcpCheck(): Promise<boolean> {
    return false;
  }

  async mcpEnvPresent(names: string[]): Promise<{ name: string; present: boolean }[]> {
    return names.map((name) => ({ name, present: false }));
  }

  async githubState(): Promise<GitHubState> {
    return { installed: false, authenticated: false };
  }

  private settings = new Map<string, string>();
  private privacy = new MockPrivacy(this.settings);

  private automationUnsupported(): never {
    throw new Error('Automation APIs need the desktop app (browser mock).');
  }

  async listSchedules(): Promise<Schedule[]> {
    return [...this.schedules.values()];
  }

  private scheduleInputs(schedule: Schedule, manual = false): Record<string, string> {
    const workflow = this.workflows.get(schedule.workflowId)?.definition;
    if (workflow === undefined)
      throw new Error(`Unknown workflow '${schedule.workflowId}'.`);
    const below = this.workflowsBelow(workflow);
    const profiles = this.effectiveProfiles();
    const error =
      scheduleTrustError(workflow, profiles, schedule.trusted, below) ??
      nestedTrustError(below, profiles, schedule.approvedRisks ?? []);
    if (error !== null) throw new Error(error);
    return resolveAutomationInputs(workflow, schedule, manual ? 'manual' : undefined);
  }

  async saveSchedule(input: Schedule, expected?: Schedule): Promise<Schedule> {
    const previous = this.schedules.get(input.id);
    if (expected !== undefined && !sameSettings(previous, expected))
      throw new Error('This automation was changed meanwhile. Try again.');
    const schedule = prepareScheduleSave(input, previous);
    // Only turning a schedule on is refused (scheduler::save_schedule).
    const turningOn = schedule.enabled && previous?.enabled !== true;
    const spent = turningOn ? oneTimeSpent(schedule) : null;
    if (spent !== null) throw new Error(spent);
    const errors = validateSchedule(schedule);
    if (errors.length > 0) throw new Error(`Invalid schedule: ${errors.join('; ')}`);
    if (schedule.enabled) this.scheduleInputs(schedule);
    this.schedules.set(schedule.id, schedule);
    this.persist();
    return { ...schedule };
  }

  async deleteSchedule(id: string): Promise<boolean> {
    const removed = this.schedules.delete(id);
    this.persist();
    return removed;
  }

  async fireScheduleNow(id: string): Promise<{ runId: string }> {
    const schedule = this.schedules.get(id);
    if (schedule === undefined) throw new Error(`Unknown schedule '${id}'.`);
    const inputs = this.scheduleInputs(schedule, true);
    const started = await this.runWorkflow(schedule.workflowId, inputs);
    const current = this.schedules.get(id);
    if (current !== undefined) {
      const updated = {
        ...current,
        lastRunAt: new Date().toISOString(),
        lastStatus: `manually started ${started.runId}`,
      };
      delete updated.deferredSlot;
      if (
        updated.kind.kind !== 'oneTime' &&
        updated.nextRunAt !== undefined &&
        Date.parse(updated.nextRunAt) <= Date.now()
      )
        delete updated.nextRunAt;
      this.schedules.set(id, updated);
      this.persist();
    }
    return started;
  }

  async schedulePreview(
    kind: ScheduleKind,
    timezone: string,
    count = 3,
  ): Promise<string[]> {
    // The probe the desktop command validates (`schedule_preview`).
    const errors = validateSchedule({
      id: 'preview',
      name: 'preview',
      workflowId: 'preview',
      kind,
      timezone,
      enabled: true,
      trusted: true,
      missedPolicy: 'skip',
    });
    if (errors.length > 0) throw new Error(errors.join('; '));
    return upcoming(kind, timezone, new Date(), count).map((slot) => slot.toISOString());
  }

  async listWatchers(): Promise<Watcher[]> {
    return [...this.watchers.values()].map((watcher) => ({ ...watcher }));
  }

  async saveWatcher(draft: Watcher, expected?: Watcher): Promise<Watcher> {
    const watcher = normalizeWatcher(draft);
    const errors = validateWatcher(watcher);
    if (errors.length > 0) throw new Error(`Invalid automation: ${errors.join('; ')}`);
    if (watcher.enabled && !this.workflows.has(watcher.workflowId))
      throw new Error(`Unknown workflow '${watcher.workflowId}'.`);
    if (watcher.enabled) {
      const scopeIssues = await this.watcherScopeIssues(watcher);
      if (scopeIssues.length > 0) throw new Error(scopeIssues.join('; '));
    }
    const previous = this.watchers.get(watcher.id);
    if (expected !== undefined && !sameSettings(previous, expected))
      throw new Error('This automation was changed meanwhile. Try again.');
    const saved = prepareWatcherSave(watcher, previous);
    this.watchers.set(watcher.id, saved);
    this.persist();
    if (saved.enabled && previous?.enabled !== true) this.writeSoon(saved);
    return { ...saved };
  }

  async watcherScopeIssues(watcher: Watcher): Promise<string[]> {
    const workflow = this.workflows.get(watcher.workflowId)?.definition;
    if (workflow === undefined) return [`Unknown workflow '${watcher.workflowId}'.`];
    try {
      const below = this.workflowsBelow(workflow);
      const added = nestedTrustError(
        below,
        this.effectiveProfiles(),
        watcher.approvedRisks ?? [],
      );
      if (added !== null) return [added];
      const scope = validateWatcherScope(
        workflow,
        watcher,
        [...this.profiles.values()],
        below,
      );
      if (scope.length === 0) resolveAutomationInputs(workflow, watcher);
      return scope;
    } catch (err: unknown) {
      return [errorMessage(err)];
    }
  }

  private checkMailKey(mailbox: Mailbox | undefined): void {
    const key = this.keys().find((one) => one.name === mailbox?.key);
    if (key === undefined)
      throw new Error(
        `The key '${mailbox?.key ?? ''}' is not saved on this computer. Add it in Settings under Keys.`,
      );
    const host = mailbox?.host ?? '';
    if (!keyMayGoTo(key.hosts, host))
      throw new Error(
        `The key '${key.name}' may not go to ${host}. Add this address to the key in Settings under Keys.`,
      );
  }

  /** The preview contacts nobody; the samples say so. */
  async tryWatcher(draft: Watcher): Promise<WatchLook> {
    const watcher = normalizeWatcher(draft);
    const { kind, words, mailbox } = watcher;
    if (kind === 'newMail') {
      const problem = mailboxProblems(mailbox ?? { host: '', user: '', key: '' })[0];
      if (problem !== undefined) throw new Error(problem);
      if (isOutlookMailbox(mailbox)) this.outlook.open(mailbox.account);
      else this.checkMailKey(mailbox);
    } else if (isWebKind(kind)) {
      const problem = watchedAddressProblem(watcher.address ?? '');
      if (problem !== null) throw new Error(problem);
    } else throw new Error('There is nothing to try for this kind.');
    const all =
      kind === 'newMail'
        ? mockMails(mailbox?.folder ?? '')
        : kind === 'newEntry'
          ? ['Sample entry three', 'Sample entry two', 'Sample entry one']
          : ['Sample page', 'This is sample text. The preview does not contact it.'];
    const items = all.filter((item) => mentions(item, words));
    const [one, many] =
      kind === 'newEntry' ? ['entry', 'entries'] : ['line of text', 'lines of text'];
    return {
      text:
        kind === 'newMail'
          ? words === undefined
            ? 'The preview does not sign in. These are samples.'
            : `The preview does not sign in. ${String(items.length)} of ${String(all.length)} sample mails fit your words.`
          : `Found ${String(all.length)} ${all.length === 1 ? one : many}${
              words === undefined ? '' : `, ${String(items.length)} with your words`
            }.`,
      items,
    };
  }

  async deleteWatcher(id: string): Promise<boolean> {
    const removed = this.watchers.delete(id);
    this.persist();
    return removed;
  }

  /** Public so that tests can say what comes. */
  readonly lookouts = new MockLookouts({
    watchers: this.watchers,
    workflows: this.workflows,
    run: (workflowId, inputs) => {
      void this.runWorkflow(workflowId, inputs);
    },
    changed: () => {
      this.persist();
    },
  });
  async lookForNew(kind: PlaceKind, place: string): Promise<Looked> {
    return structuredClone(this.lookouts.look(kind, place));
  }
  async listLookouts(): Promise<Lookout[]> {
    return structuredClone(this.lookouts.list());
  }
  async forgetLookout(kind: PlaceKind, place: string): Promise<void> {
    this.lookouts.forget(kind, place);
  }
  async repeatLookout(kind: PlaceKind, place: string): Promise<Repeat> {
    return this.lookouts.repeat(kind, place);
  }
  async missedByWatcher(id: string): Promise<Missed> {
    return structuredClone(this.lookouts.missed(id));
  }
  async resumeWatcher(id: string, tell: boolean, expected?: Watcher): Promise<Watcher> {
    if (expected !== undefined && !sameContent(this.watchers.get(id), expected))
      throw new Error('This automation was changed meanwhile. Try again.');
    return this.lookouts.resume(id, tell);
  }

  async workflowRisks(workflow: Workflow): Promise<RiskCategory[]> {
    return workflowRisks(
      workflow,
      this.effectiveProfiles(),
      this.workflowsBelow(workflow),
    );
  }

  /** The browser copy has no programs to ask. */
  async preflight(
    workflow: Workflow,
    by: Starter,
    _programs = false,
  ): Promise<PreflightReport> {
    void _programs;
    return this.lookAhead(workflow, by);
  }

  private readonly others = new MockOtherAis({
    settings: this.settings,
    workflows: () => [...this.workflows.values()],
    names: async () => ({
      profiles: this.effectiveProfiles(),
      servers: [...this.mcpServers.values()],
      channels: await this.listAlertChannels(),
      mailboxes: this.outlook.accounts(),
      permissionDefault: this.permissionDefault(),
      abilities: this.abilities(),
      lookup: this.savedWorkflow,
    }),
    privacy: () => this.privacy.forAll(),
    tell: (title, body) => {
      this.tellInbox(OTHER_AIS_KIND, title, body);
    },
    persist: () => {
      this.persist();
    },
  });
  async otherAis(): Promise<OtherAis> {
    return this.others.overview();
  }
  async switchOtherAi(workflowId: string, on: boolean): Promise<OtherAis> {
    return this.others.switch(workflowId, on);
  }
  async saveOtherAiLimit(perDay: number): Promise<OtherAis> {
    return this.others.setPerDay(perDay);
  }

  async privacySettings(): Promise<PrivacySettings> {
    return this.privacy.settingsNow();
  }
  async savePrivacyDefault(privacy: Privacy): Promise<void> {
    this.privacy.saveForAll(privacy);
    this.persist();
  }
  async ownHiddenWords(): Promise<string[]> {
    return this.privacy.words();
  }
  async saveOwnHiddenWords(words: string[]): Promise<string[]> {
    const saved = this.privacy.saveWords(words);
    this.persist();
    return saved;
  }
  async previewAiText(
    workflow: Workflow,
    nodeId: string,
    inputs: Record<string, string>,
  ): Promise<AiPreview> {
    return this.previewOf(workflow, nodeId, inputs).preview;
  }
  async previewHiddenValues(
    workflow: Workflow,
    nodeId: string,
    inputs: Record<string, string>,
  ): Promise<Hidden[]> {
    return this.previewOf(workflow, nodeId, inputs).hidden;
  }
  async sentToAi(runId: string, resultId: number): Promise<SentText[]> {
    return this.privacy.sentTo(runId, resultId);
  }
  async hiddenFromAi(runId: string, resultId: number): Promise<Hidden[]> {
    return this.privacy.hiddenFrom(runId, resultId);
  }

  private previewOf(
    workflow: Workflow,
    nodeId: string,
    inputs: Record<string, string>,
  ): ReturnType<MockPrivacy['preview']> {
    const run = this.runs.find(
      (one) =>
        one.workflowId === workflow.id &&
        one.execution?.trial === undefined &&
        one.execution?.options.dryRun !== true &&
        one.execution?.options.rehearsal !== true,
    );
    const rows = run === undefined ? [] : (this.results.get(run.id) ?? []);
    return this.privacy.preview(
      workflow,
      nodeId,
      inputs,
      this.effectiveProfiles(),
      run && { run, rows },
    );
  }

  /** What counts for a run: the stricter one of its own choice and of the
   * runs above it. */
  private privacyOfRun(run: StoredRun): Privacy {
    const workflow = this.runWorkflows.get(run.id);
    const own =
      workflow === undefined ? this.privacy.forAll() : this.privacy.of(workflow);
    const above = this.runs.find((one) => one.id === run.execution?.nested?.parentRunId);
    return above === undefined ? own : stricter(own, this.privacyOfRun(above));
  }

  /** The first step that the choice of its workflow refuses. */
  private privacyProblem(
    workflow: Workflow,
    privacy: Privacy,
    shown?: ReadonlyMap<string, unknown>,
  ): string | null {
    const found = conflictsIn(privacy, workflow, {
      profiles: this.effectiveProfiles(),
      servers: [...this.mcpServers.values()],
    }).filter(({ node }) => shown?.has(node.id) !== true);
    const [first] = found;
    return first === undefined
      ? null
      : `Step “${first.node.label ?? first.node.id}”: ${first.conflict.problem} ${first.conflict.fix}`;
  }

  private async lookAhead(workflow: Workflow, by: Starter): Promise<PreflightReport> {
    const profiles = this.effectiveProfiles();
    const { budget, spentUsd } = await this.budgetStatus();
    const passing = this.standing().filter((one) => one.ended === undefined);
    return mockPreflight(workflow, by, {
      lookup: this.savedWorkflow,
      profiles,
      keys: this.keys(),
      server: (id) => this.mcpServers.get(id),
      missing: (node) =>
        setupProblem(
          node,
          this.keys(),
          [],
          this.outlook.accounts(),
          this.websites.list(),
          this.apps.list(),
        ) ?? this.missingForAgent(node),
      missingFor: (profile) => this.missingFor(profile),
      noAnswer: this.noAnswer,
      checkers: (node) => this.missingCheckers(node),
      held: budget?.holdAutomations === true && spentUsd >= budget.monthlyUsd,
      hasMailbox: (workflowId) =>
        [...this.watchers.values()].some(
          (one) => one.workflowId === workflowId && one.mailbox !== undefined,
        ),
      passes: (workflowId, nodeId) =>
        passing.some((one) => one.workflowId === workflowId && one.nodeId === nodeId),
      privacy: this.privacy.of(workflow),
      forAll: this.privacy.forAll(),
      servers: [...this.mcpServers.values()],
      apps: this.apps.list(),
      neverRan: !this.runs.some((run) => run.workflowId === workflow.id),
      previewOf: (nodeId, inputs) =>
        this.privacy.preview(workflow, nodeId, inputs, profiles).preview,
    });
  }

  async preflightSaved(
    workflowId: string,
    automation?: { schedule: string } | { watcher: string },
  ): Promise<PreflightReport> {
    const workflow = this.workflows.get(workflowId)?.definition;
    if (workflow === undefined) throw new Error('This workflow is not there any more.');
    const gone = 'This automation is not there any more.';
    if (automation === undefined)
      return this.lookAhead(workflow, { kind: 'person', inputs: {} });
    if ('schedule' in automation) {
      const schedule = this.schedules.get(automation.schedule);
      if (schedule === undefined) throw new Error(gone);
      return this.lookAhead(workflow, { kind: 'schedule', schedule });
    }
    const watcher = this.watchers.get(automation.watcher);
    if (watcher === undefined) throw new Error(gone);
    return this.lookAhead(workflow, { kind: 'watcher', watcher });
  }

  /** The preview contacts nobody, and says so. */
  async preflightConnect(
    workflow: Workflow,
    by: Starter,
    seen: string[],
  ): Promise<Finding[]> {
    const { contacts } = await this.lookAhead(workflow, by);
    return contacts
      .filter((name) => seen.includes(name))
      .map((name) => ({
        code: 'site-unreachable',
        kind: 'website',
        severity: 'fine',
        problem: `The preview does not ask ${name}.`,
        place: 'step',
      }));
  }

  async startWarnings(): Promise<StartWarning[]> {
    return JSON.parse(this.settings.get(TOLD_SETTING) ?? '[]') as StartWarning[];
  }

  async getRunFindings(runId: string): Promise<GroupedFinding[]> {
    if ((await this.getRun(runId))?.execution?.options.dryRun) return [];
    const workflow = await this.getRunWorkflow(runId);
    if (workflow === null) throw new Error(`Unknown run '${runId}'.`);
    return runReviewFindings(
      workflow,
      await this.getRunResults(runId),
      (id) => this.profiles.get(id)?.name,
    );
  }

  /** Same as the core: newest first, `limit` clamped to 1–200. */
  async listNotifications(limit = 50, unreadOnly = false): Promise<Notification[]> {
    const capped = Math.min(200, Math.max(1, Math.trunc(limit)));
    const listed = this.notifications
      .filter((n) => !unreadOnly || !n.read)
      .sort((a, b) => b.id - a.id)
      .slice(0, capped)
      .map((n) => ({ ...n }));
    // Retention after the read, as in the core: only the newest 500 stay.
    if (this.notifications.length > 500) {
      this.notifications = [...this.notifications]
        .sort((a, b) => b.id - a.id)
        .slice(0, 500);
      this.persist();
    }
    return listed;
  }

  async markNotificationRead(id: number): Promise<void> {
    const entry = this.notifications.find((n) => n.id === id);
    if (entry === undefined || entry.read) return;
    entry.read = true;
    this.persist();
  }

  async markAllNotificationsRead(): Promise<void> {
    if (this.notifications.every((n) => n.read)) return;
    for (const entry of this.notifications) entry.read = true;
    this.persist();
  }

  async getNotificationPrefs(): Promise<NotificationPrefs> {
    return {
      ...(this.notificationPrefs ?? {
        onApproval: true,
        onFailure: true,
        onActionableFindings: true,
        onScheduledSuccess: false,
        onFeedbackNeedsAction: true,
      }),
    };
  }

  async setNotificationPrefs(prefs: NotificationPrefs): Promise<void> {
    this.notificationPrefs = { ...prefs };
    this.persist();
  }

  async getSetting(key: string): Promise<string | null> {
    this.validateSettingKey(key);
    return this.settings.get(key) ?? null;
  }

  private validateSettingKey(key: string): void {
    if (
      ![
        'background.mode',
        KEEP_AWAKE_SETTING,
        'notifications.os',
        LANGUAGE_SETTING,
        'ui.theme',
        'ui.sidebarCollapsed',
        IMPORTANT_CHANGES_SETTING,
        'updates.check',
        'updates.dismissedVersion',
        'onboarding.completed',
        'workflow.assistanceProfileId',
        PERMISSION_DEFAULT_SETTING,
        ABILITIES_SETTING,
        'usage.plans',
        BUDGET_SETTING,
        'usage.planShare',
        WORKSPACE_ROOT_SETTING,
        PERSONAL_SETTING,
        SHORTCUTS_SETTING,
        UNDO_SETTING,
        BY_HAND_SETTING,
        AGAIN_SETTING,
        WORK_VALUE_SETTING,
        WHATS_NEW_SETTING,
      ].includes(key)
    )
      throw new Error(`Setting '${key}' is not user-configurable.`);
  }

  async setSetting(key: string, value: string): Promise<void> {
    this.validateSettingKey(key);
    if (key === 'updates.check' && value !== '0' && value !== '1')
      throw new Error("Update checks are on ('1') or off ('0').");
    if (key === UNDO_SETTING && value !== '0' && value !== '1')
      throw new Error("Copies for undoing are on ('1') or off ('0').");
    if (key === LANGUAGE_SETTING && parseLanguageSetting(value) === null)
      throw new Error('Orchevia does not speak this language.');
    if (key === KEEP_AWAKE_SETTING && parseKeepAwake(value) !== value)
      throw new Error("Keep awake is 'never', 'runs' or 'always'.");
    if (key === 'updates.dismissedVersion' && parseVersion(value) === null)
      throw new Error(`'${value}' is not a release version.`);
    if (key === PERMISSION_DEFAULT_SETTING) parsePermissionDefault(value);
    if (key === ABILITIES_SETTING) parseAbilitiesSetting(value);
    const maxLen =
      key.startsWith('usage.') || key === ABILITIES_SETTING
        ? 8000
        : key === WORKSPACE_ROOT_SETTING
          ? MAX_WORKSPACE_ROOT_BYTES
          : key === PERSONAL_SETTING
            ? MAX_PERSONAL_BYTES
            : key === SHORTCUTS_SETTING
              ? MAX_SHORTCUTS_BYTES
              : key === BY_HAND_SETTING
                ? MAX_BY_HAND_BYTES
                : key === AGAIN_SETTING
                  ? MAX_AGAIN_BYTES
                  : key === WORK_VALUE_SETTING
                    ? MAX_WORK_VALUE_BYTES
                    : key === IMPORTANT_CHANGES_SETTING
                      ? MAX_IMPORTANT_CHANGES_BYTES
                      : 200;
    if (new TextEncoder().encode(value).length > maxLen)
      throw new Error('Setting value too long.');
    if (key === WORKSPACE_ROOT_SETTING) {
      const problem = validateWorkspaceRoot(value);
      if (problem !== null) throw new Error(problem);
    }
    if (key === PERSONAL_SETTING) validatePersonalSetting(value);
    if (key === SHORTCUTS_SETTING) parseShortcuts(value);
    if (key === BY_HAND_SETTING) readByHand(value);
    if (key === AGAIN_SETTING) readAgain(value);
    if (key === WORK_VALUE_SETTING) parseWorkValue(value);
    validateUsageSetting(key, value);
    if (key === UNDO_SETTING && value !== (this.settings.get(key) ?? '1')) {
      // Off deletes the copies, and runs without copies never get any.
      for (const run of this.runs) this.withoutCopies.add(run.id);
      this.undoneFiles.clear();
      this.persist();
    }
    this.settings.set(key, value);
    this.persist();
  }

  async desktopInfo(): Promise<DesktopInfo> {
    return {
      platform: 'browser',
      arch: 'unknown',
      installKind: 'unknown',
      inPlaceUpdates: false,
    };
  }

  // No browser pairs with the preview.
  async listBrowserActivity(
    _browser: string | null,
    _limit: number,
  ): Promise<BrowserActivity[]> {
    return [];
  }

  // The preview has no credential store and sends nothing.
  async listAlertChannels(): Promise<AlertChannel[]> {
    return [];
  }

  async saveAlertChannel(
    _channel: AlertChannel,
    _address: AlertAddress | null,
  ): Promise<AlertChannel> {
    throw new Error('Alerts are available in the desktop app.');
  }

  async deleteAlertChannel(_id: string): Promise<void> {
    throw new Error('Alerts are available in the desktop app.');
  }

  async testAlertChannel(_id: string): Promise<void> {
    throw new Error('Alerts are available in the desktop app.');
  }

  private keys(): KeyInfo[] {
    const stored: unknown = JSON.parse(this.settings.get(KEYS_SETTING) ?? '[]');
    return Array.isArray(stored) ? (stored as KeyInfo[]) : [];
  }

  async findServices(query: string): Promise<ServiceInfo[]> {
    return mockFindServices(query);
  }

  async openService(source: string, query: string): Promise<FoundActions> {
    return mockOpenService(source, query);
  }

  async serviceAction(
    source: string,
    id: string,
    asked: boolean,
  ): Promise<ActionForm | null> {
    return mockServiceAction(source, id, asked);
  }

  async findRegistryApps(query: string): Promise<RegistryApp[]> {
    return mockRegistryApps(query);
  }

  /** Mirrors what Rust `direct::open` refuses. Returns the site it leads to. */
  private openAi(connection: AiConnection): string {
    const found = connectionAddress(connection);
    if ('problem' in found) throw new Error(found.problem);
    const missing = this.missingKey(connection);
    if (missing !== null) throw new Error(missing);
    const key = this.keys().find((one) => one.name === connection.key?.trim());
    const host = connectionHost(connection) ?? '';
    if (key !== undefined && !keyMayGoTo(key.hosts, host))
      throw new Error(
        `The key '${key.name}' may not go to ${host}. Add this address to the key in Settings under Keys if you trust it.`,
      );
    return host;
  }

  /** The preview asks nobody: it shows what a card can hold. */
  async lookUpAgent(connection: AiConnection): Promise<AgentCard> {
    const sendsTo = this.openAi(connection);
    if (aiService(connection.service)?.agent !== 'a2a')
      throw new Error('Only an agent that speaks A2A says what it is.');
    return {
      name: 'Example agent',
      about: 'In the browser preview nobody is asked. In the app you see its own card.',
      provider: '',
      skills: ['Find a trip', 'Compare prices'],
      signIn: 'none',
      sendsTo,
    };
  }

  async listAiModels(connection: AiConnection): Promise<AiModel[]> {
    this.openAi(connection);
    const service = aiService(connection.service);
    if (service?.agent === 'mistral')
      return [
        { id: 'ag_example_1', name: 'Travel planner' },
        { id: 'ag_example_2', name: 'Contract reader' },
      ];
    if (service?.agent !== undefined)
      throw new Error('This agent has no list to choose from.');
    const ids = service?.suggested ?? ['example-large', 'example-small'];
    return ids.map((id) => ({ id, name: id }));
  }

  /** The preview looks for nothing on this computer. */
  async findLocalAi(): Promise<LocalAi[]> {
    return [];
  }

  /** A copy for a run (Rust `Db::as_kept`): a step whose agent of another system
   * can change things there says so. */
  private asKept(workflow: Workflow): Workflow {
    const kept = structuredClone(workflow);
    for (const node of kept.nodes)
      if (
        node.type === 'agent' &&
        mayAct(this.profiles.get(node.config.agentProfileId ?? '')?.connection)
      )
        node.config.publishes = true;
    return kept;
  }

  /** Mirrors Rust `direct::missing` for the agent of a step. */
  private missingForAgent(node: WorkflowNode): string | null {
    const profile = this.profiles.get(node.config.agentProfileId ?? '');
    return node.type !== 'agent' || profile === undefined
      ? null
      : this.missingFor(profile);
  }

  private missingFor(profile: AgentProfile): string | null {
    const { connection } = profile;
    if (connection === undefined) return null;
    const app = (connection.apps ?? []).some(
      (id) => this.mcpServers.get(id)?.enabled !== true,
    );
    const problem =
      this.missingKey(connection) ??
      (app
        ? 'This agent uses an app that was removed or turned off. Choose its apps again in Settings under Your AIs.'
        : null);
    return problem === null ? null : `The AI '${profile.name}': ${problem}`;
  }

  /** Why nobody would get an answer of this AI. A browser only knows the keys. */
  private noAnswer = ({ connection }: AgentProfile): Why | null =>
    connection !== undefined && this.missingKey(connection) !== null ? 'noKey' : null;

  /** Who does this step because its AI is not ready (Rust `no_answer::replaced`). */
  private replaced(
    node: WorkflowNode,
    privacy: Privacy,
  ): { why: Why; first: AgentProfile; by: AgentProfile } | null {
    const all = this.effectiveProfiles();
    const first = all.find((one) => one.id === node.config.agentProfileId);
    const why = first === undefined ? null : this.noAnswer(first);
    if (node.type !== 'agent' || first === undefined || why === null) return null;
    const second = secondForStep(node, first, all, privacy, (one) =>
      this.missingFor(one),
    );
    return second.is === 'ready' ? { why, first, by: second.by } : null;
  }

  /** Mirrors Rust `second_opinion::missing`, as far as a browser can see it. */
  private missingCheckers(
    node: WorkflowNode,
  ): { code: MissingChecker; message: string; id: string }[] {
    return (opinionOn(node)?.by ?? []).flatMap((id) => {
      const profile = this.profiles.get(id);
      if (profile === undefined)
        return {
          id,
          code: 'ai-missing' as const,
          message: `The AI that checks the answer ('${id}') is not there any more. Choose another one.`,
        };
      if (!canCheckAnswers(profile))
        return {
          id,
          code: 'ai-not-suitable' as const,
          message: `The AI '${profile.name}': ${NEEDS_A_CHECKER}`,
        };
      const message = this.missingForAgent({
        ...node,
        config: { agentProfileId: id },
      });
      return message === null
        ? []
        : { id, code: 'ai-service-not-ready' as const, message };
    });
  }

  /** Mirrors the key part of Rust `Connection::missing`. */
  private missingKey(connection: AiConnection): string | null {
    const name = (connection.key ?? '').trim();
    return name === '' || this.keys().some((key) => key.name === name)
      ? null
      : `The key '${name}' is not saved on this computer. Add it in Settings under Keys.`;
  }

  async listKeys(): Promise<KeyInfo[]> {
    return this.keys();
  }

  private readonly websites = new MockWebsites(
    () => {
      const stored: unknown = JSON.parse(this.settings.get(WEBSITES_SETTING) ?? '[]');
      return Array.isArray(stored) ? (stored as StoredWebsite[]) : [];
    },
    (all) => {
      this.settings.set(WEBSITES_SETTING, JSON.stringify(all));
      this.persist();
    },
  );
  /** The person pressed Stop while a website is read. */
  private stopWebsite: (() => void) | null = null;

  async listWebsiteExports(): Promise<WebsiteExportInfo[]> {
    return this.websites.list();
  }
  async renameWebsiteExport(id: string, name: string): Promise<void> {
    this.websites.rename(id, name);
  }
  async deleteWebsiteExport(id: string): Promise<void> {
    this.websites.delete(id);
  }
  async runWebsiteExport(id: string): Promise<ReadOutcome> {
    const stopped = await new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => resolve(false), 350);
      this.stopWebsite = () => {
        clearTimeout(timer);
        resolve(true);
      };
    });
    this.stopWebsite = null;
    return stopped
      ? { stopped: { why: 'failed', message: 'You stopped it.' } }
      : this.websites.read(id);
  }
  async cancelWebsiteExport(): Promise<void> {
    this.stopWebsite?.();
  }
  async saveWebsiteTable(
    name: string,
    _columns: string[],
    _rows: string[][],
  ): Promise<string | null> {
    return `/home/me/${name}.csv`;
  }
  async startWebsiteShowing(
    address: string | null,
    id: string | null,
    signIn: boolean,
  ): Promise<WebsiteShowing> {
    return this.websites.start(address, id, signIn);
  }
  async websiteShowing(): Promise<ShowingNow | null> {
    return this.websites.now();
  }
  async websiteShowingAction(action: ShowingAction): Promise<void> {
    this.websites.act(action);
  }
  async saveWebsiteExport(draft: WebsiteDraft): Promise<WebsiteExportInfo> {
    return this.websites.save(draft);
  }
  async stopWebsiteShowing(): Promise<void> {
    this.websites.stop();
  }

  // The preview keeps the name and the addresses. The value is dropped here.
  async saveKey(name: string, value: string | null, hosts: string[]): Promise<KeyInfo> {
    return this.keepKey(name, value, hosts);
  }

  private keepKey(name: string, value: string | null, hosts: string[]): KeyInfo {
    const problem = keyNameProblem(name.trim());
    if (problem !== null) throw new Error(problem);
    const clean = [...new Set(hosts.filter((host) => host.trim() !== ''))].map((host) => {
      const found = cleanHost(host);
      if (found === null)
        throw new Error(
          `'${host.trim()}' is not an address. Write a host such as api.example.com.`,
        );
      return found;
    });
    if (clean.length > MAX_KEY_HOSTS)
      throw new Error(`A key can go to up to ${String(MAX_KEY_HOSTS)} addresses.`);
    const keys = this.keys();
    const old = keys.find((key) => key.name === name.trim());
    const given = (value ?? '').trim();
    if (given === '' && old === undefined) throw new Error('Paste the key.');
    if (/[\0\r\n]/.test(given)) throw new Error('A key is one line of text.');
    if (old === undefined && keys.length >= MAX_KEYS)
      throw new Error(`Up to ${String(MAX_KEYS)} keys can be saved.`);
    const key: KeyInfo = {
      name: name.trim(),
      hosts: [...new Set(clean)],
      ending: given === '' ? (old?.ending ?? '') : keyEnding(given),
      updatedAt: new Date().toISOString(),
    };
    const next = [...keys.filter((other) => other.name !== key.name), key].sort((a, b) =>
      a.name.toLowerCase() < b.name.toLowerCase() ? -1 : 1,
    );
    this.settings.set(KEYS_SETTING, JSON.stringify(next));
    this.persist();
    return key;
  }

  async allowKeyHost(name: string, host: string): Promise<KeyInfo> {
    const key = this.keys().find((known) => known.name === name);
    return this.saveKey(name, null, [...(key?.hosts ?? []), host]);
  }

  async deleteKey(name: string): Promise<void> {
    this.dropKey(name);
  }

  private dropKey(name: string): void {
    const left = this.keys().filter((key) => key.name !== name);
    this.settings.set(KEYS_SETTING, JSON.stringify(left));
    this.persist();
  }

  /** Made-up mailboxes: the preview never contacts Microsoft. */
  private readonly trials = new MockTrials({
    run: (id) => this.runs.find((run) => run.id === id),
    workflow: (runId) => this.runWorkflows.get(runId),
    rows: (runId) => this.results.get(runId) ?? [],
    below: (run) => this.nestedDefinitions.get(this.firstRun(run).id) ?? [],
    profile: (id) => this.effective(id),
    vars: (workflow, run, rows) => mockVariables(workflow, run, rows, run.inputs ?? {}),
    reason: (workflow, run, node, rows) => this.shownIn(workflow, run, node, rows),
    shown: (workflow, run, node, rows, why, past) => {
      const { answer, about } = this.shownStep(workflow, run, node, rows, why, past);
      return { answer, about: { ...about } };
    },
    unknownTable: (workflow, run, node, rows) => {
      const vars = mockVariables(workflow, run, rows, run.inputs ?? {});
      const place = this.mockFilePlace(workflow, run, node, vars);
      if (this.isTableShared(workflow, run, place, rows)) return 'shared';
      const since = this.tableSince(run, place);
      const work = node.config.file?.records ?? { fields: [] };
      const isKnown =
        since !== null && (!since || this.records.knows(place, work, since));
      return isKnown ? null : 'changed';
    },
    isAfterOthers: (workflow, run, node, rows, answers, found) => {
      const about = found.result.structured?.recordsKept;
      // A step that failed then may find its table right now.
      const failed = found.result.status === 'failed' && keepsRecords(node);
      if (!isRecord(about) && !failed) return false;
      const kept = isRecord(about) ? about : {};
      const vars = mockVariables(workflow, run, rows, run.inputs ?? {});
      const here = this.knownFilePlace(workflow, run, node, vars) ?? '';
      const places = [here, ...(typeof kept.place === 'string' ? [kept.place] : [])];
      // A list of workflows can fail after the first of them wrote there.
      const has = (id: string, status: string, told: Record<string, unknown>): boolean =>
        (status === 'succeeded' || isRecord(told.nested)) &&
        this.hasWritten(workflow, run, rows, places, id, told);
      // The questions of a file belong to another computer.
      const portable = run.execution?.trial?.portable === true;
      const name = (id: string, asked: unknown): string => {
        if (portable) return id;
        return typeof asked === 'string' ? asked : '';
      };
      const now = rows
        .filter((row) => has(row.nodeId, row.status, resultMetadata(row)))
        .map((row) => name(row.nodeId, resultMetadata(row).asked));
      const before = answers
        .slice(0, answers.indexOf(found))
        .filter((one) => {
          const { status } = one.result;
          const told = one.result.structured ?? {};
          const nothing = isRecord(told.recordsKept) && told.recordsKept.added === 0;
          const isNow =
            status === 'succeeded' &&
            !nothing &&
            now.includes(name(one.nodeId, one.asked));
          return has(one.nodeId, status, told) || isNow;
        })
        .map((one) => name(one.nodeId, one.asked));
      return JSON.stringify(before) !== JSON.stringify(now);
    },
    approved: (runId, nodeId) => {
      const rows = this.results.get(runId) ?? [];
      const exact = [...rows].reverse().map((row) => exactIn(row));
      const actions = exact.flatMap((one) => one?.actions ?? []);
      const action = actions.find((one) => one.nodeId === nodeId);
      return action?.edited === true ? { content: action.content } : null;
    },
    start: (workflow, inputs, trial, memory) =>
      this.startRun(
        { definition: workflow },
        inputs,
        { rehearsal: true },
        undefined,
        undefined,
        { trial, memory },
      ),
    remove: (runId) => {
      const run = this.runs.find((one) => one.id === runId);
      if (run !== undefined) this.removeRuns([run]);
    },
    corrections: (runId) =>
      new Set(
        (this.feedback.get(runId) ?? []).flatMap((item) => item.correctionResultIds),
      ),
    persist: () => {
      this.persist();
    },
  });

  private readonly routines = new MockRoutines({
    workflow: (id) => this.workflows.get(id)?.definition,
    servers: () => this.listMcpServers(),
    channels: () => this.listAlertChannels(),
    keys: () => this.keys().map(({ name }) => name),
    roleOf: (id) => this.profiles.get(id)?.role,
    save: (workflow) => this.saveWorkflow(workflow),
    examples: () => this.trials.examples,
    keep: (example) => this.trials.save(example),
    free: (workflow, example, portable) => this.trials.free(workflow, example, portable),
    persist: () => {
      this.persist();
    },
  });

  private readonly assistants = new MockAssistants({
    workflow: (id) => this.workflows.get(id),
    save: (workflow) => this.saveWorkflow(workflow),
    remove: (id) => this.deleteWorkflow(id),
    mayRemove: (id) => this.mayDeleteWorkflow(id),
    template: (id) => this.findTemplate(id, true),
    instantiate: (template, roles) => instantiateTemplateLocal(template, roles).workflow,
    addSamples: (workflowId, templateId) =>
      this.routines.addSamples(workflowId, templateId),
    examples: (id) => this.trials.examples.filter((one) => one.workflowId === id),
    saveExample: (example) => this.trials.save(example),
    hasProfile: (id) => this.effectiveProfiles().some((one) => one.id === id),
    runs: (id) =>
      this.runs
        .filter((run) => run.workflowId === id && run.execution?.trial === undefined)
        .sort((a, b) => b.startedAt.localeCompare(a.startedAt)),
    schedules: () => [...this.schedules.values()],
    watchers: () => [...this.watchers.values()],
    saveSchedule: (schedule) => this.saveSchedule(schedule),
    saveWatcher: (watcher) => this.saveWatcher(watcher),
    alongside: () => this.alongside.list(),
    stopAlongside: (id) => this.alongside.stop(id),
    unclear: (id) => this.records.unclearOf(id),
    start: (workflow, inputs) =>
      this.startRun({ definition: workflow }, inputs, {}, undefined, {
        name: workflow.name,
        path: '',
      }),
    persist: () => {
      this.persist();
    },
  });

  async listAssistants(): Promise<Assistants> {
    return this.assistants.list();
  }
  async setUpAssistant(plan: AssistantSetUp): Promise<AssistantView> {
    return this.assistants.setUp(plan);
  }
  async saveBusinessKnowledge(
    business: Business,
    id: string | null,
    extra: string,
  ): Promise<Assistants> {
    return this.assistants.saveKnowledge(business, id, extra);
  }
  async lookAtTable(path: string): Promise<SeenColumn[]> {
    return this.assistants.look(path);
  }
  async chooseAssistantTable(chosen: ChosenTable): Promise<Assistants> {
    return this.assistants.chooseTable(chosen);
  }
  async pauseAssistant(id: string, paused: boolean): Promise<AssistantChanged> {
    return this.assistants.pause(id, paused);
  }
  async removeAssistant(id: string, keepWorkflows: boolean): Promise<Assistants> {
    return this.assistants.remove(id, keepWorkflows);
  }
  async giveAssistantTask(
    id: string,
    task: string,
    files: string[],
  ): Promise<{ runId: string }> {
    return this.assistants.task(id, task, files);
  }

  /** Nothing of this copy reads a folder or a mailbox. */
  readonly alongside = new MockAlongside({
    workflow: (id) => this.workflows.get(id),
    below: (workflow) => this.workflowsBelow(workflow),
    profiles: () => this.effectiveProfiles(),
    watchers: () => [...this.watchers.values()],
    schedules: () => [...this.schedules.values()],
    mailboxName: (id) => this.outlook.accounts().find((one) => one.id === id)?.address,
    rights: (workflows) => this.rightsOf(workflows),
    privacy: (workflow) => this.privacy.of(workflow),
    startProblem: (workflow, inputs) => {
      try {
        this.checkStart(workflow, inputs, { rehearsal: true }, false);
        return null;
      } catch (error) {
        return errorMessage(error);
      }
    },
    start: (workflow, inputs, mark) =>
      this.startRun(
        { definition: workflow },
        inputs,
        { rehearsal: true },
        undefined,
        undefined,
        undefined,
        mark,
      ),
    run: (id) => this.runs.find((run) => run.id === id),
    rows: (runId) => this.results.get(runId) ?? [],
    runsOf: (run, nodeId) =>
      this.runs.filter(({ execution }) => {
        const origin = execution?.nested;
        return origin?.parentRunId === run.id && origin.nodeId === nodeId;
      }),
    look: (run) => this.trials.look(run),
    place: (run, node, text) => this.placeOf(run, node, text),
    remove: (runId) => {
      const run = this.runs.find((one) => one.id === runId);
      if (run !== undefined) this.removeRuns([run]);
    },
    example: (id) => this.trials.examples.find((one) => one.id === id),
    saveExample: (example) => this.trials.save(example),
    tell: (title, body) => {
      this.tellInbox('alongside', title, body);
    },
    turnOn: (watcher) => this.saveWatcher(watcher),
    persist: () => {
      this.persist();
    },
  });

  async makeRoutine(workflowId: string, wish: RoutineWish): Promise<MadeRoutine> {
    return this.routines.make(workflowId, wish);
  }
  async openRoutine(file: string): Promise<OpenedRoutine> {
    return this.routines.open(file);
  }
  async tryRoutine(file: string): Promise<RoutineProof> {
    return this.routines.try(file);
  }
  async addRoutine(file: string): Promise<StoredWorkflow> {
    return this.routines.add(file);
  }
  async tryTemplateSample(templateId: string): Promise<TriedSample> {
    return this.routines.trySample(templateId);
  }
  async addTemplateSamples(workflowId: string, templateId: string): Promise<number> {
    return this.routines.addSamples(workflowId, templateId);
  }
  async routineFile(workflowId: string): Promise<string | null> {
    return this.routines.files.get(workflowId) ?? null;
  }
  async exampleWords(id: string): Promise<MadeUpWord[]> {
    return this.routines.words(id);
  }
  async makeUpExample(id: string, name: string, words: MadeUpWord[]): Promise<Example> {
    return this.routines.makeUp(id, name, words);
  }

  /** Where a File step would write, and the rows that it would add. */
  private placeOf(run: StoredRun, node: WorkflowNode, text: string): Place {
    const workflow = this.runWorkflows.get(run.id);
    const work = node.config.file;
    if (workflow === undefined || work === undefined) return { path: '' };
    const rows = this.results.get(run.id) ?? [];
    const at = rows.map((row) => row.nodeId).lastIndexOf(node.id);
    const before = at < 0 ? rows : rows.slice(0, at);
    const vars = mockVariables(workflow, run, before, run.inputs ?? {});
    const path = this.mockFilePlace(workflow, run, node, vars);
    if (work.action !== 'record' || work.records === undefined) return { path };
    return { path, rows: this.records.rowsFor(path, work.records, text) };
  }

  async alongsideTerms(plan: AlongsidePlan): Promise<AlongsideTerms> {
    return this.alongside.terms(plan);
  }
  async startAlongside(
    plan: AlongsidePlan,
    fingerprint: string,
    keep: boolean,
  ): Promise<Glance> {
    return this.alongside.begin(plan, fingerprint, keep);
  }
  async listAlongside(): Promise<Glance[]> {
    return this.alongside.list();
  }
  async getAlongside(id: string): Promise<AlongsideView | null> {
    return this.alongside.get(id);
  }
  async answerAlongside(id: string, itemId: string, say: Say): Promise<ItemView> {
    return this.alongside.answer(id, itemId, say);
  }
  async keepAlongsideExample(id: string, itemId: string): Promise<Example> {
    return this.alongside.keep(id, itemId);
  }
  async pasteAlongside(id: string, text: string): Promise<Glance> {
    return this.alongside.paste(id, text);
  }
  async stopAlongside(id: string): Promise<Glance> {
    return this.alongside.stop(id);
  }
  async discardAlongside(id: string): Promise<boolean> {
    return this.alongside.discard(id);
  }
  async handOverAlongside(id: string, watcherId: string, work: boolean): Promise<Glance> {
    return this.alongside.handOver(id, watcherId, work);
  }

  async importReport(workflowId: string): Promise<ImportReport | null> {
    return structuredClone(this.imports.get(workflowId) ?? null);
  }
  async saveImportReport(workflowId: string, report: ImportReport): Promise<void> {
    if (!fitsReport(report))
      throw new Error('The report of this import is too long to keep.');
    if (!this.workflows.has(workflowId)) throw new Error('This workflow was deleted.');
    this.imports.set(workflowId, structuredClone(report));
    this.persist();
  }
  async aiMarks(): Promise<Record<string, string>> {
    return Object.fromEntries(
      this.effectiveProfiles().map((one) => [one.id, aiMark(one).askedAi]),
    );
  }

  async listExamples(workflowId: string): Promise<Example[]> {
    return this.trials.list(workflowId);
  }
  async keepExample(runId: string): Promise<Example> {
    return this.trials.keep(runId);
  }
  async saveExample(example: Example): Promise<Example> {
    return this.trials.save(example);
  }
  async deleteExample(id: string): Promise<boolean> {
    return this.trials.remove(id);
  }
  async startTrial(
    workflow: Workflow,
    before: Workflow | null,
    examples: string[],
    allowed: Allowed,
    contender?: Contender,
  ): Promise<Trial> {
    return this.trials.start(workflow, before, examples, allowed, contender);
  }
  async allowTrial(trialId: string, allowed: Allowed): Promise<Trial> {
    return this.trials.allow(trialId, allowed);
  }
  async stopTrial(trialId: string): Promise<Trial | null> {
    return this.trials.stop(trialId);
  }
  async getTrial(trialId: string): Promise<Trial | null> {
    return this.trials.get(trialId);
  }
  async listTrials(workflowId: string): Promise<Trial[]> {
    return this.trials.of(workflowId);
  }
  async judgeCase(
    trialId: string,
    exampleId: string,
    judged: Judged | null,
  ): Promise<Trial> {
    return this.trials.judge(trialId, exampleId, judged);
  }
  async acceptCase(trialId: string, exampleId: string): Promise<Example> {
    return this.trials.accept(trialId, exampleId);
  }

  /** Public so that tests can say who writes. */
  readonly chats: MockChats = new MockChats({
    get: (key) => this.settings.get(key),
    set: (key, value) => {
      this.settings.set(key, value);
      this.persist();
    },
    connections: () => this.apps.list(),
    runOf: (chat) => {
      const run = this.runs.find(
        (one) =>
          one.inputs?.chatId === chat &&
          ['pending', 'running', 'paused'].includes(one.status),
      );
      return run === undefined
        ? undefined
        : { id: run.id, waits: run.status === 'paused' };
    },
    tell: (title, body, runId) => {
      this.tellInbox('chat', title, body, runId);
    },
  });

  private readonly apps = new MockBusiness(
    {
      get: (key) => this.settings.get(key),
      set: (key, value) => {
        this.settings.set(key, value);
        this.persist();
      },
      saveKey: (name, value, hosts) => void this.keepKey(name, value, hosts),
      removeKey: (name) => this.dropKey(name),
    },
    () => this.outlook.accounts(),
    undefined,
    this.chats,
  );

  async listAppConnections(): Promise<AppConnection[]> {
    return this.apps.list();
  }

  async saveAppConnection(connection: NewAppConnection): Promise<SavedAppConnection> {
    return this.apps.save(connection);
  }

  async checkAppConnection(app: string, name: string): Promise<SavedAppConnection> {
    return this.apps.check(app, name);
  }

  async chooseAppCompany(
    app: string,
    name: string,
    company: string,
  ): Promise<AppConnection> {
    return this.apps.choose(app, name, company);
  }

  async removeAppConnection(app: string, name: string): Promise<void> {
    this.apps.remove(app, name);
  }

  async beginAppSignIn(connection: NewAppConnection): Promise<string> {
    return this.apps.begin(connection);
  }

  finishAppSignIn(): Promise<SavedAppConnection | null> {
    return this.apps.finish();
  }

  async cancelAppSignIn(): Promise<void> {
    this.apps.cancel();
  }

  async tryAppAction(
    action: AppAction,
    vars: Record<string, string>,
  ): Promise<TriedAppAction> {
    return this.apps.try(action, vars);
  }

  /** Somebody writes to the business in the preview, and what waits for it
   * starts, as the scheduler does it. */
  messageArrives(letter: Arriving): string {
    const chat = this.chats.arrive(letter);
    this.lookAtMessages();
    return chat;
  }

  /** How long a made-up customer takes to write. Null: nobody writes. */
  writesAfter: number | null = 2_500;

  /** In the preview somebody writes soon after a start with messages is on, so
   * that a person sees what happens. */
  private writeSoon({ kind, chat }: Watcher): void {
    if (kind !== 'newMessage' || chat === undefined || this.writesAfter === null) return;
    setTimeout(() => {
      this.messageArrives({
        app: chat.app,
        account: chat.account,
        name: 'Cleo Sample',
        text: 'Hello! Do you deliver on Saturday, and what does it cost?',
        ...(chat.channelName !== undefined && { title: chat.channelName }),
        mentioned: true,
      });
    }, this.writesAfter);
  }

  private lookAtMessages(): void {
    for (const watcher of this.watchers.values()) {
      if (!watcher.enabled || watcher.kind !== 'newMessage' || !watcher.chat) continue;
      const workflow = this.workflows.get(watcher.workflowId);
      if (workflow === undefined) continue;
      for (const { inputs, took } of this.chats.waiting(
        watcher.chat,
        watcher.words,
        watcher.id,
      )) {
        took(
          this.startRun(
            workflow,
            resolveAutomationInputs(workflow.definition, watcher, inputs),
            {},
          ),
        );
        watcher.lastResult = '1 new message';
      }
      watcher.lastCheckedAt = new Date().toISOString();
    }
    this.persist();
  }

  async listChats(most = CHATS_AT_ONCE, find = ''): Promise<Chat[]> {
    return this.chats.list(find).slice(0, most);
  }

  async openChat(id: string, most: number): Promise<OpenedChat | null> {
    return this.chats.open(id, most);
  }

  async chatSeen(id: string, newest?: number): Promise<void> {
    this.chats.seen(id, newest);
  }

  async answerChat(id: string, text: string, file: string | null): Promise<void> {
    this.chats.answer(id, text, file);
  }

  async setChatState(id: string, answers: ChatState): Promise<boolean> {
    return this.chats.setState(id, answers);
  }

  async deleteChat(id: string): Promise<boolean> {
    return this.chats.delete(id);
  }

  async openChatFile(): Promise<void> {
    throw new Error('The preview cannot open files.');
  }

  async chatLines(): Promise<ChatLine[]> {
    return this.chats.lines();
  }

  async chatRooms(app: string, account: string): Promise<ChatRoom[]> {
    return this.chats.rooms(app, account);
  }

  async messageReceiver(): Promise<ReceiverInfo | null> {
    return this.chats.receiver();
  }

  async setUpMessageReceiver(token: string): Promise<ReceiverInfo> {
    return this.chats.setUp(token);
  }

  async checkMessageReceiver(): Promise<number> {
    return this.chats.checkReceiver();
  }

  async removeMessageReceiver(): Promise<void> {
    this.chats.removeReceiver();
  }

  private readonly outlook = new MockOutlook({
    get: (key) => this.settings.get(key),
    set: (key, value) => {
      this.settings.set(key, value);
      this.persist();
    },
  });

  async outlookSetup(): Promise<OutlookSetup> {
    return this.outlook.setup();
  }

  async saveOutlookApp(own: OutlookApp): Promise<OutlookSetup> {
    return this.outlook.saveApp(own);
  }

  async listOutlookAccounts(): Promise<OutlookAccount[]> {
    return this.outlook.accounts();
  }

  async beginOutlookSignIn(account?: string, more?: string[]): Promise<string> {
    return this.outlook.begin(account, more);
  }

  finishOutlookSignIn(): Promise<OutlookAccount | null> {
    return this.outlook.finish();
  }

  async cancelOutlookSignIn(): Promise<void> {
    this.outlook.cancel();
  }

  async checkOutlookAccount(id: string): Promise<OutlookAccount> {
    return this.outlook.open(id);
  }

  async disconnectOutlookAccount(id: string): Promise<void> {
    this.outlook.disconnect(id);
  }

  async listOutlookFolders(id: string): Promise<OutlookFolder[]> {
    return this.outlook.folders(id);
  }

  async lookAtReplyDraft(runId: string, resultId: number): Promise<DraftNow> {
    const row = this.results.get(runId)?.find((one) => one.id === resultId);
    const draft = draftOf(row?.structuredJson);
    if (row === undefined || draft === null) throw new Error('This step wrote no draft.');
    return this.outlook.look(draft, row.stdout);
  }

  async tryWebRequest(
    request: WebRequest,
    vars: Record<string, string>,
  ): Promise<WebAnswer> {
    const no = noTry(request);
    if (no !== null) throw new Error(no);
    return mockWebAnswer(request, vars);
  }

  async tryInvoice(): Promise<TriedInvoice> {
    return mockTryInvoice();
  }

  async tryNewInvoice(text: string, invoice: InvoiceWork): Promise<TriedNew> {
    return mockTryNew(invoice, text);
  }

  async seenItems(workflowId: string, nodeId: string): Promise<number> {
    return this.seenBefore(workflowId, nodeId, '').size;
  }

  async forgetItems(workflowId: string, nodeId: string): Promise<number> {
    const key = `${workflowId}/${nodeId}`;
    const count = this.seen.get(key)?.length ?? 0;
    this.seen.delete(key);
    this.persist();
    return count;
  }

  /** What finished or running runs let through. Mirrors Rust `seen_items`. */
  private seenBefore(workflowId: string, nodeId: string, runId: string): Set<string> {
    const lost = new Set(
      this.runs
        .filter((run) => run.status === 'failed' || run.status === 'cancelled')
        .map((run) => run.id),
    );
    return new Set(
      (this.seen.get(`${workflowId}/${nodeId}`) ?? [])
        .filter((item) => item.runId !== runId && !lost.has(item.runId))
        .map((item) => item.item),
    );
  }

  /** What this step would do, with its values (`rehearse::show`). */
  private shownStep(
    workflow: Workflow,
    run: StoredRun,
    node: WorkflowNode,
    rows: StoredNodeResult[],
    why: ShownReason,
    /** What a table has now does not matter for past work. */
    past = false,
  ): ReturnType<typeof mockShownStep> {
    const inputs = run.inputs ?? {};
    const vars = mockVariables(workflow, run, rows, inputs);
    const place =
      node.type === 'file' ? this.mockFilePlace(workflow, run, node, vars) : '';
    const wanted = node.config.file?.records ?? { fields: [] };
    const since = past ? null : this.tableSince(run, place);
    return mockShownStep(workflow, node, why, vars, {
      command:
        node.type === 'command'
          ? mockStepCommand(workflow, run.id, node, inputs, vars['run.date'])
          : '',
      app: this.mcpServers.get(node.config.mcpServerId ?? '')?.name,
      mailboxes: this.outlook.accounts(),
      file: place,
      ...(past
        ? {}
        : {
            records: (text: string) =>
              this.records.preview(place, wanted, text, since ?? undefined),
          }),
    });
  }

  /** What the table of a step did not have at the time of the example that a test is
   * about (`Since::of`). `null`: nobody can tell any more. */
  private tableSince(run: StoredRun, place: string): TableSince | null | undefined {
    const trial = run.execution?.trial;
    if (trial === undefined) return undefined;
    const isThere = (id: string): boolean => this.runs.some((one) => one.id === id);
    const example = this.trials.examples.find(({ id }) => id === trial.exampleId);
    if (example === undefined) return null;
    const lines = this.outside.filter(
      (one) =>
        one.kind === 'file' &&
        one.target === place &&
        isThere(one.runId) &&
        (one.runId === example.runId || one.createdAt >= example.at),
    );
    if (example.runId !== undefined) {
      const known = isThere(example.runId);
      const kept = (example.answers ?? [])
        .map(({ result }) => result.structured?.recordsKept)
        .filter(isRecord)
        // An answer of a test does not name its table.
        .filter((one) => one.place === place || (!known && one.place === ''));
      const sum = (name: 'added' | 'toReview'): number =>
        kept.reduce((all, one) => all + Number(one[name] ?? 0), 0);
      const own = lines.filter(({ runId }) => runId === example.runId).length;
      if (own < sum('added') || (!known && sum('toReview') > 0)) return null;
    }
    const written = lines.filter(({ state }) => state !== 'failed');
    if (written.some(({ state }) => state !== 'confirmed')) return null;
    const rows = written.map(({ content }) => content);
    return { at: example.at, day: exampleDay(trial), rows };
  }

  /** Whether another step of a test on past work writes in the same table: one before
   * this one, or one in a workflow that the run of then started. The test only says so,
   * and the table does not have those rows (`is_written_before`). */
  private isTableShared(
    workflow: Workflow,
    run: StoredRun,
    place: string,
    rows: StoredNodeResult[],
  ): boolean {
    const isBefore = rows.some((row) => {
      const told = resultMetadata(row);
      const isDone = row.status === 'succeeded' || isRecord(told.nested);
      return isDone && this.hasWritten(workflow, run, rows, [place], row.nodeId, told);
    });
    const then = run.execution?.trial?.exampleId;
    const answers = this.trials.examples.find(({ id }) => id === then)?.answers ?? [];
    return (
      isBefore ||
      answers.some(({ result }) => this.isWrittenInside(result.structured?.nested, place))
    );
  }

  /** Whether the step with this result put rows into the table, or can have done so
   * (`Shared::has`). The first of `places` is the one of now. */
  private hasWritten(
    workflow: Workflow,
    run: StoredRun,
    rows: StoredNodeResult[],
    places: string[],
    id: string,
    { recordsKept: kept, file, nested }: Record<string, unknown>,
  ): boolean {
    if (isRecord(nested)) return this.isWrittenInside(nested, places[0] ?? '');
    const about = isRecord(kept) ? kept : {};
    if (about.added === 0) return false;
    const known = [about.place, isRecord(file) ? file.wrote : undefined].find(
      (place): place is string => typeof place === 'string' && place !== '',
    );
    if (known !== undefined) return places.includes(known);
    const node = workflow.nodes.find((one) => one.id === id);
    if (node === undefined) return isRecord(kept);
    // Its workflow is another one now, and a test does not start it.
    if (node.type === 'workflow')
      return (this.nestedDefinitions.get(this.firstRun(run).id) ?? [])
        .flatMap(({ nodes }) => nodes)
        .some(({ config }) => config.file !== undefined && writesFile(config.file));
    const work = node.type === 'file' ? node.config.file : undefined;
    if (work === undefined || !writesFile(work)) return false;
    const vars = mockVariables(workflow, run, rows, run.inputs ?? {});
    const there = this.knownFilePlace(workflow, run, node, vars);
    return there === null || there === places[0];
  }

  /** The same for the workflows that a step started. A run that is gone took with it what
   * it did, so it can have written there too. */
  private isWrittenInside(nested: unknown, place: string): boolean {
    if (nested === undefined) return false;
    const progress = asProgress(nested);
    if (progress === null) return true;
    const runs = new Map(this.runs.map((one) => [one.id, one]));
    // The runs that wrote there, with those that started them.
    const writers = new Set<string>();
    for (const { kind, target, runId } of this.outside) {
      if (kind !== 'file' || target !== place) continue;
      let next: string | undefined = runId;
      while (next !== undefined && !writers.has(next)) {
        writers.add(next);
        next = runs.get(next)?.execution?.nested?.parentRunId;
      }
    }
    // What was taken over from an earlier run was in the table before this one.
    return progress.results.some(
      ({ runId, reused }) =>
        runId !== undefined &&
        reused !== true &&
        (writers.has(runId) || !runs.has(runId)),
    );
  }

  /** Why a rehearsal only shows this step after `rows` (`rehearse::reason`). */
  private shownIn(
    workflow: Workflow,
    run: StoredRun,
    node: WorkflowNode,
    rows: StoredNodeResult[],
  ): ShownReason | null {
    const { config, type } = node;
    const profile = this.profiles.get(config.agentProfileId ?? '');
    const reason =
      shownReason(node, profile) ??
      (dependsOnUnknown(node, unknownAnswers(workflow, rows)) ? 'depends' : null);
    if (reason !== null || config.onlyReads === true) return reason;
    // With its values filled in, a step can turn out to do more than read.
    const vars = mockVariables(workflow, run, rows, run.inputs ?? {});
    if (type === 'command') {
      const args = (config.args ?? []).map((arg) => renderPromptLenient(arg, vars));
      return commandOnlyReads(config.executable ?? '', args) ? null : 'changes';
    }
    if (type !== 'http' || config.http === undefined) return null;
    try {
      return addressActs(webRequestAddress(config.http, vars)) ? 'sends' : null;
    } catch {
      // The step itself says what its address lacks.
      return null;
    }
  }

  /** The answer in a test on past work. */
  private testedAnswer(
    ...step: Parameters<MockTrials['answer']>
  ): ReturnType<MockTrials['answer']> {
    try {
      return this.trials.answer(...step);
    } catch (error) {
      // What a real run would stop at too (`rehearse::show`).
      return { status: 'failed', answer: '', about: {}, error: errorMessage(error) };
    }
  }

  /** `mockFilePlace`, or null when a value of the run makes no path. */
  private knownFilePlace(
    ...step: Parameters<MockBackend['mockFilePlace']>
  ): string | null {
    try {
      return this.mockFilePlace(...step);
    } catch {
      return null;
    }
  }

  /** The file or folder of a File step (`file_step::place`). */
  private mockFilePlace(
    workflow: Workflow,
    run: StoredRun,
    node: WorkflowNode,
    vars: Record<string, string>,
  ): string {
    const work = node.config.file ?? { action: 'read', path: '' };
    const path = filePath(work, this.mockOrigins(workflow, run), vars);
    return this.mockWholePath(workflow, run, node, path);
  }

  /** A path of a File step from the top, in the run's own copy of the project. */
  private mockWholePath(
    workflow: Workflow,
    run: StoredRun,
    node: WorkflowNode,
    path: string,
  ): string {
    // The run's own copy of the project, or of the one that a run above works
    // in, also for a whole path into it.
    const inCopy = (whole: string): string => {
      let copy = whole;
      for (let at: StoredRun | undefined = run; at !== undefined && copy === whole;) {
        copy = moved(at.execution?.worktree ?? {}, whole) ?? whole;
        const above: string | undefined = at.execution?.nested?.parentRunId;
        at = this.runs.find((one) => one.id === above);
      }
      return copy;
    };
    // `/a/b/../c` is the file `/a/c`.
    const straight = (whole: string): string =>
      whole.startsWith('/') ? mockDirectory(whole) : whole;
    if (/^(?:~|\/|[A-Za-z]:[\\/]|\\\\)/.test(path)) return inCopy(straight(path));
    const folder = this.mockStepFolder(workflow, node, run.execution?.workspace);
    if (folder === null)
      throw new Error('This step has no folder. Write the whole path of the file.');
    const root = folder.replace(/[\\/]+$/, '');
    const inside = path.replace(/^(?:\.[\\/]+)+/, '');
    return inCopy(inside === '.' || inside === '' ? root : straight(`${root}/${inside}`));
  }

  /** The files that the simulated runs wrote stand for the disk, each one as it
   * was written last. */
  private mockDisk(): Map<string, MockRunFile> {
    const disk = new Map<string, MockRunFile>();
    for (const file of [...this.runFiles.values()].flat()) {
      const known = disk.get(file.path);
      if (known === undefined || known.modifiedAt <= file.modifiedAt)
        disk.set(file.path, file);
    }
    return disk;
  }

  /** What a step would have sent to GitHub or a web address. */
  private mockOutsideWork(workflow: Workflow, run: StoredRun, node: WorkflowNode): void {
    const kind = outsideKind(node);
    if (kind === null) return;
    const vars = mockVariables(
      workflow,
      run,
      this.results.get(run.id) ?? [],
      run.inputs ?? {},
    );
    const words = this.approvedWords(run.id, node.id);
    const { what, text } = mockShownStep(workflow, node, 'sends', vars, {
      command: '',
      mailboxes: [],
    }).about.rehearsed;
    this.wentOut(run, node, kind, {
      target: words?.target ?? what,
      content: words === null ? text : wordsOf(words),
    });
  }

  /** The steps around the review of a pull request. */
  private mockReview(
    workflow: Workflow,
    run: StoredRun,
    node: WorkflowNode,
    op: ReviewOp,
  ): void {
    const rows = this.results.get(run.id) ?? [];
    const vars = mockVariables(workflow, run, rows, run.inputs ?? {});
    const filled = (text: string): string => {
      const made = renderPromptStrict(text, vars);
      if ('error' in made) throw new Error(made.error);
      return made.rendered;
    };
    try {
      const said = this.approvedWords(run.id, node.id);
      const now = withReviewWords(op, filled, said);
      const { text, about } = mockReviewStep(
        now,
        run.execution?.options.rehearsal === true,
      );
      this.mockOutsideWork(workflow, run, node);
      const row = this.pushResult(run.id, node.id, 'succeeded', text);
      if (about !== undefined) row.structuredJson = JSON.stringify(about);
    } catch (error) {
      this.pushResult(run.id, node.id, 'failed', '').error = errorMessage(error);
    }
  }

  private mockFileStep(
    workflow: Workflow,
    run: StoredRun,
    node: WorkflowNode,
    vars: Record<string, string>,
  ): void {
    const work = node.config.file ?? { action: 'read', path: '' };
    if (work.action === 'invoice') {
      this.mockCheckInvoices(workflow, run, node, vars);
      return;
    }
    const files =
      work.action === 'read'
        ? (filePaths(work, this.mockOrigins(workflow, run), vars)?.map((path) =>
            this.mockWholePath(workflow, run, node, path),
          ) ?? null)
        : null;
    if (files !== null) {
      const there = this.mockDisk();
      const texts = files.map((file) => {
        const name = file.split(/[\\/]/).at(-1) ?? file;
        return { name, text: there.get(file)?.text ?? notReadHere(name) };
      });
      const text = textsOfFiles(texts);
      if (isTooLong(text)) throw new Error(TOO_LONG_TOGETHER);
      this.pushResult(run.id, node.id, 'succeeded', text).stderr =
        files.length === 1 ? 'Read 1 file.' : `Read ${String(files.length)} files.`;
      return;
    }
    const path = this.mockFilePlace(workflow, run, node, vars);
    const disk = this.mockDisk();
    const name = path.split(/[\\/]/).at(-1) ?? path;
    if (work.action === 'read') {
      const text = disk.get(path)?.text;
      if (text !== undefined && isTooLong(text)) throw new Error(tooLong(name));
      this.pushResult(run.id, node.id, 'succeeded', text ?? notReadHere(name));
      return;
    }
    if (work.action === 'list') {
      const inside = [...disk.values()].filter(
        ({ folder, path: whole, relPath: file }) =>
          folder === path && !/^(?:\.|~\$)|\.crdownload$/.test(file) && safeValue(whole),
      );
      inside.sort(
        (a, b) =>
          b.modifiedAt.localeCompare(a.modifiedAt) || a.relPath.localeCompare(b.relPath),
      );
      const items = inside
        .slice(0, MAX_FILES_LISTED)
        .map(({ relPath, modifiedAt, size, path: whole }) => ({
          name: relPath,
          path: whole,
          changed: localMinute(Date.parse(modifiedAt)),
          size,
        }));
      const { text, note } = fileList(items, inside.length);
      this.pushResult(run.id, node.id, 'succeeded', text).stderr = note;
      return;
    }
    const rendered = renderPromptStrict(work.text ?? '', vars);
    if ('error' in rendered) throw new Error(rendered.error);
    if (work.action === 'record') {
      this.mockKeepRecords(workflow, run, node, path, rendered.rendered);
      return;
    }
    const text = (
      this.approvedWords(run.id, node.id)?.content ?? rendered.rendered
    ).trimEnd();
    if (text.trim() === '')
      throw new Error(
        work.action === 'makeInvoice'
          ? NO_DATA
          : 'The text is empty, so there is nothing to write.',
      );
    const guard = needsCare(work, this.mockOrigins(workflow, run));
    const sign = /\.tsv$/i.test(name) ? '\t' : ',';
    let target = path;
    let content: string;
    let rows: NewRows | null = null;
    if (work.action === 'add') {
      const before = disk.get(path)?.text ?? '';
      rows = isTableFile(name) ? rowsFor(before, text, sign, guard) : null;
      content = before + (rows?.lines ?? text) + '\n';
    } else {
      content =
        work.action === 'makeInvoice'
          ? `${NOT_MADE}\n`
          : `${isTableFile(name) ? tableFile(text, sign, guard) : text}\n`;
      for (let n = 2; work.replace !== true && disk.has(target); n++)
        target = numberedPath(path, n);
    }
    const folder = this.mockWrite(run.id, node.id, target, content);
    this.wentOut(run, node, 'file', { target, content: text });
    const row = this.pushResult(run.id, node.id, 'succeeded', target);
    if (rows !== null && rows.leftOut.length > 0)
      row.stderr = `Left out, because the table has no such column: ${rows.leftOut.join(', ')}.`;
    row.structuredJson = JSON.stringify({
      file: { wrote: target, rows: rows?.count ?? null },
      outputFolder: folder,
      ...(work.action === 'makeInvoice' &&
        checkedAbout({
          summary: 'An e-invoice, which only the app makes',
          problems: 0,
          details: '',
        })),
    });
  }

  /** The step that reads e-invoices (`engine/invoicing.rs`), with a made-up one
   * for each file. */
  private mockCheckInvoices(
    workflow: Workflow,
    run: StoredRun,
    node: WorkflowNode,
    vars: Record<string, string>,
  ): void {
    const work = node.config.file ?? { action: 'invoice', path: '' };
    for (const template of fileTemplates(work)) {
      const rendered = renderPromptStrict(template, vars);
      if ('error' in rendered) throw new Error(rendered.error);
    }
    const name = /^\{\{\s*([^{}]*?)\s*\}\}$/.exec(work.path.trim())?.[1] ?? '';
    const listed = listedFiles(vars[name] ?? '');
    const canBeOne = (path: string): boolean => /\.(xml|pdf)$/i.test(path);
    const notes = [ONLY_IN_APP];
    let paths: string[];
    if (listed !== null) {
      paths = listed.filter(canBeOne);
      const left = listed.length - paths.length;
      if (left === 1) notes.push('Left out 1 file that is neither XML nor PDF.');
      else if (left > 1)
        notes.push(`Left out ${String(left)} files that are neither XML nor PDF.`);
    } else {
      const place = this.mockFilePlace(workflow, run, node, vars);
      paths = [canBeOne(place) ? place : `${place}/example.xml`];
    }
    const text = mockChecked(paths);
    const row = this.pushResult(run.id, node.id, 'succeeded', text);
    row.stderr = notes.join('\n');
    row.structuredJson = JSON.stringify(checkedAbout(toldOfInvoices(text)));
  }

  /** Put a file on the disk of the preview. Gives back its folder. */
  private mockWrite(
    runId: string,
    nodeId: string,
    target: string,
    content: string,
  ): string {
    const at = Math.max(target.lastIndexOf('/'), target.lastIndexOf('\\'));
    const folder = target.slice(0, at);
    const relPath = target.slice(at + 1);
    this.runFiles.set(runId, [
      ...(this.runFiles.get(runId) ?? []).filter((file) => file.path !== target),
      {
        path: target,
        folder,
        relPath,
        size: new TextEncoder().encode(content).length,
        modifiedAt: new Date().toISOString(),
        kind: fileKindOf(relPath),
        nodeId,
        text: content,
        ...this.wroteNow(runId, target),
      },
    ]);
    return folder;
  }

  /** The step that keeps records in a table (`engine/recording.rs`). */
  private mockKeepRecords(
    workflow: Workflow,
    run: StoredRun,
    node: WorkflowNode,
    place: string,
    text: string,
  ): void {
    const kept = this.records.keep(
      {
        runId: run.id,
        workflowId: workflow.id,
        workflowName: workflow.name,
        nodeId: node.id,
        step: stepLabel(node.id, node.label),
      },
      place,
      node.config.file?.records ?? { fields: [] },
      text,
      this.approvedWords(run.id, node.id)?.revision,
    );
    if (kept.notice !== null)
      this.tellInbox('records', kept.notice, noticeText(kept.counts), run.id);
    const row = this.pushResult(run.id, node.id, 'succeeded', kept.text);
    row.stderr = kept.note;
    const at = Math.max(place.lastIndexOf('/'), place.lastIndexOf('\\'));
    row.structuredJson = JSON.stringify({
      file: { wrote: kept.counts.added > 0 ? place : null, rows: kept.counts.added },
      ...(kept.counts.added > 0 && { outputFolder: place.slice(0, at) }),
      recordsKept: keptAbout(kept.counts, place, kept.stores),
    });
  }

  private tellInbox(kind: string, title: string, body: string, runId?: string): void {
    this.notifications = [
      ...this.notifications,
      {
        id: Math.max(0, ...this.notifications.map((n) => n.id)) + 1,
        kind,
        title,
        body,
        ...(runId !== undefined && { runId }),
        createdAt: new Date().toISOString(),
        read: false,
      },
    ];
  }

  private mockOrigins(workflow: Workflow, run: StoredRun): Origins {
    return originsOfRun(workflow, run);
  }

  /** The steps without a program, as the engine runs them. */
  private async mockPlainStep(
    workflow: Workflow,
    run: StoredRun,
    node: WorkflowNode,
  ): Promise<void> {
    const dryRun = run.execution?.options.dryRun === true;
    const practice = isPractice(run);
    const vars = mockVariables(
      workflow,
      run,
      this.results.get(run.id) ?? [],
      run.inputs ?? {},
    );
    try {
      if (node.type === 'http' && node.config.website !== undefined) {
        const { exportId, shape } = node.config.website;
        const outcome = this.websites.read(exportId.trim());
        if ('stopped' in outcome) {
          const { why, message } = outcome.stopped;
          const name = this.websites.list().find((one) => one.id === exportId)?.name;
          throw new Error(
            why === 'signIn'
              ? `${message} Open Settings, Websites, and choose “Sign in again” for “${name ?? ''}”.`
              : message,
          );
        }
        const { reading } = outcome;
        const row = this.pushResult(
          run.id,
          node.id,
          'succeeded',
          readingText(reading, shape),
        );
        row.stderr = reading.notes.join('\n');
        row.structuredJson = JSON.stringify({
          website: {
            name: this.websites.list().find((one) => one.id === exportId)?.name,
            rows: reading.rows.length,
            pages: reading.pages,
          },
        });
      } else if (node.type === 'http' && node.config.appAction !== undefined) {
        const approved = this.approvedWords(run.id, node.id)?.fields;
        const work = this.apps.run(node.config.appAction, vars, approved, run.id);
        if (work.line !== null) this.wentOut(run, node, 'web', work.line);
        this.pushResult(run.id, node.id, 'succeeded', work.output).structuredJson =
          JSON.stringify(work.about);
      } else if (node.type === 'http') {
        const answer = mockWebAnswer(node.config.http ?? { url: '' }, vars);
        if (outsideKind(node) !== null) this.mockOutsideWork(workflow, run, node);
        this.pushResult(run.id, node.id, 'succeeded', answer.text).structuredJson =
          JSON.stringify({
            http: {
              method: (node.config.http?.method ?? 'get').toUpperCase(),
              status: answer.status,
              contentType: answer.contentType,
              tries: 1,
            },
          });
      } else if (node.type === 'data') {
        const change = node.config.data ?? { source: '', changes: [] };
        if (checksFacts(node)) {
          const read = this.mockSources(workflow, run, node, vars);
          const { text, evidence, report } = checkFacts(
            change,
            vars,
            read,
            mailsOfRun(workflow, run, vars),
          );
          if (text.trim() === '') throw new Error('The text to check is empty.');
          this.pushResult(
            run.id,
            node.id,
            'succeeded',
            factVerdict(report),
          ).structuredJson = JSON.stringify({
            facts: { report, evidence: this.keepEvidence(evidence) },
          });
          return;
        }
        const seen = this.seenBefore(workflow.id, node.id, run.id);
        const changed = runDataChange(
          change,
          vars,
          (item) => seen.has(item),
          languageOfMockResults(workflow, run),
        );
        if (!practice && changed.fresh.length > MAX_SEEN_ITEMS)
          throw new Error(
            `This list has ${String(changed.fresh.length)} new items, and a step can remember ${String(MAX_SEEN_ITEMS)}. Add 'Keep the first few' after 'Keep only new items': the next runs get the rest.`,
          );
        if (!practice && changed.fresh.length > 0) {
          const key = `${workflow.id}/${node.id}`;
          this.seen.set(key, [
            ...(this.seen.get(key) ?? []),
            ...changed.fresh.map((item) => ({ item, runId: run.id })),
          ]);
        }
        this.pushResult(run.id, node.id, 'succeeded', changed.text).structuredJson =
          JSON.stringify({
            data: {
              remembered: practice ? 0 : changed.fresh.length,
              itemsIn: changed.itemsIn,
              itemsOut: changed.itemsOut,
            },
          });
      } else if (node.type === 'wait') {
        const time = waitText(node.config.waitSecs ?? 0);
        if (!dryRun) {
          await new Promise((resolve) => {
            this.timers.set(run.id, setTimeout(resolve, 350));
          });
          if (this.runs.find((r) => r.id === run.id)?.status !== 'running') return;
        }
        this.pushResult(
          run.id,
          node.id,
          'succeeded',
          dryRun ? `Dry run: this step waits ${time}.` : `Waited ${time}.`,
        );
      } else if (node.type === 'file') {
        this.mockFileStep(workflow, run, node, vars);
      } else if (node.config.draft !== undefined) {
        const words = this.approvedWords(run.id, node.id)?.content;
        const before = this.isDoneBefore(run, node)
          ? earlierIn(this.known, this.outside, run.id, node.id).find(
              (one) => one.kind === 'draft' && one.state === 'confirmed',
            )
          : undefined;
        const { text, ...draft } = this.outlook.write(node.config, vars, words, before);
        this.wentOut(run, node, 'draft', {
          target: `Drafts, as an answer to ${draft.to[0] ?? ''}`,
          content: text,
          externalId: draft.id,
          url: draft.link,
        });
        this.pushResult(run.id, node.id, 'succeeded', text).structuredJson =
          JSON.stringify({ message: { draft } });
      } else {
        const made = mockMessage(node.config, vars, workflow.name);
        const words = this.approvedWords(run.id, node.id);
        const [title, body] = [words?.title ?? made.title, words?.content ?? made.body];
        // The preview has no service, so it only comes to the own Inbox. That is
        // nothing outside, and the record has no line of it.
        this.tellInbox('message', title, body, run.id);
        this.pushResult(run.id, node.id, 'succeeded', body).structuredJson =
          JSON.stringify({ message: { sentTo: ['Inbox'] } });
      }
    } catch (error) {
      this.pushResult(run.id, node.id, 'failed', '').error = errorMessage(error);
    }
  }

  async setStartAtLogin(_enabled: boolean): Promise<void> {
    throw new Error('Starting at sign-in is available in the desktop app.');
  }

  async quitApp(): Promise<void> {
    throw new Error('Quit is available in the desktop app.');
  }

  /** The browser preview downloads the file instead of asking where. */
  async saveTextAs(suggestedName: string, text: string): Promise<string | null> {
    if (text.length > 5_000_000)
      throw new Error('This text is too large to save from here.');
    const type = suggestedName.endsWith('.html')
      ? 'text/html'
      : suggestedName.endsWith('.json')
        ? 'application/json'
        : suggestedName.endsWith('.csv')
          ? 'text/csv'
          : 'text/markdown';
    return this.downloadCopy(suggestedName, new Blob([text], { type }));
  }

  private downloadCopy(suggestedName: string, blob: Blob): string {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = suggestedName;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    return suggestedName;
  }

  async openLink(url: string): Promise<void> {
    if (!webLinkOk(url))
      throw new Error('Only web (http, https) and mail links can be opened.');
    window.open(url, '_blank', 'noopener,noreferrer');
  }

  async openExternalUrl(url: string): Promise<void> {
    if (!allowedExternalUrl(url))
      throw new Error("Only Orchevia's own GitHub pages can be opened.");
    window.open(url, '_blank', 'noopener,noreferrer');
  }

  async checkForUpdate(): Promise<UpdateCheck> {
    return fetchUpdateCheck(appVersion);
  }

  async recordUpdateNotice(version: string): Promise<boolean> {
    const parsed = parseVersion(version);
    if (parsed === null) throw new Error(`'${version}' is not a release version.`);
    if (!isNewer(version, appVersion)) return false;
    const normalized = parsed.join('.');
    if (this.settings.get('updates.notifiedVersion') === normalized) return false;
    // The mock keeps no Inbox; it only remembers the announcement.
    this.settings.set('updates.notifiedVersion', normalized);
    this.persist();
    return true;
  }

  async saveBackup(): Promise<string | null> {
    throw new Error('Backups are available in the desktop app.');
  }

  async chooseBackup(_automatic: boolean): Promise<BackupSummary | null> {
    throw new Error('Backups are available in the desktop app.');
  }

  async discardBackup(): Promise<void> {}

  async restoreBackup(): Promise<void> {
    throw new Error('Backups are available in the desktop app.');
  }

  // The preview has started, so all of this answers as such an app does.
  async startProblem(): Promise<StartProblem | null> {
    return null;
  }

  async chooseAutomaticCopy(_name: string): Promise<BackupSummary> {
    throw new Error('Orchevia has started. Use Backup in Settings.');
  }

  async startAgain(): Promise<void> {
    throw new Error('Orchevia has started. Use Backup in Settings.');
  }

  async startEmpty(): Promise<void> {
    throw new Error('Orchevia has started. Use Backup in Settings.');
  }

  async installUpdate(_version: string): Promise<void> {
    // The preview's install kind is `unknown`, which the desktop app refuses
    // with the same words.
    throw new Error('This copy cannot update itself; download the new version instead.');
  }

  async diagnosticsBundle(): Promise<string> {
    return '{"mock": true, "note": "Diagnostics need the desktop app."}';
  }

  async roleMapDefault(): Promise<Record<string, string>> {
    const roles: Record<string, string> = {};
    for (const p of this.preferences.values()) {
      if (
        !p.enabled ||
        p.scope !== '*' ||
        !['manual', 'accepted'].includes(p.source) ||
        typeof p.value !== 'string' ||
        !this.profiles.has(p.value)
      )
        continue;
      const role =
        /^role\.(planning|implementation|fastReview|deepReview|writer|researcher|analyst|designer|workflowAssistance|generalPurpose|workflowGenerator)\.profile$/.exec(
          p.key,
        )?.[1];
      if (role) roles[role] = p.value;
    }
    // Profiles whose CLI is installed come first, like the desktop app.
    const tools = await this.detectTools();
    return resolveRoleDefaults(
      await this.listAgentProfiles(),
      roles,
      (profile) => profileInstalled(profile, tools) === true,
    );
  }
  async listTemplates(): Promise<{
    builtin: WorkflowTemplate[];
    user: WorkflowTemplate[];
  }> {
    return {
      builtin: builtinTemplates(),
      user: structuredClone([...this.userTemplates.values()]),
    };
  }
  async saveUserTemplate(template: WorkflowTemplate): Promise<WorkflowTemplate> {
    validateTemplate(template);
    this.userTemplates.set(template.id, structuredClone(template));
    this.persist();
    return structuredClone(template);
  }
  async saveWorkflowAsTemplate(
    workflowId: string,
    name: string,
    category?: string,
  ): Promise<WorkflowTemplate> {
    const stored = this.workflows.get(workflowId);
    if (!stored) throw new Error(`Unknown workflow '${workflowId}'.`);
    return this.saveUserTemplate({
      id: 'user-' + crypto.randomUUID(),
      version: 1,
      name,
      category: category ?? 'general',
      description: `Saved from workflow '${stored.name}'.`,
      workflow: structuredClone(stored.definition),
    });
  }
  async deleteUserTemplate(id: string): Promise<boolean> {
    const deleted = this.userTemplates.delete(id);
    this.persist();
    return deleted;
  }
  private findTemplate(id: string, builtin: boolean): WorkflowTemplate {
    const t = builtin
      ? builtinTemplates().find((t) => t.id === id)
      : this.userTemplates.get(id);
    if (!t) throw new Error(`Unknown template '${id}'.`);
    return t;
  }
  async exportTemplate(id: string, builtin: boolean): Promise<string> {
    // Only the setup of a built-in one offers the apps.
    const { sources: _choice, ...t } = this.findTemplate(id, builtin);
    validateTemplate(t);
    return JSON.stringify(
      {
        ...t,
        workflow: JSON.parse(
          (await this.encodeWorkflowDocument(t.workflow)).json,
        ) as unknown,
      },
      null,
      2,
    );
  }
  async importTemplate(json: string): Promise<WorkflowTemplate> {
    const template = importTemplateDocument(json, await this.listAgentProfiles());
    template.id = 'user-' + crypto.randomUUID();
    return this.saveUserTemplate(template);
  }
  async instantiateTemplate(
    id: string,
    builtin: boolean,
    roleMap?: Record<string, string>,
    source: ChosenSource | null = null,
  ): Promise<InstantiationPreview> {
    const preview = instantiateTemplateLocal(
      takenFrom(this.findTemplate(id, builtin), source),
      roleMap ?? (await this.roleMapDefault()),
    );
    if (!builtin) return preview;
    const freshSessionSteps = applySupportedSessions(preview.workflow, [
      ...this.profiles.values(),
    ]);
    return freshSessionSteps.length > 0 ? { ...preview, freshSessionSteps } : preview;
  }

  async cancelGeneration(_requestId: string): Promise<boolean> {
    return false;
  }
  async generateWorkflow(
    profileId: string,
    _goal: string,
    _repo?: { dir?: string; branch?: string },
    assistance?: WorkflowAssistance,
    _control?: GenerationControl,
    _likely?: readonly string[],
  ): Promise<GenerationPreview> {
    const profile = this.profiles.get(profileId);
    if (assistance?.runId !== undefined && profile && !canOnlyRead(profile))
      throw new Error(NEEDS_A_READER);
    this.automationUnsupported();
  }

  async markGenerationStatus(): Promise<void> {}

  async listGenerations(): Promise<StoredGeneration[]> {
    return [];
  }

  async getProjectMemoryContext(repoDir?: string): Promise<ProjectMemoryContext> {
    return projectContext(
      [...this.preferences.values()],
      repoDir?.trim() ? projectScope(repoDir) : undefined,
    );
  }
  async detectProjectCommands(repoDir: string): Promise<DetectedCommand[]> {
    const dir = repoDir.trim();
    if (!dir.startsWith('/') && !/^[A-Za-z]:[\\/]/.test(dir))
      throw new Error('Choose the repository by its full path.');
    return [];
  }
  async saveProjectPreference(
    repoDir: string,
    field: string,
    value: Preference['value'],
    note: string,
  ): Promise<Preference> {
    const scope = projectScope(repoDir);
    return this.savePreference({
      key: projectKey(scope, field),
      scope,
      value,
      source: 'manual',
      enabled: true,
      note,
    });
  }
  async listPreferences(): Promise<Preference[]> {
    return structuredClone(
      [...this.preferences.values()].sort((a, b) => a.key.localeCompare(b.key)),
    );
  }
  private checkPreference(preference: Preference): void {
    validatePreference(preference);
    const previous = this.preferences.get(preference.key);
    if (
      previous &&
      previous.scope !== preference.scope &&
      (previous.scope.startsWith('repo:') || preference.scope.startsWith('repo:'))
    )
      throw new Error('Project preference key collision; nothing imported.');
  }
  async savePreference(preference: Preference): Promise<Preference> {
    this.checkPreference(preference);
    this.preferences.set(preference.key, structuredClone(preference));
    this.persist();
    return structuredClone(preference);
  }
  async deletePreference(key: string): Promise<boolean> {
    const deleted = this.preferences.delete(key);
    this.persist();
    return deleted;
  }
  async resetMemory(): Promise<void> {
    this.preferences.clear();
    this.observations.clear();
    this.persist();
  }
  async exportMemory(): Promise<string> {
    return JSON.stringify(await this.listPreferences(), null, 2);
  }
  async importMemory(json: string): Promise<number> {
    const parsed: unknown = JSON.parse(json);
    if (!Array.isArray(parsed) || parsed.length > 200)
      throw new Error('Invalid preferences JSON (max 200).');
    const preferences = parsed.map((p: unknown) => {
      if (p === null || typeof p !== 'object' || Array.isArray(p))
        throw new Error('Preference must be an object.');
      return {
        scope: '*',
        source: 'accepted',
        enabled: true,
        note: '',
        ...p,
      } as Preference;
    });
    const keys = new Set<string>();
    for (const p of preferences) {
      this.checkPreference(p);
      if (keys.has(p.key)) throw new Error('Duplicate preference key in import.');
      keys.add(p.key);
    }
    for (const p of preferences) this.preferences.set(p.key, structuredClone(p));
    this.persist();
    return preferences.length;
  }
  async observeEdits(observations: EditObservation[]): Promise<Preference[]> {
    const limited = observations.slice(0, 20);
    for (const o of limited) validateObservation(o);
    const fresh: Preference[] = [];
    for (const o of limited) {
      const suggestion = observeEdit(
        this.observations,
        [...this.preferences.values()],
        o,
      );
      if (suggestion) {
        await this.savePreference(suggestion);
        fresh.push(suggestion);
      }
    }
    this.persist();
    return fresh;
  }

  // -- Run memory (mirrors crates/core/src/run_memory.rs) -------------------
  private withCounts(memory: Memory): Memory {
    const entries = this.memoryEntries.get(memory.id) ?? [];
    const last = entries
      .map((e) => e.createdAt)
      .sort()
      .at(-1);
    const { lastEntryAt: _last, ...rest } = memory;
    void _last;
    return {
      ...structuredClone(rest),
      entryCount: entries.length,
      ...(last === undefined ? {} : { lastEntryAt: last }),
    };
  }
  private findMemoryByName(name: string): Memory | undefined {
    const key = memoryNameKey(name);
    return [...this.memories.values()].find((m) => memoryNameKey(m.name) === key);
  }
  private ensureMockMemory(name: string): Memory {
    const clean = cleanMemoryName(name);
    const found = this.findMemoryByName(clean);
    if (found !== undefined) return found;
    const stamp = mockStamp();
    const memory: Memory = {
      id: `mem-${String(this.counter++)}-${Math.random().toString(36).slice(2, 8)}`,
      name: clean,
      summary: '',
      budgetChars: MEMORY_DEFAULT_BUDGET_CHARS,
      entryCount: 0,
      createdAt: stamp,
      updatedAt: stamp,
    };
    this.memories.set(memory.id, memory);
    this.persist();
    return memory;
  }
  private addMockMemoryEntry(
    memoryId: string,
    runId: string,
    workflowName: string,
    status: string,
    text: string,
    createdAt: string,
  ): MemoryEntry | null {
    const memory = this.memories.get(memoryId);
    if (memory === undefined) throw new Error('That memory no longer exists.');
    const list = this.memoryEntries.get(memoryId) ?? [];
    if (list.some((e) => e.runId === runId)) return null;
    const stamp = mockStamp();
    const entry: MemoryEntry = {
      id: this.memoryEntryCounter++,
      memoryId,
      runId,
      workflowName: oneLine(workflowName).slice(0, 200),
      status,
      text,
      folded: false,
      createdAt,
    };
    list.push(entry);
    // Past the cap the oldest folded entries go first (mirrors the engine).
    const excess = list.length - MEMORY_MAX_ENTRIES;
    if (excess > 0) {
      const drop = list
        .filter((e) => e.id !== entry.id)
        .sort(
          (a, b) =>
            Number(b.folded) - Number(a.folded) ||
            a.createdAt.localeCompare(b.createdAt) ||
            a.id - b.id,
        )
        .slice(0, excess)
        .map((e) => e.id);
      this.memoryEntries.set(
        memoryId,
        list.filter((e) => !drop.includes(e.id)),
      );
    } else this.memoryEntries.set(memoryId, list);
    memory.updatedAt = stamp;
    this.persist();
    return entry;
  }
  /** The run and its workflow, or why it cannot be remembered. */
  private rememberableRun(runId: string): { run: StoredRun; workflow: Workflow } {
    const run = this.runs.find((r) => r.id === runId);
    if (run === undefined) throw new Error(`Unknown run '${runId}'.`);
    if (run.status !== 'succeeded' && run.status !== 'failed')
      throw new Error('Only a run that succeeded or failed can be remembered.');
    const workflow = this.runWorkflows.get(runId);
    if (workflow === undefined)
      throw new Error("This run's workflow is no longer recorded.");
    return { run, workflow };
  }
  private rememberMockRun(memoryId: string, runId: string): MemoryEntry | null {
    const { run, workflow } = this.rememberableRun(runId);
    // Results a feedback correction superseded are not what the run did.
    const text = buildMemoryEntry(
      workflow,
      run,
      currentResults(this.results.get(runId) ?? []),
    );
    // Dated when the run ended, so a run added later sits where it happened.
    const ended =
      run.finishedAt === undefined
        ? mockStamp()
        : new Date(run.finishedAt).toISOString().replace(/\.\d{3}Z$/, 'Z');
    return this.addMockMemoryEntry(
      memoryId,
      runId,
      workflow.name,
      run.status,
      text,
      ended,
    );
  }
  /** The browser preview has no CLI: older runs fold into a plain list. */
  private compactMockMemory(memoryId: string, profileId?: string): Memory {
    const memory = this.memories.get(memoryId);
    if (memory === undefined) throw new Error('That memory no longer exists.');
    const chosen = profileId ?? memory.summarizerProfileId;
    if (chosen === undefined) throw new Error('Choose the AI that sums it up.');
    if (!this.profiles.has(chosen))
      throw new Error(`The AI '${chosen}' is not there any more.`);
    // Oldest first, as the engine reads them.
    const entries = [...(this.memoryEntries.get(memoryId) ?? [])].sort(
      (a, b) => a.createdAt.localeCompare(b.createdAt) || a.id - b.id,
    );
    const fold = entriesToFold(entries);
    if (fold.length === 0)
      throw new Error(
        `Nothing to fold in yet: the newest ${String(MEMORY_KEEP_LATEST)} runs always stay as they are.`,
      );
    // Fold only the runs whose lines fit; older summary text gives way first.
    const limit = memorySummaryLimit(memory);
    const heading = 'Folded in by the browser preview (no agent ran):';
    const lines: string[] = [];
    const folded: MemoryEntry[] = [];
    for (const e of fold) {
      const line = `- ${memoryStamp(e.createdAt)} · ${oneLine(e.workflowName)} · ${e.status}: ${memoryEntryHeadline(e.text)}`;
      const size = [heading, ...lines, line].join('\n').length;
      if (folded.length > 0 && size > limit) break;
      lines.push(line);
      folded.push(e);
    }
    const added = [heading, ...lines].join('\n');
    const room = limit - added.length - 1;
    const previous = memory.summary.trim();
    const summary = limitSummary(
      [room > 0 && previous !== '' ? limitSummary(previous, room) : '', added]
        .filter(Boolean)
        .join('\n'),
      limit,
    );
    memory.summary = summary;
    delete memory.lastCompactionError;
    memory.updatedAt = mockStamp();
    for (const e of folded) e.folded = true;
    this.persist();
    return this.withCounts(memory);
  }
  /** After a run ends: add its entry, then compact like the engine would. */
  private recordMockRunMemory(runId: string): void {
    const run = this.runs.find((r) => r.id === runId);
    const snapshot = run?.execution?.memory;
    // A rehearsal only reads a memory.
    if (run === undefined || snapshot === undefined || isPractice(run)) return;
    if (run.status !== 'succeeded' && run.status !== 'failed') return;
    if (!this.memories.has(snapshot.id)) return;
    try {
      this.rememberMockRun(snapshot.id, runId);
      const memory = this.memories.get(snapshot.id);
      if (memory?.summarizerProfileId === undefined) return;
      if (!memoryNeedsCompaction(memory, this.memoryEntries.get(memory.id) ?? [])) return;
      try {
        this.compactMockMemory(memory.id);
      } catch (error) {
        memory.lastCompactionError = errorMessage(error).slice(0, 500);
        this.persist();
      }
    } catch {
      // Mirrors the engine: a memory problem never changes the run.
    }
  }

  async listMemories(): Promise<Memory[]> {
    const lastUse = (m: Memory): string =>
      (this.memoryEntries.get(m.id) ?? [])
        .map((e) => e.createdAt)
        .sort()
        .at(-1) ?? m.updatedAt;
    return [...this.memories.values()]
      .sort(
        (a, b) => lastUse(b).localeCompare(lastUse(a)) || a.name.localeCompare(b.name),
      )
      .map((m) => this.withCounts(m));
  }
  async getMemory(id: string): Promise<MemoryDetail | null> {
    const memory = this.memories.get(id);
    if (memory === undefined) return null;
    const entries = [...(this.memoryEntries.get(id) ?? [])].sort(
      (a, b) => a.createdAt.localeCompare(b.createdAt) || a.id - b.id,
    );
    const withCounts = this.withCounts(memory);
    return {
      memory: withCounts,
      entries: structuredClone(entries),
      preview: renderMemory(withCounts, entries),
    };
  }
  async saveMemory(memory: Memory): Promise<Memory> {
    const problem = memoryProblem(memory);
    if (problem !== null) throw new Error(problem);
    const name = cleanMemoryName(memory.name);
    const summarizer = memory.summarizerProfileId?.trim();
    if (summarizer !== undefined && summarizer !== '' && !this.profiles.has(summarizer))
      throw new Error(`The AI '${summarizer}' is not there any more.`);
    const other = this.findMemoryByName(name);
    if (other !== undefined && other.id !== memory.id)
      throw new Error(`A memory named '${other.name}' already exists.`);
    const existing = this.memories.get(memory.id);
    let summary = memory.summary.trim();
    const base = memory.summaryBase?.trim();
    if (existing !== undefined && base !== undefined) {
      const current = existing.summary.trim();
      if (current !== base) {
        // Not edited here: keep what a summarizer wrote meanwhile.
        if (summary === base) summary = current;
        else if (summary !== current)
          throw new Error(
            'The summary changed since you opened it: a summarizer folded older runs in. Refresh to see it, then edit again.',
          );
      }
    }
    if (
      existing === undefined &&
      (memory.id.trim() === '' ||
        Array.from(memory.id).length > 80 ||
        /\p{Cc}/u.test(memory.id))
    )
      throw new Error('Invalid memory id.');
    const stamp = mockStamp();
    const saved: Memory = {
      id: memory.id,
      name,
      summary,
      budgetChars: memory.budgetChars,
      ...(summarizer === undefined || summarizer === ''
        ? {}
        : { summarizerProfileId: summarizer }),
      ...(existing?.lastCompactionError === undefined
        ? {}
        : { lastCompactionError: existing.lastCompactionError }),
      entryCount: 0,
      createdAt: existing?.createdAt ?? stamp,
      updatedAt: stamp,
    };
    this.memories.set(saved.id, saved);
    this.persist();
    return this.withCounts(saved);
  }
  async deleteMemory(id: string): Promise<boolean> {
    this.memoryEntries.delete(id);
    const removed = this.memories.delete(id);
    this.persist();
    return removed;
  }
  async deleteMemoryEntry(memoryId: string, entryId: number): Promise<boolean> {
    const list = this.memoryEntries.get(memoryId) ?? [];
    const next = list.filter((e) => e.id !== entryId);
    this.memoryEntries.set(memoryId, next);
    this.persist();
    return next.length !== list.length;
  }
  async rememberRun(runId: string, memoryName: string): Promise<RememberedRun> {
    // The run first: one that cannot be added never leaves an empty memory.
    const name = cleanMemoryName(memoryName);
    this.rememberableRun(runId);
    const memory = this.ensureMockMemory(name);
    const entry = this.rememberMockRun(memory.id, runId);
    return { memory: this.withCounts(memory), entry };
  }
  async summarizeMemory(id: string, profileId?: string): Promise<Memory> {
    return this.compactMockMemory(id, profileId);
  }
  /** The browser preview has no window to close: nothing ever asks. */
  onQuitRequested(handler: (running: number) => void): () => void {
    void handler;
    return () => undefined;
  }
  async cancelQuit(): Promise<void> {
    // Nothing waits to quit in the browser preview.
  }
}

/** Lists name the memory a run continued, never its text (as the engine). */
function withoutMemoryText(run: StoredRun): StoredRun {
  const memory = run.execution?.memory;
  if (run.execution === undefined || memory === undefined) return { ...run };
  return { ...run, execution: { ...run.execution, memory: { ...memory, text: '' } } };
}

/** Seconds-precision UTC, as the engine stores memory times. */
function mockStamp(): string {
  return new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
}

/**
 * Branch-aware mock order: walks from Start following first edges, except at
 * Condition nodes where the taken true/false edge is evaluated with the same
 * variable namespaces as the backend (workflow.*, input.*, node outputs).
 * This is a browser-dev approximation — the desktop engine is authoritative.
 */
/**
 * The key a Ticket step records for a link, as the engine does: `sc-N` for a
 * Shortcut story link, the Jira key inside a Jira link, else the text as typed
 * (mirrors Rust `ticket_key` and `shortcut_story_id` for links).
 */
export function mockTicketKey(input: string): string {
  const trimmed = input.trim();
  if (!trimmed.includes('://')) return trimmed;
  const parts = trimmed.split(/[/?#]/);
  for (const [index, part] of parts.entries()) {
    const next = parts[index + 1] ?? '';
    if (part === 'story' && /^\d{1,12}$/.test(next) && Number(next) > 0)
      return `sc-${String(Number(next))}`;
  }
  const keys = trimmed
    .split(/[/?&=#]/)
    .filter((token) => /^[A-Z][A-Z0-9_]*-\d+$/.test(token));
  return keys.at(-1) ?? trimmed;
}

/** The short result a mock final step ends with, as a real AI is asked to. */
function mockResult(stepName: string, profileName: string): string {
  const step = stepName.replaceAll('|', '\\|');
  const profile = profileName.replaceAll('|', '\\|');
  return [
    '',
    '',
    '## Result',
    `**"${step}" finished in the browser mock: no AI ran.**`,
    '',
    '- A real run ends with the outcome, what matters and a table like this one.',
    '- The full reply stays one click away, under Open full report.',
    '',
    '| Step | AI profile | Outcome |',
    '| --- | --- | --- |',
    `| ${step} | ${profile} | Simulated |`,
  ].join('\n');
}

/** What the mock AI asks on a step's first round (a reply as the engine reads it). */
function mockQuestionsReply(step: string): string {
  const block = {
    questions: [
      {
        id: 'audience',
        header: 'Audience',
        question: `Who is "${step}" for?`,
        options: [
          { label: 'My team', description: 'People who know the background' },
          { label: 'Customers', description: 'Plain words, no internal names' },
          { label: 'Executives', description: 'Short, with the decision first' },
        ],
      },
      {
        id: 'formats',
        header: 'Formats',
        question: 'Which formats should the result include?',
        options: [{ label: 'Summary' }, { label: 'Checklist' }, { label: 'Table' }],
        multiSelect: true,
      },
      {
        id: 'avoid',
        header: 'Avoid',
        question: 'Anything to leave out or avoid?',
      },
    ],
  };
  return `Before I start "${step}", a few choices only you can make (browser mock).\n\n\`\`\`orchevia-questions\n${JSON.stringify(block)}\n\`\`\``;
}

/** Twin of `approval_text` in the engine. */
function approvalText(prompt: string, vars: Record<string, string>): string {
  const text = renderPromptLenient(prompt, vars).trim();
  if (text === '') return 'Waiting for human approval.';
  const chars = Array.from(text);
  return chars.length <= 2000 ? text : `${chars.slice(0, 2000).join('')}…`;
}

/** Of Orchevia's own words in the results (`told_in`). */
function languageOfMockResults(
  workflow: Workflow,
  run: StoredRun | undefined,
): Language | undefined {
  return languageOfResults(
    workflow.defaults,
    languageOfApp(run) ?? currentLanguage().language,
  );
}

/** The one of its start, and a test on past work goes back to then
 * (`app_language`). */
function languageOfApp(run: StoredRun | undefined): Language | undefined {
  const { trial, language } = run?.execution ?? {};
  return [trial?.language, language].find(isLanguage);
}

function mockVariables(
  workflow: Workflow,
  run: string | StoredRun,
  priorResults: StoredNodeResult[],
  inputs: Record<string, string>,
): Record<string, string> {
  const vars: Record<string, string> = {
    'workflow.name': workflow.name,
    'run.id': typeof run === 'string' ? run : run.id,
    // A test on past work goes back to its day.
    ...(typeof run === 'string' || run.execution?.trial === undefined
      ? runMoment(Date.now())
      : runMoment(Date.now(), exampleDay(run.execution.trial))),
    'workflow.id': workflow.id,
  };
  for (const input of workflow.inputs ?? []) {
    if (input.default !== undefined) vars[`input.${input.name}`] = input.default;
  }
  for (const [name, value] of Object.entries(inputs)) vars[`input.${name}`] = value;
  const visits = new Map<string, number>();
  const last = new Map<string, string>();
  // A feedback check is a row about a step, not one of its results; nor are
  // the questions a step asked and their answers.
  const language = languageOfMockResults(
    workflow,
    typeof run === 'string' ? undefined : run,
  );
  for (const r of priorResults.filter(
    (row) => row.status !== 'checked' && !isQuestionRow(row.status),
  )) {
    const keptBack = isKeptBack(r);
    if (keptBack) {
      // Not that of an earlier visit either: a text that needs it fails.
      for (const name of Object.keys(vars))
        if (name === `node.${r.nodeId}` || name.startsWith(`node.${r.nodeId}.`))
          Reflect.deleteProperty(vars, name);
      last.delete(r.nodeId);
    } else {
      vars[`node.${r.nodeId}`] = r.stdout;
      vars[`node.${r.nodeId}.output`] = r.stdout;
      last.set(r.nodeId, r.stdout);
    }
    vars[`node.${r.nodeId}.status`] = r.status;
    if (r.exitCode !== undefined) vars[`node.${r.nodeId}.exitCode`] = String(r.exitCode);
    for (const [part, text] of keptBack
      ? []
      : factParts(r.structuredJson, (one) => inResults(one, language)))
      vars[`node.${r.nodeId}.${part}`] = text;
    if (['succeeded', 'failed', 'approved', 'rejected'].includes(r.status))
      visits.set(r.nodeId, (visits.get(r.nodeId) ?? 0) + 1);
    try {
      const data = JSON.parse(r.structuredJson ?? '{}') as {
        severity?: unknown;
        ticket?: Record<string, unknown>;
        recordsKept?: Record<string, unknown>;
        invoicesChecked?: Record<string, unknown>;
      };
      Object.assign(vars, appVars(r.nodeId, appResult(r.structuredJson)?.values ?? {}));
      Object.assign(vars, reviewVars(r.nodeId, data));
      for (const [names, about] of [
        [RECORD_VALUES, data.recordsKept],
        [INVOICE_VALUES, data.invoicesChecked],
      ] as const)
        for (const name of names) {
          const value = about?.[name];
          if (typeof value === 'string' || typeof value === 'number')
            vars[`node.${r.nodeId}.${name}`] = linesInResults(String(value), language);
        }
      // Always set (mirrors the engine): a later clean visit replaces an
      // earlier finding, and no findings read as "" instead of an unknown variable.
      vars[`node.${r.nodeId}.severity`] =
        typeof data.severity === 'string' ? data.severity : '';
      if (r.status === 'succeeded' && data.ticket) {
        for (const field of ['key', 'title', 'description', 'status'])
          vars[`ticket.${field}`] =
            typeof data.ticket[field] === 'string' ? data.ticket[field] : '';
        vars['ticket.url'] =
          typeof data.ticket.browseUrl === 'string'
            ? data.ticket.browseUrl
            : typeof data.ticket.url === 'string'
              ? data.ticket.url
              : '';
        vars['ticket.acceptanceCriteria'] = Array.isArray(data.ticket.acceptanceCriteria)
          ? data.ticket.acceptanceCriteria
              .filter((item: unknown) => typeof item === 'string')
              .join('\n')
          : '';
      }
    } catch {
      /* Malformed metadata supplies no structured aliases. */
    }
    for (const name of unknownNames(r)) vars[name] = r.stdout;
  }
  for (const [id, count] of visits) vars[`node.${id}.visits`] = String(count);
  // Only of the last visit: an earlier one can have had other fields.
  for (const [id, text] of last)
    for (const [field, value] of resultFields(text))
      vars[`node.${id}.output.${field}`] = value;
  return vars;
}

let cached: Backend | null = null;

export function getBackend(): Backend {
  if (cached === null) {
    if (import.meta.env.VITE_PAIRED_RENDERER === '1')
      throw new Error('Choose a paired computer first.');
    cached = isTauri() ? new TauriBackend() : new MockBackend();
  }
  return cached;
}

/** Test hook: force a fresh mock backend. */
export function __setMockBackendForTests(): MockBackend {
  const mock = new MockBackend();
  cached = mock;
  return mock;
}

/** A feedback check or a second opinion, which is never a visit of its step. */
function isCheckOf(row: StoredNodeResult): boolean {
  const about = resultMetadata(row);
  return about.feedbackCheck !== undefined || about.secondOpinion !== undefined;
}

function mockDirectory(dir: string): string {
  const parts: string[] = [];
  for (const part of dir.replaceAll('\\', '/').split('/')) {
    if (!part || part === '.') continue;
    if (part === '..' && parts.length && parts.at(-1) !== '..') parts.pop();
    else if (part !== '..' || !dir.startsWith('/')) parts.push(part);
  }
  return `${dir.startsWith('/') ? '/' : ''}${parts.join('/')}`;
}
