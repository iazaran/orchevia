// What the advisor cannot see: how often, how long and who.
import { useEffect, useId, useRef, useState } from 'react';
import type {
  AdvisorTask,
  Answers,
  Per,
  Question,
  Same,
  Unknown,
  Who,
} from '../lib/advisor';
import { evidenceText, questionText, titleOf } from '../lib/advisor-text';
import { Modal } from './Modal';
import { Notice } from './Notice';
import { Said } from './Said';

const PER: { value: Per; label: string }[] = [
  { value: 'day', label: 'times a day' },
  { value: 'week', label: 'times a week' },
  { value: 'month', label: 'times a month' },
];
const SAME: { value: Same; label: string }[] = [
  { value: 'same', label: 'Nearly the same each time' },
  { value: 'partly', label: 'Partly the same' },
  { value: 'different', label: 'Different each time' },
];
const WHO: { value: Who; label: string }[] = [
  { value: 'me', label: 'You' },
  { value: 'somebody', label: 'Somebody else' },
  { value: 'both', label: 'You and somebody else' },
];

/** The answers with this one, or with "I do not know" for it. */
function answered(task: AdvisorTask, what: Unknown, value: Partial<Answers>): Answers {
  const { [what]: _before, unknown = [], ...rest } = task.answers;
  const others = unknown.filter((one) => one !== what);
  return Object.keys(value).length > 0
    ? { ...rest, ...value, unknown: others }
    : { ...rest, unknown: [...others, what] };
}

