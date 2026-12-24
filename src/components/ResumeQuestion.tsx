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
import { Modal } from './Modal';
import { SeenList } from './SeenList';

/** An automation that watches a folder or a site, and is paused. */
export interface PausedWatcher {
  id: string;
  name: string;
  kind: PlaceKind;
  /** It puts what is new into the Inbox and does nothing else with it. */
  onlyTells: boolean;
}

type Choice = 'tell' | 'now';

/**
 * Resume a watcher. What came in the pause is shown first, and the person
 * decides about it. Without anything to decide it resumes at once.
 */
export function useResume({
  onResumed,
  onError,
}: {
  /** `told`: how many things from the pause are on their way. */
  onResumed: (watcher: PausedWatcher, told: number) => void;
  onError: (message: string) => void;
}): {
  /** The watcher that is being asked about or resumed. */
  resuming: string | null;
  resume: (watcher: PausedWatcher) => void;
  question: React.JSX.Element | null;
} {
  const [resuming, setResuming] = useState<string | null>(null);
  const [asked, setAsked] = useState<{ watcher: PausedWatcher; missed: Missed } | null>(
    null,
  );

  const finish = (watcher: PausedWatcher, tell: boolean, told: number): Promise<void> =>
    getBackend()
      .resumeWatcher(watcher.id, tell)
      .then(() => {
        setAsked(null);
        onResumed(watcher, told);
      });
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
        const missed = await getBackend()
          .missedByWatcher(watcher.id)
          .catch((err: unknown) => {
            if (olderComputer(errorMessage(err))) return null;
            throw err;
          });
        if (missed === null) {
          // It starts from now, as that version always did.
          const all = await getBackend().listWatchers();
          const old = all.find((one) => one.id === watcher.id);
          if (old !== undefined)
            await getBackend().saveWatcher({ ...old, enabled: true });
          onResumed(watcher, 0);
        } else if (missed.count === 0 && missed.problem === null)
          await finish(watcher, true, 0);
        else setAsked({ watcher, missed });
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
            finish(watcher, choice === 'tell', choice === 'tell' ? missed.count : 0),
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
