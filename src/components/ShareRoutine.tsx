import { useCallback, useEffect, useRef, useState } from 'react';
import { getBackend } from '../lib/backend';
import { errorMessage } from '../lib/errors';
import type { Example } from '../lib/examples';
import {
  countSentence,
  type MadeRoutine,
  type RoutineFind,
  type RoutineWish,
} from '../lib/routine';
import { KINDS } from '../lib/share-copy';
import type { StoredWorkflow } from '../lib/workflow';
import { confirmDialog } from './ConfirmDialog';
import { CaseView } from './Examples';
import { MakeUpExample } from './MakeUpExample';
import { Modal } from './Modal';
import { Notice, useNoticeMessage } from './Notice';
import { RoutineSection, RoutineView } from './RoutineView';
import { Segmented } from './Segmented';

type Choice = 'replace' | 'keep' | 'open';

/** The examples of the workflow: those that may go, and those that stay. */
function ChooseExamples({
  examples,
  chosen,
  disabled,
  onChoose,
  onChanged,
  onMakeUp,
  onOpenExamples,
  onError,
}: {
  examples: readonly Example[];
  chosen: ReadonlySet<string>;
  disabled: boolean;
  onChoose: (id: string, on: boolean) => void;
  onChanged: (id: string) => void;
  onMakeUp: (example: Example) => void;
  onOpenExamples: () => void;
  onError: (error: unknown) => void;
}): React.JSX.Element {
  const may = examples.filter(
    (one) => one.invented === true && one.fromN8n === undefined,
  );
  const stay = examples.filter((one) => !may.includes(one));
  const mark = (example: Example): void => {
    void confirmDialog({
      title: 'Is everything in it made up?',
      message: `The values of “${example.name}”, its texts and the answers of its steps leave this computer with the file. Say yes only when nothing in it is about a real person, company or account.`,
      confirmLabel: 'Yes, all of it is made up',
      cancelLabel: 'No',
    }).then(async (yes) => {
      if (!yes) return;
      try {
        await getBackend().saveExample({ ...example, invented: true });
        onChanged(example.id);
      } catch (err) {
        onError(err);
      }
    });
  };
  return (
    <RoutineSection title="Examples that go along">
      {may.length > 0 ? (
        <>
          <p className="field-hint">
            They let the other person try it without their own data. Only made-up examples
            can go.
          </p>
          {may.map((one) => (
            <label key={one.id} className="routine-pick">
              <input
                type="checkbox"
                checked={chosen.has(one.id)}
                disabled={disabled}
                onChange={(e) => onChoose(one.id, e.target.checked)}
              />
              <span dir="auto">{one.name}</span>
            </label>
          ))}
        </>
      ) : (
        <Notice inline variant="warn">
          There is no made-up example yet. Without one, the file shows what the workflow
          does, and does not show that it works.
        </Notice>
      )}
      {stay.length > 0 && (
        <details className="preview-details" open={may.length === 0}>
          <summary>Examples that stay on this computer</summary>
          <ul className="routine-list">
            {stay.map((one) => (
              <li key={one.id} className="routine-stays">
                <span dir="auto">{one.name}</span>
                {one.fromN8n === undefined ? (
                  <>
                    <button
                      type="button"
                      className="btn"
                      disabled={disabled}
                      aria-label={`Make one up from “${one.name}”`}
                      onClick={() => onMakeUp(one)}
                    >
                      Make one up from it
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost"
                      disabled={disabled}
                      aria-label={`“${one.name}” is made up`}
                      onClick={() => mark(one)}
                    >
                      It is made up
                    </button>
                  </>
                ) : (
                  <small className="field-hint">It compares with n8n.</small>
                )}
              </li>
            ))}
          </ul>
        </details>
      )}
      {examples.length === 0 && (
        <p>
          Run the workflow once, and keep that run as an example.{' '}
          <button type="button" className="btn btn-inline" onClick={onOpenExamples}>
            Open the examples
          </button>
        </p>
      )}
    </RoutineSection>
  );
}

