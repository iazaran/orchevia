import { useEffect, useRef, useState } from 'react';
import { agentSignIn } from '../lib/agents';
import { getBackend, pairedBrowser } from '../lib/backend';
import { formatSpan } from '../lib/dashboard';
import { errorMessage } from '../lib/errors';
import {
  prepareSample,
  readerProfile,
  readerTools,
  sampleFor,
  type ReaderAdapter,
  type SampleId,
} from '../lib/first-result';
import { completeOnboarding } from '../lib/onboarding';
import { isFullPath } from '../lib/paths';
import { reportResult, runProgress } from '../lib/run-report';
import { inYourWords } from '../lib/your-words';
import type { StoredNodeResult, StoredRun, StoredWorkflow } from '../lib/workflow';
import { useAppStore } from '../store';
import { BrowseButton, canBrowse, DirPicker } from './DirPicker';
import { LookoutOffer } from './LookoutCards';
import { MarkdownText } from './Markdown';
import { Modal } from './Modal';
import { Notice } from './Notice';
import { useSystem } from './useSystem';

const RUN_LABELS: Record<SampleId, string> = {
  'explain-project': 'Explain this project',
  'change-report': 'Show what changed',
  'computer-check': 'Check this computer',
};

interface StartedSample {
  runId: string;
  workflow: StoredWorkflow;
  adapter: ReaderAdapter | null;
}

/**
 * The first screen: one button runs a ready sample that only reads, then its
 * result shows here. The sample is an ordinary workflow and the setup
 * questions stay available from here, Home and Settings.
 */
export function FirstResult(): React.JSX.Element {
  const setOpen = useAppStore((s) => s.setFirstResultOpen);
  const [started, setStarted] = useState<StartedSample | null>(null);
  const [folder, setFolder] = useState('');
  const [choice, setChoice] = useState<ReaderAdapter | 'none' | null>(null);
  // Running a sample again changes its workflow instead of adding another one.
  const [made] = useState(() => new Map<SampleId, StoredWorkflow>());
  // The button that starts or repeats a sample is gone afterwards: keep focus
  // in the dialog, on its title.
  const title = useRef<HTMLHeadingElement>(null);
  const shown = useRef(started);
  useEffect(() => {
    if (shown.current === started) return;
    shown.current = started;
    title.current?.focus();
  }, [started]);
  return (
    <Modal
      label="First result"
      maxWidth={720}
      className="wizard first-result"
      {...(started === null
        ? {}
        : {
            onClose: () => {
              setOpen(false);
            },
          })}
    >
      {started === null ? (
        <ChooseSample
          titleRef={title}
          folder={folder}
          onFolder={setFolder}
          choice={choice}
          onChoice={setChoice}
          made={made}
          onStarted={setStarted}
        />
      ) : (
        <SampleRun
          titleRef={title}
          started={started}
          onAgain={(withoutAi) => {
            if (withoutAi) setChoice('none');
            setStarted(null);
          }}
        />
      )}
    </Modal>
  );
}

type TitleRef = React.RefObject<HTMLHeadingElement | null>;

