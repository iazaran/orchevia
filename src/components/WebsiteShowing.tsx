// Show Orchevia a list on a website once. The website is in a window of its own;
// this dialog says what to do there, and at the end asks what to read.
import { useEffect, useId, useRef, useState } from 'react';
import { getBackend } from '../lib/backend';
import { errorMessage } from '../lib/errors';
import {
  columnKindText,
  exportProblems,
  sourceText,
  MAX_EXPORT_PAGES,
  MAX_EXPORT_ROWS,
  type ShowingAction,
  type ShowingNow,
  type WebsiteColumn,
  type WebsiteExportInfo,
  type WebsitePreview,
  type WebsiteShowing as Showing,
} from '../lib/web-export';
import { confirmDialog } from './ConfirmDialog';
import { Modal } from './Modal';
import { Notice } from './Notice';
import { WebsiteTable } from './WebsiteTable';
import './Websites.css';

/** Between two looks at how the showing is. */
const EVERY = 400;

type Do = (action: ShowingAction) => Promise<void>;

export function WebsiteShowing({
  existing,
  signIn = false,
  onClose,
  onSaved,
}: {
  /** Show this one again, or sign in to it. Leave out for a new one. */
  existing?: WebsiteExportInfo;
  signIn?: boolean;
  onClose: () => void;
  /** Saved, or signed in again: then with the one that was there. */
  onSaved: (saved: WebsiteExportInfo) => void;
}): React.JSX.Element {
  const id = useId();
  const [address, setAddress] = useState('');
  const [now, setNow] = useState<ShowingNow | null>(null);
  const [busy, setBusy] = useState(false);
  /** The website is on its way to what was asked for. */
  const [waiting, setWaiting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const open = now !== null && now.ended === null;
  const title = signIn
    ? `Sign in to ${existing?.name ?? 'the website'}`
    : existing
      ? `Show ${existing.name} again`
      : 'Show a list on a website';

  const start = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      const showing = await getBackend().startWebsiteShowing(
        existing ? null : address,
        existing?.id ?? null,
        signIn,
      );
      setNow({ showing, ended: null });
    } catch (err) {
      setError(errorMessage(err));
    }
    setBusy(false);
  };

  const signedIn = useRef(() => {});
  useEffect(() => {
    signedIn.current = () => {
      if (existing) onSaved(existing);
    };
  }, [existing, onSaved]);
  useEffect(() => {
    if (!open) return;
    let shown = true;
    let asking = false;
    const timer = setInterval(() => {
      if (asking) return;
      asking = true;
      void getBackend()
        .websiteShowing()
        .then((next) => {
          if (!shown || next === null) return;
          if (next.ended === 'signedIn') signedIn.current();
          else setNow(next);
        })
        // The next look may work.
        .catch(() => {})
        .finally(() => {
          asking = false;
        });
    }, EVERY);
    return () => {
      shown = false;
      clearInterval(timer);
    };
  }, [open]);
  // Leaving this page of Orchevia closes the website too.
  useEffect(
    () => () => {
      void getBackend()
        .stopWebsiteShowing()
        .catch(() => {});
    },
    [],
  );

  const act: Do = async (action) => {
    setError(null);
    setWaiting(true);
    try {
      await getBackend().websiteShowingAction(action);
      const next = await getBackend().websiteShowing();
      if (next?.ended === 'signedIn') signedIn.current();
      else if (next !== null) setNow(next);
    } catch (err) {
      setError(errorMessage(err));
    }
    setWaiting(false);
  };

  const close = async (): Promise<void> => {
    const steps = now?.showing.steps.length ?? 0;
    if (
      open &&
      steps + (now.showing.preview === null ? 0 : 1) > 0 &&
      !(await confirmDialog({
        title: 'Stop showing?',
        message: 'What you showed now is not saved.',
        confirmLabel: 'Stop',
      }))
    )
      return;
    onClose();
  };

  const save = async (
    draft: Parameters<ReturnType<typeof getBackend>['saveWebsiteExport']>[0],
  ): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      onSaved(await getBackend().saveWebsiteExport(draft));
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  };

  const wrong = error !== null && (
    <Notice inline variant="error">
      {error}
    </Notice>
  );
  const cancel = (
    <button
      type="button"
      className="btn btn-ghost"
      disabled={busy}
      onClick={() => {
        void close();
      }}
    >
      Cancel
    </button>
  );
  const { showing } = now ?? {};
  const preview = open ? showing?.preview : null;

  return (
    <Modal
      label={title}
      maxWidth={preview ? 860 : 620}
      closeDisabled={busy}
      onClose={() => {
        void close();
      }}
    >
      <h3 className="modal-title">{title}</h3>
      {showing === undefined || !open ? (
        <form
          className="website-form"
          onSubmit={(event) => {
            event.preventDefault();
            void start();
          }}
        >
          <div className="modal-body">
            {now?.ended != null && (
              <Notice inline variant="warn">
                {now.ended}
              </Notice>
            )}
            {signIn ? (
              <p>
                {existing?.site} opens in a window of its own. Sign in there as you always
                do. Orchevia keeps only that you are signed in, not what you type.
              </p>
            ) : (
              <>
                <p>
                  {existing?.site ?? 'The website'} opens in a window of its own. You show
                  the way to your list once, and Orchevia reads it again whenever you
                  want.
                </p>
                <ol className="website-steps">
                  <li>Sign in there if you have to. Nothing of that is written down.</li>
                  <li>Go to your list. Orchevia keeps what you press and choose.</li>
                  <li>Point at the list and choose the columns to read.</li>
                </ol>
                <p className="field-hint">
                  It only reads. Orchevia never presses anything that sends, buys, changes
                  or deletes something. Check that the website allows reading it this way.
                </p>
              </>
            )}
            {!existing && (
              <div className="field">
                <label className="field-label" htmlFor={`${id}-address`}>
                  Address of the website
                </label>
                <input
                  id={`${id}-address`}
                  className="input"
                  value={address}
                  required
                  autoComplete="off"
                  spellCheck={false}
                  placeholder="https://www.example.com"
                  onChange={(e) => setAddress(e.target.value)}
                />
                <span className="field-hint">
                  The page where you sign in, or the page with the list.
                </span>
              </div>
            )}
            {wrong}
          </div>
          <div className="modal-footer">
            {cancel}
            <button type="submit" className="btn btn-primary" disabled={busy}>
              {busy ? 'Opening…' : 'Open the website'}
            </button>
          </div>
        </form>
      ) : preview != null &&
        (showing.stage === 'chosen' || showing.stage === 'next') &&
        showing.asks === null ? (
        <Chosen
          // Another list starts over. The same one keeps what was typed.
          key={preview.columns.map((column) => column.source).join('\n')}
          showing={showing}
          preview={preview}
          busy={busy}
          act={act}
          onSave={save}
          wrong={wrong}
          cancel={cancel}
        />
      ) : (
        <Now
          showing={showing}
          waiting={waiting}
          act={act}
          wrong={wrong}
          cancel={cancel}
        />
      )}
    </Modal>
  );
}

