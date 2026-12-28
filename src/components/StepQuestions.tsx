// Questions an AI step asked the person running it (v0.5.3): the form that
// answers them one at a time in Runs, and the record of what was asked and
// answered on a step's rows.
import { useEffect, useId, useRef, useState } from 'react';
import { getBackend } from '../lib/backend';
import { errorMessage } from '../lib/errors';
import { shown } from '../lib/language';
import { isMarkdown } from '../lib/markdown';
import {
  isSkippedAnswer,
  MAX_ANSWER_CHARS,
  type Answer,
  type PendingQuestions,
  type Question,
  type QuestionRound,
} from '../lib/questions';
import { useTypedDraft } from '../lib/typed-drafts';
import { MarkdownText } from './Markdown';
import { Notice } from './Notice';

interface Draft {
  choices: string[];
  text: string;
}

const EMPTY: Draft = { choices: [], text: '' };
const NOTHING: Record<string, Draft> = {};

const isAnswered = (draft: Draft | undefined): boolean =>
  draft !== undefined && (draft.choices.length > 0 || draft.text.trim() !== '');

const titleOf = (question: Question, index: number): string =>
  question.header !== undefined && question.header !== ''
    ? question.header
    : `Question ${String(index + 1)}`;

/** The answer as one line: choices, then typed text. */
export function answerText(answer: Answer | Draft | undefined): string {
  if (answer === undefined) return '';
  const parts: string[] = [];
  if ((answer.choices ?? []).length > 0) parts.push((answer.choices ?? []).join(', '));
  const text = (answer.text ?? '').trim();
  if (text !== '') parts.push(text);
  return parts.join(' — ');
}

function IntroText({ text }: { text: string }): React.JSX.Element {
  return isMarkdown(text) ? (
    <MarkdownText text={text} />
  ) : (
    <p dir="auto" className="questions-intro-text">
      {text}
    </p>
  );
}

/**
 * The questions one waiting step asked, answered one at a time: options as
 * cards (one, or any that apply), a typed answer, "Let the AI decide", then a
 * review before the answers are sent. Number keys pick options; Enter moves on.
 */
