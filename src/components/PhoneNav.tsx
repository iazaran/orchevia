import { useState } from 'react';
import { PAGE_HELP } from '../lib/page-help';
import { useAppStore, viewAllowed, type View } from '../store';
import { Icon, type IconName } from './Icon';
import { Modal } from './Modal';
import { ModeSwitch } from './ModeSwitch';
import { isSettingsView } from './SettingsView';
import { WorkspaceShortcut } from './ConnectedWorkspace';
import './PhoneNav.css';

interface Place {
  id: View;
  label: string;
  icon: IconName;
  hint?: string;
}

const BAR: Place[] = [
  { id: 'home', label: 'Home', icon: 'home' },
  { id: 'workflows', label: 'Workflows', icon: 'workflows' },
  { id: 'runs', label: 'Runs', icon: 'runs' },
  { id: 'inbox', label: 'Inbox', icon: 'inbox' },
];

/** Who talks with customers answers them from the phone, and builds at a desk. */
const CONVERSATIONS: Place = {
  id: 'conversations',
  label: 'Conversations',
  icon: 'chat',
};
const TALKING: Place[] = BAR.map((item) =>
  item.id === 'workflows' ? CONVERSATIONS : item,
);

const MORE: Place[] = [
  {
    id: 'templates',
    label: 'Templates',
    icon: 'templates',
    hint: 'Ready-made workflows for your work',
  },
  {
    id: 'automations',
    label: 'Automations',
    icon: 'automations',
    hint: 'What starts by itself',
  },
  {
    id: 'assistants',
    label: 'Assistants',
    icon: 'briefcase',
    hint: 'They prepare the work that comes back',
  },
  {
    id: 'settings',
    label: 'Settings',
    icon: 'settings',
    hint: 'AIs, apps, look and costs',
  },
];

/** On a phone the pages are at the bottom, where the thumb is, with words. */
export function PhoneNav({
  view,
  onView,
  onSearch,
  running,
  inbox,
  talks = false,
  waiting = 0,
}: {
  view: View;
  onView: (view: View) => void;
  onSearch: () => void;
  /** How many runs are running. */
  running: number;
  /** How many things in the Inbox are new or wait for this person. */
  inbox: number;
  /** Whether customers write to this person through Orchevia. */
  talks?: boolean;
  /** How many of them wait for an answer. */
  waiting?: number;
}): React.JSX.Element {
  const [more, setMore] = useState(false);
  const setHelpOpen = useAppStore((s) => s.setHelpOpen);
  const inBar =
    view === 'records'
      ? 'inbox'
      : view === 'sent'
        ? 'runs'
        : view === 'advisor'
          ? 'home'
          : view;
  const bar = talks ? TALKING : BAR;
  const others = talks
    ? [
        {
          id: 'workflows',
          label: 'Workflows',
          icon: 'workflows',
          hint: 'What your AIs do, step by step',
        } satisfies Place,
        ...MORE,
      ]
    : MORE;
  const close = (): void => setMore(false);
  const go = (next: View): void => {
    close();
    onView(next);
  };
  const count = (id: View): [number, string] =>
    id === 'runs'
      ? [running, 'running']
      : id === 'inbox'
        ? [inbox, 'to look at']
        : id === 'conversations'
          ? [waiting, 'waiting for you']
          : [0, ''];
  return (
    <>
      <nav className="phone-nav" aria-label="Primary">
        {bar
          .filter((item) => viewAllowed(item.id))
          .map((item) => {
            const [number, what] = count(item.id);
            return (
              <button
                key={item.id}
                type="button"
                aria-label={
                  number > 0 ? `${item.label}, ${String(number)} ${what}` : item.label
                }
                aria-current={inBar === item.id ? 'page' : undefined}
                onClick={() => go(item.id)}
              >
                <span className="phone-nav-icon" aria-hidden="true">
                  <Icon name={item.icon} size={22} />
                  {number > 0 && <span className="phone-nav-count">{number}</span>}
                </span>
                <span>{item.label}</span>
              </button>
            );
          })}
        <button
          type="button"
          aria-haspopup="dialog"
          aria-expanded={more}
          aria-current={bar.some(({ id }) => id === inBar) ? undefined : 'page'}
          onClick={() => setMore(true)}
        >
          <span className="phone-nav-icon" aria-hidden="true">
            <Icon name="more" size={22} />
          </span>
          <span>More</span>
        </button>
      </nav>
      {more && (
        <Modal label="More" className="phone-sheet" onClose={close} onBackdrop={close}>
          <h2 className="modal-title">More</h2>
          <div className="modal-body">
            <ModeSwitch />
            <button
              type="button"
              className="phone-place"
              onClick={() => {
                close();
                onSearch();
              }}
            >
              <Icon name="search" size={20} />
              <span>
                <strong>Search</strong>
                <span>A page, a workflow or something to do</span>
              </span>
            </button>
            {others
              .filter((item) => viewAllowed(item.id))
              .map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className="phone-place"
                  aria-current={
                    view === item.id || (item.id === 'settings' && isSettingsView(view))
                      ? 'page'
                      : undefined
                  }
                  onClick={() => go(item.id)}
                >
                  <Icon name={item.icon} size={20} />
                  <span>
                    <strong>{item.label}</strong>
                    <span>{item.hint}</span>
                  </span>
                </button>
              ))}
            <button
              type="button"
              className="phone-place"
              onClick={() => {
                close();
                setHelpOpen(true);
              }}
            >
              <Icon name="help" size={20} />
              <span>
                <strong>Help</strong>
                <span>For {PAGE_HELP[view].title}: what it is for, and how it works</span>
              </span>
            </button>
            <div className="phone-workspace">
              <WorkspaceShortcut onOpen={close} />
            </div>
          </div>
        </Modal>
      )}
    </>
  );
}
