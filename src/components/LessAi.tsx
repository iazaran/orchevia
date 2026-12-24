import { useEffect, useState } from 'react';
import { getBackend } from '../lib/backend';
import { errorMessage } from '../lib/errors';
import {
  MIN_ANSWERS,
  ruleSentences,
  savingOf,
  withoutAi,
  type LessAi as Found,
  type PastAnswer,
  type Proposal,
  type Tried,
} from '../lib/less-ai';
import { lessAi } from '../lib/past-answers';
import { stepLabel } from '../lib/run-report';
import { formatDurationMs, formatUsd } from '../lib/usage';
import type { Workflow } from '../lib/workflow';
import { useAppStore } from '../store';
import { Icon } from './Icon';
import { Modal } from './Modal';
import { Notice } from './Notice';
import './Examples.css';

const answers = (count: number): string =>
  `${String(count)} ${count === 1 ? 'answer' : 'answers'}`;

type Looked = { past: PastAnswer[]; found: Found };

/** Why there is no rule to take. */
function noRule(found: Exclude<Found, { proposal: Proposal }>): string {
  if (found.none === 'checked') {
    if (found.checks === 0)
      return 'Yes. Another AI checks the answers of this step, and only an AI step can have that. So it keeps its AI.';
    return found.checks === 1
      ? 'Yes. This step has a check of yours, and only an AI step can have one. It keeps its AI, so the check counts for the next answers too.'
      : 'Yes. This step has checks of yours, and only an AI step can have them. It keeps its AI, so the checks count for the next answers too.';
  }
  if (found.none === 'few')
    return `There ${found.answers === 1 ? 'is' : 'are'} ${answers(found.answers)} to different texts with the task of today. It takes at least ${String(MIN_ANSWERS)} to see a rule, so look again after some more runs.`;
  return `Yes. No fixed rule gives these ${answers(found.answers)}, so an AI is right here.`;
}

function Savings({ past }: { past: readonly PastAnswer[] }): React.JSX.Element {
  const { answers: count, eachMs, costUsd, unknownCosts } = savingOf(past);
  return (
    <p>
      In the last 30 days the AI gave {answers(count)} here, usually in{' '}
      {formatDurationMs(eachMs)}
      {costUsd > 0 && <>, with an API value of {formatUsd(costUsd)}</>}. The rule needs no
      AI, and its result comes at once.
      {count > 0 && unknownCosts > 0 && (
        <span className="field-hint">
          {' '}
          The AI did not say what {unknownCosts === count
            ? 'they'
            : String(unknownCosts)}{' '}
          cost.
        </span>
      )}
    </p>
  );
}

function OneAnswer({ one }: { one: Tried }): React.JSX.Element {
  return (
    <div className="trial-pair">
      <div data-side="then">
        <small>The AI wrote</small>
        <pre dir="auto">{one.past.answer.trim()}</pre>
      </div>
      <div data-side="now">
        <small>{one.stops === undefined ? 'The rule writes' : 'The rule stops'}</small>
        <pre dir="auto">
          {one.stops ?? ((one.now ?? '').trim() === '' ? 'Nothing' : one.now)}
        </pre>
      </div>
    </div>
  );
}

function Rule({ proposal }: { proposal: Proposal }): React.JSX.Element {
  const { change, learnedFrom, tried } = proposal;
  const wrong = tried.filter((one) => !one.same);
  const right = tried.length - wrong.length;
  return (
    <>
      <section className="trial-more" aria-label="The rule">
        <strong>What the step would do</strong>
        <ul className="teach-rules">
          {ruleSentences(change, tried[0]?.past).map((text) => (
            <li key={text} dir="auto">
              {text}
            </li>
          ))}
        </ul>
      </section>
      <p role="status">
        <Icon name={wrong.length === 0 ? 'checkCircle' : 'alert'} /> Found in{' '}
        {answers(learnedFrom)}, then tried on {String(tried.length)} others:{' '}
        <strong>
          {wrong.length === 0
            ? 'all the same as from the AI'
            : `${String(right)} of ${String(tried.length)} the same as from the AI`}
        </strong>
        .
      </p>
      {wrong.map((one) => (
        <OneAnswer key={`${one.past.runId}${one.past.at}`} one={one} />
      ))}
      <details>
        <summary>See the answers that are the same</summary>
        {tried
          .filter((one) => one.same)
          .slice(0, 5)
          .map((one) => (
            <OneAnswer key={`${one.past.runId}${one.past.at}`} one={one} />
          ))}
      </details>
    </>
  );
}

