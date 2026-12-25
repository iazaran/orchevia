// A process in the words of the person, split into steps that they correct.
import { useId, useMemo, useState } from 'react';
import { isElsewhere } from '../lib/ai-services';
import { MOST_STEPS, stepOf, type By, type ProcessStep } from '../lib/advisor';
import { getBackend } from '../lib/backend';
import { errorMessage } from '../lib/errors';
import { profileOptionLabel } from '../lib/agents';
import { providerOf } from '../lib/private-mode';
import { usualProfile } from '../lib/step-choices';
import { useAppStore } from '../store';
import { BrowseButton } from './DirPicker';
import { Notice } from './Notice';

type Doer = By | 'unknown';
const DOERS: { value: Doer; label: string }[] = [
  { value: 'rule', label: 'A fixed rule can do it' },
  { value: 'ai', label: 'An AI can prepare it' },
  { value: 'person', label: 'A person has to do it' },
  { value: 'unknown', label: 'Not clear' },
];

interface Row {
  key: number;
  step: ProcessStep;
  /** The person said who does it, so other words do not change that. */
  said?: boolean;
}

let nextKey = 0;
const rowOf = (step: ProcessStep): Row => ({ key: ++nextKey, step });

function withDoer({ text, why, help }: ProcessStep, by: Doer): ProcessStep {
  if (by === 'unknown') return { text };
  if (by !== 'person') return { text, by };
  return { text, by, ...(why && { why }), ...(help && { help }) };
}

