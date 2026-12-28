import { useEffect, useMemo, useState } from 'react';
import { locale } from '../lib/language';
import { getBackend } from '../lib/backend';
import { errorMessage } from '../lib/errors';
import { evidenceMarkdown, type Evidence } from '../lib/evidence';
import {
  copyHtml,
  copyMarkdown,
  copyNote,
  KINDS,
  knownIn,
  replaced,
  turned,
  withWords,
  type Replacement,
} from '../lib/share-copy';
import { confirmDialog } from './ConfirmDialog';
import { CopyButton } from './CopyButton';
import { Modal } from './Modal';
import { Notice, useNoticeMessage } from './Notice';

/** Every text in the evidence with its own line breaks, which some rules need. */
function textsIn(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (typeof value !== 'object' || value === null) return [];
  return Object.values(value).flatMap(textsIn);
}

/**
 * A copy of the evidence for somebody else. Nothing leaves this window until
 * the person saves or copies it, and the original stays as it is.
 */
export function ShareCopy({
  evidence,
  onClose,
}: {
  evidence: Evidence;
  onClose: () => void;
}): React.JSX.Element {
  const known = useMemo(() => knownIn(evidence), [evidence]);
  const [text, setText] = useState<string | null>(null);
  const [all, setAll] = useState<Replacement[]>([]);
  const [own, setOwn] = useState('');
  const [ownProblem, setOwnProblem] = useState<string | null>(null);
  const [edited, setEdited] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [message, setMessage, variant, eventId] = useNoticeMessage();
  const [tries, setTries] = useState(0);

  useEffect(() => {
    let alive = true;
    const whole = evidenceMarkdown(evidence);
    getBackend()
      .findPrivateText(`${textsIn(evidence).join('\n')}\n\n${whole}`, known)
      .then((found) => {
        if (!alive) return;
        const inText = found.filter(({ value }) => whole.includes(value));
        const words = withWords([], inText, whole);
        setAll(words);
        setText(replaced(whole, words));
      })
      .catch((err: unknown) => {
        if (alive) setProblem(errorMessage(err));
      });
    return () => {
      alive = false;
    };
  }, [evidence, known, tries]);

  const turn = (value: string, on: boolean): void => {
    if (text === null) return;
    const next = turned(text, all, value, on);
    setAll(next.all);
    setText(next.text);
    setMessage(null);
  };

  const hideOwn = (): void => {
    const value = own.trim();
    if (text === null || value === '') return;
    if (!text.toLowerCase().includes(value.toLowerCase())) {
      setOwnProblem('These words are not in the text.');
      return;
    }
    const words = withWords(all, [{ kind: 'own', value }], text);
    const next = turned(text, words, value, true);
    if (next.text === text) {
      setOwnProblem('The text has this only as a part of a longer word.');
      return;
    }
    setAll(next.all);
    setText(next.text);
    setOwn('');
    setOwnProblem(null);
    setEdited(true);
  };

  /** Look at the words of the person too. `null`: they have to read it again. */
  const ready = async (): Promise<{ text: string; all: Replacement[] } | null> => {
    if (text === null) return null;
    const found = await getBackend().findPrivateText(text, known);
    const next = withWords(all, found, text);
    const hidden = replaced(text, next);
    setAll(next);
    if (hidden === text) return { text, all: next };
    setText(hidden);
    setMessage(
      'There were more private details in the text. They are replaced now. Read it again, then go on.',
      'warn',
    );
    return null;
  };

  /** The copy as a file or for the clipboard. `null`: it is not ready, or not
   * wanted, and the window says why. */
  const give = async (
    how: (copy: { text: string; all: Replacement[] }) => Promise<string | null> | string,
  ): Promise<string | null> => {
    setBusy(true);
    setProblem(null);
    setMessage(null);
    try {
      const copy = await ready();
      return copy === null ? null : await how(copy);
    } catch (err) {
      setProblem(errorMessage(err));
      return null;
    } finally {
      setBusy(false);
    }
  };
  const save = (name: string, make: typeof copyHtml): void => {
    void give((copy) => getBackend().saveTextAs(name, make(copy.text, copy.all))).then(
      (path) => {
        if (path === null) return;
        setEdited(false);
        setMessage(`Saved the copy to ${path}.`);
      },
    );
  };

  const close = (): void => {
    if (!edited) {
      onClose();
      return;
    }
    void confirmDialog({
      title: 'Close without a copy?',
      message: 'What you changed in this text is not saved.',
      confirmLabel: 'Close',
      cancelLabel: 'Go on',
    }).then((yes) => {
      if (yes) onClose();
    });
  };

  const sorted = [...all].sort(
    (a, b) =>
      Object.keys(KINDS).indexOf(a.kind) - Object.keys(KINDS).indexOf(b.kind) ||
      a.word.localeCompare(b.word, locale(), { numeric: true }),
  );
  return (
    <Modal
      label="Prepare a copy to share"
      className="share-copy"
      maxWidth={860}
      onClose={close}
      closeDisabled={busy}
    >
      <h2 className="modal-title">Prepare a copy to share</h2>
      <div className="modal-body">
        <p>
          This is a new text. The original stays as it is, and nothing is sent anywhere.
        </p>
        {text === null ? (
          problem === null && <p role="status">Looking for private details…</p>
        ) : (
          <>
            <label className="share-text">
              <span>Text of the copy. You can change it.</span>
              <textarea
                className="textarea"
                dir="auto"
                rows={14}
                spellCheck={false}
                value={text}
                disabled={busy}
                onChange={(event) => {
                  setText(event.target.value);
                  setEdited(true);
                }}
              />
            </label>
            <p className="share-note">
              <span>These words go on top of it:</span>
              <span className="proof-quote">{copyNote(text, all)}</span>
            </p>
            <fieldset className="share-words" disabled={busy}>
              <legend>What was replaced</legend>
              {sorted.length === 0 ? (
                <p className="field-hint">
                  The rules found no private details. Look yourself, too.
                </p>
              ) : (
                <ul>
                  {sorted.map((one) => (
                    <li key={one.value}>
                      <label className="check-row">
                        <input
                          type="checkbox"
                          checked={one.on}
                          onChange={(event) => turn(one.value, event.target.checked)}
                        />
                        <span>
                          <span className="share-value" dir="auto">
                            {one.value}
                          </span>{' '}
                          <span className="field-hint">
                            {one.on ? `is “${one.word}” in the copy` : 'stays as it is'}
                          </span>
                        </span>
                      </label>
                    </li>
                  ))}
                </ul>
              )}
              {all.some((one) => one.kind === 'amount' && !one.on) && (
                <p className="field-hint">
                  Amounts stay as they are. Tick those that nobody should see.
                </p>
              )}
              <form
                className="share-own"
                onSubmit={(event) => {
                  event.preventDefault();
                  hideOwn();
                }}
              >
                <label>
                  <span>Something else to replace</span>
                  <input
                    className="input"
                    dir="auto"
                    value={own}
                    aria-invalid={ownProblem !== null}
                    aria-describedby={
                      ownProblem === null ? undefined : 'share-own-problem'
                    }
                    onChange={(event) => {
                      setOwn(event.target.value);
                      setOwnProblem(null);
                    }}
                  />
                </label>
                <button type="submit" className="btn" disabled={own.trim() === ''}>
                  Replace it
                </button>
              </form>
              {ownProblem !== null && (
                <p id="share-own-problem" className="share-problem" role="alert">
                  {ownProblem}
                </p>
              )}
            </fieldset>
          </>
        )}
      </div>
      <div className="modal-footer">
        {message !== null && (
          <Notice inline variant={variant} eventId={eventId}>
            {message}
          </Notice>
        )}
        {problem !== null && (
          <Notice inline variant="error">
            {problem}
          </Notice>
        )}
        {text === null ? (
          problem !== null && (
            <button
              type="button"
              className="btn"
              onClick={() => {
                setProblem(null);
                setTries((n) => n + 1);
              }}
            >
              Try again
            </button>
          )
        ) : (
          <>
            <CopyButton
              text={() => give((copy) => copyMarkdown(copy.text, copy.all))}
              disabled={busy}
              onCopied={() => setEdited(false)}
            />
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={() => save('copy-to-share.md', copyMarkdown)}
            >
              Save as Markdown…
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy}
              onClick={() => save('copy-to-share.html', copyHtml)}
            >
              Save as a web page…
            </button>
          </>
        )}
      </div>
    </Modal>
  );
}
