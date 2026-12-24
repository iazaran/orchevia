import { useId, useState } from 'react';
import {
  draftProblem,
  shortVersion,
  sourceState,
  withDraft,
  type ExactApproval,
  type ExactDraft,
  type ExactSource,
  type PlannedAction,
} from '../lib/exact';
import { kindWords } from '../lib/actions';
import { openClickedLink } from './Markdown';
import './ExactActions.css';

const isWebAddress = (text: string | undefined): text is string =>
  text !== undefined && /^https:\/\/\S+$/.test(text);

/** A place that opens in the browser, after showing where it goes. */
export const OutsideLink = ({
  url,
  children,
}: {
  url: string;
  children: React.ReactNode;
}): React.JSX.Element => (
  <a href={url} onClick={openClickedLink}>
    {children}
  </a>
);

function OneAction({
  action,
  draft,
  onDraft,
  locked,
}: {
  action: PlannedAction;
  draft: ExactDraft;
  /** Absent: this person can only look. */
  onDraft?: (draft: ExactDraft) => void;
  locked: boolean;
}): React.JSX.Element {
  const id = useId();
  const changed = draft[action.nodeId] !== undefined;
  const [open, setOpen] = useState(changed);
  const now = withDraft(action, draft);
  const problem = draftProblem(action, draft);
  const mayChange = onDraft !== undefined && action.editable && action.done !== true;
  const editing = open && mayChange;
  const type = (next: NonNullable<ExactDraft[string]>): void =>
    onDraft?.({ ...draft, [action.nodeId]: { ...draft[action.nodeId], ...next } });
  const fields = now.fields ?? [];
  return (
    <li className="exact-action">
      <div className="exact-action-head">
        <h4>{action.does}</h4>
        <span className="status-pill status-cancelled">{kindWords(action.kind)}</span>
        {action.done === true && (
          <span className="status-pill status-succeeded">Already done</span>
        )}
        {changed && <span className="status-pill status-paused">Changed by you</span>}
      </div>
      <dl className="exact-facts">
        <div>
          <dt>Where</dt>
          <dd dir="auto">
            {isWebAddress(action.targetUrl) ? (
              <OutsideLink url={action.targetUrl}>{action.target}</OutsideLink>
            ) : (
              action.target
            )}
          </dd>
        </div>
        {action.account !== undefined && action.account !== '' && (
          <div>
            <dt>As</dt>
            <dd dir="auto">{action.account}</dd>
          </div>
        )}
        {action.onlyIf !== undefined && (
          <div>
            <dt>When</dt>
            <dd>{action.onlyIf}</dd>
          </div>
        )}
      </dl>
      {action.done === true && (
        <p className="field-hint">
          An earlier try did this, so it will not be done a second time.
        </p>
      )}
      {now.title !== undefined &&
        (editing ? (
          <div className="field">
            <label className="field-label" htmlFor={`${id}-title`}>
              Title
            </label>
            <input
              id={`${id}-title`}
              className="input"
              dir="auto"
              disabled={locked}
              value={now.title}
              onChange={(event) => type({ title: event.target.value })}
            />
          </div>
        ) : (
          <p className="exact-title" dir="auto">
            {now.title}
          </p>
        ))}
      {fields.map((field, index) =>
        editing ? (
          <div className="field" key={field.name}>
            <label className="field-label" htmlFor={`${id}-field-${String(index)}`}>
              {field.name}
            </label>
            <textarea
              id={`${id}-field-${String(index)}`}
              className="textarea"
              dir="auto"
              rows={Math.min(8, field.value.split('\n').length + 1)}
              disabled={locked}
              value={field.value}
              onChange={(event) =>
                type({
                  fields: {
                    ...draft[action.nodeId]?.fields,
                    [field.name]: event.target.value,
                  },
                })
              }
            />
          </div>
        ) : (
          <div className="exact-field" key={field.name}>
            <span className="exact-field-name">{field.name}</span>
            <pre className="exact-text" dir="auto">
              {field.value}
            </pre>
          </div>
        ),
      )}
      {fields.length === 0 &&
        (editing ? (
          <div className="field">
            <label className="field-label" htmlFor={`${id}-content`}>
              Text
            </label>
            <textarea
              id={`${id}-content`}
              className="textarea exact-edit"
              dir="auto"
              rows={Math.min(16, Math.max(4, now.content.split('\n').length + 1))}
              disabled={locked}
              aria-describedby={problem === null ? undefined : `${id}-problem`}
              aria-invalid={problem !== null}
              value={now.content}
              onChange={(event) => type({ content: event.target.value })}
            />
          </div>
        ) : (
          now.content !== '' && (
            <pre className="exact-text" dir="auto">
              {now.content}
            </pre>
          )
        ))}
      {problem !== null && (
        <p id={`${id}-problem`} className="exact-problem" role="alert">
          {problem}
        </p>
      )}
      {mayChange && (
        <div className="exact-action-buttons">
          {!editing ? (
            <button
              type="button"
              className="btn"
              disabled={locked}
              onClick={() => setOpen(true)}
            >
              Change the text
            </button>
          ) : (
            <button
              type="button"
              className="btn btn-ghost"
              disabled={locked}
              onClick={() => {
                const { [action.nodeId]: _typed, ...rest } = draft;
                onDraft(rest);
                setOpen(false);
              }}
            >
              {changed ? 'Take my changes back' : 'Stop changing'}
            </button>
          )}
        </div>
      )}
      {(action.limits ?? []).map((limit) => (
        <p key={limit} className="field-hint">
          {limit}
        </p>
      ))}
    </li>
  );
}

