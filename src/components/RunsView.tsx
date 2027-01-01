import { HelpMark } from './HelpMark';
import { WorkspaceLoader } from './WorkspaceLoader';
import { NestedRuns, StartedBy } from './NestedRuns';
import { RunTimeline } from './RunTimeline';
import { heldBy, isNestedRun, nestedProgress, readableOutput } from '../lib/nested';
import { insteadLine, noAnswerOf, standsInOf } from '../lib/no-answer';
import { draftOf } from '../lib/outlook';
import { WrittenReplyDraft } from './ReplyDraft';
import { unfinished } from '../lib/dashboard';
import { LiveBadge } from './LiveBadge';
import { RunFilesPanel } from './RunFiles';
import { UndoFiles } from './UndoFiles';
import { runFoldersLeaving } from '../lib/leaving-folders';
import { RunWorktree } from './RunWorktree';
import { RunFilters, RunSearchFooter, useRunSearch } from './RunSearch';
import { ChangeAnswer } from './ChangeAnswer';
import { DoAgain } from './DoAgain';
import { FactsChecked } from './FactsChecked';
import { FailedRun } from './FailedRun';
import { RecoveryDialog, SpendContinueDialog, UsageContinueDialog } from './RunControls';
import {
  isPractice,
  resultMetadata,
  type SpendPause,
  type UsagePause,
} from '../lib/run-controls';
import { opinionPart, opinionsIn, shortRound } from '../lib/second-opinion';
import { PHONE, useMedia } from '../lib/use-media';
import { changedSince, rehearsed } from '../lib/rehearsal';
import { RehearsalSummary, RehearsedStep } from './Rehearsal';
import './Rehearsal.css';
import { playbookField, successfulCommand } from '../lib/memory';
import { showStarted } from '../lib/go-on';
import { stepMeta, type Workflow, type WorkflowNode } from '../lib/workflow';
import {
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { getBackend, mayEdit, mayRefresh, mayRun, pairedBrowser } from '../lib/backend';
import type { FindingState, GroupedFinding } from '../lib/scheduler';
import { isMarkdown, addressPieces } from '../lib/markdown';
import { formatTime } from '../lib/time';
import {
  agentContextDetails,
  CLI_COST_EXPLANATION,
  estimatePlanCost,
  extractUsageHints,
  formatDurationMs,
  formatUsd,
  formatUsdExact,
  parsePlanShare,
  parsePlans,
  planCostGap,
  type PlanCost,
} from '../lib/usage';
import { planOf } from '../lib/plan';
import {
  answersSentText,
  isBookkeeping,
  practiceNote,
  reportFields,
  rawReport,
  reportMarkdown,
  reportPreview,
  reportResult,
  resultStepIds,
  runProgress,
  runReport,
  sharedReportText,
  SHORT_TEXT,
  shortResult,
  stepCounts,
  looksAgain,
  rowLabel,
  stepName,
  stepNumbers,
  stepStatusText,
  waitsBelow,
  stepsDone,
} from '../lib/run-report';
import { digestOf, summarizeStep, type StepSummary } from '../lib/step-summary';
import { reportIn } from '../lib/fact-check';
import type { RunFeedback } from '../lib/feedback';
import {
  FeedbackComposer,
  FeedbackList,
  FeedbackPauseDialog,
  FeedbackSummary,
} from './StepFeedback';
import { useAppStore } from '../store';
import { MarkdownText, openClickedLink } from './Markdown';
import { Modal } from './Modal';
import { CopyButton } from './CopyButton';
import { confirmDialog } from './ConfirmDialog';
import { CloseButton } from './CloseButton';
import { Icon } from './Icon';
import { MenuButton } from './Menu';
import { Notice, useNoticeMessage } from './Notice';
import { RunMemoryChip } from './RememberRun';
import { RunAgain, RunConversation, RunMore } from './RunActions';
import { ShareReportDialog } from './SharedReports';
import { SentToAi } from './AiTexts';
import { PermissionDenials } from './PermissionDenials';
import { permissionDeniedFrom } from '../lib/permissions';
import { isOnce } from '../lib/do-once';
import { statusWords } from '../lib/run-status';
import { errorMessage } from '../lib/errors';
import { endingOf } from '../lib/failure-help';
import {
  countAgentAttempts,
  reportedSpend,
  supersededByCorrections,
} from '../lib/run-controls';
import {
  allowedRounds,
  answersOf,
  ANSWERED,
  ASKING,
  isQuestionRow,
  pendingQuestions,
  asksAboutOpinions,
  roundOf,
} from '../lib/questions';
import { OpinionDecision, OpinionsView } from './SecondOpinion';
import { AskedQuestions, QuestionsPanel } from './StepQuestions';
import { ApprovalDecision } from './ApprovalDecision';
import { RunCorrections } from './CorrectionOffer';
import { RunProof } from './RunProof';
import { RunSent } from './SentActions';
import { RunInvoices } from './InvoiceResults';
import { RunRecords } from './WaitingRecords';
import { StandingNote } from './ApprovalOffer';
import { standingOf } from '../lib/standing';
import type { StoredNodeResult, StoredRun } from '../lib/workflow';

/** The UTC day a timestamp falls on, or '' when it does not parse. */
function utcDay(iso: string): string {
  const time = Date.parse(iso);
  return Number.isFinite(time) ? new Date(time).toISOString().slice(0, 10) : '';
}

/** One word for a run that sent and changed nothing. Its page says whether the
 * results were made up too. */
function PracticePill({ run }: { run: StoredRun }): React.JSX.Element | null {
  if (!isPractice(run)) return null;
  return <span className="status-pill status-paused">REHEARSAL</span>;
}

/** This run's part of its day on the user's plans, once the run has finished. */
function useRunPlanCost(
  run: StoredRun,
): { cost: PlanCost; plansEntered: boolean } | null {
  const finished = run.status !== 'running' && run.status !== 'paused';
  const dry = run.execution?.options.dryRun === true;
  // Other runs started the same UTC day share its fee, so a run starting or
  // finishing that day changes this run's part.
  const day = utcDay(run.startedAt);
  const sameDay = useAppStore((s) =>
    s.runs
      .filter((other) => utcDay(other.startedAt) === day)
      .map((other) => `${other.id}:${other.status}`)
      .sort()
      .join(','),
  );
  const key = `${run.id}:${run.status}:${sameDay}`;
  const [state, setState] = useState<{
    runId: string;
    cost: PlanCost;
    plansEntered: boolean;
  } | null>(null);
  useEffect(() => {
    const started = new Date(run.startedAt);
    if (!finished || dry || Number.isNaN(started.getTime())) return;
    // A plan's daily fee is split with everything else that ran that UTC day.
    const day = started.toISOString().slice(0, 10);
    const next = new Date(`${day}T00:00:00.000Z`);
    next.setUTCDate(next.getUTCDate() + 1);
    let alive = true;
    const backend = getBackend();
    void Promise.all([
      backend.getSetting('usage.plans'),
      backend.getSetting('usage.planShare'),
      backend.usageSummary({
        from: `${day}T00:00:00.000Z`,
        to: next.toISOString(),
        runIds: [run.id],
      }),
    ])
      .then(([plansRaw, shareRaw, summary]) => {
        if (!alive) return;
        const plans = parsePlans(plansRaw);
        setState({
          runId: run.id,
          cost: estimatePlanCost(summary.providerDays, plans, parsePlanShare(shareRaw)),
          plansEntered: Object.keys(plans).length > 0,
        });
      })
      .catch(() => {
        // The API value still shows; the plan figure is an extra.
      });
    return () => {
      alive = false;
    };
  }, [key, finished, dry, run.id, run.startedAt]);
  // While a newer figure loads, keep showing this run's last one.
  return state?.runId === run.id ? state : null;
}

/** Elapsed wall time of a run, live while it runs. */
function runElapsed(run: StoredRun, now: number): string {
  const start = Date.parse(run.startedAt);
  const live = run.status === 'running' || run.status === 'paused';
  const end = live ? now : Date.parse(run.finishedAt ?? '');
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return '';
  return end === start ? '0s' : formatDurationMs(end - start);
}

/** The run at a glance: when, how long, how many steps, and what it cost. */
function RunFacts({
  run,
  results,
  workflow,
  countingWorkflow,
  now,
}: {
  run: StoredRun;
  results: StoredNodeResult[];
  workflow: Workflow | null;
  /** The workflow when it describes every recorded step; the bar counts by it. */
  countingWorkflow: Workflow | null;
  now: number;
}): React.JSX.Element {
  const setView = useAppStore((s) => s.setView);
  const saved = useAppStore((s) => s.workflows).find((w) => w.id === run.workflowId);
  const dry = run.execution?.options.dryRun === true;
  const live = run.status === 'running' || run.status === 'paused';
  const limit = run.execution?.resolvedLimits?.maxAgentAttempts;
  const consumed =
    run.execution?.consumedAgentAttempts ??
    (workflow ? countAgentAttempts(workflow, results) : 0);
  const spend = workflow ? reportedSpend(workflow, results, dry) : null;
  const planCost = useRunPlanCost(run);
  // The same steps the progress bar counts (no Start or End, each step by its
  // latest result), so the header and the bar never disagree.
  const progress = countingWorkflow
    ? runProgress(countingWorkflow, results, run.status === 'paused')
    : null;
  const counts =
    progress !== null
      ? {
          total: progress.total,
          skipped: progress.skipped,
          failed: progress.failed,
          rejected: progress.rejected,
          cancelled: progress.cancelled,
        }
      : stepCounts(
          results,
          new Set(
            // Today's workflow still tells Start and End apart when the run's
            // own definition could not be read.
            (workflow ?? saved?.definition)?.nodes
              .filter((n) => n.type === 'start' || n.type === 'end')
              .map((n) => n.id),
          ),
        );
  const elapsed = runElapsed(run, now);
  const costUsd = planCost?.plansEntered === true ? planCost.cost.totalUsd : null;
  return (
    <dl className="run-facts">
      <div>
        <dt>Started</dt>
        <dd title={run.startedAt}>{formatTime(run.startedAt)}</dd>
      </div>
      {run.execution?.startedBy !== undefined && (
        <div>
          <dt>Started by</dt>
          <dd
            dir="auto"
            style={{ overflowWrap: 'anywhere' }}
            title="Another AI started it. The app gave this name itself."
          >
            {run.execution.startedBy.app}
          </dd>
        </div>
      )}
      {elapsed !== '' && (
        <div>
          <dt>{live ? 'Running for' : 'Took'}</dt>
          <dd>{elapsed}</dd>
        </div>
      )}
      <div>
        <dt>Steps</dt>
        <dd>
          {String(counts.total)}
          {counts.skipped > 0 && <> · {String(counts.skipped)} skipped</>}
          {counts.failed > 0 && <> · {String(counts.failed)} failed</>}
          {counts.rejected > 0 && <> · {String(counts.rejected)} rejected</>}
          {counts.cancelled > 0 && <> · {String(counts.cancelled)} cancelled</>}
        </dd>
      </div>
      {run.execution?.file !== undefined && !isOnce(run) && (
        <div>
          <dt>Workflow file</dt>
          <dd style={{ overflowWrap: 'anywhere' }}>{run.execution.file.path}</dd>
        </div>
      )}
      <div>
        <dt>AI attempts</dt>
        <dd>
          {limit === undefined
            ? String(consumed)
            : `${String(consumed)} of ${String(limit)}`}
          {run.execution?.usagePause !== undefined && ' · paused at your limit'}
          {run.status === 'paused' &&
            run.execution?.questionsPause !== undefined &&
            ' · waiting for your answers'}
        </dd>
      </div>
      {dry ? (
        <div>
          <dt>Cost</dt>
          <dd>Simulated, no real usage</dd>
        </div>
      ) : (
        <>
          {costUsd !== null && planCost !== null && (
            <div>
              <dt>Cost on your plans</dt>
              <dd
                title={`${formatUsdExact(costUsd)}: this run's part of each plan's daily fee, split by agent time with everything else that ran that day.${planCost.cost.complete ? '' : ` Partial: ${planCostGap(planCost.cost) ?? ''}.`}`}
              >
                ≈ {formatUsd(costUsd)}
                {!planCost.cost.complete && (
                  <span className="coverage-flag"> partial</span>
                )}
              </dd>
            </div>
          )}
          {spend !== null && spend.reportedAttempts > 0 && (
            <div>
              <dt>API value</dt>
              <dd title={formatUsdExact(spend.reportedUsd)}>
                {formatUsd(spend.reportedUsd)}
                {spend.unknownAttempts > 0 && (
                  <> · {String(spend.unknownAttempts)} unknown</>
                )}
                {costUsd === null && planCost?.plansEntered === true && (
                  <span className="fact-note">
                    {planCostGap(planCost.cost) ?? 'No plan applies to this run.'}
                  </span>
                )}
                {costUsd === null && planCost !== null && !planCost.plansEntered && (
                  <span className="fact-note">
                    Not your bill when you have a plan.{' '}
                    <button
                      className="btn btn-ghost btn-inline"
                      onClick={() => setView('usage')}
                    >
                      Set your plans
                    </button>
                  </span>
                )}
              </dd>
            </div>
          )}
        </>
      )}
      <div>
        <dt>Run ID</dt>
        <dd className="run-header-id">{run.id}</dd>
      </div>
    </dl>
  );
}

/** Where the run stands, and which steps are running now. */
function RunProgressLine({
  run,
  workflow,
  results,
}: {
  run: StoredRun;
  workflow: Workflow;
  results: StoredNodeResult[];
}): React.JSX.Element | null {
  const progress = runProgress(workflow, results, run.status === 'paused');
  if (progress.total === 0) return null;
  const live = run.status === 'running' || run.status === 'paused';
  // The facts above say it all when every step is done.
  if (run.status === 'succeeded' && progress.done === progress.total) return null;
  const parts = [
    stepsDone(progress.done, progress.total),
    progress.failed > 0 ? `${String(progress.failed)} failed` : '',
    progress.rejected > 0 ? `${String(progress.rejected)} rejected` : '',
    progress.cancelled > 0 ? `${String(progress.cancelled)} cancelled` : '',
    progress.skipped > 0 ? `${String(progress.skipped)} skipped` : '',
    live && progress.toGo > 0 ? `${String(progress.toGo)} still to run` : '',
  ].filter((part) => part !== '');
  const stopped = progress.failed + progress.rejected + progress.cancelled;
  const finished = progress.done + stopped + progress.skipped;
  const percent = Math.round((finished / progress.total) * 100);
  const share = (count: number): string => `${String((count / progress.total) * 100)}%`;
  const active = live ? progress.running.length + progress.waiting.length : 0;
  return (
    <div className={`run-progress${live ? ' is-live' : ''}`}>
      <div className="run-progress-head">
        {/* A failed run is not "100%". */}
        {live && <span className="run-progress-percent">{String(percent)}%</span>}
        <p className="run-progress-text">{parts.join(' · ')}</p>
      </div>
      <div
        className="run-progress-bar"
        role="progressbar"
        aria-label="Steps finished"
        aria-valuemin={0}
        aria-valuemax={progress.total}
        aria-valuenow={finished}
        aria-valuetext={`${String(finished)} of ${String(progress.total)} steps finished`}
      >
        {progress.done > 0 && (
          <span className="seg seg-done" style={{ width: share(progress.done) }} />
        )}
        {stopped > 0 && (
          <span className="seg seg-failed" style={{ width: share(stopped) }} />
        )}
        {progress.skipped > 0 && (
          <span className="seg seg-skipped" style={{ width: share(progress.skipped) }} />
        )}
        {active > 0 && (
          <span className="seg seg-active" style={{ width: share(active) }} />
        )}
      </div>
      {/* One polite region for the whole run, so parallel steps do not each announce. */}
      <p className="run-progress-now" aria-live="polite">
        {live && progress.running.length > 0
          ? `Running now${progress.running.length > 1 ? ' in parallel' : ''}: ${progress.running.join(', ')}`
          : ''}
        {live && progress.waiting.length > 0
          ? `${progress.running.length > 0 ? ' · ' : ''}Waiting for: ${progress.waiting.join(', ')}`
          : ''}
      </p>
    </div>
  );
}

/** A step's purpose, what it is doing now and what it achieved. */
function StepSummaryView({
  summary,
}: {
  summary: StepSummary;
}): React.JSX.Element | null {
  const { purpose, doing, facts, agentNote } = summary;
  if (purpose === '' && doing === null && facts.length === 0 && agentNote === null)
    return null;
  return (
    <div className="step-summary">
      {purpose !== '' && <p className="step-purpose">{purpose}</p>}
      {doing !== null && (
        <p className="step-doing">
          <span className="live-dot" aria-hidden="true" /> {doing}
        </p>
      )}
      {agentNote !== null && (
        <p className="step-agent-note">
          <span className="field-hint">The AI says:</span> {agentNote}
        </p>
      )}
      {facts.length > 0 && (
        <ul className="step-facts">
          {facts.map((fact, index) => (
            <li
              key={`${fact.kind}-${String(index)}`}
              className={`step-fact tone-${fact.tone}`}
            >
              {fact.detail !== undefined && fact.detail.length > 0 ? (
                <details>
                  <summary>{fact.text}</summary>
                  <ul className="step-fact-detail">
                    {fact.detail.map((line, at) => (
                      <li key={`${String(at)}-${line}`}>{line}</li>
                    ))}
                  </ul>
                </details>
              ) : (
                fact.text
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Keep terminal output exact. Only link plain web addresses, with the
 * same confirmation as the Markdown viewer. Never infer success from a URL. */
function ReportText({ text }: { text: string }): React.JSX.Element {
  return (
    <span className="report-prose" onClick={openClickedLink}>
      {addressPieces(text).map((piece, index) =>
        index % 2 === 0 ? (
          piece
        ) : (
          <a key={index} href={piece} rel="noopener noreferrer">
            {piece}
          </a>
        ),
      )}
    </span>
  );
}

/** A report: leading `Key: value` lines as a list, the rest as formatted text. */
function ReportBody({ text }: { text: string }): React.JSX.Element {
  // Formatted fields/links are for ordinary prose. Preserve machine output,
  // command traces and very large logs without building a tree of anchors.
  if (rawReport(text))
    return (
      <div dir="auto" className="log-block">
        {text}
      </div>
    );
  const { fields, rest } = reportFields(text);
  return (
    <>
      {fields.length > 0 && (
        <dl className="report-fields">
          {fields.map((field, index) => (
            <div key={`${field.key}-${String(index)}`}>
              <dt dir="auto">{field.key}</dt>
              <dd
                className={field.value.includes('\n') ? 'report-field-lines' : undefined}
              >
                {field.value === '' ? '—' : <ReportText text={field.value} />}
              </dd>
            </div>
          ))}
        </dl>
      )}
      {rest !== '' &&
        (isMarkdown(rest) ? <MarkdownText text={rest} /> : <ReportText text={rest} />)}
    </>
  );
}

/** A bounded output viewport follows live text until the reader scrolls up. */
function OutputBlock({
  text,
  label,
  step,
  defaultOpen,
  expanded,
  onToggle,
  rich,
  live = false,
}: {
  text: string;
  label: string;
  /** Every step has its own outputs; the number tells their names apart. */
  step: number;
  defaultOpen: boolean;
  expanded: boolean | undefined;
  onToggle: () => void;
  rich?: boolean;
  live?: boolean;
}): React.JSX.Element | null {
  const viewport = useRef<HTMLDivElement>(null);
  const wasOpen = useRef(false);
  const wasLive = useRef(live);
  const [following, setFollowing] = useState(true);
  const lines = text.split('\n');
  const collapsible = lines.length > 12 || text.length > 1200;
  const open = !collapsible || (expanded ?? defaultOpen);
  useLayoutEffect(() => {
    const justOpened = open && !wasOpen.current;
    const streamUpdated = live || wasLive.current;
    wasOpen.current = open;
    wasLive.current = live;
    if (!open || !viewport.current) return;
    if (justOpened || (streamUpdated && following)) {
      viewport.current.scrollTop = viewport.current.scrollHeight;
      if (justOpened) setFollowing(true);
    }
  }, [text, open, live, following]);
  // Runs draws every step again each second while something works.
  const formatted = useMemo(() => rich === true && isMarkdown(text), [rich, text]);
  if (text === '') return null;
  const shown = open ? text : lines.slice(0, 8).join('\n').slice(0, 1200) + '\n…';
  const where = `step ${String(step)}`;
  return (
    <div className="run-output">
      <div
        ref={viewport}
        className="run-output-scroll"
        role="region"
        aria-label={`${label}, ${where}`}
        tabIndex={0}
        onScroll={(event) => {
          if (!open) return;
          const el = event.currentTarget;
          setFollowing(el.scrollHeight - el.scrollTop - el.clientHeight < 32);
        }}
      >
        {formatted ? (
          <MarkdownText text={shown} allowRaw={open} />
        ) : (
          <div dir="auto" className="log-block">
            {shown}
          </div>
        )}
      </div>
      {collapsible && (
        <button
          className="btn btn-ghost output-toggle"
          aria-expanded={open}
          aria-label={`${open ? 'Collapse' : 'Show full output of'} ${label}, ${where}`}
          onClick={onToggle}
        >
          {open ? 'Collapse ▲' : 'Show full output ▼'}
        </button>
      )}
      {open && !following && (
        <button
          className="btn btn-ghost output-toggle"
          aria-label={`${live ? 'Follow' : 'Jump to'} latest ${label}, ${where}`}
          onClick={() => {
            setFollowing(true);
            if (viewport.current)
              viewport.current.scrollTop = viewport.current.scrollHeight;
          }}
        >
          {live ? 'Follow latest ↓' : 'Jump to latest ↓'}
        </button>
      )}
    </div>
  );
}

type Steps = ReadonlyMap<string, WorkflowNode>;

/** `node-1a2b (Fast review)` with the name of the step instead of its id. */
function reviewerName(source: string, steps: Steps): string {
  for (const [id, step] of steps)
    if (source === id || source.startsWith(`${id} (`))
      return `${stepName(id, step)}${source.slice(id.length)}`;
  return source;
}

function ReviewFindings({
  findings,
  steps,
}: {
  findings: GroupedFinding[];
  steps: Steps;
}): React.JSX.Element | null {
  if (findings.length === 0) return null;
  return (
    <details className="run-findings" aria-label="Review findings" open>
      <summary>Findings ({findings.length})</summary>
      {findings.map((g) => (
        <article key={g.finding.fingerprint} className="tool-card finding-card">
          <div className="finding-head">
            <span className="status-pill status-paused">{g.finding.severity}</span>
            <strong dir="auto">{g.finding.title.replace(/^#{1,4}\s*/, '')}</strong>
          </div>
          <p className="finding-source field-hint">
            {g.finding.file && (
              <span>
                {g.finding.file}
                {g.finding.lineStart !== undefined
                  ? `:${String(g.finding.lineStart)}`
                  : ''}{' '}
                ·{' '}
              </span>
            )}
            Reported by {g.sources.map((one) => reviewerName(one, steps)).join(', ')}
          </p>
          {g.finding.explanation !== '' && (
            <MarkdownText text={g.finding.explanation} allowRaw={false} />
          )}
          {g.finding.suggestedFix && (
            <div className="finding-fix">
              <strong>Suggested fix</strong>
              <MarkdownText text={g.finding.suggestedFix} allowRaw={false} />
            </div>
          )}
        </article>
      ))}
    </details>
  );
}

const FINDING_STATES: Record<FindingState, string> = {
  fixed: 'Fixed',
  stillOpen: 'Still open',
  new: 'New',
  reintroduced: 'Reintroduced',
};

function ReviewRounds({
  findings,
  steps,
}: {
  findings: GroupedFinding[];
  steps: Steps;
}): React.JSX.Element | null {
  const history = findings.flatMap((group) => group.history ?? []);
  if (history.length === 0) return null;
  const summary = Object.entries(FINDING_STATES)
    .map(
      ([state, label]) =>
        `${String(history.filter((entry) => entry.state === state).length)} ${label.toLowerCase()}`,
    )
    .join(' · ');
  return (
    <details className="run-findings review-rounds" aria-label="Review rounds">
      <summary>
        Review rounds <span className="field-hint">{summary}</span>
      </summary>
      <p className="field-hint">
        Compared per reviewer. Fixed means the finding was absent from that reviewer’s
        latest completed visit.
      </p>
      {history.map((entry) => {
        const last = entry.occurrences.at(-1);
        if (last === undefined) return null;
        return (
          <details key={entry.id} className="tool-card finding-card">
            <summary>
              <strong dir="auto">{last.finding.title}</strong> ·{' '}
              {FINDING_STATES[entry.state]} ·{' '}
              {entry.previousSeverity === undefined
                ? last.finding.severity
                : `${entry.previousSeverity} → ${last.finding.severity}`}
            </summary>
            <p dir="auto" className="field-hint">
              {reviewerName(last.finding.source, steps)}
            </p>
            <ol className="review-occurrences" aria-label="Reported visits">
              {entry.occurrences.map((occurrence) => (
                <li key={occurrence.resultId}>
                  <a href={`#run-result-${String(occurrence.resultId)}`}>
                    Visit {occurrence.visit}
                  </a>
                  {' · '}
                  {occurrence.finding.severity}
                  {occurrence.finding.file &&
                    ` · ${occurrence.finding.file}${occurrence.finding.lineStart === undefined ? '' : `:${String(occurrence.finding.lineStart)}`}`}
                  {occurrence.finding.explanation && (
                    <MarkdownText
                      text={occurrence.finding.explanation}
                      allowRaw={false}
                    />
                  )}
                </li>
              ))}
            </ol>
          </details>
        );
      })}
    </details>
  );
}

/** A run that works longer than this is asked about before it is cancelled. */
const ASK_BEFORE_CANCEL_MS = 2 * 60_000;

const usageHints = new WeakMap<StoredNodeResult, string[]>();
/** What a step says about its usage. The whole output is read for it, so once
 * for each result: the steps are drawn again each second while a run works. */
function usageHintsOf(row: StoredNodeResult): string[] {
  const found = usageHints.get(row) ?? extractUsageHints(row.stdout, row.stderr);
  usageHints.set(row, found);
  return found;
}

export function RunsView(): React.JSX.Element {
  const runs = useAppStore((s) => s.runs);
  const activeRunId = useAppStore((s) => s.activeRunId);
  const selectRun = useAppStore((s) => s.selectRun);
  const openRunInRuns = useAppStore((s) => s.openRunInRuns);
  const runResults = useAppStore((s) => s.runResults);
  const resultStatus = useAppStore((s) =>
    s.activeRunId === null ? undefined : s.runResultStatus[s.activeRunId],
  );
  const refreshRuns = useAppStore((s) => s.refreshRuns);
  const pending = useRef(new Set<string>());
  // Only coalesce reads for the same desktop connection. A previous
  // session can still be draining its last cached read during reconnect.
  const refreshBusy = useRef<
    ReturnType<typeof useAppStore.getState>['pairedConnection'] | undefined
  >(undefined);
  const mounted = useRef(false);
  const [pendingRuns, setPendingRuns] = useState<string[]>([]);
  const [snapshot, setSnapshot] = useState<{
    runId: string;
    workflow: Workflow | null;
    /** The request failed: counts fall back to rows, the report stays hidden. */
    failed?: boolean;
  } | null>(null);
  const [memoryBusy, setMemoryBusy] = useState(false);
  const [recoveryId, setRecoveryId] = useState<string | null>(null);
  const [spendDecision, setSpendDecision] = useState<{
    runId: string;
    pause: SpendPause;
  } | null>(null);
  const [usageDecision, setUsageDecision] = useState<{
    runId: string;
    pause: UsagePause;
  } | null>(null);
  const [memoryMessage, setMemoryMessage, , memoryMessageEvent] =
    useNoticeMessage('info');
  // Keyed by run and node, so a choice made in one run is not preselected in another.
  const [memoryFields, setMemoryFields] = useState<Record<string, string>>({});
  const memoryKey = (runId: string, nodeId: string): string => `${runId}\u0000${nodeId}`;
  const [actionError, setActionError, , actionErrorEvent] = useNoticeMessage('error');
  const [now, setNow] = useState(() => Date.now());
  const workflows = useAppStore((s) => s.workflows);

  const connection = useAppStore((s) => s.pairedConnection);
  const offline = connection?.online === false;
  const runsCurrent = useAppStore((s) => s.runsCurrent);
  const confirmedRunId = useAppStore((s) => s.confirmedRunId);
  const broughtRuns = useAppStore((s) => s.broughtRuns);
  const stale = (run: StoredRun): boolean => !runsCurrent && unfinished(run);
  const activeRun = runs.find((r) => r.id === activeRunId) ?? null;
  const [unavailable, setUnavailable] = useState<string | null>(null);
  // An older run that is still loading: updates must not take its place.
  const opening = useRef<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const detailsRef = useRef<HTMLDivElement>(null);
  const opened = activeRun?.id;
  useEffect(() => {
    // A phone replaces the list with the run, and with it the focused row.
    if (opened !== undefined && document.activeElement === document.body)
      detailsRef.current?.focus({ preventScroll: true });
  }, [opened]);
  // A run below, or the one that started this one, whose link was followed. The
  // details keep the keyboard then: the button that was pressed is gone there.
  const followed = useRef<string | null>(null);
  // Runs that were not there any more when their link was followed.
  const [gone, setGone] = useState<ReadonlySet<string>>(new Set());
  const openDetails = async (id: string): Promise<void> => {
    const from = useAppStore.getState().activeRunId;
    opening.current = id;
    try {
      // An older run from a search is not in the recent list yet.
      if (runs.some((run) => run.id === id)) await selectRun(id);
      else await openRunInRuns(id);
    } catch (err: unknown) {
      const active = (): string | null => useAppStore.getState().activeRunId;
      if (active() === id) {
        if (!mounted.current) return;
        setUnavailable(id);
        setActionError(errorMessage(err));
        return;
      }
      // It never opened, so the run it was opened from has to say why.
      const missing = await getBackend()
        .getRun(id)
        .then(
          (run) => run === null,
          () => false,
        );
      if (!mounted.current || active() !== from || opening.current !== id) return;
      setActionError(
        missing
          ? 'That run is not there any more. It may have been deleted.'
          : errorMessage(err),
      );
      if (missing) setGone((ids) => new Set(ids).add(id));
      if (followed.current === id) detailsRef.current?.focus({ preventScroll: true });
      followed.current = null;
    } finally {
      if (opening.current === id) opening.current = null;
    }
  };
  const openRelated = (id: string): void => {
    followed.current = id;
    void openDetails(id);
  };
  useEffect(() => {
    if (followed.current !== null && followed.current === activeRunId)
      detailsRef.current?.focus();
    followed.current = null;
  }, [activeRunId]);
  const heldByRun = activeRun === null ? null : heldBy(activeRun);
  const detailsReady =
    activeRun !== null &&
    snapshot?.runId === activeRun.id &&
    runResults[activeRun.id] !== undefined;
  const results = activeRunId !== null ? (runResults[activeRunId] ?? []) : [];
  // The sidebar can refresh the run list before the detail poll fetches the
  // last steps. An earlier command's output is not the completed report.
  const finished =
    activeRun !== null &&
    (activeRun.status === 'succeeded' ||
      activeRun.status === 'failed' ||
      activeRun.status === 'cancelled');
  const updatingFinalSteps = finished && resultStatus !== activeRun.status;
  // A new run list cannot confirm the steps or approval of an older session.
  const unconfirmed =
    connection !== null &&
    activeRun !== null &&
    (unfinished(activeRun)
      ? !runsCurrent || confirmedRunId !== activeRun.id
      : (offline && (!detailsReady || updatingFinalSteps)) ||
        (updatingFinalSteps &&
          resultStatus !== undefined &&
          confirmedRunId !== activeRun.id));
  const waitingForSteps =
    connection !== null && activeRun !== null && resultStatus !== activeRun.status;
  const holdActions = unconfirmed || waitingForSteps;
  // Steps of this connection stay in view while newer ones are late.
  const late =
    unconfirmed &&
    runResults[activeRun.id] !== undefined &&
    broughtRuns.ids.includes(activeRun.id) &&
    broughtRuns.connection === connection;
  const pendingApproval = [...results].reverse().find((r) => r.status === 'paused');
  // AI steps waiting for the person's answers (v0.5.3).
  const waitingQuestions =
    activeRun !== null &&
    (activeRun.status === 'running' || activeRun.status === 'paused')
      ? pendingQuestions(results)
      : [];
  const questionsPaused = activeRun?.execution?.questionsPause !== undefined;
  const approvalWaits =
    activeRun?.status === 'paused' &&
    activeRun.execution?.spendPause === undefined &&
    activeRun.execution?.usagePause === undefined &&
    activeRun.execution?.feedback?.pause === undefined &&
    heldBy(activeRun) === null &&
    !questionsPaused;
  const runWorkflow = snapshot?.runId === activeRunId ? snapshot.workflow : null;
  const planned = useMemo(
    () => (runWorkflow === null ? undefined : planOf(runWorkflow).numbers),
    [runWorkflow],
  );
  const stepNumber = stepNumbers(results, runWorkflow, planned);
  const ending = endingOf(runWorkflow, results);
  const nodesById = useMemo(
    () => new Map(runWorkflow?.nodes.map((n) => [n.id, n])),
    [runWorkflow],
  );
  // Index once per refresh. Every previously completed step is still mounted
  // when another branch streams output or the elapsed clock advances.
  const lastResult = new Map<string, number>();
  const lastWorkingResult = new Map<string, number>();
  for (const row of results) {
    lastResult.set(row.nodeId, row.id);
    if (!isBookkeeping(row) && !isQuestionRow(row.status))
      lastWorkingResult.set(row.nodeId, row.id);
  }
  // A later round asks again for these, so an open question before it is old.
  const askedAgain = supersededByCorrections(results);
  // Runs from before snapshots fall back to today's workflow, which may no
  // longer hold every step they ran: count those by their recorded rows.
  const countingWorkflow =
    runWorkflow !== null &&
    results.every(
      (row) => isBookkeeping(row) || row.nodeId === 'run' || nodesById.has(row.nodeId),
    )
      ? runWorkflow
      : null;
  // A deleted workflow keeps the name saved with its run.
  const workflowName =
    workflows.find((w) => w.id === activeRun?.workflowId)?.name ??
    runWorkflow?.name ??
    activeRun?.workflowId ??
    '';
  const profiles = useAppStore((s) => s.profiles);

  const profileForNode = (nodeId: string, checker?: string): string | null => {
    const node = nodesById.get(nodeId);
    if (node?.type !== 'agent') return null;
    const profileId = checker ?? node.config.agentProfileId ?? '';
    const profile = profiles.find((p) => p.id === profileId);
    if (profile !== undefined) return `${profile.name} (${profile.adapter})`;
    if (profileId !== '') return 'an AI that is not there any more';
    return 'no AI chosen';
  };

  const nodeFor = (nodeId: string): { label: string; type: string } | null => {
    const node = nodesById.get(nodeId);
    if (node === undefined) return null;
    return {
      label: node.label?.trim() || stepMeta(node).label,
      type: node.type,
    };
  };

  useEffect(() => {
    if (!activeRunId || offline) return;
    let cancelled = false;
    void getBackend()
      .getRunWorkflow(activeRunId)
      .then((workflow) => {
        if (!cancelled) setSnapshot({ runId: activeRunId, workflow });
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        // Counted by its recorded rows instead of waiting forever.
        setSnapshot({ runId: activeRunId, workflow: null, failed: true });
        setActionError(errorMessage(error));
      });
    return () => {
      cancelled = true;
    };
  }, [activeRunId, offline, setActionError]);
  const promoteCommand = (
    runId: string,
    nodeId: string,
    suggested: NonNullable<ReturnType<typeof playbookField>>,
  ): void => {
    setMemoryBusy(true);
    setMemoryMessage(null);
    const field = memoryFields[memoryKey(runId, nodeId)] ?? suggested;
    void (async () => {
      const backend = getBackend();
      const [run, workflow] = await Promise.all([
        backend.getRun(runId),
        backend.getRunWorkflow(runId),
      ]);
      const recorded = await backend.getRunResults(runId);
      if (!workflow || run?.status !== 'succeeded' || isPractice(run))
        throw new Error('Only commands from a successful run can be promoted.');
      const result = [...recorded].reverse().find((r) => r.nodeId === nodeId);
      if (result && resultMetadata(result).reusedFrom !== undefined)
        throw new Error('Reused output cannot be promoted as a newly verified command.');
      const node = workflow.nodes.find((n) => n.id === nodeId);
      const repoDir = workflow.defaults?.repoDir || node?.config.workingDir;
      if (!repoDir)
        throw new Error(
          'Set a repository directory in this run workflow before saving project knowledge.',
        );
      const command = successfulCommand(
        workflow,
        nodeId,
        result?.status ?? '',
        run.inputs ?? {},
      );
      await backend.saveProjectPreference(
        repoDir,
        field,
        command,
        `Verified by successful run ${runId}, step “${stepName(nodeId, node)}”. Saved explicitly by the user.`,
      );
      await useAppStore.getState().refreshLibrary();
      setMemoryMessage('Saved verified command to the project playbook.');
    })()
      .catch((error: unknown) => setActionError(errorMessage(error)))
      .finally(() => setMemoryBusy(false));
  };

  /** Reload the run list and the selected run's results. Polling skips a
   * finished selected run whose final results are already cached, so other
   * active runs do not make it reload; its terminal transition still fetches
   * the final results once (the cached status no longer matches). */
  const refreshRunData = useCallback(
    async (options?: { poll?: boolean }): Promise<void> => {
      const initial = useAppStore.getState().pairedConnection;
      if (refreshBusy.current === initial) return;
      refreshBusy.current = initial;
      try {
        await refreshRuns();
        if (
          !mounted.current ||
          initial !== useAppStore.getState().pairedConnection ||
          initial?.online === false
        )
          return;
        const state = useAppStore.getState();
        const selected = state.activeRunId;
        if (selected === null) return;
        const status = state.runs.find((r) => r.id === selected)?.status;
        const settled =
          status !== undefined &&
          status !== 'running' &&
          status !== 'paused' &&
          state.runResultStatus[selected] === status &&
          state.runResults[selected] !== undefined;
        if (options?.poll === true && settled) return;
        if (opening.current !== null) return;
        await selectRun(selected);
      } catch (error: unknown) {
        if (
          mounted.current &&
          initial === useAppStore.getState().pairedConnection &&
          initial?.online !== false
        ) {
          setUnavailable(useAppStore.getState().activeRunId);
          setActionError(errorMessage(error));
        }
      } finally {
        if (refreshBusy.current === initial) refreshBusy.current = undefined;
      }
    },
    [refreshRuns, selectRun, setActionError],
  );

  // Each navigation mounts this view again, including a return after a prior visit.
  useEffect(() => {
    mounted.current = true;
    void refreshRunData();
    return () => {
      mounted.current = false;
    };
  }, [refreshRunData, offline]);

  // Keep one timer, independent of changes to result/list object identities.
  // While nothing runs it still checks now and then, so a run a schedule or
  // watcher starts appears without pressing Refresh.
  const [slowUpdates, setSlowUpdates] = useState(false);
  const every =
    (updatingFinalSteps && (resultStatus === 'running' || resultStatus === 'paused')) ||
    runs.some((r) => r.status === 'running') ||
    results.some((r) => r.status === 'running')
      ? 1500
      : // Nothing moves in a run that waits for somebody.
        runs.some((r) => r.status === 'paused')
        ? 5000
        : 10_000;
  useEffect(() => {
    if (offline) return;
    let refreshed = 0;
    const timer = setInterval(() => {
      const browser = pairedBrowser();
      if (browser) setSlowUpdates((browser.refreshDelayMs?.() ?? 0) >= 60000);
      if (!mayRefresh(refreshed)) return;
      refreshed = Date.now();
      setNow(Date.now());
      void refreshRunData({ poll: true });
    }, every);
    const resume = (): void => {
      if (document.hidden) return;
      refreshed = Date.now();
      setNow(refreshed);
      void refreshRunData({ poll: true });
    };
    document.addEventListener('visibilitychange', resume);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', resume);
    };
  }, [offline, every, refreshRunData]);

  const actOnRun = async (
    runId: string,
    kind: 'decision' | 'cancel',
    action: () => Promise<unknown>,
  ): Promise<void> => {
    const state = useAppStore.getState();
    if (
      state.pairedConnection &&
      (!state.runsCurrent ||
        state.confirmedRunId !== runId ||
        state.runResultStatus[runId] !==
          state.runs.find((run) => run.id === runId)?.status)
    )
      return;
    const key = `${kind}:${runId}`;
    if (pending.current.has(key)) return;
    pending.current.add(key);
    setPendingRuns([...pending.current]);
    setActionError(null);
    try {
      await action();
      await refreshRuns();
      // Reload the run's steps, unless the reader has moved to another run.
      if (useAppStore.getState().activeRunId === runId) await selectRun(runId);
    } catch (error: unknown) {
      setActionError(errorMessage(error));
    } finally {
      pending.current.delete(key);
      setPendingRuns([...pending.current]);
    }
  };

  const cancel = async (run: StoredRun): Promise<void> => {
    // A run that only just started is quickly started again. One that waits for the
    // person, or that worked for a while, cannot be brought back by one more click.
    const worth =
      run.status === 'paused' ||
      Date.now() - new Date(run.startedAt).getTime() > ASK_BEFORE_CANCEL_MS;
    if (
      worth &&
      !(await confirmDialog({
        title: 'Cancel this run?',
        message:
          'What it did stays as it is, and the steps that are done keep their results. The other steps do not run.',
        confirmLabel: 'Cancel run',
        cancelLabel: 'Keep the run',
        danger: true,
      }))
    )
      return;
    await actOnRun(run.id, 'cancel', () => getBackend().cancelRun(run.id));
  };

  const [expandedOutputState, setExpandedOutputState] = useState<{
    runId: string | null;
    values: Record<string, boolean>;
  }>({ runId: null, values: {} });
  const expandedOutputs =
    expandedOutputState.runId === activeRunId ? expandedOutputState.values : {};
  const setAllOutputs = (open: boolean): void => {
    const next: Record<string, boolean> = {};
    for (const r of results) {
      next[`${String(r.id)}:out`] = open;
      next[`${String(r.id)}:err`] = open;
      next[`${String(r.id)}:details`] = open;
    }
    setExpandedOutputState({ runId: activeRunId, values: next });
  };
  const stepControls = results.length > 0 && (
    <div className="run-report-action-group">
      <button
        className="btn btn-ghost"
        onClick={() => {
          setAllOutputs(false);
        }}
        title="Collapse every step below; the report stays visible"
      >
        Collapse all steps
      </button>
      <button
        className="btn btn-ghost"
        onClick={() => {
          setAllOutputs(true);
        }}
      >
        Expand all steps
      </button>
    </div>
  );
  const [reportOpen, setReportOpen] = useState(false);
  const [sharing, setSharing] = useState<number | null>(null);
  const showRunOverlay = useAppStore((s) => s.showRunOverlay);
  const setView = useAppStore((s) => s.setView);
  const [findingsState, setFindingsState] = useState<{
    runId: string;
    findings: GroupedFinding[];
  } | null>(null);
  const findings = findingsState?.runId === activeRunId ? findingsState.findings : [];
  const [feedbackState, setFeedbackState] = useState<{
    runId: string;
    items: RunFeedback[];
  } | null>(null);
  const feedback = feedbackState?.runId === activeRunId ? feedbackState.items : [];
  // The result row whose feedback composer is open, per run.
  const [composer, setComposer] = useState<{ runId: string; resultId: number } | null>(
    null,
  );
  const [feedbackPauseOpen, setFeedbackPauseOpen] = useState(false);
  const findingsByResult = new Map<number, GroupedFinding[]>();
  const unassignedFindings: GroupedFinding[] = [];
  for (const finding of findings) {
    if (finding.sources.length === 0) continue;
    const sourceRows = new Set(finding.resultIds ?? []);
    for (const source of finding.resultIds === undefined ? finding.sources : []) {
      const row = [...results]
        .reverse()
        .find(
          (r) =>
            r.status === 'succeeded' &&
            (source === r.nodeId || source.startsWith(`${r.nodeId} (`)),
        );
      if (row) sourceRows.add(row.id);
    }
    if (sourceRows.size === 0) unassignedFindings.push(finding);
    for (const id of sourceRows) {
      findingsByResult.set(id, [...(findingsByResult.get(id) ?? []), finding]);
    }
  }

  // Findings follow the selected run's own results; other runs' cache updates
  // and unchanged polls keep the same array and do not refetch.
  const selectedResults = activeRunId !== null ? runResults[activeRunId] : undefined;
  useEffect(() => {
    if (activeRunId === null || selectedResults === undefined) return;
    let current = true;
    void getBackend()
      .getRunFindings(activeRunId)
      .then((next) => {
        if (current) setFindingsState({ runId: activeRunId, findings: next });
      })
      .catch(() => {
        // Keep findings already shown for this run; never show another run's.
        if (current)
          setFindingsState((previous) =>
            previous?.runId === activeRunId
              ? previous
              : { runId: activeRunId, findings: [] },
          );
      });
    return () => {
      current = false;
    };
  }, [activeRunId, selectedResults]);

  // Feedback follows the selected run's results, like findings. Only the
  // latest request counts: a slower, older answer never replaces it.
  const feedbackRequest = useRef(0);
  const loadFeedback = useCallback((runId: string): void => {
    feedbackRequest.current += 1;
    const request = feedbackRequest.current;
    void getBackend()
      .listRunFeedback(runId)
      .then((items) => {
        if (mounted.current && request === feedbackRequest.current)
          setFeedbackState({ runId, items });
      })
      .catch(() => {
        // Keep what is shown for this run.
      });
  }, []);
  useEffect(() => {
    if (activeRunId === null || selectedResults === undefined) return;
    loadFeedback(activeRunId);
  }, [activeRunId, selectedResults, loadFeedback]);

  const [message, setMessage, messageVariant, messageEvent] = useNoticeMessage();

  const rehearsal = activeRun?.execution?.options.rehearsal === true;
  // Files that were put back are no results any more.
  const [filesMoved, setFilesMoved] = useState(0);
  const [startingForReal, setStartingForReal] = useState(false);
  /**
   * The same workflow with the same answers and limits, now for real, or
   * rehearsed once more. Only what is on screen may start.
   */
  const startAgain = (run: StoredRun, forReal: boolean): void => {
    setStartingForReal(true);
    void (async () => {
      const { rehearsal, ...options } = run.execution?.options ?? {};
      const saved = workflows.find((w) => w.id === run.workflowId);
      const started = await getBackend().runWorkflow(
        run.workflowId,
        run.inputs ?? {},
        forReal ? options : { ...options, ...(rehearsal && { rehearsal }) },
        saved?.updatedAt,
        ...(forReal ? [run.id] : []),
      );
      await showStarted(started.runId);
    })()
      .catch((error: unknown) => setMessage(errorMessage(error), 'error'))
      .finally(() => setStartingForReal(false));
  };

  // A run of a deleted workflow is named from the workflow saved with it,
  // looked up once per run. A run from a file has the name of the file.
  const [savedNames, setSavedNames] = useState<Record<string, string>>({});
  const requestedNames = useRef(new Set<string>());
  useEffect(() => {
    const known = new Set(workflows.map((w) => w.id));
    for (const run of runs) {
      // The selected run's saved workflow is loaded already (runWorkflow).
      if (
        known.has(run.workflowId) ||
        run.execution?.file !== undefined ||
        run.id === activeRunId ||
        requestedNames.current.has(run.id)
      )
        continue;
      requestedNames.current.add(run.id);
      void getBackend()
        .getRunWorkflow(run.id)
        .then((workflow) => {
          if (workflow !== null && mounted.current)
            setSavedNames((names) => ({ ...names, [run.id]: workflow.name }));
        })
        .catch(() => {
          // The id stays as the title.
        });
    }
  }, [runs, workflows, activeRunId]);
  const runWorkflowName = (run: StoredRun): string =>
    workflows.find((w) => w.id === run.workflowId)?.name ??
    run.execution?.file?.name ??
    savedNames[run.id] ??
    (run.id === activeRunId ? runWorkflow?.name : undefined) ??
    run.workflowId;
  const search = useRunSearch(runs, runWorkflowName, connection);

  const elapsedSince = (iso: string): string => {
    const ms = now - new Date(iso).getTime();
    if (!Number.isFinite(ms) || ms < 0) return '';
    const s = Math.floor(ms / 1000);
    if (s < 60) return `${String(s)}s`;
    const m = Math.floor(s / 60);
    if (m < 60) return `${String(m)}m ${String(s % 60)}s`;
    const h = Math.floor(m / 60);
    return `${String(h)}h ${String(m % 60)}m`;
  };

  const removeRun = async (runId: string): Promise<void> => {
    const folders = await runFoldersLeaving(runId);
    await confirmDialog({
      title: 'Delete this run?',
      message: `Its history and the results of its steps are removed. The workflow stays.${folders}`,
      confirmLabel: 'Delete',
      danger: true,
    }).then((ok) => {
      if (!ok) return;
      return getBackend()
        .deleteRun(runId)
        .then(() => {
          setMessage(null);
          if (runId === activeRunId) void selectRun(null);
          search.refresh();
          return refreshRuns();
        })
        .catch((err: unknown) => {
          setMessage(errorMessage(err), 'error');
        });
    });
  };

  const clearFinished = async (): Promise<void> => {
    const folders = await runFoldersLeaving(null);
    const activeStatus = runs.find((r) => r.id === activeRunId)?.status;
    const activeIsKept = activeStatus === 'running' || activeStatus === 'paused';
    await confirmDialog({
      title: 'Clear finished runs?',
      message: `Every finished run is removed, with the results of its steps. Runs that are running or waiting stay.${folders}`,
      confirmLabel: 'Clear finished',
      danger: true,
    }).then((ok) => {
      if (!ok) return;
      return getBackend()
        .clearFinishedRuns()
        .then(({ removed, kept }) => {
          setMessage(
            removed === 0
              ? 'There are no finished runs to clear.'
              : `Cleared ${String(removed)} finished run${removed === 1 ? '' : 's'}${
                  kept > 0 ? ` (${String(kept)} still running kept)` : ''
                }.`,
          );
          if (!activeIsKept && activeRunId !== null) void selectRun(null);
          search.refresh();
          return refreshRuns();
        })
        .catch((err: unknown) => {
          setMessage(errorMessage(err), 'error');
        });
    });
  };

  const phone = useMedia(PHONE);
  const refreshAllRuns = (): void => {
    search.refresh();
    void refreshRunData();
  };

  // Where a run stands. While it waits for the person, the question comes first.
  const needsAnswer = activeRun?.status === 'paused' || waitingQuestions.length > 0;
  const about = activeRun !== null && detailsReady && (
    <>
      <RunFacts
        run={activeRun}
        results={results}
        workflow={runWorkflow}
        countingWorkflow={countingWorkflow}
        now={now}
      />
      {!updatingFinalSteps && countingWorkflow !== null && (
        <RunProgressLine run={activeRun} workflow={countingWorkflow} results={results} />
      )}
      <FeedbackSummary
        items={feedback}
        workflow={runWorkflow}
        state={activeRun.execution?.feedback}
        live={activeRun.status === 'running' || activeRun.status === 'paused'}
      />
      <RunWorktree
        run={activeRun}
        onMessage={setMessage}
        onChanged={() => {
          void refreshRuns();
        }}
      />
    </>
  );

  return (
    <>
      {recoveryId !== null && (
        <RecoveryDialog
          key={recoveryId}
          runId={recoveryId}
          onClose={() => setRecoveryId(null)}
          onRecovered={showStarted}
        />
      )}
      {spendDecision !== null &&
        (connection === null ||
          (activeRun?.status === 'paused' &&
            activeRun.id === spendDecision.runId &&
            activeRun.execution?.spendPause?.id === spendDecision.pause.id)) && (
          <SpendContinueDialog
            waiting={offline || holdActions}
            key={`${spendDecision.runId}-${String(spendDecision.pause.id)}`}
            nested={
              activeRun?.id === spendDecision.runId &&
              activeRun.execution?.nested !== undefined
            }
            runId={spendDecision.runId}
            pause={spendDecision.pause}
            onClose={() => setSpendDecision(null)}
            onContinued={() => refreshRunData()}
          />
        )}
      {feedbackPauseOpen &&
        activeRun !== null &&
        (connection === null || activeRun.status === 'paused') &&
        activeRun.execution?.feedback?.pause !== undefined && (
          <FeedbackPauseDialog
            waiting={offline || holdActions}
            key={`${activeRun.id}-${String(activeRun.execution.feedback.pause.id)}`}
            runId={activeRun.id}
            pause={activeRun.execution.feedback.pause}
            items={feedback}
            onClose={() => setFeedbackPauseOpen(false)}
            onContinued={() => refreshRunData()}
          />
        )}
      {usageDecision !== null &&
        (connection === null ||
          (activeRun?.status === 'paused' &&
            activeRun.id === usageDecision.runId &&
            activeRun.execution?.usagePause?.id === usageDecision.pause.id)) && (
          <UsageContinueDialog
            waiting={offline || holdActions}
            key={`${usageDecision.runId}-${String(usageDecision.pause.id)}`}
            nested={
              activeRun?.id === usageDecision.runId &&
              activeRun.execution?.nested !== undefined
            }
            runId={usageDecision.runId}
            pause={usageDecision.pause}
            onClose={() => setUsageDecision(null)}
            onContinued={() => refreshRunData()}
          />
        )}
      <div className="topbar">
        <h1>Runs</h1>
        <HelpMark />
        <span className="topbar-sub">
          Everything your workflows did, and what is running now.
        </span>
        <div className="topbar-actions">
          {phone ? (
            <MenuButton
              help="runs-sent"
              label="More for all runs"
              items={[
                {
                  id: 'refresh',
                  label: 'Refresh',
                  icon: 'redo',
                  onSelect: refreshAllRuns,
                },
                {
                  id: 'sent',
                  label: 'Sent and changed',
                  icon: 'arrowRight',
                  onSelect: () => setView('sent'),
                },
                {
                  id: 'usage',
                  label: 'Usage & costs',
                  icon: 'usage',
                  onSelect: () => setView('usage'),
                },
                ...(mayEdit()
                  ? [
                      {
                        id: 'clear',
                        label: 'Clear finished',
                        icon: 'trash' as const,
                        danger: true,
                        disabled: offline || runs.length === 0,
                        onSelect: () => void clearFinished(),
                      },
                    ]
                  : []),
              ]}
            />
          ) : (
            <>
              {mayEdit() && (
                <button
                  className="btn btn-ghost danger-hover"
                  disabled={offline || runs.length === 0}
                  title="Delete every finished run. Runs that are running or waiting stay."
                  onClick={() => void clearFinished()}
                >
                  Clear finished
                </button>
              )}
              <button
                className="btn btn-ghost"
                title="Every message, comment and file that your workflows sent or wrote"
                data-help="runs-sent"
                onClick={() => setView('sent')}
              >
                Sent and changed <span aria-hidden="true">→</span>
              </button>
              <button
                className="btn btn-ghost"
                title="What your AI used and what it cost"
                onClick={() => setView('usage')}
              >
                Usage & costs <span aria-hidden="true">→</span>
              </button>
              <button className="btn" onClick={refreshAllRuns}>
                Refresh
              </button>
            </>
          )}
        </div>
      </div>
      <div className={`view runs-view${activeRun === null ? '' : ' one-run'}`}>
        {!runsCurrent ? (
          <p className="field-hint" role="status">
            {offline
              ? 'Computer offline. Unfinished runs show their last known status.'
              : 'Waiting for the computer to confirm current runs.'}
          </p>
        ) : (
          slowUpdates && (
            <p className="field-hint" role="status">
              Automatic updates are slower. Choose Refresh for the latest steps.
            </p>
          )
        )}
        {memoryMessage && (
          <Notice eventId={memoryMessageEvent} onDismiss={() => setMemoryMessage(null)}>
            {memoryMessage}
          </Notice>
        )}
        {actionError !== null && (
          <Notice
            variant="error"
            eventId={actionErrorEvent}
            onDismiss={() => {
              setActionError(null);
            }}
          >
            {actionError}
          </Notice>
        )}
        {message !== null && (
          <Notice
            variant={messageVariant}
            eventId={messageEvent}
            style={{ marginBottom: 12 }}
            onDismiss={() => {
              setMessage(null);
            }}
          >
            <span>{message}</span>{' '}
          </Notice>
        )}
        {runs.length === 0 && (
          <div className="empty-state">
            <h2>No runs yet</h2>
            <p>Do a task on Home or run a workflow, and you see here what happened.</p>
            {mayRun() && (
              <div className="template-actions">
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => setView('home')}
                >
                  Do a task on Home
                </button>
                {workflows.length > 0 && (
                  <button
                    type="button"
                    className="btn"
                    onClick={() => setView('workflows')}
                  >
                    Open Workflows
                  </button>
                )}
              </div>
            )}
          </div>
        )}
        {runs.length > 0 && <RunFilters search={search} workflows={workflows} />}
        <button
          className="btn btn-ghost runs-back"
          onClick={() => {
            void selectRun(null);
            // The list is hidden on a phone until this change is on the page.
            setTimeout(() => listRef.current?.focus());
          }}
        >
          <span aria-hidden="true">←</span> All runs
        </button>
        <div className="runs-layout">
          <div
            ref={listRef}
            className="run-list"
            data-help="runs-list"
            role="region"
            aria-label="Run history"
            tabIndex={0}
          >
            {search.runs.map((run) => (
              <div key={run.id} className="run-row-wrap" style={{ position: 'relative' }}>
                <button
                  className={`run-row${run.id === activeRunId ? ' selected' : ''}`}
                  aria-current={run.id === activeRunId ? 'true' : undefined}
                  style={{ paddingInlineEnd: 44 }}
                  onClick={() => void openDetails(run.id)}
                  title={run.id}
                >
                  <span className="run-row-body">
                    <span className="run-row-title" dir="auto">
                      {runWorkflowName(run)}
                    </span>
                    <span className="run-row-badges">
                      {stale(run) ? (
                        <span className="status-pill">
                          Last known: {statusWords(run.status)}
                        </span>
                      ) : (
                        <span className={`status-pill status-${run.status}`}>
                          {statusWords(run.status)}
                        </span>
                      )}
                      <PracticePill run={run} />
                      {runsCurrent &&
                        run.status === 'paused' &&
                        run.execution?.questionsPause !== undefined && (
                          <span className="status-pill status-asking">Questions</span>
                        )}
                      {runsCurrent &&
                        (run.status === 'running' || run.status === 'paused') && (
                          <LiveBadge />
                        )}
                    </span>
                    <span
                      className="wf-card-meta run-row-meta"
                      title={
                        // A paused run has a finishedAt (when it paused) but has
                        // not finished.
                        stale(run)
                          ? formatTime(run.startedAt)
                          : run.status !== 'running' &&
                              run.status !== 'paused' &&
                              run.finishedAt !== undefined
                            ? `${formatTime(run.startedAt)} → ${formatTime(run.finishedAt)}`
                            : `${formatTime(run.startedAt)} · ${elapsedSince(run.startedAt)} so far`
                      }
                    >
                      {formatTime(run.startedAt)}
                      {stale(run)
                        ? ''
                        : run.status === 'running' || run.status === 'paused'
                          ? ` · ${elapsedSince(run.startedAt)} so far`
                          : runElapsed(run, now) === ''
                            ? ''
                            : ` · took ${runElapsed(run, now)}`}
                    </span>
                  </span>
                </button>
                {mayEdit() && (
                  <CloseButton
                    variant="card"
                    label={`Delete run '${run.id}'`}
                    title={
                      offline
                        ? 'Reconnect before deleting a run'
                        : isNestedRun(run)
                          ? 'It is deleted with the run that started it'
                          : run.status === 'running' || run.status === 'paused'
                            ? 'Stop it before you delete it'
                            : `Delete run '${run.id}'`
                    }
                    disabled={
                      offline ||
                      isNestedRun(run) ||
                      run.status === 'running' ||
                      run.status === 'paused'
                    }
                    onClose={() => void removeRun(run.id)}
                  />
                )}
              </div>
            ))}
            <RunSearchFooter search={search} />
          </div>
          <div
            key={activeRunId}
            ref={detailsRef}
            className="run-details"
            role="region"
            aria-label="Run details"
            tabIndex={0}
          >
            {activeRun === null && runs.length > 0 && (
              <div className="run-details-empty">
                <span className="run-details-empty-icon" aria-hidden="true">
                  <Icon name="runs" size={26} />
                </span>
                <h2>Pick a run</h2>
                <p className="field-hint">
                  Each run shows its steps, what they said, the files they made and what
                  they cost.
                </p>
                <button
                  className="btn btn-primary"
                  onClick={() => {
                    const latest = runs[0];
                    if (latest !== undefined) void openDetails(latest.id);
                  }}
                >
                  Open the latest run
                </button>
              </div>
            )}
            {activeRun !== null && unconfirmed && (offline || detailsReady) && (
              <div
                className={late ? 'run-details-late' : 'run-details-empty'}
                role="status"
              >
                {!late && <h2>{workflowName}</h2>}
                <span className="status-pill">
                  Last known: {statusWords(activeRun.status)}
                </span>
                <p className="field-hint">
                  {offline
                    ? 'Reconnect the computer to check the latest steps.'
                    : 'Waiting for updated steps from the computer.'}
                </p>
                {!offline && (
                  <button className="btn" onClick={() => void refreshRunData()}>
                    Retry loading steps
                  </button>
                )}
              </div>
            )}
            {activeRun !== null &&
              !offline &&
              !detailsReady &&
              (unavailable === activeRun.id && runResults[activeRun.id] === undefined ? (
                <button
                  className="btn"
                  onClick={() =>
                    unconfirmed ? void refreshRunData() : void openDetails(activeRun.id)
                  }
                >
                  Retry loading steps
                </button>
              ) : (
                <WorkspaceLoader>Loading run details…</WorkspaceLoader>
              ))}
            {activeRun !== null && detailsReady && (
              <section
                className="run-detail"
                hidden={unconfirmed && !late}
                inert={holdActions}
              >
                <header className="run-header">
                  <div className="run-header-title">
                    <h2>{workflowName}</h2>
                    <span className={`status-pill status-${activeRun.status}`}>
                      {statusWords(activeRun.status)}
                    </span>
                    {!unconfirmed &&
                      (activeRun.status === 'running' ||
                        activeRun.status === 'paused') && <LiveBadge />}
                    <PracticePill run={activeRun} />
                    <RunMemoryChip run={activeRun} />
                  </div>
                  {!needsAnswer && about}
                  {updatingFinalSteps && (
                    <p className="field-hint" role="status">
                      Updating final steps…
                    </p>
                  )}
                  {activeRun.execution?.nested && (
                    <StartedBy
                      key={activeRun.id}
                      origin={activeRun.execution.nested}
                      onOpen={openRelated}
                    />
                  )}
                  {heldByRun !== null && (
                    <p className="field-hint" role="status">
                      This run waits for a run it started. Decide or answer there, and
                      this one goes on.
                    </p>
                  )}
                  {activeRun.execution?.options.dryRun && (
                    <p className="field-hint">
                      A dry run: the results were made up, and nothing was done.
                    </p>
                  )}
                  {rehearsal && (
                    <p className="field-hint">
                      A rehearsal: real data and real AI. What would send or change
                      something was held back.
                    </p>
                  )}
                  {activeRun.execution?.recoveredFrom && (
                    <p className="field-hint">
                      This run goes on where an earlier one ended. It keeps the results
                      from there, except of steps that were chosen to be done again or to
                      be skipped.{' '}
                      <button
                        className="btn btn-ghost btn-inline"
                        onClick={() =>
                          void openDetails(activeRun.execution?.recoveredFrom ?? '')
                        }
                      >
                        Show the earlier run
                      </button>
                    </p>
                  )}
                </header>
                <div id="run-questions" tabIndex={-1}>
                  {(mayRun() ? waitingQuestions : []).map((pending) => {
                    const step = nodesById.get(pending.nodeId);
                    const asks = results.find((row) => row.id === pending.resultId);
                    const onAnswered = (): void => {
                      setMessage(
                        answersSentText(activeRun, stepName(pending.nodeId, step)),
                      );
                      void refreshRunData();
                    };
                    if (asks !== undefined && asksAboutOpinions(asks))
                      return (
                        <OpinionDecision
                          key={pending.resultId}
                          runId={activeRun.id}
                          pending={pending}
                          row={asks}
                          stepName={stepName(pending.nodeId, step)}
                          onAnswered={onAnswered}
                        />
                      );
                    return (
                      <QuestionsPanel
                        key={pending.resultId}
                        runId={activeRun.id}
                        pending={pending}
                        stepName={stepName(pending.nodeId, step)}
                        allowed={
                          step === undefined
                            ? null
                            : allowedRounds(step.config.maxQuestionRounds)
                        }
                        onAnswered={onAnswered}
                      />
                    );
                  })}
                </div>
                <div id="run-actions" tabIndex={-1}>
                  {approvalWaits && pendingApproval !== undefined && (
                    <ApprovalDecision
                      key={`${activeRun.id}-${String(pendingApproval.id)}`}
                      run={activeRun}
                      row={pendingApproval}
                      question={stepName(
                        pendingApproval.nodeId,
                        nodesById.get(pendingApproval.nodeId),
                      )}
                      busy={pendingRuns.includes(`decision:${activeRun.id}`)}
                      decide={(work) => void actOnRun(activeRun.id, 'decision', work)}
                      onChecked={() => void refreshRunData()}
                    />
                  )}
                  <div className="run-actions">
                    {activeRun.execution?.childPause !== undefined &&
                      activeRun.status === 'paused' && (
                        <button
                          className="btn btn-primary"
                          onClick={() => {
                            const below = activeRun.execution?.childPause?.runId;
                            if (below !== undefined) openRelated(below);
                          }}
                        >
                          Open the waiting run
                        </button>
                      )}
                    {mayRun() &&
                      activeRun.status === 'paused' &&
                      activeRun.execution?.spendPause && (
                        <button
                          className="btn btn-primary"
                          onClick={() => {
                            const pause = activeRun.execution?.spendPause;
                            if (pause) setSpendDecision({ runId: activeRun.id, pause });
                          }}
                        >
                          Decide about the limit
                        </button>
                      )}
                    {mayRun() &&
                      activeRun.status === 'paused' &&
                      activeRun.execution?.feedback?.pause && (
                        <button
                          className="btn btn-primary"
                          onClick={() => setFeedbackPauseOpen(true)}
                        >
                          Decide about the corrections
                        </button>
                      )}
                    {mayRun() &&
                      activeRun.status === 'paused' &&
                      activeRun.execution?.usagePause && (
                        <button
                          className="btn btn-primary"
                          onClick={() => {
                            const pause = activeRun.execution?.usagePause;
                            if (pause) setUsageDecision({ runId: activeRun.id, pause });
                          }}
                        >
                          Decide about the usage limit
                        </button>
                      )}
                    {mayRun() && activeRun.status === 'paused' && questionsPaused && (
                      <button
                        className="btn btn-primary"
                        disabled={waitingQuestions.length === 0}
                        onClick={() => {
                          const first = waitingQuestions[0];
                          if (first === undefined) return;
                          const panel = document.getElementById(
                            `questions-${String(first.resultId)}`,
                          );
                          panel?.scrollIntoView({ block: 'start', behavior: 'smooth' });
                          panel?.querySelector<HTMLElement>('.question-card')?.focus();
                        }}
                      >
                        Answer questions
                      </button>
                    )}
                    <RunAgain key={`again-${activeRun.id}`} run={activeRun} />
                    <RunConversation run={activeRun} />
                    {!isOnce(activeRun) && (
                      <button
                        className="btn btn-ghost"
                        onClick={() => {
                          void showRunOverlay(activeRun.id).catch((err: unknown) =>
                            setActionError(errorMessage(err)),
                          );
                        }}
                      >
                        Show on the map
                      </button>
                    )}
                    {mayRun() &&
                      (activeRun.status === 'running' ||
                        activeRun.status === 'paused') && (
                        <button
                          className="btn btn-ghost"
                          disabled={
                            pendingRuns.includes(`cancel:${activeRun.id}`) ||
                            (activeRun.status === 'paused' &&
                              pendingRuns.includes(`decision:${activeRun.id}`))
                          }
                          onClick={() => void cancel(activeRun)}
                        >
                          Cancel run
                        </button>
                      )}
                    <RunMore
                      key={`more-${activeRun.id}`}
                      run={activeRun}
                      onMessage={setMessage}
                    />
                  </div>
                </div>
                {needsAnswer && <div className="run-about">{about}</div>}
                <RunRecords results={results} />
                <RunInvoices results={results} />
                <RunSent
                  runId={activeRun.id}
                  version={`${activeRun.status} ${String(results.at(-1)?.id ?? 0)} ${results.at(-1)?.status ?? ''}`}
                />
                {mayEdit() && runWorkflow !== null && (
                  <RunCorrections
                    key={`corrections-${activeRun.id}`}
                    run={activeRun}
                    workflow={runWorkflow}
                    results={results}
                    feedback={feedback}
                  />
                )}
                {rehearsal && (
                  <RehearsalSummary
                    workflow={runWorkflow}
                    results={results}
                    finished={finished && !updatingFinalSteps}
                    starting={startingForReal}
                    {...(mayRun() &&
                    !isNestedRun(activeRun) &&
                    workflows.some((w) => w.id === activeRun.workflowId)
                      ? {
                          changed: changedSince(activeRun, workflows),
                          onStart: (forReal) => startAgain(activeRun, forReal),
                        }
                      : {})}
                  />
                )}
                {activeRun.status === 'failed' &&
                  !updatingFinalSteps &&
                  (runWorkflow !== null || snapshot.failed === true) && (
                    <FailedRun
                      key={`failed-${activeRun.id}`}
                      run={activeRun}
                      workflow={runWorkflow}
                      saved={workflows.find((w) => w.id === activeRun.workflowId)}
                      ending={ending}
                      step={ending.row && stepNumber.get(ending.row.id)}
                      waiting={offline || holdActions}
                      filesMoved={filesMoved}
                      onStarted={showStarted}
                      onChoose={() => setRecoveryId(activeRun.id)}
                    />
                  )}
                {(() => {
                  if (!finished || updatingFinalSteps) return null;
                  const note = practiceNote(activeRun.execution?.options);
                  const full = runReport(runWorkflow, results, {
                    succeeded: activeRun.status === 'succeeded',
                    note,
                  });
                  // Wait for the run's workflow: without it a branch decision
                  // cannot be told apart from a real report.
                  if (snapshot.failed === true || full === null) return null;
                  const report = full.row;
                  const outcomes = full.outcomes;
                  // Only a step that was asked for a short result (v0.6.0)
                  // shows one; any other reply may use the heading itself.
                  // One run of another workflow gives back such a reply. A
                  // task that is done once is not asked any more: its reply is
                  // the answer. Earlier versions asked it too.
                  const brief =
                    report !== undefined &&
                    runWorkflow !== null &&
                    activeRun.execution?.wholeAnswer !== true &&
                    (resultStepIds(runWorkflow).has(report.nodeId) ||
                      runWorkflow.nodes.some(
                        (n) =>
                          n.id === report.nodeId &&
                          n.type === 'workflow' &&
                          n.config.forEach === undefined,
                      ))
                      ? shortResult(readableOutput(report))
                      : null;
                  const reportName =
                    outcomes || report === undefined
                      ? null
                      : stepName(report.nodeId, nodesById.get(report.nodeId));
                  // What the dialog, Copy and Save as all give.
                  const fullText = reportMarkdown(full);
                  const own = full.parts.filter((part) => part.own);
                  const [printed] = full.parts.filter((part) => !part.own);
                  // Data is no text to read, so it is only in the full report. But
                  // when somebody asked for it, a short one is the answer.
                  const shown =
                    full.place !== 'only' ||
                    (isOnce(activeRun) &&
                      printed !== undefined &&
                      printed.text.trim().length <= SHORT_TEXT);
                  // A link holds the recorded output of the step alone.
                  const shared =
                    report === undefined || report.stdout.trim() === ''
                      ? ''
                      : sharedReportText(report.stdout, note);
                  const downloadReport = (): void => {
                    void getBackend()
                      .saveTextAs(
                        reportName === null
                          ? `${workflowName}-report.md`
                          : `${workflowName}-${reportName}-report.md`,
                        fullText,
                      )
                      .then((path) => {
                        if (path !== null) setMessage(`Saved the report to ${path}.`);
                      })
                      .catch((err: unknown) => {
                        setActionError(errorMessage(err));
                      });
                  };
                  const reportSource = report !== undefined && (
                    <a
                      className="run-report-source"
                      href={`#run-result-${String(report.id)}`}
                    >
                      from step {String(stepNumber.get(report.id) ?? '?')} ·{' '}
                      {stepName(report.nodeId, nodesById.get(report.nodeId))}
                    </a>
                  );
                  return (
                    <>
                      <section aria-label="Run report" className="tool-card run-report">
                        <div className="run-report-head">
                          <div className="run-report-heading">
                            <span className="run-report-icon">
                              <Icon name="file" size={18} />
                            </span>
                            <div>
                              <h3>Report</h3>
                              {outcomes ? (
                                <span className="run-report-source">
                                  what each step came to
                                </span>
                              ) : (
                                reportSource
                              )}
                            </div>
                          </div>
                          {fullText !== '' && (
                            <button
                              className="btn btn-primary"
                              onClick={() => {
                                setReportOpen(true);
                              }}
                            >
                              Open full report
                            </button>
                          )}
                        </div>
                        {own.map(({ text }) => (
                          <div key={text} className="report-preview report-result">
                            <MarkdownText text={text} allowRaw={false} />
                          </div>
                        ))}
                        {outcomes && report !== undefined && (
                          <p className="field-hint">
                            {shown
                              ? 'Last text output, '
                              : 'The full report has the output '}
                            {reportSource}
                          </p>
                        )}
                        {printed !== undefined &&
                          shown &&
                          (brief !== null ? (
                            // The short result the step ended with (v0.6.0);
                            // the full reply opens below.
                            <div className="report-preview report-result">
                              <ReportBody text={reportPreview(brief)} />
                            </div>
                          ) : (
                            <div className="report-preview">
                              <ReportBody text={reportPreview(printed.text)} />
                            </div>
                          ))}
                        <div className="run-report-actions">
                          {fullText !== '' && (
                            <div className="run-report-action-group">
                              <CopyButton
                                key={activeRun.id}
                                className="btn btn-ghost"
                                text={fullText}
                              />
                              <button className="btn btn-ghost" onClick={downloadReport}>
                                Save as .md…
                              </button>
                              {mayEdit() && shared !== '' && (
                                <button
                                  className="btn btn-ghost"
                                  onClick={() => {
                                    setSharing(report?.id ?? null);
                                  }}
                                >
                                  Share report link
                                </button>
                              )}
                            </div>
                          )}
                        </div>
                      </section>
                      {report !== undefined && sharing === report.id && (
                        <ShareReportDialog
                          runId={activeRun.id}
                          resultId={report.id}
                          title={workflowName}
                          text={shared}
                          onClose={() => {
                            setSharing(null);
                          }}
                        />
                      )}
                      {reportOpen && fullText !== '' && (
                        <Modal
                          label="Run report"
                          onClose={() => {
                            setReportOpen(false);
                          }}
                          closeLabel="Close report"
                          onBackdrop={() => {
                            setReportOpen(false);
                          }}
                          maxWidth={860}
                        >
                          <h3 className="modal-title" title={reportName ?? workflowName}>
                            Report — {reportName ?? workflowName}
                          </h3>
                          <div className="modal-body">
                            {full.parts.map(({ heading, text, own: ours }, index) => (
                              <Fragment key={index}>
                                {heading !== undefined && <h4 dir="auto">{heading}</h4>}
                                {ours ? (
                                  <MarkdownText text={text} allowRaw={false} />
                                ) : (
                                  <ReportBody text={text} />
                                )}
                              </Fragment>
                            ))}
                          </div>
                          <div className="modal-footer">
                            <button
                              className="btn btn-ghost"
                              onClick={() => {
                                setReportOpen(false);
                              }}
                            >
                              Close
                            </button>
                            <button className="btn" onClick={downloadReport}>
                              Save as .md…
                            </button>
                            <CopyButton className="btn btn-primary" text={fullText} />
                          </div>
                        </Modal>
                      )}
                    </>
                  );
                })()}
                {activeRun.status === 'succeeded' && !updatingFinalSteps && (
                  <>
                    <ChangeAnswer
                      key={`change-${activeRun.id}`}
                      run={activeRun}
                      workflow={runWorkflow}
                      answer={reportResult(runWorkflow, results)?.stdout ?? ''}
                    />
                    <DoAgain
                      key={`again-${activeRun.id}`}
                      run={activeRun}
                      workflow={runWorkflow}
                    />
                  </>
                )}
                <RunProof
                  key={`proof-${activeRun.id}`}
                  run={activeRun}
                  workflow={runWorkflow}
                  version={`${activeRun.status} ${String(results.at(-1)?.id ?? 0)} ${results.at(-1)?.status ?? ''} ${String(filesMoved)}`}
                />
                <RunFilesPanel
                  key={activeRun.id}
                  run={activeRun}
                  refreshKey={`${String(filesMoved)}:${results
                    .filter((r) => r.finishedAt !== undefined)
                    .length.toString()}`}
                />
                {finished && !isNestedRun(activeRun) && (
                  <UndoFiles
                    key={`undo-${activeRun.id}`}
                    run={activeRun}
                    onDone={() => setFilesMoved((n) => n + 1)}
                  />
                )}
                {runWorkflow ? (
                  <RunTimeline
                    key={'timeline-' + activeRun.id}
                    hasQuestions={waitingQuestions.length > 0}
                    controls={stepControls}
                    run={activeRun}
                    workflow={runWorkflow}
                    results={results}
                    now={now}
                  />
                ) : (
                  stepControls
                )}
                {results.length === 0 && (
                  <p className="field-hint">No step has finished yet.</p>
                )}
                <ReviewFindings findings={unassignedFindings} steps={nodesById} />
                <ReviewRounds findings={findings} steps={nodesById} />
                <ol className="run-steps" role="list" aria-label="Steps">
                  {results.map((r, index) => {
                    const node = nodeFor(r.nodeId);
                    const context = agentContextDetails(r.structuredJson);
                    const denied = permissionDeniedFrom(r.structuredJson);
                    const textUsageHints = usageHintsOf(r);
                    const standsIn = standsInOf(r);
                    const instead = insteadLine(r);
                    const profile = profileForNode(
                      r.nodeId,
                      opinionPart(r)?.by ?? standsIn?.by.id,
                    );
                    const nested = node?.type === 'workflow' ? nestedProgress(r) : null;
                    // The last step (usually the report) opens expanded; the rest
                    // collapse long logs behind a toggle.
                    const isLast = index === results.length - 1;
                    const number = stepNumber.get(r.id) ?? 0;
                    const toggleOutput = (stream: string): void => {
                      const key = `${String(r.id)}:${stream}`;
                      setExpandedOutputState((prev) => {
                        const values = prev.runId === activeRunId ? prev.values : {};
                        return {
                          runId: activeRunId,
                          values: {
                            ...values,
                            [key]: !(
                              values[key] ?? (stream === 'activity' ? false : isLast)
                            ),
                          },
                        };
                      });
                    };
                    // Only steps labelled test, lint or build are offered.
                    const suggestedField =
                      node === null
                        ? null
                        : playbookField({ id: r.nodeId, label: node.label });
                    // The exact program and arguments a Command step ran (or, in a
                    // dry run, would have run), as the engine recorded them.
                    const recordedCommand = resultMetadata(r).command;
                    const ranCommand =
                      node?.type === 'command' && typeof recordedCommand === 'string'
                        ? recordedCommand
                        : null;
                    const playbook =
                      mayEdit() &&
                      activeRun.status === 'succeeded' &&
                      node?.type === 'command' &&
                      suggestedField !== null &&
                      r.status === 'succeeded' &&
                      !isPractice(activeRun) &&
                      resultMetadata(r).reusedFrom === undefined &&
                      lastResult.get(r.nodeId) === r.id;
                    // A paused approval row stays in the history after its
                    // decision (a later row for the same step).
                    const decided =
                      r.status === 'paused' &&
                      (lastResult.get(r.nodeId) !== r.id ||
                        (askedAgain.get(r.nodeId) ?? 0) > r.id);
                    const held = waitsBelow(r, activeRun.status === 'paused');
                    const shownStatus = decided
                      ? 'waited'
                      : held
                        ? 'waiting'
                        : looksAgain(r)
                          ? 'started'
                          : stepStatusText(r.status);
                    // A question round and its answers read as a list, not a log.
                    const askedRound = r.status === ASKING ? roundOf(r) : null;
                    const opinions = opinionsIn(r);
                    const answeredRound =
                      r.status === ANSWERED
                        ? (() => {
                            const source = resultMetadata(r).questionsResultId;
                            const asked = results.find((row) => row.id === source);
                            const round = asked === undefined ? null : roundOf(asked);
                            // What the AIs said stands on the row before.
                            return round !== null &&
                              asked !== undefined &&
                              asksAboutOpinions(asked)
                              ? shortRound(round)
                              : round;
                          })()
                        : null;
                    const laterAnswers =
                      askedRound === null
                        ? null
                        : (() => {
                            const answered = results.find(
                              (row) =>
                                row.status === ANSWERED &&
                                resultMetadata(row).questionsResultId === r.id,
                            );
                            return answered === undefined
                              ? null
                              : (answersOf(answered) ?? []);
                          })();
                    // While it waits, the same stands above with the choices, and
                    // after the decision in the result.
                    const opinionsElsewhere =
                      askedRound !== null &&
                      (laterAnswers === null ||
                        results.some(
                          (row) =>
                            row.nodeId === r.nodeId &&
                            row.id > r.id &&
                            row.status !== ASKING &&
                            opinionsIn(row) !== null,
                        ));
                    const meta = [
                      profile !== null ? `via ${profile}` : null,
                      r.exitCode !== undefined && r.exitCode !== 0
                        ? `exit code ${String(r.exitCode)}`
                        : null,
                      context?.sessionLabel ?? null,
                      context && (context.requestedSpeed || context.effectiveSpeed)
                        ? 'Speed · requested ' +
                          (context.requestedSpeed ?? 'unspecified') +
                          ' · effective ' +
                          (context.effectiveSpeed ?? 'unknown') +
                          (context.requestedSpeed === 'fast' &&
                          context.effectiveSpeed === 'normal'
                            ? ' (provider fallback)'
                            : '')
                        : null,
                    ].filter((item): item is string => item !== null && item !== '');
                    const workflowNode = nodesById.get(r.nodeId);
                    const nodeMeta = workflowNode && stepMeta(workflowNode);
                    const summary = summarizeStep(r, workflowNode, {
                      results,
                      inputs: activeRun.inputs ?? {},
                      repoDir:
                        runWorkflow?.defaults?.repoDir || workflowNode?.config.workingDir,
                    });
                    const digest = digestOf(r);
                    const factReport = reportIn(r.structuredJson);
                    const running = r.status === 'running';
                    // What the step produced stays in view: an agent's finished
                    // answer, an integration's result, a short command output.
                    // Logs and live activity go under Details. Agent rows from
                    // before v0.2.0 (no digest) keep the old layout.
                    const shortOutput =
                      r.stdout.length <= 400 && r.stdout.split('\n').length <= 4;
                    const practised = rehearsed(r);
                    const draft = draftOf(r.structuredJson);
                    // Orchevia reads these. A person reads them at the result.
                    const forOrchevia =
                      r.status === 'checked' &&
                      ['opinion', 'reply'].includes(opinionPart(r)?.part ?? '');
                    const outputInView =
                      askedRound !== null ||
                      r.status === ANSWERED ||
                      practised !== null ||
                      forOrchevia
                        ? false
                        : node?.type === 'agent'
                          ? !running || digest === null
                          : node?.type === 'command'
                            ? shortOutput && !running
                            : true;
                    const showActivity =
                      context?.activity !== undefined &&
                      context.activity !== '' &&
                      context.activity.trim() !== r.stdout.trim();
                    const hasDetails =
                      ranCommand !== null ||
                      (context?.usageHints.length ?? 0) > 0 ||
                      textUsageHints.length > 0 ||
                      Boolean(context?.outputNote) ||
                      (!outputInView && practised === null && r.stdout !== '') ||
                      showActivity ||
                      r.stderr !== '';
                    const detailsKey = `${String(r.id)}:details`;
                    const detailsOpen =
                      expandedOutputs[detailsKey] ??
                      (r.status === 'failed' ||
                        r.status === 'cancelled' ||
                        (node?.type === 'agent' && digest === null && running));
                    // Feedback is written on the step's latest result while the
                    // run is live, and listed on the result it was written on.
                    const latestForStep = lastWorkingResult.get(r.nodeId) === r.id;
                    const live =
                      activeRun.status === 'running' || activeRun.status === 'paused';
                    const canFeedback =
                      mayRun() &&
                      live &&
                      latestForStep &&
                      !isBookkeeping(r) &&
                      !isQuestionRow(r.status) &&
                      r.status !== 'skipped' &&
                      workflowNode !== undefined &&
                      workflowNode.type !== 'start' &&
                      workflowNode.type !== 'end';
                    const stepFeedback = feedback.filter(
                      (item) =>
                        item.nodeId === r.nodeId &&
                        (item.resultId === r.id ||
                          (item.resultId === undefined && latestForStep)),
                    );
                    const composing =
                      composer?.runId === activeRun.id && composer.resultId === r.id;
                    const stdoutBlock = (
                      <OutputBlock
                        text={readableOutput(r)}
                        live={running}
                        label={node?.type === 'agent' && !running ? 'Result' : 'Output'}
                        step={number}
                        rich={node?.type === 'agent' || node?.type === 'workflow'}
                        defaultOpen={isLast}
                        expanded={expandedOutputs[`${String(r.id)}:out`]}
                        onToggle={() => {
                          toggleOutput('out');
                        }}
                      />
                    );
                    return (
                      <li
                        id={`run-result-${String(r.id)}`}
                        key={r.id}
                        className={`run-step step-${shownStatus}`}
                        style={{ ['--node-accent' as string]: nodeMeta?.accent }}
                      >
                        <div className="run-step-head">
                          <span
                            className="step-index"
                            title={number === 0 ? undefined : `Step ${String(number)}`}
                          >
                            {number === 0 ? '·' : number}
                          </span>
                          <strong className="run-step-title">
                            {rowLabel(r, workflowNode)}
                          </strong>
                          <span
                            className={`status-pill status-${decided ? 'cancelled' : held ? 'paused' : r.status}`}
                            title={
                              decided
                                ? 'Waited for a decision; the next step shows it.'
                                : undefined
                            }
                          >
                            {practised === null ? statusWords(shownStatus) : 'only shown'}
                          </span>
                          {denied !== null && (
                            <span
                              className="status-pill status-failed"
                              title="Claude refused tool calls with the permissions of this AI"
                            >
                              tools refused
                            </span>
                          )}
                          {node !== null && (
                            <span className="step-kind" title={nodeMeta?.label}>
                              {nodeMeta?.label}
                            </span>
                          )}
                          {summary.labels.map((label) => (
                            <span key={label} className="step-label">
                              {label}
                            </span>
                          ))}
                          {(r.durationMs ?? 0) > 0 && (
                            <span className="run-step-duration">
                              {formatDurationMs(r.durationMs ?? 0)}
                            </span>
                          )}
                          {canFeedback && (
                            <button
                              className="btn btn-ghost step-feedback-toggle"
                              aria-expanded={composing}
                              aria-label={`Send feedback on ${stepName(r.nodeId, workflowNode)}, step ${String(number)}`}
                              onClick={() =>
                                setComposer(
                                  composing
                                    ? null
                                    : { runId: activeRun.id, resultId: r.id },
                                )
                              }
                            >
                              Feedback
                            </button>
                          )}
                        </div>
                        {meta.length > 0 && (
                          <div className="run-step-meta" title={context?.group}>
                            {meta.join(' · ')}
                          </div>
                        )}
                        <div className="run-step-body">
                          {standingOf(r) !== null && (
                            <StandingNote
                              workflowId={activeRun.workflowId}
                              nodeId={r.nodeId}
                            />
                          )}
                          {!r.nodeId.startsWith('__') && practised === null && (
                            <StepSummaryView
                              // The list below says which workflow it runs.
                              summary={
                                nested === null ? summary : { ...summary, purpose: '' }
                              }
                            />
                          )}
                          {practised !== null && <RehearsedStep about={practised} />}
                          {nested !== null && (
                            <NestedRuns
                              progress={nested}
                              live={running && !finished}
                              gone={gone}
                              onOpen={openRelated}
                            />
                          )}
                          {opinions !== null && !opinionsElsewhere && (
                            <OpinionsView opinions={opinions} />
                          )}
                          {askedRound !== null && opinions === null && (
                            <AskedQuestions round={askedRound} answers={laterAnswers} />
                          )}
                          {answeredRound !== null && (
                            <AskedQuestions
                              round={answeredRound}
                              answers={answersOf(r) ?? []}
                            />
                          )}
                          {(composing || (!live && latestForStep)) &&
                            runWorkflow !== null && (
                              <FeedbackComposer
                                runId={activeRun.id}
                                nodeId={r.nodeId}
                                resultId={r.id}
                                stepName={stepName(r.nodeId, workflowNode)}
                                step={number}
                                workflow={runWorkflow}
                                state={activeRun.execution?.feedback}
                                over={canFeedback ? null : live ? 'moved' : 'ended'}
                                onSent={(item) => {
                                  setComposer(null);
                                  setFeedbackState((previous) => ({
                                    runId: activeRun.id,
                                    items: [
                                      ...(previous?.runId === activeRun.id
                                        ? previous.items
                                        : []),
                                      item,
                                    ],
                                  }));
                                  void refreshRunData();
                                }}
                                onClose={() => setComposer(null)}
                              />
                            )}
                          <FeedbackList
                            items={stepFeedback}
                            stepNumber={(id) => stepNumber.get(id)}
                            labelOf={(id) => stepName(id, nodesById.get(id))}
                          />
                          {instead !== null && (
                            <div className="step-purpose" dir="auto">
                              {instead}
                            </div>
                          )}
                          {r.error !== undefined &&
                            r.error !== '' &&
                            // The line above says it.
                            noAnswerOf(r)?.goesOn === undefined &&
                            (r.status === 'paused' ? (
                              // An approval's prompt, not an error.
                              <p dir="auto" className="field-hint">
                                {r.error}
                              </p>
                            ) : (
                              <Notice inline variant="error">
                                {r.error}
                              </Notice>
                            ))}
                          {denied !== null && (
                            <PermissionDenials
                              denied={denied}
                              profileId={
                                standsIn?.by.id ?? workflowNode?.config.agentProfileId
                              }
                            />
                          )}
                          <SentToAi runId={activeRun.id} row={r} />
                          <ReviewFindings
                            findings={findingsByResult.get(r.id) ?? []}
                            steps={nodesById}
                          />
                          {draft !== null && (
                            <WrittenReplyDraft
                              runId={activeRun.id}
                              resultId={r.id}
                              draft={draft}
                            />
                          )}
                          {factReport !== null && (
                            <FactsChecked
                              checks={[
                                {
                                  nodeId: r.nodeId,
                                  step: stepName(r.nodeId, workflowNode),
                                  report: factReport,
                                },
                              ]}
                            />
                          )}
                          {outputInView && stdoutBlock}
                          {hasDetails && (
                            <details
                              className="run-step-details"
                              open={detailsOpen}
                              onToggle={(event) => {
                                const open = event.currentTarget.open;
                                if (open === detailsOpen) return;
                                setExpandedOutputState((prev) => ({
                                  runId: activeRunId,
                                  values: {
                                    ...(prev.runId === activeRunId ? prev.values : {}),
                                    [detailsKey]: open,
                                  },
                                }));
                              }}
                            >
                              <summary>
                                Details and log
                                <span className="sr-only">
                                  {`, step ${String(number)}`}
                                </span>
                              </summary>
                              {ranCommand !== null && (
                                <p
                                  className="run-step-command"
                                  title="The program and its arguments, exactly as they were used"
                                >
                                  <span className="field-hint">
                                    {activeRun.execution?.options.dryRun
                                      ? 'Would run'
                                      : 'Ran'}
                                  </span>{' '}
                                  <code>{ranCommand}</code>
                                </p>
                              )}
                              {((context?.usageHints.length ?? 0) > 0 ||
                                textUsageHints.length > 0) && (
                                <details className="cli-usage-details">
                                  <summary>What the AI used</summary>
                                  {(context?.usageHints.length ?? 0) > 0 && (
                                    <p className="field-hint">
                                      {context?.usageHints.join(' · ')}
                                    </p>
                                  )}
                                  {textUsageHints.length > 0 && (
                                    <p className="field-hint">
                                      Read from its text, not checked:{' '}
                                      {textUsageHints.join(' · ')}
                                    </p>
                                  )}
                                  <p className="field-hint">{CLI_COST_EXPLANATION}</p>
                                </details>
                              )}
                              {context?.outputNote && (
                                <p className="field-hint">{context.outputNote}</p>
                              )}
                              {!outputInView && stdoutBlock}
                              {showActivity && (
                                <OutputBlock
                                  text={context.activity}
                                  live={running}
                                  label="What the AI did"
                                  step={number}
                                  defaultOpen={false}
                                  expanded={expandedOutputs[`${String(r.id)}:activity`]}
                                  onToggle={() => {
                                    toggleOutput('activity');
                                  }}
                                />
                              )}
                              <OutputBlock
                                text={r.stderr}
                                live={running}
                                label="What the program reported"
                                step={number}
                                defaultOpen={isLast}
                                expanded={expandedOutputs[`${String(r.id)}:err`]}
                                onToggle={() => {
                                  toggleOutput('err');
                                }}
                              />
                            </details>
                          )}
                        </div>
                        {playbook && (
                          <details className="run-step-playbook">
                            <summary>Save this command to the project playbook…</summary>
                            <div className="run-step-playbook-form">
                              <label htmlFor={`playbook-field-${String(r.id)}`}>
                                Save it as the project&apos;s
                              </label>
                              <select
                                id={`playbook-field-${String(r.id)}`}
                                className="select"
                                aria-label={`Playbook field for ${stepName(r.nodeId, workflowNode)}`}
                                value={
                                  memoryFields[memoryKey(activeRun.id, r.nodeId)] ??
                                  suggestedField
                                }
                                onChange={(e) =>
                                  setMemoryFields({
                                    ...memoryFields,
                                    [memoryKey(activeRun.id, r.nodeId)]: e.target.value,
                                  })
                                }
                              >
                                <option value="testCommand">Test command</option>
                                <option value="lintCommand">Lint command</option>
                                <option value="buildCommand">Build command</option>
                              </select>
                              <button
                                className="btn btn-ghost"
                                disabled={memoryBusy}
                                onClick={() =>
                                  promoteCommand(activeRun.id, r.nodeId, suggestedField)
                                }
                              >
                                Save command to playbook
                              </button>
                            </div>
                          </details>
                        )}
                      </li>
                    );
                  })}
                </ol>
              </section>
            )}
          </div>
        </div>
      </div>
    </>
  );
}
