import { useEffect, useState } from 'react';
import { getBackend } from '../lib/backend';
import { errorMessage } from '../lib/errors';
import {
  CHANGED_IN_FOLDER,
  projectFileName,
  type ProjectFile,
  type ProjectFileContent,
  type ProjectFileState,
  type ProjectFolder,
  type ProjectLink,
  type ProjectSave,
} from '../lib/project-files';
import { RISK_LABELS } from '../lib/scheduler';
import type { StoredWorkflow } from '../lib/workflow';
import { confirmDialog } from './ConfirmDialog';
import { DirPicker } from './DirPicker';
import { JsonView } from './JsonEditor';
import { Modal } from './Modal';
import { Notice } from './Notice';
import { decodeAsNew, takeFromProject, type Imported } from './importWorkflow';
import { examplePath } from '../lib/system';

const STATES: Record<ProjectFileState, { label: string; tag: string }> = {
  new: { label: 'New', tag: 'tag-blue' },
  same: { label: 'Same as yours', tag: 'tag-green' },
  fileChanged: { label: 'Changed in the folder', tag: 'tag-amber' },
  hereChanged: { label: 'Changed here', tag: 'tag-violet' },
  bothChanged: { label: 'Changed in both', tag: 'tag-red' },
};

const steps = (count: number): string => `${String(count)} step${count === 1 ? '' : 's'}`;

function confirmNewer(name: string): Promise<boolean> {
  return confirmDialog({
    title: `Use the newer version of '${name}'?`,
    message:
      'The changes you made here since the last import or save to this folder are dropped. To keep them, choose Keep mine as a copy instead.',
    confirmLabel: 'Use newer version',
    danger: true,
  });
}

interface DialogProps {
  onClose: () => void;
  /** Show the workflow that was created, changed or chosen. */
  onOpen: (result: Imported) => Promise<void>;
}

