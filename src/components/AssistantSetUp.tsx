// Setting up an assistant: its jobs, what it should know, and what it may do.
import { useState } from 'react';
import { profileOptionLabel, type AgentProfile } from '../lib/agents';
import { mayAct } from '../lib/ai-services';
import {
  jobSource,
  SOURCE_WORDS,
  templateAsksAi,
  type AssistantJob,
  type AssistantKind,
  type AssistantView,
  type Business,
} from '../lib/assistants';
import { getBackend } from '../lib/backend';
import { errorMessage } from '../lib/errors';
import { shown } from '../lib/language';
import type { WorkflowTemplate } from '../lib/generation';
import { useAppStore } from '../store';
import { KnowledgeFields } from './AssistantKnowledge';
import { Modal } from './Modal';
import { Notice } from './Notice';
import { Unsaved } from './useUnsaved';

const AI_LABEL = 'AI that writes the drafts';

/** What the chosen AI gets, and what it can do that Orchevia does not see. */
function AboutAi({ profile }: { profile: AgentProfile | undefined }): React.JSX.Element {
  return (
    <>
      <span className="field-hint">
        It gets the texts that a job works with. “What may leave this computer” on the
        page of a workflow shows and limits that.
      </span>
      {mayAct(profile?.connection) && (
        <Notice inline variant="warn">
          This agent works in its own system and can send or change things there. Orchevia
          cannot see or stop that.
        </Notice>
      )}
    </>
  );
}

/** The same for a device that starts tasks and does not choose the AI. */
export function ChosenAi({
  profile,
}: {
  profile: AgentProfile | undefined;
}): React.JSX.Element {
  if (profile === undefined)
    return (
      <Notice inline variant="warn">
        No AI is chosen for this assistant. A device with full control has to choose one
        first.
      </Notice>
    );
  return (
    <div className="field">
      <span className="field-label">{AI_LABEL}</span>
      <span>{profileOptionLabel(profile)}</span>
      <AboutAi profile={profile} />
    </div>
  );
}

/** The AI for the jobs. */
export function ChooseAi({
  id,
  value,
  onChange,
}: {
  id: string;
  value: string;
  onChange: (id: string) => void;
}): React.JSX.Element {
  const profiles = useAppStore((s) => s.profiles);
  const setWizardOpen = useAppStore((s) => s.setWizardOpen);
  if (profiles.length === 0)
    return (
      <Notice inline variant="warn">
        <p>No AI is set up yet. Jobs that work without an AI can start already.</p>
        <button type="button" className="btn" onClick={() => setWizardOpen(true)}>
          Set up an AI
        </button>
      </Notice>
    );
  const chosen = profiles.find((one) => one.id === value);
  return (
    <div className="field">
      <label className="field-label" htmlFor={id}>
        {AI_LABEL}
      </label>
      <select
        id={id}
        className="input"
        value={chosen?.id ?? ''}
        onChange={(e) => onChange(e.target.value)}
      >
        <option value="" disabled>
          Choose…
        </option>
        {profiles.map((profile) => (
          <option key={profile.id} value={profile.id}>
            {profileOptionLabel(profile)}
          </option>
        ))}
      </select>
      <AboutAi profile={chosen} />
    </div>
  );
}

const STEPS = ['Its jobs', 'What it should know', 'What it may do'] as const;

