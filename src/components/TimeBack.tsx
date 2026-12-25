import { useEffect, useRef, useState } from 'react';
import { locale } from '../lib/language';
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

const positive = (all: Record<string, number>): Record<string, number> =>
  Object.fromEntries(Object.entries(all).filter(([, minutes]) => minutes > 0));

/** The tile on Home, and the dialog where the person says how long it takes. */
export function TimeBack({
  stamps,
  now,
}: {
  stamps: readonly RunStamp[];
  now: number;
}): React.JSX.Element {
  const workflows = useAppStore((s) => s.workflows);
  // Null until the answers are read: nothing may be saved over them before.
  const [known, setKnown] = useState<Record<string, number> | null>(null);
  const [unread, setUnread] = useState(false);
  const saving = useRef<Promise<void>>(Promise.resolve());
  // What the computer has, for an answer that cannot be saved.
  const kept = useRef<Record<string, number>>({});
  // The number of the last answer for each workflow.
  const last = useRef(new Map<string, number>());
  const byHand = known ?? {};
  const [open, setOpen] = useState(false);
  const [errors, setErrors] = useState<Record<string, string | null>>({});
  useEffect(() => {
    let alive = true;
    getBackend()
      .getSetting(BY_HAND_SETTING)
      .then((value) => {
        if (!alive) return;
        kept.current = value === null ? {} : readByHand(value);
        setKnown(kept.current);
      })
      // A computer with an older version does not know it.
      .catch(() => {
        if (alive) setUnread(true);
      });
    return () => {
      alive = false;
    };
  }, []);

  const { minutes, runs, worked } = timeBack(stamps, byHand, now);
  const rows = workflows
    .filter(({ id }) => worked.has(id) || byHand[id] !== undefined)
    .map(({ id, name }) => ({ id, name, count: worked.get(id) ?? 0 }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, locale()));
  const answer = (id: string, value: number): void => {
    const turn = (last.current.get(id) ?? 0) + 1;
    last.current.set(id, turn);
    setKnown((all) => positive({ ...all, [id]: value }));
    // Only the last answer for a workflow says whether that worked.
    const says = (problem: string | null): void => {
      if (last.current.get(id) === turn) setErrors((all) => ({ ...all, [id]: problem }));
    };
    says(null);
    // One after the other, and only this answer: another device can have given
    // the others in the meantime.
    saving.current = saving.current
      .then(async () => {
        const stored = await getBackend().getSetting(BY_HAND_SETTING);
        let all = positive({
          ...(stored === null ? {} : readByHand(stored)),
          [id]: value,
        });
        // Deleted workflows leave a long list. The computer knows which ones
        // there are: another device can have made one a moment ago.
        if (Object.keys(all).length > 200) {
          const there = new Set((await getBackend().listWorkflows()).map((w) => w.id));
          all = Object.fromEntries(Object.entries(all).filter(([one]) => there.has(one)));
        }
        await getBackend().setSetting(BY_HAND_SETTING, JSON.stringify(all));
        kept.current = all;
      })
      .catch((err: unknown) => {
        // A newer answer for the same workflow stays.
        if (last.current.get(id) === turn)
          setKnown((all) => positive({ ...all, [id]: kept.current[id] ?? 0 }));
        says(errorMessage(err));
      });
  };
  const error = Object.values(errors).find((one) => one !== null) ?? null;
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
            {unread && (
              <Notice inline variant="warn">
                Orchevia could not read your earlier answers, so you cannot change them
                now.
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
                        disabled={!mayEdit() || known === null}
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
