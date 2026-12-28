import { useEffect, useRef, useState } from 'react';
import { agentSignIn } from '../lib/agents';
import { getBackend, mayRefresh } from '../lib/backend';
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
import { shown } from '../lib/language';
import { completeOnboarding } from '../lib/onboarding';
import {
  parsePersonalProfile,
  PERSONAL_SETTING,
  type PersonalProfile,
} from '../lib/personal';
import { isFullPath } from '../lib/paths';
import { pickedNameProblem } from '../lib/picked-names';
import { NO_DRAFTS } from '../lib/role-examples';
import { reportResult, runProgress, stepsDone } from '../lib/run-report';
import { inYourWords } from '../lib/your-words';
import {
  exactPathInput,
  type StoredNodeResult,
  type StoredRun,
  type StoredWorkflow,
  type Workflow,
} from '../lib/workflow';
import { useAppStore } from '../store';
import { BrowseButton, canBrowse, DirPicker } from './DirPicker';
import { FirstTask, WhatYouDo } from './FirstTask';
import { MarkdownText } from './Markdown';
import { Modal } from './Modal';
import { Notice } from './Notice';
import { useSystem } from './useSystem';

const RUN_LABELS: Record<SampleId, string> = {
  'explain-project': 'Explain this project',
  'change-report': 'Show what changed',
  'computer-check': 'Check this computer',
};

interface Started {
  runId: string;
  definition: Workflow;
  /** The workflow that stays. A task leaves none, unless the person keeps it. */
  workflowId: string | null;
  adapter: ReaderAdapter | null;
}

type Page = 'work' | 'task' | 'sample';

/**
 * The first screen: what the person does, then a real task from that work with
 * its result right here. Samples that look at a folder or at this computer, and
 * the setup questions, stay available from here, Home and Settings.
 */
