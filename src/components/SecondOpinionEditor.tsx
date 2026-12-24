import { useId } from 'react';
import { profileInstalled, profileOptionLabel, type AgentProfile } from '../lib/agents';
import { nobodyElse, possibleCheckers } from '../lib/checker-choice';
import { actsByItself } from '../lib/exact-steps';
import { notIndependent } from '../lib/opinion-words';
import { checkerConflict, type Privacy } from '../lib/private-mode';
import {
  canCheckAnswers,
  checkersOf,
  MOST_CHECKERS,
  MOST_ROUNDS,
  NEEDS_A_CHECKER,
  opinionAttempts,
  opinionRounds,
  type SecondOpinion,
  type WhenOpen,
} from '../lib/second-opinion';
import type { WorkflowNode } from '../lib/workflow';
import { useAppStore } from '../store';
import './SecondOpinion.css';

const WHEN_OPEN: { value: WhenOpen; text: string; hint: string }[] = [
  {
    value: 'ask',
    text: 'Ask me',
    hint: 'The run waits. You see both sides with their quotes and decide.',
  },
  {
    value: 'goOn',
    text: 'Go on and note it',
    hint: 'The next steps get the answer. The run names the disagreement.',
  },
  {
    value: 'fail',
    text: 'Let the step fail',
    hint: 'No other step gets this answer.',
  },
];
const PLACE = [
  'The AI that checks',
  'The second AI that checks',
  'The third AI that checks',
];

