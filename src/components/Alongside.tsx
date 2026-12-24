// Work alongside me: the window, the card on the page of the workflow and the
// lines in the list of automations.
import { useEffect, useState } from 'react';
import {
  countsAsNew,
  isOpen,
  needsYou,
  type AlongsideTarget,
  type Glance,
} from '../lib/alongside';
import { countLine, resultLine, stageLine } from '../lib/alongside-words';
import { getBackend, mayRefresh } from '../lib/backend';
import { errorMessage } from '../lib/errors';
import type { Watcher } from '../lib/scheduler';
import { useAppStore } from '../store';
import { BeginAlongside } from './AlongsideBegin';
import { AlongsideComparison } from './AlongsideView';
import { Icon } from './Icon';
import { Modal } from './Modal';
import { Notice } from './Notice';
import './Alongside.css';

const LOOK_EVERY = 10_000;

export function AlongsideWindow({
  target,
}: {
  target: AlongsideTarget;
}): React.JSX.Element | null {
  const setAlongside = useAppStore((s) => s.setAlongside);
  const refresh = useAppStore((s) => s.refreshObservations);
  const workflowId = target.kind === 'see' ? undefined : target.workflowId;
  const stored = useAppStore((s) => s.workflows.find(({ id }) => id === workflowId));
  const before = useAppStore((s) =>
    s.observations.find(({ observation }) => observation.workflowId === workflowId),
  );
  // Whether there is one from before has to be known before the yes.
  const [ready, setReady] = useState(target.kind === 'see');
  useEffect(() => {
    let current = true;
    void refresh().then(() => {
      if (current) setReady(true);
    });
    return () => {
      current = false;
    };
  }, [refresh]);
  const close = (): void => {
    setAlongside(null);
    // The card behind it says how far it is.
    void refresh();
  };
  return (
    <Modal
      label={target.kind === 'see' ? 'Alongside you' : 'Work alongside me'}
      maxWidth={720}
      className="alongside-window"
      onClose={close}
    >
      {target.kind === 'see' ? (
        <AlongsideComparison id={target.id} onClose={close} />
      ) : stored === undefined ? (
        <>
          <h2 className="modal-title">Work alongside me</h2>
          <div className="modal-body alongside">
            <p>Save this workflow first. Then it can work alongside you.</p>
          </div>
        </>
      ) : !ready ? (
        <>
          <h2 className="modal-title">Work alongside me</h2>
          <div className="modal-body alongside" aria-busy>
            <p className="field-hint">Looking at the workflow…</p>
          </div>
        </>
      ) : (
        <BeginAlongside
          stored={stored}
          known={target.kind === 'begin' ? target.watcher : undefined}
          paste={target.kind === 'begin' ? target.paste : undefined}
          again={target.kind === 'again'}
          before={before}
          onClose={close}
          onBegun={({ observation }) => {
            void refresh();
            setAlongside({ kind: 'see', id: observation.id });
          }}
        />
      )}
    </Modal>
  );
}

/** What stands on a card: where it is, and what it shows so far. */
function lineOf(glance: Glance): string {
  const { observation, counts } = glance;
  if (observation.turnedOn !== undefined) return resultLine(counts);
  if (observation.stage === 'running' || observation.stage === 'changed')
    return countLine(counts);
  return `${countLine(counts)} ${resultLine(counts)}`;
}

/** Look now and then, while something works alongside the person. */
function useLooking(on: boolean): void {
  const refresh = useAppStore((s) => s.refreshObservations);
  useEffect(() => {
    if (!on) return;
    let last = Date.now();
    const timer = setInterval(() => {
      if (!mayRefresh(last)) return;
      last = Date.now();
      void refresh();
    }, LOOK_EVERY);
    return () => clearInterval(timer);
  }, [on, refresh]);
}

function Card({
  glance,
  named,
  className = '',
}: {
  glance: Glance;
  named: boolean;
  className?: string;
}): React.JSX.Element {
  const setAlongside = useAppStore((s) => s.setAlongside);
  const { observation, workflowName, counts } = glance;
  const { trouble, stage } = observation;
  const waiting = needsYou(counts);
  return (
    <div className={`alongside-card ${className}`.trim()}>
      <Icon name="eye" />
      <p>
        {named && (
          <strong>
            <bdi>{workflowName}</bdi>
          </strong>
        )}
        {stageLine(glance)} {lineOf(glance)}
        {trouble !== undefined && isOpen(stage) && (
          <>
            {' '}
            <span dir="auto">{trouble.what}</span>
          </>
        )}
      </p>
      <button
        type="button"
        className="btn"
        aria-label={`Compare: ${workflowName}`}
        onClick={() => setAlongside({ kind: 'see', id: observation.id })}
      >
        {waiting > 0 ? `Compare (${String(waiting)} need you)` : 'Compare'}
      </button>
    </div>
  );
}

