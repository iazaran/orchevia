import { useCallback, useEffect, useRef, useState } from 'react';
import { getBackend, pairedBrowser } from '../lib/backend';
import { errorMessage } from '../lib/errors';
import {
  SHARE_DAYS,
  type SharedReport,
  type SharedReports as Shared,
} from '../lib/shared-reports';
import { formatTime } from '../lib/time';
import { useAppStore } from '../store';
import { confirmDialog } from './ConfirmDialog';
import { CopyButton } from './CopyButton';
import { Modal } from './Modal';
import { Notice } from './Notice';

function useSharedReports(): {
  shared: Shared | null;
  problem: string | null;
  setProblem: (text: string | null) => void;
  reload: () => Promise<void>;
  remove: (link: SharedReport) => Promise<void>;
} {
  const [shared, setShared] = useState<Shared | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const reload = useCallback(
    () =>
      getBackend()
        .listSharedReports()
        .then(setShared)
        .catch((err: unknown) => {
          setProblem(errorMessage(err));
        }),
    [],
  );
  useEffect(() => {
    void reload();
  }, [reload]);
  const remove = async (link: SharedReport): Promise<void> => {
    const ok = await confirmDialog({
      title: 'Delete this link?',
      message:
        'Nobody can open the report with it anymore. Someone who opened it before may have kept a copy.',
      confirmLabel: 'Delete link',
      danger: true,
    });
    if (!ok) return;
    setProblem(null);
    try {
      await getBackend().deleteSharedReport(link.id);
    } catch (err) {
      setProblem(errorMessage(err));
    }
    await reload();
  };
  return { shared, problem, setProblem, reload, remove };
}

function LinkList({
  links,
  named = false,
  disabled = false,
  onDelete,
}: {
  links: SharedReport[];
  /** Show the workflow, where links of several runs come together. */
  named?: boolean;
  disabled?: boolean;
  onDelete: (link: SharedReport) => Promise<void>;
}): React.JSX.Element {
  return (
    <ul className="shared-reports">
      {links.map((link) => {
        const until = formatTime(new Date(link.expiresAt).toISOString());
        return (
          <li key={link.id}>
            {named && <strong>{link.title}</strong>}
            <div className="settings-row">
              <input
                className="input"
                readOnly
                aria-label={`Link that works until ${until}`}
                value={link.url}
                onFocus={(event) => {
                  event.target.select();
                }}
              />
              <CopyButton text={link.url} label="Copy link" />
              <button
                type="button"
                className="btn btn-ghost danger-hover"
                disabled={disabled}
                onClick={() => void onDelete(link)}
              >
                Delete
              </button>
            </div>
            <span className="field-hint">Works until {until}</span>
          </li>
        );
      })}
    </ul>
  );
}

const lifetime = (days: number): string =>
  days === 1 ? '1 day' : `${String(days)} days`;

/** Shows what a report link will hold, makes one and lists this run's links. */
export function ShareReportDialog({
  runId,
  resultId,
  title,
  text,
  onClose,
}: {
  runId: string;
  resultId: number;
  title: string;
  text: string;
  onClose: () => void;
}): React.JSX.Element {
  const { shared, problem, setProblem, reload, remove } = useSharedReports();
  const [days, setDays] = useState(7);
  const [busy, setBusy] = useState(false);
  const [made, setMade] = useState<string | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const links = shared?.links.filter((link) => link.runId === runId) ?? [];
  const issue = shared?.issue ?? null;
  const ready = shared !== null && issue === null;
  useEffect(() => {
    if (made !== null) list.current?.querySelector('input')?.focus();
  }, [made]);
  const create = async (): Promise<void> => {
    setBusy(true);
    setProblem(null);
    try {
      const link = await getBackend().shareRunReport(runId, resultId, days);
      await reload();
      setMade(link.id);
    } catch (err) {
      setProblem(errorMessage(err));
      await reload();
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      label="Share report link"
      onClose={onClose}
      closeDisabled={busy}
      onBackdrop={() => {
        if (!busy) onClose();
      }}
      maxWidth={680}
    >
      <h2 className="modal-title">Share report link</h2>
      <div className="modal-body share-report">
        <p>
          <strong>Anyone with the link can read this report. Orchevia cannot.</strong>
        </p>
        {issue !== null && (
          <Notice inline variant="warn">
            {issue}{' '}
            <button
              type="button"
              className="btn btn-inline"
              onClick={() => {
                const store = useAppStore.getState();
                store.setPendingSettingsSection('settings-connected');
                store.setView('settings');
                onClose();
              }}
            >
              Open Connected devices
            </button>
          </Notice>
        )}
        {links.length > 0 && (
          <div ref={list}>
            <h3>Links to this report</h3>
            {made !== null && links.some((link) => link.id === made) && (
              <p role="status">The link is ready. Copy it and send it yourself.</p>
            )}
            <LinkList links={links} disabled={busy || !ready} onDelete={remove} />
          </div>
        )}
        <h3 id="share-report-text">What they will read</h3>
        <p className="field-hint">
          The name “{title}”, the time the run finished and this text. Check it for
          private details first.
        </p>
        <div
          className="log-block"
          role="region"
          aria-labelledby="share-report-text"
          tabIndex={0}
        >
          {text}
        </div>
      </div>
      <div className="modal-footer">
        {problem !== null && (
          <Notice inline variant="error">
            {problem}
          </Notice>
        )}
        <label className="share-report-days">
          Link works for
          <select
            className="select"
            value={days}
            disabled={busy || !ready}
            onChange={(event) => {
              setDays(Number(event.target.value));
            }}
          >
            {SHARE_DAYS.map((count) => (
              <option key={count} value={count}>
                {lifetime(count)}
              </option>
            ))}
          </select>
        </label>
        <button className="btn btn-ghost" disabled={busy} onClick={onClose}>
          Close
        </button>
        <button
          className="btn btn-primary"
          disabled={busy || !ready}
          aria-busy={busy}
          onClick={() => void create()}
        >
          {busy ? 'Creating…' : links.length > 0 ? 'Create another link' : 'Create link'}
        </button>
      </div>
    </Modal>
  );
}

/** Every active link of this computer, for Settings. Hidden without any. */
export function SharedReports(): React.JSX.Element | null {
  const { shared, problem, remove } = useSharedReports();
  // An older computer does not know report links, so a browser stays quiet.
  const unread = shared === null && problem !== null && pairedBrowser() === null;
  if (!unread && (shared === null || shared.links.length === 0)) return null;
  return (
    <section className="settings-card" aria-labelledby="settings-shared-title">
      <h2 id="settings-shared-title" className="section-title">
        Report links
      </h2>
      <p className="field-hint">
        Anyone with one of these links can read that report until the link ends or you
        delete it.
      </p>
      {shared !== null && shared.issue !== null && (
        <Notice inline variant="warn">
          {shared.issue}
        </Notice>
      )}
      {problem !== null && (
        <Notice inline variant="error">
          {problem}
        </Notice>
      )}
      {shared !== null && (
        <LinkList
          named
          links={shared.links}
          disabled={shared.issue !== null}
          onDelete={remove}
        />
      )}
    </section>
  );
}
