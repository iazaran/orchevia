// What a workflow would have done beside what the person did, item by item, and
// what the person decides about it.
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  isOpen,
  type AlongsideView as Comparison,
  type Deed,
  type ItemView,
  type Observation,
  type Say,
  type Suggested,
  type Verdict,
} from '../lib/alongside';
import {
  askLine,
  canAnswer,
  countLine,
  GROUPS,
  inGroup,
  isCompared,
  resultLine,
  sinceSaved,
  stageLine,
  VERDICTS,
  type GroupId,
} from '../lib/alongside-words';
import { getBackend, mayEdit, mayRefresh, mayRun } from '../lib/backend';
import { errorMessage } from '../lib/errors';
import type { Change } from '../lib/examples';
import { formatRelative, formatTime } from '../lib/time';
import { formatUsd } from '../lib/usage';
import { useAppStore } from '../store';
import { confirmDialog } from './ConfirmDialog';
import { Icon } from './Icon';
import { Notice } from './Notice';

const LOOK_EVERY = 3_000;
/** More of them are shown on demand. */
const AT_ONCE = 40;

/** The comparison, read again while it is open. */
function useComparison(id: string): {
  view: Comparison | null | undefined;
  error: string | null;
  look: () => Promise<void>;
} {
  const [view, setView] = useState<Comparison | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const newest = useRef(0);
  const look = useCallback((): Promise<void> => {
    const mine = ++newest.current;
    return (
      getBackend()
        .getAlongside(id)
        // An older answer must not replace a newer one.
        .then((found) => {
          if (mine !== newest.current) return;
          setView(found);
          setError(null);
        })
        .catch((err: unknown) => {
          if (mine === newest.current) setError(errorMessage(err));
        })
    );
  }, [id]);
  useEffect(() => {
    let last = Date.now();
    void look();
    const timer = setInterval(() => {
      if (!mayRefresh(last)) return;
      last = Date.now();
      void look();
    }, LOOK_EVERY);
    return () => {
      clearInterval(timer);
      newest.current += 1;
    };
  }, [look]);
  return { view, error, look };
}

export function AlongsideComparison({
  id,
  onClose,
}: {
  id: string;
  onClose: () => void;
}): React.JSX.Element {
  const { view, error, look } = useComparison(id);
  const refresh = useAppStore((s) => s.refreshObservations);
  const setAlongside = useAppStore((s) => s.setAlongside);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const doing = async (work: () => Promise<unknown>): Promise<boolean> => {
    if (busy) return false;
    setBusy(true);
    setProblem(null);
    try {
      await work();
      await Promise.all([look(), refresh()]);
      return true;
    } catch (err) {
      setProblem(errorMessage(err));
      return false;
    } finally {
      setBusy(false);
    }
  };
  if (view === undefined || view === null)
    return (
      <>
        <h2 className="modal-title">Alongside you</h2>
        <div className="modal-body alongside" aria-busy={view === undefined}>
          {error !== null ? (
            <Notice inline variant="error">
              <span dir="auto">{error}</span>
            </Notice>
          ) : view === undefined ? (
            <p className="field-hint">Loading the comparison…</p>
          ) : (
            <p>This comparison is gone. Somebody deleted it.</p>
          )}
        </div>
        <div className="modal-footer">
          <button type="button" className="btn" onClick={onClose}>
            Close
          </button>
        </div>
      </>
    );
  const { observation, workflowName } = view;
  const again = (): void =>
    setAlongside({ kind: 'again', workflowId: observation.workflowId, id });
  return (
    <>
      <h2 className="modal-title">
        Alongside you: <bdi>{workflowName}</bdi>
      </h2>
      <div className="modal-body alongside">
        {(problem ?? error) !== null && (
          <Notice inline variant="error" onDismiss={() => setProblem(null)}>
            <span dir="auto">{problem ?? error}</span>
          </Notice>
        )}
        <Standing view={view} onAgain={again} />
        {observation.plan.paste !== undefined &&
          observation.stage === 'running' &&
          mayEdit() && (
            <Paste
              busy={busy}
              onPaste={(text) => doing(() => getBackend().pasteAlongside(id, text))}
            />
          )}
        <Items
          view={view}
          busy={busy}
          onSay={(item, say) =>
            doing(() => getBackend().answerAlongside(id, item.id, say))
          }
          onKeep={(item) => doing(() => getBackend().keepAlongsideExample(id, item.id))}
        />
        <About view={view} />
      </div>
      <Decide view={view} busy={busy} doing={doing} onAgain={again} onClose={onClose} />
    </>
  );
}

