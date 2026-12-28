import { useMemo, useRef, useState } from 'react';
import { getBackend } from '../lib/backend';
import {
  learn,
  MAX_LESSON,
  placeText,
  reasonText,
  stillFits,
  tryOut,
  type Answers,
  type Learned,
  type Learning,
  type Lesson,
  type Question,
} from '../lib/learn';
import { computerMessage } from '../lib/lookout';
import { quoted } from '../lib/values';
import { pickValues } from '../lib/pick';
import {
  EMPTY,
  lessonExamples,
  newTeachDraft,
  taughtByAi,
  taughtWorkflow,
  TEXT_SOURCES,
  type Shown,
  type TeachDraft,
  type TextInput,
} from '../lib/taught';
import { usualProfile } from '../lib/step-choices';
import { profileOptionLabel } from '../lib/agents';
import type { Workflow } from '../lib/workflow';
import { useAppStore } from '../store';
import { CloseButton } from './CloseButton';
import { Modal } from './Modal';
import { Notice } from './Notice';
import './TeachWindow.css';

const SAMPLES: { label: string; draft: TeachDraft; other: string }[] = [
  {
    label: 'Welcome notes for bookings',
    draft: {
      name: 'Welcome notes',
      shown: [
        {
          input: 'Confirmed, Lina, 4 May, check-in 15:00',
          output:
            'Welcome, Lina. We look forward to seeing you on 4 May. Check-in starts at 15:00.',
          silent: false,
        },
        {
          input: 'Confirmed, Jules, 9 May, check-in 16:00',
          output:
            'Welcome, Jules. We look forward to seeing you on 9 May. Check-in starts at 16:00.',
          silent: false,
        },
        { input: 'Cancelled, Vale, 8 May', output: '', silent: true },
      ],
    },
    other: 'Confirmed, Noor, 11 May, check-in 15:00',
  },
  {
    label: 'Lines for release notes',
    draft: {
      name: 'Release notes',
      shown: [
        {
          input: 'fix(cart): take the discount once (#128)',
          output: '- Cart: take the discount once (#128)',
          silent: false,
        },
        {
          input: 'fix(search): find words with a hyphen (#131)',
          output: '- Search: find words with a hyphen (#131)',
          silent: false,
        },
        { input: 'chore: update the lockfile (#130)', output: '', silent: true },
      ],
    },
    other: 'fix(login): keep the session after an update (#140)',
  },
];

const lessonOf = ({ input, output, silent }: Shown): Lesson => ({
  input,
  output: silent ? null : output,
});
const isEmpty = ({ input, output }: Shown): boolean =>
  input.trim() === '' && output.trim() === '';

/** What a person decided about the result. */
interface Decided {
  answers: Answers;
  apart: Lesson[];
  from: TextInput;
  beside: boolean;
}
const UNDECIDED: Decided = { answers: {}, apart: [], from: 'text', beside: false };

/** What a text still needs, or `null`. */
function lacks(shown: Shown): string | null {
  if (shown.input.trim() === '') return 'Write or paste the text.';
  if (!shown.silent && shown.output.trim() === '')
    return 'Write the answer that you would give.';
  return null;
}

/**
 * Two texts with their answers and one that gets none become a workflow. What
 * Orchevia learned is shown and can be changed before anything is made.
 */
