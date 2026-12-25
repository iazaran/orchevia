import { useEffect, useMemo, useRef } from 'react';
import { stepPlaces } from '../lib/add-step';
import { t } from '../lib/language';
import { KIND_ICONS } from '../lib/node-icons';
import {
  copyInPlan,
  deletedWith,
  deleteFromPlan,
  goesBackNoMore,
  moveInPlan,
  moveProblem,
  placeInGap,
  planOf,
  type MoveProblem,
  type PlanGap,
  type PlanLine,
  type PlanWay,
  type PlanWhen,
} from '../lib/plan';
import { statusWords } from '../lib/run-status';
import { stepDetail } from '../lib/step-detail';
import {
  removeFromWorkflow,
  stepMeta,
  type ValidationIssue,
  type Workflow,
  type WorkflowNode,
} from '../lib/workflow';
import { useAppStore } from '../store';
import { confirmDialog } from './ConfirmDialog';
import { Icon } from './Icon';
import { MenuButton, type MenuItem } from './Menu';
import type { StepPickerStart } from './StepPicker';
import './PlanView.css';

const WHEN: Record<PlanWhen, string> = {
  yes: 'If yes',
  no: 'If no',
  failed: 'If it does not work',
  also: 'At the same time',
};

const STAYS: Record<MoveProblem, [up: string, down: string]> = {
  edge: ['It is the first one here', 'It is the last one here'],
  way: [
    'The way parts here. Use the map to move it.',
    'The way parts here. Use the map to move it.',
  ],
  uses: ['It needs the result of the step before', 'The next step needs its result'],
};

const nameOf = (node: WorkflowNode): string => node.label?.trim() || stepMeta(node).label;

/** The lines come together again after these ways. */
const allGoOn = (ways: readonly PlanWay[]): boolean =>
  ways.every(
    (way) => !way.ends && !['goTo', 'end'].includes(way.lines.at(-1)?.kind ?? ''),
  );

/**
 * The workflow as a plan from top to bottom, for reading and for changing it
 * without a map: a plus between two steps, and a menu on each step.
 */
