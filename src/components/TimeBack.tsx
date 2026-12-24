import { useEffect, useState } from 'react';
import { getBackend, mayEdit } from '../lib/backend';
import { formatSpan, type RunStamp } from '../lib/dashboard';
import { errorMessage } from '../lib/errors';
import {
  BY_HAND_CHOICES,
  BY_HAND_SETTING,
  minutesText,
  readByHand,
  timeBack,
} from '../lib/time-back';
import { useAppStore } from '../store';
import { Icon } from './Icon';
import { Modal } from './Modal';
import { Notice } from './Notice';

/** The tile on Home, and the dialog where the person says how long it takes. */
export function TimeBack({
  stamps,
  now,
}: {
  stamps: readonly RunStamp[];
  now: number;
}): React.JSX.Element {
  const workflows = useAppStore((s) => s.workflows);
  const [byHand, setByHand] = useState<Record<string, number>>({});
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    getBackend()
      .getSetting(BY_HAND_SETTING)
      .then((value) => {
        if (alive && value !== null) setByHand(readByHand(value));
      })
      // A computer with an older version does not know it.
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);

  const { minutes, runs, worked } = timeBack(stamps, byHand, now);
  const rows = workflows
    .filter(({ id }) => worked.has(id) || byHand[id] !== undefined)
    .map(({ id, name }) => ({ id, name, count: worked.get(id) ?? 0 }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  const answer = (id: string, value: number): void => {
    // Deleted workflows leave the list here.
    const next = Object.fromEntries(
      Object.entries({ ...byHand, [id]: value }).filter(
        ([one, time]) => time > 0 && workflows.some((w) => w.id === one),
      ),
    );
    const before = byHand;
    setByHand(next);
    setError(null);
    getBackend()
      .setSetting(BY_HAND_SETTING, JSON.stringify(next))
      .catch((err: unknown) => {
        setByHand(before);
        setError(errorMessage(err));
      });
  };
  const close = (): void => setOpen(false);
  return (
    <>
      <button type="button" className="home-stat" onClick={() => setOpen(true)}>
        <span className="home-stat-label">Time given back</span>
        <span className="home-stat-row">
          <span className="home-stat-value">
            {minutes === 0 ? '—' : formatSpan(minutes * 60_000)}
          </span>
          <span className="home-stat-icon" aria-hidden="true">
            <Icon name="clock" size={20} />
          </span>
        </span>
        <span className="home-stat-hint">
          {minutes > 0
            ? `${String(runs)} ${runs === 1 ? 'run' : 'runs'} in 30 days`
            : 'Say how long your work takes by hand'}
        </span>
      </button>
      {open && (
        <Modal label="Time given back" onClose={close} onBackdrop={close} maxWidth={560}>
          <h3 className="modal-title">Time given back</h3>
          <div className="modal-body time-back">
            <p>
              How long would you need by hand for what one run does? Orchevia counts it
              for every run that worked in the last 30 days.
            </p>
            {error !== null && (
              <Notice inline variant="error">
                {error}
              </Notice>
            )}
            {rows.length === 0 ? (
              <p className="field-hint">
                No workflow has worked for you in the last 30 days yet. Come back after
                your first run.
              </p>
            ) : (
              <ul>
                {rows.map(({ id, name, count }) => {
                  const mine = byHand[id];
                  const choices =
                    mine === undefined || BY_HAND_CHOICES.some((one) => one === mine)
                      ? BY_HAND_CHOICES
                      : [...BY_HAND_CHOICES, mine].sort((a, b) => a - b);
                  return (
                    <li key={id}>
                      <span>
                        <strong>{name}</strong>
                        <span className="field-hint">
                          {count === 1 ? '1 run' : `${String(count)} runs`}
                          {mine !== undefined &&
                            count > 0 &&
                            ` · ${minutesText(mine * count)} given back`}
                        </span>
                      </span>
                      <select
                        className="input"
                        aria-label={`By hand: ${name}`}
                        value={String(mine ?? 0)}
                        disabled={!mayEdit()}
                        onChange={(event) => answer(id, Number(event.target.value))}
                      >
                        <option value="0">Do not count</option>
                        {choices.map((one) => (
                          <option key={one} value={String(one)}>
                            {minutesText(one)}
                          </option>
                        ))}
                      </select>
                    </li>
                  );
                })}
              </ul>
            )}
            <p className="time-back-total" role="status">
              {minutes === 0
                ? 'Nothing counted yet.'
                : `${minutesText(minutes)} given back in 30 days.`}
            </p>
          </div>
          <div className="modal-footer">
            <button type="button" className="btn btn-primary" onClick={close}>
              Done
            </button>
          </div>
        </Modal>
      )}
    </>
  );
}