export function TeachWindow(): React.JSX.Element {
  const draft = useAppStore((s) => s.teachDraft);
  const setDraft = useAppStore((s) => s.setTeachDraft);
  const close = useAppStore((s) => s.setTeachOpen);
  const [learning, setLearning] = useState(false);
  const [other, setOther] = useState('');
  const [decided, setDecided] = useState(UNDECIDED);
  const [taught, setTaught] = useState('');
  const title = useRef<HTMLHeadingElement>(null);
  const used = draft.shown.filter((one) => !isEmpty(one));
  const go = (next: boolean): void => {
    // The button that was used is gone in the other part.
    title.current?.focus();
    setLearning(next);
  };
  return (
    <Modal
      label="Teach by example"
      maxWidth={760}
      className="teach-window"
      onClose={() => close(false)}
    >
      <h2 className="modal-title" ref={title} tabIndex={-1}>
        {learning ? 'What Orchevia learned' : 'Teach by example'}
      </h2>
      {learning ? (
        <Found
          name={draft.name}
          shown={used}
          firstOther={other}
          decided={decided}
          onDecided={setDecided}
          onBack={() => {
            setTaught(JSON.stringify(used));
            go(false);
          }}
          onTeach={(more) => {
            setDraft({ ...draft, shown: [...used, more] });
          }}
        />
      ) : (
        <Show
          draft={draft}
          onDraft={setDraft}
          onSample={(sample) => {
            setDraft(structuredClone(sample.draft));
            setOther(sample.other);
            setDecided(UNDECIDED);
          }}
          onLearn={() => {
            // Its number stands for one of the reasons, and other examples have others.
            if (JSON.stringify(used) !== taught)
              setDecided(({ answers: { nothing: _, ...answers }, ...rest }) => ({
                ...rest,
                answers,
              }));
            go(true);
          }}
        />
      )}
    </Modal>
  );
}

function Show({
  draft,
  onDraft,
  onSample,
  onLearn,
}: {
  draft: TeachDraft;
  onDraft: (draft: TeachDraft) => void;
  onSample: (sample: (typeof SAMPLES)[number]) => void;
  onLearn: () => void;
}): React.JSX.Element {
  const [checked, setChecked] = useState(false);
  const { shown } = draft;
  const set = (index: number, patch: Partial<Shown>): void =>
    onDraft({
      ...draft,
      shown: shown.map((one, i) => (i === index ? { ...one, ...patch } : one)),
    });
  const numbers = shown.map(
    ({ silent }, index) =>
      shown.slice(0, index + 1).filter((one) => one.silent === silent).length,
  );
  const told = shown.filter((one) => !one.silent && !isEmpty(one)).length;
  const untouched = draft.name === '' && shown.every(isEmpty);
  const problems = shown.map((one) => (isEmpty(one) ? null : lacks(one)));
  const problem =
    draft.name.trim() === ''
      ? 'Give it a name first.'
      : told < 2
        ? 'Show at least two texts with their answers.'
        : problems.some((one) => one !== null)
          ? 'One example is not complete.'
          : null;
  return (
    <form
      className="teach-form"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        setChecked(true);
        if (problem === null) onLearn();
      }}
    >
      <div className="modal-body teach">
        <p>
          Show two texts with the answer that you would write, and one that gets no
          answer. Orchevia finds the rule and makes the steps for it. No AI reads this,
          and nothing is sent.
        </p>
        {untouched && (
          <div className="teach-samples" role="group" aria-label="Try it with a sample">
            <span className="field-hint">Try it with a sample:</span>
            {SAMPLES.map((sample) => (
              <button
                key={sample.label}
                type="button"
                className="filter-chip"
                onClick={() => onSample(sample)}
              >
                {sample.label}
              </button>
            ))}
          </div>
        )}
        <div className="field">
          <label className="field-label" htmlFor="teach-name">
            What is it for?
          </label>
          <input
            id="teach-name"
            className="input"
            maxLength={120}
            placeholder="Welcome notes"
            value={draft.name}
            onChange={(e) => onDraft({ ...draft, name: e.target.value })}
          />
        </div>
        {shown.map((one, index) => {
          const number = String(numbers[index] ?? 1);
          const label = one.silent ? `Nothing to do ${number}` : `Example ${number}`;
          const own = problems[index] ?? null;
          return (
            <fieldset
              key={index}
              className={`teach-card${one.silent ? ' is-silent' : ''}`}
            >
              <legend>{one.silent && number === '1' ? 'Nothing to do' : label}</legend>
              {shown.length > 3 && (
                <CloseButton
                  variant="card"
                  label={`Remove: ${label}`}
                  onClose={() =>
                    onDraft({ ...draft, shown: shown.filter((_, i) => i !== index) })
                  }
                />
              )}
              <label className="field">
                <span className="field-label">
                  {one.silent ? 'A text that gets no answer' : 'The text'}
                </span>
                <textarea
                  className="textarea"
                  dir="auto"
                  rows={2}
                  maxLength={MAX_LESSON}
                  value={one.input}
                  onChange={(e) => set(index, { input: e.target.value })}
                />
              </label>
              {!one.silent && (
                <label className="field">
                  <span className="field-label">Your answer</span>
                  <textarea
                    className="textarea"
                    dir="auto"
                    rows={2}
                    maxLength={MAX_LESSON}
                    value={one.output}
                    onChange={(e) => set(index, { output: e.target.value })}
                  />
                </label>
              )}
              {checked && own !== null && <p className="field-error">{own}</p>}
            </fieldset>
          );
        })}
        <div className="teach-more">
          <button
            type="button"
            className="btn"
            onClick={() => onDraft({ ...draft, shown: [...shown, { ...EMPTY }] })}
          >
            Add an example
          </button>
          <button
            type="button"
            className="btn"
            onClick={() =>
              onDraft({ ...draft, shown: [...shown, { ...EMPTY, silent: true }] })
            }
          >
            Add one that gets no answer
          </button>
        </div>
        {checked && problem !== null && (
          <Notice inline variant="error">
            {problem}
          </Notice>
        )}
      </div>
      <div className="modal-footer">
        <button type="submit" className="btn btn-primary">
          Find the rule
        </button>
      </div>
    </form>
  );
}

