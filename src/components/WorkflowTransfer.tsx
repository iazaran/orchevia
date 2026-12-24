import { useEffect, useMemo, useRef, useState } from 'react';
import { getBackend } from '../lib/backend';
import { errorMessage } from '../lib/errors';
import { checkJsonSyntax } from '../lib/json-syntax';
import { toN8n } from '../lib/n8n';
import type { ImportReport } from '../lib/import-report';
import { prepareImportText } from '../lib/n8n-import';
import { hasPinned, readSamples, type Sample } from '../lib/n8n-sample';
import { isRoutine } from '../lib/routine';
import type { Workflow } from '../lib/workflow';
import { useAppStore } from '../store';
import { CopyButton } from './CopyButton';
import { ImportCounts } from './ImportReport';
import { JsonEditor, JsonView } from './JsonEditor';
import { Modal } from './Modal';
import { Notice } from './Notice';
import { Segmented } from './Segmented';
import { decodeAsNew } from './importWorkflow';

type Direction = 'export' | 'import';
/** What stays with a workflow that comes from n8n. */
export interface FromN8nFile {
  report: ImportReport;
  /** The pinned data, to compare with. */
  pinned?: Sample;
}
type Format = 'orchevia' | 'n8n';

/** The pinned data as an example. The import goes on without it. */
function pinnedOf(
  text: string,
  report: ImportReport,
  workflow: Workflow,
): { pinned: Sample | undefined; refused: string[] } {
  try {
    const { samples, refused } = readSamples(text, report, workflow);
    return { pinned: samples[0], refused };
  } catch (error) {
    return {
      pinned: undefined,
      refused: [`The pinned data is not kept. ${errorMessage(error)}`],
    };
  }
}

/**
 * Move workflows in and out of Orchevia: export the open workflow as Simple
 * JSON or n8n workflow JSON, or import either format as a new workflow.
 * Conversions list what changed so nothing is dropped silently, and imported
 * workflows still go through the normal validation before they run.
 */