/** One clear sentence, and what is in the way. */
function Standing({
  view,
  onAgain,
}: {
  view: Comparison;
  onAgain: () => void;
}): React.JSX.Element {
  const { observation, counts } = view;
  const { stage, trouble } = observation;
  const ask = askLine(counts);
  return (
    <>
      <div className="alongside-standing" role="status">
        <p className="alongside-lead">
          <strong>{resultLine(counts)}</strong>
        </p>
        <p>
          {stageLine(view)} {counts.items > 0 && countLine(counts)} {ask}
        </p>
      </div>
      {trouble !== undefined && isOpen(stage) && (
        <Notice inline variant="warn">
          <span dir="auto">{trouble.what}</span> This began at {formatTime(trouble.since)}
          . It tries again by itself.
        </Notice>
      )}
      {stage === 'changed' && (
        <Notice inline variant="warn">
          You changed the workflow or what its steps may do. New things wait until you say
          whether the comparison goes on.
          {mayEdit() && (
            <div className="alongside-buttons">
              <button type="button" className="btn btn-primary" onClick={onAgain}>
                Look at it and go on
              </button>
            </div>
          )}
        </Notice>
      )}
      {stage === 'limit' && (
        <Notice inline variant="warn">
          It asked an AI {String(observation.attempts)} times. What you do is still
          compared with the suggestions that are there.
          {mayEdit() && (
            <div className="alongside-buttons">
              <button type="button" className="btn" onClick={onAgain}>
                Set a new limit and go on
              </button>
            </div>
          )}
        </Notice>
      )}
    </>
  );
}

function Paste({
  busy,
  onPaste,
}: {
  busy: boolean;
  onPaste: (text: string) => Promise<boolean>;
}): React.JSX.Element {
  const id = useId();
  const [text, setText] = useState('');
  return (
    <form
      className="field"
      onSubmit={(event) => {
        event.preventDefault();
        void onPaste(text).then((done) => {
          if (done) setText('');
        });
      }}
    >
      <label className="field-label" htmlFor={id}>
        Paste a new text
      </label>
      <textarea
        id={id}
        className="textarea"
        dir="auto"
        rows={4}
        value={text}
        onChange={(e) => setText(e.target.value)}
      />
      <div className="alongside-buttons">
        <button type="submit" className="btn" disabled={busy || text.trim() === ''}>
          Prepare a suggestion
        </button>
      </div>
    </form>
  );
}

// -- The items -----------------------------------------------------------------

function Items({
  view,
  busy,
  onSay,
  onKeep,
}: {
  view: Comparison;
  busy: boolean;
  onSay: (item: ItemView, say: Say) => Promise<boolean>;
  onKeep: (item: ItemView) => Promise<boolean>;
}): React.JSX.Element {
  const { items, observation } = view;
  const [group, setGroup] = useState<GroupId>('all');
  const [shown, setShown] = useState(AT_ONCE);
  const groups = useMemo(
    () =>
      GROUPS.map(({ id, name }) => ({
        id,
        name,
        count: items.filter((item) => inGroup(item, id)).length,
      })).filter(({ id, count }) => id === 'all' || count > 0),
    [items],
  );
  // The last one of a group can move to another group.
  const chosen = groups.some(({ id }) => id === group) ? group : 'all';
  const all = items.filter((item) => inGroup(item, chosen));
  if (items.length === 0)
    return (
      <div className="empty-state">
        <h3>{isOpen(observation.stage) ? 'Nothing new came yet' : 'Nothing came'}</h3>
        <p>
          {isOpen(observation.stage)
            ? 'Go on as always. What comes from now on appears here, with what it would do and what you did.'
            : 'There was nothing to compare in this time.'}
        </p>
      </div>
    );
  return (
    <section className="alongside-items" aria-label="Items">
      {groups.length > 2 && (
        <div className="alongside-groups" role="group" aria-label="Show">
          {groups.map(({ id, name, count }) => (
            <button
              key={id}
              type="button"
              className="btn btn-sm"
              aria-pressed={id === chosen}
              onClick={() => {
                setGroup(id);
                setShown(AT_ONCE);
              }}
            >
              {name} ({String(count)})
            </button>
          ))}
        </div>
      )}
      <ul className="alongside-list">
        {all.slice(0, shown).map((item) => (
          <Item
            key={item.id}
            item={item}
            observation={observation}
            busy={busy}
            onSay={(say) => onSay(item, say)}
            onKeep={() => onKeep(item)}
          />
        ))}
      </ul>
      {all.length > shown && (
        <button
          type="button"
          className="btn"
          onClick={() => setShown((count) => count + AT_ONCE)}
        >
          Show more ({String(all.length - shown)})
        </button>
      )}
    </section>
  );
}