const STATE = {
  same: ['status-succeeded', 'Still the same'],
  changed: ['status-failed', 'Changed'],
  unknown: ['status-paused', 'Could not look'],
} as const;

function Sources({ sources }: { sources: ExactSource[] }): React.JSX.Element {
  return (
    <div className="exact-part">
      <h4>What it was made from</h4>
      <ul className="exact-sources">
        {sources.map((source) => {
          const [pill, words] = STATE[sourceState(source)];
          const version = shortVersion(source);
          return (
            <li key={`${source.place} ${source.version}`}>
              <span dir="auto">
                {isWebAddress(source.place) ? (
                  <OutsideLink url={source.place}>{source.name}</OutsideLink>
                ) : (
                  source.name
                )}
                {version !== '' && <code> {version}</code>}
              </span>
              <span className={`status-pill ${pill}`}>{words}</span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** Everything that a yes stands for: the words, the places and the sources. */
export function ExactActions({
  exact,
  draft,
  onDraft,
  locked = false,
}: {
  exact: ExactApproval;
  draft: ExactDraft;
  onDraft?: (draft: ExactDraft) => void;
  locked?: boolean;
}): React.JSX.Element {
  const open = exact.actions.filter((action) => action.done !== true).length;
  const { sources = [], later = [] } = exact;
  return (
    <section className="exact" aria-label="What happens after your yes">
      <h3>
        {exact.actions.length === 0
          ? 'Nothing is sent or changed that can be shown before'
          : open === 0
            ? 'Everything here is done already'
            : open === 1
              ? 'This is exactly what happens after your yes'
              : `These ${String(open)} things happen after your yes, exactly like this`}
      </h3>
      {exact.actions.length > 0 && (
        <ul className="exact-actions">
          {exact.actions.map((action) => (
            <OneAction
              key={action.nodeId}
              action={action}
              draft={draft}
              locked={locked}
              {...(onDraft && { onDraft })}
            />
          ))}
        </ul>
      )}
      {sources.length > 0 && <Sources sources={sources} />}
      {later.length > 0 && (
        <div className="exact-part">
          <h4>Also runs, but cannot be shown before</h4>
          <ul className="exact-later">
            {later.map((one) => (
              <li key={one.nodeId}>
                <strong dir="auto">{one.step}:</strong> {one.why}
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
