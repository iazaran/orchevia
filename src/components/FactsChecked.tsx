// What is known about the facts and promises in a text (v1.2.0): each one with
// the exact words of its source, and those without one marked in the text.
import { useId } from 'react';
import { shown } from '../lib/language';
import { spokenTime, type Claim, type ClaimVerdict, type Passage } from '../lib/claims';
import {
  markProblems,
  isOutOfDate,
  noteKey,
  openProblems,
  type OutgoingPart,
  type TextCheck,
} from '../lib/fact-check';
import './FactsChecked.css';

const VERDICTS: Record<ClaimVerdict, { pill: string; label: string }> = {
  supported: { pill: 'status-succeeded', label: 'Has a source' },
  contradicted: { pill: 'status-failed', label: 'Does not match a source' },
  unclear: { pill: 'status-paused', label: 'Unclear' },
  outdated: { pill: 'status-failed', label: 'Outdated' },
  notSupported: { pill: 'status-failed', label: 'No source' },
};

/** The exact words of a source, with its name and time. */
export function SourcePassage({ passage }: { passage: Passage }): React.JSX.Element {
  const time = passage.at === undefined ? null : spokenTime(passage.at);
  return (
    <figure className="fact-passage">
      <blockquote dir="auto">{passage.words}</blockquote>
      <figcaption>
        <span dir="auto">{passage.source}</span>
        {time !== null &&
          (passage.saved === true ? `, file saved on ${time}` : `, ${time}`)}
      </figcaption>
    </figure>
  );
}

/** A text with its open problems marked. */
export function MarkedText({
  part,
  checks,
}: {
  part: Pick<OutgoingPart, 'text' | 'at'>;
  checks: readonly TextCheck[];
}): React.JSX.Element {
  return (
    <>
      {markProblems(part, checks).map(({ text, problem }, index) =>
        problem === undefined ? (
          text
        ) : (
          <mark key={index} className="fact-mark" title={problem.why}>
            {text}
            <span className="sr-only"> (please look: {problem.why})</span>
          </mark>
        ),
      )}
    </>
  );
}

/** Why something without a source may go out this one time. */
function AllowOnce({
  words,
  note,
  outOfDate,
  onNote,
  locked,
}: {
  words: string;
  /** Absent until the person wants to allow it. */
  note: string | undefined;
  /** The reason that they wrote was about something else that a source said. */
  outOfDate: boolean;
  onNote: (note: string | undefined) => void;
  locked: boolean;
}): React.JSX.Element {
  const id = useId();
  if (note === undefined && !outOfDate)
    return (
      <button
        type="button"
        className="btn"
        disabled={locked}
        onClick={() => onNote('')}
        aria-label={`Allow it this one time: ${words}`}
      >
        Allow it this one time
      </button>
    );
  return (
    <div className="field fact-allow">
      {outOfDate && (
        <p className="field-hint" role="status">
          What the sources say about this is not the same any more, so your reason does
          not count. Write it again if this may still go out.
        </p>
      )}
      <label className="field-label" htmlFor={id}>
        Why may it go out? This is kept with your answer.
      </label>
      <input
        id={id}
        className="input"
        dir="auto"
        disabled={locked}
        maxLength={2000}
        value={note ?? ''}
        onChange={(event) => onNote(event.target.value)}
      />
      {(note ?? '') === '' && (
        <button
          type="button"
          className="btn"
          disabled={locked}
          onClick={() => onNote(shown('I know that this is right.'))}
        >
          I know that this is right
        </button>
      )}
      <button
        type="button"
        className="btn btn-ghost"
        disabled={locked}
        onClick={() => onNote(undefined)}
      >
        Do not allow it
      </button>
    </div>
  );
}

function OneClaim({
  claim,
  children,
}: {
  claim: Claim;
  children?: React.ReactNode;
}): React.JSX.Element {
  const { pill, label } = VERDICTS[claim.verdict];
  return (
    <li className="fact-line">
      <div className="fact-head">
        <strong dir="auto">“{claim.words}”</strong>
        <span className={`status-pill ${pill}`}>{label}</span>
      </div>
      {claim.why !== undefined && claim.why !== '' && <p>{claim.why}</p>}
      {(claim.passages ?? []).map((passage, index) => (
        <SourcePassage key={index} passage={passage} />
      ))}
      {children}
    </li>
  );
}