export function WorkflowTransfer({
  workflow,
  initialDirection,
  onClose,
  onImport,
  onShare,
  onRoutine,
}: {
  workflow: Workflow | null;
  initialDirection?: Direction;
  onClose: () => void;
  /** Save the decoded workflow; resolves once it is stored and selected. */
  onImport: (workflow: Workflow, notes: string[], from?: FromN8nFile) => Promise<void>;
  /** Make a file with examples and tests of the workflow. */
  onShare: () => void;
  /** Look at such a file. It is not imported before the person has seen it. */
  onRoutine: (file: string) => void;
}): React.JSX.Element {
  const profiles = useAppStore((s) => s.profiles);
  const [direction, setDirection] = useState<Direction>(
    initialDirection ?? (workflow === null ? 'import' : 'export'),
  );
  const [format, setFormat] = useState<Format>('n8n');
  const [simple, setSimple] = useState<string | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const [importText, setImportText] = useState('');
  const [importError, setImportError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [keepPins, setKeepPins] = useState(true);
  const fileInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (workflow === null || format !== 'orchevia') return;
    let alive = true;
    void getBackend()
      .encodeWorkflowDocument(workflow)
      .then((session) => {
        if (alive) {
          setSimple(session.json);
          setExportError(null);
        }
      })
      .catch((err: unknown) => {
        if (alive) setExportError(errorMessage(err));
      });
    return () => {
      alive = false;
    };
  }, [workflow, format]);

  const n8n = useMemo(
    () => (workflow === null ? null : toN8n(workflow, profiles)),
    [workflow, profiles],
  );
  const exported =
    format === 'n8n' ? JSON.stringify(n8n?.workflow ?? {}, null, 2) : (simple ?? '');

  const prepared = useMemo(() => prepareImportText(importText), [importText]);
  const pins = useMemo(
    () => prepared.report !== undefined && hasPinned(JSON.parse(importText)),
    [prepared, importText],
  );
  const syntaxError = useMemo(
    () => (importText.trim() === '' ? null : checkJsonSyntax(importText)),
    [importText],
  );

  const withExamples = useMemo(() => isRoutine(importText), [importText]);

  const runImport = (): void => {
    if (importText.trim() === '') return;
    if (withExamples) {
      onRoutine(importText);
      return;
    }
    setBusy(true);
    setImportError(null);
    void (async () => {
      try {
        if (prepared.problem !== undefined) throw new Error(prepared.problem);
        const { workflow: created, notes } = await decodeAsNew(prepared.json);
        const { report } = prepared;
        if (report === undefined) await onImport(created, [...prepared.notes, ...notes]);
        else {
          const kept = pins && keepPins ? pinnedOf(importText, report, created) : null;
          await onImport(created, [...notes, ...(kept?.refused ?? [])], {
            report,
            ...(kept?.pinned !== undefined && { pinned: kept.pinned }),
          });
        }
      } catch (err) {
        setImportError(errorMessage(err));
      } finally {
        setBusy(false);
      }
    })();
  };

  const openFile = (file: File | undefined): void => {
    if (file === undefined) return;
    if (file.size > 5 * 1024 * 1024) {
      setImportError(
        'That file is larger than 5 MB; workflow JSON is usually far smaller.',
      );
      return;
    }
    void file
      .text()
      .then((text) => {
        if (isRoutine(text)) {
          onRoutine(text);
          return;
        }
        setImportText(text);
        setImportError(null);
      })
      .catch((err: unknown) => {
        setImportError(errorMessage(err));
      });
  };

  return (
    <Modal
      label="Import or export a workflow"
      onClose={onClose}
      closeLabel="Close import and export"
      onBackdrop={onClose}
      maxWidth={820}
    >
      <h3 className="modal-title">Import &amp; export</h3>
      <div className="modal-body">
        <p className="field-hint">
          Share workflows as Orchevia JSON, or move them to and from <strong>n8n</strong>.
          Conversions list anything they change.
        </p>
        <div className="transfer-switches">
          <Segmented
            label="Direction"
            value={direction}
            onChange={setDirection}
            options={[
              { value: 'export', label: 'Export' },
              { value: 'import', label: 'Import' },
            ]}
          />
          {direction === 'export' && (
            <Segmented
              label="Export format"
              value={format}
              onChange={setFormat}
              options={[
                {
                  value: 'n8n',
                  label: 'n8n workflow',
                  title: 'Paste into an n8n canvas',
                },
                {
                  value: 'orchevia',
                  label: 'Orchevia Simple JSON',
                  title: 'Readable steps and connections for another Orchevia',
                },
              ]}
            />
          )}
        </div>

        {direction === 'export' &&
          (workflow === null ? (
            <p className="field-hint">Select a workflow on the canvas to export it.</p>
          ) : (
            <>
              <p>
                For somebody who uses Orchevia, a file with examples is better: they see
                what the workflow does and that it works.{' '}
                <button type="button" className="btn btn-inline" onClick={onShare}>
                  Share with examples
                </button>
              </p>
              {format === 'n8n' && (
                <p className="field-hint">
                  In n8n, open an empty workflow and paste (Ctrl+V or ⌘V) onto the canvas,
                  or save the JSON as a <code>.json</code> file and use{' '}
                  <em>Import from File</em>.
                </p>
              )}
              {exportError !== null ? (
                <Notice variant="error" inline>
                  {exportError}
                </Notice>
              ) : (
                <JsonView value={exported} className="transfer-output" />
              )}
              {format === 'n8n' && n8n !== null && n8n.notes.length > 0 && (
                <div className="transfer-notes">
                  <span className="field-label">What changes in n8n</span>
                  <ul>
                    {n8n.notes.map((note) => (
                      <li key={note}>{note}</li>
                    ))}
                  </ul>
                </div>
              )}
            </>
          ))}

        {direction === 'import' && (
          <>
            <div className="field">
              <div className="field-row">
                <label className="field-label" htmlFor="transfer-import">
                  Workflow JSON
                </label>
                {importText.trim() !== '' && (
                  <span
                    className={`format-badge ${prepared.source === 'n8n' ? 'is-n8n' : ''}`}
                  >
                    {withExamples
                      ? 'Workflow with examples'
                      : prepared.source === 'n8n'
                        ? 'n8n workflow'
                        : 'Orchevia JSON'}
                  </span>
                )}
              </div>
              <JsonEditor
                id="transfer-import"
                rows={12}
                allowEmpty
                value={importText}
                onChange={(next) => {
                  setImportText(next);
                  setImportError(null);
                }}
              />
              <span className="field-hint">
                Paste an n8n workflow (select nodes in n8n and copy, or download it) or
                Orchevia Simple/Advanced JSON.
              </span>
            </div>
            {prepared.problem !== undefined && (
              <Notice variant="error" inline>
                {prepared.problem}
              </Notice>
            )}
            {prepared.report !== undefined && (
              <div className="transfer-notes">
                <span className="field-label">What comes along</span>
                <ImportCounts report={prepared.report} />
                <p className="field-hint">
                  After the import you see the whole report, with one line for each node.
                  It stays with the workflow. Nothing starts by itself, and you choose
                  every key, account and AI again.
                </p>
                {prepared.notes.length > 0 && (
                  <details>
                    <summary>What is not the same</summary>
                    <ul>
                      {prepared.notes.map((note) => (
                        <li key={note} dir="auto">
                          {note}
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
                {pins && (
                  <label className="import-done">
                    <input
                      type="checkbox"
                      checked={keepPins}
                      onChange={(e) => setKeepPins(e.target.checked)}
                    />
                    <span>Keep the pinned data, so that I can compare with n8n</span>
                  </label>
                )}
              </div>
            )}
            <input
              ref={fileInput}
              type="file"
              accept=".json,application/json"
              hidden
              onChange={(e) => {
                openFile(e.target.files?.[0]);
                e.target.value = '';
              }}
            />
          </>
        )}
      </div>
      {direction === 'import' ? (
        <div className="modal-footer">
          {importError !== null && (
            <Notice variant="error" inline style={{ marginBottom: 12 }}>
              {importError}
            </Notice>
          )}

          <button
            type="button"
            className="btn btn-primary"
            disabled={
              busy ||
              importText.trim() === '' ||
              syntaxError !== null ||
              prepared.problem !== undefined
            }
            onClick={runImport}
          >
            {busy ? 'Importing…' : withExamples ? 'Look at it' : 'Create workflow'}
          </button>
          <button
            type="button"
            className="btn"
            onClick={() => fileInput.current?.click()}
          >
            Open file…
          </button>
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            Cancel
          </button>
        </div>
      ) : (
        workflow !== null && (
          <div className="modal-footer">
            <CopyButton
              className="btn btn-primary"
              text={exported}
              label={format === 'n8n' ? 'Copy n8n JSON' : 'Copy JSON'}
              disabled={exported === '' || exportError !== null}
            />
            <button type="button" className="btn btn-ghost" onClick={onClose}>
              Close
            </button>
          </div>
        )
      )}
    </Modal>
  );
}