export function AdvisorProcess({
  busy,
  onDone,
}: {
  busy: boolean;
  onDone: (title: string, steps: ProcessStep[]) => void;
}): React.JSX.Element {
  const id = useId();
  const all = useAppStore((s) => s.profiles);
  // An agent of another system only does steps.
  const profiles = useMemo(
    () => all.filter((one) => !isElsewhere(one.connection)),
    [all],
  );
  const [title, setTitle] = useState('');
  const [text, setText] = useState('');
  const [rows, setRows] = useState<Row[] | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [working, setWorking] = useState<'rules' | 'ai' | null>(null);
  const [chosen, setChosen] = useState(() => usualProfile(profiles) ?? '');
  const [agreed, setAgreed] = useState('');
  const profile = profiles.find((one) => one.id === chosen);
  const to = profile && providerOf(profile);
  // A yes counts for the AI and the text that it was said about.
  const about = `${chosen}\n${to?.name ?? ''}\n${text}`;

  const split = (withAi: boolean): void => {
    if (text.trim() === '') {
      setProblem('Describe the process first, or choose a document.');
      return;
    }
    setProblem(null);
    setNote(null);
    setWorking(withAi ? 'ai' : 'rules');
    const backend = getBackend();
    (withAi
      ? backend.splitProcessWithAi(chosen, text, to?.name ?? '')
      : backend.splitProcess(text)
    )
      .then((found) => {
        setRows(found.steps.map(rowOf));
        if (title.trim() === '') setTitle(found.title);
        setNote(
          found.limited
            ? `Only the first ${String(MOST_STEPS)} steps are here. Describe the rest as a process of its own.`
            : null,
        );
      })
      .catch((err: unknown) => setProblem(errorMessage(err)))
      .finally(() => setWorking(null));
  };
  const read = (path: string): void => {
    setProblem(null);
    getBackend()
      .readProcessDocument(path)
      .then((found) => {
        setText(found);
        setRows(null);
      })
      .catch((err: unknown) => setProblem(errorMessage(err)));
  };
  const change = (key: number, by: (row: Row) => Row): void =>
    setRows((now) => now?.map((row) => (row.key === key ? by(row) : row)) ?? null);
  const done = (): void => {
    const steps = (rows ?? [])
      .map(({ step }) => step)
      .filter((step) => step.text.trim() !== '');
    if (title.trim() === '') setProblem('Give the process a name.');
    else if (steps.length === 0) setProblem('Write down at least one step.');
    else {
      setProblem(null);
      onDone(title.trim(), steps);
    }
  };

  return (
    <div className="advisor-process">
      <div className="field">
        <label className="field-label" htmlFor={`${id}-title`}>
          Name of the process
        </label>
        <input
          id={`${id}-title`}
          className="input"
          dir="auto"
          value={title}
          placeholder="e.g. Orders by phone"
          onChange={(event) => setTitle(event.target.value)}
        />
      </div>
      <div className="field">
        <label className="field-label" htmlFor={`${id}-text`}>
          How do you do it today?
        </label>
        <textarea
          id={`${id}-text`}
          className="input"
          dir="auto"
          rows={6}
          value={text}
          placeholder="e.g. I write down the order, check the stock and then send the confirmation."
          onChange={(event) => setText(event.target.value)}
        />
        <span className="field-hint">
          One step in each line works best. English, French, Dutch, German and Spanish
          words are known.
        </span>
      </div>
      <div className="advisor-buttons">
        <button
          type="button"
          className={rows === null ? 'btn btn-primary' : 'btn'}
          disabled={working !== null}
          onClick={() => split(false)}
        >
          Split it into steps
        </button>
        <BrowseButton
          pick="file"
          label="Choose a text document"
          text="Choose a text document…"
          disabled={working !== null}
          onPicked={read}
        />
      </div>
      {profiles.length > 0 && (
        <details>
          <summary>Let an AI split it</summary>
          <div className="advisor-process-ai">
            <div className="field">
              <label className="field-label" htmlFor={`${id}-ai`}>
                Which AI?
              </label>
              <select
                id={`${id}-ai`}
                className="input"
                value={chosen}
                onChange={(event) => setChosen(event.target.value)}
              >
                {profiles.map((one) => (
                  <option key={one.id} value={one.id}>
                    {profileOptionLabel(one)}
                  </option>
                ))}
              </select>
            </div>
            {to && (
              <label className="check-row">
                <input
                  type="checkbox"
                  checked={agreed === about}
                  onChange={(event) => setAgreed(event.target.checked ? about : '')}
                />
                <span>
                  {to.here
                    ? `Yes, ${to.name} on this computer may read the text above.`
                    : `Yes, send the text above to ${to.name}.`}
                  <span className="field-hint">
                    It gets this text and nothing else. Nothing that was counted goes with
                    it.
                  </span>
                </span>
              </label>
            )}
            <div className="advisor-buttons">
              <button
                type="button"
                className="btn"
                disabled={agreed !== about || working !== null}
                onClick={() => split(true)}
              >
                Ask this AI
              </button>
              {working === 'ai' && (
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    void getBackend()
                      .stopAdvisor()
                      .catch(() => undefined);
                  }}
                >
                  Stop
                </button>
              )}
            </div>
          </div>
        </details>
      )}
      {working !== null && (
        <p role="status">
          {working === 'ai' ? 'The AI splits it into steps…' : 'Splitting it into steps…'}
        </p>
      )}
      {rows !== null && (
        <section aria-labelledby={`${id}-steps`} className="advisor-steps">
          <h4 id={`${id}-steps`}>Is this right?</h4>
          <p className="field-hint">
            Correct the words and who can do each step. Sending, paying and deciding stay
            with a person.
          </p>
          {note !== null && (
            <Notice inline variant="info">
              {note}
            </Notice>
          )}
          <ol>
            {rows.map(({ key, step }, index) => (
              <li key={key}>
                <input
                  className="input"
                  dir="auto"
                  aria-label={`Step ${String(index + 1)}`}
                  value={step.text}
                  onChange={(event) =>
                    change(key, (row) => ({
                      ...row,
                      step: row.said
                        ? { ...row.step, text: event.target.value }
                        : stepOf(event.target.value),
                    }))
                  }
                />
                <select
                  className="input"
                  aria-label={`Who can do step ${String(index + 1)}`}
                  value={step.by ?? 'unknown'}
                  onChange={(event) =>
                    change(key, (row) => ({
                      ...row,
                      said: true,
                      step: withDoer(row.step, event.target.value as Doer),
                    }))
                  }
                >
                  {DOERS.map(({ value, label }) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className="btn btn-ghost"
                  aria-label={`Remove step ${String(index + 1)}`}
                  onClick={() =>
                    setRows((now) => now?.filter((row) => row.key !== key) ?? null)
                  }
                >
                  Remove
                </button>
              </li>
            ))}
          </ol>
          <div className="advisor-buttons">
            <button
              type="button"
              className="btn"
              disabled={rows.length >= MOST_STEPS}
              onClick={() => setRows((now) => [...(now ?? []), rowOf({ text: '' })])}
            >
              Add a step
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy}
              onClick={done}
            >
              Use these steps
            </button>
          </div>
        </section>
      )}
      {problem !== null && (
        <Notice inline variant="error">
          {problem}
        </Notice>
      )}
    </div>
  );
}
