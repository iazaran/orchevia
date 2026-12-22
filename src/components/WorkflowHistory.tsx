import { useEffect, useMemo, useRef, useState } from 'react';
import { getBackend, mayEdit } from '../lib/backend';
import { errorMessage } from '../lib/errors';
import { assistanceChanges } from '../lib/generation';
import { formatRelative, formatTime } from '../lib/time';
import { NODE_KIND_META, sameContent, type StoredWorkflow } from '../lib/workflow';
import {
  MAX_VERSIONS,
  VERSION_REASONS,
  type WorkflowVersion,
  type WorkflowVersionContent,
} from '../lib/workflow-history';
import { CloseButton } from './CloseButton';
import { JsonView } from './JsonEditor';
import { Notice } from './Notice';

/** What restoring the viewed version changes, and what can be done with it. */
function VersionDetail({
  workflow,
  viewed,
  selectedNodeId,
  conflict,
  onRestore,
  onCopy,
}: {
  workflow: StoredWorkflow;
  viewed: WorkflowVersionContent;
  selectedNodeId: string | null;
  conflict: boolean;
  onRestore: () => void;
  onCopy: () => Promise<void>;
}): React.JSX.Element {
  const [copying, setCopying] = useState(false);
  const current = workflow.definition;
  const same = useMemo(
    () => sameContent(current, viewed.definition),
    [current, viewed.definition],
  );
  const changes = useMemo(
    () => assistanceChanges(current, viewed.definition),
    [current, viewed.definition],
  );
  const step = viewed.definition.nodes.find((n) => n.id === selectedNodeId);
  return (
    <section className="history-detail" aria-label="Selected version">
      {same ? (
        <p>This version is the same as the current one.</p>
      ) : changes.summary.length === 0 ? (
        <p>Only small details differ from the current version.</p>
      ) : (
        <>
          <strong>Restoring this version will:</strong>
          <ul className="preview-checklist">
            {changes.summary.map((change) => (
              <li key={change.field}>{change.text}</li>
            ))}
          </ul>
        </>
      )}
      {changes.details.length > 0 && (
        <details className="preview-details">
          <summary>Exact changes (JSON)</summary>
          <JsonView value={changes.details} />
        </details>
      )}
      {step === undefined ? (
        <p className="field-hint">Select a step on the canvas to see its settings.</p>
      ) : (
        <details className="preview-details" open>
          <summary>
            Settings of “{step.label?.trim() || NODE_KIND_META[step.type].label}”
          </summary>
          <JsonView value={step.config} />
        </details>
      )}
      {conflict && (
        <p className="field-hint">
          This workflow was also changed somewhere else. Go back to editing and choose
          which version to keep first.
        </p>
      )}
      {mayEdit() && (
        <div className="history-actions">
          <button
            type="button"
            className="btn btn-primary"
            disabled={same || conflict || copying}
            onClick={onRestore}
          >
            Restore
          </button>
          <button
            type="button"
            className="btn"
            disabled={copying}
            title="Keep this version as a separate workflow"
            onClick={() => {
              setCopying(true);
              void onCopy().finally(() => setCopying(false));
            }}
          >
            {copying ? 'Saving…' : 'Save as copy'}
          </button>
        </div>
      )}
    </section>
  );
}

