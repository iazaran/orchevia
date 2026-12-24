import { useEffect, useMemo, useState } from 'react';
import { ABILITIES_SETTING, storedAbilities } from '../lib/abilities';
import { PERMISSION_DEFAULT_SETTING, readPermissionDefault } from '../lib/agents';
import { getBackend, mayEdit } from '../lib/backend';
import {
  touchLabel,
  touchLine,
  TOUCH_TITLES,
  type TouchGroup,
  type TouchLabel as Label,
  type TouchNames,
} from '../lib/touch';
import type { Workflow } from '../lib/workflow';
import { useAppStore } from '../store';
import { Icon, type IconName } from './Icon';
import { Modal } from './Modal';
import './TouchLabel.css';

type Saved = Pick<TouchNames, 'channels' | 'permissionDefault' | 'abilities'>;

/** What a workflow can touch, with the names of what is saved in this app. */
export function useTouchLabel(workflow: Workflow | null, after?: string): Label | null {
  const workflows = useAppStore((s) => s.workflows);
  const profiles = useAppStore((s) => s.profiles);
  const servers = useAppStore((s) => s.mcpServers);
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
    ]).then(([channels, level, abilities]) => {
      if (alive)
        setSaved({
          channels,
          permissionDefault: readPermissionDefault(level),
          abilities: storedAbilities(abilities),
        });
    });
    return () => {
      alive = false;
    };
  }, []);
  return useMemo(
    () =>
      workflow === null
        ? null
        : touchLabel(
            workflow,
            {
              ...saved,
              profiles,
              servers,
              lookup: (id) => workflows.find((w) => w.id === id)?.definition,
            },
            after,
          ),
    [workflow, after, saved, profiles, servers, workflows],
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
  if (groups.length === 0 && label.keys.length === 0)
    return <p className="field-hint">It touches nothing outside this run.</p>;
  return (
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
                {one.where.length > 0 && <strong>{one.where.join(', ')}</strong>}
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