/** What the rules found, and what the person wants for each. */
function Finds({
  finds,
  choices,
  disabled,
  onChoose,
}: {
  finds: readonly RoutineFind[];
  choices: Readonly<Record<string, Choice>>;
  disabled: boolean;
  onChoose: (finds: readonly RoutineFind[], choice: Choice) => void;
}): React.JSX.Element | null {
  const blocked = finds.filter(({ blocks }) => blocks);
  const rest = finds.filter(({ blocks }) => !blocks);
  const madeUp = rest.filter((one) => one.madeUp);
  if (finds.length === 0) return null;
  return (
    <RoutineSection title="Private details in it">
      {blocked.length > 0 && (
        <Notice inline variant="error">
          A password or key stands in the workflow itself. Take it out first. A step can
          use a key that you save in Settings: the file then has only its name.
          <ul>
            {blocked.map(({ value, places }) => (
              <li key={value}>
                <strong>{value}</strong> {places.join('; ')}
              </li>
            ))}
          </ul>
        </Notice>
      )}
      {rest.length > 0 && (
        <>
          <p>
            Decide for each one. Rules looked for them, and rules miss things, so read the
            whole file at the end.
          </p>
          <div className="routine-actions">
            <button
              type="button"
              className="btn"
              disabled={disabled}
              onClick={() => onChoose(rest, 'replace')}
            >
              Replace all
            </button>
            {madeUp.length > 0 && (
              <button
                type="button"
                className="btn"
                disabled={disabled}
                onClick={() => onChoose(madeUp, 'keep')}
              >
                Keep those in the examples: they are made up
              </button>
            )}
          </div>
          <div>
            {rest.map((one) => (
              <div key={one.value} className="routine-find">
                <span>
                  {KINDS[one.kind].word}: <strong dir="auto">{one.value}</strong>
                </span>
                <small className="field-hint" dir="auto">
                  {one.places.join('; ')}
                </small>
                <Segmented
                  label={`What to do with ${one.value}`}
                  size="small"
                  disabled={disabled}
                  value={choices[one.value] ?? 'open'}
                  onChange={(choice) => onChoose([one], choice)}
                  options={[
                    ...((choices[one.value] ?? 'open') === 'open'
                      ? [{ value: 'open' as const, label: 'Not decided' }]
                      : []),
                    { value: 'replace' as const, label: `Write “${one.word}”` },
                    { value: 'keep' as const, label: 'Keep it' },
                  ]}
                />
              </div>
            ))}
          </div>
        </>
      )}
    </RoutineSection>
  );
}

/**
 * Give a workflow to somebody else as one file: choose the examples, decide
 * about private details, look at the file, save it. Nothing is sent anywhere.
 */