function VerdictMark({ verdict }: { verdict: Verdict }): React.JSX.Element {
  const { name, icon } = VERDICTS[verdict];
  return (
    <span className="alongside-verdict" data-verdict={verdict}>
      <Icon name={icon} size={13} />
      {name}
    </span>
  );
}

function Item({
  item,
  observation,
  busy,
  onSay,
  onKeep,
}: {
  item: ItemView;
  observation: Observation;
  busy: boolean;
  onSay: (say: Say) => Promise<boolean>;
  onKeep: () => Promise<boolean>;
}): React.JSX.Element {
  const [open, setOpen] = useState(false);
  return (
    <li>
      <details
        className="alongside-item"
        open={open}
        onToggle={(event) => setOpen(event.currentTarget.open)}
      >
        <summary>
          <span className="alongside-name">
            <bdi>{item.name}</bdi>
            <small>
              {item.from !== undefined && item.from !== '' && (
                <>
                  <bdi>{item.from}</bdi> ·{' '}
                </>
              )}
              {formatRelative(item.at)}
            </small>
          </span>
          <VerdictMark verdict={item.verdict} />
        </summary>
        {open && (
          <ItemBody
            item={item}
            observation={observation}
            busy={busy}
            onSay={onSay}
            onKeep={onKeep}
          />
        )}
      </details>
    </li>
  );
}

function ItemBody({
  item,
  observation,
  busy,
  onSay,
  onKeep,
}: {
  item: ItemView;
  observation: Observation;
  busy: boolean;
  onSay: (say: Say) => Promise<boolean>;
  onKeep: () => Promise<boolean>;
}): React.JSX.Element {
  const { verdict, why, changes = [], until, suggestion, did } = item;
  const acts = suggestion?.acts ?? [];
  const untested = suggestion?.untested ?? [];
  // Its words are in the differences already.
  const alone = changes.length === 0;
  return (
    <div className="alongside-body">
      {item.version !== observation.version && (
        <p className="field-hint">
          This was suggested before you changed the workflow. It counts apart.
        </p>
      )}
      <p dir="auto">{why ?? VERDICTS[verdict].help}</p>
      {verdict === 'waiting' && until !== undefined && (
        <p className="field-hint">It waits for you until {formatTime(until)}.</p>
      )}
      {changes.length > 0 && (
        <ul className="alongside-changes">
          {changes.map((change, at) => (
            <Difference key={at} change={change} />
          ))}
        </ul>
      )}
      {alone && item.state === 'ready' && (
        <div className="alongside-pair">
          <Side
            who="It would have done"
            all={acts.map((act) => ({ name: act.what, text: act.text }))}
            none="Nothing"
          />
          {did !== undefined && did.same !== true && (
            <Side
              who="You did"
              all={did.deeds.map(({ what, text }) => ({ name: what, text }))}
              none="Nothing"
            />
          )}
        </div>
      )}
      {(suggestion?.told ?? []).length > 0 && <Told told={suggestion?.told ?? []} />}
      {untested.length > 0 && (
        <ul className="alongside-untested">
          {untested.map((step, at) => (
            <li key={at} dir="auto">
              <strong>{step.step}</strong> could not be prepared. {step.why}
            </li>
          ))}
        </ul>
      )}
      {mayRun() && canAnswer(item) && (
        <Answer item={item} observation={observation} busy={busy} onSay={onSay} />
      )}
      {mayEdit() && isCompared(item) && (
        <div className="alongside-buttons">
          {item.exampleId === undefined ? (
            <button
              type="button"
              className="btn"
              disabled={busy}
              title="Changes of the workflow are tested on it later. What you did is the right result."
              onClick={() => void onKeep()}
            >
              Keep as an example
            </button>
          ) : (
            <span className="field-hint">
              Kept as an example, with what you did as the right result.
            </span>
          )}
        </div>
      )}
    </div>
  );
}

function Side({
  who,
  all,
  none,
}: {
  who: string;
  all: { name: string; text: string }[];
  none: string;
}): React.JSX.Element {
  return (
    <div>
      <small>{who}</small>
      {all.length === 0 ? (
        <em>{none}</em>
      ) : (
        all.map(({ name, text }, at) => (
          <div key={at}>
            <strong dir="auto">{name}</strong>
            {text.trim() !== '' && text !== name && <pre dir="auto">{text}</pre>}
          </div>
        ))
      )}
    </div>
  );
}

