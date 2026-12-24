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

/** Two things that work at once, for people who start with Orchevia. */
export function LookoutCards(): React.JSX.Element {
  const open = useAppStore((s) => s.setLookout);
  return (
    <section aria-label="Useful without setup" className="lookout-cards">
      {CARDS.map(({ kind, icon, title, hint }) => (
        <button
          key={kind}
          type="button"
          className="home-card lookout-card"
          onClick={() => {
            open({ kind });
          }}
        >
          <span className="lookout-card-icon" aria-hidden="true">
            <Icon name={icon} size={20} />
          </span>
          <span>
            <strong>{title}</strong>
            <span className="field-hint">{hint}</span>
          </span>
        </button>
      ))}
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