const plainSite = (address: string): string => address.replace(/^https?:\/\//, '');

/** What to do in the website now. */
function Now({
  showing,
  waiting,
  act,
  wrong,
  cancel,
}: {
  showing: Showing;
  waiting: boolean;
  act: Do;
  wrong: React.ReactNode;
  cancel: React.ReactNode;
}): React.JSX.Element {
  const { stage, asks, robotCheck, refused, steps, start, parts, note, onlySignIn } =
    showing;
  const press = (
    action: ShowingAction,
    label: string,
    first = false,
  ): React.ReactNode => (
    <button
      type="button"
      className={first ? 'btn btn-primary' : 'btn'}
      disabled={waiting}
      onClick={() => {
        void act(action);
      }}
    >
      {label}
    </button>
  );
  return (
    <>
      <div className="modal-body">
        <div role="status">
          {waiting ? (
            <p className="website-now">One moment…</p>
          ) : asks !== null && robotCheck ? (
            <p className="website-now">
              This page wants to check that you are not a robot. The check comes from{' '}
              <strong>{plainSite(asks)}</strong>, another website.
            </p>
          ) : asks !== null ? (
            <p className="website-now">
              {plainSite(showing.site)} wants to open <strong>{plainSite(asks)}</strong>.
              This is usually a page to sign in. Open it only if you know it.
            </p>
          ) : stage === 'browse' ? (
            <p className="website-now">
              {onlySignIn
                ? 'Sign in in the other window. When you see your own page, press “I am signed in”.'
                : 'The website is open in the other window. Sign in there if you have to, and close other questions, such as the one about cookies. Then press “Start showing”.'}
            </p>
          ) : stage === 'showing' ? (
            <p className="website-now">
              Now go to your list in the other window. When you see it, press “This is the
              list”.
            </p>
          ) : (
            <p className="website-now">
              Point at the list in the other window and press it.
            </p>
          )}
          {note !== null && (
            <Notice inline variant="warn">
              {note}
            </Notice>
          )}
          {refused && asks === null && note === null && (
            <Notice inline variant="warn">
              This website says that it does not work in this window. Some companies, such
              as Google, refuse to sign in inside another app. If there is another way to
              sign in, try that. Otherwise Orchevia cannot read this website.
            </Notice>
          )}
        </div>
        <div className="website-actions">
          {asks !== null ? (
            <>
              {press({ allow: asks }, robotCheck ? 'Show the check' : 'Open it', true)}
              {press({ refuse: asks }, robotCheck ? 'Leave it out' : 'Do not open it')}
              {press('front', 'Go to the website')}
            </>
          ) : (
            <>
              {stage === 'browse' &&
                press('begin', onlySignIn ? 'I am signed in' : 'Start showing', true)}
              {stage === 'showing' && press('list', 'This is the list', true)}
              {stage !== 'browse' && press('again', 'Start again')}
              {press('front', 'Go to the website')}
            </>
          )}
        </div>
        {asks === null &&
          stage === 'browse' &&
          parts.map((part) => (
            <p key={part} className="field-hint">
              A part of this page comes from {plainSite(part)} and is not shown. You need
              it only if you cannot sign in without it.{' '}
              <button
                type="button"
                className="btn btn-ghost btn-inline"
                onClick={() => {
                  void act({ allowPart: part });
                }}
              >
                Show this part
              </button>
            </p>
          ))}
        {start !== null && (
          <>
            <h4>What Orchevia will do</h4>
            <Way showing={showing} />
            {steps.length === 0 && (
              <p className="field-hint">
                Nothing more yet. If this page has the list already, that is all it needs.
              </p>
            )}
          </>
        )}
        {wrong}
      </div>
      <div className="modal-footer">{cancel}</div>
    </>
  );
}

/** The way to the list, step by step. */
function Way({ showing }: { showing: Showing }): React.JSX.Element {
  return (
    <ol className="website-steps">
      <li>Open {showing.start?.address}</li>
      {showing.steps.map((step, at) => (
        <li key={at}>{step}</li>
      ))}
    </ol>
  );
}

/** What to read of the list, and under which name. */
function Chosen({
  showing,
  preview,
  busy,
  act,
  onSave,
  wrong,
  cancel,
}: {
  showing: Showing;
  preview: WebsitePreview;
  busy: boolean;
  act: Do;
  onSave: (
    draft: Parameters<ReturnType<typeof getBackend>['saveWebsiteExport']>[0],
  ) => Promise<void>;
  wrong: React.ReactNode;
  cancel: React.ReactNode;
}): React.JSX.Element {
  const id = useId();
  const [name, setName] = useState(showing.name ?? preview.name);
  const [columns, setColumns] = useState(preview.columns);
  const [maxPages, setMaxPages] = useState(String(showing.maxPages));
  const [maxRows, setMaxRows] = useState(String(showing.maxRows));
  const [dropped, setDropped] = useState<string[]>([]);
  const [tried, setTried] = useState(false);
  const { start, stage, note } = showing;
  const change = (at: number, part: Partial<WebsiteColumn>): void =>
    setColumns(columns.map((column, i) => (i === at ? { ...column, ...part } : column)));
  const draft = {
    name,
    columns,
    maxPages: Number(maxPages),
    maxRows: Number(maxRows),
    dropped,
  };
  const problems = tried ? exportProblems(draft) : [];
  const website = (
    <button
      type="button"
      className="btn"
      onClick={() => {
        void act('front');
      }}
    >
      Go to the website
    </button>
  );

  return (
    <form
      className="website-form"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        setTried(true);
        if (exportProblems(draft).length === 0) void onSave(draft);
      }}
    >
      <div className="modal-body">
        {note !== null && (
          <Notice inline variant="warn">
            {note}
          </Notice>
        )}
        <div className="field">
          <label className="field-label" htmlFor={`${id}-name`}>
            Name
          </label>
          <input
            id={`${id}-name`}
            className="input"
            value={name}
            autoComplete="off"
            placeholder="Open orders"
            onChange={(e) => setName(e.target.value)}
          />
        </div>
        <WebsiteTable
          label="The first rows of the list"
          columns={columns.map((column, at) => column.name || sourceText(column, at))}
          rows={preview.rows}
          leftOut={columns.map((column) => !column.read)}
        />
        <fieldset className="website-columns field">
          <legend className="field-label">Columns to read</legend>
          {columns.map((column, at) => (
            <div className="website-column" key={column.source}>
              <label className="check-row">
                <input
                  type="checkbox"
                  checked={column.read}
                  onChange={(e) => change(at, { read: e.target.checked })}
                />
                <span>
                  {sourceText(column, at)}{' '}
                  <span className="field-hint">{columnKindText(column.kind)}</span>
                </span>
              </label>
              <input
                className="input"
                aria-label={`Name in the result for ${sourceText(column, at)}`}
                value={column.name}
                disabled={!column.read}
                onChange={(e) => change(at, { name: e.target.value })}
              />
            </div>
          ))}
          <span className="field-hint">
            Only the ticked columns are read. The names in the fields are those in the
            result.
          </span>
        </fieldset>

        <div className="field">
          <span className="field-label">More pages</span>
          {stage === 'next' ? (
            <>
              <p role="status">
                In the other window, press what leads to the next page of the list.
              </p>
              <div className="website-actions">
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    void act('keepNext');
                  }}
                >
                  Leave it as it was
                </button>
                {website}
              </div>
            </>
          ) : (
            <>
              <p>
                {preview.next === null
                  ? `Orchevia reads this page only: ${String(preview.total)} ${preview.total === 1 ? 'row' : 'rows'}.`
                  : `Orchevia presses “${preview.next}” to get to the next page.`}
              </p>
              <div className="website-actions">
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    void act('next');
                  }}
                >
                  {preview.next === null ? 'Show the next page' : 'Choose something else'}
                </button>
                {preview.next !== null && (
                  <button
                    type="button"
                    className="btn"
                    onClick={() => {
                      void act('onePage');
                    }}
                  >
                    Read only this page
                  </button>
                )}
                {website}
              </div>
            </>
          )}
        </div>
        <div className="website-limits">
          {preview.next !== null && (
            <div className="field">
              <label className="field-label" htmlFor={`${id}-pages`}>
                Pages at most
              </label>
              <input
                id={`${id}-pages`}
                className="input"
                type="number"
                min={1}
                max={MAX_EXPORT_PAGES}
                value={maxPages}
                onChange={(e) => setMaxPages(e.target.value)}
              />
            </div>
          )}
          <div className="field">
            <label className="field-label" htmlFor={`${id}-rows`}>
              Rows at most
            </label>
            <input
              id={`${id}-rows`}
              className="input"
              type="number"
              min={1}
              max={MAX_EXPORT_ROWS}
              value={maxRows}
              onChange={(e) => setMaxRows(e.target.value)}
            />
          </div>
        </div>

        <details>
          <summary>What Orchevia will do each time</summary>
          <Way showing={showing} />
          {start !== null && start.query.length > 0 && (
            <fieldset className="website-columns field">
              <legend className="field-label">Parts of the first address to keep</legend>
              {start.query.map(({ name: part, value }) => (
                <label key={part} className="check-row">
                  <input
                    type="checkbox"
                    checked={!dropped.includes(part)}
                    onChange={(e) =>
                      setDropped(
                        e.target.checked
                          ? dropped.filter((other) => other !== part)
                          : [...dropped, part],
                      )
                    }
                  />
                  <span dir="auto">
                    {part} = {value}
                  </span>
                </label>
              ))}
            </fieldset>
          )}
          {start !== null && start.leftOut.length > 0 && (
            <p className="field-hint">
              Left out of the address, because it looks like a sign-in:{' '}
              {start.leftOut.join(', ')}.
            </p>
          )}
        </details>
        {problems.map((problem) => (
          <Notice key={problem} inline variant="error">
            {problem}
          </Notice>
        ))}
        {wrong}
      </div>
      <div className="modal-footer">
        {cancel}
        <button
          type="button"
          className="btn"
          disabled={busy}
          onClick={() => {
            void act('list');
          }}
        >
          Choose another list
        </button>
        <button type="submit" className="btn btn-primary" disabled={busy}>
          {busy ? 'Saving…' : 'Save'}
        </button>
      </div>
    </form>
  );
}
