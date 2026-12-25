import { useEffect, useState } from 'react';
import {
  profileOptionLabel,
  profileProviderName,
  type AgentProfile,
} from '../lib/agents';
import { getBackend } from '../lib/backend';
import {
  alsoAsked,
  isLocalAi,
  knowsAis,
  MAX_OTHERS,
  mayAsk,
  saysMore,
  scoreOf,
  suggestion,
  unknownAnswers,
  withAi,
  type Score,
} from '../lib/compare-ais';
import type { DataChange } from '../lib/data-change';
import { errorMessage } from '../lib/errors';
import type { Allowed, Judged, Outcome, Trial } from '../lib/examples';
import { ruleSentences, testedBy, withoutAi } from '../lib/less-ai';
import { lessAi } from '../lib/past-answers';
import { stepName } from '../lib/run-report';
import { useTrials } from '../lib/useTrial';
import { formatDurationMs, formatUsd } from '../lib/usage';
import { newId, type Workflow } from '../lib/workflow';
import { useAppStore } from '../store';
import { AisUnknown } from './AisUnknown';
import { AttemptEstimate } from './AttemptEstimate';
import { Icon } from './Icon';
import { Modal } from './Modal';
import { Notice } from './Notice';
import './Examples.css';

const ALL = '*';
const RULE = 'A step without AI';
const times = (count: number, one: string): string =>
  `${String(count)} ${count === 1 ? one : `${one}s`}`;

const JUDGED: { value: Judged; text: string }[] = [
  { value: 'better', text: 'Better' },
  { value: 'asGood', text: 'As good' },
  { value: 'worse', text: 'Worse' },
];

/** The workflow as it is, beside the others. */
const isToday = ({ contender }: Trial): boolean =>
  contender?.profileId === undefined && contender?.rule !== true;

/** The newest comparison of this workflow, with the AI of today first. */
function lastComparison(trials: readonly Trial[]): Trial[] {
  const group = trials.find((one) => one.contender !== undefined)?.contender?.group;
  return trials
    .filter((one) => group !== undefined && one.contender?.group === group)
    .sort(
      (a, b) =>
        Number(!isToday(a)) - Number(!isToday(b)) ||
        a.createdAt.localeCompare(b.createdAt),
    );
}

function Names({ of }: { of: readonly string[] }): React.JSX.Element {
  return <strong dir="auto">{of.join(', ')}</strong>;
}

function Costs({ score }: { score: Score }): React.JSX.Element {
  const { answers, unknownCosts, costUsd } = score;
  if (answers === 0) return <>No AI asked</>;
  if (unknownCosts === answers) return <>Not known</>;
  return (
    <>
      {formatUsd(costUsd * 100)}
      {unknownCosts > 0 && (
        <small>
          {unknownCosts === 1
            ? `1 of ${String(answers)} answers without a cost`
            : `${String(unknownCosts)} of ${String(answers)} answers without a cost`}
        </small>
      )}
    </>
  );
}

/** Everything that an answer leads to, in its order. */
function Whole({ outcome }: { outcome: Outcome }): React.JSX.Element {
  const { actions, text } = outcome;
  const more = saysMore(outcome);
  if (actions.length === 0) return <pre>{more ? text : 'Nothing'}</pre>;
  return (
    <>
      {actions.map((act, at) => (
        <div key={String(at)} className="compare-act">
          <strong dir="auto">{act.what}</strong>
          {(act.to ?? '') !== '' && <small dir="auto">{act.to}</small>}
          {act.text.trim() !== '' && <pre>{act.text}</pre>}
        </div>
      ))}
      {more && (
        <div className="compare-act">
          <strong>The result</strong>
          <pre>{text}</pre>
        </div>
      )}
    </>
  );
}

