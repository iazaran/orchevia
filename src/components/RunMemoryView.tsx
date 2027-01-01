import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { isElsewhere } from '../lib/ai-services';
import { locale } from '../lib/language';
import { getBackend, pairedBrowser } from '../lib/backend';
import { errorMessage } from '../lib/errors';
import {
  MEMORY_DEFAULT_BUDGET_CHARS,
  MEMORY_MAX_BUDGET_CHARS,
  MEMORY_MIN_BUDGET_CHARS,
  memoryEntryHeadline,
  memoryProblem,
  type Memory,
  type MemoryDetail,
  type MemoryEntry,
} from '../lib/run-memory';
import { formatRelative, formatTime } from '../lib/time';
import { WorkspaceLoader } from './WorkspaceLoader';
import { SettingsHeader } from './SettingsView';
import { useAppStore } from '../store';
import { confirmDialog } from './ConfirmDialog';
import { CloseButton } from './CloseButton';
import { Modal } from './Modal';
import { Notice, useNoticeMessage } from './Notice';

/** A memory's editable settings, compared with what is saved. */
interface Draft {
  memoryId: string;
  name: string;
  summary: string;
  budget: string;
  summarizer: string;
  /** The summary this draft started from, sent with a save. */
  base: string;
}

function draftOf(memory: Memory): Draft {
  return {
    memoryId: memory.id,
    name: memory.name,
    summary: memory.summary,
    budget: String(memory.budgetChars),
    summarizer: memory.summarizerProfileId ?? '',
    base: memory.summary,
  };
}

/** Whether a draft holds edits not yet saved over `memory`. */
function draftChanged(draft: Draft, memory: Memory): boolean {
  return (
    draft.name.trim() !== memory.name ||
    draft.summary.trim() !== draft.base.trim() ||
    draft.budget.trim() !== String(memory.budgetChars) ||
    draft.summarizer !== (memory.summarizerProfileId ?? '')
  );
}

/**
 * Unsaved edits per memory, kept while the app runs: leaving the page and
 * coming back finds them where they were.
 */
const unsavedDrafts = new Map<string, Draft>();

/** How long a paired browser waits before it reads the memories again by itself. */
const PAIRED_PAUSE = 300_000;

