// Settings › Websites: the lists on websites that the person showed once.
import { useId, useState } from 'react';
import { getBackend, pairedBrowser } from '../lib/backend';
import { errorMessage } from '../lib/errors';
import { formatRelative } from '../lib/time';
import { readText, type WebsiteExportInfo, type WebsiteReading } from '../lib/web-export';
import type { Workflow } from '../lib/workflow';
import { useAppStore } from '../store';
import { confirmDialog } from './ConfirmDialog';
import { MenuButton } from './Menu';
import { Modal } from './Modal';
import { Notice, useNoticeMessage } from './Notice';
import { SettingsHeader } from './SettingsView';
import { useWebsites } from './useWebsites';
import { WebsiteShowing } from './WebsiteShowing';
import { WebsiteResult } from './WebsiteTable';
import { WorkspaceLoader } from './WorkspaceLoader';
import './Websites.css';

const uses = (workflow: Workflow, id: string): boolean =>
  workflow.nodes.some((node) => node.config.website?.exportId === id);

type Open =
  | { what: 'new' }
  | { what: 'again' | 'signIn' | 'rename'; one: WebsiteExportInfo }
  | { what: 'result'; name: string; reading: WebsiteReading };

export function WebsitesView(): React.JSX.Element {
  const { websites, reload } = useWebsites();
  const workflows = useAppStore((s) => s.workflows);
  const [open, setOpen] = useState<Open | null>(null);
  /** The id of the one that is read now. */
  const [reading, setReading] = useState<string | null>(null);
  const [message, setMessage, variant, event] = useNoticeMessage();
  const local = !pairedBrowser();
  const usedBy = (id: string): string[] =>
    workflows.filter((w) => uses(w.definition, id)).map((w) => w.name);

  const read = async (one: WebsiteExportInfo): Promise<void> => {
    setMessage(null);
    setReading(one.id);
    try {
      const outcome = await getBackend().runWebsiteExport(one.id);
      if ('reading' in outcome)
        setOpen({ what: 'result', name: one.name, reading: outcome.reading });
      else setMessage(`${one.name}: ${outcome.stopped.message}`, 'warn');
    } catch (err) {
      setMessage(errorMessage(err), 'error');
    }
    setReading(null);
    await reload();
  };

  const remove = async (one: WebsiteExportInfo): Promise<void> => {
    const users = usedBy(one.id);
    const ok = await confirmDialog({
      title: `Delete ${one.name}?`,
      message: `Orchevia forgets the way to this list and that you are signed in to ${one.site}. Nothing changes on the website.${
        users.length === 0
          ? ''
          : ` These workflows stop working until you choose another one: ${users.join(', ')}.`
      }`,
      confirmLabel: 'Delete',
      danger: true,
    });
    if (!ok) return;
    try {
      await getBackend().deleteWebsiteExport(one.id);
      await reload();
    } catch (err) {
      setMessage(errorMessage(err), 'error');
    }
  };

  const last = ({ last: went }: WebsiteExportInfo): string => {
    if (went === undefined) return 'Not read yet';
    const when = formatRelative(went.at);
    return went.stopped === undefined
      ? `Last read ${when}: ${readText(went.rows, went.pages)}`
      : `Stopped ${when}: ${went.stopped.message}`;
  };

  return (
    <>
      <SettingsHeader
        current="websites"
        actions={
          local ? (
            <button
              className="btn btn-primary"
              data-help="websites-show"
              onClick={() => setOpen({ what: 'new' })}
            >
              Show a list
            </button>
          ) : (
            <span className="only-at-computer">
              Add websites in Orchevia on your computer
            </span>
          )
        }
      />
      <div className="view settings-view">
        {message !== null && (
          <Notice variant={variant} eventId={event} onDismiss={() => setMessage(null)}>
            {message}
          </Notice>
        )}
        <section className="settings-card" aria-label="Saved websites">
          <p className="field-hint">
            Some websites show a list, such as your orders or invoices, but offer no other
            way to get it. Show Orchevia the way once: open the website, sign in and point
            at the list. After that it reads the list whenever you want, also in a
            workflow and on a schedule. It only reads, and it stops and tells you when the
            website looks different.
          </p>
          {websites === null ? (
            <WorkspaceLoader>Reading your websites…</WorkspaceLoader>
          ) : websites.length === 0 ? (
            <p>
              No websites yet. If the website can send its list by itself or offers a
              file, that is the better way.
            </p>
          ) : (
            <ul className="alert-channels">
              {websites.map((one) => {
                const users = usedBy(one.id);
                return (
                  <li key={one.id}>
                    <div className="alert-channel-name">
                      <strong>{one.name}</strong>
                      <span className="field-hint">
                        {one.site} · {one.columns.join(', ')}
                      </span>
                      <span
                        className={
                          one.last?.stopped === undefined
                            ? 'field-hint'
                            : 'alert-channel-error'
                        }
                      >
                        {last(one)}
                      </span>
                      <span className="field-hint">
                        {users.length === 0
                          ? 'Not used in a workflow yet'
                          : `Used by ${users.join(', ')}`}
                      </span>
                    </div>
                    {local && (
                      <div className="website-list-actions">
                        {reading === one.id ? (
                          <button
                            className="btn"
                            onClick={() => {
                              void getBackend()
                                .cancelWebsiteExport()
                                .catch(() => {});
                            }}
                          >
                            Stop reading
                          </button>
                        ) : (
                          <button
                            className="btn"
                            aria-label={`Read ${one.name} now`}
                            disabled={reading !== null}
                            onClick={() => {
                              void read(one);
                            }}
                          >
                            Read now
                          </button>
                        )}
                        <button
                          className="btn btn-ghost"
                          aria-label={`Sign in again for ${one.name}`}
                          disabled={reading !== null}
                          onClick={() => setOpen({ what: 'signIn', one })}
                        >
                          Sign in again
                        </button>
                        <MenuButton
                          label={`More for ${one.name}`}
                          disabled={reading !== null}
                          items={[
                            {
                              id: 'again',
                              label: 'Show it again',
                              onSelect: () => setOpen({ what: 'again', one }),
                            },
                            {
                              id: 'rename',
                              label: 'Rename',
                              onSelect: () => setOpen({ what: 'rename', one }),
                            },
                            {
                              id: 'delete',
                              label: 'Delete',
                              danger: true,
                              onSelect: () => {
                                void remove(one);
                              },
                            },
                          ]}
                        />
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          {!local && (
            <p className="field-hint">
              You show Orchevia a website, and sign in to it, only on your computer. The
              lists that you saved there can be used from here too.
            </p>
          )}
        </section>
      </div>
      {open?.what === 'result' && (
        <WebsiteResult
          name={open.name}
          reading={open.reading}
          onClose={() => setOpen(null)}
        />
      )}
      {open?.what === 'rename' && (
        <Rename
          one={open.one}
          onClose={() => setOpen(null)}
          onSaved={() => {
            setOpen(null);
            void reload();
          }}
        />
      )}
      {(open?.what === 'new' || open?.what === 'again' || open?.what === 'signIn') && (
        <WebsiteShowing
          {...(open.what === 'new' ? {} : { existing: open.one })}
          signIn={open.what === 'signIn'}
          onClose={() => setOpen(null)}
          onSaved={(saved) => {
            setMessage(
              open.what === 'signIn'
                ? `You are signed in to ${saved.site} again.`
                : `${saved.name} is saved. Press “Read now” to try it.`,
            );
            setOpen(null);
            void reload();
          }}
        />
      )}
    </>
  );
}

function Rename({
  one,
  onClose,
  onSaved,
}: {
  one: WebsiteExportInfo;
  onClose: () => void;
  onSaved: () => void;
}): React.JSX.Element {
  const id = useId();
  const [name, setName] = useState(one.name);
  const [error, setError] = useState<string | null>(null);
  const save = async (): Promise<void> => {
    try {
      await getBackend().renameWebsiteExport(one.id, name);
      onSaved();
    } catch (err) {
      setError(errorMessage(err));
    }
  };
  return (
    <Modal label={`Rename ${one.name}`} maxWidth={460} onClose={onClose}>
      <h3 className="modal-title">Rename {one.name}</h3>
      <form
        className="website-form"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <div className="modal-body">
          <div className="field">
            <label className="field-label" htmlFor={id}>
              Name
            </label>
            <input
              id={id}
              className="input"
              value={name}
              required
              autoComplete="off"
              onChange={(e) => setName(e.target.value)}
            />
          </div>
          {error !== null && (
            <Notice inline variant="error">
              {error}
            </Notice>
          )}
        </div>
        <div className="modal-footer">
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary">
            Save
          </button>
        </div>
      </form>
    </Modal>
  );
}