/** The answer with the values in it marked. */
function AnswerText({ learned }: { learned: Learned }): React.JSX.Element {
  return (
    <p className="teach-answer" dir="auto">
      {learned.pieces.map((one, index) =>
        typeof one === 'string' ? (
          <span key={index}>{one}</span>
        ) : (
          <mark key={index}>{one.value}</mark>
        ),
      )}
    </p>
  );
}

/** What was learned, with names that a person can change. */
export function LearnedRule({
  learned,
  texts,
  onName,
}: {
  learned: Learned;
  texts: string[];
  onName?: (from: string, to: string) => void;
}): React.JSX.Element {
  const seen = useMemo(
    () => texts.map((text) => new Map(pickValues(text, learned.picks).values)),
    [texts, learned],
  );
  return (
    <>
      <section aria-labelledby="teach-values">
        <h3 id="teach-values" className="section-title">
          It takes these values out of a text
        </h3>
        <ul className="teach-values">
          {learned.picks.values.map(({ name, from }) => {
            const found = seen.map((values) => values.get(name) ?? '').filter(Boolean);
            return (
              <li key={name}>
                {onName === undefined ? (
                  <strong>{name}</strong>
                ) : (
                  <input
                    className="input"
                    aria-label={`Name of ${name}`}
                    defaultValue={name}
                    maxLength={60}
                    onBlur={(e) => {
                      const next = e.target.value.trim();
                      // Another value may have this name. Then it keeps its own.
                      e.target.value = name;
                      if (next !== '' && next !== name) onName(name, next);
                    }}
                  />
                )}
                <span>
                  {placeText(from)}
                  {found.length > 0 && (
                    <span className="field-hint" dir="auto">
                      {found.slice(0, 3).join(', ')}
                    </span>
                  )}
                </span>
              </li>
            );
          })}
        </ul>
      </section>
      <section aria-labelledby="teach-answer">
        <h3 id="teach-answer" className="section-title">
          It writes
        </h3>
        <AnswerText learned={learned} />
      </section>
      <section aria-labelledby="teach-nothing">
        <h3 id="teach-nothing" className="section-title">
          It does nothing, or asks you
        </h3>
        <ul className="teach-rules">
          {learned.nothing !== null && (
            <li>Nothing happens when {reasonText(learned.nothing)}.</li>
          )}
          <li>
            When a value is missing, new or not clear, it writes no answer and asks you to
            look.
          </li>
          {learned.picks.usual !== undefined && (
            <li>It also asks you when a text says more than your examples did.</li>
          )}
        </ul>
      </section>
    </>
  );
}