function One({
  question: { what },
  task,
  busy,
  onAnswer,
}: {
  question: Question;
  task: AdvisorTask;
  busy: boolean;
  onAnswer: (answers: Answers) => void;
}): React.JSX.Element {
  const id = useId();
  const [text, setText] = useState('');
  const [per, setPer] = useState<Per>('week');
  const count = Number(text);
  const typed = Number.isInteger(count) && count > 0;
  const give = (value: Partial<Answers>): void => onAnswer(answered(task, what, value));
  const choices = what === 'same' ? SAME : WHO;
  return (
    <>
      <h3 id={`${id}-question`} tabIndex={-1}>
        <Said>{questionText(task, what)}</Said>
      </h3>
      <p className="field-hint">
        <Said>{evidenceText(task)[0] ?? ''}</Said>
      </p>
      {what === 'times' || what === 'minutes' ? (
        <form
          className="advisor-answer"
          onSubmit={(event) => {
            event.preventDefault();
            if (!typed) return;
            give(what === 'minutes' ? { minutes: count } : { times: { count, per } });
          }}
        >
          <input
            className="input"
            type="number"
            min={1}
            max={what === 'minutes' ? 1440 : 1000}
            step={1}
            inputMode="numeric"
            aria-labelledby={`${id}-question`}
            value={text}
            onChange={(event) => setText(event.target.value)}
          />
          {what === 'minutes' ? (
            <span>minutes</span>
          ) : (
            <select
              className="input"
              aria-label="How it is counted"
              value={per}
              onChange={(event) => setPer(event.target.value as Per)}
            >
              {PER.map(({ value, label }) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          )}
          <button type="submit" className="btn btn-primary" disabled={busy || !typed}>
            Use this
          </button>
          <button
            type="button"
            className="btn"
            disabled={busy}
            onClick={() => {
              give({});
            }}
          >
            I do not know
          </button>
        </form>
      ) : (
        <div className="advisor-answer" role="group" aria-labelledby={`${id}-question`}>
          {choices.map(({ value, label }) => (
            <button
              key={value}
              type="button"
              className="btn"
              disabled={busy}
              onClick={() => {
                give({ [what]: value });
              }}
            >
              {label}
            </button>
          ))}
          <button
            type="button"
            className="btn"
            disabled={busy}
            onClick={() => {
              give({});
            }}
          >
            I do not know
          </button>
        </div>
      )}
    </>
  );
}

/** One question after the other, at most five before the person goes on. */
export function AdvisorQuestions({
  questions,
  tasks,
  busy,
  onAnswer,
}: {
  questions: readonly Question[];
  tasks: readonly AdvisorTask[];
  busy: boolean;
  onAnswer: (task: string, answers: Answers) => Promise<boolean>;
}): React.JSX.Element | null {
  const [asked, setAsked] = useState(0);
  const [most, setMost] = useState(5);
  const place = useRef<HTMLDivElement>(null);
  /** How often the person did something here. */
  const [turn, setTurn] = useState(0);
  const [question] = questions;
  const task = tasks.find(({ id }) => id === question?.task);
  const key = question ? `${question.task} ${question.what}` : '';
  useEffect(() => {
    // The pressed button is gone with its question. Whoever went on to another
    // place meanwhile stays there.
    const at = document.activeElement;
    const here = at === null || at === document.body || place.current?.contains(at);
    if (turn > 0 && here === true)
      place.current?.querySelector<HTMLElement>('[tabindex="-1"]')?.focus();
  }, [turn]);
  if ((!question || !task) && asked === 0) return null;
  const over = !question || !task;
  const left = Math.min(questions.length, most - asked);
  return (
    <section className="advisor-part" aria-labelledby="advisor-questions">
      <h2 id="advisor-questions">Your numbers</h2>
      <p>
        These answers make the result better. It is there without them too, with careful
        assumptions in their place.
      </p>
      <div className="settings-card advisor-question" ref={place}>
        {over ? (
          <p tabIndex={-1} role="status">
            Thank you, that is all. You can change your answers at each kind of work.
          </p>
        ) : left <= 0 ? (
          <>
            <p tabIndex={-1} role="status">
              Thank you. The result below has your answers in it.
            </p>
            <button
              type="button"
              className="btn"
              onClick={() => {
                setMost(asked + 5);
                setTurn((now) => now + 1);
              }}
            >
              Answer more questions
            </button>
          </>
        ) : (
          <>
            <p className="field-hint">
              {left === 1 ? '1 question' : `${String(left)} questions`}
            </p>
            <One
              key={key}
              question={question}
              task={task}
              busy={busy}
              onAnswer={(answers) => {
                void onAnswer(task.id, answers).then((done) => {
                  if (done) setAsked((now) => now + 1);
                  setTurn((now) => now + 1);
                });
              }}
            />
          </>
        )}
      </div>
    </section>
  );
}

function Pick<T extends string>({
  id,
  label,
  value,
  options,
  onChange,
}: {
  id: string;
  label: string;
  value: T | undefined;
  options: { value: T; label: string }[];
  onChange: (value: T | undefined) => void;
}): React.JSX.Element {
  return (
    <div className="field">
      <label className="field-label" htmlFor={id}>
        {label}
      </label>
      <select
        id={id}
        className="input"
        value={value ?? ''}
        onChange={(event) =>
          onChange(event.target.value === '' ? undefined : (event.target.value as T))
        }
      >
        <option value="">I do not know</option>
        {options.map((one) => (
          <option key={one.value} value={one.value}>
            {one.label}
          </option>
        ))}
      </select>
    </div>
  );
}

/** All answers about one kind of work. */
export function AdvisorAnswers({
  task,
  onSave,
  onClose,
}: {
  task: AdvisorTask;
  /** What is wrong, or null when it is kept. */
  onSave: (answers: Answers) => Promise<string | null>;
  onClose: () => void;
}): React.JSX.Element {
  const id = useId();
  const { answers, opportunity } = task;
  const [times, setTimes] = useState(String(answers.times?.count ?? ''));
  const [per, setPer] = useState<Per>(answers.times?.per ?? 'week');
  const [minutes, setMinutes] = useState(String(answers.minutes ?? ''));
  const [same, setSame] = useState(answers.same);
  const [who, setWho] = useState(answers.who);
  const [problem, setProblem] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const save = (): void => {
    const unknown = (['times', 'minutes', 'same', 'who'] as const).filter(
      (what) => ({ times, minutes, same: same ?? '', who: who ?? '' })[what] === '',
    );
    setSaving(true);
    void onSave({
      ...(times !== '' && { times: { count: Number(times), per } }),
      ...(minutes !== '' && { minutes: Number(minutes) }),
      ...(same && { same }),
      ...(who && { who }),
      ...(answers.leave && { leave: true }),
      unknown,
    }).then((wrong) => {
      setSaving(false);
      if (wrong === null) onClose();
      else setProblem(wrong);
    });
  };
  const { times: seen } = opportunity;
  return (
    <Modal label={`Your numbers for ${titleOf(task)}`} maxWidth={560} onClose={onClose}>
      <h2 className="modal-title">
        <Said>{`Your numbers for “${titleOf(task)}”`}</Said>
      </h2>
      <div className="modal-body advisor-answers">
        <div className="field">
          <label className="field-label" htmlFor={`${id}-times`}>
            How often does it happen?
          </label>
          <div className="step-row">
            <input
              id={`${id}-times`}
              className="input"
              type="number"
              min={1}
              max={1000}
              step={1}
              value={times}
              onChange={(event) => setTimes(event.target.value)}
            />
            <select
              className="input"
              aria-label="How it is counted"
              value={per}
              onChange={(event) => setPer(event.target.value as Per)}
            >
              {PER.map(({ value, label }) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </div>
          {seen?.from === 'seen' && (
            <span className="field-hint">
              {seen.low === seen.high
                ? `Seen: ${String(seen.low)} times a month. Leave it empty to use that.`
                : `Seen: ${String(seen.low)} to ${String(seen.high)} times a month. Leave it empty to use that.`}
            </span>
          )}
        </div>
        <div className="field">
          <label className="field-label" htmlFor={`${id}-minutes`}>
            How many minutes does one of them take by hand?
          </label>
          <input
            id={`${id}-minutes`}
            className="input"
            type="number"
            min={1}
            max={1440}
            step={1}
            value={minutes}
            onChange={(event) => setMinutes(event.target.value)}
          />
          <span className="field-hint">Leave it empty when you do not know.</span>
        </div>
        <Pick
          id={`${id}-same`}
          label="Is the work the same each time?"
          value={same}
          options={SAME}
          onChange={setSame}
        />
        <Pick
          id={`${id}-who`}
          label="Who does it today?"
          value={who}
          options={WHO}
          onChange={setWho}
        />
        {problem !== null && (
          <Notice inline variant="error">
            {problem}
          </Notice>
        )}
      </div>
      <div className="modal-footer">
        <button type="button" className="btn" onClick={onClose}>
          Cancel
        </button>
        <button
          type="button"
          className="btn btn-primary"
          disabled={saving}
          onClick={save}
        >
          Save
        </button>
      </div>
    </Modal>
  );
}