function newMemoryId(): string {
  return `mem-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * Run memory (v0.5.0): named notebooks of what earlier runs did. Runs that
 * continue one hand it to their AI steps and add their own notes when they
 * end; older notes fold into an editable summary.
 */
export function RunMemoryView(): React.JSX.Element {
  const all = useAppStore((s) => s.profiles);
  // An agent of another system only does steps.
  const profiles = useMemo(
    () => all.filter((one) => !isElsewhere(one.connection)),
    [all],
  );
  const openRunInRuns = useAppStore((s) => s.openRunInRuns);
  const [memories, setMemories] = useState<Memory[] | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selectedRef = useRef<string | null>(null);
  useEffect(() => {
    selectedRef.current = selectedId;
  }, [selectedId]);
  const [detail, setDetail] = useState<MemoryDetail | null>(null);
  const [loadedId, setLoadedId] = useState<string | null>(null);
  // What the draft was compared with last, for reloads that keep edits.
  const detailRef = useRef<MemoryDetail | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  // Read by async loads, which outlive the render that started them.
  const draftRef = useRef<Draft | null>(null);
  useEffect(() => {
    draftRef.current = draft;
    if (draft === null) return;
    const loaded = detailRef.current?.memory;
    if (loaded?.id === draft.memoryId && draftChanged(draft, loaded))
      unsavedDrafts.set(draft.memoryId, draft);
    else unsavedDrafts.delete(draft.memoryId);
  }, [draft]);
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState('');
  const [busy, setBusy] = useState(false);
  // The memory a summary is being written for (one at a time on this page).
  const [summarizingId, setSummarizingId] = useState<string | null>(null);
  const [message, setMessage, messageVariant, messageEvent] = useNoticeMessage();

  const loadList = useCallback(async (): Promise<Memory[]> => {
    const list = await getBackend().listMemories();
    setMemories(list);
    return list;
  }, []);
  /**
   * Read a memory again. Edits in progress on it are kept (a refresh, a
   * deleted note or a summary never throws them away); `fresh` starts over.
   */
  const loadDetail = useCallback(
    async (id: string, fresh = false): Promise<void> => {
      const next = await getBackend().getMemory(id);
      // A memory you moved away from meanwhile never takes over the page.
      if (selectedRef.current !== id) return;
      const previous = detailRef.current;
      detailRef.current = next;
      setDetail(next);
      if (next === null) {
        setDraft(null);
        return;
      }
      const kept =
        !fresh &&
        draftRef.current !== null &&
        draftRef.current.memoryId === id &&
        previous?.memory.id === id &&
        draftChanged(draftRef.current, previous.memory);
      if (!kept) {
        setDraft(draftOf(next.memory));
        return;
      }
      const current = draftRef.current;
      if (current === null || next.memory.summary.trim() === current.base.trim()) return;
      // A summarizer rewrote the summary under these edits: take the new
      // summary when it was not edited here, else keep the edit and say that
      // Save replaces the new summary.
      if (current.summary.trim() === current.base.trim()) {
        setDraft({ ...current, summary: next.memory.summary, base: next.memory.summary });
      } else {
        setDraft({ ...current, base: next.memory.summary });
        setMessage(
          'An AI changed the summary while you were writing. Save keeps your text. Discard changes shows the new one.',
          'warn',
        );
      }
    },
    [setMessage],
  );

  useEffect(() => {
    let alive = true;
    getBackend()
      .listMemories()
      .then((list) => {
        if (!alive) return;
        setMemories(list);
        // Runs and other pages ask for a memory by setting it before opening.
        const wanted = useAppStore.getState().pendingMemoryId;
        if (wanted !== null) {
          useAppStore.getState().setPendingMemoryId(null);
          // A run's memory chip never opens a different memory.
          if (!list.some((m) => m.id === wanted)) {
            setMessage('That memory was deleted.', 'warn');
            return;
          }
          setSelectedId(wanted);
          return;
        }
        const first = list[0];
        if (first !== undefined) setSelectedId(first.id);
      })
      .catch((err: unknown) => {
        if (alive) {
          setMemories([]);
          setMessage(errorMessage(err), 'error');
        }
      });
    return () => {
      alive = false;
    };
  }, [setMessage]);

  useEffect(() => {
    if (selectedId === null) return;
    let alive = true;
    getBackend()
      .getMemory(selectedId)
      .then((next) => {
        if (!alive) return;
        detailRef.current = next;
        setDetail(next);
        // Edits left unsaved on this memory come back, on the summary they
        // started from (Save sorts out a summary changed meanwhile).
        const unsaved = next === null ? undefined : unsavedDrafts.get(next.memory.id);
        setDraft(next === null ? null : (unsaved ?? draftOf(next.memory)));
      })
      .catch((err: unknown) => {
        if (alive) setMessage(errorMessage(err), 'error');
      })
      .finally(() => {
        if (alive) setLoadedId(selectedId);
      });
    return () => {
      alive = false;
    };
  }, [selectedId, setMessage]);

  const refresh = (): void => {
    void loadList()
      .then(async () => {
        if (selectedId !== null) await loadDetail(selectedId);
      })
      .catch((err: unknown) => {
        setMessage(errorMessage(err), 'error');
      });
  };

  // A detail from an earlier selection is never shown for another one.
  const shown = detail !== null && detail.memory.id === selectedId ? detail : null;
  const memory = shown?.memory;
  const dirty =
    memory !== undefined &&
    draft !== null &&
    draft.memoryId === memory.id &&
    draftChanged(draft, memory);
  useEffect(() => {
    if (dirty || busy) return;
    let last = Date.now();
    const onChange = (): void => {
      // These questions count toward the allowance of a paired browser.
      if (pairedBrowser() !== null && Date.now() - last < PAIRED_PAUSE) return;
      last = Date.now();
      void loadList()
        .then(async () => {
          if (selectedId !== null) await loadDetail(selectedId);
        })
        .catch((err: unknown) => setMessage(errorMessage(err), 'error'));
    };
    window.addEventListener('orchevia-refresh-view', onChange);
    return () => window.removeEventListener('orchevia-refresh-view', onChange);
  }, [busy, dirty, loadList, loadDetail, selectedId, setMessage]);

  const pending: Memory | null =
    memory === undefined || draft === null
      ? null
      : {
          ...memory,
          name: draft.name,
          summary: draft.summary,
          summaryBase: draft.base,
          budgetChars: Number(draft.budget),
          ...(draft.summarizer === '' ? {} : { summarizerProfileId: draft.summarizer }),
        };
  if (pending !== null && draft?.summarizer === '') delete pending.summarizerProfileId;
  const problem = pending === null || !dirty ? null : memoryProblem(pending);

  const confirmLeave = async (): Promise<boolean> =>
    !dirty ||
    confirmDialog({
      title: 'Discard unsaved changes?',
      message: 'Your edits to this memory are not saved.',
      confirmLabel: 'Discard',
      danger: true,
    });

  const select = (id: string): void => {
    if (id === selectedId) return;
    void confirmLeave().then((ok) => {
      if (ok) setSelectedId(id);
    });
  };

  const save = (): void => {
    if (pending === null || problem !== null) return;
    setBusy(true);
    void getBackend()
      .saveMemory(pending)
      .then(async (saved) => {
        await loadList();
        await loadDetail(saved.id, true);
        setMessage(`Saved '${saved.name}'.`);
      })
      .catch((err: unknown) => {
        setMessage(errorMessage(err), 'error');
      })
      .finally(() => {
        setBusy(false);
      });
  };

  const create = (): void => {
    const candidate: Memory = {
      id: newMemoryId(),
      name: newName,
      summary: '',
      budgetChars: MEMORY_DEFAULT_BUDGET_CHARS,
      entryCount: 0,
      createdAt: '',
      updatedAt: '',
    };
    const issue = memoryProblem(candidate);
    if (issue !== null) {
      setMessage(issue, 'error');
      return;
    }
    setBusy(true);
    void getBackend()
      .saveMemory(candidate)
      .then(async (saved) => {
        await loadList();
        setSelectedId(saved.id);
        setCreating(false);
        setNewName('');
        setMessage(
          `Created '${saved.name}'. Pick it in the start form, or set it as a workflow’s memory.`,
        );
      })
      .catch((err: unknown) => {
        setMessage(errorMessage(err), 'error');
      })
      .finally(() => {
        setBusy(false);
      });
  };

  const remove = (): void => {
    if (memory === undefined) return;
    void confirmDialog({
      title: `Delete the memory '${memory.name}'?`,
      message: `Its summary and ${String(memory.entryCount)} run note${memory.entryCount === 1 ? '' : 's'} are deleted. Runs and workflows stay. A workflow that names this memory starts a new, empty one on its next run.`,
      confirmLabel: 'Delete memory',
      danger: true,
    }).then(async (ok) => {
      if (!ok) return;
      try {
        await getBackend().deleteMemory(memory.id);
        const list = await loadList();
        setSelectedId(list[0]?.id ?? null);
        setMessage(`Deleted '${memory.name}'.`);
      } catch (err) {
        setMessage(errorMessage(err), 'error');
      }
    });
  };

  const removeEntry = (entry: MemoryEntry): void => {
    void confirmDialog({
      title: 'Delete this run’s notes?',
      message: `The notes from ${entry.workflowName} (${formatTime(entry.createdAt)}) leave this memory. The run itself stays in Runs.`,
      confirmLabel: 'Delete notes',
      danger: true,
    }).then(async (ok) => {
      if (!ok) return;
      try {
        await getBackend().deleteMemoryEntry(entry.memoryId, entry.id);
        await loadList();
        await loadDetail(entry.memoryId);
      } catch (err) {
        setMessage(errorMessage(err), 'error');
      }
    });
  };

  const summarize = (): void => {
    if (memory === undefined || summarizingId !== null) return;
    const id = memory.id;
    const name = memory.name;
    setSummarizingId(id);
    const profileId = draft?.summarizer !== '' ? draft?.summarizer : undefined;
    void getBackend()
      .summarizeMemory(id, profileId)
      .then(async () => {
        await loadList();
        await loadDetail(id, true);
        setMessage(
          selectedRef.current === id
            ? 'The older runs are now in the summary. Read it below.'
            : `The older runs of '${name}' are now in its summary.`,
        );
      })
      .catch((err: unknown) => {
        setMessage(errorMessage(err), 'error');
      })
      .finally(() => {
        setSummarizingId(null);
      });
  };
  const summarizing = summarizingId !== null && summarizingId === memory?.id;

  const openRun = (runId: string): void => {
    void openRunInRuns(runId)
      .then((opened) => {
        if (!opened) setMessage('That run is no longer in Runs.', 'warn');
      })
      .catch((err: unknown) => {
        setMessage(errorMessage(err), 'error');
      });
  };

  const entries = [...(shown?.entries ?? [])].reverse();
  const open = (shown?.entries ?? []).filter((e) => !e.folded).length;
  const previewLength = Array.from(shown?.preview ?? '').length;

  return (
    <>
      <SettingsHeader
        current="runMemory"
        actions={
          <>
            <button
              className="btn btn-primary"
              data-help="memory-new"
              onClick={() => {
                void confirmLeave().then((ok) => {
                  if (ok) setCreating(true);
                });
              }}
            >
              + New memory
            </button>
            <button className="btn" onClick={refresh}>
              Refresh
            </button>
          </>
        }
      />
      <div className="view memory-view">
        {message !== null && (
          <Notice
            variant={messageVariant}
            eventId={messageEvent}
            onDismiss={() => {
              setMessage(null);
            }}
          >
            {message}
          </Notice>
        )}
        <section className="playbook-intro" aria-labelledby="memory-intro-title">
          <div>
            <h2 id="memory-intro-title">Continue work across runs</h2>
            <p>
              With a memory, a run knows what the runs before it did. A weekly digest
              leaves out what it told you last week, and a big project goes on where it
              stopped. You can read, change or delete all of it. It is saved on this
              computer. The AI of a step gets it with its task, and so does the AI that
              shortens it, if you chose one.
            </p>
          </div>
          <ol className="playbook-steps">
            <li>
              <strong>Pick a memory when a run starts</strong>
              <span>Or choose one in the settings of a workflow, for all its runs.</span>
            </li>
            <li>
              <strong>AI steps read it</strong>
              <span>
                The newest runs in full, older ones shortened, up to the length you allow.
              </span>
            </li>
            <li>
              <strong>Older runs become a summary</strong>
              <span>By an AI that you choose, or when you press the button.</span>
            </li>
          </ol>
        </section>

        {memories === null ? (
          <WorkspaceLoader>Loading memories…</WorkspaceLoader>
        ) : memories.length === 0 ? (
          <div className="empty-state">
            <h2>No memories yet</h2>
            <p>
              Type a name in a run’s start form, give a workflow a memory, or create one
              here.
            </p>
            <button
              className="btn btn-primary"
              onClick={() => {
                setCreating(true);
              }}
            >
              + New memory
            </button>
          </div>
        ) : (
          <div className="memory-layout">
            <nav className="memory-list" aria-label="Memories">
              {memories.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  className={`memory-list-item${m.id === selectedId ? ' selected' : ''}`}
                  aria-current={m.id === selectedId ? 'true' : undefined}
                  onClick={() => {
                    select(m.id);
                  }}
                >
                  <span className="memory-list-name">{m.name}</span>
                  <span className="memory-list-meta">
                    {m.entryCount} run{m.entryCount === 1 ? '' : 's'}
                    {m.lastEntryAt !== undefined && (
                      <span title={formatTime(m.lastEntryAt)}>
                        {' '}
                        · {formatRelative(m.lastEntryAt)}
                      </span>
                    )}
                  </span>
                  {m.summarizerProfileId !== undefined && (
                    <span className="tag tag-blue">Summed up by an AI</span>
                  )}
                </button>
              ))}
            </nav>

            {selectedId !== null && !memory && loadedId !== selectedId ? (
              <WorkspaceLoader>Loading memory…</WorkspaceLoader>
            ) : memory === undefined || draft === null ? (
              <div className="run-details-empty">
                <h2>Pick a memory</h2>
                <p>See what its runs did and what the next run will read.</p>
              </div>
            ) : (
              <div className="memory-detail">
                <section className="card" aria-labelledby="memory-settings-title">
                  <header className="card-head">
                    <h2 id="memory-settings-title">{memory.name}</h2>
                    <button
                      className="btn btn-ghost danger-hover"
                      disabled={busy}
                      onClick={remove}
                    >
                      Delete memory
                    </button>
                  </header>
                  <div className="memory-settings">
                    <div className="field">
                      <label className="field-label" htmlFor="memory-name">
                        Name
                      </label>
                      <input
                        id="memory-name"
                        disabled={summarizing || busy}
                        className="input"
                        value={draft.name}
                        onChange={(e) => {
                          setDraft({ ...draft, name: e.target.value });
                        }}
                      />
                      <span className="field-hint">
                        Workflows and start forms find it by this name.
                      </span>
                    </div>
                    <div className="field">
                      <label className="field-label" htmlFor="memory-budget">
                        Characters a run reads
                      </label>
                      <input
                        id="memory-budget"
                        disabled={summarizing || busy}
                        className="input"
                        type="number"
                        min={MEMORY_MIN_BUDGET_CHARS}
                        max={MEMORY_MAX_BUDGET_CHARS}
                        step={500}
                        value={draft.budget}
                        onChange={(e) => {
                          setDraft({ ...draft, budget: e.target.value });
                        }}
                      />
                      <span className="field-hint">
                        {String(MEMORY_MIN_BUDGET_CHARS)}–
                        {String(MEMORY_MAX_BUDGET_CHARS)}; about four characters a token.
                        Each AI step reads up to this much.
                      </span>
                    </div>
                    <div className="field">
                      <label className="field-label" htmlFor="memory-summarizer">
                        Summarize older runs with
                      </label>
                      <select
                        id="memory-summarizer"
                        disabled={summarizing || busy}
                        className="input"
                        value={draft.summarizer}
                        onChange={(e) => {
                          setDraft({ ...draft, summarizer: e.target.value });
                        }}
                      >
                        <option value="">Nobody: shorten older runs to one line</option>
                        {draft.summarizer !== '' &&
                          !profiles.some((p) => p.id === draft.summarizer) && (
                            <option value={draft.summarizer}>
                              An AI that was deleted (choose another)
                            </option>
                          )}
                        {profiles.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name}
                          </option>
                        ))}
                      </select>
                      <span className="field-hint">
                        When the memory gets too long, this AI sums up the older runs.
                        That is one small task on your plan.
                      </span>
                    </div>
                  </div>
                  <div className="field">
                    <label className="field-label" htmlFor="memory-summary">
                      Summary
                    </label>
                    <textarea
                      id="memory-summary"
                      disabled={summarizing || busy}
                      className="textarea"
                      rows={6}
                      value={draft.summary}
                      placeholder="The goal, decisions so far, what is open. Runs read this first."
                      onChange={(e) => {
                        setDraft({ ...draft, summary: e.target.value });
                      }}
                    />
                    <span className="field-hint">
                      Yours to edit; runs read it first. A summarizer rewrites it to fold
                      older runs in and keeps it within half the budget, so it may shorten
                      what you wrote.
                    </span>
                  </div>
                  {memory.lastCompactionError !== undefined && (
                    <Notice inline variant="warn">
                      The last automatic summary failed: {memory.lastCompactionError}.
                      Runs still read the memory, with older runs shortened.
                    </Notice>
                  )}
                  {problem !== null && <p className="form-error">{problem}</p>}
                  <div className="section-actions">
                    <button
                      className="btn btn-primary"
                      disabled={!dirty || problem !== null || busy}
                      onClick={save}
                    >
                      Save
                    </button>
                    {dirty && (
                      <button
                        className="btn btn-ghost"
                        disabled={busy}
                        onClick={() => {
                          setDraft(draftOf(memory));
                        }}
                      >
                        Discard changes
                      </button>
                    )}
                    <button
                      className="btn"
                      disabled={
                        summarizingId !== null ||
                        dirty ||
                        draft.summarizer === '' ||
                        open <= 2
                      }
                      title={
                        draft.summarizer === ''
                          ? 'Choose a profile to summarize with first.'
                          : open <= 2
                            ? 'The newest two runs always stay as they are.'
                            : dirty
                              ? 'Save your changes first.'
                              : undefined
                      }
                      onClick={summarize}
                    >
                      {summarizing ? 'Summarizing…' : 'Fold older runs in now'}
                    </button>
                  </div>
                </section>

                <details className="card memory-preview">
                  <summary>
                    What the next run reads{' '}
                    <span className="field-hint">
                      {previewLength.toLocaleString(locale())} of{' '}
                      {memory.budgetChars.toLocaleString(locale())} characters
                    </span>
                  </summary>
                  <meter
                    className="memory-meter"
                    min={0}
                    max={memory.budgetChars}
                    value={previewLength}
                    aria-label="Memory size against its budget"
                  />
                  <pre className="log-block memory-preview-text">{shown?.preview}</pre>
                </details>

                <section aria-labelledby="memory-runs-title">
                  <h2 id="memory-runs-title" className="section-title">
                    Runs ({entries.length})
                  </h2>
                  {entries.length === 0 ? (
                    <div className="empty-inline">
                      No runs yet. A run that continues this memory adds its notes when it
                      ends; Runs can also add a finished run.
                    </div>
                  ) : (
                    <ol className="memory-entries">
                      {entries.map((entry) => (
                        <li
                          key={entry.id}
                          className={`tool-card memory-entry${entry.folded ? ' is-folded' : ''}`}
                        >
                          <div className="memory-entry-head">
                            <strong>{entry.workflowName}</strong>
                            <span
                              className={`status-pill status-${entry.status === 'succeeded' ? 'succeeded' : 'failed'}`}
                            >
                              {entry.status}
                            </span>
                            {entry.folded && (
                              <span
                                className="tag"
                                title="Part of the summary: runs read the summary instead."
                              >
                                In the summary
                              </span>
                            )}
                            <span
                              className="field-hint memory-entry-time"
                              title={formatTime(entry.createdAt)}
                            >
                              {formatRelative(entry.createdAt)}
                            </span>
                          </div>
                          <CloseButton
                            variant="card"
                            label="Delete this run’s notes"
                            title="Delete this run’s notes"
                            onClose={() => {
                              removeEntry(entry);
                            }}
                          />
                          <details>
                            <summary dir="auto">
                              {memoryEntryHeadline(entry.text)}
                            </summary>
                            <pre className="log-block memory-entry-text">
                              {entry.text}
                            </pre>
                          </details>
                          {entry.runId !== undefined && (
                            <button
                              className="btn btn-ghost btn-inline"
                              onClick={() => {
                                if (entry.runId !== undefined) openRun(entry.runId);
                              }}
                            >
                              Open the run <span aria-hidden="true">→</span>
                            </button>
                          )}
                        </li>
                      ))}
                    </ol>
                  )}
                </section>
              </div>
            )}
          </div>
        )}

        {creating && (
          <Modal
            label="New memory"
            onClose={() => {
              setCreating(false);
            }}
            onBackdrop={() => {
              setCreating(false);
            }}
            maxWidth={520}
          >
            <h2 className="modal-title">New memory</h2>
            <div className="modal-body">
              <div className="field">
                <label className="field-label" htmlFor="new-memory-name">
                  Name
                </label>
                <input
                  id="new-memory-name"
                  className="input"
                  value={newName}
                  placeholder="e.g. Epic PAY-120"
                  autoFocus
                  onChange={(e) => {
                    setNewName(e.target.value);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') create();
                  }}
                />
                <span className="field-hint">
                  A run that names it in its start form continues it. A workflow can name
                  it in its settings, with {'{{input.…}}'} for one memory per ticket.
                </span>
              </div>
            </div>
            <div className="modal-footer">
              <button
                className="btn btn-ghost"
                onClick={() => {
                  setCreating(false);
                }}
              >
                Cancel
              </button>
              <button
                className="btn btn-primary"
                disabled={busy || newName.trim() === ''}
                onClick={create}
              >
                Create memory
              </button>
            </div>
          </Modal>
        )}
      </div>
    </>
  );
}