function Questions({
  questions,
  answers,
  onAnswers,
}: {
  questions: Question[];
  answers: Answers;
  onAnswers: (answers: Answers) => void;
}): React.JSX.Element | null {
  if (questions.length === 0) return null;
  return (
    <section aria-labelledby="teach-questions" className="teach-questions">
      <h3 id="teach-questions" className="section-title">
        {questions.length === 1 ? 'One thing to check' : 'Please check'}
      </h3>
      {questions.map((question) => {
        switch (question.ask) {
          case 'nothing':
            return (
              <fieldset key="nothing">
                <legend>When is nothing to do?</legend>
                {question.options.map((option, index) => (
                  <label key={index} className="check-row">
                    <input
                      type="radio"
                      name="teach-nothing"
                      checked={index === question.chosen}
                      onChange={() => onAnswers({ ...answers, nothing: index })}
                    />
                    When {reasonText(option)}
                  </label>
                ))}
              </fieldset>
            );
          case 'limit': {
            const written = answers.limit ?? question.chosen;
            const upTo = Number(question.nothing) > Number(question.answer);
            return (
              <div key="limit" className="field">
                <label className="field-label" htmlFor="teach-limit">
                  {upTo
                    ? `Up to which ${question.value} does it write an answer?`
                    : `From which ${question.value} on does it write an answer?`}
                </label>
                <input
                  id="teach-limit"
                  className="input"
                  inputMode="decimal"
                  value={written}
                  aria-invalid={question.wrong === true}
                  aria-describedby="teach-limit-hint"
                  onChange={(e) => onAnswers({ ...answers, limit: e.target.value })}
                />
                <span id="teach-limit-hint">
                  {question.wrong === true && (
                    <span className="field-error" role="alert">
                      {written.trim() === ''
                        ? 'A number is missing here.'
                        : `${written.trim()} does not fit your examples.`}{' '}
                      {upTo
                        ? `Write a number from ${question.answer} on, and below ${question.nothing}.`
                        : `Write a number above ${question.nothing}, and at most ${question.answer}.`}
                    </span>
                  )}
                  <span className="field-hint">
                    Your examples say nothing about the numbers between {question.nothing}{' '}
                    and {question.answer}.
                  </span>
                </span>
              </div>
            );
          }
          case 'more':
            return (
              <label key="more" className="check-row">
                <input
                  type="checkbox"
                  checked={question.stop}
                  onChange={(e) => onAnswers({ ...answers, more: e.target.checked })}
                />
                Ask me when a text says more than these values, such as a wish or a
                question
              </label>
            );
          case 'same':
            return (
              <label key={`same-${question.value}`} className="check-row">
                <input
                  type="checkbox"
                  checked={question.taken}
                  onChange={(e) =>
                    onAnswers({
                      ...answers,
                      taken: { ...answers.taken, [question.value]: e.target.checked },
                    })
                  }
                />
                {quoted(question.text)} was the same in all examples. Take it from each
                text, as {quoted(question.value)}
              </label>
            );
        }
      })}
    </section>
  );
}

