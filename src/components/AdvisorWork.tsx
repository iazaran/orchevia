// One kind of work: what was seen, what it could bring and what comes next.
import { useId, useState } from 'react';
import type { AdvisorTask, By, Evidence, Next, NextKind } from '../lib/advisor';
import {
  againstText,
  aiCostText,
  evidenceText,
  followText,
  goalOf,
  LEVELS,
  monthText,
  ORIGINS,
  partText,
  REASONS,
  setupText,
  SHAPE_NAMES,
  sumLines,
  sumText,
  titleOf,
  WHY,
  worthText,
} from '../lib/advisor-text';
import { getBackend, mayEdit, pairedBrowser } from '../lib/backend';
import { errorMessage } from '../lib/errors';
import { regularStarts, scheduleOf } from '../lib/repeated-work';
import { newTeachDraft } from '../lib/taught';
import { formatDate, formatTime } from '../lib/time';
import { useAppStore } from '../store';
import { MenuButton, type MenuItem } from './Menu';
import { Modal } from './Modal';
import { Notice } from './Notice';
import { Said } from './Said';

const NEXT: Record<NextKind, string> = {
  template: 'Look at the ready-made workflow',
  assistant: 'Set up an assistant for it',
  teach: 'Teach it by example',
  generate: 'Build a workflow for it with AI',
  repeats: 'See the questions one by one',
  schedule: 'Let it start by itself',
  whatIf: 'Try a change in “What if”',
  alongside: 'Let it work alongside you',
};

/** Next steps that can be opened here. */
export const openable = (task: AdvisorTask): Next[] =>
  task.opportunity.next.filter(
    ({ kind }) =>
      // The histories of AI programs are only on the computer.
      kind !== 'repeats' || pairedBrowser() === null,
  );

/** Opens a next step. Nothing starts and nothing is saved by it. */
export async function openNext(task: AdvisorTask, next: Next): Promise<void> {
  const store = useAppStore.getState();
  const { workflowId } = task;
  switch (next.kind) {
    case 'template':
      store.setTemplateDomain('all');
      store.setTemplateQuery(
        store.builtinTemplates.find((one) => one.id === next.template)?.name ?? '',
      );
      store.setView('templates');
      return;
    case 'assistant':
      store.setAssistantOpen(next.assistant ?? null);
      store.setView('assistants');
      return;
    case 'teach': {
      // What somebody wrote there before stays.
      const { name, shown } = store.teachDraft;
      const empty =
        name === '' && shown.every((one) => one.input === '' && one.output === '');
      if (empty) store.setTeachDraft({ ...newTeachDraft(), name: titleOf(task) });
      store.setTeachOpen(true);
      return;
    }
    case 'generate':
      store.setPendingIntent({ kind: 'generate', goal: goalOf(task) });
      store.setView('workflows');
      return;
    case 'repeats':
      store.setRepeatsOpen(true);
      return;
    case 'schedule': {
      const runs = await getBackend().searchRuns({
        text: '',
        status: '',
        workflowId: workflowId ?? '',
        limit: 300,
      });
      const [start] = regularStarts(
        runs,
        store.workflows.filter(({ id }) => id === workflowId),
        [],
        Date.now(),
      );
      if (start)
        store.setPendingAutomation({
          kind: 'schedule',
          schedule: scheduleOf(start.workflow.definition, start.rhythm, start.inputs),
        });
      store.setView('automations');
      return;
    }
    case 'whatIf':
    case 'alongside':
      if (!store.workflows.some(({ id }) => id === workflowId) || !workflowId)
        throw new Error('This workflow is not there any more.');
      if (next.kind === 'alongside') {
        store.setAlongside({ kind: 'begin', workflowId });
        return;
      }
      store.selectWorkflow(workflowId);
      store.setView('workflows');
      store.setPendingIntent({ kind: 'whatIf' });
  }
}

const day = (at: string): string =>
  at.includes('T') ? formatTime(at) : formatDate(`${at}T12:00`);

/** The list behind a count, as it was seen. */
export function AdvisorEvidenceWindow({
  task,
  lines,
  kept,
  onClose,
}: {
  task: AdvisorTask;
  lines: readonly Evidence[];
  kept: boolean;
  onClose: () => void;
}): React.JSX.Element {
  const rows = task.shape === 'rows';
  return (
    <Modal label={`What was seen for ${titleOf(task)}`} maxWidth={760} onClose={onClose}>
      <h2 className="modal-title">
        <Said>{`What was seen: “${titleOf(task)}”`}</Said>
      </h2>
      <div className="modal-body">
        <p className="field-hint">
          {kept
            ? 'This list stays on this computer until you forget it.'
            : 'This list is only here until you leave the page. Nothing of it was kept.'}
        </p>
        <ul className="advisor-lines" tabIndex={0} aria-label="What was seen">
          {lines.map(({ at, text, who, answered, attached }, index) => (
            <li key={index}>
              <span>{rows ? `Week of ${day(at)}` : day(at)}</span>
              <strong {...(!rows && { dir: 'auto' })}>
                {rows ? (text === '1' ? '1 row' : `${text} rows`) : text}
              </strong>
              {who !== undefined && who !== '' && <span dir="auto">{who}</span>}
              {answered && <span>Answered</span>}
              {attached && <span>With a file</span>}
            </li>
          ))}
        </ul>
      </div>
    </Modal>
  );
}

