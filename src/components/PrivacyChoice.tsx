import { useEffect, useId, useState } from 'react';
import { getBackend, mayEdit, pairedBrowser } from '../lib/backend';
import { computerMessage } from '../lib/lookout';
import {
  EVERYTHING,
  likeForAll,
  MAY_LEAVE,
  MAY_LEAVE_TITLE,
  ownPrivacy,
  tidy,
  withPrivacy,
  type MayLeave,
  type Privacy,
} from '../lib/private-mode';
import { kindName, PRIVATE_KINDS } from '../lib/private-text';
import type { Workflow } from '../lib/workflow';
import { useAppStore } from '../store';
import { Modal } from './Modal';
import { Notice, useNoticeMessage } from './Notice';
import './PrivacyChoice.css';

const CHOICES: readonly MayLeave[] = ['everything', 'hide', 'local'];

/** The three choices, and what is hidden. `forAll` adds “Like all workflows”. */
export function PrivacyFields({
  value,
  forAll,
  disabled = false,
  onChange,
}: {
  value: Privacy | undefined;
  forAll?: Privacy;
  disabled?: boolean;
  onChange: (value: Privacy | undefined) => void;
}): React.JSX.Element {
  const id = useId();
  const option = (
    key: string,
    title: string,
    text: string,
    chosen: boolean,
    choose: () => void,
  ): React.JSX.Element => (
    <label key={key} className={`access-option${chosen ? ' selected' : ''}`}>
      <input
        type="radio"
        name={id}
        value={key}
        checked={chosen}
        disabled={disabled}
        onChange={choose}
      />
      <span>
        <strong>{title}</strong>
        <span className="field-hint">{text}</span>
      </span>
    </label>
  );
  return (
    <div className="privacy-fields">
      <div role="radiogroup" aria-label={MAY_LEAVE_TITLE} className="access-options">
        {forAll !== undefined &&
          option(
            'all',
            likeForAll(forAll),
            'It follows the choice under Settings → General.',
            value === undefined,
            () => onChange(undefined),
          )}
        {CHOICES.map((mayLeave) =>
          option(
            mayLeave,
            MAY_LEAVE[mayLeave].name,
            MAY_LEAVE[mayLeave].text,
            value?.mayLeave === mayLeave,
            () => onChange({ mayLeave }),
          ),
        )}
      </div>
      {value?.mayLeave === 'hide' && (
        <>
          <fieldset className="privacy-kinds" disabled={disabled}>
            <legend>What is hidden</legend>
            {PRIVATE_KINDS.map((kind) => {
              const shown = value.shown ?? [];
              return (
                <label key={kind} className="check-row">
                  <input
                    type="checkbox"
                    checked={!shown.includes(kind)}
                    onChange={(e) =>
                      onChange(
                        tidy({
                          ...value,
                          shown: e.target.checked
                            ? shown.filter((one) => one !== kind)
                            : [...shown, kind],
                        }),
                      )
                    }
                  />
                  <span>{kindName(kind)}</span>
                </label>
              );
            })}
          </fieldset>
          <label className="check-row">
            <input
              type="checkbox"
              disabled={disabled}
              checked={value.openFiles === true}
              onChange={(e) => onChange(tidy({ ...value, openFiles: e.target.checked }))}
            />
            <span>
              <strong>Also use AI programs that open files by themselves</strong>
              <span className="field-hint">
                Such as Claude Code or Codex. The question gets stand-ins, but nothing is
                hidden in the files that they open. Without this, a step with such a
                program does not start.
              </span>
            </span>
          </label>
        </>
      )}
    </div>
  );
}

/** The choice of one workflow. */
export function PrivacyDialog({
  workflow,
  onSave,
  onClose,
}: {
  workflow: Workflow;
  onSave: (workflow: Workflow) => void;
  onClose: () => void;
}): React.JSX.Element {
  const forAll = useAppStore((s) => s.privacy.forAll);
  const [value, setValue] = useState(ownPrivacy(workflow));
  return (
    <Modal
      label={MAY_LEAVE_TITLE}
      onClose={onClose}
      onBackdrop={onClose}
      maxWidth={600}
      className="privacy-dialog"
    >
      <h3 className="modal-title">{MAY_LEAVE_TITLE}</h3>
      <div className="modal-body">
        <p className="field-hint">
          It counts for every new run of this workflow, and for the workflows that it
          runs.
        </p>
        <PrivacyFields value={value} forAll={forAll} onChange={setValue} />
      </div>
      <div className="modal-footer">
        <button type="button" className="btn btn-ghost" onClick={onClose}>
          Cancel
        </button>
        <button
          type="button"
          className="btn btn-primary"
          onClick={() => {
            onSave(withPrivacy(workflow, value));
            onClose();
          }}
        >
          Save
        </button>
      </div>
    </Modal>
  );
}

