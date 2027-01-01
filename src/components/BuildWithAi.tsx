import { useEffect, useId, useState } from 'react';
import { getBackend, mayEdit } from '../lib/backend';
import { startText, USUAL_STARTS, usualStart, type BuildStart } from '../lib/build-start';
import { offersMessages } from '../lib/business-apps';
import { buildIdeas, toggleSentence, WORD_GROUPS } from '../lib/build-words';
import { shown } from '../lib/language';
import {
  PERSONAL_SETTING,
  parsePersonalProfile,
  type PersonalProfile,
} from '../lib/personal';
import { scheduleOf } from '../lib/repeated-work';
import { useAppStore } from '../store';
import './BuildWithAi.css';
import { confirmDialog } from './ConfirmDialog';
import { Fold } from './Fold';
import { Icon } from './Icon';
import { Notice } from './Notice';

/** Opens the window in which an AI builds a workflow from a description. */
export function openBuilder(goal = ''): void {
  const { setPendingIntent, setView } = useAppStore.getState();
  setPendingIntent({ kind: 'generate', goal });
  setView('workflows');
}

/** Leads to it from a page with ready workflows. */
export function BuildOffer({ goal = '' }: { goal?: string }): React.JSX.Element | null {
  if (!mayEdit()) return null;
  return (
    <section className="build-offer" aria-label="Build with AI">
      <div>
        <strong>Nothing fits your work?</strong>
        <p>
          Describe it in your own words. Your AI builds the workflow, and you check every
          step before it runs.
        </p>
      </div>
      <button type="button" className="btn btn-build" onClick={() => openBuilder(goal)}>
        <Icon name="sparkle" size={15} /> Build with AI
      </button>
    </section>
  );
}

/** Ideas and ready sentences for people who do not know what to write. */
export function BuildHelp({
  goal,
  disabled,
  onGoal,
}: {
  goal: string;
  disabled: boolean;
  onGoal: (goal: string) => void;
}): React.JSX.Element {
  const [open] = useState(goal.trim() === '');
  const [profile, setProfile] = useState<PersonalProfile | null>(null);
  useEffect(() => {
    let alive = true;
    void getBackend()
      .getSetting(PERSONAL_SETTING)
      .then((raw) => {
        if (alive) setProfile(parsePersonalProfile(raw));
      })
      // The general ideas stay.
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);
  const ideas = buildIdeas(profile);
  const take = (idea: string): void => {
    const own = goal.trim();
    if (own === '' || ideas.some((one) => shown(one) === own)) {
      onGoal(idea);
      return;
    }
    void confirmDialog({
      title: 'Replace your text with this idea?',
      message: 'What you wrote goes away.',
      confirmLabel: 'Replace it',
      cancelLabel: 'Keep it',
    }).then((yes) => {
      if (yes) onGoal(idea);
    });
  };
  return (
    <Fold className="gen-context build-help" open={open}>
      <summary>Help me describe it</summary>
      <div className="build-help-part" role="group" aria-label="Ideas for your work">
        <p className="field-hint">Start with an idea and change the words:</p>
        <div className="build-ideas">
          {ideas.map((idea) => (
            <button
              key={idea}
              type="button"
              className="build-idea"
              disabled={disabled}
              onClick={() => take(shown(idea))}
            >
              {shown(idea)}
            </button>
          ))}
        </div>
      </div>
      {WORD_GROUPS.map(({ title, words }) => (
        <div
          key={title}
          className="build-help-part"
          role="group"
          aria-label={shown(title)}
        >
          <p className="field-hint">{shown(title)}</p>
          <div className="chip-toggles">
            {words.map(([label, sentence]) => (
              <button
                key={label}
                type="button"
                className="chip-toggle"
                aria-pressed={goal.includes(shown(sentence))}
                title={shown(sentence)}
                disabled={disabled}
                onClick={() => onGoal(toggleSentence(goal, shown(sentence)))}
              >
                {shown(label)}
              </button>
            ))}
          </div>
        </div>
      ))}
    </Fold>
  );
}

const STARTS = {
  mail: 'newMail',
  message: 'newMessage',
  files: 'folderChanged',
} as const;

/** When the new workflow starts. It follows the words until the person chooses. */
export function StartField({
  start,
  disabled,
  onStart,
}: {
  start: BuildStart;
  disabled: boolean;
  onStart: (start: BuildStart) => void;
}): React.JSX.Element {
  const id = useId();
  const usual = usualStart(start);
  // Another day or time from the words stays in the list while it is chosen.
  const [other, setOther] = useState<BuildStart | null>(null);
  if (usual === undefined && JSON.stringify(start) !== JSON.stringify(other))
    setOther(start);
  const name = (one: BuildStart): string => {
    const text = shown(startText(one));
    return text.charAt(0).toLocaleUpperCase() + text.slice(1);
  };
  return (
    <div className="field build-start">
      <label className="field-label" htmlFor={id}>
        When does it start?
      </label>
      <select
        id={id}
        className="input"
        value={usual ?? 'other'}
        disabled={disabled}
        onChange={(event) => {
          const chosen =
            event.target.value === 'other' ? other : USUAL_STARTS[event.target.value];
          if (chosen) onStart(chosen);
        }}
      >
        {Object.entries(USUAL_STARTS)
          // The computer of a paired browser can be too old for messages.
          .filter(([key]) => key !== 'message' || offersMessages() || usual === key)
          .map(([key, one]) => (
            <option key={key} value={key}>
              {name(one)}
            </option>
          ))}
        {other !== null && <option value="other">{name(other)}</option>}
      </select>
      {start.kind !== 'hand' && (
        <span className="field-hint">
          Orchevia prepares this after the draft. You check it and switch it on: nothing
          starts by itself before that.
        </span>
      )}
    </div>
  );
}

/** After the draft: what it should start with, until that is set up. */
export function StartOffer({
  workflow,
}: {
  workflow: { id: string; name: string };
}): React.JSX.Element | null {
  const wish = useAppStore((s) => s.startWishes[workflow.id]);
  const starts = useAppStore(
    (s) =>
      s.schedules.some((one) => one.workflowId === workflow.id) ||
      s.watchers.some((one) => one.workflowId === workflow.id),
  );
  if (wish === undefined || wish.kind === 'hand' || starts || !mayEdit()) return null;
  const setUp = (): void => {
    const { setPendingAutomation, setView } = useAppStore.getState();
    setPendingAutomation(
      wish.kind === 'times'
        ? { kind: 'schedule', schedule: scheduleOf(workflow, wish.rhythm) }
        : {
            kind: 'watcher',
            workflowId: workflow.id,
            preset: { kind: STARTS[wish.kind] },
          },
    );
    setView('automations');
  };
  return (
    <div style={{ padding: '12px 20px 0' }}>
      <Notice
        inline
        dismissLabel="Start it by hand only"
        onDismiss={() => useAppStore.getState().setStartWish(workflow.id, null)}
      >
        <div className="start-offer">
          <span>
            {wish.kind === 'mail'
              ? 'It should start when a mail arrives.'
              : wish.kind === 'message'
                ? 'It should start when a message arrives.'
                : wish.kind === 'files'
                  ? 'It should start when a file arrives.'
                  : `It should start ${startText(wish)}.`}{' '}
            Try it once with Run. Then let it start by itself.
          </span>
          <button type="button" className="btn btn-build" onClick={setUp}>
            Set up the start
          </button>
        </div>
      </Notice>
    </div>
  );
}