export function FirstResult(): React.JSX.Element {
  const setOpen = useAppStore((s) => s.setFirstResultOpen);
  const [started, setStarted] = useState<Started | null>(null);
  const [page, setPage] = useState<Page | null>(null);
  const [personal, setPersonal] = useState<PersonalProfile | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [folder, setFolder] = useState('');
  const drafts = useAppStore((s) => s.taskDrafts);
  const [choice, setChoice] = useState<ReaderAdapter | 'none' | null>(null);
  // Running a sample again changes its workflow instead of adding another one.
  const [made] = useState(() => new Map<SampleId, StoredWorkflow>());
  // The button that starts or repeats a sample is gone afterwards: keep focus
  // in the dialog, on its title.
  const title = useRef<HTMLHeadingElement>(null);
  const shown = useRef<Started | Page | null>(null);
  useEffect(() => {
    const now = started ?? page;
    if (shown.current === now) return;
    // Not on the first page: the window itself takes the focus there.
    if (shown.current !== null) title.current?.focus();
    shown.current = now;
  }, [started, page]);
  useEffect(() => {
    let alive = true;
    getBackend()
      .getSetting(PERSONAL_SETTING)
      .then(parsePersonalProfile)
      .catch(() => null)
      .then((saved) => {
        if (!alive) return;
        setPersonal(saved);
        setPage((saved?.roles.length ?? 0) > 0 ? 'task' : 'work');
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);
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
              useAppStore.setState({ taskDrafts: NO_DRAFTS });
            },
          })}
    >
      {error !== null && <Notice variant="error">{error}</Notice>}
      {started !== null ? (
        <SampleRun
          titleRef={title}
          started={started}
          onAgain={(withoutAi) => {
            if (withoutAi) {
              setChoice('none');
              setPage('sample');
            }
            setStarted(null);
          }}
        />
      ) : page === 'work' ? (
        <WhatYouDo
          titleRef={title}
          profile={personal}
          onNext={(now) => {
            setPersonal(now);
            setPage('task');
          }}
          onSkip={skip}
        />
      ) : page === 'task' ? (
        <FirstTask
          titleRef={title}
          profile={personal}
          drafts={drafts}
          onDrafts={(taskDrafts) => useAppStore.setState({ taskDrafts })}
          choice={choice === 'none' ? null : choice}
          onChoice={setChoice}
          onStarted={(task) => setStarted({ ...task, workflowId: null })}
          onBack={() => setPage('work')}
          onFolder={() => setPage('sample')}
          onSkip={skip}
        />
      ) : page === 'sample' ? (
        <ChooseSample
          titleRef={title}
          folder={folder}
          onFolder={setFolder}
          choice={choice}
          onChoice={setChoice}
          made={made}
          onStarted={setStarted}
          onBack={() => setPage('task')}
        />
      ) : null}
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
  onBack,
}: {
  titleRef: TitleRef;
  folder: string;
  onFolder: (folder: string) => void;
  choice: ReaderAdapter | 'none' | null;
  onChoice: (choice: ReaderAdapter | 'none') => void;
  made: Map<SampleId, StoredWorkflow>;
  onStarted: (started: Started) => void;
  onBack: () => void;
}): React.JSX.Element {
  const tools = useAppStore((s) => s.tools);
  const toolsChecked = useAppStore((s) => s.toolsChecked);
  const refreshTools = useAppStore((s) => s.refreshTools);
  const templates = useAppStore((s) => s.builtinTemplates);
  const setOpen = useAppStore((s) => s.setFirstResultOpen);
  const setWizardOpen = useAppStore((s) => s.setWizardOpen);
  const [starting, setStarting] = useState(false);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [git, setGit] = useState<{ folder: string; found: boolean } | null>(null);

  const readers = readerTools(tools);
  const signedIn = readers.find((r) => r.signedIn);
  // Until the person picks, a signed-in tool runs the sample.
  const picked = choice ?? (toolsChecked ? (signedIn?.adapter ?? 'none') : null);
  const reader = readers.find((r) => r.adapter === picked);
  const folder = typed.trim() === '' ? '' : exactPathInput(typed);
  const problem = pickedNameProblem(folder);
  const folderOk = isFullPath(folder) && problem === null;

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
        onStarted({
          runId,
          definition: workflow.definition,
          workflowId: workflow.id,
          adapter: reader?.adapter ?? null,
        });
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

  const waiting =
    picked === null || (lookForGit && lookedAt === null) || template === undefined;
  const folderHint =
    folder !== '' && !folderOk
      ? (problem ?? 'Use the full path of the folder.')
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
          Look at a folder or this computer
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
        <button
          type="button"
          className="btn btn-ghost first-result-skip"
          disabled={starting}
          onClick={onBack}
        >
          Back
        </button>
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
  started: Started;
  onAgain: (withoutAi: boolean) => void;
}): React.JSX.Element {
  const { runId, definition, workflowId, adapter } = started;
  const system = useSystem();
  const setOpen = useAppStore((s) => s.setFirstResultOpen);
  const setView = useAppStore((s) => s.setView);
  const [run, setRun] = useState<StoredRun | null>(null);
  const [results, setResults] = useState<StoredNodeResult[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [gone, setGone] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [startedAt] = useState(() => Date.now());
  const status = run?.status ?? 'running';
  const finished = gone || FINISHED.includes(status);

  useEffect(() => {
    if (finished) return;
    let alive = true;
    let busy = false;
    let last = 0;
    const read = async (): Promise<void> => {
      setNow(Date.now());
      // The connection can be quick again long before the next look was due.
      if (busy || (last !== 0 && !mayRefresh(last))) return;
      busy = true;
      try {
        const backend = getBackend();
        // The run first: a finished run's results are then complete.
        const next = await backend.getRun(runId);
        const rows = await backend.getRunResults(runId);
        if (!alive) return;
        // Somebody deleted it on another page or device.
        if (next === null) setGone(true);
        setResults(rows);
        setRun(next);
        setError(null);
      } catch (err) {
        if (alive) setError(errorMessage(err));
      }
      busy = false;
      last = Date.now();
    };
    void read();
    const again = (): void => void read();
    const timer = setInterval(again, 1000);
    document.addEventListener('visibilitychange', again);
    return () => {
      alive = false;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', again);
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
  const change = (id: string): void => {
    useAppStore.getState().selectWorkflow(id);
    setView('workflows');
    close();
  };
  const describe = (): void => {
    useAppStore.getState().setPendingIntent({ kind: 'generate', goal: '' });
    setView('workflows');
    close();
  };

  const progress = runProgress(definition, results);
  const report = status === 'succeeded' ? reportResult(definition, results) : undefined;
  const failedRow = [...results].reverse().find((r) => r.status === 'failed');
  const heading = gone
    ? 'It is not there any more'
    : status === 'succeeded'
      ? 'Your first result'
      : status === 'cancelled'
        ? 'You stopped it'
        : status === 'failed'
          ? 'It did not finish'
          : status === 'paused'
            ? 'It is waiting for you'
            : 'Working on it';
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
              <strong dir="auto">{progress.running[0] ?? definition.name}</strong>{' '}
              <span className="field-hint">{formatSpan(now - startedAt)}</span>
            </p>
            <div
              className="home-progress"
              role="progressbar"
              aria-label="Progress"
              aria-valuemin={0}
              aria-valuemax={progress.total}
              aria-valuenow={done}
              aria-valuetext={stepsDone(done, progress.total)}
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
        {gone && <p>That run is not there any more. It may have been deleted.</p>}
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
                {shown(agentSignIn(adapter, system)).replaceAll('`', '')} Or run a sample
                without AI.
              </p>
            )}
          </>
        )}
        {finished && (
          <p className="field-hint first-result-later">
            {workflowId === null &&
              status === 'succeeded' &&
              'Open it in Runs to keep it as a workflow or to let it repeat. '}
            The setup questions about permissions, notifications and apps wait on Home and
            in Settings.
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
            {workflowId === null ? (
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => {
                  onAgain(false);
                }}
              >
                Try another one
              </button>
            ) : (
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => {
                  change(workflowId);
                }}
              >
                Change this workflow
              </button>
            )}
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
        {!gone && (
          <button type="button" className="btn btn-ghost" onClick={openRun}>
            Open in Runs
          </button>
        )}
      </div>
    </>
  );
}