/** The line in the settings of a workflow, with the button that changes it. */
export function WorkflowPrivacy({
  workflow,
  onSave,
}: {
  workflow: Workflow;
  onSave: (workflow: Workflow) => void;
}): React.JSX.Element {
  const forAll = useAppStore((s) => s.privacy.forAll);
  const [open, setOpen] = useState(false);
  const own = ownPrivacy(workflow);
  return (
    <div className="field privacy-line">
      <span className="field-label" id="workflow-privacy-label">
        {MAY_LEAVE_TITLE}
      </span>
      <div className="privacy-line-value">
        <span id="workflow-privacy-value">
          {own === undefined ? likeForAll(forAll) : MAY_LEAVE[own.mayLeave].name}
        </span>
        {mayEdit() && (
          <button
            type="button"
            className="btn"
            aria-label={`Change ${MAY_LEAVE_TITLE}`}
            aria-describedby="workflow-privacy-value"
            onClick={() => setOpen(true)}
          >
            Change
          </button>
        )}
      </div>
      {open && (
        <PrivacyDialog
          workflow={workflow}
          onSave={onSave}
          onClose={() => setOpen(false)}
        />
      )}
    </div>
  );
}

/** The choice for all workflows, and the person's own words to hide. */
export function PrivacySection(): React.JSX.Element {
  const { forAll } = useAppStore((s) => s.privacy);
  const save = useAppStore((s) => s.savePrivacyDefault);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const edits = mayEdit();
  return (
    <section
      id="settings-privacy"
      className="settings-card"
      aria-labelledby="settings-privacy-title"
      tabIndex={-1}
    >
      <h2 id="settings-privacy-title" className="section-title">
        {MAY_LEAVE_TITLE}
      </h2>
      <p className="field-hint">
        For every workflow without its own choice, and for the AI that writes drafts. Open
        “What the AI gets” in a step to see the exact text.
      </p>
      <PrivacyFields
        value={forAll}
        disabled={busy || !edits}
        onChange={(value) => {
          setBusy(true);
          setError(null);
          save(value ?? EVERYTHING)
            .catch((reason: unknown) => setError(computerMessage(reason)))
            .finally(() => setBusy(false));
        }}
      />
      {error !== null && (
        <Notice variant="error" inline>
          {error}
        </Notice>
      )}
      {!edits && <p className="field-hint">Only full control can change this.</p>}
      {pairedBrowser() === null && <OwnWords />}
    </section>
  );
}

/** "Always hide these words". It never leaves this computer. */
function OwnWords(): React.JSX.Element {
  const [saved, setSaved] = useState<string[] | null>(null);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage, variant, event] = useNoticeMessage();
  useEffect(() => {
    let alive = true;
    getBackend()
      .ownHiddenWords()
      .then(
        (words) => {
          if (!alive) return;
          setSaved(words);
          setText(words.join('\n'));
        },
        () => undefined,
      );
    return () => {
      alive = false;
    };
  }, []);
  const save = (): void => {
    setBusy(true);
    getBackend()
      .saveOwnHiddenWords(text.split('\n'))
      .then((words) => {
        setSaved(words);
        setText(words.join('\n'));
        setMessage('Saved the words.');
        return useAppStore.getState().refreshPrivacy();
      })
      .catch((reason: unknown) => setMessage(computerMessage(reason), 'error'))
      .finally(() => setBusy(false));
  };
  return (
    <div className="field privacy-words">
      <label className="field-label" htmlFor="privacy-words">
        Always hide these words
      </label>
      <textarea
        id="privacy-words"
        className="input"
        dir="auto"
        rows={4}
        value={text}
        disabled={saved === null || busy}
        aria-describedby="privacy-words-hint"
        placeholder="One name or word on each line"
        onChange={(e) => setText(e.target.value)}
      />
      <span id="privacy-words-hint" className="field-hint">
        Names of customers, projects or places that rules cannot know. They count where
        “Hide personal data first” is chosen. The list stays on this computer and is in no
        workflow, export or browser. A backup of this computer has it.
      </span>
      {message !== null && (
        <Notice variant={variant} eventId={event} inline>
          {message}
        </Notice>
      )}
      <button
        type="button"
        className="btn"
        disabled={saved === null || busy || text === saved.join('\n')}
        onClick={save}
      >
        Save the words
      </button>
    </div>
  );
}