/** Let other AIs check the answer of this step. */
export function SecondOpinionEditor({
  node,
  privacy,
  onChange,
}: {
  node: WorkflowNode;
  privacy: Privacy;
  onChange: (setting: SecondOpinion | undefined) => void;
}): React.JSX.Element {
  const profiles = useAppStore((s) => s.profiles);
  const tools = useAppStore((s) => s.tools);
  const baseId = useId();
  const setting = node.config.secondOpinion;
  const chosen = setting?.by ?? [];
  const writer = profiles.find(({ id }) => id === node.config.agentProfileId);
  const possible = possibleCheckers(writer, chosen, profiles, tools, privacy);
  const nobody = nobodyElse(writer, possible);
  const next = possible.find(({ id }) => id !== writer?.id);
  const label = (one: AgentProfile): string =>
    `${profileOptionLabel(one)}${one.id === writer?.id ? ' (writes the answer)' : ''}`;
  const problemOf = (id: string): string | null => {
    const profile = profiles.find((one) => one.id === id);
    if (profile === undefined)
      return 'This AI is not there any more. Choose another one.';
    if (!canCheckAnswers(profile)) return NEEDS_A_CHECKER;
    const conflict = checkerConflict(privacy, profile);
    if (conflict !== null) return `${conflict.problem} ${conflict.fix}`;
    return profileInstalled(profile, tools) === false
      ? 'The program of this AI was not found on this computer. Install it or choose another AI.'
      : null;
  };
  const whenOpen = setting?.whenOpen ?? 'ask';
  const more = opinionAttempts(node, actsByItself(node)).all;
  return (
    <div className="field second-opinion" role="group" aria-label="Second opinion">
      <label className="check-row">
        <input
          type="checkbox"
          checked={setting !== undefined}
          disabled={setting === undefined && next === undefined}
          onChange={(event) =>
            onChange(
              event.target.checked && next !== undefined ? { by: [next.id] } : undefined,
            )
          }
        />
        <span>
          Let another AI check the answer
          <span className="field-hint">
            {setting === undefined && nobody !== null
              ? nobody
              : 'It gets the task, the texts of this step and the answer, and can only read them. Orchevia looks for every quote. An agreement does not prove that the answer is right.'}
          </span>
        </span>
      </label>
      {setting !== undefined && (
        <>
          {checkersOf(setting, writer, profiles).map((checker, at) => {
            const problem = problemOf(checker.id);
            const same = notIndependent(checker);
            const known = profiles.find(({ id }) => id === checker.id);
            const id = `${baseId}-${String(at)}`;
            return (
              <div key={at} className="second-opinion-ai">
                <label className="field-label" htmlFor={id}>
                  {PLACE[at] ?? 'Another AI that checks'}
                </label>
                <div className="second-opinion-choice">
                  <select
                    id={id}
                    className="input"
                    value={checker.id}
                    aria-invalid={problem !== null}
                    aria-describedby={`${id}-about`}
                    onChange={(event) =>
                      onChange({
                        ...setting,
                        by: chosen.map((one, index) =>
                          index === at ? event.target.value : one,
                        ),
                      })
                    }
                  >
                    <option value={checker.id}>
                      {known === undefined ? `Not there: ${checker.id}` : label(known)}
                    </option>
                    {possible.map((one) => (
                      <option key={one.id} value={one.id}>
                        {label(one)}
                      </option>
                    ))}
                  </select>
                  {chosen.length > 1 && (
                    <button
                      type="button"
                      className="btn btn-ghost"
                      aria-label={`Remove ${checker.name}`}
                      onClick={() =>
                        onChange({
                          ...setting,
                          by: chosen.filter((_, index) => index !== at),
                        })
                      }
                    >
                      Remove
                    </button>
                  )}
                </div>
                <span
                  id={`${id}-about`}
                  className={problem === null ? 'field-hint' : 'second-opinion-problem'}
                >
                  {problem ?? same ?? ''}
                </span>
              </div>
            );
          })}
          {chosen.length < MOST_CHECKERS && next !== undefined && (
            <button
              type="button"
              className="btn btn-inline"
              onClick={() => onChange({ ...setting, by: [...chosen, next.id] })}
            >
              + Add another AI
            </button>
          )}
          <div className="field">
            <label className="field-label" htmlFor={`${baseId}-open`}>
              When they still do not agree
            </label>
            <select
              id={`${baseId}-open`}
              className="input"
              value={whenOpen}
              aria-describedby={`${baseId}-open-hint`}
              onChange={(event) => {
                const { whenOpen: _was, ...rest } = setting;
                const value = WHEN_OPEN.find((one) => one.value === event.target.value);
                onChange(
                  value === undefined || value.value === 'ask'
                    ? rest
                    : { ...rest, whenOpen: value.value },
                );
              }}
            >
              {WHEN_OPEN.map(({ value, text }) => (
                <option key={value} value={value}>
                  {text}
                </option>
              ))}
            </select>
            <span id={`${baseId}-open-hint`} className="field-hint">
              {WHEN_OPEN.find(({ value }) => value === whenOpen)?.hint}
            </span>
          </div>
          <details className="second-opinion-more">
            <summary>More</summary>
            {actsByItself(node) ? (
              <p className="field-hint">
                This step sends or changes something by itself, so its AI is never asked
                to correct the answer.
              </p>
            ) : (
              <div className="field">
                <label className="field-label" htmlFor={`${baseId}-rounds`}>
                  How often the first AI may correct or defend its answer
                </label>
                <select
                  id={`${baseId}-rounds`}
                  className="input"
                  value={String(opinionRounds(setting))}
                  onChange={(event) => {
                    const { rounds: _was, ...rest } = setting;
                    const rounds = Number(event.target.value);
                    onChange(rounds === 1 ? rest : { ...rest, rounds });
                  }}
                >
                  {Array.from({ length: MOST_ROUNDS }, (_, at) => (
                    <option key={at} value={String(at + 1)}>
                      {at === 0 ? 'Once' : 'Twice'}
                    </option>
                  ))}
                </select>
              </div>
            )}
            <p className="field-hint">
              The other AI sees only the texts that this step gets. It does not see files
              or pages that the first AI opens by itself.
            </p>
          </details>
          <span className="field-hint">
            {more === 1
              ? 'This asks an AI once more each time.'
              : `This asks AIs up to ${String(more)} times more each time.`}
          </span>
        </>
      )}
    </div>
  );
}
