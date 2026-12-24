import { useState } from 'react';
import { errorMessage } from '../lib/errors';
import { checkPlan, type Pilot, type PilotPlan } from '../lib/pilot';
import { Modal } from './Modal';
import { Notice } from './Notice';

const numberOf = (text: string): number => (text.trim() === '' ? NaN : Number(text));

/**
 * What the person writes down before a pilot begins. After the beginning a
 * change needs a reason, and the report shows both plans.
 */
export function PilotPlanForm({
  workflows,
  workflowId,
  pilot,
  onSave,
  onClose,
}: {
  /** Those that can have a new pilot. */
  workflows: readonly { id: string; name: string }[];
  workflowId?: string;
  pilot?: Pilot;
  onSave: (plan: PilotPlan, workflowId: string, why: string) => Promise<void>;
  onClose: () => void;
}): React.JSX.Element {
  const before = pilot?.plan;
  const begun = pilot?.beganAt !== undefined;
  const [workflow, setWorkflow] = useState(workflowId ?? workflows[0]?.id ?? '');
  const [howBefore, setHowBefore] = useState(before?.howBefore ?? '');
  const [days, setDays] = useState(String(before?.days ?? 30));
  const [least, setLeast] = useState(String(before?.leastPieces ?? 20));
  const [less, setLess] = useState(String(before?.lessTime ?? 30));
  const share = (one: number | undefined): string =>
    one === undefined ? '' : String(one);
  const [failed, setFailed] = useState(share(before?.mostFailed));
  const [corrected, setCorrected] = useState(share(before?.mostCorrected));
  const [why, setWhy] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const title = pilot === undefined ? 'Set up a pilot' : 'Change the plan';
  const number = (
    label: string,
    value: string,
    onChange: (value: string) => void,
    most: number,
    hint?: string,
    fewest = 0,
  ): React.JSX.Element => (
    <label className="benefit-number">
      <span>
        {label}
        {hint !== undefined && <span className="field-hint">{hint}</span>}
      </span>
      <input
        className="input"
        type="number"
        inputMode="numeric"
        min={fewest}
        max={most}
        step={1}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
    </label>
  );
  const save = async (): Promise<void> => {
    const plan: PilotPlan = {
      howBefore: howBefore.trim(),
      days: numberOf(days),
      leastPieces: numberOf(least),
      lessTime: numberOf(less),
      ...(failed.trim() !== '' && { mostFailed: numberOf(failed) }),
      ...(corrected.trim() !== '' && { mostCorrected: numberOf(corrected) }),
    };
    checkPlan(plan);
    await onSave(plan, workflow, why);
  };
  return (
    <Modal label={title} maxWidth={640} onClose={onClose} closeDisabled={busy}>
      <h2 className="modal-title">{title}</h2>
      <form
        className="benefit-form"
        onSubmit={(event) => {
          event.preventDefault();
          setBusy(true);
          setError(null);
          save()
            .then(onClose)
            .catch((err: unknown) => {
              setError(errorMessage(err));
              setBusy(false);
            });
        }}
      >
        <div className="modal-body">
          <p>
            {begun
              ? 'The pilot has begun. You can still change the plan, but the report shows the plan before, the day and your reason.'
              : 'Write down now what counts as success. Once the pilot has begun, everybody can see when the plan was changed. That makes the result worth something, also for somebody who was not there.'}
          </p>
          {error !== null && (
            <Notice inline variant="error">
              {error}
            </Notice>
          )}
          {pilot === undefined && (
            <label className="benefit-text">
              <span>Workflow</span>
              <select
                className="input"
                value={workflow}
                onChange={(event) => setWorkflow(event.target.value)}
              >
                {workflows.map(({ id, name }) => (
                  <option key={id} value={id}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label className="benefit-text">
            <span>
              How is this work done without Orchevia?
              <span className="field-hint">
                Say where it begins and where it ends, so that you time the same thing
                each time.
              </span>
            </span>
            <textarea
              className="textarea"
              dir="auto"
              rows={3}
              maxLength={2000}
              value={howBefore}
              onChange={(event) => setHowBefore(event.target.value)}
            />
          </label>
          <fieldset>
            <legend>It succeeds when</legend>
            {number(
              'Finished pieces of work, at least',
              least,
              setLeast,
              10_000,
              undefined,
              3,
            )}
            {number(
              'Less time of people for one piece, in percent',
              less,
              setLess,
              99,
              undefined,
              1,
            )}
            {number(
              'Failed or turned down, at most out of 100',
              failed,
              setFailed,
              100,
              'Empty: it does not count',
            )}
            {number(
              'Corrected by a person, at most out of 100',
              corrected,
              setCorrected,
              100,
              'Empty: it does not count',
            )}
          </fieldset>
          <fieldset>
            <legend>How long</legend>
            {number('Days', days, setDays, 365, undefined, 1)}
          </fieldset>
          {begun && (
            <label className="benefit-text">
              <span>Why do you change the plan?</span>
              <textarea
                className="textarea"
                dir="auto"
                rows={2}
                maxLength={2000}
                value={why}
                onChange={(event) => setWhy(event.target.value)}
              />
            </label>
          )}
        </div>
        <div className="modal-footer">
          <button type="button" className="btn" disabled={busy} onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" disabled={busy}>
            {busy ? 'Saving…' : pilot === undefined ? 'Set it up' : 'Save the plan'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