function Found({
  name,
  shown,
  firstOther,
  decided,
  onDecided,
  onBack,
  onTeach,
}: {
  name: string;
  shown: Shown[];
  firstOther: string;
  decided: Decided;
  onDecided: React.Dispatch<React.SetStateAction<Decided>>;
  onBack: () => void;
  onTeach: (more: Shown) => void;
}): React.JSX.Element {
  const { answers, apart, from, beside } = decided;
  const lessons = useMemo(() => shown.map(lessonOf), [shown]);
  const found: Learning = useMemo(() => learn(lessons, answers), [lessons, answers]);
  const setAnswers = (next: Answers): void =>
    onDecided((all) => ({ ...all, answers: next }));
  const setApart = (change: (lessons: Lesson[]) => Lesson[]): void =>
    onDecided((all) => ({ ...all, apart: change(all.apart) }));
  const setFrom = (next: TextInput): void => onDecided((all) => ({ ...all, from: next }));
  const setBeside = (next: boolean): void =>
    onDecided((all) => ({ ...all, beside: next }));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const close = useAppStore((s) => s.setTeachOpen);
  const setDraft = useAppStore((s) => s.setTeachDraft);

  const make = (workflow: Workflow): void => {
    if (saving) return;
    setSaving(true);
    setError(null);
    void (async () => {
      const backend = getBackend();
      const stored = await backend.saveWorkflow(workflow);
      let kept = true;
      try {
        for (const example of lessonExamples(stored.definition, lessons, apart))
          await backend.saveExample(example);
      } catch {
        kept = false;
      }
      const store = useAppStore.getState();
      await store.refreshWorkflows();
      store.selectWorkflow(stored.id);
      const kind = TEXT_SOURCES.find(({ input }) => input === from)?.kind ?? null;
      // A page is only told as changed, so there is no text to work on beside.
      if (beside && kind !== 'pageChanged') {
        store.setView('workflows');
        store.setAlongside({
          kind: 'begin',
          workflowId: stored.id,
          ...(kind === null ? { paste: from } : { watcher: { kind } }),
        });
      } else if (kind === null) store.setView('workflows');
      else {
        store.setPendingAutomation({
          kind: 'watcher',
          workflowId: stored.id,
          preset: { kind },
        });
        store.setView('automations');
      }
      const text = kept
        ? `“${stored.name}” is ready. Your examples are under Examples and tests.`
        : `“${stored.name}” is ready, but your examples could not be kept with it.`;
      store.pushUiNotice({ content: text, text, variant: kept ? 'info' : 'error' });
      setDraft(newTeachDraft());
      close(false);
    })().catch((err: unknown) => {
      setError(computerMessage(err));
      setSaving(false);
    });
  };

  const footer = (action: React.JSX.Element | null): React.JSX.Element => (
    <div className="modal-footer">
      <button type="button" className="btn" disabled={saving} onClick={onBack}>
        Back to the examples
      </button>
      {action}
    </div>
  );
  const problem = error !== null && (
    <Notice inline variant="error">
      <span dir="auto">{error}</span>
    </Notice>
  );

  if ('missing' in found)
    return (
      <>
        <div className="modal-body teach">
          <Notice inline variant="info">
            {found.missing}
          </Notice>
        </div>
        {footer(null)}
      </>
    );
  if ('stuck' in found)
    return (
      <>
        <div className="modal-body teach">
          <Stuck parts={found.stuck} />
          <WithAi
            saving={saving}
            from={from}
            onFrom={setFrom}
            beside={beside}
            onBeside={setBeside}
            onMake={(agentId) => make(taughtByAi(name, lessons, agentId, from))}
          />
          {problem}
        </div>
        {footer(null)}
      </>
    );
  const { learned, questions } = found;
  const changed = apart.filter((one) => !stillFits(learned, one));
  const right = (lesson: Lesson): void =>
    setApart((all) => [...all.filter(({ input }) => input !== lesson.input), lesson]);
  const unclear = questions.some((one) => one.ask === 'limit' && one.wrong === true);
  return (
    <>
      <div className="modal-body teach">
        <LearnedRule
          learned={learned}
          texts={lessons.map(({ input }) => input)}
          onName={(from, to) => {
            // A second change starts from the name that was found first.
            const names = answers.names ?? {};
            const first = Object.keys(names).find((key) => names[key] === from) ?? from;
            setAnswers({ ...answers, names: { ...names, [first]: to } });
          }}
        />
        <Questions questions={questions} answers={answers} onAnswers={setAnswers} />
        <NoLongerFits
          learned={learned}
          lessons={changed}
          onRight={right}
          onForget={(lesson) => setApart((all) => all.filter((one) => one !== lesson))}
        />
        <TryOthers
          learned={learned}
          first={firstOther}
          apart={apart}
          onRight={right}
          onTeach={(more) => {
            setApart((all) => all.filter(({ input }) => input !== more.input));
            onTeach(more);
          }}
        />
        <TextsFrom value={from} onChange={setFrom} />
        <BesideFirst from={from} value={beside} onChange={setBeside} />
        {problem}
      </div>
      {footer(
        <button
          type="button"
          className="btn btn-primary"
          disabled={saving || unclear || changed.length > 0}
          onClick={() => make(taughtWorkflow(name, learned, lessons, from))}
        >
          {saving ? 'Making it…' : 'Make the workflow'}
        </button>,
      )}
    </>
  );
}

/** The offer to compare it with the own work before it acts. */
function BesideFirst({
  from,
  value,
  onChange,
}: {
  from: TextInput;
  value: boolean;
  onChange: (value: boolean) => void;
}): React.JSX.Element | null {
  if (TEXT_SOURCES.find(({ input }) => input === from)?.kind === 'pageChanged')
    return null;
  return (
    <label className="check-row">
      <input
        type="checkbox"
        checked={value}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span>
        Let it work alongside me first
        <span className="field-hint">
          It only prepares suggestions for a while, and you compare them with what you do
          yourself.
        </span>
      </span>
    </label>
  );
}