/** Different answers, one after the other, without the name of the AI. */
function JudgeAnswers({
  trials,
  busy,
  onJudge,
}: {
  trials: readonly Trial[];
  busy: boolean;
  onJudge: (from: { trialId: string }[], exampleId: string, judged: Judged) => void;
}): React.JSX.Element | null {
  const open = unknownAnswers(trials);
  const one = open[0];
  if (one === undefined) return null;
  return (
    <section className="trial-more" aria-label="Decide about an answer">
      <strong>Is this answer for “{one.example}” as good as yours?</strong>
      <p className="field-hint" role="status">
        {open.length === 1 ? 'This is the last one.' : `${String(open.length)} to go.`}{' '}
        You see who wrote it when you are done.
      </p>
      <div className="trial-pair">
        <div data-side="then">
          <small>You accepted</small>
          <Whole outcome={one.accepted} />
        </div>
        <div data-side="now">
          <small>The other answer</small>
          <Whole outcome={one.answer} />
        </div>
      </div>
      <div className="example-actions">
        {JUDGED.map(({ value, text }) => (
          <button
            key={value}
            type="button"
            className="btn"
            disabled={busy}
            onClick={() => onJudge(one.from, one.exampleId, value)}
          >
            {text}
          </button>
        ))}
      </div>
    </section>
  );
}

