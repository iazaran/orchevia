// A Web page or service step that reads a website export: which one, and in
// which form the next steps get it.
import { useId, useState } from 'react';
import { getBackend, pairedBrowser } from '../lib/backend';
import { errorMessage } from '../lib/errors';
import { rememberTry } from '../lib/step-values';
import {
  readingText,
  websiteMissing,
  type ReadOutcome,
  type WebsiteExportInfo,
  type WebsiteUse,
} from '../lib/web-export';
import { Notice } from './Notice';
import { useWebsites } from './useWebsites';
import { WebsiteShowing } from './WebsiteShowing';
import { WebsiteResult } from './WebsiteTable';

export function WebsiteStepEditor({
  workflowId,
  nodeId,
  website,
  onChange,
}: {
  workflowId: string;
  nodeId: string;
  website: WebsiteUse;
  onChange: (website: WebsiteUse) => void;
}): React.JSX.Element {
  const id = useId();
  const { websites, reload } = useWebsites();
  const [open, setOpen] = useState<'new' | 'signIn' | null>(null);
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<ReadOutcome | null>(null);
  const [error, setError] = useState<string | null>(null);
  const local = !pairedBrowser();
  const chosen = websites?.find((one) => one.id === website.exportId);
  const missing = website.exportId !== '' && websites !== null && chosen === undefined;
  const stopped = outcome !== null && 'stopped' in outcome ? outcome.stopped : null;

  const choose = (one: WebsiteExportInfo | undefined): void => {
    setOutcome(null);
    setError(null);
    onChange({ ...website, exportId: one?.id ?? '', name: one?.name ?? '' });
  };
  const read = async (): Promise<void> => {
    setBusy(true);
    setOutcome(null);
    setError(null);
    try {
      const got = await getBackend().runWebsiteExport(website.exportId);
      setOutcome(got);
      if ('reading' in got)
        rememberTry(workflowId, nodeId, readingText(got.reading, website.shape));
    } catch (err) {
      setError(errorMessage(err));
    }
    setBusy(false);
  };

  return (
    <>
      <div className="field">
        <label className="field-label" htmlFor={`${id}-export`}>
          Which list
        </label>
        <div className="step-row">
          <select
            id={`${id}-export`}
            className="input"
            value={website.exportId}
            onChange={(e) => choose(websites?.find((one) => one.id === e.target.value))}
          >
            <option value="">Choose a list</option>
            {missing && (
              <option value={website.exportId}>
                {website.name || 'A list'} (not saved on this computer)
              </option>
            )}
            {(websites ?? []).map((one) => (
              <option key={one.id} value={one.id}>
                {one.name} ({one.site})
              </option>
            ))}
          </select>
          {local && (
            <button type="button" className="btn" onClick={() => setOpen('new')}>
              Show a new list
            </button>
          )}
        </div>
        <span className="field-hint">
          {chosen
            ? `Reads ${chosen.columns.join(', ')}.`
            : 'For a website where you sign in and that has no other way to get your list. You show the way once, and this step reads the list each time.'}
        </span>
        {!local && (
          <span className="field-hint">
            Show a new list in the desktop app. Websites open only on that computer.
          </span>
        )}
        {missing && (
          <Notice inline variant="warn">
            {websiteMissing(website.name)}
          </Notice>
        )}
      </div>
      <div className="field">
        <label className="field-label" htmlFor={`${id}-shape`}>
          What the next steps get
        </label>
        <select
          id={`${id}-shape`}
          className="input"
          value={website.shape ?? 'csv'}
          onChange={(e) => {
            const { exportId, name } = website;
            onChange({
              exportId,
              name,
              ...(e.target.value === 'json' && { shape: 'json' }),
            });
          }}
        >
          <option value="csv">A table (CSV), for spreadsheets and for an AI</option>
          <option value="json">Data (JSON), for services</option>
        </select>
        <span className="field-hint">
          A step “Work on a list” understands both, for example to keep only new rows.
        </span>
      </div>
      {local && chosen !== undefined && (
        <div className="field">
          <button
            type="button"
            className="btn"
            onClick={() => {
              if (busy)
                void getBackend()
                  .cancelWebsiteExport()
                  .catch(() => {});
              else void read();
            }}
          >
            {busy ? 'Stop reading' : 'Try it now'}
          </button>
          <span className="field-hint" role="status">
            {busy
              ? 'Orchevia opens the website and reads the list. This can take a minute.'
              : 'Reads the list once and shows what later steps get.'}
          </span>
        </div>
      )}
      {stopped !== null && (
        <Notice inline variant="warn">
          {stopped.message}{' '}
          {stopped.why === 'signIn' && (
            <button
              type="button"
              className="btn btn-inline"
              onClick={() => setOpen('signIn')}
            >
              Sign in again
            </button>
          )}
        </Notice>
      )}
      {error !== null && (
        <Notice inline variant="error">
          {error}
        </Notice>
      )}
      {outcome !== null && 'reading' in outcome && chosen !== undefined && (
        <WebsiteResult
          name={chosen.name}
          reading={outcome.reading}
          onClose={() => setOutcome(null)}
        />
      )}
      {open !== null && (
        <WebsiteShowing
          {...(open === 'signIn' && chosen ? { existing: chosen } : {})}
          signIn={open === 'signIn'}
          onClose={() => setOpen(null)}
          onSaved={(saved) => {
            setOpen(null);
            setOutcome(null);
            void reload();
            if (open === 'new') choose(saved);
          }}
        />
      )}
    </>
  );
}
