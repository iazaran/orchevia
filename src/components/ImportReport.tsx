import { useCallback, useEffect, useRef, useState } from 'react';
import { getBackend, mayEdit } from '../lib/backend';
import { errorMessage } from '../lib/errors';
import type { Example } from '../lib/examples';
import {
  countOf,
  DONE_WORDS,
  reportMarkdown,
  RESULT_WORDS,
  stepNames,
  stopsRuns,
  withDone,
  type ImportLine,
  type ImportReport,
  type LineResult,
} from '../lib/import-report';
import { asExample, readSamples } from '../lib/n8n-sample';
import { startIntent, startText } from '../lib/template-start';
import { missingIn } from '../lib/unfinished';
import { useTrial } from '../lib/useTrial';
import type { StoredWorkflow, Workflow } from '../lib/workflow';
import { formatDate } from '../lib/time';
import { useAppStore } from '../store';
import { TrialView } from './Examples';
import { Icon, type IconName } from './Icon';
import { Modal } from './Modal';
import { Notice } from './Notice';
import { Segmented } from './Segmented';
import './ImportReport.css';

const ICONS: Record<LineResult, IconName> = {
  same: 'checkCircle',
  different: 'eye',
  connect: 'plug',
  unsupported: 'alert',
};
const RESULTS = ['same', 'different', 'connect', 'unsupported'] as const;

function ResultBadge({
  result,
  count,
}: {
  result: LineResult;
  count?: number;
}): React.JSX.Element {
  return (
    <span className="import-result" data-result={result}>
      <Icon name={ICONS[result]} size={13} />
      {count === undefined
        ? RESULT_WORDS[result]
        : `${RESULT_WORDS[result]}: ${String(count)}`}
    </span>
  );
}

/** How many nodes and settings work the same, differ, and so on. */
export function ImportCounts({ report }: { report: ImportReport }): React.JSX.Element {
  return (
    <ul className="import-counts" aria-label="Result of the import">
      {RESULTS.filter((result) => countOf(report, result) > 0).map((result) => (
        <li key={result}>
          <ResultBadge result={result} count={countOf(report, result)} />
        </li>
      ))}
    </ul>
  );
}

function LineView({
  line,
  workflow,
  onDone,
  onShow,
}: {
  line: ImportLine;
  workflow: Workflow;
  onDone: ((done: boolean) => void) | undefined;
  onShow: (nodeId: string) => void;
}): React.JSX.Element {
  const steps = stepNames(line, workflow);
  const mark = DONE_WORDS[line.result];
  return (
    <li className="import-line" data-done={line.done === true}>
      <div className="import-line-head">
        <strong dir="auto">{line.name}</strong>
        {line.kind !== undefined && (
          <small className="field-hint" dir="auto">
            {line.kind}
          </small>
        )}
        <ResultBadge result={line.result} />
      </div>
      {steps.length > 0 && (
        <p className="import-steps">
          <span className="field-hint">
            {steps.length === 1 ? 'Step here:' : 'Steps here:'}
          </span>
          {steps.map(({ id, name }) => (
            <button
              key={id}
              type="button"
              className="btn btn-inline"
              title="Show this step"
              dir="auto"
              onClick={() => onShow(id)}
            >
              {name}
            </button>
          ))}
        </p>
      )}
      {line.notes.length > 0 && (
        <ul className="import-notes">
          {line.notes.map((note) => (
            <li key={note} dir="auto">
              {note}
            </li>
          ))}
        </ul>
      )}
      {stopsRuns(line, workflow) && (
        <p className="import-stops">A run stops here until this step is finished.</p>
      )}
      {mark !== null && (
        <label className="import-done">
          <input
            type="checkbox"
            checked={line.done === true}
            disabled={onDone === undefined}
            aria-label={`${mark}: ${line.name}`}
            onChange={(e) => onDone?.(e.target.checked)}
          />
          <span>{mark}</span>
        </label>
      )}
    </li>
  );
}

function Lines({
  title,
  lines,
  ...rest
}: {
  title: string;
  lines: ImportLine[];
  workflow: Workflow;
  onDone: ((line: ImportLine, done: boolean) => void) | undefined;
  onShow: (nodeId: string) => void;
}): React.JSX.Element | null {
  const { onDone } = rest;
  if (lines.length === 0) return null;
  return (
    <section className="import-section" aria-label={title}>
      <h4>{title}</h4>
      <ol className="import-lines">
        {lines.map((line) => (
          <LineView
            key={line.id}
            line={line}
            workflow={rest.workflow}
            onShow={rest.onShow}
            onDone={onDone === undefined ? undefined : (done) => onDone(line, done)}
          />
        ))}
      </ol>
    </section>
  );
}

