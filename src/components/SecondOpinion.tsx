import { useId, useState } from 'react';
import { getBackend, mayRun } from '../lib/backend';
import { errorMessage } from '../lib/errors';
import { opinionLine, opinionNotes, pointState, quoteState } from '../lib/opinion-words';
import type { Answer, PendingQuestions } from '../lib/questions';
import {
  checkerName,
  MAX_OWN_ANSWER,
  opinionsIn,
  saidNow,
  type OpinionPoint,
  type Opinions,
  type Said,
} from '../lib/second-opinion';
import { useTypedDraft } from '../lib/typed-drafts';
import type { StoredNodeResult } from '../lib/workflow';
import { Notice } from './Notice';
import './SecondOpinion.css';

/** A quote, and whether Orchevia found it. */
function Evidence({ said }: { said: Said }): React.JSX.Element {
  const { words, found } = quoteState(said);
  return (
    <>
      {said.quote !== undefined && said.quote !== '' && (
        <blockquote className="opinion-quote" dir="auto">
          {said.quote}
        </blockquote>
      )}
      <p className="opinion-found" data-found={found}>
        <span aria-hidden="true">{found ? '✓' : '!'}</span> <bdi>{words}</bdi>
      </p>
    </>
  );
}

/** Words that an AI would rather have in the answer. */
function Instead({ said }: { said: Said }): React.JSX.Element | null {
  const { says, instead = '' } = said;
  if (says !== 'disagrees' || instead === '') return null;
  return (
    <>
      <small>It would write</small>
      <blockquote className="opinion-quote" dir="auto">
        {instead}
      </blockquote>
    </>
  );
}

/** One place of the answer, and what was said to it, one after the other. */
function Point({
  opinions,
  point,
}: {
  opinions: Opinions;
  point: OpinionPoint;
}): React.JSX.Element {
  const name = checkerName(opinions, point.by);
  const { words, pill } = pointState(point);
  const writer = opinions.writer === '' ? 'The first AI' : opinions.writer;
  const { reply, again } = point;
  // The newest words are the ones that the person can take.
  const isNew = again !== undefined && saidNow(point) === again;
  return (
    <li className="opinion-point" data-open={point.end === 'open'}>
      <div className="opinion-point-head">
        <span className={`status-pill ${pill}`}>{words}</span>
        <strong dir="auto">{name}</strong>
      </div>
      <div className="opinion-sides">
        <div>
          <small>The answer says</small>
          <blockquote className="opinion-quote" dir="auto">
            {point.words}
          </blockquote>
        </div>
        <div>
          <small>
            <bdi>{name}</bdi> says
          </small>
          {point.why !== undefined && point.why !== '' && <p dir="auto">{point.why}</p>}
          <Evidence said={point} />
          {!isNew && <Instead said={point} />}
        </div>
        {reply !== undefined && (
          <div>
            {reply.does === 'corrects' ? (
              <small>
                <bdi>{writer}</bdi> corrects it
              </small>
            ) : (
              <small>
                <bdi>{writer}</bdi> defends it
              </small>
            )}
            {reply.why !== undefined && <p dir="auto">{reply.why}</p>}
            <Evidence
              said={{
                says: 'agrees',
                words: '',
                inAnswer: true,
                ...(reply.quote !== undefined && { quote: reply.quote }),
                ...(reply.from !== undefined && { from: reply.from }),
              }}
            />
          </div>
        )}
        {again !== undefined && (
          <div>
            <small>
              After that <bdi>{name}</bdi> says
            </small>
            {isNew && again.words !== point.words && (
              <blockquote className="opinion-quote" dir="auto">
                {again.words}
              </blockquote>
            )}
            {again.why !== undefined && again.why !== '' && <p dir="auto">{again.why}</p>}
            <Evidence said={again} />
            {isNew && <Instead said={again} />}
          </div>
        )}
      </div>
    </li>
  );
}