/** The workflow files of a project folder: review one, then import it. */
export function OpenFromProject({
  initialFolder,
  onClose,
  onOpen,
}: DialogProps & { initialFolder: string }): React.JSX.Element {
  const [path, setPath] = useState(initialFolder);
  const [folder, setFolder] = useState<ProjectFolder | null>(null);
  const [review, setReview] = useState<{
    file: ProjectFile;
    content: ProjectFileContent;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const run = (work: () => Promise<void>, lookAgain = false): void => {
    setBusy(true);
    setError(null);
    void work()
      .catch(async (err: unknown) => {
        setError(errorMessage(err));
        if (!lookAgain || folder === null) return;
        // The file or the workflow may have changed just now.
        const now = await getBackend()
          .listProjectFiles(folder.folder)
          .catch(() => null);
        setReview(null);
        setFolder(now);
      })
      .finally(() => {
        setBusy(false);
      });
  };
  const list = (chosen: string): void => {
    run(async () => {
      setFolder(null);
      setFolder(await getBackend().listProjectFiles(chosen));
    });
  };

  const openMine = (file: ProjectFile): void => {
    run(async () => {
      const backend = getBackend();
      const stored = await backend.getWorkflow(file.workflowId ?? '');
      if (stored === null || folder === null)
        throw new Error('This workflow is no longer in Orchevia.');
      // The same workflow, but not yet known to belong to this file. Only the
      // content that was compared for the list belongs to it.
      if (
        file.state === 'same' &&
        file.stamp !== undefined &&
        (await backend.projectFileLink(stored.id)) === null
      )
        await backend.linkProjectFile(stored.id, folder.folder, file.file, file.stamp);
      await onOpen({ stored, intro: `Opened '${stored.name}'.`, notes: [] });
    }, true);
  };

  const create = (link: ProjectLink, content: ProjectFileContent): void => {
    run(async () => {
      const backend = getBackend();
      const { workflow, notes } = await decodeAsNew(content.text);
      const stored = await backend.saveWorkflow(workflow);
      await backend
        .linkProjectFile(stored.id, link.folder, link.file, content.stamp)
        .catch((err: unknown) => {
          notes.push(errorMessage(err));
        });
      const count = steps(workflow.nodes.length);
      await onOpen({ stored, intro: `Imported '${stored.name}' with ${count}.`, notes });
    });
  };

  const take = (
    file: ProjectFile,
    link: ProjectLink,
    content: ProjectFileContent,
    keepMine: boolean,
  ): void => {
    run(async () => {
      if (file.state === 'bothChanged' && !keepMine && !(await confirmNewer(file.name)))
        return;
      await onOpen(await takeFromProject(file.workflowId ?? '', link, content, keepMine));
    }, true);
  };

  if (review !== null && folder !== null) {
    const { file, content } = review;
    const link = { folder: folder.folder, file: file.file };
    return (
      <Modal
        label={`Review ${file.name}`}
        onClose={onClose}
        closeDisabled={busy}
        maxWidth={820}
      >
        <h3 className="modal-title">Review {file.name}</h3>
        <div className="modal-body">
          <p className="field-hint">
            Read it before you use it, like a script from somebody else. Nothing runs
            until you start it.
          </p>
          <div className="transfer-notes">
            <span className="field-label">What it can do</span>
            <ul>
              {file.risks.map((risk) => (
                <li key={risk}>{RISK_LABELS[risk]}</li>
              ))}
            </ul>
          </div>
          <JsonView value={content.text} className="transfer-output" />
        </div>
        <div className="modal-footer">
          {error !== null && (
            <Notice variant="error" inline style={{ marginBottom: 12 }}>
              {error}
            </Notice>
          )}
          {file.state === 'new' ? (
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy}
              onClick={() => {
                create(link, content);
              }}
            >
              {busy ? 'Importing…' : 'Create workflow'}
            </button>
          ) : (
            <>
              <button
                type="button"
                className={file.state === 'bothChanged' ? 'btn' : 'btn btn-primary'}
                disabled={busy}
                onClick={() => {
                  take(file, link, content, false);
                }}
              >
                Use newer version
              </button>
              {file.state === 'bothChanged' && (
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={busy}
                  onClick={() => {
                    take(file, link, content, true);
                  }}
                >
                  Keep mine as a copy
                </button>
              )}
            </>
          )}
          <button
            type="button"
            className="btn btn-ghost"
            disabled={busy}
            onClick={() => {
              setError(null);
              setReview(null);
            }}
          >
            Back
          </button>
        </div>
      </Modal>
    );
  }

  return (
    <Modal
      label="Open from a project folder"
      onClose={onClose}
      closeDisabled={busy}
      onBackdrop={onClose}
      maxWidth={720}
    >
      <h3 className="modal-title">Open from a project folder</h3>
      <div className="modal-body">
        <p className="field-hint">
          A team can keep its workflows in <code>.orchevia/workflows</code> inside a
          project, for example in Git.
        </p>
        <DirPicker
          id="project-folder"
          label="Project folder"
          value={path}
          placeholder={examplePath('project')}
          onChange={(next) => {
            setPath(next.trim());
            setFolder(null);
          }}
          onPicked={list}
        />
        {error !== null && (
          <Notice variant="error" inline>
            {error}
          </Notice>
        )}
        {folder?.files.length === 0 && (
          <p className="field-hint">
            There are no workflow files in this folder yet. Open a workflow and choose
            Save to project folder to add the first one.
          </p>
        )}
        {folder !== null && folder.files.length > 0 && (
          <ul className="project-files" aria-label="Workflow files">
            {folder.files.map((file) => (
              <li key={file.file}>
                <div className="project-file">
                  <strong>{file.name}</strong>
                  <span className="field-hint">
                    {file.problem ??
                      [
                        file.file,
                        steps(file.steps),
                        ...file.risks.map((r) => RISK_LABELS[r]),
                      ].join(' · ')}
                  </span>
                </div>
                {file.problem === undefined ? (
                  <>
                    <span className={`tag ${STATES[file.state].tag}`}>
                      {STATES[file.state].label}
                    </span>
                    {file.state === 'same' || file.state === 'hereChanged' ? (
                      <button
                        type="button"
                        className="btn"
                        disabled={busy}
                        aria-label={`Open ${file.name}`}
                        onClick={() => {
                          openMine(file);
                        }}
                      >
                        Open
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="btn btn-primary"
                        disabled={busy}
                        aria-label={`Review ${file.name}`}
                        onClick={() => {
                          run(async () => {
                            setReview({
                              file,
                              content: await getBackend().readProjectFile(
                                folder.folder,
                                file.file,
                              ),
                            });
                          });
                        }}
                      >
                        Review
                      </button>
                    )}
                  </>
                ) : (
                  <span className="tag tag-red">Cannot open</span>
                )}
              </li>
            ))}
          </ul>
        )}
        {folder?.more === true && (
          <p className="field-hint">Only the first 200 files are shown.</p>
        )}
      </div>
      <div className="modal-footer">
        <button
          type="button"
          className="btn btn-primary"
          disabled={busy || path === ''}
          onClick={() => {
            list(path);
          }}
        >
          Show workflows
        </button>
        <button type="button" className="btn btn-ghost" disabled={busy} onClick={onClose}>
          Cancel
        </button>
      </div>
    </Modal>
  );
}