export function PlanView({
  workflow,
  readOnly,
  statuses,
  issues,
  selectedId,
  onSelect,
  onAdd,
  onChange,
  onMap,
}: {
  workflow: Workflow;
  readOnly: boolean;
  /** How far each step is in the run that is shown. */
  statuses: Readonly<Record<string, string>>;
  issues: readonly ValidationIssue[];
  selectedId: string | null;
  /** Without a step it is the workflow: its name, its folder, what it asks. */
  onSelect: (id: string | null) => void;
  onAdd: (at: StepPickerStart) => void;
  /** A changed workflow, and the step to select then. */
  onChange: (workflow: Workflow, select: string | null) => void;
  onMap: (id: string) => void;
}): React.JSX.Element {
  const workflows = useAppStore((s) => s.workflows);
  const schedules = useAppStore((s) => s.schedules);
  const watchers = useAppStore((s) => s.watchers);
  const plan = useMemo(() => planOf(workflow), [workflow]);
  const places = useMemo(() => stepPlaces(workflow), [workflow]);
  const nodes = useMemo(
    () => new Map(workflow.nodes.map((node) => [node.id, node])),
    [workflow],
  );
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (selectedId === null) return;
    const line = list.current?.querySelector<HTMLElement>('[aria-current="true"]');
    if (typeof line?.scrollIntoView === 'function')
      line.scrollIntoView({ block: 'nearest' });
  }, [selectedId]);

  const plus = (gap: PlanGap | null, words?: string): React.JSX.Element | null => {
    if (readOnly || gap === null) return null;
    const place = placeInGap(workflow, gap, places);
    if (place === null) return null;
    return (
      <button
        type="button"
        className={words === undefined ? 'plan-plus' : 'plan-plus has-words'}
        aria-label={`Add a step. ${place.text}`}
        title="Add a step here"
        onClick={() => onAdd({ gap })}
      >
        <Icon name="plus" size={14} />
        {words}
      </button>
    );
  };

  const remove = async (node: WorkflowNode): Promise<void> => {
    const gone = deletedWith(workflow, node.id);
    const others = [...gone].flatMap((id) => {
      const other = nodes.get(id);
      return id === node.id || other === undefined ? [] : [nameOf(other)];
    });
    const back = nodes.get(goesBackNoMore(workflow, node.id) ?? '');
    const why: string[] = [];
    if (back !== undefined)
      why.push(
        t(
          'It sends the run back to “{0}”. Without it, the run does not go back any more.',
          [nameOf(back)],
        ),
      );
    if (others.length > 0)
      why.push(
        others.length === 1
          ? t('The step under it goes too, because nothing else leads to it.', [])
          : t('The {0} steps under it go too, because nothing else leads to them.', [
              String(others.length),
            ]),
      );
    if (
      why.length > 0 &&
      !(await confirmDialog({
        title: `Delete “${nameOf(node)}”?`,
        message: why.join(' '),
        names: others,
        confirmLabel: 'Delete',
        danger: true,
      }))
    )
      return;
    onChange(
      deleteFromPlan(workflow, node.id, removeFromWorkflow),
      selectedId !== null && gone.has(selectedId) ? null : selectedId,
    );
  };

  // Delete does what the menu of the step does. The step that has the focus
  // goes, else the chosen one; a click does not give the focus everywhere.
  const onKey = useRef<(event: KeyboardEvent) => void>(() => undefined);
  useEffect(() => {
    onKey.current = (event) => {
      if (
        readOnly ||
        event.defaultPrevented ||
        !['Delete', 'Backspace'].includes(event.key) ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        document.querySelector('[aria-modal="true"], [role="menu"]') !== null
      )
        return;
      const at = event.target instanceof Element ? event.target : document.body;
      const card = list.current?.contains(at) ? at.closest('.plan-card') : null;
      const id = at === document.body ? selectedId : card?.getAttribute('data-step');
      const node = nodes.get(id ?? '');
      if (node === undefined || node.type === 'start' || node.type === 'end') return;
      event.preventDefault();
      void remove(node);
    };
  });
  useEffect(() => {
    const listen = (event: KeyboardEvent): void => onKey.current(event);
    document.addEventListener('keydown', listen);
    return () => document.removeEventListener('keydown', listen);
  }, []);

  const menu = (node: WorkflowNode, loose: boolean): MenuItem[] => {
    const move = (by: -1 | 1): MenuItem => {
      const problem = moveProblem(workflow, node.id, by);
      return {
        id: by === -1 ? 'up' : 'down',
        label: by === -1 ? 'Move up' : 'Move down',
        disabled: problem !== null,
        ...(problem !== null && { title: STAYS[problem][by === -1 ? 0 : 1] }),
        onSelect: () => onChange(moveInPlan(workflow, node.id, by), node.id),
      };
    };
    const failure = `${node.id}:failure`;
    const canFail =
      places.some(({ id, moves }) => id === failure && moves.length === 0) && !loose;
    const copied = copyInPlan(workflow, node.id);
    return [
      ...(loose ? [] : [move(-1), move(1)]),
      ...(copied === null
        ? []
        : [
            {
              id: 'copy',
              label: 'Make a copy',
              icon: 'transfer' as const,
              onSelect: () => onChange(copied.workflow, copied.id),
            },
          ]),
      ...(canFail
        ? [
            {
              id: 'failure',
              label: 'Add what to do if it fails',
              icon: 'alert' as const,
              onSelect: () => onAdd({ gap: { edges: [], place: failure } }),
            },
          ]
        : []),
      {
        id: 'map',
        label: 'Show on the map',
        icon: 'target',
        onSelect: () => onMap(node.id),
      },
      {
        id: 'delete',
        label: 'Delete',
        icon: 'trash',
        danger: true,
        onSelect: () => void remove(node),
      },
    ];
  };

  const card = (node: WorkflowNode, number: number | null): React.JSX.Element => {
    const meta = stepMeta(node);
    const detail = stepDetail(workflow, node, workflows);
    const status = statuses[node.id];
    const wrong = issues.find((issue) => issue.nodeId === node.id);
    return (
      <div
        className="plan-card"
        data-status={status}
        data-step={node.id}
        style={{ ['--node-accent' as string]: meta.accent }}
      >
        <button
          type="button"
          className="plan-step"
          aria-current={selectedId === node.id ? 'true' : undefined}
          onClick={() => onSelect(node.id)}
        >
          <span className="plan-number">{number ?? '–'}</span>
          <span className="plan-text">
            <span className="plan-kind">
              <span className="node-kind-icon" aria-hidden="true">
                {KIND_ICONS[node.type]}
              </span>
              {meta.label}
              {status !== undefined && (
                <span className={`node-status status-${status}`}>
                  {statusWords(status)}
                </span>
              )}
            </span>
            <strong>{nameOf(node)}</strong>
            {detail !== '' && <span className="plan-detail">{detail}</span>}
            {wrong !== undefined && (
              <span className={`plan-issue is-${wrong.severity}`}>
                <Icon name="alert" size={13} />
                {wrong.message}
              </span>
            )}
          </span>
        </button>
        {!readOnly && (
          <MenuButton
            label={`Change “${nameOf(node)}”`}
            className="btn btn-ghost plan-more"
            items={menu(node, number === null)}
          />
        )}
      </div>
    );
  };

  const way = (one: PlanWay, index: number): React.JSX.Element => (
    <li key={`${one.when}-${String(index)}`} className={`plan-way is-${one.when}`}>
      <span className="plan-when">{WHEN[one.when]}</span>
      {one.lines.length > 0 ? (
        <>
          {lines(one.lines)}
          {plus(one.gap)}
        </>
      ) : (
        <p className="plan-nothing">
          {one.ends ? 'It is done.' : 'It goes on below.'}
          {plus(one.gap, 'Add a step')}
        </p>
      )}
    </li>
  );

  const goes = (line: PlanLine & { kind: 'goTo' }): React.JSX.Element => {
    const node = nodes.get(line.id);
    const number = plan.numbers.get(line.id);
    const where =
      node === undefined
        ? ''
        : node.id === plan.start
          ? 'the start'
          : `${number === undefined ? '' : `${String(number)}. `}${nameOf(node)}`;
    return (
      <button type="button" className="plan-goto" onClick={() => onSelect(line.id)}>
        <Icon name={line.back ? 'undo' : 'arrowRight'} size={15} />
        <span>
          {line.back ? 'Back to' : 'Goes on with'} <strong>{where}</strong>
        </span>
      </button>
    );
  };

  /** What leads from the line before to this one. */
  const joint = (before: PlanLine | undefined): React.JSX.Element | null => {
    if (before?.kind !== 'step') return null;
    if (before.on !== undefined)
      return <p className="plan-on">{WHEN[before.on]}, it goes on here</p>;
    const ways = before.ways.filter(({ when }) => when !== 'failed');
    if (ways.length < 2) return null;
    return (
      <p className="plan-on">
        {!allGoOn(ways)
          ? 'After that'
          : ways.some(({ when }) => when === 'also')
            ? 'When all of these are done'
            : 'Then, either way'}
      </p>
    );
  };

  function lines(all: readonly PlanLine[]): React.JSX.Element {
    return (
      <ol className="plan-lines">
        {all.map((line, index) => {
          const node = nodes.get(line.id);
          return (
            <li key={`${line.kind}-${line.id}`} className={`plan-line is-${line.kind}`}>
              {joint(all[index - 1])}
              {plus(line.gap)}
              {line.kind === 'goTo' ? (
                goes(line)
              ) : line.kind === 'end' ? (
                <p className="plan-done">
                  <Icon name="checkCircle" size={16} /> Done
                </p>
              ) : (
                node !== undefined && line.id !== plan.start && card(node, line.number)
              )}
              {line.kind === 'step' && line.ways.length > 0 && (
                <ul className="plan-ways" role="list">
                  {line.ways.map(way)}
                </ul>
              )}
            </li>
          );
        })}
      </ol>
    );
  }

  const start = plan.start === null ? undefined : nodes.get(plan.start);
  const inputs = (workflow.inputs ?? []).map(
    (input) => input.label?.trim() || input.name,
  );
  const alone = [...schedules, ...watchers].filter(
    (one) => one.workflowId === workflow.id && one.enabled,
  );
  const isEmpty = plan.numbers.size === 0 && plan.loose.length === 0;
  return (
    <div className="plan-view" ref={list} role="group" aria-label="Workflow steps">
      <div className="plan-page" data-help="workflow-steps">
        {start !== undefined && (
          <button
            type="button"
            className="plan-step plan-start"
            aria-current={selectedId === start.id ? 'true' : undefined}
            onClick={() => onSelect(readOnly ? start.id : null)}
          >
            <span className="plan-number">
              <Icon name="play" size={14} />
            </span>
            <span className="plan-text">
              <strong>
                {alone.length === 0
                  ? 'Starts when you press Run'
                  : `Starts by itself: ${alone.map(({ name }) => name).join(', ')}`}
              </strong>
              {inputs.length > 0 && (
                <span className="plan-detail">It asks for: {inputs.join(', ')}</span>
              )}
            </span>
          </button>
        )}
        {issues.some(({ nodeId }) => nodeId === undefined) && (
          <ul className="plan-whole" role="list">
            {issues
              .filter(({ nodeId }) => nodeId === undefined)
              .map((issue, index) => (
                <li
                  key={`${issue.code}-${String(index)}`}
                  className={`plan-issue is-${issue.severity}`}
                >
                  <Icon name="alert" size={13} />
                  {issue.message}
                </li>
              ))}
          </ul>
        )}
        {isEmpty ? (
          <div className="plan-empty">
            <p>Nothing happens yet.</p>
            {!readOnly && (
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => onAdd({ nodeId: plan.start })}
              >
                <Icon name="plus" size={16} /> Add the first step
              </button>
            )}
          </div>
        ) : (
          lines(plan.lines)
        )}
        {plan.loose.length > 0 && (
          <section className="plan-loose" aria-label="Steps that are not connected">
            <h3>Steps that are not connected</h3>
            <p className="field-hint">
              Nothing leads to them, so they do not run. Connect them on the map.
            </p>
            {plan.loose.map((id) => {
              const node = nodes.get(id);
              return node === undefined ? null : <div key={id}>{card(node, null)}</div>;
            })}
          </section>
        )}
      </div>
    </div>
  );
}
