// One entry that waits: what it says, what is different, and what to do (v1.2.0).
import { useEffect, useId, useRef, useState } from 'react';
import { getBackend } from '../lib/backend';
import { errorMessage } from '../lib/errors';
import { OUTCOME_NAMES } from '../lib/record-presets';
import type { RecordCheck, RecordDo, RecordEntry } from '../lib/record-review';
import { shown } from '../lib/language';
import { doWords, effectWords, sourceOf } from '../lib/record-words';
import type { RecordProblem, Typed } from '../lib/records';
import { formatRelative, formatTime } from '../lib/time';
import { Notice } from './Notice';

/**
 * The corrections that are open, with what was typed and not saved yet. Leaving
 * the page loses nothing.
 */
const drafts = new Map<number, Typed>();

export const __forgetCorrectionsForTests = (): void => drafts.clear();

export type Decide = (entry: RecordEntry, act: RecordDo, values?: Typed) => void;

const CHECK_AFTER_MS = 400;

function Row({ name, line }: { name: string; line: string }): React.JSX.Element {
  return (
    <div className="record-row">
      <span className="field-hint">{name}</span>
      <pre className="step-sample" tabIndex={0} dir="auto" aria-label={name}>
        {line}
      </pre>
    </div>
  );
}

/** The rows as they are in the file, before a press writes them. */
function Rows({ head, entry }: { head: string; entry: RecordEntry }): React.JSX.Element {
  const { oldRow, newRow, outcome } = entry;
  return (
    <>
      {oldRow !== undefined && <Row name="The row in the table now" line={oldRow} />}
      {newRow !== undefined && (
        <Row
          name={outcome === 'revised' ? 'The row that replaces it' : 'The new row'}
          line={outcome === 'revised' || head === '' ? newRow : `${head}\n${newRow}`}
        />
      )}
    </>
  );
}

function Problems({ problems }: { problems: RecordProblem[] }): React.JSX.Element | null {
  if (problems.length === 0) return null;
  return (
    <ul className="record-problems">
      {problems.map(({ field, why }, at) => (
        <li key={`${field}${String(at)}`}>
          <bdi>{shown(why)}</bdi>
        </li>
      ))}
    </ul>
  );
}

