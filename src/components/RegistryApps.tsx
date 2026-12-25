// Apps of the public MCP registry: finding one, and what to know before it is
// saved. Nobody at Orchevia has checked them, so both say who published it
// and where it runs (v1.2.0).
import { useState } from 'react';
import type { RegistryApp } from '../lib/app-registry';
import { getBackend } from '../lib/backend';
import { errorMessage } from '../lib/errors';
import { CopyButton } from './CopyButton';
import { Notice } from './Notice';

const publishedBy = (app: RegistryApp): string =>
  app.publisher.startsWith('github.com/')
    ? `GitHub account ${app.publisher.slice('github.com/'.length)}`
    : app.publisher;

export function RegistrySearch({
  query,
  onPick,
}: {
  query: string;
  onPick: (app: RegistryApp) => void;
}): React.JSX.Element | null {
  const [found, setFound] = useState<{ query: string; apps: RegistryApp[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const text = query.trim();
  const search = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      setFound({ query: text, apps: await getBackend().findRegistryApps(text) });
    } catch (err) {
      setError(errorMessage(err));
    }
    setBusy(false);
  };
  if (text.length < 2 && found === null)
    return (
      <p className="field-hint">
        Not here? Type a name to search the public registry of MCP apps, which has
        thousands more.
      </p>
    );
  return (
    <section className="service-group" aria-label="Public registry">
      {found?.query !== text && text.length >= 2 && (
        <p>
          <button
            type="button"
            className="btn"
            disabled={busy}
            onClick={() => {
              void search();
            }}
          >
            {busy ? 'Searching…' : `Search the public registry for “${text}”`}
          </button>
        </p>
      )}
      {error !== null && (
        <Notice inline variant="error">
          {error}
        </Notice>
      )}
      {found !== null && (
        <div role="status">
          <h4 className="field-label">From the public registry, for “{found.query}”</h4>
          <p className="field-hint">
            {found.apps.length === 0
              ? 'Nothing found. Try one word, such as the name of the company.'
              : 'Anyone can publish here, and Orchevia has not checked these apps. The name after “by” is who published it: choose the company itself when you can.'}
          </p>
          <div className="mcp-preset-grid">
            {found.apps.map((app) => (
              <button
                key={app.id}
                type="button"
                className="mcp-preset-tile"
                aria-label={`${app.name} by ${publishedBy(app)}`}
                aria-describedby={`registry-${app.id} registry-tags-${app.id}`}
                onClick={() => onPick(app)}
              >
                <span className="mcp-tile-text">
                  <strong>{app.name}</strong>
                  <span>by {publishedBy(app)}</span>
                  <span id={`registry-${app.id}`}>{app.about}</span>
                  <span className="mcp-tile-tags" id={`registry-tags-${app.id}`}>
                    <span className="tag">
                      {app.host === '' ? 'Runs on this computer' : 'Online'}
                    </span>
                    {app.needed.length > 0 && <span className="tag">Needs a key</span>}
                    {app.updated !== '' && (
                      <span className="tag">Updated {app.updated.slice(0, 7)}</span>
                    )}
                  </span>
                </span>
              </button>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}

const NEEDS: Record<string, string> = {
  npx: 'Node.js',
  uvx: 'uv (Python)',
  docker: 'Docker',
};

export function RegistryGuide({ app }: { app: RegistryApp }): React.JSX.Element {
  const values = [...app.needed, ...app.optional].filter((value) => value.help !== '');
  return (
    <div className="mcp-guide">
      <div className="mcp-guide-tags">
        <span className="tag">by {publishedBy(app)}</span>
        <span className="tag">Needs {NEEDS[app.command] ?? app.command}</span>
      </div>
      <p className="mcp-guide-summary">{app.about}</p>
      <Notice inline variant="warn">
        {app.host === ''
          ? 'Orchevia has not checked this app. It is a program that runs on this computer and can do what you can do here. Save it only if you trust who published it: after that, a step, a check or a new draft can start it.'
          : `Orchevia has not checked this app. What your steps send to it goes to ${app.host}. Save it only if you trust who published it.`}
      </Notice>
      {values.length > 0 && (
        <dl className="registry-values">
          {values.map((value) => (
            <div key={value.variable}>
              <dt>
                <code>{value.variable}</code>
              </dt>
              <dd>{value.help}</dd>
            </div>
          ))}
        </dl>
      )}
      {app.website !== '' && (
        <p className="field-hint mcp-guide-source">
          More about it: <code>{app.website}</code>{' '}
          <CopyButton
            className="btn btn-ghost btn-inline"
            text={app.website}
            label="Copy link"
          />
        </p>
      )}
    </div>
  );
}
