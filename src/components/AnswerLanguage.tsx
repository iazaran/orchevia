import { useId } from 'react';
import { referencedVariables } from '../lib/agents';
import {
  answerLanguageOf,
  AUTOMATIC,
  isAnswerLanguage,
  type AnswerLanguage,
} from '../lib/answer-language';
import { pairedBrowser } from '../lib/backend';
import { ITEM_NUMBER, type DataOp } from '../lib/data-change';
import { currentLanguage, LANGUAGES } from '../lib/language';
import type { WorkflowDefaults } from '../lib/workflow';
import './AnswerLanguage.css';

export const ANSWER_LANGUAGE_TITLE = 'Language of the results';

/** A language calls itself by its own name, as in Settings. */
const own = (language: AnswerLanguage | undefined): string =>
  LANGUAGES.find(({ id }) => id === language)?.name ?? '';

function explained(language: AnswerLanguage | undefined): string {
  if (language === undefined)
    return 'Each AI decides by itself, and Orchevia writes in English, as before.';
  if (language === AUTOMATIC) {
    // A paired browser can have another language than the computer.
    if (pairedBrowser() !== null)
      return 'A reply is in the language of the message that it answers. What is for you is in the language of the app on the computer. When you write a task in another language than that one or English, its answer is in the language of the task.';
    const app = currentLanguage().language;
    return app === 'en'
      ? 'A reply is in the language of the message that it answers. What is for you is in the language of the app: English. When you write a task in another language, its answer is in the language of the task.'
      : `A reply is in the language of the message that it answers. What is for you is in the language of the app: ${own(app)}. When you write a task in another language than this one or English, its answer is in the language of the task.`;
  }
  return `Everything that people read is in ${own(language)}, also a reply to a message in another language.`;
}

/** Automatic, or one of the languages of the app. */
function LanguageChoice({
  label,
  value,
  empty,
  hint,
  onChange,
}: {
  label: string;
  value: AnswerLanguage | undefined;
  /** What no choice is called. Undefined: a choice cannot be taken back. */
  empty: string | undefined;
  hint: string;
  onChange: (language: AnswerLanguage | undefined) => void;
}): React.JSX.Element {
  const id = useId();
  return (
    <div className="field answer-language">
      <label className="field-label" htmlFor={id}>
        {label}
      </label>
      <select
        id={id}
        className="input"
        value={value ?? ''}
        aria-describedby={`${id}-hint`}
        onChange={(e) =>
          onChange(isAnswerLanguage(e.target.value) ? e.target.value : undefined)
        }
      >
        {empty !== undefined && <option value="">{empty}</option>}
        <option value={AUTOMATIC}>Automatic</option>
        {LANGUAGES.map(({ id: code, name }) => (
          <option key={code} value={code} lang={code} translate="no">
            {name}
          </option>
        ))}
      </select>
      <span id={`${id}-hint`} className="field-hint">
        {hint}
      </span>
    </div>
  );
}

/** For everything that a workflow writes. */
export function AnswerLanguageField({
  value,
  onChange,
}: {
  value: string | undefined;
  onChange: (language: AnswerLanguage | undefined) => void;
}): React.JSX.Element {
  const language = isAnswerLanguage(value) ? value : undefined;
  return (
    <LanguageChoice
      label={ANSWER_LANGUAGE_TITLE}
      value={language}
      // A workflow from before has no choice, and keeps none until it gets one.
      empty={language === undefined ? 'Not chosen' : undefined}
      hint={explained(language)}
      onChange={onChange}
    />
  );
}

/** One AI step can differ from its workflow. */
export function StepLanguageField({
  value,
  defaults,
  onChange,
}: {
  value: string | undefined;
  defaults: WorkflowDefaults | undefined;
  onChange: (language: AnswerLanguage | undefined) => void;
}): React.JSX.Element {
  const step = isAnswerLanguage(value) ? value : undefined;
  return (
    <LanguageChoice
      label="Language of its answer"
      value={step}
      empty="Like the workflow"
      hint={explained(
        answerLanguageOf(defaults, {
          config: step === undefined ? {} : { language: step },
        }),
      )}
      onChange={onChange}
    />
  );
}

/** The dates and numbers of a text that people read, not a program. */
export function LocalFields({
  op,
  onChange,
}: {
  op: Extract<DataOp, { op: 'text' }>;
  onChange: (op: DataOp) => void;
}): React.JSX.Element | null {
  const local = op.local ?? [];
  const used = referencedVariables(op.template)
    .filter((name) => name === 'item' || name.startsWith('item.'))
    .map((name) => name.replace(/^item\./, ''))
    .filter((name) => name !== ITEM_NUMBER);
  const names = [...new Set([...used, ...local])];
  if (names.length === 0) return null;
  return (
    <fieldset className="local-fields">
      <legend>Dates and numbers for people</legend>
      {names.map((name) => (
        <label key={name} className="check-row">
          <input
            type="checkbox"
            checked={local.includes(name)}
            onChange={(e) => {
              const next = names.filter((one) =>
                one === name ? e.target.checked : local.includes(one),
              );
              const { local: _was, ...rest } = op;
              onChange(next.length === 0 ? rest : { ...rest, local: next });
            }}
          />
          <bdi translate="no">{name === 'item' ? '{{item}}' : name}</bdi>
        </label>
      ))}
      <span className="field-hint">
        2026-03-12 and 1234.50 are then written as is usual in the language of the
        results. What can mean two things, such as 1.234 or 03/04/2026, stays as it is.
        Leave it off for numbers of invoices and orders.
      </span>
    </fieldset>
  );
}
