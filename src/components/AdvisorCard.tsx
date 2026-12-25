import { useState } from 'react';
import { readLocal, writeLocal } from '../lib/storage';
import { useAppStore } from '../store';
import './Advisor.css';
import { CloseButton } from './CloseButton';
import { Icon } from './Icon';
import { mayFindRepeats } from './RepeatedWork';

const DISMISSED = 'orchevia.advisor.card.v1';
/** The programs that keep on this computer what a person asked. */
const KEEPS_QUESTIONS = ['claude', 'codex', 'gemini'];

export function useAdvisorCard(): { offered: boolean; dismiss: () => void } {
  const [offered, setOffered] = useState(() => readLocal(DISMISSED) !== 'dismissed');
  return {
    offered,
    dismiss: () => {
      writeLocal(DISMISSED, 'dismissed');
      setOffered(false);
    },
  };
}

/** The way to the advisor on Home. */
export function AdvisorCard({ onDismiss }: { onDismiss: () => void }): React.JSX.Element {
  const setView = useAppStore((s) => s.setView);
  const setRepeatsOpen = useAppStore((s) => s.setRepeatsOpen);
  const asksAnAi = useAppStore((s) =>
    s.tools.some((tool) => tool.installed && KEEPS_QUESTIONS.includes(tool.id)),
  );
  return (
    <section
      className="home-card advisor-card has-dismiss"
      aria-labelledby="advisor-card-title"
    >
      <CloseButton
        variant="card"
        label="Dismiss What could Orchevia do for you"
        onClose={onDismiss}
      />
      <div className="home-for-you-offer">
        <span className="home-for-you-icon" aria-hidden="true">
          <Icon name="search" />
        </span>
        <div>
          <h2 id="advisor-card-title" className="section-title">
            What could Orchevia do for you?
          </h2>
          <p className="field-hint">
            Show it a folder, a mailbox or a table once, or describe how you work. It
            tells you what repeats, what could be prepared for you and what is better left
            as it is.
          </p>
        </div>
        <div className="advisor-buttons">
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => setView('advisor')}
          >
            Find out
          </button>
          {asksAnAi && mayFindRepeats() && (
            <button
              type="button"
              className="btn"
              title="Compares what you asked Claude Code, Codex or Gemini CLI on this computer. No AI reads it."
              onClick={() => setRepeatsOpen(true)}
            >
              What do I ask my AI again and again?
            </button>
          )}
        </div>
      </div>
    </section>
  );
}
