import { useEffect, useState } from 'react';
import { ASSISTANTS } from '../lib/assistants';
import { getBackend } from '../lib/backend';
import { readLocal, writeLocal } from '../lib/storage';
import { useAppStore } from '../store';
import { CloseButton } from './CloseButton';
import { Icon } from './Icon';
import './Assistants.css';

const DISMISSED = 'orchevia.assistants-offer-dismissed';
/** Somebody who does a bit of everything. */
const OWN_BUSINESS = ['founder', 'localBusiness'];

/**
 * On Home, for people whose work has an assistant, until somebody set one up
 * or closed it. `work` is what the person said about their work.
 */
export function AssistantsOffer({
  work,
}: {
  work: readonly string[];
}): React.JSX.Element | null {
  const setView = useAppStore((s) => s.setView);
  const setOpen = useAppStore((s) => s.setAssistantOpen);
  const [none, setNone] = useState(false);
  const [dismissed, setDismissed] = useState(() => readLocal(DISMISSED) === '1');
  const fitting = ASSISTANTS.filter((kind) => kind.work.some((id) => work.includes(id)));
  const offered = fitting.length > 0 || OWN_BUSINESS.some((id) => work.includes(id));
  const ask = offered && !dismissed;
  useEffect(() => {
    if (!ask) return;
    let current = true;
    getBackend()
      .listAssistants()
      .then(({ list }) => {
        if (current) setNone(list.length === 0);
      })
      // An older computer has none to offer.
      .catch(() => undefined);
    return () => {
      current = false;
    };
  }, [ask]);
  if (!none || !ask) return null;
  const [first] = fitting;
  const go = (id: string | null): void => {
    setOpen(id);
    setView('assistants');
  };
  return (
    <section
      className="home-card home-for-you is-offer has-dismiss assistants-offer"
      aria-labelledby="home-assistants-title"
    >
      <CloseButton
        variant="card"
        label="Dismiss the assistants"
        onClose={() => {
          writeLocal(DISMISSED, '1');
          setDismissed(true);
        }}
      />
      <div className="home-for-you-offer">
        <span className="home-for-you-icon" aria-hidden="true">
          <Icon name={first?.icon ?? 'briefcase'} />
        </span>
        <div>
          <h2 id="home-assistants-title" className="section-title">
            {first === undefined
              ? 'Do you run a small business?'
              : 'There is an assistant for your work'}
          </h2>
          {first === undefined ? (
            <p className="field-hint">
              Choose an assistant for the front desk, bookkeeping, sales and more. It
              prepares the work that comes back, and you decide.
            </p>
          ) : (
            <p className="field-hint">
              It has {String(first.jobs.length)} ready-made jobs, such as “
              {first.jobs[0]?.name}”. It prepares the work that comes back, and you
              decide.
            </p>
          )}
        </div>
        {first === undefined ? (
          <button type="button" className="btn" onClick={() => go(null)}>
            Look at the assistants
          </button>
        ) : (
          <button type="button" className="btn" onClick={() => go(first.id)}>
            Look at it
          </button>
        )}
      </div>
    </section>
  );
}
