import { useEffect, useState } from 'react';
import { getBackend } from '../lib/backend';
import { errorMessage } from '../lib/errors';
import { readerProfile, readerTools, type ReaderAdapter } from '../lib/first-result';
import { completeOnboarding } from '../lib/onboarding';
import {
  EMPTY_PROFILE,
  MAX_ROLES,
  PERSONAL_SETTING,
  serializePersonalProfile,
  WORK_ROLES,
  type PersonalProfile,
} from '../lib/personal';
import { nameOf, taskWorkflow } from '../lib/repeated-work';
import { firstTasks, type TaskDrafts } from '../lib/role-examples';
import { useSimple } from '../lib/ui-mode';
import { ChooseView } from './ModeSwitch';
import { TryExampleButton } from './TryExample';
import type { Workflow } from '../lib/workflow';
import { useAppStore } from '../store';
import { Icon } from './Icon';
import { LookoutOffer } from './LookoutCards';
import { Notice } from './Notice';
import { Segmented } from './Segmented';

type TitleRef = React.RefObject<HTMLHeadingElement | null>;

export interface StartedTask {
  runId: string;
  definition: Workflow;
  adapter: ReaderAdapter;
}

/** The first question: everything after it fits the answer. */
export function WhatYouDo({
  titleRef,
  profile,
  onNext,
  onSkip,
}: {
  titleRef: TitleRef;
  profile: PersonalProfile | null;
  onNext: (profile: PersonalProfile) => void;
  onSkip: (then?: () => void) => void;
}): React.JSX.Element {
  const [roles, setRoles] = useState<readonly string[]>(profile?.roles ?? []);
  const simple = useSimple();
  const [all, setAll] = useState(false);
  const quick = ['office', 'localBusiness', 'sales', 'founder', 'developer', 'other'];
  const choices =
    !simple || all
      ? WORK_ROLES
      : WORK_ROLES.filter(({ id }) => roles.includes(id) || quick.includes(id)).sort(
          (a, b) => quick.indexOf(a.id) - quick.indexOf(b.id),
        );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = (then: (now: PersonalProfile) => void): void => {
    setBusy(true);
    const now = { ...(profile ?? EMPTY_PROFILE), roles: [...roles] };
    getBackend()
      .setSetting(PERSONAL_SETTING, serializePersonalProfile(now))
      .then(() => {
        setBusy(false);
        then(now);
      })
      .catch((err: unknown) => {
        setError(errorMessage(err));
        setBusy(false);
      });
  };
  return (
    <>
      <div className="wizard-heading">
        <h2 className="wizard-title" ref={titleRef} tabIndex={-1}>
          Welcome to Orchevia
        </h2>
      </div>
      <div className="modal-body">
        <ChooseView />
        <div className="wizard-example">
          <Icon name="sparkle" size={20} />
          <div>
            <strong>See it work without AI</strong>
            <p className="field-hint">
              Find late invoices and draft reminders using made-up data. Nothing is sent.
            </p>
          </div>
          <TryExampleButton
            beforeUse={(open) => {
              if (roles.length === 0) onSkip(open);
              else save(() => onSkip(open));
            }}
            disabled={busy}
          />
        </div>
        <p className="wizard-lead">
          Pick up to {MAX_ROLES} kinds of work for examples that fit you. You can skip
          this.
        </p>
        {simple && (
          <button
            type="button"
            className="btn btn-ghost"
            aria-expanded={all}
            aria-controls="welcome-roles"
            onClick={() => setAll(!all)}
          >
            {all ? 'Show fewer' : 'Show all kinds of work'}
          </button>
        )}
        <div
          className="first-work"
          id="welcome-roles"
          role="group"
          aria-label="Kinds of work"
        >
          {choices.map((role) => {
            const on = roles.includes(role.id);
            return (
              <button
                key={role.id}
                type="button"
                className="first-work-choice"
                aria-pressed={on}
                disabled={busy || (!on && roles.length >= MAX_ROLES)}
                onClick={() => {
                  setRoles(
                    on ? roles.filter((id) => id !== role.id) : [...roles, role.id],
                  );
                }}
              >
                <Icon name={role.icon} size={20} />
                <span>{role.label}</span>
              </button>
            );
          })}
        </div>
        {error !== null && <Notice variant="error">{error}</Notice>}
      </div>
      <div className="modal-footer wizard-nav">
        <button
          type="button"
          className="btn btn-primary"
          disabled={roles.length === 0 || busy}
          onClick={() => save(onNext)}
        >
          Show me what it can do
        </button>
        <button
          type="button"
          className="btn btn-ghost first-result-skip"
          disabled={busy}
          onClick={() => onSkip()}
        >
          Skip
        </button>
      </div>
    </>
  );
}