/** The proposals of an import. The person switches each one on, or not. */
function Starts({
  report,
  workflow,
  open,
}: {
  report: ImportReport;
  workflow: Workflow;
  /** Steps that would stop such a run. */
  open: number;
}): React.JSX.Element | null {
  const setPendingAutomation = useAppStore((s) => s.setPendingAutomation);
  const setView = useAppStore((s) => s.setView);
  const [on, setOn] = useState(0);
  useEffect(() => {
    let alive = true;
    void Promise.all([getBackend().listSchedules(), getBackend().listWatchers()])
      .then(([schedules, watchers]) => {
        if (alive)
          setOn(
            [...schedules, ...watchers].filter(
              (one) => one.workflowId === workflow.id && one.enabled,
            ).length,
          );
      })
      // Automations shows them in any case.
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [workflow.id]);
  if (report.starts.length === 0) return null;
  return (
    <section className="import-section" aria-label="How it can start by itself">
      <h4>How it can start by itself</h4>
      <p className="field-hint">
        {on > 0
          ? 'You already let this workflow start by itself. You find that under Automations.'
          : 'This is how it started in n8n. Here it is only a proposal, and it is off.'}
      </p>
      <ul className="import-lines">
        {report.starts.map(({ start, timezone }, at) => (
          <li key={String(at)} className="import-line import-start">
            <span>
              <strong>{startText(start)}</strong>
              {timezone !== undefined && (
                <small className="field-hint"> Time zone: {timezone}</small>
              )}
            </span>
            {on === 0 && <span className="import-off">Off</span>}
            {mayEdit() && (
              <button
                type="button"
                className="btn"
                onClick={() => {
                  const intent = startIntent(start, workflow, '');
                  if (intent.kind === 'schedule' && timezone !== undefined)
                    intent.schedule.timezone = timezone;
                  setPendingAutomation(intent);
                  setView('automations');
                }}
              >
                Set it up…
              </button>
            )}
          </li>
        ))}
      </ul>
      {open > 0 && (
        <p className="field-hint">
          Finish the steps first. Until then, a run that starts by itself stops too.
        </p>
      )}
    </section>
  );
}

/** Runs of n8n that this workflow is compared with. */
function Compare({
  report,
  workflow,
}: {
  report: ImportReport;
  workflow: Workflow;
}): React.JSX.Element {
  const { id } = workflow;
  const [samples, setSamples] = useState<Example[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [said, setSaid] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const { trial, follow } = useTrial();
  const file = useRef<HTMLInputElement>(null);
  const fail = useCallback((err: unknown) => setError(errorMessage(err)), []);
  const load = useCallback(
    () =>
      getBackend()
        .listExamples(id)
        .then((all) => setSamples(all.filter((one) => one.fromN8n !== undefined)))
        .catch(fail),
    [id, fail],
  );
  useEffect(() => void load(), [load]);
  const doing = (work: () => Promise<void>): void => {
    setBusy(true);
    setError(null);
    void work()
      .catch(fail)
      .finally(() => setBusy(false));
  };
  const add = (chosen: File | undefined): void => {
    if (chosen === undefined) return;
    doing(async () => {
      setSaid([]);
      if (chosen.size > 5_000_000)
        throw new Error('This file is larger than 5 MB. Use a run with less data.');
      const found = readSamples(await chosen.text(), report, workflow);
      for (const sample of found.samples)
        await getBackend().saveExample(asExample(sample, id));
      setSaid([...found.refused, ...found.samples.flatMap(({ notes }) => notes)]);
      await load();
      if (found.samples.length === 0) throw new Error('No run of this file can be used.');
    });
  };
  const used = (samples ?? []).filter((one) => one.enabled);
  return (
    <section className="import-section" aria-label="Compare with n8n">
      <h4>Compare with n8n</h4>
      <p className="field-hint">
        Orchevia goes through the workflow with the values of a run in n8n and shows for
        each step whether the same comes out. It sends and changes nothing, and it asks no
        AI and no service.
      </p>
      {samples !== null && samples.length > 0 && (
        <ul className="import-samples">
          {samples.map((one) => (
            <li key={one.id}>
              <strong dir="auto">{one.name}</strong>
              {!one.enabled && <small className="field-hint"> (not used)</small>}
              {(one.note ?? '') !== '' && (
                <small className="field-hint" dir="auto">
                  {one.note}
                </small>
              )}
            </li>
          ))}
        </ul>
      )}
      {error !== null && (
        <Notice inline variant="error" onDismiss={() => setError(null)}>
          {error}
        </Notice>
      )}
      {said.length > 0 && samples?.length === 0 && (
        <ul className="import-notes">
          {said.map((note) => (
            <li key={note}>{note}</li>
          ))}
        </ul>
      )}
      {mayEdit() && (
        <div className="import-actions">
          {used.length > 0 && (
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy || trial?.state === 'running'}
              onClick={() =>
                doing(async () =>
                  follow(
                    await getBackend().startTrial(
                      workflow,
                      null,
                      used.map((one) => one.id),
                      { ask: false, read: false },
                    ),
                  ),
                )
              }
            >
              Compare with n8n
            </button>
          )}
          <button
            type="button"
            className="btn"
            disabled={busy}
            onClick={() => file.current?.click()}
          >
            Add a saved run…
          </button>
          <input
            ref={file}
            type="file"
            accept=".json,application/json"
            aria-label="Saved run of n8n"
            hidden
            onChange={(e) => {
              add(e.target.files?.[0]);
              e.target.value = '';
            }}
          />
        </div>
      )}
      <details>
        <summary>How to get a run out of n8n</summary>
        <ul className="import-notes">
          <li>
            Pin the output of the nodes in n8n, download the workflow, and choose that
            file here.
          </li>
          <li>
            Or ask the API of n8n for one run, and save the answer as a file:{' '}
            <code>GET /api/v1/executions/123?includeData=true</code>
          </li>
        </ul>
        <p className="field-hint">
          The file stays on this computer. Values of keys and passwords are left out.
        </p>
      </details>
      {trial !== null && (
        <TrialView trial={trial} follow={follow} onChanged={() => void load()} />
      )}
    </section>
  );
}

/**
 * What an import from n8n kept, what is different and what is left to do. It
 * stays with the workflow. Nothing in it starts, connects or sends anything.
 */
export function ImportReportDialog({
  workflow,
  report,
  onChange,
  onShow,
  onClose,
}: {
  workflow: StoredWorkflow;
  report: ImportReport;
  onChange: (report: ImportReport) => void;
  /** Show a step on the canvas. */
  onShow: (nodeId: string) => void;
  onClose: () => void;
}): React.JSX.Element {
  const { definition } = workflow;
  const intro = useRef<HTMLParagraphElement>(null);
  // Not the first check mark: that can be far down.
  useEffect(() => intro.current?.focus(), []);
  const [show, setShow] = useState<'open' | 'all'>('all');
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const todo = report.lines.filter(
    (line) => DONE_WORDS[line.result] !== null && line.done !== true,
  );
  const lines = show === 'all' ? report.lines : todo;
  const open = definition.nodes.filter((node) => missingIn(node) !== undefined).length;
  const mark = (line: ImportLine, done: boolean): void => {
    const next = withDone(report, line.id, done);
    onChange(next);
    setError(null);
    void getBackend()
      .saveImportReport(workflow.id, next)
      .catch((err: unknown) => {
        onChange(report);
        setError(errorMessage(err));
      });
  };
  const save = (): void => {
    setError(null);
    void getBackend()
      .saveTextAs(`${definition.name}-import.md`, reportMarkdown(report, definition))
      .then((path) => {
        if (path !== null) setSaved(path);
      })
      .catch((err: unknown) => setError(errorMessage(err)));
  };
  const rest = {
    workflow: definition,
    onShow,
    onDone: mayEdit() ? mark : undefined,
  };
  return (
    <Modal
      label="What came from n8n"
      onClose={onClose}
      closeLabel="Close the report"
      onBackdrop={onClose}
      maxWidth={860}
      className="import-report"
    >
      <h3 className="modal-title">What came from n8n</h3>
      <div className="modal-body">
        <p ref={intro} tabIndex={-1} className="import-intro">
          This is what became of “<bdi>{report.name}</bdi>”, imported on{' '}
          {formatDate(report.at)}. Nothing starts by itself, and no account or key came
          along.
        </p>
        <ImportCounts report={report} />
        <p className="import-state" data-open={open > 0} role="status">
          <Icon name={open > 0 ? 'alert' : 'checkCircle'} size={15} />
          {open === 0
            ? 'Every step is finished.'
            : open === 1
              ? 'One step is not finished. A run stops there.'
              : `${String(open)} steps are not finished. A run stops at the first of them.`}
        </p>
        {error !== null && (
          <Notice inline variant="error" onDismiss={() => setError(null)}>
            {error}
          </Notice>
        )}
        {saved !== null && (
          <Notice inline variant="info" onDismiss={() => setSaved(null)}>
            Saved the report to {saved}.
          </Notice>
        )}
        <Segmented
          label="Which lines"
          value={show}
          onChange={setShow}
          options={[
            { value: 'all', label: `Everything (${String(report.lines.length)})` },
            { value: 'open', label: `Left to do (${String(todo.length)})` },
          ]}
        />
        {lines.length === 0 && <p>You have dealt with every line.</p>}
        <Lines
          title="Nodes, in the order of the workflow"
          lines={lines.filter(({ part }) => part === 'node')}
          {...rest}
        />
        <Lines
          title="The whole workflow"
          lines={lines.filter(({ part }) => part === 'workflow')}
          {...rest}
        />
        <Starts report={report} workflow={definition} open={open} />
        <Compare report={report} workflow={definition} />
      </div>
      <div className="modal-footer">
        <button type="button" className="btn btn-primary" onClick={onClose}>
          Close
        </button>
        <button type="button" className="btn" onClick={save}>
          Save as a file…
        </button>
      </div>
    </Modal>
  );
}