function TextsFrom({
  value,
  onChange,
}: {
  value: TextInput;
  onChange: (value: TextInput) => void;
}): React.JSX.Element {
  return (
    <label className="field">
      <span className="field-label">Where do new texts come from?</span>
      <select
        className="input"
        value={value}
        onChange={(e) => {
          const found = TEXT_SOURCES.find(({ input }) => input === e.target.value);
          if (found) onChange(found.input);
        }}
      >
        {TEXT_SOURCES.map(({ input, label }) => (
          <option key={input} value={input}>
            {label}
          </option>
        ))}
      </select>
      {value !== 'text' && (
        <span className="field-hint">
          Next, you choose which ones. Nothing starts before you switch it on.
        </span>
      )}
    </label>
  );
}

function Stuck({ parts }: { parts: string[] }): React.JSX.Element {
  return (
    <>
      <p>
        A fixed rule cannot write these parts of your answers. They are not in the texts,
        or stand at another place each time:
      </p>
      <ul className="teach-stuck">
        {parts.slice(0, 6).map((part, index) => (
          <li key={index} dir="auto">
            {quoted(part)}
          </li>
        ))}
      </ul>
      <p className="field-hint">
        Go back and take them out of the answers, or write the texts the same way. Or let
        an AI write the answers.
      </p>
    </>
  );
}

function WithAi({
  saving,
  from,
  onFrom,
  beside,
  onBeside,
  onMake,
}: {
  saving: boolean;
  from: TextInput;
  onFrom: (from: TextInput) => void;
  beside: boolean;
  onBeside: (beside: boolean) => void;
  onMake: (agentId: string) => void;
}): React.JSX.Element {
  const profiles = useAppStore((s) => s.profiles);
  const [chosen, setChosen] = useState(() => usualProfile(profiles) ?? '');
  if (profiles.length === 0)
    return (
      <Notice inline variant="info">
        To let an AI write the answers, first connect one in Settings → AI agents.
      </Notice>
    );
  return (
    <section aria-labelledby="teach-ai" className="teach-ai">
      <h3 id="teach-ai" className="section-title">
        Let an AI write the answers
      </h3>
      <p className="field-hint">
        It gets your examples and each new text. Orchevia then compares every price, date
        and time in its answer with the text, and asks you when one does not stand there.
      </p>
      <TextsFrom value={from} onChange={onFrom} />
      <BesideFirst from={from} value={beside} onChange={onBeside} />
      <div className="step-row">
        <select
          className="input"
          aria-label="Which AI"
          value={chosen}
          onChange={(e) => setChosen(e.target.value)}
        >
          {profiles.map((profile) => (
            <option key={profile.id} value={profile.id}>
              {profileOptionLabel(profile)}
            </option>
          ))}
        </select>
        <button
          type="button"
          className="btn btn-primary"
          disabled={saving || chosen === ''}
          onClick={() => onMake(chosen)}
        >
          {saving ? 'Making it…' : 'Make it with an AI step'}
        </button>
      </div>
    </section>
  );
}

function changedWords(output: string | null, now: ReturnType<typeof tryOut>): string {
  if (output === null)
    return now.then === 'text'
      ? `You said that no answer belongs to it. Now it writes “${now.text}”.`
      : 'You said that no answer belongs to it. Now it writes none and asks you to look.';
  switch (now.then) {
    case 'text':
      return `You said that “${output}” is right. Now it writes “${now.text}”.`;
    case 'nothing':
      return `You said that “${output}” is right. Now it does nothing.`;
    case 'look':
      return `You said that “${output}” is right. Now it writes no answer and asks you to look.`;
  }
}