function Differences({ entry }: { entry: RecordEntry }): React.JSX.Element | null {
  if (entry.differences.length === 0) return null;
  return (
    <div className="record-differences">
      <table>
        <caption className="sr-only">What is different</caption>
        <thead>
          <tr>
            <th scope="col">Field</th>
            <th scope="col">{entry.twin === undefined ? 'In the table' : 'Before'}</th>
            <th scope="col">New</th>
          </tr>
        </thead>
        <tbody>
          {entry.differences.map((one) => (
            <tr key={one.field}>
              <th scope="row" dir="auto">
                {one.field}
              </th>
              <td dir="auto">{one.old === '' ? 'Nothing' : one.old}</td>
              <td dir="auto">
                <strong>{one.new}</strong>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Correct values, and see what that does before it is saved. */
function Correction({
  entry,
  head,
  looks,
  busy,
  onDecide,
  onClose,
}: {
  entry: RecordEntry;
  head: string;
  looks: number;
  busy: boolean;
  onDecide: Decide;
  onClose: () => void;
}): React.JSX.Element {
  const id = useId();
  const first = useRef<HTMLInputElement>(null);
  const [values, setValues] = useState<Typed>(() => drafts.get(entry.id) ?? {});
  const [found, setFound] = useState<{ check: RecordCheck; values: Typed } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  // Words that come after the press would be lost with the entry.
  const [sent, setSent] = useState(false);
  const saving = sent && busy;
  // Where the first thing to correct is.
  const [start] = useState(() =>
    Math.max(
      0,
      entry.values.findIndex(({ field }) =>
        entry.problems.some((one) => one.field === field),
      ),
    ),
  );
  useEffect(() => first.current?.focus(), []);
  useEffect(() => {
    if (Object.keys(values).length === 0) return;
    let alive = true;
    const timer = setTimeout(() => {
      getBackend()
        .checkRecord(entry.id, values)
        .then((check) => {
          if (!alive) return;
          setProblem(null);
          setFound({ check, values });
        })
        .catch((err: unknown) => {
          if (alive) setProblem(errorMessage(err));
        });
    }, CHECK_AFTER_MS);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [values, entry.id, looks]);
  const put = (field: string, text: string): void => {
    const next = { ...values, [field]: text };
    drafts.set(entry.id, next);
    setValues(next);
    setSent(false);
  };
  const changed = Object.keys(values).length > 0;
  const check = changed && found?.values === values ? found.check : null;
  const wrong = check?.entry.problems ?? entry.problems;
  return (
    <div className="record-correction">
      {entry.values.map((value, at) => {
        const problems = wrong.filter((one) => one.field === value.field);
        const may = problems.flatMap((one) => one.may ?? []);
        return (
          <div className="field" key={value.field}>
            <label className="field-label" htmlFor={`${id}-${String(at)}`}>
              <span dir="auto">{value.field}</span>
            </label>
            <input
              id={`${id}-${String(at)}`}
              ref={at === start ? first : undefined}
              className="input"
              dir="auto"
              aria-invalid={problems.length > 0}
              aria-describedby={
                problems.length > 0 ? `${id}-${String(at)}-why` : undefined
              }
              value={values[value.field] ?? value.text}
              readOnly={saving}
              onChange={(e) => put(value.field, e.target.value)}
            />
            {problems.length > 0 && (
              <span className="field-hint" id={`${id}-${String(at)}-why`} dir="auto">
                {problems.map(({ why }) => why).join(' ')}
              </span>
            )}
            {may.length > 0 && (
              <div className="record-may" role="group" aria-label={`${value.field} is`}>
                {may.map((one) => (
                  <button
                    key={one}
                    type="button"
                    className="btn"
                    disabled={saving}
                    onClick={() => put(value.field, one)}
                  >
                    {one}
                  </button>
                ))}
              </div>
            )}
          </div>
        );
      })}
      <div aria-live="polite" className="record-effect">
        {!changed && (
          <p className="field-hint">
            Correct a value to see what becomes of this entry. Nothing is saved until you
            say so.
          </p>
        )}
        {changed && check === null && problem === null && (
          <p className="field-hint">Checking…</p>
        )}
        {check !== null && (
          <>
            <p>
              <span className={`status-pill ${OUTCOME_NAMES[check.entry.outcome].look}`}>
                {OUTCOME_NAMES[check.entry.outcome].label}
              </span>{' '}
              <strong dir="auto">{check.entry.title}</strong>
            </p>
            <Differences entry={check.entry} />
            <Rows head={head} entry={check.entry} />
            {check.others.length > 0 && (
              <>
                <p>This also changes other entries:</p>
                <ul className="record-problems">
                  {check.others.map((one) => (
                    <li key={one.id}>
                      <bdi>{shown(effectWords(one.title, one.before, one.after))}</bdi>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </>
        )}
      </div>
      {problem !== null && (
        <Notice inline variant="error">
          {problem}
        </Notice>
      )}
      <div className="record-buttons">
        {check?.entry.can
          .filter((act) => act !== 'skip')
          .map((act, at) => (
            <button
              key={act}
              type="button"
              className={at === 0 ? 'btn btn-primary' : 'btn'}
              disabled={busy}
              onClick={() => {
                setSent(true);
                onDecide(check.entry, act, values);
              }}
            >
              {doWords(act, check.entry.outcome)}
            </button>
          ))}
        <button
          type="button"
          className="btn btn-ghost"
          disabled={saving}
          onClick={onClose}
        >
          Do not correct it
        </button>
      </div>
    </div>
  );
}

export function RecordCard({
  entry,
  head,
  looks,
  twin,
  busy,
  may,
  onDecide,
  onCorrecting,
  onOpenRun,
}: {
  entry: RecordEntry;
  /** The names of the columns, as the table has them. */
  head: string;
  /** How often the table was read. */
  looks: number;
  /** The entry before it that has the same record. */
  twin: RecordEntry | undefined;
  busy: boolean;
  /** Whether this window can decide, and not only look. */
  may: boolean;
  onDecide: Decide;
  /** A correction of this entry was opened or closed. */
  onCorrecting: () => void;
  onOpenRun: () => void;
}): React.JSX.Element {
  const id = useId();
  const [correcting, setCorrecting] = useState(() => may && drafts.has(entry.id));
  const button = useRef<HTMLButtonElement>(null);
  const { label, look } = OUTCOME_NAMES[entry.outcome];
  const source = sourceOf(entry);
  const title = entry.title === '' ? 'An entry without a name' : entry.title;
  return (
    <li>
      <article className="record-card" aria-labelledby={`${id}-title`}>
        <div className="record-card-head">
          <span className={`status-pill ${look}`}>{label}</span>
          <h3 id={`${id}-title`} dir="auto">
            {title}
          </h3>
          {source !== '' && (
            <span className="record-source" dir="auto">
              {source}
            </span>
          )}
        </div>
        <Problems problems={entry.problems} />
        {twin !== undefined && (
          <p className="field-hint" dir="auto">
            {`Another entry here is about the same record: “${twin.title}”. Decide about that one first.`}
          </p>
        )}
        {!(correcting && may) && (
          <>
            <Differences entry={entry} />
            <dl className="record-values">
              {entry.values
                .filter(({ text }) => text.trim() !== '')
                .map((value) => (
                  <div key={value.field} className={value.clear ? '' : 'is-unclear'}>
                    <dt>
                      <bdi>{value.field}</bdi>
                    </dt>
                    <dd>
                      <bdi>{value.text}</bdi>
                      {value.typed === true && (
                        <span className="field-hint">You typed this.</span>
                      )}
                    </dd>
                  </div>
                ))}
            </dl>
            {entry.outcome === 'revised' ? (
              <Rows head={head} entry={entry} />
            ) : (
              (entry.newRow ?? entry.oldRow) !== undefined && (
                <details className="record-more">
                  <summary>
                    {entry.newRow === undefined
                      ? 'The row in the table'
                      : 'The row that is added'}
                  </summary>
                  <Rows head={head} entry={entry} />
                </details>
              )
            )}
          </>
        )}
        <details className="record-more">
          <summary>What the step got</summary>
          <dl className="record-values">
            {entry.came.map((part, at) => (
              <div key={at}>
                <dt>
                  <bdi>{part.name}</bdi>
                </dt>
                <dd>
                  <bdi>{part.text.trim() === '' ? 'Nothing' : part.text}</bdi>
                </dd>
              </div>
            ))}
          </dl>
          <p className="field-hint">
            <span dir="auto">{entry.workflowName}</span>{' '}
            <time dateTime={entry.createdAt} title={formatTime(entry.createdAt)}>
              {formatRelative(entry.createdAt)}
            </time>
          </p>
          <button type="button" className="btn btn-ghost" onClick={onOpenRun}>
            Open the run
          </button>
        </details>
        {may && correcting && (
          <Correction
            entry={entry}
            head={head}
            looks={looks}
            busy={busy}
            onDecide={onDecide}
            onClose={() => {
              drafts.delete(entry.id);
              onCorrecting();
              setCorrecting(false);
              requestAnimationFrame(() => button.current?.focus());
            }}
          />
        )}
        {may && !correcting && (
          <div className="record-buttons">
            {entry.can.map((act) => (
              <button
                key={act}
                type="button"
                className={act === 'add' || act === 'replace' ? 'btn btn-primary' : 'btn'}
                aria-describedby={`${id}-title`}
                disabled={busy}
                onClick={() => onDecide(entry, act)}
              >
                {doWords(act, entry.outcome)}
              </button>
            ))}
            <button
              ref={button}
              type="button"
              className="btn"
              aria-describedby={`${id}-title`}
              disabled={busy}
              onClick={() => {
                // From now on only its own buttons decide about it.
                drafts.set(entry.id, {});
                onCorrecting();
                setCorrecting(true);
              }}
            >
              Correct a value
            </button>
          </div>
        )}
      </article>
    </li>
  );
}

/** Whether the person is correcting this entry, also before the first word. */
export const hasCorrection = (id: number): boolean => drafts.has(id);

/** A decision is made, so what was typed for it is not needed any more. */
export const forgetCorrection = (id: number): boolean => drafts.delete(id);
