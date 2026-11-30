import { useMemo, useState } from 'react';
import { getBackend } from '../lib/backend';
import { errorMessage } from '../lib/errors';
import { isMarkdown, renderMarkdown } from '../lib/markdown';
import { webLinkOk } from '../lib/updates';
import { useAppStore } from '../store';
import { confirmDialog } from './ConfirmDialog';

/**
 * Links in agent text open in the browser, after showing where they go: the
 * webview itself never navigates away, and agent output may hold any link.
 */
export function openClickedLink(event: React.MouseEvent<HTMLElement>): void {
  const target = event.target as HTMLElement | null;
  const anchor = target?.closest('a');
  if (anchor === null || anchor === undefined) return;
  const href = anchor.getAttribute('href') ?? '';
  if (href.startsWith('#')) return;
  event.preventDefault();
  if (!webLinkOk(href)) {
    useAppStore.getState().pushUiNotice({
      content: 'Only web (http, https) and mail links can be opened.',
      variant: 'warn',
    });
    return;
  }
  void confirmDialog({
    title: 'Open this link?',
    message: href,
    confirmLabel: href.startsWith('mailto:') ? 'Open in mail app' : 'Open in browser',
  }).then((ok) => {
    if (!ok) return;
    return getBackend()
      .openLink(href)
      .catch((err: unknown) => {
        useAppStore
          .getState()
          .pushUiNotice({ content: errorMessage(err), variant: 'error' });
      });
  });
}

/**
 * Formatted agent text: renders markdown when detected, with a Raw toggle.
 * Falls back to plain preformatted text for logs. Detection and rendering run
 * once per text value, not on unrelated rerenders or Raw/Formatted toggles.
 */
export function MarkdownText({
  text,
  allowRaw,
}: {
  text: string;
  allowRaw?: boolean;
}): React.JSX.Element {
  const [raw, setRaw] = useState(false);
  const markdown = useMemo(() => isMarkdown(text), [text]);
  const html = useMemo(() => (markdown ? renderMarkdown(text) : ''), [markdown, text]);
  if (!markdown) {
    return <div className="log-block">{text}</div>;
  }
  const showRawToggle = allowRaw !== false;
  if (raw) {
    return (
      <div>
        <div className="log-block">{text}</div>
        {showRawToggle && (
          <button
            className="btn btn-ghost output-toggle"
            aria-label="Show formatted text"
            onClick={() => {
              setRaw(false);
            }}
          >
            Formatted ▲
          </button>
        )}
      </div>
    );
  }
  return (
    <div>
      <div
        className="md-body"
        onClick={openClickedLink}
        dangerouslySetInnerHTML={{ __html: html }}
      />
      {showRawToggle && (
        <button
          className="btn btn-ghost output-toggle"
          aria-label="Show raw text"
          onClick={() => {
            setRaw(true);
          }}
        >
          Raw ▼
        </button>
      )}
    </div>
  );
}