/** Whether a step needs its AI, with the rule that could do the same. */
export function LessAi({
  workflow,
  stepId,
  onUse,
  onClose,
}: {
  workflow: Workflow;
  stepId: string;
  /** Put a changed workflow into the editor. Resolves when it is saved. */
  onUse: (workflow: Workflow) => Promise<boolean>;
  onClose: () => void;
}): React.JSX.Element {
  // The workflow of the moment when the window opened: with it the AI comes back.
  const [before] = useState(workflow);
  const [looked, setLooked] = useState<Looked | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [used, setUsed] = useState(false);
  const step = before.nodes.find((node) => node.id === stepId);
  const name = stepLabel(stepId, step?.label);
  useEffect(() => {
    let alive = true;
    lessAi(before, stepId)
      .then((found) => {
        if (alive) setLooked(found);
      })
      .catch((err: unknown) => {
        if (alive) setError(errorMessage(err));
      });
    return () => {
      alive = false;
    };
  }, [before, stepId]);
  const proposal =
    looked !== null && 'proposal' in looked.found ? looked.found.proposal : null;
  const use = (next: Workflow, done: boolean): void => {
    setBusy(true);
    setError(null);
    void (async () => {
      const issue = (await getBackend().validateWorkflow(next)).find(
        ({ severity }) => severity === 'error',
      );
      if (issue !== undefined) throw new Error(issue.message);
      if (await onUse(next)) setUsed(done);
    })()
      .catch((err: unknown) => setError(errorMessage(err)))
      .finally(() => setBusy(false));
  };
  return (
    <Modal label="Does this step need an AI?" onClose={onClose} maxWidth={720}>
      <h2 className="modal-title">Does “{name}” need an AI?</h2>
      <div className="modal-body compare-body">
        {used ? (
          <Notice inline>
            “{name}” works without an AI from the next run on. The version before is in
            the history of this workflow.
          </Notice>
        ) : (
          <p>
            Orchevia compares what this step was given in past runs with what the AI
            answered. It does that on your computer. No AI is asked, and nothing changes
            before you say so.
          </p>
        )}
        {error !== null && (
          <Notice inline variant="error" onDismiss={() => setError(null)}>
            {error}
          </Notice>
        )}
        {looked === null && error === null && (
          <p role="status">Looking at past answers…</p>
        )}
        {looked !== null && 'none' in looked.found && (
          <Notice inline>{noRule(looked.found)}</Notice>
        )}
        {looked !== null && proposal !== null && (
          <>
            <Rule proposal={proposal} />
            <Savings past={looked.past} />
            <p className="field-hint">
              Keep the AI when this step also changes files or uses apps, or when the next
              texts will look different.
            </p>
          </>
        )}
      </div>
      <div className="modal-footer">
        <button type="button" className="btn" onClick={onClose}>
          {proposal !== null && !used ? 'Keep the AI' : 'Close'}
        </button>
        {proposal !== null &&
          (used ? (
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={() => use(before, false)}
            >
              Put the AI back
            </button>
          ) : (
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy}
              onClick={() => use(withoutAi(before, stepId, proposal.change), true)}
            >
              Use the step without AI
            </button>
          ))}
      </div>
    </Modal>
  );
}

interface Hit {
  workflow: Workflow;
  stepId: string;
  name: string;
  proposal: Proposal;
  past: PastAnswer[];
}

/** Looks through all workflows for AI steps that a rule can do. */
export function LessAiFinder(): React.JSX.Element | null {
  const workflows = useAppStore((s) => s.workflows);
  const [looking, setLooking] = useState(false);
  const [hits, setHits] = useState<Hit[] | null>(null);
  const [missed, setMissed] = useState(0);
  const withSteps = workflows.filter(({ definition }) =>
    definition.nodes.some(({ type }) => type === 'agent'),
  );
  if (withSteps.length === 0) return null;
  const look = async (): Promise<void> => {
    setLooking(true);
    const found: Hit[] = [];
    let failed = 0;
    for (const { definition } of withSteps)
      for (const step of definition.nodes.filter(({ type }) => type === 'agent'))
        try {
          const { past, found: one } = await lessAi(definition, step.id);
          if ('proposal' in one)
            found.push({
              workflow: definition,
              stepId: step.id,
              name: stepLabel(step.id, step.label),
              proposal: one.proposal,
              past,
            });
        } catch {
          failed += 1;
        }
    setHits(found);
    setMissed(failed);
    setLooking(false);
  };
  return (
    <section aria-labelledby="less-ai-title">
      <h2 id="less-ai-title">Steps that may not need an AI</h2>
      <p className="field-hint">
        Some AI steps only filter, sort, count or fill in a text. Orchevia compares what
        came in with what the AI answered, on your computer and without an AI, and finds
        the steps that a fixed rule can do.
      </p>
      <button
        type="button"
        className="btn"
        disabled={looking}
        onClick={() => void look()}
      >
        {looking ? 'Looking at past runs…' : 'Look for them'}
      </button>
      <div role="status">
        {hits?.length === 0 && (
          <p>No such step found. Every AI step has a reason, or too few past runs yet.</p>
        )}
        {missed > 0 && (
          <p className="field-hint">
            The past runs of {missed === 1 ? 'one step' : `${String(missed)} steps`} could
            not be read.
          </p>
        )}
      </div>
      {hits !== null && hits.length > 0 && (
        <ul className="less-ai-hits">
          {hits.map((hit) => (
            <li key={`${hit.workflow.id} ${hit.stepId}`}>
              <span>
                <strong>{hit.name}</strong> in “{hit.workflow.name}”
                <span className="field-hint">
                  {ruleSentences(hit.proposal.change, hit.past[0]).join(' ')}{' '}
                  {answers(savingOf(hit.past).answers)} in 30 days.
                </span>
              </span>
              <button
                type="button"
                className="btn"
                onClick={() => {
                  const store = useAppStore.getState();
                  store.selectWorkflow(hit.workflow.id);
                  store.setPendingIntent({ kind: 'lessAi', stepId: hit.stepId });
                  store.setView('workflows');
                }}
              >
                Look at it
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
