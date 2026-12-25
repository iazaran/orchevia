// The settings of a step that compares a text with its sources (v1.2.0), and
// a place to try them with a text of your own.
import { useDeferredValue, useId, useMemo, useState } from 'react';
import type { ClaimRule, ClaimVerdict, Never } from '../lib/claims';
import {
  checkedText,
  dataChangeProblems,
  factCheckOf,
  type DataChange,
} from '../lib/data-change';
import { errorMessage } from '../lib/errors';
import {
  compareText,
  evidenceOf,
  outgoingParts,
  type FactCheck,
  type FactSource,
  type SourceFrom,
  type TextCheck,
} from '../lib/fact-check';
import { valuesBefore } from '../lib/step-values';
import { doubtsOf, mailsOf } from '../lib/theirs';
import type { NodeConfig, Workflow, WorkflowNode } from '../lib/workflow';
import { DirPicker } from './DirPicker';
import { FactsChecked, MarkedText } from './FactsChecked';
import { InsertValue } from './InsertValue';

const FROM: { value: SourceFrom; label: string }[] = [
  { value: 'text', label: 'A result, an input or a text' },
  { value: 'file', label: 'A file' },
  { value: 'folder', label: 'Files of a folder that name this person' },
  { value: 'mail', label: 'Mails of this person' },
];
const NEVER: { value: Never; label: string }[] = [
  { value: 'discount', label: 'Discounts' },
  { value: 'free', label: 'Something for free' },
  { value: 'refund', label: 'Refunds' },
  { value: 'guarantee', label: 'Guarantees' },
  { value: 'availability', label: 'That something is available' },
  { value: 'price', label: 'Prices' },
  { value: 'date', label: 'Dates' },
  { value: 'time', label: 'Times' },
  { value: 'words', label: 'Certain words' },
];
const PASS: { value: ClaimVerdict; label: string }[] = [
  { value: 'notSupported', label: 'Facts that no source has' },
  { value: 'unclear', label: 'Facts that are unclear' },
  { value: 'outdated', label: 'Facts that a newer source changed' },
  { value: 'contradicted', label: 'Facts that do not match a source' },
];

/** The settings without the parts that say nothing. */
function plainSource(source: FactSource): FactSource {
  const { name, from = 'text', text = '', at = '', theirs } = source;
  return {
    name,
    ...(from !== 'text' && { from }),
    ...(text !== '' && { text }),
    ...(at !== '' && from === 'text' && { at }),
    ...(theirs === true && from !== 'mail' && { theirs }),
  };
}

