import { useEffect, useState } from 'react';
import { getBackend, mayEdit, pairedBrowser } from '../lib/backend';
import { errorMessage } from '../lib/errors';
import {
  hiddenLine,
  MAY_LEAVE,
  toldOf,
  type AiPreview,
  type Hidden,
  type SentText,
  type Told,
} from '../lib/private-mode';
import type { PrivateKind } from '../lib/private-text';
import { resultMetadata } from '../lib/run-controls';
import type { StoredNodeResult, Workflow } from '../lib/workflow';
import { Modal } from './Modal';
import { Notice } from './Notice';
import './PrivacyChoice.css';

const whereLine = (to: string, here: boolean): string =>
  here
    ? `${to} works on this computer. The text stays here.`
    : `${to} works outside this computer.`;

const hides = (hidden: Partial<Record<PrivateKind, number>> | undefined): boolean =>
  Object.values(hidden ?? {}).some((count) => count > 0);

/** The values behind the stand-ins, after a click and only at the computer. */
function HiddenValues({
  load,
}: {
  load: () => Promise<Hidden[]>;
}): React.JSX.Element | null {
  const [values, setValues] = useState<Hidden[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (pairedBrowser() !== null)
    return (
      <p className="field-hint">
        The hidden words are only shown on the computer itself.
      </p>
    );
  return (
    <>
      <button
        type="button"
        className="btn"
        aria-expanded={values !== null}
        onClick={() => {
          setError(null);
          // They are gone from the page then, and not only out of sight.
          if (values !== null) setValues(null);
          else
            load().then(setValues, (reason: unknown) => setError(errorMessage(reason)));
        }}
      >
        {values === null ? 'Show the hidden words' : 'Hide these words again'}
      </button>
      {error !== null && (
        <Notice variant="error" inline>
          {error}
        </Notice>
      )}
      {values !== null && (
        <dl className="hidden-values" aria-label="Hidden words">
          {values.map(({ label, value }) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd dir="auto">
                {value ?? 'Not kept, because it is a password or a key.'}
              </dd>
            </div>
          ))}
        </dl>
      )}
    </>
  );
}

function TextDialog({
  title,
  children,
  onClose,
}: {
  title: string;
  children: React.ReactNode;
  onClose: () => void;
}): React.JSX.Element {
  return (
    <Modal label={title} onClose={onClose} onBackdrop={onClose} maxWidth={720}>
      <h3 className="modal-title">{title}</h3>
      <div className="modal-body">{children}</div>
      <div className="modal-footer">
        <button type="button" className="btn" onClick={onClose}>
          Close
        </button>
      </div>
    </Modal>
  );
}

/** Before a run: the text that the AI of this step gets, as it would leave. */
export function WhatTheAiGets({
  workflow,
  nodeId,
  inputs = {},
}: {
  workflow: Workflow;
  nodeId: string;
  inputs?: Record<string, string>;
}): React.JSX.Element | null {
  const [open, setOpen] = useState(false);
  const [preview, setPreview] = useState<AiPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (!mayEdit()) return null;
  const show = (): void => {
    setOpen(true);
    setPreview(null);
    setError(null);
    getBackend()
      .previewAiText(workflow, nodeId, inputs)
      .then(setPreview, (reason: unknown) => setError(errorMessage(reason)));
  };
  return (
    <>
      <button type="button" className="btn" onClick={show}>
        What the AI gets
      </button>
      {open && (
        <TextDialog title="What the AI gets" onClose={() => setOpen(false)}>
          {error !== null && (
            <Notice variant="error" inline>
              {error}
            </Notice>
          )}
          {preview === null && error === null && <p role="status">Preparing the text…</p>}
          {preview !== null && (
            <>
              <ul className="ai-text-facts">
                <li>{whereLine(preview.to.name, preview.to.here)}</li>
                <li>What may leave this computer: {MAY_LEAVE[preview.mayLeave].name}.</li>
                {preview.refused === null && preview.mayLeave === 'hide' && (
                  <li>
                    {hides(preview.hidden)
                      ? `Hidden: ${hiddenLine(preview.hidden)}.`
                      : preview.to.here
                        ? 'Nothing is hidden, because the text stays here.'
                        : 'The rules found nothing to hide.'}
                  </li>
                )}
              </ul>
              {preview.refused !== null ? (
                <Notice variant="warn" inline>
                  This step does not start. {preview.refused}
                </Notice>
              ) : (
                <>
                  <pre
                    className="log-block ai-text"
                    dir="auto"
                    tabIndex={0}
                    aria-label="The exact text"
                  >
                    {preview.text}
                  </pre>
                  <p className="field-hint">
                    {preview.lastRun
                      ? 'With the values of the last run. Nothing was sent.'
                      : 'With example values where a run would fill in its own. Nothing was sent.'}
                    {preview.addsLimits &&
                      ' A run adds a line about the limits that are left.'}
                    {preview.getsMore &&
                      (preview.to.opensFiles
                        ? ' This program can open files by itself, and gets what is in them.'
                        : ' This AI may use files, the web or apps, and gets those texts as well.')}
                  </p>
                  {hides(preview.hidden) && (
                    <HiddenValues
                      load={() =>
                        getBackend().previewHiddenValues(workflow, nodeId, inputs)
                      }
                    />
                  )}
                </>
              )}
            </>
          )}
        </TextDialog>
      )}
    </>
  );
}

