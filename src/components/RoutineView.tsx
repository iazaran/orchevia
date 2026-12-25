import { stepName } from '../lib/run-report';
import {
  countSentence,
  dayText,
  differenceSentence,
  HOW_WORDS,
  NEED_WORDS,
  stepWords,
  SYSTEM_NAMES,
  type OpenedRoutine,
  type RoutineNeed,
  type RoutineSample,
  type RoutineStepTest,
} from '../lib/routine';
import { roleLabel } from '../lib/agents';
import { inputInWords, type Workflow } from '../lib/workflow';
import { Notice } from './Notice';
import { TouchList } from './TouchLabel';
import './Examples.css';
import './Routine.css';

/** A part of the page with its title. */
export function RoutineSection({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}): React.JSX.Element {
  return (
    <section className="routine-section" aria-label={title}>
      <h4>{title}</h4>
      {children}
    </section>
  );
}

const needName = ({ kind, name }: RoutineNeed): string =>
  kind === 'ai' ? roleLabel(name) : name;

export function RoutineNeeds({
  needs,
}: {
  needs: readonly RoutineNeed[];
}): React.JSX.Element {
  if (needs.length === 0)
    return <p>It needs nothing. It works as it is, on every computer.</p>;
  return (
    <ul className="routine-list">
      {needs.map((need) => (
        <li key={`${need.kind} ${need.name}`}>
          {NEED_WORDS[need.kind]}{' '}
          <strong dir="auto">{needName(need) || 'without a name'}</strong>
          {need.steps.length > 0 && (
            <small className="field-hint" dir="auto">
              {need.steps.join(', ')}
            </small>
          )}
        </li>
      ))}
    </ul>
  );
}

export function StepTests({
  steps,
}: {
  steps: readonly RoutineStepTest[];
}): React.JSX.Element | null {
  if (steps.length === 0) return null;
  return (
    <details className="preview-details">
      <summary>How each step was tested</summary>
      <ul className="routine-list">
        {steps.map(({ step, name, how, why }) => (
          <li key={step} data-how={how}>
            <strong dir="auto">{name}</strong>
            <span>{HOW_WORDS[how]}</span>
            {why !== undefined && why !== '' && (
              <small className="field-hint">{why}</small>
            )}
          </li>
        ))}
      </ul>
    </details>
  );
}

/** One example of the file, with everything that it says. */
function SampleView({
  sample,
  workflow,
}: {
  sample: RoutineSample;
  workflow: Workflow;
}): React.JSX.Element {
  const nameOf = (id: string): string =>
    stepName(
      id,
      workflow.nodes.find((node) => node.id === id),
    );
  const values = Object.entries(sample.inputs).filter(([, value]) => value !== '');
  const { text, actions } = sample.expected;
  return (
    <li>
      <details className="example-card trial-case">
        <summary>
          <span className="example-name" dir="auto">
            {sample.name}
          </span>
          <small className="field-hint">As if it is {dayText(sample.day)}</small>
        </summary>
        <div className="example-body">
          {values.length > 0 && (
            <div>
              <strong>It starts with</strong>
              <dl className="example-values">
                {values.map(([name, value]) => (
                  <div key={name}>
                    <dt dir="auto">
                      {workflow.inputs?.find((input) => input.name === name)?.label ??
                        name}
                    </dt>
                    <dd dir="auto">{inputInWords(value)}</dd>
                  </div>
                ))}
              </dl>
            </div>
          )}
          {(sample.answers ?? []).length > 0 && (
            <div>
              <strong>Saved answers of its steps</strong>
              <dl className="example-values">
                {(sample.answers ?? []).map((answer, at) => (
                  <div key={String(at)}>
                    <dt dir="auto">{nameOf(answer.step)}</dt>
                    <dd dir="auto">{answer.text}</dd>
                  </div>
                ))}
              </dl>
            </div>
          )}
          <div>
            <strong>The expected result</strong>
            {text.trim() !== '' && (
              <p className="routine-text" dir="auto">
                {text}
              </p>
            )}
            {actions.length > 0 && (
              <dl className="example-values">
                {actions.map((act, at) => (
                  <div key={String(at)}>
                    <dt dir="auto">{act.what}</dt>
                    <dd dir="auto">{act.text}</dd>
                  </div>
                ))}
              </dl>
            )}
          </div>
        </div>
      </details>
    </li>
  );
}

