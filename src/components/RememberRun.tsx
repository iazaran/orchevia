import { isPractice } from '../lib/run-controls';
import { useEffect, useState } from 'react';
import { getBackend } from '../lib/backend';
import { errorMessage } from '../lib/errors';
import { cleanMemoryName, type Memory } from '../lib/run-memory';
import type { StoredRun } from '../lib/workflow';
import { useAppStore } from '../store';
import type { MenuItem } from './Menu';
import { Modal } from './Modal';

/**
 * "Add to memory" for a finished run: its notes go into a memory (created if
 * the name is new), so a later run that continues it knows what this one did.
 */
export function useRememberRun({
  run,
  onMessage,
}: {
  run: StoredRun;
  onMessage: (text: string, variant?: 'info' | 'error') => void;
}): { item: MenuItem | null; dialog: React.JSX.Element | null } {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [memories, setMemories] = useState<Memory[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!open) return;
    let alive = true;
    getBackend()
      .listMemories()
      .then((list) => {
        if (alive) setMemories(list);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [open]);
  if ((run.status !== 'succeeded' && run.status !== 'failed') || isPractice(run))
    return { item: null, dialog: null };
  const close = (): void => {
    setOpen(false);
    setError(null);
  };
  const remember = (): void => {
    let clean: string;
    try {
      clean = cleanMemoryName(name);
    } catch (err) {
      setError(errorMessage(err));
      return;
    }
    setBusy(true);
    setError(null);
    void getBackend()
      .rememberRun(run.id, clean)
      .then((result) => {
        close();
        onMessage(
          result.entry === null
            ? `This run is already in '${result.memory.name}'.`
            : `Added this run to '${result.memory.name}'. Runs that continue it will know what it did.`,
        );
      })
      .catch((err: unknown) => {
        setError(errorMessage(err));
      })
      .finally(() => {
        setBusy(false);
      });
  };
  return {
    item: {
      id: 'memory',
      label: 'Add to memory',
      icon: 'memory',
      title: 'Later runs that continue this memory know what this run did',
      onSelect: () => {
        setName(run.execution?.memory?.name ?? '');
        setOpen(true);
      },
    },
    dialog: open ? (
      <Modal
        label="Add this run to a memory"
        onClose={close}
        closeDisabled={busy}
        onBackdrop={() => {
          if (!busy) close();
        }}
        maxWidth={520}
      >
        <h2 className="modal-title">Add this run to a memory</h2>
        <div className="modal-body">
          <p className="field-hint">
            Its inputs, what each step reported, the files agents changed and the links
            they opened become notes in the memory. A later run that continues the memory
            hands them to its AI steps.
          </p>
          <div className="field">
            <label className="field-label" htmlFor="remember-run-memory">
              Memory
            </label>
            <input
              id="remember-run-memory"
              className="input"
              list="remember-run-memories"
              value={name}
              placeholder="e.g. Epic PAY-120"
              autoFocus
              disabled={busy}
              onChange={(e) => {
                setName(e.target.value);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') remember();
              }}
            />
            <datalist id="remember-run-memories">
              {memories.map((m) => (
                <option key={m.id} value={m.name} />
              ))}
            </datalist>
            <span className="field-hint">
              Pick one, or type a new name to start a memory.
            </span>
          </div>
        </div>
        <div className="modal-footer">
          {error !== null && <p className="form-error">{error}</p>}
          <button className="btn btn-ghost" disabled={busy} onClick={close}>
            Cancel
          </button>
          <button
            className="btn btn-primary"
            disabled={busy || name.trim() === ''}
            onClick={remember}
          >
            Add to memory
          </button>
        </div>
      </Modal>
    ) : null,
  };
}

/** The memory a run continued, as a chip that opens it. */
export function RunMemoryChip({ run }: { run: StoredRun }): React.JSX.Element | null {
  const setView = useAppStore((s) => s.setView);
  const setPendingMemoryId = useAppStore((s) => s.setPendingMemoryId);
  const memory = run.execution?.memory;
  if (memory === undefined) return null;
  return (
    <button
      type="button"
      className="tag tag-blue run-memory-chip"
      title="This run continued a memory. Open it."
      onClick={() => {
        setPendingMemoryId(memory.id);
        setView('runMemory');
      }}
    >
      Memory: {memory.name}
    </button>
  );
}