function ChooseSample({
  titleRef,
  folder: typed,
  onFolder,
  choice,
  onChoice,
  made,
  onStarted,
}: {
  titleRef: TitleRef;
  folder: string;
  onFolder: (folder: string) => void;
  choice: ReaderAdapter | 'none' | null;
  onChoice: (choice: ReaderAdapter | 'none') => void;
  made: Map<SampleId, StoredWorkflow>;
  onStarted: (started: StartedSample) => void;
}): React.JSX.Element {
  const tools = useAppStore((s) => s.tools);
  const toolsChecked = useAppStore((s) => s.toolsChecked);
  const refreshTools = useAppStore((s) => s.refreshTools);
  const templates = useAppStore((s) => s.builtinTemplates);
  const setOpen = useAppStore((s) => s.setFirstResultOpen);
  const setWizardOpen = useAppStore((s) => s.setWizardOpen);
  const setLookout = useAppStore((s) => s.setLookout);
  const [starting, setStarting] = useState(false);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [git, setGit] = useState<{ folder: string; found: boolean } | null>(null);

  const readers = readerTools(tools);
  const signedIn = readers.find((r) => r.signedIn);
  // Until the person picks, a signed-in tool runs the sample.
  const picked = choice ?? (toolsChecked ? (signedIn?.adapter ?? 'none') : null);
  const reader = readers.find((r) => r.adapter === picked);
  const folder = typed.trim();
  const folderOk = isFullPath(folder);

  // Without AI the folder decides which sample runs, so look at it first.
  const lookForGit = picked === 'none' && folderOk;
  useEffect(() => {
    if (!lookForGit) return;
    let alive = true;
    const timer = setTimeout(() => {
      getBackend()
        .gitCurrentBranch(folder)
        .then(() => true)
        .catch(() => false)
        .then((found) => {
          if (alive) setGit({ folder, found });
        })
        .catch(() => undefined);
    }, 250);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [folder, lookForGit]);
  const lookedAt = git?.folder === folder ? git : null;

  const sample = sampleFor(reader !== undefined, folder, lookedAt?.found === true);
  const template = templates.find((t) => t.id === sample);
  const sampleName = template?.name ?? RUN_LABELS[sample];
  const needsFolder = reader !== undefined && folder === '';

  const run = (target: string): void => {
    setStarting(true);
    setError(null);
    void (async () => {
      try {
        const backend = getBackend();
        const store = useAppStore.getState();
        let readerId: string | null = null;
        if (reader !== undefined) {
          const { profile, isNew } = readerProfile(reader.adapter, store.profiles, tools);
          readerId = isNew ? (await backend.saveAgentProfile(profile)).id : profile.id;
          if (isNew) await store.refreshProfiles();
        }
        const before = made.get(sample);
        const definition =
          before?.definition ??
          (
            await backend.instantiateTemplate(
              sample,
              true,
              readerId === null ? {} : { planning: readerId },
            )
          ).workflow;
        const workflow = await backend.saveWorkflow(
          inYourWords(prepareSample(definition, sample, target, readerId)),
          before?.updatedAt,
        );
        made.set(sample, workflow);
        const { runId } = await backend.runWorkflow(
          workflow.id,
          {},
          {},
          workflow.updatedAt,
        );
        onStarted({ runId, workflow, adapter: reader?.adapter ?? null });
        // The first start is over once something runs. If saving that fails,
        // the next start only offers this screen again.
        await Promise.allSettled([
          completeOnboarding('later'),
          store.refreshWorkflows(),
          store.refreshRuns(),
        ]);
      } catch (err) {
        setError(errorMessage(err));
        setStarting(false);
      }
    })();
  };
  const skip = (then?: () => void): void => {
    void completeOnboarding('later')
      .then(() => {
        setOpen(false);
        then?.();
      })
      .catch((err: unknown) => {
        setError(errorMessage(err));
      });
  };

  const waiting =
    picked === null || (lookForGit && lookedAt === null) || template === undefined;
  const folderHint =
    folder !== '' && !folderOk
      ? 'Use the full path of the folder.'
      : reader !== undefined
        ? 'It can be a code project or any other folder with documents.'
        : folder === ''
          ? 'Choose one to see what changed in it. Without one, the sample checks this computer.'
          : lookedAt === null
            ? 'Looking for Git history…'
            : lookedAt.found
              ? 'Git history found.'
              : 'No Git history was found in this folder, so the sample checks this computer instead.';

  return (
    <>
      <div className="wizard-heading">
        <h2 className="wizard-title" ref={titleRef} tabIndex={-1}>
          See a first result
        </h2>
      </div>
      <div className="modal-body">
        <p className="wizard-lead">
          Start with a ready workflow. It runs on this computer, only reads, and shows its
          short report here.
        </p>
        <div className="first-result-fields">
          {readers.length > 0 && (
            <fieldset className="first-result-tools">
              <legend className="field-label">Run it with</legend>
              {readers.map((r) => (
                <label key={r.adapter} className="check-row">
                  <input
                    type="radio"
                    name="first-result-tool"
                    checked={picked === r.adapter}
                    onChange={() => {
                      onChoice(r.adapter);
                    }}
                  />
                  {r.name} {r.signedIn ? '(signed in)' : '(sign-in not confirmed)'}
                </label>
              ))}
              <label className="check-row">
                <input
                  type="radio"
                  name="first-result-tool"
                  checked={picked === 'none'}
                  onChange={() => {
                    onChoice('none');
                  }}
                />
                No AI
              </label>
            </fieldset>
          )}
          {signedIn === undefined && (
            <div className="first-result-search">
              <p className="field-hint" role="status">
                {!toolsChecked || checking
                  ? 'Looking for your AI tools…'
                  : readers.length === 0
                    ? 'Claude Code and Codex are not on this computer, so this sample runs without AI. You can connect an AI later.'
                    : 'Orchevia could not confirm that you are signed in, so this sample runs without AI unless you choose otherwise.'}
              </p>
              {toolsChecked && (
                <button
                  type="button"
                  className="btn btn-ghost btn-inline"
                  disabled={checking}
                  onClick={() => {
                    setChecking(true);
                    void refreshTools()
                      .catch((err: unknown) => {
                        setError(errorMessage(err));
                      })
                      .finally(() => {
                        setChecking(false);
                      });
                  }}
                >
                  Check again
                </button>
              )}
            </div>
          )}
          <div>
            <DirPicker
              id="first-result-folder"
              label={
                reader === undefined ? 'Git project (optional)' : 'Folder to explain'
              }
              example="project"
              value={typed}
              onChange={onFolder}
            />
            <p className="field-hint" role="status">
              {folderHint}
            </p>
          </div>
        </div>
        {picked !== null && (
          <section
            className="first-result-plan"
            aria-labelledby="first-result-plan-title"
          >
            <h3 id="first-result-plan-title">What will run</h3>
            <dl>
              <div>
                <dt>Workflow</dt>
                <dd>
                  <strong>{sampleName}</strong>
                  {sample === 'explain-project'
                    ? ': what the folder is, how it is organized and three next steps.'
                    : sample === 'change-report'
                      ? ': the branch, files that are not committed yet and the latest commits.'
                      : ': the system, free space and the tools your workflows can use.'}
                </dd>
              </div>
              <div>
                <dt>With</dt>
                <dd>
                  {reader === undefined
                    ? 'Two or three commands of this computer. No AI and no cost.'
                    : `${reader.name}, one AI step. It uses your own plan, with the limits and charges of your provider.`}
                </dd>
              </div>
              {sample !== 'computer-check' && (
                <div>
                  <dt>Folder</dt>
                  <dd>{folder === '' ? 'The folder you choose next' : folder}</dd>
                </div>
              )}
              <div>
                <dt>Safety</dt>
                <dd>
                  {reader === undefined
                    ? 'It only reads. Nothing leaves this computer.'
                    : `It only reads: ${reader.name} cannot change your files in this step. What it reads goes to your AI provider.`}
                </dd>
              </div>
              <div>
                <dt>You keep</dt>
                <dd>
                  {reader === undefined
                    ? 'The workflow, to open, change and run again.'
                    : 'The workflow and its helper, to open, change and run again.'}
                </dd>
              </div>
            </dl>
          </section>
        )}
        <LookoutOffer
          text="Or start without a workflow and without AI:"
          disabled={starting}
          onOpen={(target) => {
            skip(() => {
              setLookout(target);
            });
          }}
        />
        {error !== null && (
          <Notice
            variant="error"
            onDismiss={() => {
              setError(null);
            }}
          >
            {error}
          </Notice>
        )}
      </div>
      <div className="modal-footer wizard-nav">
        {needsFolder && canBrowse() ? (
          <BrowseButton
            pick="folder"
            text="Choose a folder and run"
            className="btn btn-primary"
            disabled={starting || waiting}
            onPicked={(path) => {
              onFolder(path);
              run(path);
            }}
          />
        ) : (
          <button
            type="button"
            className="btn btn-primary"
            disabled={
              starting || waiting || needsFolder || (reader !== undefined && !folderOk)
            }
            onClick={() => {
              run(folder);
            }}
          >
            {starting
              ? 'Starting…'
              : picked === null
                ? 'Run a sample'
                : RUN_LABELS[sample]}
          </button>
        )}
        <button
          type="button"
          className="btn"
          disabled={starting}
          onClick={() => {
            setOpen(false);
            setWizardOpen(true);
          }}
        >
          Answer setup questions
        </button>
        <button
          type="button"
          className="btn btn-ghost first-result-skip"
          disabled={starting}
          onClick={() => {
            skip();
          }}
        >
          Skip
        </button>
      </div>
    </>
  );
}

const FINISHED = ['succeeded', 'failed', 'cancelled'];

function SampleRun({
  titleRef,
  started,
  onAgain,
}: {
  titleRef: TitleRef;
  started: StartedSample;
  onAgain: (withoutAi: boolean) => void;
}): React.JSX.Element {
  const { runId, workflow, adapter } = started;
  const system = useSystem();
  const setOpen = useAppStore((s) => s.setFirstResultOpen);
  const setView = useAppStore((s) => s.setView);
  const [run, setRun] = useState<StoredRun | null>(null);
  const [results, setResults] = useState<StoredNodeResult[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [startedAt] = useState(() => Date.now());
  const status = run?.status ?? 'running';
  const finished = FINISHED.includes(status);

  useEffect(() => {
    if (finished) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = async (): Promise<void> => {
      try {
        const backend = getBackend();
        // The run first: a finished run's results are then complete.
        const next = await backend.getRun(runId);
        const rows = await backend.getRunResults(runId);
        if (!alive) return;
        setResults(rows);
        setRun(next);
        setError(null);
      } catch (err) {
        if (alive) setError(errorMessage(err));
      }
      if (!alive) return;
      setNow(Date.now());
      timer = setTimeout(
        () => {
          void read();
        },
        Math.max(1000, pairedBrowser()?.refreshDelayMs?.() ?? 0),
      );
    };
    void read();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [runId, finished]);
  // Home and Runs show the finished run as soon as this closes.
  useEffect(() => {
    if (!finished) return;
    const { refreshRuns, refreshActiveRuns } = useAppStore.getState();
    void Promise.allSettled([refreshRuns(), refreshActiveRuns()]);
  }, [finished]);

  const close = (): void => {
    setOpen(false);
  };
  const openRun = (): void => {
    void useAppStore
      .getState()
      .openRunInRuns(runId)
      .then((opened) => {
        if (opened) close();
      })
      .catch((err: unknown) => {
        setError(errorMessage(err));
      });
  };
  const change = (): void => {
    useAppStore.getState().selectWorkflow(workflow.id);
    setView('workflows');
    close();
  };
  const describe = (): void => {
    useAppStore.getState().setPendingIntent({ kind: 'generate', goal: '' });
    setView('workflows');
    close();
  };

  const progress = runProgress(workflow.definition, results);
  const report =
    status === 'succeeded' ? reportResult(workflow.definition, results) : undefined;
  const failedRow = [...results].reverse().find((r) => r.status === 'failed');
  const heading =
    status === 'succeeded'
      ? 'Your first result'
      : status === 'cancelled'
        ? 'You stopped the sample'
        : status === 'failed'
          ? 'The sample did not finish'
          : status === 'paused'
            ? 'The sample is waiting for you'
            : 'Running the sample';
  const done = progress.total - progress.toGo - progress.running.length;

  return (
    <>
      <div className="wizard-heading">
        <h2 className="wizard-title" ref={titleRef} tabIndex={-1}>
          {heading}
        </h2>
      </div>
      <div className="modal-body" aria-busy={!finished}>
        <p className="sr-only" role="status">
          {heading}
        </p>
        {!finished && status !== 'paused' && (
          <div className="first-result-progress">
            <p>
              <strong dir="auto">{progress.running[0] ?? workflow.name}</strong>{' '}
              <span className="field-hint">{formatSpan(now - startedAt)}</span>
            </p>
            <div
              className="home-progress"
              role="progressbar"
              aria-label="Sample progress"
              aria-valuemin={0}
              aria-valuemax={progress.total}
              aria-valuenow={done}
              aria-valuetext={`${String(done)} of ${String(progress.total)} steps done`}
            >
              <span
                style={{
                  width: `${String(Math.max(6, (100 * done) / Math.max(1, progress.total)))}%`,
                }}
              />
            </div>
            <p className="field-hint">
              You can close this. The run continues, and Runs shows its result.
            </p>
          </div>
        )}
        {status === 'paused' && <p>Open it in Runs to see what it needs.</p>}
        {status === 'succeeded' &&
          (report === undefined ? (
            <p>The run finished without a report. Open it in Runs to see each step.</p>
          ) : (
            <div className="first-result-report">
              <MarkdownText text={report.stdout.trim()} allowRaw={false} />
            </div>
          ))}
        {status === 'failed' && (
          <>
            <p className="first-result-problem">
              {failedRow?.error ?? 'Open it in Runs to see what happened.'}
            </p>
            {adapter !== null && (
              <p className="field-hint">
                If you are not signed in:{' '}
                {agentSignIn(adapter, system).replaceAll('`', '')} Or run a sample without
                AI.
              </p>
            )}
          </>
        )}
        {finished && (
          <p className="field-hint first-result-later">
            Setup questions about your work, permissions, notifications and apps wait on
            Home and in Settings.
          </p>
        )}
        {error !== null && (
          <Notice
            variant="error"
            onDismiss={() => {
              setError(null);
            }}
          >
            {error}
          </Notice>
        )}
      </div>
      <div className="modal-footer wizard-nav">
        {status === 'succeeded' ? (
          <>
            <button type="button" className="btn btn-primary" onClick={change}>
              Change this workflow
            </button>
            <button type="button" className="btn" onClick={describe}>
              Describe your own work
            </button>
          </>
        ) : finished ? (
          <>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => {
                onAgain(false);
              }}
            >
              Choose again
            </button>
            {adapter !== null && (
              <button
                type="button"
                className="btn"
                onClick={() => {
                  onAgain(true);
                }}
              >
                Use a sample without AI
              </button>
            )}
          </>
        ) : (
          status !== 'paused' && (
            <button
              type="button"
              className="btn"
              onClick={() => {
                void getBackend()
                  .cancelRun(runId)
                  .catch((err: unknown) => {
                    setError(errorMessage(err));
                  });
              }}
            >
              Stop
            </button>
          )
        )}
        <button type="button" className="btn btn-ghost" onClick={openRun}>
          Open in Runs
        </button>
      </div>
    </>
  );
}
