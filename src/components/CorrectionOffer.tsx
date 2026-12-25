import { useEffect, useId, useMemo, useState } from 'react';
import { getBackend } from '../lib/backend';
import { MOST_CHECKS, tooManyChecks, type Check } from '../lib/checks';
import {
  correctionsIn,
  proposeChecks,
  valuesOfRun,
  type Correction,
  type Values,
} from '../lib/corrections';
import { errorMessage } from '../lib/errors';
import type { Example } from '../lib/examples';
import type { RunFeedback } from '../lib/feedback';
import { changeStep } from '../lib/save-step';
import { stepName } from '../lib/run-report';
import { readLocal, writeLocal } from '../lib/storage';
import {
  isMotif,
  sameContent,
  type StoredNodeResult,
  type StoredRun,
  type Workflow,
} from '../lib/workflow';
import { useAppStore } from '../store';
import { CheckForm } from './CheckForm';
import { Icon } from './Icon';
import './Checks.css';

const ANSWERED = 'orchevia.corrections.answered';
const MOST_KEPT = 300;

const answered = (): string[] => {
  try {
    const kept: unknown = JSON.parse(readLocal(ANSWERED) ?? '[]');
    return Array.isArray(kept)
      ? kept.filter((one): one is string => typeof one === 'string')
      : [];
  } catch {
    return [];
  }
};
const answer = (key: string): void =>
  writeLocal(
    ANSWERED,
    JSON.stringify([...answered().filter((one) => one !== key), key].slice(-MOST_KEPT)),
  );

const nothing: Check = { says: '', test: { kind: 'told' } };

/**
 * Asks once, after a correction: should it count from now on? Nothing is
 * remembered without a yes, and the check is shown before it is saved.
 */
