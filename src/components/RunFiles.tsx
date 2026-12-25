import { useCallback, useEffect, useId, useMemo, useState } from 'react';
import { getBackend, mayEdit, mayRun, pairedBrowser } from '../lib/backend';
import { confirmDialog } from './ConfirmDialog';
import { errorMessage } from '../lib/errors';
import { MarkdownText } from './Markdown';
import { Modal } from './Modal';
import { Notice } from './Notice';
import { CopyButton } from './CopyButton';
import { Icon, type IconName } from './Icon';
import { formatTime } from '../lib/time';
import {
  canOpenFile,
  formatBytes,
  pdfBlob,
  previewDataUrl,
  type RunFile,
  type RunFileKind,
  type RunFilePreview,
  type RunFiles,
} from '../lib/outputs';
import type { StoredRun } from '../lib/workflow';

const KIND_ICON: Record<RunFileKind, IconName> = {
  image: 'image',
  video: 'video',
  audio: 'audio',
  pdf: 'file',
  markdown: 'file',
  text: 'code',
  document: 'file',
  other: 'file',
};

const KIND_LABEL: Record<RunFileKind, string> = {
  image: 'Image',
  video: 'Video',
  audio: 'Audio',
  pdf: 'PDF',
  markdown: 'Document',
  text: 'Text',
  document: 'Office document',
  other: 'File',
};

/** Keep the default gallery compact on long runs. */
const FILE_TILE_LIMIT = 12;
/** Thumbnails are loaded for the first few images only. */
const THUMBNAIL_LIMIT = 12;

/** Thumbnails larger than this stay icons; the preview still shows them. */
const THUMBNAIL_MAX_BYTES = 4 * 1024 * 1024;

function fileName(file: RunFile): string {
  return file.relPath.split(/[/\\]/).pop() ?? file.relPath;
}

/**
 * The backend verifies each deliverable before counts, tiles or previews.
 * `refreshKey` changes when a step finishes, so a live run's list grows.
 * Mount it with `key={run.id}` so another run starts from a clean state.
 */