/** A real task from this person's work, with a text that is made up. */
export function FirstTask({
  titleRef,
  profile,
  drafts,
  onDrafts,
  choice,
  onChoice,
  onStarted,
  onBack,
  onFolder,
  onSkip,
}: {
  titleRef: TitleRef;
  profile: PersonalProfile | null;
  drafts: TaskDrafts;
  onDrafts: (drafts: TaskDrafts) => void;
  choice: ReaderAdapter | null;
  onChoice: (choice: ReaderAdapter) => void;
  onStarted: (started: StartedTask) => void;
  onBack: () => void;
  /** The samples that look at a folder or at this computer. */
  onFolder: () => void;
  onSkip: (then?: () => void) => void;
}): React.JSX.Element {
  const tools = useAppStore((s) => s.tools);
  const toolsChecked = useAppStore((s) => s.toolsChecked);
  const refreshTools = useAppStore((s) => s.refreshTools);
  const setLookout = useAppStore((s) => s.setLookout);
  const setDemo = useAppStore((s) => s.setDemo);
  const setConnectAiOpen = useAppStore((s) => s.setConnectAiOpen);
  // Any of them does a task on Home. Here only those do that change nothing.
  const connected = useAppStore((s) => s.profiles.length > 0);
  const tasks = firstTasks(profile);
  const at = Math.max(
    0,
    tasks.findIndex(({ label }) => label === drafts.at),
  );
  const label = tasks[at]?.label ?? '';
  const text = drafts.texts[label] ?? tasks[at]?.task ?? '';
  const [starting, setStarting] = useState(false);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const readers = readerTools(tools);
  const reader =
    readers.find((one) => one.adapter === choice) ?? readers.find((one) => one.signedIn);

  // Somebody who signs in meanwhile comes back to a page that knows it.
  useEffect(() => {
    if (reader !== undefined) return;
    const look = (): void => {
      if (!document.hidden) void refreshTools().catch(() => undefined);
    };
    window.addEventListener('focus', look);
    return () => {
      window.removeEventListener('focus', look);
    };
  }, [reader, refreshTools]);

  const start = (): void => {
    if (reader === undefined) return;
    setStarting(true);
    setError(null);
    void (async () => {
      try {
        const backend = getBackend();
        const store = useAppStore.getState();
        const { profile: helper, isNew } = readerProfile(
          reader.adapter,
          store.profiles,
          tools,
        );
        const profileId = isNew ? (await backend.saveAgentProfile(helper)).id : helper.id;
        if (isNew) await store.refreshProfiles();
        const definition = taskWorkflow({
          name: nameOf(text),
          prompt: text.trim().replace(/\{\{/g, '\\{{'),
          inputs: [],
          profileId,
        });
        const { runId } = await backend.doOnce(definition);
        onStarted({ runId, definition, adapter: reader.adapter });
        await Promise.allSettled([completeOnboarding('later'), store.refreshRuns()]);
      } catch (err) {
        setError(errorMessage(err));
        setStarting(false);
      }
    })();
  };

  return (
    <>
      <div className="wizard-heading">
        <h2 className="wizard-title" ref={titleRef} tabIndex={-1}>
          Try it with a real task
        </h2>
      </div>
      <div className="modal-body">
        <p className="wizard-lead">
          The texts are made up. Change them, or put in your own. The result comes right
          here, and nothing is sent to anybody else.
        </p>
        <Segmented
          label="Task"
          className="first-task-choice"
          value={String(at)}
          options={tasks.map(({ label }, index) => ({ value: String(index), label }))}
          onChange={(next) => {
            onDrafts({ ...drafts, at: tasks[Number(next)]?.label ?? null });
          }}
        />
        <textarea
          className="textarea prose first-task-text"
          aria-label="What the AI should do"
          rows={9}
          value={text}
          onChange={(event) => {
            const texts = { ...drafts.texts, [label]: event.target.value };
            onDrafts({ ...drafts, texts });
          }}
        />
        {reader !== undefined ? (
          <div className="first-task-by">
            {readers.length > 1 && (
              <label>
                Done by{' '}
                <select
                  className="select"
                  value={reader.adapter}
                  onChange={(event) => {
                    onChoice(event.target.value as ReaderAdapter);
                  }}
                >
                  {readers.map((one) => (
                    <option key={one.adapter} value={one.adapter}>
                      {one.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <p className="field-hint">
              {reader.name} does it with your own plan
              {reader.signedIn ? '' : ', if you are signed in there'}. It gets this text
              and cannot change anything on your computer.
            </p>
          </div>
        ) : connected ? (
          <div className="first-task-none">
            <p role="status">
              Your AI is connected. It does this task on Home, with the text that you have
              here.
            </p>
            <div className="step-row">
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => {
                  onSkip(() => {
                    const { homeTask, setHomeTask } = useAppStore.getState();
                    if (homeTask.trim() === '') setHomeTask(text);
                  });
                }}
              >
                Go on at Home
              </button>
            </div>
          </div>
        ) : (
          <div className="first-task-none">
            <p role="status">
              {!toolsChecked || checking
                ? 'Looking for your AI…'
                : 'A task needs an AI, and Orchevia found none here that is signed in. You can use the plan that you have for Claude or ChatGPT, a key, or a free model on your computer.'}
            </p>
            {toolsChecked && (
              <div className="step-row">
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => setConnectAiOpen(true)}
                >
                  Connect an AI
                </button>
                <button
                  type="button"
                  className="btn"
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
                  Look again
                </button>
              </div>
            )}
          </div>
        )}
        <LookoutOffer
          text="These work without an AI:"
          disabled={starting}
          onOpen={(target) => {
            onSkip(() => {
              setLookout(target);
            });
          }}
        >
          <button
            type="button"
            className="btn"
            disabled={starting}
            onClick={() => {
              onSkip(() => {
                setDemo('reply');
              });
            }}
          >
            Watch it catch a mistake
          </button>
          <button type="button" className="btn" disabled={starting} onClick={onFolder}>
            Look at a folder or this computer
          </button>
        </LookoutOffer>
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
        <button type="button" className="btn" disabled={starting} onClick={onBack}>
          Back
        </button>
        {reader !== undefined && (
          <button
            type="button"
            className="btn btn-primary"
            disabled={starting || text.trim() === ''}
            onClick={start}
          >
            {starting ? 'Starting…' : 'Do it now'}
          </button>
        )}
        <button
          type="button"
          className="btn btn-ghost first-result-skip"
          disabled={starting}
          onClick={() => {
            onSkip();
          }}
        >
          Skip
        </button>
      </div>
    </>
  );
}
