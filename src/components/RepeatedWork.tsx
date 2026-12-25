import { useEffect, useMemo, useState } from 'react';
import { andList, locale, t } from '../lib/language';
import { getBackend, mayEdit, pairedBrowser } from '../lib/backend';
import { errorMessage } from '../lib/errors';
import {
  inputOf,
  regularStarts,
  repeatText,
  rhythmOf,
  rhythmText,
  scheduleOf,
  type Repeat,
  type RepeatedWork as Found,
  type RepeatSource,
} from '../lib/repeated-work';
import { readLocal, writeLocal } from '../lib/storage';
import type { StoredRun } from '../lib/workflow';
import { useAppStore } from '../store';
import { CloseButton } from './CloseButton';
import { Icon } from './Icon';
import { Modal } from './Modal';
import { Notice } from './Notice';
import { TaskForm } from './TaskForm';
import './RepeatedWork.css';

const HIDDEN = 'orchevia.repeatedWork.hidden.v1';
/** The card itself, in the same list as what was hidden. */
const CARD = 'card';

function readHidden(): string[] {
  try {
    const list: unknown = JSON.parse(readLocal(HIDDEN) ?? '[]');
    return Array.isArray(list) ? list.filter((id) => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

function useHidden(): [readonly string[], (id: string) => void] {
  const [hidden, setHidden] = useState(readHidden);
  return [
    hidden,
    (id) => {
      const next = [...hidden.filter((one) => one !== id), id].slice(-200);
      writeLocal(HIDDEN, JSON.stringify(next));
      setHidden(next);
    },
  ];
}

/** The last runs, to see what the person starts by hand like a clock. */
function useLastRuns(key: string): StoredRun[] {
  const [runs, setRuns] = useState<StoredRun[]>([]);
  useEffect(() => {
    let alive = true;
    getBackend()
      .searchRuns({ text: '', status: '', workflowId: '', limit: 300 })
      .then((found) => {
        if (alive) setRuns(found);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [key]);
  return runs;
}

/**
 * "Work you repeat" on Home: workflows that the person starts by hand at the
 * same time, and an offer to look for what they ask an AI again and again.
 */
export function RepeatedWork({
  offer = true,
}: {
  /** Another card on the page offers the search already. */
  offer?: boolean;
}): React.JSX.Element | null {
  // The histories are on the computer, and so is the file to pick.
  return mayFindRepeats() ? <Card offered={offer} /> : null;
}

export const mayFindRepeats = (): boolean => mayEdit() && pairedBrowser() === null;

function Card({ offered }: { offered: boolean }): React.JSX.Element | null {
  const workflows = useAppStore((s) => s.workflows);
  const schedules = useAppStore((s) => s.schedules);
  const watchers = useAppStore((s) => s.watchers);
  const newest = useAppStore((s) => s.runs[0]?.id ?? '');
  const setView = useAppStore((s) => s.setView);
  const setPendingAutomation = useAppStore((s) => s.setPendingAutomation);
  const [hidden, hide] = useHidden();
  const [now] = useState(() => Date.now());
  const setRepeatsOpen = useAppStore((s) => s.setRepeatsOpen);
  const runs = useLastRuns(newest);
  const starts = useMemo(
    () =>
      regularStarts(runs, workflows, [...schedules, ...watchers], now)
        .filter((one) => !hidden.includes(one.workflow.id))
        .slice(0, 3),
    [runs, workflows, schedules, watchers, now, hidden],
  );
  const offer = offered && !hidden.includes(CARD);
  if (!offer && starts.length === 0) return null;
  return (
    <section
      className="home-card repeated-work has-dismiss"
      aria-labelledby="repeated-work-title"
    >
      {offer && (
        <>
          <CloseButton
            variant="card"
            label="Dismiss Work you repeat"
            onClose={() => hide(CARD)}
          />
          <div className="home-for-you-offer">
            <span className="home-for-you-icon" aria-hidden="true">
              <Icon name="search" />
            </span>
            <div>
              <h2 id="repeated-work-title" className="section-title">
                Find the work you repeat
              </h2>
              <p className="field-hint">
                Orchevia compares what you asked your AI and shows what a workflow can
                take over. It stays on this computer, and no AI reads it.
              </p>
            </div>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => setRepeatsOpen(true)}
            >
              Look for it
            </button>
            <button type="button" className="btn" onClick={() => setView('advisor')}>
              Look in other places
            </button>
          </div>
        </>
      )}
      {!offer && (
        <h2 id="repeated-work-title" className="section-title">
          Work you repeat
        </h2>
      )}
      {starts.length > 0 && (
        <ul className="home-ideas" aria-label="Workflows you start by hand">
          {starts.map(({ workflow, rhythm, inputs }) => (
            <li key={workflow.id}>
              <Icon name="clock" size={16} />
              <span>
                You start “{workflow.name}” yourself {rhythmText(rhythm)}.
              </span>
              <button
                type="button"
                className="btn"
                aria-label={`Let “${workflow.name}” start by itself`}
                onClick={() => {
                  setPendingAutomation({
                    kind: 'schedule',
                    schedule: scheduleOf(workflow.definition, rhythm, inputs),
                  });
                  setView('automations');
                }}
              >
                Let it start by itself
              </button>
              <button
                type="button"
                className="btn btn-ghost"
                aria-label={`Do not suggest this for “${workflow.name}”`}
                onClick={() => hide(workflow.id)}
              >
                No
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function RepeatedWorkDialog({
  onClose,
}: {
  onClose: () => void;
}): React.JSX.Element {
  const [hidden, hide] = useHidden();
  const [now] = useState(() => Date.now());
  const [found, setFound] = useState<Found | null>(null);
  const [busy, setBusy] = useState<RepeatSource | null>('programs');
  const [error, setError] = useState<string | null>(null);
  const [chosen, setChosen] = useState<Repeat | null>(null);
  useEffect(() => {
    if (busy === null) return;
    let alive = true;
    getBackend()
      .findRepeatedWork(busy)
      .then((result) => {
        // No file was picked: what was found before stays.
        if (alive && result !== null) setFound(result);
      })
      .catch((err: unknown) => {
        if (alive) setError(errorMessage(err));
      })
      .finally(() => {
        if (alive) setBusy(null);
      });
    return () => {
      alive = false;
    };
  }, [busy]);
  const look = (source: RepeatSource): void => {
    setError(null);
    setBusy(source);
  };
  const repeats = found?.repeats.filter((one) => !hidden.includes(one.id)) ?? [];
  const looked = found?.sources.filter((source) => source.items > 0) ?? [];
  return (
    <Modal
      label={chosen === null ? 'Work you repeat' : 'Let a workflow do it'}
      onClose={onClose}
      onBackdrop={onClose}
      maxWidth={680}
    >
      {chosen !== null ? (
        <TaskForm
          task={{
            prompt: chosen.prompt,
            cut: chosen.cut,
            changing: chosen.changing,
            rhythm: rhythmOf(chosen.at, now),
            folder: chosen.folder,
          }}
          onBack={() => setChosen(null)}
          onClose={onClose}
        />
      ) : (
        <>
          <h3 className="modal-title">Work you repeat</h3>
          <div className="modal-body repeated-work-body">
            {error !== null && (
              <Notice inline variant="error">
                {error}
              </Notice>
            )}
            <div role="status">
              {busy === 'programs' && <p>Comparing what you asked…</p>}
              {busy === 'export' && <p>Pick the file. A large one takes a minute.</p>}
              {busy === null && looked.length > 0 && (
                <p className="field-hint">
                  Compared{' '}
                  {andList(
                    looked.map((s) =>
                      t('{0} questions to {1}', [
                        s.items.toLocaleString(locale()),
                        s.name,
                      ]),
                    ),
                  )}
                  , here on this computer.
                </p>
              )}
              {busy === null && found !== null && repeats.length === 0 && (
                <div className="empty-state">
                  <h2>{looked.length === 0 ? 'No questions found' : 'Nothing yet'}</h2>
                  <p>
                    {looked.length === 0
                      ? 'Claude Code, Codex and Gemini CLI have no history on this computer. Do you use ChatGPT or Claude in the browser? Use an export of your chats below.'
                      : 'Orchevia looks for what you asked at least 3 times, on at least 2 days. Look again in a week or two.'}
                  </p>
                </div>
              )}
            </div>
            {repeats.length > 0 && (
              <ul className="repeated-work-list">
                {repeats.map((one) => (
                  <li key={one.id}>
                    <p dir="auto" className="repeated-work-text" title={one.text}>
                      {one.text}
                    </p>
                    <p className="field-hint">
                      {repeatText(one, now)} · {one.apps.join(', ')}
                      {one.changing.length > 0 &&
                        ` · Changes: ${one.changing
                          .map((part) => inputOf(part).label?.toLowerCase() ?? '')
                          .join(', ')}`}
                    </p>
                    <div className="repeated-work-actions">
                      <button
                        type="button"
                        className="btn btn-primary"
                        aria-label={`Automate it: ${one.text}`}
                        onClick={() => setChosen(one)}
                      >
                        Automate it
                      </button>
                      <button
                        type="button"
                        className="btn btn-ghost"
                        aria-label={`Hide: ${one.text}`}
                        onClick={() => hide(one.id)}
                      >
                        Hide
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
            <details className="repeated-work-export">
              <summary>I use ChatGPT or Claude in the browser</summary>
              <p className="field-hint">
                Ask for your chats there: in ChatGPT under Settings → Data controls →
                Export data, in Claude under Settings → Privacy → Export data. You get a
                link to a ZIP file by email. Pick that file here. Orchevia reads it on
                this computer and keeps no copy.
              </p>
              <button
                type="button"
                className="btn"
                disabled={busy !== null}
                onClick={() => look('export')}
              >
                Pick the ZIP file…
              </button>
            </details>
          </div>
          <div className="modal-footer">
            <button type="button" className="btn" onClick={onClose}>
              Close
            </button>
          </div>
        </>
      )}
    </Modal>
  );
}