export function CorrectionOffer({
  run,
  corrections,
  values,
}: {
  run: Pick<StoredRun, 'id' | 'workflowId' | 'status'>;
  corrections: readonly Correction[];
  /** The texts of the run. */
  values?: Values;
}): React.JSX.Element | null {
  const saved = useAppStore(
    (s) => s.workflows.find(({ id }) => id === run.workflowId)?.definition,
  );
  const [done, setDone] = useState(answered);
  const [open, setOpen] = useState(false);
  const [keep, setKeep] = useState(true);
  const [examples, setExamples] = useState<Example[]>([]);
  // The step that the person named, when nothing else says which one it was.
  const [named, setNamed] = useState<string | null>(null);
  const group = useId();
  const { waiting, possible, first } = useMemo(() => {
    const writers = (one: Correction): NonNullable<Correction['mayBe']> =>
      (one.mayBe ?? [one]).filter(({ nodeId }) =>
        saved?.nodes.some(({ id, type }) => id === nodeId && type === 'agent'),
      );
    const waiting = corrections.filter(
      (one) => !done.includes(`${run.id}/${one.key}`) && writers(one).length > 0,
    );
    const [next] = waiting;
    const possible = next === undefined ? [] : writers(next);
    const writer = possible.find(({ nodeId }) => nodeId === named) ?? possible[0];
    const first = next === undefined ? undefined : { ...next, ...writer };
    return { waiting, possible, first };
  }, [corrections, done, named, run.id, saved]);
  const isUnclear =
    possible.length > 1 && !possible.some(({ nodeId }) => nodeId === named);
  const node = saved?.nodes.find(({ id }) => id === first?.nodeId);
  const proposals = useMemo(
    () =>
      saved === undefined || node === undefined || first === undefined
        ? []
        : [...proposeChecks(first, node, saved, values), nothing],
    [saved, node, first, values],
  );
  useEffect(() => {
    if (!open) return;
    let alive = true;
    getBackend()
      .listExamples(run.workflowId)
      .then((all) => {
        if (alive) setExamples(all.filter(({ enabled }) => enabled));
      })
      // Then it cannot be tried here. It can still be saved.
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [open, run.workflowId]);
  if (saved === undefined || node === undefined || first === undefined) return null;
  if (isMotif(saved)) return null;
  const finish = (): void => {
    answer(`${run.id}/${first.key}`);
    setDone(answered());
    setOpen(false);
    setNamed(null);
  };
  const { pushUiNotice } = useAppStore.getState();
  const mayKeep = run.status === 'succeeded';
  const save = async (check: Check): Promise<void> => {
    await changeStep(run.workflowId, node.id, (config) => {
      const checks = config.checks ?? [];
      const same = checks.find(({ says }) => says.trim() === check.says);
      if (same === undefined && checks.length >= MOST_CHECKS)
        throw new Error(tooManyChecks());
      if (same === undefined) return { ...config, checks: [...checks, check] };
      const { off: _off, ...rule } = same;
      if (!sameContent(rule, check))
        throw new Error(
          `This step already has another check with these words: “${check.says}”. Use other words for this one, so that both count.`,
        );
      // The person wants it to count again.
      return { ...config, checks: checks.map((one) => (one === same ? check : one)) };
    });
    finish();
    let kept = '';
    if (mayKeep && keep)
      try {
        await getBackend().keepExample(run.id);
        kept = ' This run is an example now, so later changes are tested with it.';
      } catch (err) {
        kept = ` The run could not be kept as an example: ${errorMessage(err)}`;
      }
    pushUiNotice({
      content: `Saved. “${check.says}” counts from the next run on.${kept}`,
      variant: 'info',
    });
  };
  const step = stepName(node.id, node);
  return (
    <section className="tool-card correction-offer" aria-label="Your correction">
      <div className="correction-offer-head">
        <Icon name="pen" size={18} />
        <div>
          <h3>{first.about}</h3>
          <p>
            {isUnclear
              ? 'Should this count for the next runs too? Then the step that wrote it gets a check, and Orchevia tests every new answer.'
              : `Should this count for the next runs too? Then “${step}” gets a check, and Orchevia tests every new answer.`}
          </p>
          {first.note !== '' && (
            <blockquote className="feedback-text" dir="auto">
              {first.note}
            </blockquote>
          )}
        </div>
      </div>
      {possible.length > 1 && (
        <fieldset className="check-choices">
          <legend>Which step is this about?</legend>
          {possible.map(({ nodeId }) => (
            <label key={nodeId} className="check-row">
              <input
                type="radio"
                name={group}
                checked={named === nodeId}
                onChange={() => setNamed(nodeId)}
              />
              <span dir="auto">
                {stepName(
                  nodeId,
                  saved.nodes.find(({ id }) => id === nodeId),
                )}
              </span>
            </label>
          ))}
        </fieldset>
      )}
      <div className="correction-offer-buttons">
        <button
          type="button"
          className="btn btn-primary"
          disabled={isUnclear}
          onClick={() => setOpen(true)}
        >
          Make this a check
        </button>
        <button type="button" className="btn" onClick={finish}>
          Just this time
        </button>
        {waiting.length > 1 && (
          <span className="field-hint">
            {waiting.length === 2
              ? 'One more correction comes after this one.'
              : `${String(waiting.length - 1)} more corrections come after this one.`}
          </span>
        )}
      </div>
      {open && (
        <CheckForm
          title="Make this a check"
          workflow={saved}
          node={node}
          proposals={proposals}
          examples={examples}
          before={first.before}
          after={first.after}
          {...(values !== undefined && { values })}
          asks={
            mayKeep && (
              <label className="check-row">
                <input
                  type="checkbox"
                  checked={keep}
                  onChange={(event) => setKeep(event.target.checked)}
                />
                <span>
                  Also keep this run as an example
                  <span className="field-hint">
                    Its result, with your words, is the right one. Later changes are
                    tested with it.
                  </span>
                </span>
              </label>
            )
          }
          onSave={save}
          onClose={() => setOpen(false)}
        />
      )}
    </section>
  );
}

/** Asks about everything that the person corrected in this run. */
export function RunCorrections({
  run,
  workflow,
  results,
  feedback,
}: {
  run: StoredRun;
  workflow: Workflow;
  results: readonly StoredNodeResult[];
  feedback: readonly RunFeedback[];
}): React.JSX.Element | null {
  const { dryRun, rehearsal } = run.execution?.options ?? {};
  const practice = dryRun === true || rehearsal === true;
  const corrections = useMemo(
    () => (practice ? [] : correctionsIn(workflow, results, feedback)),
    [practice, workflow, results, feedback],
  );
  const values = useMemo(() => valuesOfRun(run.inputs, results), [run.inputs, results]);
  return corrections.length === 0 ? null : (
    <CorrectionOffer run={run} corrections={corrections} values={values} />
  );
}
