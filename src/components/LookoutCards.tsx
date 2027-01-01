import type { LookoutTarget, PlaceKind } from '../lib/lookout';
import { useAppStore } from '../store';
import { Icon, type IconName } from './Icon';
import './Lookout.css';

const CARDS: { kind: PlaceKind; icon: IconName; title: string; hint: string }[] = [
  {
    kind: 'folder',
    icon: 'folder',
    title: 'Show what is new in a folder',
    hint: 'Choose a folder and see its files. Orchevia only looks and changes nothing.',
  },
  {
    kind: 'feed',
    icon: 'megaphone',
    title: 'Collect new headlines',
    hint: 'Write the address of a website and see its headlines.',
  },
];

function Card({
  icon,
  title,
  hint,
  onOpen,
}: {
  icon: IconName;
  title: string;
  hint: string;
  onOpen: () => void;
}): React.JSX.Element {
  return (
    <button type="button" className="home-card lookout-card" onClick={onOpen}>
      <span className="lookout-card-icon" aria-hidden="true">
        <Icon name={icon} size={20} />
      </span>
      <span>
        <strong>{title}</strong>
        <span className="field-hint">{hint}</span>
      </span>
    </button>
  );
}

/** Things that work at once, for people who start with Orchevia. */
export function LookoutCards({ advisor }: { advisor: boolean }): React.JSX.Element {
  const open = useAppStore((s) => s.setLookout);
  const setView = useAppStore((s) => s.setView);
  return (
    <section aria-labelledby="home-begin-title">
      <h2 id="home-begin-title" className="section-title">
        Useful without setup
      </h2>
      <div className="lookout-cards">
        {advisor && (
          <Card
            icon="search"
            title="What could Orchevia do for you?"
            hint="Show it a folder or a table, or describe how you work. It tells you what repeats."
            onOpen={() => setView('advisor')}
          />
        )}
        {CARDS.map(({ kind, icon, title, hint }) => (
          <Card
            key={kind}
            icon={icon}
            title={title}
            hint={hint}
            onOpen={() => open({ kind })}
          />
        ))}
      </div>
    </section>
  );
}

/** The same two as plain buttons, where other things come first. */
export function LookoutOffer({
  text,
  disabled = false,
  onOpen,
  children,
}: {
  text: string;
  disabled?: boolean;
  onOpen: (target: LookoutTarget) => void;
  /** Other things that need no AI. */
  children?: React.ReactNode;
}): React.JSX.Element {
  return (
    <section aria-label="New files and headlines" className="lookout-offer">
      <span className="field-hint">{text}</span>
      {CARDS.map(({ kind, title }) => (
        <button
          key={kind}
          type="button"
          className="btn"
          disabled={disabled}
          onClick={() => {
            onOpen({ kind });
          }}
        >
          {title}
        </button>
      ))}
      {children}
    </section>
  );
}