/** Earlier versions of the open workflow, in place of the step settings. */
export function WorkflowHistory({
  workflow,
  viewed,
  selectedNodeId,
  conflict,
  onView,
  onRestore,
  onCopy,
  onClose,
}: {
  workflow: StoredWorkflow;
  /** The version on the canvas, or null while the current one is there. */
  viewed: WorkflowVersionContent | null;
  selectedNodeId: string | null;
  /** The person still has to choose between two saved versions. */
  conflict: boolean;
  onView: (version: WorkflowVersionContent | null) => void;
  onRestore: () => void;
  onCopy: () => Promise<void>;
  onClose: () => void;
}): React.JSX.Element {
  const { id, updatedAt } = workflow;
  const [versions, setVersions] = useState<WorkflowVersion[] | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [openError, setOpenError] = useState<string | null>(null);
  const [opening, setOpening] = useState<number | null>(null);
  const [attempt, setAttempt] = useState(0);
  const request = useRef(0);
  const currentButton = useRef<HTMLButtonElement>(null);

  // Every save can keep another version.
  useEffect(() => {
    let alive = true;
    getBackend()
      .listWorkflowVersions(id)
      .then((list) => {
        if (!alive) return;
        setVersions(list);
        setListError(null);
      })
      .catch((err: unknown) => {
        if (alive) setListError(errorMessage(err));
      });
    return () => {
      alive = false;
    };
  }, [id, updatedAt, attempt]);

  // A version that arrives after the panel closed is not shown.
  useEffect(
    () => () => {
      request.current += 1;
    },
    [],
  );

  // Restore and Back to editing disappear with the version they belong to.
  const wasViewing = useRef(false);
  useEffect(() => {
    if (wasViewing.current && viewed === null && document.activeElement === document.body)
      currentButton.current?.focus();
    wasViewing.current = viewed !== null;
  }, [viewed]);

  const view = (version: WorkflowVersion | null): void => {
    const current = ++request.current;
    setOpenError(null);
    setOpening(version?.id ?? null);
    if (version === null) {
      onView(null);
      return;
    }
    getBackend()
      .getWorkflowVersion(id, version.id)
      .then((content) => {
        if (current !== request.current) return;
        if (content === null) {
          setOpenError('This version is no longer kept. The list is up to date again.');
          setAttempt((n) => n + 1);
        } else onView(content);
      })
      .catch((err: unknown) => {
        if (current === request.current) setOpenError(errorMessage(err));
      })
      .finally(() => {
        if (current === request.current) setOpening(null);
      });
  };

  const detail = viewed && (
    <VersionDetail
      key={viewed.id}
      workflow={workflow}
      viewed={viewed}
      selectedNodeId={selectedNodeId}
      conflict={conflict}
      onRestore={onRestore}
      onCopy={onCopy}
    />
  );
  return (
    <aside className="inspector" aria-label="Workflow history">
      <div className="history-head">
        <h2>History</h2>
        <CloseButton variant="ghost" label="Close history" onClose={onClose} />
      </div>
      <p className="field-hint">
        Orchevia keeps earlier versions while you edit, and before every larger change. Up
        to {MAX_VERSIONS} stay, oldest removed first.
      </p>
      {listError !== null && (
        <Notice inline variant="error">
          Could not load the history. {listError}{' '}
          <button
            type="button"
            className="btn btn-inline"
            onClick={() => setAttempt((n) => n + 1)}
          >
            Try again
          </button>
        </Notice>
      )}
      {openError !== null && (
        <Notice inline variant="error" onDismiss={() => setOpenError(null)}>
          {openError}
        </Notice>
      )}
      {viewed && !versions?.some((v) => v.id === viewed.id) && detail}
      <ul className="history-list">
        <li>
          <button
            type="button"
            ref={currentButton}
            className={`wf-card${viewed === null ? ' selected' : ''}`}
            aria-current={viewed === null ? 'true' : undefined}
            onClick={() => view(null)}
          >
            <div className="wf-card-name">Current version</div>
            <div className="wf-card-meta" title={formatTime(updatedAt)}>
              Saved {formatRelative(updatedAt)}
            </div>
          </button>
        </li>
        {versions?.map((version) => (
          <li key={version.id}>
            <button
              type="button"
              className={`wf-card${viewed?.id === version.id ? ' selected' : ''}`}
              aria-expanded={viewed?.id === version.id}
              aria-busy={opening === version.id}
              onClick={() => view(viewed?.id === version.id ? null : version)}
            >
              <div className="wf-card-name" title={formatTime(version.savedAt)}>
                {formatRelative(version.savedAt)}
              </div>
              <div className="wf-card-meta">
                {opening === version.id ? 'Opening…' : VERSION_REASONS[version.reason]}
              </div>
            </button>
            {viewed?.id === version.id && detail}
          </li>
        ))}
      </ul>
      {versions === null && listError === null && (
        <p className="field-hint" role="status">
          Loading earlier versions…
        </p>
      )}
      {versions?.length === 0 && (
        <p className="field-hint">
          No earlier versions yet. The first one is kept with your next change.
        </p>
      )}
    </aside>
  );
}
