import { useEffect, useMemo, useState } from 'react';
import type { AdvisorState } from '../lib/advisor';
import { advisorReport } from '../lib/advisor-report';
import { titleOf } from '../lib/advisor-text';
import { getBackend } from '../lib/backend';
import { errorMessage } from '../lib/errors';
import {
  copyHtml,
  copyMarkdown,
  copyNote,
  replaced,
  withWords,
  type Replacement,
} from '../lib/share-copy';
import './Benefit.css';
import { MarkdownText } from './Markdown';
import { Modal } from './Modal';
import { Notice, useNoticeMessage } from './Notice';

const FILE = 'What Orchevia could prepare';

/** The result for somebody else, such as a partner or a tax adviser. The
 * person reads it here first, and it goes nowhere until they save it. */
export function AdvisorReport({
  state,
  onClose,
}: {
  state: AdvisorState;
  onClose: () => void;
}): React.JSX.Element {
  const [withNames, setWithNames] = useState(false);
  const [found, setFound] = useState<Replacement[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [now] = useState(() => new Date().toISOString());
  const [message, setMessage, variant, eventId] = useNoticeMessage();
  const words = state.tasks
    .flatMap((task) => [titleOf(task), ...(task.steps ?? []).map(({ text }) => text)])
    .join('\n\n');
  useEffect(() => {
    let alive = true;
    getBackend()
      .findPrivateText(words, [])
      .then((private_) => {
        if (alive) setFound(withWords([], private_, words));
      })
      .catch((err: unknown) => {
        if (alive) setProblem(errorMessage(err));
      });
    return () => {
      alive = false;
    };
  }, [words]);
  const report = useMemo(
    () => (found ? replaced(advisorReport(state, withNames, now), found) : null),
    [found, state, withNames, now],
  );
  const save = (name: string, text: string): void => {
    setBusy(true);
    setMessage(null);
    getBackend()
      .saveTextAs(name, text)
      .then((path) => {
        if (path !== null) setMessage(`Saved to ${path}.`);
      })
      .catch((err: unknown) => setMessage(errorMessage(err), 'error'))
      .finally(() => setBusy(false));
  };
  return (
    <Modal
      label="A report for others"
      className="benefit-window"
      maxWidth={860}
      onClose={onClose}
      closeDisabled={busy}
    >
      <h2 className="modal-title">A report for others</h2>
      <div className="modal-body benefit-copy">
        <p>
          It says what was seen, what is assumed and how each number is calculated.
          Nothing is sent anywhere. You save it and give it to whom you want.
        </p>
        <label className="check-row">
          <input
            type="checkbox"
            checked={withNames}
            onChange={(event) => setWithNames(event.target.checked)}
          />
          <span>
            Write the names of files, subjects, steps and columns into it
            <span className="field-hint">
              Without them, the report only says what kind of work it is.
            </span>
          </span>
        </label>
        {problem !== null && (
          <Notice inline variant="error">
            {problem}
          </Notice>
        )}
        {report === null ? (
          problem === null && <p role="status">Preparing the report…</p>
        ) : (
          <>
            <div
              className="benefit-preview is-report advisor-preview"
              role="region"
              aria-label="Preview of the report"
              tabIndex={0}
            >
              <MarkdownText text={report} allowRaw={false} />
            </div>
            <p className="field-hint">
              These words go on top of it: “{copyNote(report, found ?? [])}”
            </p>
          </>
        )}
      </div>
      <div className="modal-footer">
        {message !== null && (
          <Notice inline variant={variant} eventId={eventId}>
            {message}
          </Notice>
        )}
        {report !== null && (
          <>
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={() => save(`${FILE}.md`, copyMarkdown(report, found ?? []))}
            >
              Save as Markdown…
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy}
              onClick={() => save(`${FILE}.html`, copyHtml(report, found ?? []))}
            >
              Save as a web page…
            </button>
          </>
        )}
      </div>
    </Modal>
  );
}