/** In a run: where the texts of an AI step went, what was hidden, and what it
 * really got. */
export function SentToAi({
  runId,
  row,
}: {
  runId: string;
  row: StoredNodeResult;
}): React.JSX.Element | null {
  const [open, setOpen] = useState(false);
  const told = toldOf(resultMetadata(row));
  if (told === null) return null;
  const left = told.leftOver ?? [];
  return (
    <>
      <div className="sent-to-ai">
        <span>
          {told.here
            ? `${told.to} worked on this computer. Nothing left it.`
            : hides(told.hidden)
              ? `Sent to ${told.to}, outside this computer. Hidden: ${hiddenLine(told.hidden ?? {})}.`
              : told.mayLeave === 'hide'
                ? `Sent to ${told.to}, outside this computer. The rules found nothing to hide.`
                : `Sent to ${told.to}, outside this computer.`}
        </span>
        {mayEdit() && (
          <button type="button" className="btn btn-ghost" onClick={() => setOpen(true)}>
            See what it got
          </button>
        )}
      </div>
      {told.mayLeave === 'hide' && !told.here && told.opensFiles === true && (
        <p className="field-hint">
          {told.to} could open files by itself. Nothing was hidden in them.
        </p>
      )}
      {left.length > 0 && (
        <Notice variant="warn" inline>
          The answer has stand-ins that Orchevia could not replace for certain:{' '}
          {left.join(', ')}. Read these places before you use it.
        </Notice>
      )}
      {open && (
        <SentDialog runId={runId} row={row} told={told} onClose={() => setOpen(false)} />
      )}
    </>
  );
}

function SentDialog({
  runId,
  row,
  told,
  onClose,
}: {
  runId: string;
  row: StoredNodeResult;
  told: Told;
  onClose: () => void;
}): React.JSX.Element {
  const [texts, setTexts] = useState<SentText[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    getBackend()
      .sentToAi(runId, row.id)
      .then(
        (found) => {
          if (alive) setTexts(found);
        },
        (reason: unknown) => {
          if (alive) setError(errorMessage(reason));
        },
      );
    return () => {
      alive = false;
    };
  }, [runId, row.id]);
  return (
    <TextDialog title="What the AI got" onClose={onClose}>
      <p>{whereLine(told.to, told.here)}</p>
      {error !== null && (
        <Notice variant="error" inline>
          {error}
        </Notice>
      )}
      {texts?.length === 0 && (
        <p className="field-hint">The text of this step was not kept.</p>
      )}
      {texts?.map(({ part, text, cut }, index) => (
        <section key={index}>
          <h4>{part === 'task' ? 'The question' : `The answer of the tool ${part}`}</h4>
          <pre
            className="log-block ai-text"
            dir="auto"
            tabIndex={0}
            aria-label={
              part === 'task' ? 'The question' : `The answer of the tool ${part}`
            }
          >
            {text}
          </pre>
          {cut && <p className="field-hint">Only the beginning of this text was kept.</p>}
        </section>
      ))}
      {hides(told.hidden) && texts !== null && texts.length > 0 && (
        <HiddenValues load={() => getBackend().hiddenFromAi(runId, row.id)} />
      )}
    </TextDialog>
  );
}
