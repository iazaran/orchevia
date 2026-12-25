// The page with the ready-made assistants for a small business.
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ASSISTANTS,
  assistantKind,
  assistantsFor,
  madeFor,
  type AssistantKind,
  type Assistants,
  type AssistantView,
} from '../lib/assistants';
import { getBackend, mayEdit, mayRefresh } from '../lib/backend';
import { computerMessage } from '../lib/lookout';
import { shown } from '../lib/language';
import { parsePersonalProfile, PERSONAL_SETTING } from '../lib/personal';
import { useAppStore } from '../store';
import { HelpMark } from './HelpMark';
import { AssistantPage } from './AssistantPage';
import { AssistantSetUpWindow } from './AssistantSetUp';
import { Icon } from './Icon';
import { Notice } from './Notice';
import './Assistants.css';

const LOOK_EVERY = 10_000;

function jobsLine({ jobs, waiting }: AssistantView): string {
  const count = `${String(jobs.length)} job${jobs.length === 1 ? '' : 's'}`;
  const needs = waiting.length;
  if (needs === 0) return count;
  return `${count}, ${String(needs)} need${needs === 1 ? 's' : ''} you`;
}

function KindCard({
  kind,
  view,
  onOpen,
  onSetUp,
}: {
  kind: AssistantKind;
  view: AssistantView | undefined;
  onOpen: () => void;
  onSetUp: () => void;
}): React.JSX.Element {
  const id = `assistant-${kind.id}`;
  return (
    <li className="assistant-card">
      <div className="assistant-card-head">
        <span className="choice-card-icon" aria-hidden="true">
          <Icon name={kind.icon} size={18} />
        </span>
        <h2 id={id}>{kind.name}</h2>
        {view !== undefined && (
          <span
            className={`status-pill ${view.waiting.length > 0 ? 'status-paused' : 'status-succeeded'}`}
          >
            {jobsLine(view)}
          </span>
        )}
      </div>
      <p>{kind.about}</p>
      <ul className="assistant-jobs" aria-label={`Jobs of ${kind.name}`}>
        {kind.jobs.map((job) => (
          <li key={job.id}>{shown(job.name)}</li>
        ))}
      </ul>
      <ul className="assistant-never" aria-label={`What ${kind.name} never does`}>
        {kind.never.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
      {view !== undefined ? (
        <button
          type="button"
          className="btn btn-primary"
          aria-describedby={id}
          onClick={onOpen}
        >
          Open
        </button>
      ) : (
        mayEdit() && (
          <button type="button" className="btn" aria-describedby={id} onClick={onSetUp}>
            Set it up
          </button>
        )
      )}
    </li>
  );
}

export function AssistantsView(): React.JSX.Element {
  const openId = useAppStore((s) => s.assistantOpen);
  const setOpen = useAppStore((s) => s.setAssistantOpen);
  const workflows = useAppStore((s) => s.workflows);
  const runs = useAppStore((s) => s.runs);
  const [all, setAll] = useState<Assistants | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [setUp, setSetUp] = useState<string | null>(null);
  // `null` until it is known, so that the page does not jump.
  const [work, setWork] = useState<readonly string[] | null>(null);
  const [everyone, setEveryone] = useState(false);
  const others = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    getBackend()
      .getSetting(PERSONAL_SETTING)
      .then((raw) => setWork(parsePersonalProfile(raw)?.roles ?? []))
      .catch(() => setWork([]));
  }, []);
  useEffect(() => {
    if (everyone) others.current?.focus();
  }, [everyone]);

  const load = useCallback(
    (): Promise<void> =>
      getBackend()
        .listAssistants()
        .then((found) => {
          setAll(found);
          setError(null);
        })
        .catch((err: unknown) => setError(computerMessage(err))),
    [],
  );
  // What happened elsewhere shows here: a run that ended, a workflow that is gone.
  useEffect(() => {
    void load();
  }, [load, workflows, runs]);
  useEffect(() => {
    let last = Date.now();
    const timer = setInterval(() => {
      if (document.visibilityState === 'hidden' || !mayRefresh(last)) return;
      last = Date.now();
      void load();
    }, LOOK_EVERY);
    return () => clearInterval(timer);
  }, [load]);

  // Those that are there come first, then those for the work of the person: for a hotel
  // of one's own the front desk, and then all others.
  const isThere = (kind: AssistantKind): boolean =>
    all?.list.some(({ id }) => id === kind.id) === true;
  const fitting = assistantsFor(work ?? []);
  const place = (kind: AssistantKind): number =>
    isThere(kind) ? 0 : madeFor(kind, work ?? []) ? 1 : 2;
  const own = ASSISTANTS.filter(
    (kind) => isThere(kind) || fitting === null || fitting.includes(kind),
  ).sort((a, b) => place(a) - place(b));
  const rest = ASSISTANTS.filter((kind) => !own.includes(kind));
  const view = all?.list.find((one) => one.id === openId);
  const kind = view === undefined ? undefined : assistantKind(view.id);
  // Another page can ask for one that is not set up yet.
  const asked = view === undefined && mayEdit() ? openId : null;
  const wanted = assistantKind(setUp ?? asked ?? '');
  const cards = (kinds: readonly AssistantKind[], label: string): React.JSX.Element => (
    <ul className="assistant-cards" aria-label={label} data-help="assistant-cards">
      {kinds.map((one) => (
        <KindCard
          key={one.id}
          kind={one}
          view={all?.list.find(({ id }) => id === one.id)}
          onOpen={() => setOpen(one.id)}
          onSetUp={() => setSetUp(one.id)}
        />
      ))}
    </ul>
  );
  const window =
    all !== null && wanted !== undefined ? (
      <AssistantSetUpWindow
        // Another one starts with its own choices.
        key={wanted.id}
        kind={wanted}
        business={all.business}
        view={all.list.find((one) => one.id === wanted.id)}
        onClose={() => {
          setSetUp(null);
          if (asked !== null) setOpen(null);
        }}
        onDone={() => {
          setSetUp(null);
          setOpen(wanted.id);
          void load();
          void useAppStore.getState().refreshWorkflows();
        }}
      />
    ) : null;

  if (all !== null && view !== undefined && kind !== undefined)
    return (
      <>
        <AssistantPage
          key={kind.id}
          kind={kind}
          view={view}
          business={all.business}
          problem={error}
          onChanged={setAll}
          onReload={load}
          onAddJobs={() => setSetUp(kind.id)}
          onBack={() => setOpen(null)}
        />
        {window}
      </>
    );

  return (
    <>
      <div className="topbar">
        <h1>Assistants</h1>
        <HelpMark />
        <span className="topbar-sub">
          They prepare the work that comes back in a small business. You read it, and you
          decide.
        </span>
      </div>
      <div className="view assistants-view">
        {error !== null && (
          <Notice inline variant="error">
            {error}
          </Notice>
        )}
        {(all === null || work === null) && error === null && (
          <p className="field-hint" role="status">
            Loading…
          </p>
        )}
        {all !== null && work !== null && (
          <>
            {fitting?.length === 0 && (
              <section className="home-card assistants-none">
                <h2 className="section-title">No assistant is made for your work yet</h2>
                <p>
                  The seven here are for small businesses, such as a guest house, a shop
                  or an office. Say in your own words what you do again and again, and
                  Orchevia drafts a workflow for it.
                </p>
                <div className="assistants-none-ways">
                  {mayEdit() && (
                    <button
                      type="button"
                      className="btn btn-primary"
                      onClick={() => {
                        const store = useAppStore.getState();
                        store.setPendingIntent({ kind: 'generate', goal: '' });
                        store.setView('workflows');
                      }}
                    >
                      Describe your work
                    </button>
                  )}
                  {!everyone && (
                    <button
                      type="button"
                      className="btn"
                      onClick={() => setEveryone(true)}
                    >
                      Show all assistants
                    </button>
                  )}
                </div>
              </section>
            )}
            {(own.length > 0 || everyone) && (
              <p className="assistants-lead">
                Choose one, answer a few questions, and try it with made-up examples. An
                assistant sends nothing, pays nothing and decides nothing by itself.
              </p>
            )}
            {own.length > 0 && (
              <>
                {rest.length > 0 && (
                  <h2 className="section-title">
                    {fitting?.length === 0 ? 'Set up already' : 'For your work'}
                  </h2>
                )}
                {cards(
                  own,
                  rest.length === 0
                    ? 'Assistants'
                    : fitting?.length === 0
                      ? 'Set up already'
                      : 'For your work',
                )}
              </>
            )}
            {rest.length > 0 && !everyone && fitting?.length !== 0 && (
              <button
                type="button"
                className="btn assistants-others"
                onClick={() => setEveryone(true)}
              >
                {rest.length === 1
                  ? 'Show the other one'
                  : `Show the other ${String(rest.length)}`}
              </button>
            )}
            {rest.length > 0 && everyone && (
              <>
                <h2
                  className="section-title assistants-others"
                  ref={others}
                  tabIndex={-1}
                >
                  For other work
                </h2>
                {cards(rest, 'For other work')}
              </>
            )}
          </>
        )}
        {window}
      </div>
    </>
  );
}