export function AssistantSetUpWindow({
  kind,
  business: before,
  view,
  onClose,
  onDone,
}: {
  kind: AssistantKind;
  business: Business;
  /** There already: more jobs come to it. */
  view: AssistantView | undefined;
  onClose: () => void;
  onDone: () => void;
}): React.JSX.Element {
  const templates = useAppStore((s) => s.builtinTemplates);
  const profiles = useAppStore((s) => s.profiles);
  const [step, setStep] = useState(0);
  const there = new Set(view?.jobs.map(({ job }) => job));
  const [jobs, setJobs] = useState<string[]>(
    view === undefined ? kind.jobs.filter((job) => job.on).map((job) => job.id) : [],
  );
  const [business, setBusiness] = useState(before);
  const [extra, setExtra] = useState(view?.extra ?? '');
  // A single AI needs no question, and more than one is never guessed.
  const [profile, setProfile] = useState(
    view !== undefined && view.profile !== ''
      ? view.profile
      : profiles.length === 1
        ? (profiles[0]?.id ?? '')
        : '',
  );
  const typed = JSON.stringify([[...jobs].sort(), business, extra, profile]);
  const [opened] = useState(typed);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const templateOf = (job: AssistantJob): WorkflowTemplate | undefined =>
    templates.find((one) => one.id === job.template);
  const asksAi = (job: AssistantJob): boolean => {
    const template = templateOf(job);
    return template !== undefined && templateAsksAi(template);
  };
  const chosen = kind.jobs.filter((job) => jobs.includes(job.id));
  const needsAi = chosen.some(asksAi);
  const hasAi = profiles.some((one) => one.id === profile);

  const go = (to: number): void => {
    if (to > 0 && chosen.length === 0) {
      setError('Choose at least one job.');
      return;
    }
    if (to > 0 && needsAi && !hasAi) {
      setError(
        profiles.length === 0
          ? 'Set up an AI first, or choose only jobs that work without one.'
          : 'Choose the AI that writes the drafts.',
      );
      return;
    }
    setError(null);
    setStep(to);
  };
  const finish = (): void => {
    setBusy(true);
    setError(null);
    getBackend()
      .setUpAssistant({
        id: kind.id,
        jobs,
        business,
        extra,
        // Jobs without an AI showed no choice, so there is none to keep.
        profile: needsAi && hasAi ? profile : '',
      })
      .then(onDone)
      .catch((err: unknown) => {
        setError(errorMessage(err));
        setBusy(false);
      });
  };
  const title = view === undefined ? `Set up ${kind.name}` : `More jobs for ${kind.name}`;
  return (
    <Modal label={title} maxWidth={680} className="assistant-window" onClose={onClose}>
      <Unsaved changed={!busy && typed !== opened} />
      <h2 className="modal-title">{title}</h2>
      <div className="modal-body assistant-form" key={step}>
        <p className="field-hint" role="status">
          Step {step + 1} of {STEPS.length}: {STEPS[step]}
        </p>
        {step === 0 && (
          <>
            <fieldset className="assistant-choices">
              <legend className="field-label">Which work should it prepare?</legend>
              {kind.jobs.map((job) => (
                <label key={job.id} className="check-row assistant-choice">
                  <input
                    type="checkbox"
                    checked={there.has(job.id) || jobs.includes(job.id)}
                    disabled={there.has(job.id)}
                    onChange={(e) =>
                      setJobs((now) =>
                        e.target.checked
                          ? [...now, job.id]
                          : now.filter((one) => one !== job.id),
                      )
                    }
                  />
                  <span>
                    <strong>{shown(job.name)}</strong>
                    <span className="field-hint">
                      {job.about} {there.has(job.id) && 'It has this job already.'}
                      {!there.has(job.id) && !asksAi(job) && 'Works without an AI.'}
                    </span>
                  </span>
                </label>
              ))}
            </fieldset>
            {needsAi && (
              <ChooseAi id="assistant-ai" value={profile} onChange={setProfile} />
            )}
          </>
        )}
        {step === 1 && (
          <KnowledgeFields
            kind={kind}
            business={business}
            extra={extra}
            onBusiness={setBusiness}
            onExtra={setExtra}
          />
        )}
        {step === 2 && (
          <>
            <section aria-labelledby="assistant-may">
              <h3 id="assistant-may" className="section-title">
                It prepares, you decide
              </h3>
              <ul className="assistant-never">
                <li>It writes drafts and lists on this computer. You send them.</li>
                {kind.never.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            </section>
            <section aria-labelledby="assistant-source">
              <h3 id="assistant-source" className="section-title">
                Where the work comes from
              </h3>
              <ul className="assistant-sources">
                {chosen.map((job) => {
                  const template = templateOf(job);
                  return (
                    <li key={job.id}>
                      <strong>{shown(job.name)}</strong>
                      <span className="field-hint">
                        {template !== undefined && SOURCE_WORDS[jobSource(template)]}
                      </span>
                    </li>
                  );
                })}
              </ul>
              <p className="field-hint">
                You choose the mailbox, the folder or the table later, on the page of the
                assistant. Try each job with made-up examples first.
              </p>
            </section>
            <p>
              Nothing starts now. Orchevia makes one workflow for each job, and you can
              change every one of them.
            </p>
          </>
        )}
      </div>
      <div className="modal-footer">
        {error !== null && (
          <Notice inline variant="error">
            {error}
          </Notice>
        )}
        {step > 0 && (
          <button type="button" className="btn" onClick={() => go(step - 1)}>
            Back
          </button>
        )}
        {step < STEPS.length - 1 ? (
          <button type="button" className="btn btn-primary" onClick={() => go(step + 1)}>
            Next
          </button>
        ) : (
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy}
            onClick={finish}
          >
            {busy ? 'Setting up…' : view === undefined ? 'Set it up' : 'Add the jobs'}
          </button>
        )}
      </div>
    </Modal>
  );
}