function Scores({
  scores,
  now,
  local,
}: {
  scores: readonly Score[];
  now: Score;
  local: (score: Score) => boolean;
}): React.JSX.Element {
  return (
    <div className="compare-scroll">
      <table className="compare-ais">
        <thead>
          <tr>
            <th scope="col">AI</th>
            <th scope="col">Right</th>
            <th scope="col">Left to correct</th>
            <th scope="col">Time of a run</th>
            <th scope="col">API value of 100 runs</th>
          </tr>
        </thead>
        <tbody>
          {scores.map((one) => (
            <tr key={one.trialId}>
              <th scope="row">
                {one.name}
                <small>
                  {one === now ? 'Today · ' : ''}
                  {one.rule
                    ? 'no AI in this step'
                    : local(one)
                      ? 'stays on this computer'
                      : 'gets your texts'}
                </small>
              </th>
              <td data-label="Right">
                {String(one.right)} of {String(one.total)}
                {one.wrong > 0 && <small>{String(one.wrong)} not right</small>}
                {one.untested > 0 && <small>{String(one.untested)} not tested</small>}
              </td>
              <td data-label="Left to correct">
                {one.untested === one.total
                  ? 'Not known'
                  : one.edits === 0
                    ? 'Nothing'
                    : `About ${times(Math.max(1, Math.round(one.edits)), 'word')} a run`}
              </td>
              <td data-label="Time of a run">{formatDurationMs(one.durationMs)}</td>
              <td data-label="API value of 100 runs">
                <Costs score={one} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Lets several AIs do the same past work and shows who does it well. */
export function CompareAis({
  workflow,
  examples,
  onUse,
  onClose,
}: {
  workflow: Workflow;
  /** The ids of the examples that are on. */
  examples: readonly string[];
  /** Put a changed workflow into the editor. Resolves when it is saved. */
  onUse: (workflow: Workflow) => Promise<boolean>;
  onClose: () => void;
}): React.JSX.Element {
  const profiles = useAppStore((s) => s.profiles);
  const aiMarks = useAppStore((s) => s.aiMarks);
  const steps = workflow.nodes.filter((node) => node.type === 'agent');
  const [step, setStep] = useState(steps.length === 1 ? (steps[0]?.id ?? ALL) : ALL);
  const [chosen, setChosen] = useState<string[]>([]);
  const [stay, setStay] = useState(false);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [used, setUsed] = useState<string | null>(null);
  const [rule, setRule] = useState<{
    step: string;
    change: DataChange;
    text: string;
  } | null>(null);
  const [withRule, setWithRule] = useState(true);
  const { trials, follow, change } = useTrials();
  useEffect(() => {
    let alive = true;
    void getBackend()
      .listTrials(workflow.id)
      .then((all) => {
        if (alive) follow(lastComparison(all));
      })
      // Then a new one starts.
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [workflow.id, follow]);
  const which = step === ALL ? steps.map(({ id }) => id) : [step];
  // A rule takes the place of one step, so it is looked for when one is chosen.
  useEffect(() => {
    if (step === ALL) return;
    let alive = true;
    lessAi(workflow, step)
      .then(({ found }) => {
        if (!alive || !('proposal' in found)) return;
        const { change, tried } = found.proposal;
        setRule({ step, change, text: ruleSentences(change, tried[0]?.past).join(' ') });
      })
      // Then the AIs are compared without it.
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [workflow, step]);
  const ruleHere = rule?.step === step ? rule : null;
  const today = [
    ...new Set(
      steps
        .filter(({ id }) => which.includes(id))
        .map(({ config }) => config.agentProfileId ?? ''),
    ),
  ];
  const others = profiles.filter(({ id }) => today.length > 1 || id !== today[0]);
  const picked = others.filter(
    (one) => chosen.includes(one.id) && (!stay || isLocalAi(one)),
  );
  const nameOf = (id: string): string => {
    const found = profiles.find((one) => one.id === id);
    return found === undefined ? 'The AI of today' : profileOptionLabel(found);
  };
  const profileOf = (id: string): AgentProfile | undefined =>
    profiles.find((one) => one.id === id);
  const mayGet = (id: string): boolean => !stay || isLocalAi(profileOf(id));
  // With the settings that the window shows.
  const ask = (now: Workflow): Allowed => ({
    ...mayAsk(now, examples, mayGet),
    ...(aiMarks !== null && { ais: aiMarks }),
  });
  const rest = steps.filter(({ id }) => !which.includes(id));
  // Another answer is another question for the AIs after it.
  const more = alsoAsked(workflow, which);
  const [asked, kept] = [more.filter(mayGet), more.filter((id) => !mayGet(id))];
  const withoutStep = ruleHere !== null && withRule;
  // One step for each AI and each step it does, to count what is asked.
  const variants: [string, Workflow, string[]][] = [
    ...picked.map((ai): [string, Workflow, string[]] => [
      ai.id,
      withAi(workflow, which, ai.id),
      steps.map(({ id }) => id),
    ]),
    ...(withoutStep
      ? [[RULE, workflow, rest.map(({ id }) => id)] as [string, Workflow, string[]]]
      : []),
  ];
  const estimate: Workflow = {
    ...workflow,
    nodes: variants.flatMap(([name, now, ids]) => {
      const may = new Set(Object.values(ask(now).steps ?? {}).flat());
      return now.nodes
        .filter(({ id }) => ids.includes(id) && may.has(id))
        .map((node) => ({ ...node, id: `${node.id}-${name}` }));
    }),
    edges: [],
  };
  // The AIs of today are asked too, where their earlier answers fit no more.
  const first = new Set(Object.values(ask(workflow).steps ?? {}).flat());
  const known = knowsAis(aiMarks, profiles, [
    ...workflow.nodes.filter(({ id }) => first.has(id)),
    ...estimate.nodes,
  ]);
  const doing = (work: () => Promise<void>): void => {
    setBusy(true);
    setError(null);
    void work()
      .catch((err: unknown) => setError(errorMessage(err)))
      .finally(() => setBusy(false));
  };
  const start = (): void =>
    doing(async () => {
      const backend = getBackend();
      const group = newId('compare');
      const started: Trial[] = [];
      try {
        const name = today.length === 1 ? nameOf(today[0] ?? '') : 'The AIs of today';
        started.push(
          await backend.startTrial(workflow, null, [...examples], ask(workflow), {
            group,
            name,
            steps: which,
          }),
        );
        for (const ai of picked) {
          const other = withAi(workflow, which, ai.id);
          started.push(
            await backend.startTrial(other, null, [...examples], ask(other), {
              group,
              name: profileOptionLabel(ai),
              steps: which,
              profileId: ai.id,
            }),
          );
        }
        if (ruleHere !== null && withRule) {
          const other = withoutAi(workflow, ruleHere.step, ruleHere.change);
          started.push(
            await backend.startTrial(other, null, [...examples], ask(other), {
              group,
              name: RULE,
              steps: which,
              rule: true,
            }),
          );
        }
      } finally {
        // What has started already goes on and is shown.
        if (started.length > 0) {
          follow(started);
          setUsed(null);
          setAsking(false);
        }
      }
    });
  const running = trials.some((one) => one.state === 'running');
  const scores = trials.map(scoreOf);
  const now = scores.find((one) => one.profileId === undefined && !one.rule);
  const compared = trials[0]?.contender?.steps ?? [];
  /** A check came after the comparison, and only an AI step can have one. */
  const hasCheck = workflow.nodes.some(
    (node) => compared.includes(node.id) && testedBy(node) !== null,
  );
  // What the person can still choose. Nobody judges an answer for the others.
  const open = trials.filter(({ contender }) => !(contender?.rule === true && hasCheck));
  const offered = scores.filter(({ trialId }) => open.some(({ id }) => id === trialId));
  const toJudge = !running && offered.some((one) => one.toJudge > 0);
  const local = (score: Score): boolean =>
    score.rule ||
    (score.profileId === undefined
      ? steps
          .filter(({ id }) => compared.includes(id))
          .every(({ config }) =>
            isLocalAi(profiles.find((one) => one.id === config.agentProfileId)),
          )
      : isLocalAi(profiles.find((one) => one.id === score.profileId)));
  const advice =
    now === undefined || running
      ? null
      : suggestion(offered, now, (one) => !stay || local(one));
  const labels = (ids: readonly string[]): string =>
    ids
      .map((id) => workflow.nodes.find((node) => node.id === id))
      .filter((node) => node !== undefined)
      .map((node) => `“${stepName(node.id, node)}”`)
      .join(', ');
  /** The workflow of now with what was compared. */
  const changedTo = (one: Score): Workflow => {
    if (!one.rule) return withAi(workflow, compared, one.profileId ?? '');
    const tested = trials.find(({ id }) => id === one.trialId)?.workflow;
    const did = tested?.nodes.find(({ id }) => id === compared[0]);
    return did?.config.data === undefined
      ? workflow
      : withoutAi(workflow, did.id, did.config.data);
  };
  const choosing = trials.length === 0 || asking;
  return (
    <Modal label="Compare AIs" onClose={onClose} maxWidth={820}>
      <h2 className="modal-title">Compare AIs on your examples</h2>
      <div className="modal-body compare-body">
        <p>
          Each AI does the same past work. You say which answers you accept, without
          seeing who wrote them. Nothing is sent or changed, and your workflow stays as it
          is.
        </p>
        {error !== null && (
          <Notice inline variant="error" onDismiss={() => setError(null)}>
            {error}
          </Notice>
        )}
        {choosing && (
          <>
            {steps.length > 1 && (
              <label className="field">
                For which step?
                <select value={step} onChange={(e) => setStep(e.target.value)}>
                  <option value={ALL}>All {String(steps.length)} AI steps</option>
                  {steps.map((node) => (
                    <option key={node.id} value={node.id}>
                      {stepName(node.id, node)}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <fieldset className="compare-choices">
              <legend>
                Today: {today.map(nameOf).join(', ')}. Compare with up to{' '}
                {String(MAX_OTHERS)}:
              </legend>
              <label className="example-check">
                <input
                  type="checkbox"
                  checked={stay}
                  onChange={(e) => setStay(e.target.checked)}
                />
                <span>My texts must stay on this computer</span>
              </label>
              {others.map((ai) => {
                const here = isLocalAi(ai);
                const on = picked.includes(ai);
                return (
                  <label key={ai.id} className="compare-ai">
                    <input
                      type="checkbox"
                      checked={on}
                      disabled={(stay && !here) || (!on && picked.length >= MAX_OTHERS)}
                      onChange={(e) =>
                        setChosen(
                          e.target.checked
                            ? [...picked.map(({ id }) => id), ai.id]
                            : chosen.filter((id) => id !== ai.id),
                        )
                      }
                    />
                    <span>
                      {profileOptionLabel(ai)}
                      <small>
                        {here
                          ? 'Stays on this computer'
                          : `Your texts go to ${profileProviderName(ai)}`}
                      </small>
                    </span>
                  </label>
                );
              })}
              {ruleHere !== null && (
                <label className="compare-ai">
                  <input
                    type="checkbox"
                    checked={withRule}
                    onChange={(e) => setWithRule(e.target.checked)}
                  />
                  <span>
                    {RULE}
                    <small>{ruleHere.text}</small>
                  </span>
                </label>
              )}
              {others.length === 0 && (
                <p className="field-hint">
                  You have connected one AI. Connect another one under Settings → AI
                  agents.
                </p>
              )}
            </fieldset>
            {variants.length > 0 && (
              <div className="field-hint">
                {examples.length === 1
                  ? 'For your example:'
                  : `For each of the ${String(examples.length)} examples:`}
                <AttemptEstimate workflow={estimate} test />
                {asked.length > 0 && (
                  <p>
                    Another answer is a new question for the AIs that work with it. These
                    can get your texts, too: <Names of={asked.map(nameOf)} />.
                  </p>
                )}
                {kept.length > 0 && (
                  <p>
                    These AIs of your workflow would send your texts away, so they are not
                    asked, and what they do stays untested:{' '}
                    <Names of={kept.map(nameOf)} />.
                  </p>
                )}
                The AI of today is asked only where its earlier answer fits no more.
              </div>
            )}
            {!known && <AisUnknown />}
          </>
        )}
        {!choosing && (
          <>
            <p className="field-hint">Compared in {labels(compared)}.</p>
            {running && (
              <ul className="compare-progress" role="status">
                {trials.map((trial) => {
                  const done = trial.cases.filter((c) => c.verdict !== undefined).length;
                  return (
                    <li key={trial.id}>
                      <span>{trial.contender?.name}</span>
                      <progress
                        aria-label={trial.contender?.name}
                        value={done}
                        max={trial.cases.length}
                      />
                      {String(done)} of {String(trial.cases.length)}
                    </li>
                  );
                })}
              </ul>
            )}
            {toJudge && (
              <JudgeAnswers
                trials={open}
                busy={busy}
                onJudge={(from, exampleId, judged) =>
                  doing(async () => {
                    for (const { trialId } of from)
                      change(await getBackend().judgeCase(trialId, exampleId, judged));
                  })
                }
              />
            )}
            {!running && !toJudge && now !== undefined && (
              <>
                <Scores
                  scores={scores.filter(
                    (one) => offered.includes(one) || one.toJudge === 0,
                  )}
                  now={now}
                  local={local}
                />
                {advice !== null && (
                  <div className="trial-more" role="status">
                    <strong>
                      <Icon name={advice.take === undefined ? 'eye' : 'checkCircle'} />{' '}
                      {advice.unsure === true
                        ? 'Too early to say'
                        : advice.take === undefined
                          ? 'No reason to change'
                          : `${advice.take.name} would do`}
                    </strong>
                    <p>{advice.text}</p>
                    <p className="field-hint">
                      This holds for your {times(now.total, 'example')}. More and
                      different ones make it surer.
                    </p>
                  </div>
                )}
                <div className="example-actions">
                  {offered
                    .filter((one) => one !== now && one.right > 0)
                    .sort((one) => (one === advice?.take ? -1 : 0))
                    .map((one) => (
                      <button
                        key={one.trialId}
                        type="button"
                        className={`btn${one === advice?.take ? ' btn-primary' : ''}`}
                        disabled={busy || used !== null}
                        onClick={() =>
                          doing(async () => {
                            if (await onUse(changedTo(one))) setUsed(one.name);
                          })
                        }
                      >
                        Use {one.rule ? 'the rule' : one.name}
                      </button>
                    ))}
                </div>
                {used !== null && (
                  <Notice inline>
                    {used} does {labels(compared)} from the next run on. The version
                    before is in the history of this workflow.
                  </Notice>
                )}
              </>
            )}
          </>
        )}
      </div>
      <div className="modal-footer">
        {asking ? (
          <button type="button" className="btn" onClick={() => setAsking(false)}>
            Back to the result
          </button>
        ) : (
          <button type="button" className="btn" onClick={onClose}>
            Close
          </button>
        )}
        {running && (
          <button
            type="button"
            className="btn"
            disabled={busy}
            onClick={() =>
              doing(async () => {
                for (const { id } of trials.filter((one) => one.state === 'running')) {
                  const stopped = await getBackend().stopTrial(id);
                  if (stopped !== null) change(stopped);
                }
              })
            }
          >
            Stop
          </button>
        )}
        {!choosing && !running && (
          <button type="button" className="btn" onClick={() => setAsking(true)}>
            Compare others
          </button>
        )}
        {choosing && (
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy || !known || (picked.length === 0 && !withoutStep)}
            onClick={start}
          >
            {busy ? 'Starting…' : `Compare on ${times(examples.length, 'example')}`}
          </button>
        )}
      </div>
    </Modal>
  );
}