function SourceFields({
  workflow,
  node,
  source,
  index,
  vars,
  onChange,
  onRemove,
}: {
  workflow: Workflow;
  node: WorkflowNode;
  vars: Record<string, string>;
  source: FactSource;
  index: number;
  onChange: (source: FactSource) => void;
  onRemove: () => void;
}): React.JSX.Element {
  const id = useId();
  const from = source.from ?? 'text';
  const text = source.text ?? '';
  const set = (patch: Partial<FactSource>): void =>
    onChange(plainSource({ ...source, ...patch }));
  const mails = mailsOf(workflow);
  const isFromMail =
    from !== 'mail' && mails.wrote(plainSource({ ...source, theirs: false }));
  const isInDoubt =
    from === 'text' &&
    !mails.wrote(source) &&
    doubtsOf(workflow, node, vars)(text) !== null;
  const values = valuesBefore(workflow, node.id, text);
  const [typing, setTyping] = useState(false);
  const own =
    typing || (text.trim() !== '' && !values.some(({ value }) => value === text.trim()));
  const name = source.name.trim() || `source ${String(index + 1)}`;
  return (
    <li className="fact-item">
      <div className="field">
        <label className="field-label" htmlFor={`${id}-name`}>
          Name of this source
        </label>
        <input
          id={`${id}-name`}
          className="input"
          dir="auto"
          placeholder="Bookings"
          value={source.name}
          onChange={(event) => set({ name: event.target.value })}
        />
      </div>
      <div className="field">
        <label className="field-label" htmlFor={`${id}-from`}>
          Where it comes from
        </label>
        <select
          id={`${id}-from`}
          className="input"
          value={from}
          onChange={(event) =>
            set({ from: event.target.value as SourceFrom, text: '', at: '' })
          }
        >
          {FROM.map(({ value, label }) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </div>
      {from === 'text' && (
        <>
          <div className="field">
            <label className="field-label" htmlFor={`${id}-text`}>
              Which result or input
            </label>
            <select
              id={`${id}-text`}
              className="input"
              value={own ? 'own' : text.trim()}
              onChange={(event) => {
                const { value } = event.target;
                setTyping(value === 'own');
                if (value !== 'own') set({ text: value });
              }}
            >
              <option value="">Choose a result or input</option>
              {values.map(({ value, label }) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
              <option value="own">Write or paste it here</option>
            </select>
            {own && (
              <textarea
                className="textarea"
                rows={4}
                dir="auto"
                aria-label={`The text of ${name}`}
                value={text}
                onChange={(event) => set({ text: event.target.value })}
              />
            )}
          </div>
          <div className="field">
            <label className="field-label" htmlFor={`${id}-at`}>
              When it was written (optional)
            </label>
            <input
              id={`${id}-at`}
              className="input"
              placeholder="2027-05-10"
              value={source.at ?? ''}
              onChange={(event) => set({ at: event.target.value })}
            />
            <InsertValue
              workflow={workflow}
              nodeId={node.id}
              text={source.at ?? ''}
              onPick={(at) => set({ at })}
            />
            <span className="field-hint">
              When two sources disagree, the newer one counts. Write the day like
              2027-05-10. Without it, the check says that it is unclear.
            </span>
          </div>
        </>
      )}
      {(from === 'file' || from === 'folder') && (
        <>
          <DirPicker
            id={`${id}-path`}
            label={from === 'file' ? 'The file' : 'The folder'}
            pick={from}
            example={from === 'file' ? 'house-rules.txt' : 'Bookings'}
            value={text}
            onChange={(path) => set({ text: path.trim() })}
          />
          <span className="field-hint">
            {from === 'file'
              ? 'It is read again before the text is sent.'
              : 'Texts, tables and saved mails (.eml) in this folder that name the person. A new file is found before the text is sent.'}
          </span>
        </>
      )}
      {from === 'mail' && (
        <div className="field">
          <label className="field-label" htmlFor={`${id}-whose`}>
            Whose mails (optional)
          </label>
          <input
            id={`${id}-whose`}
            className="input"
            dir="auto"
            placeholder="The person that the text is about"
            value={text}
            onChange={(event) => set({ text: event.target.value })}
          />
          <InsertValue
            workflow={workflow}
            nodeId={node.id}
            text={text}
            onPick={(value) => set({ text: `${text}${value}` })}
          />
          <span className="field-hint">
            Orchevia looks in the mailbox that starts this workflow. A mail can cancel or
            change something. It never confirms anything, because anybody can write one.
          </span>
        </div>
      )}
      {from !== 'mail' && (
        <label className="check-row">
          <input
            type="checkbox"
            checked={isFromMail || source.theirs === true}
            disabled={isFromMail}
            onChange={(event) => set({ theirs: event.target.checked })}
          />
          <span>
            The customer wrote this
            <span className="field-hint">
              {!isFromMail
                ? 'Then it can cancel or change something, and it confirms nothing.'
                : from === 'text' || mails.has(text)
                  ? 'It comes from a mail, or a mail chose it, and anybody can write one. It can cancel or change something, and it confirms nothing.'
                  : 'Another step may save words of a mail there, and anybody can write one. It can cancel or change something, and it confirms nothing. When you mean another place, write its whole path in both steps.'}
            </span>
            {isInDoubt && (
              <span className="field-hint">
                Somebody else may have written this, so look whether to tick it.
              </span>
            )}
          </span>
        </label>
      )}
      <button
        type="button"
        className="btn btn-ghost"
        aria-label={`Remove ${name}`}
        onClick={onRemove}
      >
        Remove this source
      </button>
    </li>
  );
}

function RuleFields({
  rule,
  index,
  sources,
  onChange,
  onRemove,
}: {
  rule: ClaimRule;
  index: number;
  sources: string[];
  onChange: (rule: ClaimRule) => void;
  onRemove: () => void;
}): React.JSX.Element {
  const id = useId();
  const set = (patch: Partial<ClaimRule>): void => {
    const { says, never, words = [], exceptConfirmed, source } = { ...rule, ...patch };
    onChange({
      says,
      never,
      ...(never === 'words' && { words }),
      ...(exceptConfirmed === true && {
        exceptConfirmed,
        ...(source !== undefined && source !== '' && { source }),
      }),
    });
  };
  return (
    <li className="fact-item">
      <div className="field">
        <label className="field-label" htmlFor={`${id}-says`}>
          The rule in your words
        </label>
        <input
          id={`${id}-says`}
          className="input"
          dir="auto"
          placeholder="Do not offer discounts"
          value={rule.says}
          onChange={(event) => set({ says: event.target.value })}
        />
      </div>
      <div className="field">
        <label className="field-label" htmlFor={`${id}-never`}>
          What the text may not say
        </label>
        <select
          id={`${id}-never`}
          className="input"
          value={rule.never}
          onChange={(event) => set({ never: event.target.value as Never })}
        >
          {NEVER.map(({ value, label }) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </div>
      {rule.never === 'words' && (
        <div className="field">
          <label className="field-label" htmlFor={`${id}-words`}>
            The words, one on each line
          </label>
          <textarea
            id={`${id}-words`}
            className="textarea"
            rows={3}
            dir="auto"
            value={(rule.words ?? []).join('\n')}
            onChange={(event) => set({ words: event.target.value.split('\n') })}
          />
        </div>
      )}
      <label className="check-row">
        <input
          type="checkbox"
          checked={rule.exceptConfirmed === true}
          onChange={(event) => set({ exceptConfirmed: event.target.checked })}
        />
        <span>Unless a source confirms it</span>
      </label>
      {rule.exceptConfirmed === true && (
        <div className="field">
          <label className="field-label" htmlFor={`${id}-source`}>
            Which source can confirm it
          </label>
          <select
            id={`${id}-source`}
            className="input"
            value={rule.source ?? ''}
            onChange={(event) => set({ source: event.target.value })}
          >
            <option value="">Any source</option>
            {sources.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
        </div>
      )}
      <button
        type="button"
        className="btn btn-ghost"
        aria-label={`Remove rule ${String(index + 1)}`}
        onClick={onRemove}
      >
        Remove this rule
      </button>
    </li>
  );
}

/** Compares a text with the settings right here. Nothing is sent or saved. */
function TryFacts({
  workflow,
  change,
  check,
  vars,
}: {
  workflow: Workflow;
  change: DataChange;
  check: FactCheck;
  vars: Record<string, string>;
}): React.JSX.Element {
  const id = useId();
  const [text, setText] = useState('');
  const [source, setSource] = useState('');
  const typed = useDeferredValue(text);
  const compared = useDeferredValue(source);
  const result = useMemo((): { content: string; checks: TextCheck[] } | string => {
    try {
      const content = typed.trim() === '' ? checkedText(change, vars) : typed;
      if (content.trim() === '')
        return 'Paste a text, or choose one above, to see the result here.';
      const own = compared.trim() !== '';
      const evidence = evidenceOf(
        { ...check, sources: own ? [] : check.sources },
        vars,
        // Files and mails are read only while the workflow runs.
        () => [],
        mailsOf(workflow),
      );
      if (own) evidence.sources = [{ name: 'Your pasted source', text: compared }];
      return {
        content,
        checks: [
          {
            nodeId: 'try',
            step: '',
            report: compareText(evidence, content),
            pass: evidence.pass,
          },
        ],
      };
    } catch (err) {
      return /variable/i.test(errorMessage(err))
        ? 'Paste a text and a source to see the result here, or run the workflow once.'
        : errorMessage(err);
    }
  }, [change, check, vars, typed, compared, workflow]);
  const unread = check.sources.filter((one) => (one.from ?? 'text') !== 'text');
  return (
    <section className="field" aria-label="Try it">
      <span className="field-label">Try it</span>
      <label className="field-label" htmlFor={`${id}-text`}>
        A text to check
      </label>
      <textarea
        id={`${id}-text`}
        className="textarea"
        rows={4}
        dir="auto"
        placeholder="Welcome, Noor. Check-in starts at 15:00."
        value={text}
        onChange={(event) => setText(event.target.value)}
      />
      <label className="field-label" htmlFor={`${id}-source`}>
        What to compare it with (optional)
      </label>
      <textarea
        id={`${id}-source`}
        className="textarea"
        rows={3}
        dir="auto"
        placeholder="Confirmed, Noor, 11 May, check-in 15:00"
        value={source}
        onChange={(event) => setSource(event.target.value)}
      />
      <span className="field-hint">
        {unread.length > 0 && source.trim() === ''
          ? `Not read here: ${unread.map((one) => one.name).join(', ')}. Files and mails are read when the workflow runs. `
          : ''}
        Nothing is sent or saved here.
      </span>
      <div aria-live="polite">
        {typeof result === 'string' ? (
          <span className="field-hint">{result}</span>
        ) : (
          <>
            <pre className="step-sample" dir="auto" tabIndex={0}>
              {outgoingParts(result).map((part, index) => (
                <MarkedText key={index} part={part} checks={result.checks} />
              ))}
            </pre>
            <FactsChecked checks={result.checks} />
          </>
        )}
      </div>
    </section>
  );
}

export function FactCheckEditor({
  workflow,
  node,
  vars,
  onChange,
}: {
  workflow: Workflow;
  node: WorkflowNode;
  /** Values of the last run, for the preview. */
  vars: Record<string, string>;
  onChange: (config: NodeConfig) => void;
}): React.JSX.Element {
  const id = useId();
  const change: DataChange = node.config.data ?? { source: '', changes: [] };
  const check: FactCheck = factCheckOf(change) ?? { sources: [] };
  const { sources, rules = [], pass = [], about = '' } = check;
  const part = change.changes
    .flatMap((op) => (op.op === 'take' ? [op.path] : []))
    .join('.');
  const save = (next: Partial<FactCheck>, source = change.source, path = part): void => {
    const all = { sources, rules, pass, about, ...next };
    const { read } = change;
    onChange({
      ...node.config,
      data: {
        source,
        ...(read !== undefined && { read }),
        changes: [
          ...(path === '' ? [] : [{ op: 'take' as const, path }]),
          {
            op: 'check',
            ...(all.about !== '' && { about: all.about }),
            sources: all.sources,
            ...(all.rules.length > 0 && { rules: all.rules }),
            ...(all.pass.length > 0 && { pass: all.pass }),
          },
        ],
      },
    });
  };
  const values = valuesBefore(workflow, node.id, change.source);
  const picked = values.some(({ value }) => value === change.source.trim());
  const [typing, setTyping] = useState(false);
  const own = typing || (!picked && change.source.trim() !== '');
  const missing = dataChangeProblems(change).map((text) =>
    text.replace(/^Change \d+: /, ''),
  );
  return (
    <>
      <p className="field-hint">
        This step finds the prices, dates, times, amounts and promises in a text, and
        looks for the same facts in your sources. It uses no AI. Its result is PASS or
        FAIL.
      </p>
      <div className="field">
        <label className="field-label" htmlFor={`${id}-source`}>
          The text to check
        </label>
        <select
          id={`${id}-source`}
          className="input"
          value={own ? 'own' : change.source.trim()}
          onChange={(event) => {
            const { value } = event.target;
            setTyping(value === 'own');
            if (value !== 'own') save({}, value);
          }}
        >
          <option value="">Choose a result or input</option>
          {values.map(({ value, label }) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
          <option value="own">Write or paste it here</option>
        </select>
        {own && (
          <textarea
            className="textarea"
            rows={4}
            dir="auto"
            aria-label="The text"
            value={change.source}
            onChange={(event) => save({}, event.target.value)}
          />
        )}
      </div>
      <div className="field">
        <label className="field-label" htmlFor={`${id}-about`}>
          Whom is it about? (optional)
        </label>
        <input
          id={`${id}-about`}
          className="input"
          dir="auto"
          placeholder="Noor"
          value={about}
          onChange={(event) => save({ about: event.target.value })}
        />
        <InsertValue
          workflow={workflow}
          nodeId={node.id}
          text={about}
          onPick={(value) => save({ about: `${about}${value}` })}
        />
        <span className="field-hint">
          A name, so that a booking of somebody else does not count. A greeting in the
          text is enough. Folders and mails need it.
        </span>
      </div>

      <div className="field" role="group" aria-label="Compare it with">
        <span className="field-label">Compare it with</span>
        {sources.length > 0 && (
          <ul className="fact-list">
            {sources.map((source, index) => (
              <SourceFields
                key={index}
                workflow={workflow}
                node={node}
                source={source}
                index={index}
                vars={vars}
                onChange={(next) =>
                  save({
                    sources: sources.map((old, at) => (at === index ? next : old)),
                    // A rule goes on with the new name.
                    rules: rules.map((rule) =>
                      rule.source === source.name && source.name !== ''
                        ? { ...rule, source: next.name }
                        : rule,
                    ),
                  })
                }
                onRemove={() =>
                  save({ sources: sources.filter((_, at) => at !== index) })
                }
              />
            ))}
          </ul>
        )}
        <button
          type="button"
          className="btn"
          onClick={() => save({ sources: [...sources, { name: '' }] })}
        >
          Add a source
        </button>
      </div>

      <div className="field" role="group" aria-label="Your rules">
        <span className="field-label">Your rules (optional)</span>
        {rules.length > 0 && (
          <ul className="fact-list">
            {rules.map((rule, index) => (
              <RuleFields
                key={index}
                rule={rule}
                index={index}
                sources={sources.map((one) => one.name).filter((name) => name !== '')}
                onChange={(next) =>
                  save({ rules: rules.map((old, at) => (at === index ? next : old)) })
                }
                onRemove={() => save({ rules: rules.filter((_, at) => at !== index) })}
              />
            ))}
          </ul>
        )}
        <button
          type="button"
          className="btn"
          onClick={() =>
            save({
              rules: [...rules, { says: '', never: 'discount', exceptConfirmed: true }],
            })
          }
        >
          Add a rule
        </button>
      </div>

      <details className="field">
        <summary>What else may pass</summary>
        <span className="field-hint">
          Without a choice here, only facts with a source pass. Everything else is listed.
        </span>
        {PASS.map(({ value, label }) => (
          <label key={value} className="check-row">
            <input
              type="checkbox"
              checked={pass.includes(value)}
              onChange={(event) =>
                save({
                  pass: PASS.map((one) => one.value).filter((one) =>
                    one === value ? event.target.checked : pass.includes(one),
                  ),
                })
              }
            />
            <span>{label}</span>
          </label>
        ))}
        <label className="field-label" htmlFor={`${id}-part`}>
          Check only this part of the data (optional)
        </label>
        <input
          id={`${id}-part`}
          className="input"
          placeholder="reply.text"
          value={part}
          onChange={(event) => save({}, change.source, event.target.value)}
        />
      </details>

      {missing.length > 0 && (
        <p className="field-hint" role="status">
          Still missing: {missing[0]}
        </p>
      )}
      <TryFacts workflow={workflow} change={change} check={check} vars={vars} />
    </>
  );
}