function OneCheck({
  check,
  named,
  notes,
  onNote,
  locked,
}: {
  check: TextCheck;
  /** Several checks looked at this text, so each one says its name. */
  named: boolean;
  notes: Readonly<Partial<Record<string, string>>>;
  onNote?: (key: string, note: string | undefined) => void;
  locked: boolean;
}): React.JSX.Element {
  const { report, allowed = [] } = check;
  const open = openProblems(check);
  const isOpen = (key: string): boolean => open.some((one) => one.key === key);
  const fine = report.claims.filter((claim) => claim.verdict === 'supported');
  const others = report.claims.filter((claim) => claim.verdict !== 'supported');
  const answer = (key: string, words: string): React.JSX.Element | null => {
    const once = allowed.find((one) => one.key === key);
    if (once !== undefined)
      return (
        <p className="fact-allowed" dir="auto">
          Allowed this one time: {once.note}
        </p>
      );
    if (!isOpen(key) || onNote === undefined) return null;
    return (
      <AllowOnce
        words={words}
        note={notes[noteKey(check, key)]}
        outOfDate={isOutOfDate(notes, noteKey(check, key))}
        onNote={(note) => onNote(noteKey(check, key), note)}
        locked={locked}
      />
    );
  };
  const { takenBack, broken = [], leftOut } = report;
  return (
    <div className="fact-check">
      <p className="fact-summary">
        {named && <strong dir="auto">{check.step}: </strong>}
        {report.summary}
      </p>
      {(takenBack !== undefined ||
        broken.length > 0 ||
        others.length > 0 ||
        leftOut !== undefined) && (
        <ul className="fact-lines">
          {takenBack !== undefined && (
            <li className="fact-line">
              <div className="fact-head">
                <strong dir="auto">{takenBack.why}</strong>
                <span className="status-pill status-failed">Not true any more</span>
              </div>
              <SourcePassage passage={takenBack.passage} />
              {answer(takenBack.key, takenBack.why)}
            </li>
          )}
          {others.map((claim) => (
            <OneClaim key={claim.key} claim={claim}>
              {answer(claim.key, claim.words)}
            </OneClaim>
          ))}
          {broken.map((one) => (
            <li key={one.key} className="fact-line">
              <div className="fact-head">
                <strong dir="auto">“{one.words}”</strong>
                <span className="status-pill status-failed">Against your rule</span>
              </div>
              <p dir="auto">{one.rule}</p>
              {answer(one.key, one.words)}
            </li>
          ))}
          {leftOut !== undefined && (
            <li className="fact-line">
              <p>
                The text is so long that {String(leftOut)} of its facts were not checked.
              </p>
              {answer('left out', 'facts that were not checked')}
            </li>
          )}
        </ul>
      )}
      {fine.length > 0 && (
        <details className="fact-fine">
          <summary>
            {fine.length === 1
              ? 'Show the fact that has a source'
              : `Show the ${String(fine.length)} facts that have a source`}
          </summary>
          <ul className="fact-lines">
            {fine.map((claim) => (
              <OneClaim key={claim.key} claim={claim} />
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

/** The result of the checks of one text. */
export function FactsChecked({
  checks,
  notes = {},
  onNote,
  locked = false,
}: {
  checks: readonly TextCheck[];
  /** What the person wrote about facts without a source, by `noteKey`. */
  notes?: Readonly<Partial<Record<string, string>>>;
  /** Absent: this person can only look. */
  onNote?: (key: string, note: string | undefined) => void;
  locked?: boolean;
}): React.JSX.Element {
  return (
    <>
      {checks.map((check) => (
        <OneCheck
          key={check.nodeId}
          check={check}
          named={checks.length > 1}
          notes={notes}
          locked={locked}
          {...(onNote && { onNote })}
        />
      ))}
    </>
  );
}