function Difference({ change }: { change: Change }): React.JSX.Element {
  const { name, then, now } = change;
  const side = (who: string, text: string | undefined): React.JSX.Element => (
    <div>
      <small>{who}</small>
      {text === undefined ? <em>Nothing</em> : <pre dir="auto">{text}</pre>}
    </div>
  );
  return (
    <li>
      <strong dir="auto">{name === '' ? 'The text' : name}</strong>
      <div className="alongside-pair">
        {side('You did', then)}
        {side('It would have done', now)}
      </div>
    </li>
  );
}

function Told({ told }: { told: Suggested[] }): React.JSX.Element {
  return (
    <details>
      <summary>What it would have told you</summary>
      {told.map((act, at) => (
        <pre key={at} dir="auto">
          {act.text}
        </pre>
      ))}
    </details>
  );
}

// -- What the person says ------------------------------------------------------

/** Things of theirs that could belong to this item. */
function candidates(item: ItemView, { loose = [] }: Observation): Deed[] {
  if (item.verdict !== 'asks') return [];
  const may = item.may ?? [];
  if (may.length > 0) return may;
  return loose.filter(
    (deed) =>
      Date.parse(deed.at) >= Date.parse(item.at) && !(item.not ?? []).includes(deed.id),
  );
}

function Answer({
  item,
  observation,
  busy,
  onSay,
}: {
  item: ItemView;
  observation: Observation;
  busy: boolean;
  onSay: (say: Say) => Promise<boolean>;
}): React.JSX.Element {
  const id = useId();
  const [text, setText] = useState<string | null>(null);
  const { did } = item;
  const nothing = (item.suggestion?.acts ?? []).length === 0;
  const deeds = candidates(item, observation);
  if (text !== null)
    return (
      <form
        className="field"
        onSubmit={(event) => {
          event.preventDefault();
          void onSay({ say: 'different', text }).then((done) => {
            if (done) setText(null);
          });
        }}
      >
        <label className="field-label" htmlFor={id}>
          What did you do? (optional)
        </label>
        <textarea
          id={id}
          className="textarea"
          dir="auto"
          rows={4}
          autoFocus
          value={text}
          placeholder="Paste your own text, or write it in a few words"
          onChange={(e) => setText(e.target.value)}
        />
        <div className="alongside-buttons">
          <button type="submit" className="btn btn-primary" disabled={busy}>
            Save
          </button>
          <button type="button" className="btn" onClick={() => setText(null)}>
            Cancel
          </button>
        </div>
      </form>
    );
  if (did?.how === 'said')
    return (
      <div className="alongside-buttons">
        <button
          type="button"
          className="btn"
          disabled={busy}
          onClick={() => void onSay({ say: 'undo' })}
        >
          Take my answer back
        </button>
      </div>
    );
  if (did !== undefined)
    // It was found. What it means is still up to the person.
    return (
      <div className="alongside-buttons">
        {item.verdict !== 'same' && !nothing && (
          <button
            type="button"
            className="btn"
            disabled={busy}
            onClick={() => void onSay({ say: 'same' })}
          >
            For me it is the same
          </button>
        )}
        {item.verdict === 'unclear' && (
          <button
            type="button"
            className="btn"
            disabled={busy}
            onClick={() => setText('')}
          >
            I did it differently
          </button>
        )}
        <button
          type="button"
          className="btn"
          disabled={busy}
          onClick={() => void onSay({ say: 'noneOfThese' })}
        >
          This was not for it
        </button>
      </div>
    );
  return (
    <>
      {deeds.length > 0 && (
        <ul className="alongside-deeds" aria-label="Which one was for this item?">
          {deeds.map((deed) => (
            <li key={deed.id}>
              <div>
                <strong dir="auto">{deed.what}</strong>
                <small>{formatRelative(deed.at)}</small>
                {deed.text.trim() !== '' && <pre dir="auto">{deed.text}</pre>}
              </div>
              <button
                type="button"
                className="btn"
                disabled={busy}
                onClick={() => void onSay({ say: 'this', deed: deed.id })}
              >
                This one
              </button>
            </li>
          ))}
          <li>
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={() => void onSay({ say: 'noneOfThese' })}
            >
              None of these
            </button>
          </li>
        </ul>
      )}
      <div className="alongside-buttons" role="group" aria-label="What did you do?">
        {!nothing && (
          <button
            type="button"
            className="btn"
            disabled={busy}
            onClick={() => void onSay({ say: 'same' })}
          >
            I did the same
          </button>
        )}
        <button type="button" className="btn" disabled={busy} onClick={() => setText('')}>
          {nothing ? 'I did something' : 'I did it differently'}
        </button>
        <button
          type="button"
          className="btn"
          disabled={busy}
          onClick={() => void onSay({ say: 'nothing' })}
        >
          I did nothing
        </button>
      </div>
    </>
  );
}

