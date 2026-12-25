import { useCallback, useEffect, useMemo, useState } from 'react';
import { ABILITIES_SETTING, storedAbilities } from '../lib/abilities';
import { PERMISSION_DEFAULT_SETTING, readPermissionDefault } from '../lib/agents';
import { getBackend, mayEdit } from '../lib/backend';
import { nestedBelow } from '../lib/nested';
import {
  touchLabel,
  touchLine,
  TOUCH_TITLES,
  type TouchGroup,
  type TouchLabel as Label,
  type TouchNames,
} from '../lib/touch';
import { placesInWords } from '../lib/place-words';
import { MAY_LEAVE } from '../lib/private-mode';
import type { Workflow } from '../lib/workflow';
import { useAppStore } from '../store';
import { Icon, type IconName } from './Icon';
import { Modal } from './Modal';
import './TouchLabel.css';

type Saved = Pick<
  TouchNames,
  'channels' | 'mailboxes' | 'permissionDefault' | 'abilities'
>;

/** The names of what is saved in this app. */
export function useTouchNames(): Omit<TouchNames, 'lookup'> {
  const profiles = useAppStore((s) => s.profiles);
  const servers = useAppStore((s) => s.mcpServers);
  const privacy = useAppStore((s) => s.privacy.forAll);
  const [saved, setSaved] = useState<Saved>({});
  useEffect(() => {
    let alive = true;
    const backend = getBackend();
    // Without them the label only names less.
    void Promise.all([
      // A browser without full access may not read them.
      mayEdit() ? backend.listAlertChannels().catch(() => []) : [],
      backend.getSetting(PERMISSION_DEFAULT_SETTING).catch(() => null),
      backend.getSetting(ABILITIES_SETTING).catch(() => null),
      mayEdit() ? backend.listOutlookAccounts().catch(() => []) : [],
    ]).then(([channels, level, abilities, mailboxes]) => {
      if (alive)
        setSaved({
          channels,
          mailboxes,
          permissionDefault: readPermissionDefault(level),
          abilities: storedAbilities(abilities),
        });
    });
    return () => {
      alive = false;
    };
  }, []);
  return useMemo(
    () => ({ ...saved, profiles, servers, privacy }),
    [saved, profiles, servers, privacy],
  );
}

/** Whether an approval goes on by itself now, in any of these workflows. When
 * Orchevia cannot tell, it does: the label then says more. */
export async function approvalsThatPass(
  workflowIds: readonly string[],
): Promise<(workflowId: string, nodeId: string) => boolean> {
  const passing = new Set<string>();
  const known = new Set<string>();
  await Promise.all(
    workflowIds.map(async (id) => {
      const found = await getBackend()
        .standingApprovals(id)
        .catch(() => null);
      if (found === null) return;
      known.add(id);
      for (const { nodeId } of found) passing.add(JSON.stringify([id, nodeId]));
    }),
  );
  return (workflowId, nodeId) =>
    !known.has(workflowId) || passing.has(JSON.stringify([workflowId, nodeId]));
}

/** What a workflow can touch. */
export function useTouchLabel(workflow: Workflow | null): Label | null {
  const workflows = useAppStore((s) => s.workflows);
  const names = useTouchNames();
  const [passes, setPasses] = useState<TouchNames['passes'] | null>(null);
  const lookup = useCallback(
    (id: string) => workflows.find((w) => w.id === id)?.definition,
    [workflows],
  );
  const ids =
    workflow === null
      ? ''
      : JSON.stringify([workflow.id, ...nestedBelow(workflow, lookup).keys()]);
  useEffect(() => {
    if (ids === '') return;
    let alive = true;
    void approvalsThatPass(JSON.parse(ids) as string[]).then((found) => {
      if (alive) setPasses(() => found);
    });
    return () => {
      alive = false;
    };
  }, [ids]);
  return useMemo(
    () =>
      workflow === null || passes === null
        ? null
        : touchLabel(workflow, { ...names, lookup, ...(passes && { passes }) }),
    [workflow, names, lookup, passes],
  );
}

const ICONS: Record<TouchGroup, IconName> = {
  sends: 'transfer',
  changes: 'pen',
  reads: 'eye',
  thinks: 'agents',
};

/** The label itself: four short lists of names. */
export function TouchList({ label }: { label: Label }): React.JSX.Element {
  const groups = (Object.keys(TOUCH_TITLES) as TouchGroup[]).filter((group) =>
    label.touches.some((one) => one.group === group),
  );
  const choice = <ChosenPrivacy label={label} />;
  if (groups.length === 0 && label.keys.length === 0)
    return (
      <>
        <p className="field-hint">It touches nothing outside this run.</p>
        {choice}
      </>
    );
  return (
    <>
      <dl className="touch-label">
        {groups.map((group) => (
          <div key={group} className={`touch-group touch-${group}`}>
            <dt>
              <Icon name={ICONS[group]} size={16} />
              {TOUCH_TITLES[group]}
            </dt>
            {label.touches
              .filter((one) => one.group === group)
              .map((one) => (
                <dd key={one.what}>
                  {one.what}{' '}
                  {one.where.length > 0 && (
                    <strong dir="auto">{placesInWords(one.where)}</strong>
                  )}
                  {one.asks && <span className="touch-asks">only after your yes</span>}
                </dd>
              ))}
          </div>
        ))}
        {label.keys.length > 0 && (
          <div className="touch-group">
            <dt>
              <Icon name="key" size={16} />
              Keys it signs in with
            </dt>
            <dd>
              <strong>{label.keys.join(', ')}</strong>
            </dd>
          </div>
        )}
      </dl>
      {choice}
    </>
  );
}

/** What may leave this computer, and the steps that do not fit that. */
function ChosenPrivacy({ label }: { label: Label }): React.JSX.Element | null {
  const { privacy, refused = [] } = label;
  if (privacy === undefined) return null;
  return (
    <p className="touch-privacy">
      What may leave this computer: <strong>{MAY_LEAVE[privacy.mayLeave].name}</strong>.
      {privacy.mayLeave === 'hide' && ' Rules cannot find everything.'}
      {refused.length > 0 &&
        ` With this choice it does not start, because of: ${refused.join(', ')}.`}
    </p>
  );
}

/** One line that opens the whole label. */
export function TouchDetails({
  workflow,
  open = false,
}: {
  workflow: Workflow;
  open?: boolean;
}): React.JSX.Element | null {
  const label = useTouchLabel(workflow);
  if (label === null) return null;
  return (
    <details className="touch-details" open={open}>
      <summary>
        What it can touch <span className="field-hint">{touchLine(label)}</span>
      </summary>
      <TouchList label={label} />
    </details>
  );
}

export function TouchDialog({
  workflow,
  onClose,
}: {
  workflow: Workflow;
  onClose: () => void;
}): React.JSX.Element {
  const label = useTouchLabel(workflow);
  return (
    <Modal
      label="What it can touch"
      onClose={onClose}
      onBackdrop={onClose}
      maxWidth={560}
    >
      <h3 className="modal-title">What “{workflow.name}” can touch</h3>
      <div className="modal-body">
        {label !== null && <TouchList label={label} />}
        <p className="field-hint">
          Read from its steps, with the workflows that it runs. An AI or a program can do
          more than its step says when you gave it more rights.
        </p>
      </div>
      <div className="modal-footer">
        <button type="button" className="btn" onClick={onClose}>
          Close
        </button>
      </div>
    </Modal>
  );
}