/** What other AIs say about an answer, with every quote and whether it is real. */
export function OpinionsView({ opinions }: { opinions: Opinions }): React.JSX.Element {
  const { text, tone } = opinionLine(opinions);
  const notes = opinionNotes(opinions);
  const calm = (point: OpinionPoint): boolean => pointState(point).words === 'Agrees';
  const look = opinions.points.filter((point) => !calm(point));
  const others = opinions.points.filter(calm);
  return (
    <section className="opinions" aria-label="Second opinion">
      <p className="opinions-first" data-tone={tone}>
        <strong>{text}</strong>
      </p>
      {notes.length > 0 && (
        <ul className="opinions-notes">
          {notes.map((note) => (
            <li key={note} dir="auto">
              {note}
            </li>
          ))}
        </ul>
      )}
      {look.length > 0 && (
        <ul className="opinion-points">
          {look.map((point, at) => (
            <Point key={at} opinions={opinions} point={point} />
          ))}
        </ul>
      )}
      {others.length > 0 && (
        <details>
          <summary>
            {others.length === 1
              ? '1 point that they agree with'
              : `${String(others.length)} points that they agree with`}
          </summary>
          <ul className="opinion-points">
            {others.map((point, at) => (
              <Point key={at} opinions={opinions} point={point} />
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}

const OWN = '';

/** The person decides about a disagreement that stayed. */
export function OpinionDecision({
  runId,
  pending,
  row,
  stepName,
  onAnswered,
}: {
  runId: string;
  pending: PendingQuestions;
  /** The row that asks. */
  row: StoredNodeResult;
  stepName: string;
  onAnswered: () => void;
}): React.JSX.Element | null {
  const baseId = useId();
  const [draft, setDraft] = useTypedDraft<{ chosen: string | null; own: string | null }>(
    `decision/${runId}/${String(pending.resultId)}`,
  );
  const { chosen, own } = draft ?? { chosen: null, own: null };
  const [sending, setSending] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const opinions = opinionsIn(row);
  const question = pending.round.items[0];
  if (opinions === null || question === undefined) return null;
  const text = own ?? row.stdout;
  const ready = chosen === OWN ? text.trim() !== '' : chosen !== null;
  const send = (): void => {
    if (!ready || sending) return;
    const answer: Answer = {
      id: question.id,
      ...(chosen === OWN ? { text: text.trim() } : { choices: [chosen ?? ''] }),
    };
    setSending(true);
    setProblem(null);
    getBackend()
      .answerQuestions(runId, pending.resultId, [answer])
      .then(() => {
        onAnswered();
        setDraft(undefined);
      })
      .catch((err: unknown) => {
        setProblem(errorMessage(err));
        setSending(false);
      });
  };
  return (
    <section
      className="questions-panel opinion-decision"
      aria-label={`Decide about ${stepName}`}
      id={`questions-${String(pending.resultId)}`}
    >
      <h3>
        <bdi>{stepName}</bdi>: the AIs do not agree
      </h3>
      <OpinionsView opinions={opinions} />
      <details>
        <summary>The whole answer</summary>
        <div className="opinion-answer" dir="auto">
          {row.stdout}
        </div>
      </details>
      {mayRun() ? (
        <form
          className="question-card"
          tabIndex={-1}
          aria-label="Your decision"
          onSubmit={(event) => {
            event.preventDefault();
            send();
          }}
        >
          <fieldset className="opinion-choices" disabled={sending}>
            <legend>What counts?</legend>
            {[...(question.options ?? []), null].map((option, at) => {
              const value = option?.label ?? OWN;
              return (
                <label
                  key={at}
                  className={`question-option${chosen === value ? ' is-selected' : ''}`}
                >
                  <input
                    type="radio"
                    name={baseId}
                    checked={chosen === value}
                    onChange={() => setDraft({ chosen: value, own })}
                  />
                  <span className="question-option-body">
                    <span className="question-option-label" dir="auto">
                      {option?.label ?? 'Write the answer myself'}
                    </span>
                    <span className="question-option-desc">
                      {option === null
                        ? 'The run goes on with your words.'
                        : option.description}
                    </span>
                  </span>
                </label>
              );
            })}
          </fieldset>
          {chosen === OWN && (
            <div className="field">
              <label className="field-label" htmlFor={`${baseId}-own`}>
                Your answer
              </label>
              <textarea
                id={`${baseId}-own`}
                className="textarea prose"
                rows={8}
                dir="auto"
                maxLength={MAX_OWN_ANSWER}
                value={text}
                disabled={sending}
                onChange={(event) => setDraft({ chosen, own: event.target.value })}
              />
            </div>
          )}
          {problem !== null && (
            <Notice inline variant="error">
              {problem}
            </Notice>
          )}
          <button type="submit" className="btn btn-primary" disabled={!ready || sending}>
            {sending ? 'Sending…' : 'Send my decision'}
          </button>
        </form>
      ) : (
        <p className="field-hint">This browser may only look, so it cannot decide.</p>
      )}
    </section>
  );
}