// -- Behind it -----------------------------------------------------------------

function About({ view }: { view: Comparison }): React.JSX.Element {
  const { observation, counts } = view;
  const { attempts, costUsd, unknownCost, gaps = [], leftOut = [], plan } = observation;
  return (
    <details className="alongside-more">
      <summary>About this comparison</summary>
      <ul>
        <li>
          It asked an AI {String(attempts)} of at most {String(plan.maxAttempts)} times.
          {costUsd > 0 && ` The known cost is ${formatUsd(costUsd)}.`}
          {unknownCost > 0 && ` The cost of ${String(unknownCost)} of them is not known.`}
        </li>
        {counts.earlier > 0 && (
          <li>
            {String(counts.earlier)} from before you changed the workflow. They are in the
            list, and count in none of the numbers.
          </li>
        )}
        {gaps.map(({ from, to }) => (
          <li key={from}>
            Nobody looked from {formatTime(from)} to {formatTime(to)}, because the
            computer slept or Orchevia was closed.
          </li>
        ))}
        {leftOut.map((line, at) => (
          <li key={at} dir="auto">
            Left out: {line}
          </li>
        ))}
        <li>
          The texts stay on this computer. They are in no backup, export or shared copy.
        </li>
      </ul>
    </details>
  );
}

function Decide({
  view,
  busy,
  doing,
  onAgain,
  onClose,
}: {
  view: Comparison;
  busy: boolean;
  doing: (work: () => Promise<unknown>) => Promise<boolean>;
  onAgain: () => void;
  onClose: () => void;
}): React.JSX.Element {
  const { observation, counts, workflowName } = view;
  const { id, workflowId, stage, plan, turnedOn } = observation;
  const stored = useAppStore((s) => s.workflows.find((one) => one.id === workflowId));
  const setPending = useAppStore((s) => s.setPendingAutomation);
  const setView = useAppStore((s) => s.setView);
  const open = isOpen(stage);
  const discard = async (): Promise<void> => {
    const ok = await confirmDialog({
      title: 'Delete this comparison?',
      message: `The suggestions, the texts that it read and what it saw of your own work are deleted for good.${open ? ' It also stops.' : ''} Examples that you kept stay.`,
      confirmLabel: 'Delete all of it',
      danger: true,
    });
    if (!ok) return;
    if (await doing(() => getBackend().discardAlongside(id))) onClose();
  };
  const turnOn = async (): Promise<void> => {
    const ok = await confirmDialog({
      title: `Turn “${workflowName}” on?`,
      message: [
        resultLine(counts),
        sinceSaved(observation, stored?.updatedAt),
        'Once it is on, it sends and changes things for real. This comparison gave it no permission for that. The next window is the normal form for an automation, with its own questions.',
      ]
        .filter((line) => line !== '')
        .join(' '),
      confirmLabel: 'Open the form',
      cancelLabel: 'Not now',
    });
    if (!ok) return;
    const { watcher } = plan;
    const {
      id: _id,
      workflowId: _workflow,
      enabled: _enabled,
      ...preset
    } = watcher ?? { id: '', workflowId, enabled: false };
    setPending({
      kind: 'watcher',
      workflowId,
      ...('kind' in preset && { preset }),
      nothingSaved: true,
      alongside: id,
    });
    onClose();
    setView('automations');
  };
  return (
    <div className="modal-footer alongside-footer">
      {mayEdit() && (
        <button
          type="button"
          className="btn btn-danger"
          disabled={busy}
          onClick={() => void discard()}
        >
          Delete all of it
        </button>
      )}
      {open && mayRun() && (
        <button
          type="button"
          className="btn"
          disabled={busy}
          onClick={() => void doing(() => getBackend().stopAlongside(id))}
        >
          Stop
        </button>
      )}
      {!open && turnedOn === undefined && mayEdit() && (
        <button type="button" className="btn" disabled={busy} onClick={onAgain}>
          Go on for longer
        </button>
      )}
      {turnedOn === undefined && mayEdit() && (
        <button
          type="button"
          className={open ? 'btn' : 'btn btn-primary'}
          disabled={busy}
          onClick={() => void turnOn()}
        >
          Turn it on…
        </button>
      )}
      {!mayEdit() && (
        <button type="button" className="btn" onClick={onClose}>
          Close
        </button>
      )}
    </div>
  );
}