/** On the page of a workflow, while there is something to see or to decide. */
export function AlongsideCard({
  workflowId,
}: {
  workflowId: string;
}): React.JSX.Element | null {
  const glance = useAppStore((s) =>
    s.observations.find(({ observation }) => observation.workflowId === workflowId),
  );
  const stage = glance?.observation.stage;
  useLooking(stage !== undefined && isOpen(stage));
  if (glance === undefined || stage === 'stopped') return null;
  return <Card glance={glance} named={false} className="workflow-alongside" />;
}

/** In the list of automations: none of them acts, so they stand apart. */
export function AlongsideLines(): React.JSX.Element | null {
  const all = useAppStore((s) => s.observations);
  if (all.length === 0) return null;
  return (
    <>
      <h2 className="section-title">Working alongside you ({all.length})</h2>
      <div className="alongside-lines">
        {all.map((glance) => (
          <Card key={glance.observation.id} glance={glance} named />
        ))}
      </div>
    </>
  );
}

// -- Turned on -----------------------------------------------------------------

export interface TurnedOn {
  glance: Glance;
  watcher: Watcher;
}

/** After an automation was saved that began as a comparison: end that, and
 * ask about what came meanwhile where the automation could work with it. */
export function useHandOver(onDone: (message: string) => void): {
  begin: (observationId: string, watcher: Watcher) => Promise<void>;
  question: React.JSX.Element | null;
} {
  const refresh = useAppStore((s) => s.refreshObservations);
  const [asked, setAsked] = useState<TurnedOn | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const finish = async ({ glance, watcher }: TurnedOn, work: boolean): Promise<void> => {
    await getBackend().handOverAlongside(glance.observation.id, watcher.id, work);
    await refresh();
    setAsked(null);
    onDone(
      work
        ? `'${watcher.name}' is on. It works now with what came during the comparison.`
        : `'${watcher.name}' is on. It works with what comes from now on.`,
    );
  };
  const choose = (work: boolean): void => {
    if (asked === null || busy) return;
    setBusy(true);
    setError(null);
    finish(asked, work)
      .catch((err: unknown) => setError(errorMessage(err)))
      .finally(() => setBusy(false));
  };
  return {
    begin: async (observationId, watcher) => {
      const all = await getBackend().listAlongside();
      const glance = all.find(({ observation }) => observation.id === observationId);
      if (glance === undefined) return;
      const turned = { glance, watcher };
      const { items, earlier } = glance.counts;
      if (items + earlier > 0 && countsAsNew(glance.observation.plan.watcher, watcher))
        setAsked(turned);
      else await finish(turned, false);
    },
    question: asked && (
      <Modal
        label="What came during the comparison"
        maxWidth={520}
        className="alongside-window"
        onClose={() => choose(false)}
        closeDisabled={busy}
      >
        <h2 className="modal-title">Is what came meanwhile done?</h2>
        <div className="modal-body alongside">
          {error !== null && (
            <Notice inline variant="error">
              <span dir="auto">{error}</span>
            </Notice>
          )}
          <p>
            {asked.glance.counts.items + asked.glance.counts.earlier === 1
              ? '1 item came while Orchevia worked alongside you. You worked on it yourself, so usually it is done. If the automation works with it now, it does for real what it only suggested.'
              : `${String(asked.glance.counts.items + asked.glance.counts.earlier)} items came while Orchevia worked alongside you. You worked on them yourself, so usually they are done. If the automation works with them now, it does for real what it only suggested.`}
          </p>
        </div>
        <div className="modal-footer">
          <button
            type="button"
            className="btn"
            disabled={busy}
            onClick={() => choose(true)}
          >
            Work with them now
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy}
            onClick={() => choose(false)}
          >
            They are done
          </button>
        </div>
      </Modal>
    ),
  };
}