const BY: { by: By; title: string }[] = [
  { by: 'rule', title: 'A fixed rule can do this' },
  { by: 'ai', title: 'An AI can prepare this' },
  { by: 'person', title: 'A person does this' },
];

function Parts({ task }: { task: AdvisorTask }): React.JSX.Element {
  const { parts } = task.opportunity;
  const count = (by: By): number => parts.filter((part) => part.by === by).length;
  return (
    <details>
      <summary>
        Who can do which part: {count('rule')} by rule, {count('ai')} with an AI,{' '}
        {count('person')} by a person
      </summary>
      <ul className="advisor-who">
        {BY.filter(({ by }) => count(by) > 0).map(({ by, title }) => (
          <li key={by}>
            <strong>{title}</strong>
            <ul>
              {parts
                .filter((part) => part.by === by)
                .map((part, index) => (
                  <li key={index}>
                    <span {...(task.shape === 'process' && { dir: 'auto' })}>
                      {partText(task, part)}
                    </span>
                    {part.why && <span className="field-hint">{WHY[part.why]}</span>}
                  </li>
                ))}
            </ul>
          </li>
        ))}
      </ul>
    </details>
  );
}

function Sum({ task }: { task: AdvisorTask }): React.JSX.Element {
  const sum = sumText(task.opportunity);
  return (
    <details>
      <summary>How this is calculated</summary>
      <dl className="advisor-sum">
        {sumLines(task.opportunity).map(({ label, value, from }) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>
              {value}{' '}
              <span className={from === 'assumed' ? 'advisor-assumed' : 'field-hint'}>
                {from ? ORIGINS[from] : 'calculated'}
              </span>
            </dd>
          </div>
        ))}
      </dl>
      {sum !== null && <p className="field-hint">{sum}</p>}
    </details>
  );
}