export function RunFilesPanel({
  run,
  refreshKey,
}: {
  run: StoredRun;
  refreshKey: string;
}): React.JSX.Element | null {
  const [listing, setListing] = useState<RunFiles | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [thumbnails, setThumbnails] = useState<Record<string, string>>({});
  const [open, setOpen] = useState<RunFile | null>(null);
  const [showAll, setShowAll] = useState(false);
  const fileListId = useId();
  // Bumped by Refresh: a paused run keeps collecting files while it waits.
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let alive = true;
    getBackend()
      .listRunFiles(run.id)
      .then((next) => {
        if (!alive) return;
        setListing(next);
        setOpen((current) => next.files.find((f) => f.path === current?.path) ?? null);
        if (next.files.length <= FILE_TILE_LIMIT) setShowAll(false);
        setError(null);
      })
      .catch((err: unknown) => {
        if (alive) setError(errorMessage(err));
      });
    return () => {
      alive = false;
    };
  }, [run.id, run.status, run.finishedAt, refreshKey, reload]);

  const visible = useMemo(() => {
    const outputs = listing?.files ?? [];
    return showAll ? outputs : outputs.slice(0, FILE_TILE_LIMIT);
  }, [listing, showAll]);
  const images = useMemo(
    () =>
      visible
        .filter((f) => f.kind === 'image' && f.size <= THUMBNAIL_MAX_BYTES)
        .slice(0, THUMBNAIL_LIMIT),
    [visible],
  );

  useEffect(() => {
    let alive = true;
    const missing = images.filter(
      (f) => thumbnails[`${f.path}@${f.modifiedAt}`] === undefined,
    );
    if (missing.length === 0) return;
    // The native read revalidates the whole output set. Keep at most
    // two requests active and abandon the queue on a refresh or navigation.
    const loaded: Record<string, string> = {};
    const loadNext = async (): Promise<void> => {
      while (alive) {
        const file = missing.shift();
        if (!file) return;
        try {
          const preview = await getBackend().readRunFile(run.id, file.path);
          const url =
            preview.size <= THUMBNAIL_MAX_BYTES ? previewDataUrl(preview) : null;
          if (url !== null) loaded[file.path + '@' + file.modifiedAt] = url;
        } catch {
          // A changed or unavailable file keeps its icon.
        }
      }
    };
    void Promise.all([loadNext(), loadNext()]).then(() => {
      if (!alive || Object.keys(loaded).length === 0) return;
      for (const image of images) {
        const key = image.path + '@' + image.modifiedAt;
        const cached = thumbnails[key];
        if (cached !== undefined) loaded[key] = cached;
      }
      setThumbnails(loaded);
    });
    return () => {
      alive = false;
    };
    // Thumbnails are keyed by path and time; re-reading them on every change
    // of the map would loop.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [images, run.id]);

  const refresh = (
    <button
      type="button"
      className="btn btn-ghost btn-inline run-files-refresh"
      aria-label="Refresh files"
      onClick={() => {
        setReload((n) => n + 1);
      }}
    >
      Refresh
    </button>
  );
  if (error !== null)
    return (
      <section aria-label="Run files" className="tool-card run-files">
        <div className="run-files-head">
          <h3>Files</h3>
          {refresh}
        </div>
        <Notice inline variant="warn">
          Could not list this run’s files: {error}
        </Notice>
      </section>
    );
  if (listing === null) return null;
  const count = listing.files.length;
  const missing = listing.missing ?? [];
  const folders = listing.folders;
  // What else changed there can be somebody's own file: not for View only.
  const changes =
    folders.length > 0 && mayRun() ? (
      <ChangedFiles
        runId={run.id}
        refreshKey={`${run.status}:${refreshKey}:${String(reload)}`}
      />
    ) : null;
  // Without results, keep only the quiet line that finds other changes.
  if (count === 0 && missing.length === 0 && !listing.truncated) return changes;
  return (
    <section aria-label="Run files" className="tool-card run-files">
      <div className="run-files-head">
        <h3>Files {count > 0 && <span className="run-files-count">{count}</span>}</h3>
        <span className="field-hint" title={folders.join('\n')}>
          Workflow outputs
          {folders.length === 1 ? (
            <>
              {' '}
              in <code>{folders[0]}</code>
            </>
          ) : (
            <> in {String(folders.length)} folders</>
          )}
          {listing.truncated && ' (limited results)'}
        </span>
        <div className="run-files-actions">
          {count > FILE_TILE_LIMIT && (
            <button
              type="button"
              className="btn btn-ghost btn-inline"
              aria-controls={fileListId}
              aria-expanded={showAll}
              onClick={() => setShowAll((value) => !value)}
            >
              {showAll ? 'Show fewer outputs' : 'Show all outputs'}
            </button>
          )}
          {refresh}
        </div>
      </div>
      {missing.length > 0 && (
        <Notice inline variant="warn">
          {missing.length === 1
            ? 'Requested file unavailable'
            : 'Requested files unavailable'}{' '}
          —{' '}
          <span title={missing.join('\n')}>
            {missing.slice(0, 3).join(', ')}
            {missing.length > 3 && ` and ${String(missing.length - 3)} more`}
          </span>
          .
        </Notice>
      )}
      {listing.truncated && count === 0 && (
        <p className="field-hint">
          The output folder contains too many entries to check them all.
        </p>
      )}
      <ul className="run-files-grid" id={fileListId} hidden={visible.length === 0}>
        {visible.map((file) => {
          const thumb = thumbnails[`${file.path}@${file.modifiedAt}`];
          return (
            <li key={file.path}>
              <button
                type="button"
                className="run-file"
                onClick={() => {
                  setOpen(file);
                }}
                title={`${file.relPath}\n${formatBytes(file.size)} · ${formatTime(file.modifiedAt)}`}
                aria-label={`Preview ${file.relPath}`}
              >
                <span className={`run-file-thumb kind-${file.kind}`} aria-hidden="true">
                  {thumb === undefined ? (
                    <Icon name={KIND_ICON[file.kind]} size={26} />
                  ) : (
                    <img src={thumb} alt="" />
                  )}
                </span>
                <span className="run-file-name">{fileName(file)}</span>
                <span className="run-file-meta">
                  {KIND_LABEL[file.kind]} · {formatBytes(file.size)}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      {changes}
      {open !== null && (
        <RunFileDialog
          key={`${open.path}@${open.modifiedAt}`}
          runId={run.id}
          file={open}
          onClose={() => {
            setOpen(null);
          }}
        />
      )}
    </section>
  );
}

/**
 * Files that changed in the run's folders and that no step named. Finding
 * them walks those folders, so nothing is read before someone asks.
 */
function ChangedFiles({
  runId,
  refreshKey,
}: {
  runId: string;
  refreshKey: string;
}): React.JSX.Element {
  const [expanded, setExpanded] = useState(false);
  const [listing, setListing] = useState<RunFiles | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<RunFile | null>(null);

  useEffect(() => {
    if (!expanded) return;
    let alive = true;
    getBackend()
      .listChangedFiles(runId)
      .then((next) => {
        if (!alive) return;
        setListing(next);
        setError(null);
      })
      .catch((err: unknown) => {
        if (alive) setError(errorMessage(err));
      });
    return () => {
      alive = false;
    };
  }, [expanded, runId, refreshKey]);

  return (
    <details
      className="run-changes"
      onToggle={(event) => {
        setExpanded(event.currentTarget.open);
      }}
    >
      <summary>Other changed files</summary>
      {error !== null ? (
        <Notice inline variant="warn">
          Could not list other changed files: {error}
        </Notice>
      ) : listing === null ? (
        <p className="field-hint">Looking through the run’s folders…</p>
      ) : (
        <>
          <p className="field-hint">
            {listing.files.length === 0
              ? 'No other files changed in these folders while the run worked.'
              : 'Changed in these folders while the run worked. Other programs may have changed some of them.'}
            {listing.truncated && ' There were too many files to list them all.'}
          </p>
          {listing.files.length > 0 && (
            <ul className="run-changes-list" aria-label="Other changed files">
              {listing.files.map((file) => (
                <li key={file.path}>
                  <button
                    type="button"
                    onClick={() => {
                      setOpen(file);
                    }}
                    title={file.path}
                    aria-label={`Preview ${file.relPath}`}
                  >
                    <Icon name={KIND_ICON[file.kind]} size={15} />
                    <span className="run-changes-name">{file.relPath}</span>
                    <span className="run-file-meta">
                      {formatBytes(file.size)} · {formatTime(file.modifiedAt)}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      {open !== null && (
        <RunFileDialog
          key={`${open.path}@${open.modifiedAt}`}
          runId={runId}
          file={open}
          onClose={() => {
            setOpen(null);
          }}
        />
      )}
    </details>
  );
}

function RunFileDialog({
  runId,
  file,
  onClose,
}: {
  runId: string;
  file: RunFile;
  onClose: () => void;
}): React.JSX.Element {
  const [preview, setPreview] = useState<RunFilePreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState<string | null>(null);
  const remote = pairedBrowser()?.device;
  const open = async (reveal: boolean): Promise<void> => {
    if (
      remote &&
      !(await confirmDialog({
        title: reveal
          ? 'Show folder on the paired computer?'
          : 'Open file on the paired computer?',
        message:
          'Anyone looking at ' +
          remote +
          ' can see this. Choose Save a copy to open the file here instead.',
        confirmLabel: reveal ? 'Show on computer' : 'Open on computer',
      }))
    )
      return;
    setActionError(null);
    setSaved(null);
    getBackend()
      .openRunFile(runId, file.path, reveal)
      .catch((err: unknown) => {
        setActionError(errorMessage(err));
      });
  };
  const save = (): void => {
    setActionError(null);
    setSaved(null);
    setSaving(true);
    getBackend()
      .saveRunFile(runId, file.path)
      .then(setSaved)
      .catch((err: unknown) => {
        setActionError(errorMessage(err));
      })
      .finally(() => {
        setSaving(false);
      });
  };
  useEffect(() => {
    let alive = true;
    getBackend()
      .readRunFile(runId, file.path)
      .then((next) => {
        if (alive) setPreview(next);
      })
      .catch((err: unknown) => {
        if (alive) setError(errorMessage(err));
      });
    return () => {
      alive = false;
    };
  }, [runId, file.path, file.modifiedAt]);
  const url = preview === null ? null : previewDataUrl(preview);
  return (
    <Modal
      label={`File ${file.relPath}`}
      onClose={onClose}
      closeLabel="Close preview"
      onBackdrop={onClose}
      maxWidth={960}
    >
      <h3 className="modal-title" title={file.path}>
        {file.relPath}
      </h3>
      <div className="modal-body">
        <p className="field-hint">
          {KIND_LABEL[file.kind]} · {formatBytes(file.size)} · changed{' '}
          <span title={file.modifiedAt}>{formatTime(file.modifiedAt)}</span>
        </p>
        <div className="run-file-preview">
          {error !== null && (
            <Notice inline variant="warn">
              {error}
            </Notice>
          )}
          {error === null && preview === null && <p className="field-hint">Loading…</p>}
          {preview !== null && <PreviewBody preview={preview} url={url} />}
        </div>
        {actionError !== null && (
          <Notice inline variant="warn">
            {actionError}
          </Notice>
        )}
        {saved !== null && (
          <Notice inline variant="info">
            Saved a copy to <span title={saved}>{saved}</span>.
          </Notice>
        )}
      </div>
      <div className="modal-footer run-file-actions">
        <button className="btn btn-ghost" onClick={onClose}>
          Close
        </button>
        {mayEdit() && canOpenFile(file.path) && (
          <button
            className="btn"
            onClick={() => {
              void open(false);
            }}
          >
            {remote ? 'Open on computer' : 'Open'}
          </button>
        )}
        {mayEdit() && (
          <button
            className="btn"
            onClick={() => {
              void open(true);
            }}
          >
            <Icon name="folder" size={15} />{' '}
            {remote ? 'Show folder on computer' : 'Show in folder'}
          </button>
        )}
        <CopyButton text={file.path} label="Copy path" className="btn btn-ghost" />
        {preview?.text !== undefined && (
          <CopyButton text={preview.text} label="Copy text" className="btn btn-ghost" />
        )}
        <button
          type="button"
          className="btn btn-primary"
          disabled={saving || error !== null}
          onClick={save}
        >
          {saving ? 'Saving…' : 'Save a copy'}
        </button>
      </div>
    </Modal>
  );
}

function PdfPreview({ base64 }: { base64: string }): React.JSX.Element {
  // The blob lives as long as the element that shows it.
  const show = useCallback(
    (element: HTMLObjectElement) => {
      const url = URL.createObjectURL(pdfBlob(base64));
      // In this order: a type without data makes WebKit request the page itself.
      element.data = url;
      element.type = 'application/pdf';
      return () => {
        URL.revokeObjectURL(url);
      };
    },
    [base64],
  );
  return (
    <object ref={show} className="run-file-pdf">
      <p className="field-hint">This PDF cannot show here. Open it instead.</p>
    </object>
  );
}

function PreviewBody({
  preview,
  url,
}: {
  preview: RunFilePreview;
  url: string | null;
}): React.JSX.Element {
  if (preview.truncated && url === null && preview.text === undefined)
    return (
      <p className="field-hint">
        Too large to preview here ({formatBytes(preview.size)}). Open it, or show it in
        its folder.
      </p>
    );
  if (url !== null) {
    if (preview.kind === 'image')
      return <img className="run-file-media" src={url} alt={preview.path} />;
    if (preview.kind === 'video')
      return (
        <video className="run-file-media" src={url} controls preload="metadata">
          This video format cannot play here. Open it instead.
        </video>
      );
    if (preview.kind === 'audio') return <audio src={url} controls preload="metadata" />;
    if (preview.kind === 'pdf' && preview.base64 !== undefined)
      return <PdfPreview base64={preview.base64} />;
  }
  if (preview.text !== undefined) {
    return (
      <>
        {preview.kind === 'markdown' ? (
          <div className="report-full">
            <MarkdownText text={preview.text} />
          </div>
        ) : (
          <div className="log-block run-file-text">{preview.text}</div>
        )}
        {preview.truncated && (
          <p className="field-hint">
            Showing the first 512 KB. Save a copy to keep the complete file.
          </p>
        )}
      </>
    );
  }
  return (
    <p className="field-hint">
      {preview.kind === 'document'
        ? 'Office documents open in their own app.'
        : 'No preview for this kind of file.'}{' '}
      {preview.kind === 'image' || preview.kind === 'video' || preview.kind === 'audio'
        ? 'The browser preview has no file to show.'
        : ''}
    </p>
  );
}