/** What the person called right before they changed an answer. */
function NoLongerFits({
  learned,
  lessons,
  onRight,
  onForget,
}: {
  learned: Learned;
  lessons: Lesson[];
  onRight: (lesson: Lesson) => void;
  onForget: (lesson: Lesson) => void;
}): React.JSX.Element | null {
  if (lessons.length === 0) return null;
  return (
    <section aria-labelledby="teach-changed" className="teach-changed">
      <h3 id="teach-changed" className="section-title">
        This does not fit any more
      </h3>
      <p className="field-error" role="alert">
        The workflow would do something else now than what you called right. Change your
        answer above, or decide here.
      </p>
      <ul>
        {lessons.map((lesson) => {
          const now = tryOut(learned, lesson.input);
          return (
            <li key={lesson.input}>
              <p className="teach-answer" dir="auto">
                {lesson.input}
              </p>
              <p dir="auto">{changedWords(lesson.output, now)}</p>
              <div className="teach-more">
                {now.then !== 'look' && (
                  <button
                    type="button"
                    className="btn"
                    onClick={() =>
                      onRight({
                        input: lesson.input,
                        output: now.then === 'text' ? now.text : null,
                      })
                    }
                  >
                    The new result is right
                  </button>
                )}
                <button type="button" className="btn" onClick={() => onForget(lesson)}>
                  Do not keep this text
                </button>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** A text that nothing was learned from, to see whether the rule holds. */
function TryOthers({
  learned,
  first,
  apart,
  onRight,
  onTeach,
}: {
  learned: Learned;
  first: string;
  apart: Lesson[];
  onRight: (lesson: Lesson) => void;
  onTeach: (more: Shown) => void;
}): React.JSX.Element {
  const [text, setText] = useState(first);
  const [wrong, setWrong] = useState<string | null>(null);
  const input = text.trim();
  const result = input === '' ? null : tryOut(learned, input);
  const known = apart.some((one) => one.input === input && stillFits(learned, one));
  const next = (): void => {
    setText('');
    setWrong(null);
  };
  return (
    <section aria-labelledby="teach-try" className="teach-try">
      <h3 id="teach-try" className="section-title">
        Try it on a text it has not seen
      </h3>
      <textarea
        className="textarea"
        dir="auto"
        rows={2}
        aria-labelledby="teach-try"
        maxLength={MAX_LESSON}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          setWrong(null);
        }}
      />
      <div aria-live="polite">
        {result?.then === 'text' && (
          <>
            <p className="field-hint">It writes:</p>
            <p className="teach-answer" dir="auto">
              {result.text}
            </p>
          </>
        )}
        {result?.then === 'nothing' && <p>It does nothing, because {result.why}.</p>}
        {result?.then === 'look' && (
          <>
            <p>It writes no answer and asks you to look:</p>
            <ul className="teach-rules">
              {result.problems.map((one) => (
                <li key={one} dir="auto">
                  {one}
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
      {result !== null && wrong === null && (
        <div className="teach-more">
          {result.then !== 'look' &&
            (known ? (
              <span className="field-hint">Kept as a test.</span>
            ) : (
              <button
                type="button"
                className="btn"
                onClick={() =>
                  onRight({ input, output: result.then === 'text' ? result.text : null })
                }
              >
                This is right
              </button>
            ))}
          <button
            type="button"
            className="btn"
            onClick={() => setWrong(result.then === 'text' ? result.text : '')}
          >
            It should be different
          </button>
        </div>
      )}
      {wrong !== null && (
        <div className="teach-wrong">
          <label className="field">
            <span className="field-label">What is the right answer?</span>
            <textarea
              className="textarea"
              dir="auto"
              rows={2}
              maxLength={MAX_LESSON}
              value={wrong}
              onChange={(e) => setWrong(e.target.value)}
            />
          </label>
          <div className="teach-more">
            <button
              type="button"
              className="btn"
              disabled={wrong.trim() === ''}
              onClick={() => {
                onTeach({ input, output: wrong, silent: false });
                next();
              }}
            >
              Learn from this one too
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => {
                onTeach({ input, output: '', silent: true });
                next();
              }}
            >
              No answer belongs to it
            </button>
          </div>
        </div>
      )}
      {apart.length > 0 && (
        <p className="field-hint">
          {apart.length === 1
            ? 'One text stays apart from what it learned from, and tests the workflow later.'
            : `${String(apart.length)} texts stay apart from what it learned from, and test the workflow later.`}
        </p>
      )}
    </section>
  );
}