export function AdvisorWork({
  task,
  currency,
  seeable,
  busy,
  onSeen,
  onNext,
  onNumbers,
  onFollow,
  onChange,
}: {
  task: AdvisorTask;
  /** Only when an hour has a value. */
  currency: string | undefined;
  /** The list behind the counts is there. */
  seeable: boolean;
  busy: boolean;
  onSeen: () => void;
  onNext: (next: Next) => void;
  onNumbers: () => void;
  onFollow: () => void;
  onChange: (kind: 'leave' | 'take' | 'unfollow' | 'remove') => void;
}): React.JSX.Element {
  const id = useId();
  const [no, setNo] = useState<string | null>(null);
  const may = mayEdit();
  const selectWorkflow = useAppStore((s) => s.selectWorkflow);
  const setView = useAppStore((s) => s.setView);
  const { opportunity: found, followed, following, maybe } = task;
  const { month, verdict, against, level, sure, ai } = found;
  const leave = task.answers.leave === true;
  const [first, ...others] = openable(task);
  const worth = task.worth && worthText(task.worth, currency);
  const name = titleOf(task);
  const more: MenuItem[] = [
    ...others.map((next) => ({
      id: next.kind,
      label: NEXT[next.kind],
      onSelect: () => onNext(next),
    })),
    ...(followed
      ? [
          {
            id: 'unfollow',
            label: 'Stop comparing',
            onSelect: () => onChange('unfollow'),
          },
        ]
      : [
          {
            id: 'follow',
            label: 'A workflow does this already',
            onSelect: onFollow,
          },
        ]),
    leave
      ? {
          id: 'take',
          label: 'Think about it again',
          onSelect: () => onChange('take'),
        }
      : {
          id: 'leave',
          label: 'Leave this as it is',
          onSelect: () => onChange('leave'),
        },
    {
      id: 'remove',
      label: 'Remove from the list',
      danger: true,
      onSelect: () => onChange('remove'),
    },
  ];
  return (
    <article className={`advisor-work is-${verdict}`} aria-labelledby={`${id}-title`}>
      <header>
        <h4 id={`${id}-title`} dir="auto">
          {name}
        </h4>
        <span className="field-hint">{SHAPE_NAMES[task.shape]}</span>
      </header>
      {following ? (
        <div className="advisor-follow">
          <strong>
            What became of it
            {following.name !== undefined && (
              <>
                :{' '}
                <button
                  type="button"
                  className="btn btn-ghost btn-inline"
                  dir="auto"
                  onClick={() => {
                    selectWorkflow(followed?.workflowId ?? null);
                    setView('workflows');
                  }}
                >
                  {following.name}
                </button>
              </>
            )}
          </strong>
          {followText(task).map((line) => (
            <p key={line}>{line}</p>
          ))}
        </div>
      ) : (
        <p className="advisor-month">
          {month
            ? monthText(month)
            : task.shape === 'waiting'
              ? 'It could shorten the waiting.'
              : 'Say how often it happens, and Orchevia can calculate it.'}
        </p>
      )}
      {worth && !following && <p>{worth}</p>}
      {month && !following && <p className="field-hint">{setupText(found)}</p>}
      <ul className="advisor-evidence">
        {evidenceText(task).map((line) => (
          <li key={line}>
            <Said>{line}</Said>
          </li>
        ))}
      </ul>
      {leave && <p>You decided to leave this as it is.</p>}
      {against.length > 0 && (
        <div className="advisor-against">
          <strong>What speaks against it</strong>
          <ul>
            {againstText(task).map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </div>
      )}
      <Parts task={task} />
      <Sum task={task} />
      <details>
        <summary>{LEVELS[level]}</summary>
        <ul>
          {sure.map((one) => (
            <li key={one}>{REASONS[one]}</li>
          ))}
          <li>{aiCostText(ai)}</li>
        </ul>
      </details>
      {may && maybe && no !== maybe.workflowId && (
        <Notice inline variant="info">
          <span>
            <Said>
              {`You made “${maybe.name}” since you looked at a next step. Is it for this work?`}
            </Said>
          </span>
          <span className="advisor-buttons">
            <button type="button" className="btn" disabled={busy} onClick={onFollow}>
              Compare it with the estimate
            </button>
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => setNo(maybe.workflowId)}
            >
              No
            </button>
          </span>
        </Notice>
      )}
      {(may || seeable) && (
        <div className="advisor-buttons">
          {may && first && !followed && (
            <button
              type="button"
              className={verdict === 'try' ? 'btn btn-primary' : 'btn'}
              aria-label={`${NEXT[first.kind]}: ${name}`}
              disabled={busy}
              onClick={() => onNext(first)}
            >
              {NEXT[first.kind]}
            </button>
          )}
          {may && (
            <button
              type="button"
              className="btn"
              aria-label={`Your numbers for ${name}`}
              disabled={busy}
              onClick={onNumbers}
            >
              Your numbers
            </button>
          )}
          {seeable && (
            <button
              type="button"
              className="btn"
              aria-label={`Show what was seen for ${name}`}
              onClick={onSeen}
            >
              Show what was seen
            </button>
          )}
          {may && (
            <MenuButton label={`More for ${name}`} items={more} disabled={busy}>
              More
            </MenuButton>
          )}
        </div>
      )}
    </article>
  );
}

/** Which workflow does this work, so that the estimate can be compared. */
export function AdvisorFollow({
  task,
  onFollow,
  onClose,
}: {
  task: AdvisorTask;
  onFollow: (workflowId: string) => Promise<string | null>;
  onClose: () => void;
}): React.JSX.Element {
  const id = useId();
  const workflows = useAppStore((s) => s.workflows);
  const [chosen, setChosen] = useState(task.maybe?.workflowId ?? '');
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const save = (): void => {
    setBusy(true);
    onFollow(chosen)
      .then((wrong) => {
        if (wrong === null) onClose();
        else setProblem(wrong);
      })
      .catch((err: unknown) => setProblem(errorMessage(err)))
      .finally(() => setBusy(false));
  };
  return (
    <Modal label="A workflow for this work" maxWidth={560} onClose={onClose}>
      <h2 className="modal-title">
        <Said>{`A workflow for “${titleOf(task)}”`}</Said>
      </h2>
      <div className="modal-body">
        <p>
          From now on Orchevia compares the estimate with what is measured in the runs of
          this workflow. It says so too when the estimate was wrong.
        </p>
        <div className="field">
          <label className="field-label" htmlFor={id}>
            Workflow
          </label>
          <select
            id={id}
            className="input"
            value={chosen}
            onChange={(event) => setChosen(event.target.value)}
          >
            <option value="">Choose a workflow</option>
            {workflows.map((one) => (
              <option key={one.id} value={one.id}>
                {one.name}
              </option>
            ))}
          </select>
        </div>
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
          disabled={busy || chosen === ''}
          onClick={save}
        >
          Compare from now on
        </button>
      </div>
    </Modal>
  );
}