/** What the file says, and what this computer sees in it. It only shows. */
export function RoutineView({
  opened,
  own = false,
}: {
  opened: OpenedRoutine;
  /** The person looks at their own file before they save it. */
  own?: boolean;
}): React.JSX.Element {
  const { workflow, routine, reach, differences, needs, system, unfit, notes } = opened;
  const { author, description, license, tests, examples, fits } = routine;
  const steps = workflow.nodes.filter(({ type }) => type !== 'start' && type !== 'end');
  const systems = fits.systems.map((one) => SYSTEM_NAMES[one]).join(', ');
  return (
    <div className="routine-view">
      <RoutineSection title="What it does">
        {description !== undefined && (
          <p className="routine-text" dir="auto">
            {description}
          </p>
        )}
        <ol className="routine-steps">
          {steps.map((node) => (
            <li key={node.id}>
              <strong dir="auto">{stepName(node.id, node)}</strong>
              <small className="field-hint">{stepWords(node)}</small>
            </li>
          ))}
        </ol>
        {(author !== undefined || license !== undefined) && (
          <dl className="routine-facts">
            {author !== undefined && (
              <div>
                <dt>Author, as the file says</dt>
                <dd dir="auto">{author}</dd>
              </div>
            )}
            {license !== undefined && (
              <div>
                <dt>Licence</dt>
                <dd dir="auto">{license}</dd>
              </div>
            )}
          </dl>
        )}
      </RoutineSection>

      <RoutineSection title="What it can touch">
        <p className="field-hint">
          Orchevia read this from the steps on this computer, not from the words of the
          author.
        </p>
        <TouchList label={reach} />
        {differences.length > 0 && (
          <Notice inline variant="warn">
            The file does not say the same about itself:
            <ul>
              {differences.map((one) => (
                <li key={`${one.wrong} ${one.what} ${one.where ?? ''}`} dir="auto">
                  {differenceSentence(one)}
                </li>
              ))}
            </ul>
          </Notice>
        )}
      </RoutineSection>

      <RoutineSection title={own ? 'What it needs there' : 'What it needs here'}>
        {!own && unfit.length > 0 && (
          <Notice inline variant="warn">
            Some of it cannot work on {SYSTEM_NAMES[system]} as it is:
            <ul>
              {unfit.map((one) => (
                <li key={`${one.node} ${one.why}`}>
                  <strong dir="auto">{one.step}</strong>: {one.why}
                </li>
              ))}
            </ul>
          </Notice>
        )}
        <RoutineNeeds needs={needs} />
        {(systems !== '' || fits.app !== '') && (
          <p className="field-hint">
            {systems !== '' && <>Works on {systems}. </>}
            {fits.app !== '' && <>Needs Orchevia {fits.app} or newer.</>}
          </p>
        )}
        {notes.length > 0 && (
          <ul className="routine-list">
            {notes.map((note) => (
              <li key={note} dir="auto">
                {note}
              </li>
            ))}
          </ul>
        )}
      </RoutineSection>

      <RoutineSection
        title={
          own ? 'What it says about your tests' : 'What the author says about the tests'
        }
      >
        {tests === undefined ? (
          <p>
            Nothing was tested. The file shows what the workflow does, and not that it
            works.
          </p>
        ) : (
          <>
            <p>{countSentence(tests)}</p>
            <p className="field-hint">
              Tested on {dayText(tests.day)} with Orchevia {tests.app} on{' '}
              {SYSTEM_NAMES[tests.system]}. Orchevia wrote this on the author’s computer.
              It is not a signature: anybody can change a file.
            </p>
            <StepTests steps={tests.steps} />
          </>
        )}
        {examples.length > 0 && (
          <details className="preview-details" open={own}>
            <summary>The examples in the file</summary>
            <p className="field-hint">All values in them are made up.</p>
            <ul className="examples-list">
              {examples.map((sample, at) => (
                <SampleView key={String(at)} sample={sample} workflow={workflow} />
              ))}
            </ul>
          </details>
        )}
      </RoutineSection>
    </div>
  );
}
