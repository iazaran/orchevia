import { useEffect, useMemo, useState } from 'react';
import { getBackend } from '../lib/backend';
import { checksum, type TableFile } from '../lib/benefit-report';
import { errorMessage } from '../lib/errors';
import { formatBytes } from '../lib/outputs';
import {
  copyHtml,
  copyMarkdown,
  copyNote,
  replaced,
  withWords,
  type Replacement,
} from '../lib/share-copy';
import { MarkdownText } from './Markdown';
import { Modal } from './Modal';
import { Notice, useNoticeMessage } from './Notice';

interface Made {
  report: string;
  table: string;
  all: Replacement[];
}

/**
 * A report and its table for somebody who wants to check the numbers. The
 * person reads both here first. Nothing leaves this window until they save it.
 */
export function BenefitCopy({
  title,
  fileName,
  names,
  own,
  table,
  report,
  onClose,
}: {
  title: string;
  /** Without an ending. */
  fileName: string;
  /** The workflows that it is about. */
  names: readonly string[];
  /** What a person typed in their own words. */
  own: readonly string[];
  table: (names: readonly string[]) => string;
  /** `hide` puts neutral words for private details in the words of a person. */
  report: (
    names: readonly string[],
    file: TableFile,
    hide: (text: string) => string,
  ) => string;
  onClose: () => void;
}): React.JSX.Element {
  const [withNames, setWithNames] = useState(false);
  const [found, setFound] = useState<Replacement[] | null>(null);
  const [made, setMade] = useState<Made | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage, variant, eventId] = useNoticeMessage();
  const words = own.join('\n\n');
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
  const shown = useMemo(
    () =>
      withNames || names.length === 0
        ? names
        : names.map((_, index) => `Workflow ${String(index + 1)}`),
    [names, withNames],
  );
  const tableName = `${fileName}.csv`;
  useEffect(() => {
    if (found === null) return;
    let alive = true;
    const lines = table(shown);
    checksum(lines)
      .then((sum) => {
        if (!alive) return;
        const file = { name: tableName, checksum: sum };
        const text = report(shown, file, (one) => replaced(one, found));
        setMade({ report: text, table: lines, all: found });
      })
      .catch((err: unknown) => {
        if (alive) setProblem(errorMessage(err));
      });
    return () => {
      alive = false;
    };
  }, [found, shown, table, report, tableName]);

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
  const hidden = found?.filter((one) => one.on) ?? [];
  return (
    <Modal
      label={title}
      className="benefit-window"
      maxWidth={860}
      onClose={onClose}
      closeDisabled={busy}
    >
      <h2 className="modal-title">{title}</h2>
      <div className="modal-body benefit-copy">
        <p>
          Two files belong together: a report to read, and a table with one line for each
          piece of work, so that somebody else can calculate every number again. Nothing
          is sent anywhere. You save both and give them to whom you want.
        </p>
        {problem !== null && (
          <Notice inline variant="error">
            {problem}
          </Notice>
        )}
        {made === null ? (
          problem === null && <p role="status">Preparing the report…</p>
        ) : (
          <>
            {names.length > 0 && (
              <label className="check-row">
                <input
                  type="checkbox"
                  checked={withNames}
                  onChange={(event) => setWithNames(event.target.checked)}
                />
                <span>Write the names of the workflows into both files</span>
              </label>
            )}
            <section aria-labelledby="benefit-copy-report">
              <h3 id="benefit-copy-report">The report</h3>
              <div
                className="benefit-preview is-report"
                role="region"
                aria-label="Preview of the report"
                tabIndex={0}
              >
                <MarkdownText text={made.report} allowRaw={false} />
              </div>
              {hidden.length > 0 && (
                <p className="field-hint">
                  Private details in your own words have neutral words in the report:{' '}
                  {hidden.map((one) => `“${one.value}” is “${one.word}”`).join(', ')}.
                </p>
              )}
              <p className="field-hint">
                These words go on top of it: “{copyNote(made.report, made.all)}”
              </p>
            </section>
            <section aria-labelledby="benefit-copy-table">
              <h3 id="benefit-copy-table">The table</h3>
              <pre
                className="benefit-preview is-table"
                role="region"
                aria-label="Preview of the table"
                tabIndex={0}
              >
                {made.table}
              </pre>
              <p className="field-hint">
                It has days, durations, costs and counts, and no words of the work (
                {formatBytes(made.table.length)}). The checksum of exactly this file
                stands in the report. When you change it, somebody can see that.
              </p>
            </section>
          </>
        )}
      </div>
      <div className="modal-footer">
        {message !== null && (
          <Notice inline variant={variant} eventId={eventId}>
            {message}
          </Notice>
        )}
        {made !== null && (
          <>
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={() => save(`${fileName}.md`, copyMarkdown(made.report, made.all))}
            >
              Save report as Markdown…
            </button>
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={() => save(`${fileName}.html`, copyHtml(made.report, made.all))}
            >
              Save report as a web page…
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy}
              onClick={() => save(tableName, made.table)}
            >
              Save table…
            </button>
          </>
        )}
      </div>
    </Modal>
  );
}