/** Write the open workflow to a project folder, after showing the file. */
export function SaveToProject({
  workflow,
  onClose,
  onOpen,
  onSaved,
}: DialogProps & {
  workflow: StoredWorkflow;
  onSaved: (path: string) => void;
}): React.JSX.Element {
  const [link, setLink] = useState<ProjectLink | null>(null);
  const [preview, setPreview] = useState<ProjectSave | null>(null);
  /** The file in the folder, when somebody else changed it. */
  const [theirs, setTheirs] = useState<ProjectFileContent | null>(null);
  /** Why this workflow cannot be saved to this file. */
  const [error, setError] = useState<string | null>(null);
  /** Why the last click did nothing. */
  const [failed, setFailed] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    const fallback = {
      folder: workflow.definition.defaults?.repoDir ?? '',
      file: projectFileName(workflow.name),
    };
    void getBackend()
      .projectFileLink(workflow.id)
      .catch(() => null)
      .then((known) => {
        if (alive) setLink((current) => current ?? known ?? fallback);
      });
    return () => {
      alive = false;
    };
  }, [workflow]);

  useEffect(() => {
    if (link === null || link.folder === '' || link.file === '') return;
    let alive = true;
    const timer = setTimeout(() => {
      void (async () => {
        const backend = getBackend();
        try {
          const save = await backend.previewProjectSave(
            workflow.id,
            link.folder,
            link.file,
          );
          if (!alive) return;
          setPreview(save);
          setError(null);
        } catch (err) {
          if (alive) setError(errorMessage(err));
          if (errorMessage(err) !== CHANGED_IN_FOLDER) return;
          const content = await backend
            .readProjectFile(link.folder, link.file)
            .catch(() => null);
          if (alive) setTheirs(content);
        }
      })();
    }, 250);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [workflow, link]);

  const change = (next: Partial<ProjectLink>): void => {
    setPreview(null);
    setTheirs(null);
    setError(null);
    setFailed(null);
    setLink((current) => ({ folder: '', file: '', ...current, ...next }));
  };
  const run = (work: (to: ProjectLink) => Promise<void>): void => {
    if (link === null) return;
    setBusy(true);
    setFailed(null);
    void work(link)
      .catch((err: unknown) => {
        setPreview(null);
        setTheirs(null);
        setError(null);
        setFailed(errorMessage(err));
        // Look again: the file or the workflow may have changed just now.
        setLink({ ...link });
      })
      .finally(() => {
        setBusy(false);
      });
  };
  const take = (keepMine: boolean): void => {
    run(async (to) => {
      if (theirs === null) return;
      if (!keepMine && !(await confirmNewer(workflow.name))) return;
      await onOpen(await takeFromProject(workflow.id, to, theirs, keepMine));
    });
  };

  return (
    <Modal
      label="Save to project folder"
      onClose={onClose}
      closeDisabled={busy}
      maxWidth={820}
    >
      <h3 className="modal-title">Save to project folder</h3>
      <div className="modal-body">
        <p className="field-hint">
          Orchevia writes one file in <code>.orchevia/workflows</code>. Commit it to share
          this workflow with your team.
        </p>
        <DirPicker
          id="project-save-folder"
          label="Project folder"
          value={link?.folder ?? ''}
          placeholder={examplePath('project')}
          onChange={(folder) => {
            change({ folder: folder.trim() });
          }}
        />
        <div className="field">
          <label className="field-label" htmlFor="project-save-file">
            File name
          </label>
          <input
            id="project-save-file"
            className="input"
            value={link?.file ?? ''}
            onChange={(e) => {
              change({ file: e.target.value });
            }}
          />
        </div>
        {failed !== null && failed !== error && (
          <Notice variant="error" inline>
            {failed}
          </Notice>
        )}
        {error !== null && (
          <Notice variant="error" inline>
            {error}
          </Notice>
        )}
        {error === CHANGED_IN_FOLDER && theirs !== null && (
          <>
            <span className="field-label">The version in the project folder</span>
            <JsonView value={theirs.text} className="transfer-output" />
          </>
        )}
        {preview !== null && (
          <>
            {preview.notes.length > 0 && (
              <div className="transfer-notes">
                <span className="field-label">Before you share it</span>
                <ul>
                  {preview.notes.map((note) => (
                    <li key={note}>{note}</li>
                  ))}
                </ul>
              </div>
            )}
            <JsonView value={preview.text} className="transfer-output" />
          </>
        )}
      </div>
      <div className="modal-footer">
        {error === CHANGED_IN_FOLDER ? (
          <>
            <button
              type="button"
              className="btn"
              disabled={busy || theirs === null}
              onClick={() => {
                take(false);
              }}
            >
              Use newer version
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy || theirs === null}
              onClick={() => {
                take(true);
              }}
            >
              Keep mine as a copy
            </button>
          </>
        ) : (
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy || preview === null}
            onClick={() => {
              run(async (to) => {
                if (preview === null) return;
                await getBackend().saveProjectFile(
                  workflow.id,
                  to.folder,
                  to.file,
                  preview.stamp,
                );
                onSaved(`${to.folder}/.orchevia/workflows/${to.file}`);
              });
            }}
          >
            {busy ? 'Saving…' : 'Save file'}
          </button>
        )}
        <button type="button" className="btn btn-ghost" disabled={busy} onClick={onClose}>
          Cancel
        </button>
      </div>
    </Modal>
  );
}