export function ShareRoutine({
  workflow,
  onClose,
  onOpenExamples,
}: {
  workflow: StoredWorkflow;
  onClose: () => void;
  onOpenExamples: () => void;
}): React.JSX.Element {
  const [examples, setExamples] = useState<Example[] | null>(null);
  const [left, setLeft] = useState<ReadonlySet<string>>(new Set());
  const [words, setWords] = useState({ description: '', author: '', license: '' });
  const [choices, setChoices] = useState<Record<string, Choice>>({});
  const [made, setMade] = useState<MadeRoutine | null>(null);
  const [stale, setStale] = useState(false);
  const [makingUp, setMakingUp] = useState<Example | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage, variant, eventId] = useNoticeMessage();
  const result = useRef<HTMLElement>(null);
  const content = useRef<HTMLElement>(null);

  const load = useCallback(async (): Promise<void> => {
    try {
      setExamples(await getBackend().listExamples(workflow.id));
    } catch (err) {
      setExamples([]);
      setError(errorMessage(err));
    }
  }, [workflow.id]);
  useEffect(() => {
    let alive = true;
    getBackend()
      .listExamples(workflow.id)
      .then((found) => {
        if (alive) setExamples(found);
      })
      .catch((err: unknown) => {
        if (!alive) return;
        setExamples([]);
        setError(errorMessage(err));
      });
    return () => {
      alive = false;
    };
  }, [workflow.id]);

  const chosen = new Set(
    (examples ?? [])
      .filter((one) => one.invented === true && one.fromN8n === undefined)
      .map(({ id }) => id)
      .filter((id) => !left.has(id)),
  );
  const change = (what: () => void): void => {
    what();
    setStale(true);
    setMessage(null);
  };
  const make = (): void => {
    setBusy(true);
    setError(null);
    setMessage(null);
    const wish: RoutineWish = {
      ...words,
      examples: [...chosen],
      decisions: Object.entries(choices)
        .filter(([, choice]) => choice !== 'open')
        .map(([value, choice]) => ({ value, keep: choice === 'keep' })),
    };
    getBackend()
      .makeRoutine(workflow.id, wish)
      .then((next) => {
        setMade(next);
        setStale(false);
        // What was found is below the form.
        requestAnimationFrame(() => {
          const place = next.file === null ? result.current : content.current;
          place?.focus({ preventScroll: true });
          place?.scrollIntoView({ block: 'start' });
        });
      })
      .catch((err: unknown) => setError(errorMessage(err)))
      .finally(() => setBusy(false));
  };
  const save = (file: string, name: string): void => {
    setBusy(true);
    setError(null);
    getBackend()
      .saveTextAs(name, file)
      .then((path) => {
        if (path !== null) setMessage(`Saved the file to ${path}.`);
      })
      .catch((err: unknown) => setError(errorMessage(err)))
      .finally(() => setBusy(false));
  };
  const ready = made?.file != null && made.opened !== null && !stale;
  const open = (made?.finds ?? []).some(
    (one) => !one.blocks && (choices[one.value] ?? 'open') === 'open',
  );
  const blocked = (made?.finds ?? []).some(({ blocks }) => blocks);

  return (
    <Modal
      label="Share with examples"
      className="routine-page"
      maxWidth={760}
      onClose={onClose}
      closeDisabled={busy}
    >
      <h3 className="modal-title">
        <bdi dir="auto">Share “{workflow.name}”</bdi>
      </h3>
      <div className="modal-body">
        <p>
          You save one file and give it to somebody. They read what it does, try it on
          made-up examples, and connect their own things after that. Your keys, accounts,
          folders and runs stay here.
        </p>
        {message !== null && (
          <Notice variant={variant} eventId={eventId} onDismiss={() => setMessage(null)}>
            {message}
          </Notice>
        )}
        {makingUp !== null ? (
          <MakeUpExample
            example={makingUp}
            workflow={workflow.definition}
            names={(examples ?? []).map((one) => one.name)}
            onCancel={() => setMakingUp(null)}
            onMade={() => {
              setMakingUp(null);
              change(() => void load());
            }}
          />
        ) : (
          <>
            {examples === null ? (
              <p role="status">Looking for the examples…</p>
            ) : (
              <ChooseExamples
                examples={examples}
                chosen={chosen}
                disabled={busy}
                onChoose={(id, on) =>
                  change(() =>
                    setLeft((old) => {
                      const next = new Set(old);
                      if (on) next.delete(id);
                      else next.add(id);
                      return next;
                    }),
                  )
                }
                onChanged={() => change(() => void load())}
                onMakeUp={setMakingUp}
                onOpenExamples={onOpenExamples}
                onError={(err) => setError(errorMessage(err))}
              />
            )}
            <RoutineSection title="Your words about it">
              <label className="routine-field">
                <span>What it is good for</span>
                <textarea
                  className="textarea prose"
                  dir="auto"
                  rows={3}
                  value={words.description}
                  disabled={busy}
                  onChange={(e) =>
                    change(() => setWords({ ...words, description: e.target.value }))
                  }
                />
              </label>
              <label className="routine-field">
                <span>Your name in the file (only if you want)</span>
                <input
                  className="input"
                  dir="auto"
                  value={words.author}
                  disabled={busy}
                  autoComplete="off"
                  onChange={(e) =>
                    change(() => setWords({ ...words, author: e.target.value }))
                  }
                />
              </label>
              <label className="routine-field">
                <span>Licence (only if you want)</span>
                <input
                  className="input"
                  dir="auto"
                  value={words.license}
                  placeholder="For example: MIT, or: for our team only"
                  disabled={busy}
                  onChange={(e) =>
                    change(() => setWords({ ...words, license: e.target.value }))
                  }
                />
              </label>
            </RoutineSection>
            {made !== null && (
              <section
                ref={result}
                tabIndex={-1}
                className="routine-view routine-result"
                aria-label="The file"
              >
                <Finds
                  finds={made.finds}
                  choices={choices}
                  disabled={busy}
                  onChoose={(finds, choice) =>
                    change(() =>
                      setChoices((old) => ({
                        ...old,
                        ...Object.fromEntries(finds.map(({ value }) => [value, choice])),
                      })),
                    )
                  }
                />
                {ready && (
                  <section
                    ref={content}
                    tabIndex={-1}
                    className="routine-view routine-result"
                    aria-label="What is in the file"
                  >
                    <h4 className="routine-title">What is in the file</h4>
                    {made.proof !== null && made.proof.count.examples > 0 && (
                      <RoutineSection title="The test, as somebody else sees it">
                        <p role="status">{countSentence(made.proof.count)}</p>
                        {made.proof.count.same < made.proof.count.examples && (
                          <Notice inline variant="warn">
                            The file says this to everybody who opens it. After a change
                            of a step or of its AI, test the examples again first.{' '}
                            <button
                              type="button"
                              className="btn btn-inline"
                              onClick={onOpenExamples}
                            >
                              Open the examples
                            </button>
                          </Notice>
                        )}
                        <ul className="examples-list">
                          {made.proof.cases.map((one) => (
                            <CaseView
                              key={one.exampleId}
                              one={one}
                              workflow={made.opened?.workflow ?? workflow.definition}
                            />
                          ))}
                        </ul>
                      </RoutineSection>
                    )}
                    <RoutineView
                      opened={made.opened as NonNullable<typeof made.opened>}
                      own
                    />
                    <RoutineSection title="What stays here">
                      <ul className="routine-list">
                        {made.leftOut.map((one) => (
                          <li key={one}>{one}</li>
                        ))}
                      </ul>
                    </RoutineSection>
                  </section>
                )}
              </section>
            )}
          </>
        )}
      </div>
      {makingUp === null && (
        <div className="modal-footer">
          {error !== null && (
            <Notice inline variant="error" style={{ marginBottom: 12 }}>
              {error}
            </Notice>
          )}
          {made !== null && !busy && !ready && (open || blocked) && (
            <span className="field-hint" role="status">
              {blocked
                ? 'The file waits until the key is out of the workflow.'
                : 'The file waits for your decisions.'}
            </span>
          )}
          {ready ? (
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy}
              onClick={() => save(made.file as string, made.fileName)}
            >
              Save the file…
            </button>
          ) : (
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy || examples === null || (made !== null && !stale)}
              onClick={make}
            >
              {busy
                ? 'Testing…'
                : made === null
                  ? 'Test it and look for private details'
                  : 'Test it again'}
            </button>
          )}
        </div>
      )}
    </Modal>
  );
}
