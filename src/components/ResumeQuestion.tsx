import { useState } from 'react';
import { getBackend } from '../lib/backend';
import { errorMessage } from '../lib/errors';
import {
  clock,
  olderComputer,
  pauseLine,
  type Missed,
  type PlaceKind,
} from '../lib/lookout';
import type { Watcher } from '../lib/scheduler';
import { sameContent } from '../lib/workflow';
import { Modal } from './Modal';
import { SeenList } from './SeenList';

/** An automation that watches a folder or a site, and is paused. */
export interface PausedWatcher {
  id: string;
  name: string;
  kind: PlaceKind;
  /** It puts what is new into the Inbox and does nothing else with it. */
  onlyTells: boolean;
  original?: Watcher;
}

type Choice = 'tell' | 'now';

/**
 * Resume a watcher. What came in the pause is shown first, and the person
 * decides about it. Without anything to decide it resumes at once.
 */
export function useResume({
  onResumed,
  onChanged,
  onError,
}: {
  /** `told`: how many things from the pause are on their way. */
  onResumed: (watcher: PausedWatcher, told: number) => void;
  onChanged?: (current: Watcher | null) => void;
  onError: (message: string) => void;
}): {
  /** The watcher that is being asked about or resumed. */
  resuming: string | null;
  resume: (watcher: PausedWatcher) => void;
  question: React.JSX.Element | null;
} {
  const [resuming, setResuming] = useState<string | null>(null);
  const [asked, setAsked] = useState<{
    watcher: PausedWatcher;
    missed: Missed;
    original: Watcher;
  } | null>(null);

  const current = async (
    watcher: PausedWatcher,
    expected?: Watcher,
  ): Promise<Watcher | null> => {
    const found = (await getBackend().listWatchers()).find(
      (one) => one.id === watcher.id,
    );
    if (!found || found.enabled) {
      setAsked(null);
      if (onChanged) {
        onChanged(found ?? null);
        return null;
      }
      if (!found) throw new Error('This automation was deleted.');
      throw new Error('This automation was changed meanwhile. Try again.');
    }
    if (expected !== undefined && !sameContent(found, expected)) {
      setAsked(null);
      throw new Error('This automation was changed meanwhile. Try again.');
    }
    return found;
  };
  const finish = async (
    watcher: PausedWatcher,
    original: Watcher,
    tell: boolean,
    told: number,
  ): Promise<void> => {
    // Older computers cannot check the snapshot inside resume_watcher.
    if (!(await current(watcher, original))) return;
    await getBackend().resumeWatcher(watcher.id, tell, original);
    setAsked(null);
    onResumed(watcher, told);
  };
  const work = (id: string, job: () => Promise<void>): void => {
    if (resuming !== null) return;
    setResuming(id);
    job()
      .catch((err: unknown) => {
        onError(errorMessage(err));
      })
      .finally(() => {
        setResuming(null);
      });
  };

  return {
    resuming: resuming ?? asked?.watcher.id ?? null,
    resume: (watcher) => {
      work(watcher.id, async () => {
        const original = await current(watcher, watcher.original);
        if (!original) return;
        const missed = await getBackend()
          .missedByWatcher(watcher.id)
          .catch((err: unknown) => {
            if (olderComputer(errorMessage(err))) return null;
            throw err;
          });
        if (missed === null) {
          // It starts from now, as that version always did.
          const old = await current(watcher, original);
          if (!old) return;
          await getBackend().saveWatcher({ ...old, enabled: true }, old);
          onResumed(watcher, 0);
        } else if (missed.count === 0 && missed.problem === null)
          await finish(watcher, original, true, 0);
        else setAsked({ watcher, missed, original });
      });
    },
    question: asked && (
      <Question
        {...asked}
        busy={resuming !== null}
        onClose={() => {
          setAsked(null);
        }}
        onChoice={(choice) => {
          const { watcher, missed } = asked;
          work(watcher.id, () =>
            finish(
              watcher,
              asked.original,
              choice === 'tell',
              choice === 'tell' ? missed.count : 0,
            ),
          );
        }}
      />
    ),
  };
}

function Question({
  watcher,
  missed,
  busy,
  onChoice,
  onClose,
}: {
  watcher: PausedWatcher;
  missed: Missed;
  busy: boolean;
  onChoice: (choice: Choice) => void;
  onClose: () => void;
}): React.JSX.Element {
  const { kind, onlyTells } = watcher;
  const title =
    missed.problem === null
      ? pauseLine(kind, missed.count)
      : 'Orchevia cannot see now what came in the pause.';
  const many = missed.count !== 1;
  return (
    <Modal
      label={title}
      maxWidth={520}
      className="lookout-window"
      onClose={onClose}
      closeDisabled={busy}
    >
      <h2 className="modal-title">{title}</h2>
      <div className="modal-body lookout">
        <p className="lookout-place" dir="auto">
          {watcher.name}
        </p>
        {missed.problem !== null && <p dir="auto">{missed.problem}</p>}
        {missed.count > 0 && (
          <SeenList label="Came in the pause" items={missed.items} total={missed.count} />
        )}
        <p className="field-hint">
          {missed.problem !== null
            ? 'You can resume now. Choose whether it tells you what came in the pause as soon as it can look again.'
            : onlyTells
              ? many
                ? 'Orchevia can put them into your Inbox now, or leave them out and tell you only what comes from now on.'
                : 'Orchevia can put it into your Inbox now, or leave it out and tell you only what comes from now on.'
              : many
                ? 'The workflow can work with them now, or leave them out and work only with what comes from now on.'
                : 'The workflow can work with it now, or leave it out and work only with what comes from now on.'}
          {missed.since !== null && (
            <> The last look before the pause was at {clock(missed.since)}.</>
          )}
        </p>
      </div>
      <div className="modal-footer">
        <button type="button" className="btn" disabled={busy} onClick={onClose}>
          Keep it paused
        </button>
        <button
          type="button"
          className="btn"
          disabled={busy}
          onClick={() => {
            onChoice('now');
          }}
        >
          Start from now
        </button>
        <button
          type="button"
          className="btn btn-primary"
          disabled={busy}
          onClick={() => {
            onChoice('tell');
          }}
        >
          {onlyTells
            ? many
              ? 'Tell me about them'
              : 'Tell me about it'
            : many
              ? 'Work with them'
              : 'Work with it'}
        </button>
      </div>
    </Modal>
  );
}