export function QuestionsPanel({
  runId,
  pending,
  stepName,
  allowed,
  onAnswered,
}: {
  runId: string;
  pending: PendingQuestions;
  stepName: string;
  /** The rounds the step may ask, when its workflow is known. */
  allowed: number | null;
  onAnswered: () => void;
}): React.JSX.Element {
  const items = pending.round.items;
  const [index, setIndex] = useState(0);
  const [kept, setDrafts] = useTypedDraft<Record<string, Draft>>(
    `answers/${runId}/${String(pending.resultId)}`,
  );
  const drafts = kept ?? NOTHING;
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const reviewing = index >= items.length;
  const question = items[index];
  const draft = question === undefined ? EMPTY : (drafts[question.id] ?? EMPTY);
  const baseId = useId();
  const cardRef = useRef<HTMLDivElement | null>(null);
  const firstRender = useRef(true);

  // Moving between questions keeps the keyboard in the form.
  useEffect(() => {
    if (firstRender.current) {
      firstRender.current = false;
      return;
    }
    cardRef.current?.focus();
  }, [index]);

  const update = (id: string, next: Partial<Draft>): void => {
    setDrafts((previous) => ({
      ...previous,
      [id]: { ...(previous?.[id] ?? EMPTY), ...next },
    }));
  };
  const toggle = (q: Question, label: string): void => {
    const current = drafts[q.id]?.choices ?? [];
    const choices =
      q.multiSelect === true
        ? current.includes(label)
          ? current.filter((c) => c !== label)
          : [...current, label]
        : current.includes(label)
          ? []
          : [label];
    update(q.id, { choices });
  };
  const go = (to: number): void => {
    setError(null);
    setIndex(Math.max(0, Math.min(items.length, to)));
  };
  const decideForMe = (): void => {
    if (question === undefined) return;
    update(question.id, { choices: [], text: '' });
    go(index + 1);
  };
  const send = async (): Promise<void> => {
    setSending(true);
    setError(null);
    const answers: Answer[] = items.map((q) => {
      const d = drafts[q.id] ?? EMPTY;
      const text = d.text.trim();
      return {
        id: q.id,
        ...(d.choices.length > 0 ? { choices: d.choices } : {}),
        ...(text !== '' ? { text } : {}),
      };
    });
    try {
      await getBackend().answerQuestions(runId, pending.resultId, answers);
      onAnswered();
      setDrafts(undefined);
    } catch (err) {
      setError(errorMessage(err));
      setSending(false);
    }
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    if (question === undefined || sending) return;
    const typing = event.target instanceof HTMLTextAreaElement;
    if (event.key === 'Enter' && (!typing || event.ctrlKey || event.metaKey)) {
      if (event.target instanceof HTMLButtonElement) return;
      event.preventDefault();
      go(index + 1);
      return;
    }
    if (typing || event.ctrlKey || event.metaKey || event.altKey) return;
    const number = Number(event.key);
    const option =
      Number.isInteger(number) && number >= 1
        ? question.options?.[number - 1]
        : undefined;
    if (option !== undefined) {
      event.preventDefault();
      toggle(question, option.label);
    }
  };

  const answeredCount = items.filter((q) => isAnswered(drafts[q.id])).length;
  const intro = pending.round.intro ?? '';

  return (
    <section
      className="questions-panel"
      aria-label={`Questions from ${stepName}`}
      id={`questions-${String(pending.resultId)}`}
    >
      <header className="questions-head">
        <span className="questions-badge" aria-hidden="true">
          ?
        </span>
        <div className="questions-head-text">
          <h3>
            {stepName} has{' '}
            {items.length === 1 ? 'a question' : `${String(items.length)} questions`} for
            you
          </h3>
          <p className="field-hint">
            {allowed !== null &&
              `Round ${String(pending.round.round)} of ${String(allowed)} · `}
            The step continues as soon as you send your answers. Anything you leave open,
            the AI decides and says what it assumed.
          </p>
          {pending.mayHaveActed && (
            <p className="questions-acted">
              This step may have sent or changed something already, and your answer starts
              it again.
            </p>
          )}
        </div>
      </header>
      {intro !== '' && (
        <details className="questions-intro" open={intro.length <= 400}>
          <summary>What the AI said before asking</summary>
          <IntroText text={intro} />
        </details>
      )}
      <ol className="questions-steps" aria-label="Questions">
        {items.map((q, i) => {
          const state =
            i === index ? 'current' : isAnswered(drafts[q.id]) ? 'answered' : 'open';
          return (
            <li key={q.id}>
              <button
                type="button"
                className={`questions-step is-${state}`}
                aria-current={i === index ? 'step' : undefined}
                title={q.question}
                onClick={() => go(i)}
              >
                <span className="questions-step-mark" aria-hidden="true">
                  {state === 'answered' ? '✓' : String(i + 1)}
                </span>
                <span className="questions-step-label">{titleOf(q, i)}</span>
                {state === 'answered' && <span className="sr-only">, answered</span>}
              </button>
            </li>
          );
        })}
        <li>
          <button
            type="button"
            className={`questions-step is-review${reviewing ? ' is-current' : ''}`}
            aria-current={reviewing ? 'step' : undefined}
            onClick={() => go(items.length)}
          >
            <span className="questions-step-mark" aria-hidden="true">
              ↵
            </span>
            <span className="questions-step-label">Review &amp; send</span>
          </button>
        </li>
      </ol>
      {question !== undefined && (
        <div
          className="question-card"
          role="group"
          aria-label={`Question ${String(index + 1)} of ${String(items.length)}`}
          tabIndex={-1}
          ref={cardRef}
          onKeyDown={onKeyDown}
        >
          <div className="question-card-top">
            {question.header !== undefined && question.header !== '' && (
              <span dir="auto" className="question-chip">
                {question.header}
              </span>
            )}
            <span className="field-hint">
              Question {index + 1} of {items.length}
              {(question.options ?? []).length > 0 &&
                (question.multiSelect === true
                  ? ' · pick any that apply'
                  : ' · pick one')}
            </span>
          </div>
          <p dir="auto" className="question-text" id={`${baseId}-q`}>
            {question.question}
          </p>
          {(question.options ?? []).length > 0 && (
            <div
              className="question-options"
              role={question.multiSelect === true ? 'group' : 'radiogroup'}
              aria-labelledby={`${baseId}-q`}
            >
              {(question.options ?? []).map((option, i) => {
                const selected = draft.choices.includes(option.label);
                return (
                  <label
                    key={option.label}
                    className={`question-option${selected ? ' is-selected' : ''}`}
                  >
                    <input
                      type={question.multiSelect === true ? 'checkbox' : 'radio'}
                      name={`${baseId}-${question.id}`}
                      checked={selected}
                      onChange={() => toggle(question, option.label)}
                    />
                    <span className="question-option-body">
                      <span dir="auto" className="question-option-label">
                        {option.label}
                      </span>
                      {option.description !== undefined && (
                        <span dir="auto" className="question-option-desc">
                          {option.description}
                        </span>
                      )}
                    </span>
                    {i < 9 && (
                      <kbd className="question-option-key" aria-hidden="true">
                        {i + 1}
                      </kbd>
                    )}
                  </label>
                );
              })}
            </div>
          )}
          <label className="field-label" htmlFor={`${baseId}-text`}>
            {(question.options ?? []).length > 0
              ? 'Something else, or more detail (optional)'
              : 'Your answer'}
          </label>
          <textarea
            id={`${baseId}-text`}
            className="textarea"
            rows={(question.options ?? []).length > 0 ? 2 : 3}
            maxLength={MAX_ANSWER_CHARS}
            placeholder={
              (question.options ?? []).length > 0
                ? 'Type your own answer or add to your choice'
                : 'Type your answer'
            }
            value={draft.text}
            onChange={(e) => update(question.id, { text: e.target.value })}
          />
          <div className="questions-nav">
            <button
              type="button"
              className="btn btn-ghost"
              disabled={index === 0}
              onClick={() => go(index - 1)}
            >
              Back
            </button>
            <button
              type="button"
              className="btn btn-ghost"
              title="Leave this one to the AI; it says what it assumed"
              onClick={decideForMe}
            >
              Let the AI decide
            </button>
            <span className="questions-nav-hint field-hint">
              {(question.options ?? []).length > 0 ? (
                <>
                  <kbd>1</kbd>
                  {(question.options ?? []).length > 1 && (
                    <>
                      –<kbd>{String((question.options ?? []).length)}</kbd>
                    </>
                  )}{' '}
                  pick · <kbd>{shown('Enter')}</kbd> next
                </>
              ) : (
                <>
                  <kbd>{shown('Ctrl')}</kbd>+<kbd>{shown('Enter')}</kbd> next
                </>
              )}
            </span>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => go(index + 1)}
            >
              {index === items.length - 1 ? 'Review answers' : 'Next'}
            </button>
          </div>
        </div>
      )}
      {reviewing && (
        <div
          className="question-card question-review"
          role="group"
          aria-label="Review your answers"
          tabIndex={-1}
          ref={cardRef}
        >
          <p className="question-text">
            {answeredCount === items.length
              ? 'All set. Check your answers, then send them.'
              : answeredCount === 0
                ? 'Nothing answered yet: the AI will decide everything and say what it assumed.'
                : `${String(answeredCount)} of ${String(items.length)} answered. The AI decides the rest and says what it assumed.`}
          </p>
          <ol className="question-review-list">
            {items.map((q, i) => {
              const answer = drafts[q.id];
              return (
                <li key={q.id}>
                  <div className="question-review-q">
                    <span className="question-chip">{titleOf(q, i)}</span>
                    <span>{q.question}</span>
                  </div>
                  <div className="question-review-a">
                    {isAnswered(answer) ? (
                      <span dir="auto">{answerText(answer)}</span>
                    ) : (
                      <span className="field-hint">The AI decides</span>
                    )}
                    <button
                      type="button"
                      className="btn btn-ghost btn-inline"
                      aria-label={`Change ${titleOf(q, i)}`}
                      onClick={() => go(i)}
                    >
                      Change
                    </button>
                  </div>
                </li>
              );
            })}
          </ol>
          {error !== null && (
            <Notice inline variant="error">
              {error}
            </Notice>
          )}
          <div className="questions-nav">
            <button
              type="button"
              className="btn btn-ghost"
              disabled={sending}
              onClick={() => go(items.length - 1)}
            >
              Back
            </button>
            <span className="questions-nav-hint" />
            <button
              type="button"
              className="btn btn-primary"
              disabled={sending}
              onClick={() => void send()}
            >
              {sending ? 'Sending…' : 'Send answers'}
            </button>
          </div>
        </div>
      )}
    </section>
  );
}

/** What a step asked in one round and, once answered, the answers. */
export function AskedQuestions({
  round,
  answers,
}: {
  round: QuestionRound;
  answers: Answer[] | null;
}): React.JSX.Element {
  return (
    <div className="asked-questions">
      {round.intro !== undefined && round.intro !== '' && (
        <IntroText text={round.intro} />
      )}
      <ol className="question-review-list">
        {round.items.map((q, i) => {
          const answer = answers?.find((a) => a.id === q.id);
          return (
            <li key={q.id}>
              <div className="question-review-q">
                <span className="question-chip">{titleOf(q, i)}</span>
                <span>{q.question}</span>
              </div>
              {answers === null ? (
                (q.options ?? []).length > 0 && (
                  <div className="question-review-a field-hint">
                    {(q.options ?? []).map((o) => o.label).join(' · ')}
                  </div>
                )
              ) : (
                <div className="question-review-a">
                  {answer !== undefined && !isSkippedAnswer(answer) ? (
                    <span dir="auto">{answerText(answer)}</span>
                  ) : (
                    <span className="field-hint">Left to the AI</span>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ol>
    </div>
  );
}
