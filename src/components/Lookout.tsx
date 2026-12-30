import { useEffect, useRef, useState } from 'react';
import { getBackend } from '../lib/backend';
import { errorMessage } from '../lib/errors';
import {
  beforeLine,
  clock,
  newsLine,
  computerMessage,
  type Looked,
  type Lookout as Known,
  type LookoutTarget,
  type PlaceKind,
  type Repeat,
} from '../lib/lookout';
import { isFullPath } from '../lib/paths';
import { everyText } from '../lib/watch-kinds';
import { useAppStore } from '../store';
import { CloseButton } from './CloseButton';
import { DirPicker } from './DirPicker';
import { Modal } from './Modal';
import { Notice } from './Notice';
import { useResume } from './ResumeQuestion';
import { SeenList } from './SeenList';
import { Switch } from './Switch';
import './Lookout.css';

const TITLES: Record<PlaceKind, string> = {
  folder: 'Show what is new in a folder',
  feed: 'Collect new headlines',
};

type TitleRef = React.RefObject<HTMLHeadingElement | null>;

/**
 * What is new in a folder or on a site, without AI, account or canvas. The
 * first look shows what is there, each later one what came since, and one
 * switch lets Orchevia tell it by itself.
 */
export function Lookout({ target }: { target: LookoutTarget }): React.JSX.Element {
  const { kind } = target;
  const close = useAppStore((s) => s.setLookout);
  const [folder, setFolder] = useState('');
  const [address, setAddress] = useState('');
  const [looked, setLooked] = useState<Looked | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // One look at a time, also when a key and a click come together.
  const looking = useRef(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const look = (place: string): void => {
    if (looking.current) return;
    looking.current = true;
    setBusy(true);
    setError(null);
    getBackend()
      .lookForNew(kind, place)
      .then((result) => {
        if (alive.current) setLooked(result);
      })
      .catch((err: unknown) => {
        if (alive.current) setError(computerMessage(err));
      })
      .finally(() => {
        looking.current = false;
        if (alive.current) setBusy(false);
      });
  };
  // Opened for a place from before.
  const first = useRef(target.place);
  useEffect(() => {
    if (first.current === undefined) return;
    const place = first.current;
    first.current = undefined;
    look(place);
  });

  // The button that was used is gone in the other part: keep the focus here.
  const title = useRef<HTMLHeadingElement>(null);
  const place = looked?.place;
  const shown = useRef(place);
  useEffect(() => {
    if (shown.current === place) return;
    shown.current = place;
    title.current?.focus();
  }, [place]);

  return (
    <Modal
      label={TITLES[kind]}
      maxWidth={640}
      className="lookout-window"
      onClose={() => {
        close(null);
      }}
    >
      {looked === null ? (
        <Choose
          titleRef={title}
          kind={kind}
          text={kind === 'folder' ? folder : address}
          onText={kind === 'folder' ? setFolder : setAddress}
          busy={busy}
          error={error}
          onLook={look}
        />
      ) : (
        <Result
          // Another place starts with nothing said about it.
          key={looked.place}
          titleRef={title}
          looked={looked}
          onRepeat={(repeat) => {
            // To what is there now: the person may have gone on meanwhile.
            setLooked((now) => (now?.place === looked.place ? { ...now, repeat } : now));
          }}
          busy={busy}
          error={error}
          onLook={() => {
            look(looked.place);
          }}
          onBack={() => {
            setError(null);
            setLooked(null);
          }}
        />
      )}
    </Modal>
  );
}

function Choose({
  titleRef,
  kind,
  text,
  onText,
  busy,
  error,
  onLook,
}: {
  titleRef: TitleRef;
  kind: PlaceKind;
  text: string;
  onText: (text: string) => void;
  busy: boolean;
  error: string | null;
  onLook: (place: string) => void;
}): React.JSX.Element {
  const [places, setPlaces] = useState<Known[]>([]);
  useEffect(() => {
    let alive = true;
    getBackend()
      .listLookouts()
      .then((all) => {
        if (alive) setPlaces(all.filter((one) => one.kind === kind));
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [kind]);
  const ready = kind === 'folder' ? isFullPath(text.trim()) : text.trim() !== '';
  const forget = (place: string): void => {
    getBackend()
      .forgetLookout(kind, place)
      .then(() => {
        setPlaces((all) => all.filter((one) => one.place !== place));
      })
      .catch(() => undefined);
  };
  return (
    <form
      className="lookout-form"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (ready && !busy) onLook(text.trim());
      }}
    >
      <h2 className="modal-title" ref={titleRef} tabIndex={-1}>
        {TITLES[kind]}
      </h2>
      <div className="modal-body lookout">
        {kind === 'folder' ? (
          <>
            <p>
              Choose a folder and see what is in it. Look again later, and Orchevia shows
              only what came since.
            </p>
            <DirPicker
              id="lookout-folder"
              label="Folder"
              example="Downloads"
              value={text}
              onChange={onText}
              onPicked={(path) => {
                onText(path);
                onLook(path);
              }}
              disabled={busy}
            />
            <p className="field-hint">
              Orchevia only looks at names, sizes and dates. It never opens, moves or
              changes your files.
            </p>
          </>
        ) : (
          <>
            <p>
              Write the address of a website and see its headlines. Look again later, and
              Orchevia shows only what came since.
            </p>
            <div className="field">
              <label className="field-label" htmlFor="lookout-address">
                Address of a website or feed
              </label>
              <input
                id="lookout-address"
                className="input"
                type="url"
                inputMode="url"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                dir="ltr"
                placeholder="www.example.com"
                value={text}
                disabled={busy}
                onChange={(event) => {
                  onText(event.target.value);
                }}
              />
            </div>
            <p className="field-hint">
              Orchevia finds the feed of the site, if it has one, and reads only that. You
              need no account.
            </p>
          </>
        )}
        {error !== null && (
          <Notice inline variant="error">
            <span dir="auto">{error}</span>
          </Notice>
        )}
        {places.length > 0 && (
          <section aria-labelledby="lookout-before">
            <h3 id="lookout-before" className="lookout-heading">
              Looked at before
            </h3>
            <ul className="lookout-places">
              {places.map((one) => (
                <li key={one.place}>
                  <button
                    type="button"
                    className="lookout-place-button"
                    disabled={busy}
                    title={one.place}
                    onClick={() => {
                      onLook(one.place);
                    }}
                  >
                    <strong dir="auto">{one.name}</strong>
                    <span className="field-hint">
                      {one.repeat === null
                        ? `Last look: ${clock(one.lookedAt)}`
                        : one.repeat.enabled
                          ? 'Orchevia looks here by itself'
                          : 'Paused'}
                    </span>
                  </button>
                  {one.repeat === null && (
                    <CloseButton
                      variant="card"
                      label={`Take '${one.name}' off this list`}
                      onClose={() => {
                        forget(one.place);
                      }}
                    />
                  )}
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
      <div className="modal-footer">
        <button type="submit" className="btn btn-primary" disabled={!ready || busy}>
          {busy ? 'Looking…' : 'Show what is there'}
        </button>
      </div>
    </form>
  );
}

function Result({
  titleRef,
  looked,
  onRepeat,
  busy,
  error,
  onLook,
  onBack,
}: {
  titleRef: TitleRef;
  looked: Looked;
  onRepeat: (repeat: Repeat | null) => void;
  busy: boolean;
  error: string | null;
  onLook: () => void;
  onBack: () => void;
}): React.JSX.Element {
  const { kind, before, repeat } = looked;
  // What the person just decided, until the next look says something newer. What
  // this look found stays as it was.
  const [note, setNote] = useState<{ at: string; text: string; news: string } | null>(
    null,
  );
  const said = note?.at === looked.at ? note : null;
  const news = said?.news ?? newsLine(looked);
  const say = (text: string): void => {
    setNote({ at: looked.at, text, news });
  };
  // A look that ends while this is saved would show how it was before.
  const [saving, setSaving] = useState(false);
  const everything = (
    <SeenList
      label={kind === 'folder' ? 'All files' : 'All headlines'}
      items={looked.items}
      total={looked.total}
    />
  );
  // Who asked to be told still sees what came.
  const hasNews = looked.freshCount > 0;
  return (
    <>
      <h2 className="modal-title" ref={titleRef} tabIndex={-1}>
        <bdi dir="auto">{looked.name}</bdi>
      </h2>
      <div className="modal-body lookout">
        <p className="lookout-place" dir="ltr">
          {looked.place}
        </p>
        <p className={`lookout-news${hasNews ? ' has-news' : ''}`} role="status">
          {busy ? 'Looking…' : news}
        </p>
        {error !== null && (
          <Notice inline variant="error">
            <span dir="auto">{error}</span>
          </Notice>
        )}
        {hasNews && (
          <SeenList
            label={kind === 'folder' ? 'New files' : 'New headlines'}
            items={looked.fresh}
            total={looked.freshCount}
            fresh
          />
        )}
        {looked.writingCount > 0 && (
          <p className="field-hint" dir="auto">
            {looked.writingCount === 1
              ? `“${looked.writing[0] ?? ''}” is still being written. It counts when it is done.`
              : `${String(looked.writingCount)} files are still being written. They count when they are done.`}
          </p>
        )}
        {looked.since === null && looked.total === 0 ? (
          <p className="field-hint">
            {repeat?.enabled === true
              ? 'Orchevia tells you when something comes.'
              : 'Look again later, or let Orchevia tell you when something comes.'}
          </p>
        ) : looked.since === null ? (
          <>
            {everything}
            <p className="field-hint">
              {kind === 'folder'
                ? 'Orchevia now knows these files. The next look shows only what came since.'
                : 'Orchevia now knows these headlines. The next look shows only what came since.'}
            </p>
          </>
        ) : (
          <>
            {!hasNews && before !== null && (
              <details className="lookout-more">
                <summary>{beforeLine(kind, before)}</summary>
                <SeenList
                  label={
                    kind === 'folder' ? 'Files that were new' : 'Headlines that were new'
                  }
                  items={before.items}
                  total={before.count}
                />
              </details>
            )}
            <details className="lookout-more">
              <summary>
                {kind === 'folder'
                  ? `All files, the newest first (${String(looked.total)})`
                  : `All headlines, the newest first (${String(looked.total)})`}
              </summary>
              {everything}
            </details>
          </>
        )}
        <RepeatPanel
          looked={looked}
          said={said?.text ?? null}
          disabled={busy}
          onSaving={setSaving}
          onChange={(next, text) => {
            onRepeat(next);
            say(text);
          }}
        />
        <details className="lookout-more">
          <summary>What counts as new?</summary>
          <p className="field-hint">
            {kind === 'folder'
              ? 'A file with a new name counts, and a file that was replaced by a new version. Folders inside this folder count too. Hidden files, unfinished downloads and folders that programs fill, such as node_modules, are left out. A file that is still being written counts when it is done.'
              : 'A headline counts when the site did not list it at an earlier look. If the site changes only the text of a headline, that is not new. Sites list only their latest headlines, so after a long time some may be gone before Orchevia can see them.'}
          </p>
        </details>
        {repeat === null && kind === 'folder' && (
          <p className="field-hint">
            Orchevia only looks. It never opens, moves or changes your files.
          </p>
        )}
      </div>
      <div className="modal-footer">
        <button type="button" className="btn" disabled={busy} onClick={onBack}>
          {kind === 'folder' ? 'Choose another folder' : 'Choose another site'}
        </button>
        <button
          type="button"
          className="btn btn-primary"
          disabled={busy || saving}
          onClick={onLook}
        >
          Look again
        </button>
      </div>
    </>
  );
}

/** `900` seconds as a whole sentence. */
function everyLook(seconds: number): string {
  return seconds === 60
    ? 'Orchevia looks here every minute.'
    : `Orchevia looks here every ${everyText(seconds)}.`;
}

function RepeatPanel({
  looked,
  said,
  disabled,
  onSaving,
  onChange,
}: {
  looked: Looked;
  /** What came of the last press here. */
  said: string | null;
  disabled: boolean;
  onSaving: (saving: boolean) => void;
  onChange: (repeat: Repeat | null, said: string) => void;
}): React.JSX.Element {
  const { kind, place, name, repeat } = looked;
  const close = useAppStore((s) => s.setLookout);
  const setView = useAppStore((s) => s.setView);
  const selectWorkflow = useAppStore((s) => s.selectWorkflow);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  // The button becomes a switch, which then has the keyboard.
  const panel = useRef<HTMLElement>(null);
  const told = repeat !== null;
  const wasTold = useRef(told);
  useEffect(() => {
    if (told && !wasTold.current && document.activeElement === document.body)
      panel.current?.querySelector<HTMLElement>('[role="switch"]')?.focus();
    wasTold.current = told;
  }, [told]);
  const reload = (): void => {
    const { refreshAutomations, refreshWorkflows } = useAppStore.getState();
    void Promise.all([refreshWorkflows(), refreshAutomations()]).catch(() => undefined);
  };
  const { resuming, resume, question } = useResume({
    onError: setProblem,
    onChanged: (latest) => {
      reload();
      if (!latest || !repeat || latest.workflowId !== repeat.workflowId) {
        onChange(
          null,
          latest
            ? 'This automation was changed meanwhile. Try again.'
            : 'This automation was deleted.',
        );
        return;
      }
      onChange(
        { ...repeat, enabled: latest.enabled, everySecs: latest.checkIntervalSecs },
        '',
      );
    },
    onResumed: (watcher, told) => {
      reload();
      if (repeat === null) return;
      onChange(
        { ...repeat, enabled: true },
        told > 0
          ? told === 1
            ? 'It comes to your Inbox now.'
            : 'They come to your Inbox now.'
          : watcher.kind === 'folder'
            ? 'Orchevia tells you about files that come from now on.'
            : 'Orchevia tells you about headlines that come from now on.',
      );
    },
  });
  const save = (job: () => Promise<void>): void => {
    setSaving(true);
    setProblem(null);
    job()
      .then(reload)
      .catch((err: unknown) => {
        setProblem(errorMessage(err));
      })
      .finally(() => {
        setSaving(false);
      });
  };
  const start = (): void => {
    save(async () => {
      const made = await getBackend().repeatLookout(kind, place);
      onChange(
        made,
        kind === 'folder'
          ? 'Orchevia tells you about files that come from now on.'
          : 'Orchevia tells you about headlines that come from now on.',
      );
    });
  };
  const pause = (now: Repeat): void => {
    save(async () => {
      const all = await getBackend().listWatchers();
      const watcher = all.find((one) => one.id === now.watcherId);
      if (watcher === undefined) {
        onChange(null, 'This automation was deleted.');
        return;
      }
      if (watcher.workflowId !== now.workflowId)
        throw new Error('This automation was changed meanwhile. Try again.');
      await getBackend().saveWatcher({ ...watcher, enabled: false }, watcher);
      onChange(
        { ...now, enabled: false },
        'Paused. Orchevia does not look by itself now.',
      );
    });
  };
  const working = saving || resuming !== null;
  useEffect(() => onSaving(working), [working, onSaving]);
  const busy = disabled || working;
  const away = (go: () => void): void => {
    close(null);
    go();
  };
  return (
    <section className="lookout-repeat" aria-label="Tell me by itself" ref={panel}>
      {repeat === null ? (
        <>
          <button type="button" className="btn" disabled={busy} onClick={start}>
            Tell me when something new comes
          </button>
          <p className="field-hint">
            {kind === 'folder'
              ? 'Orchevia then looks every minute and puts the names of new files into your Inbox. The computer has to be on with Orchevia open. What comes while it is closed is told when you open it again.'
              : 'Orchevia then looks every 15 minutes and puts new headlines into your Inbox. The computer has to be on with Orchevia open. What comes while it is closed is told when you open it again, if the site still lists it.'}
          </p>
        </>
      ) : (
        <>
          {repeat.onlyTells && (
            <div className="lookout-switch">
              <span>Tell me when something new comes</span>
              <Switch
                checked={repeat.enabled}
                label={`Tell me when something new comes in ${name}`}
                title={repeat.enabled ? 'Pause' : 'Resume'}
                onText="On"
                offText="Paused"
                busy={working}
                disabled={disabled}
                onChange={(on) => {
                  setProblem(null);
                  if (on)
                    resume({
                      id: repeat.watcherId,
                      name: `New in ${name}`,
                      kind,
                      onlyTells: repeat.onlyTells,
                    });
                  else pause(repeat);
                }}
              />
            </div>
          )}
          <p className="field-hint">
            {!repeat.onlyTells
              ? 'The automation of this place does more than tell you what is new. Pause or resume it in Automations. Looking here takes nothing away from it.'
              : repeat.enabled
                ? `${everyLook(repeat.everySecs)} ${
                    kind === 'folder'
                      ? 'What is new comes to your Inbox once, unless you saw it here first. The computer has to be on with Orchevia open. What comes while it is closed is told when you open it again.'
                      : 'What is new comes to your Inbox once, unless you saw it here first. The computer has to be on with Orchevia open. What comes while it is closed is told when you open it again, if the site still lists it.'
                  }`
                : 'Nothing is lost in a pause. When you resume, Orchevia shows what came in the meantime and asks whether to tell you about it or to start from now.'}
          </p>
          <div className="lookout-links">
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => {
                away(() => {
                  setView('automations');
                });
              }}
            >
              Show in Automations
            </button>
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => {
                away(() => {
                  selectWorkflow(repeat.workflowId);
                  setView('workflows');
                });
              }}
            >
              Open its workflow
            </button>
          </div>
        </>
      )}
      <p className="lookout-said" role="status">
        {said}
      </p>
      {problem !== null && (
        <Notice inline variant="error">
          <span dir="auto">{problem}</span>
        </Notice>
      )}
      {question}
    </section>
  );
}
