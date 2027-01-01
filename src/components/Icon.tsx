/**
 * Line icons drawn for Orchevia on a 24 × 24 grid. They inherit the text
 * colour and are hidden from screen readers: the control around them names
 * the action.
 */
export type IconName =
  | 'workflows'
  | 'agents'
  | 'templates'
  | 'automations'
  | 'playbooks'
  | 'memory'
  | 'runs'
  | 'environment'
  | 'usage'
  | 'inbox'
  | 'chat'
  | 'plus'
  | 'sparkle'
  | 'play'
  | 'flask'
  | 'code'
  | 'transfer'
  | 'bookmark'
  | 'gauge'
  | 'trash'
  | 'plug'
  | 'key'
  | 'check'
  | 'search'
  | 'home'
  | 'file'
  | 'image'
  | 'video'
  | 'audio'
  | 'folder'
  | 'command'
  | 'clock'
  | 'undo'
  | 'redo'
  | 'history'
  | 'eye'
  | 'pulse'
  | 'arrowRight'
  | 'alert'
  | 'checkCircle'
  | 'settings'
  | 'more'
  | 'users'
  | 'briefcase'
  | 'compass'
  | 'megaphone'
  | 'pen'
  | 'book'
  | 'chart'
  | 'palette'
  | 'target'
  | 'headset'
  | 'plane'
  | 'dumbbell'
  | 'store'
  | 'receipt'
  | 'bed'
  | 'help'
  | 'factory'
  | 'terminal'
  | 'shield'
  | 'wand';

const PATHS: Record<IconName, React.JSX.Element> = {
  workflows: (
    <>
      <rect x="3" y="3" width="7" height="6" rx="1.6" />
      <rect x="14" y="15" width="7" height="6" rx="1.6" />
      <path d="M6.5 9v3.5a2 2 0 0 0 2 2H14" />
      <path d="M17.5 15v-3" />
      <circle cx="17.5" cy="8" r="2.2" />
    </>
  ),
  chat: (
    <>
      <path d="M20.5 11.5a7.5 7.5 0 0 1-7.5 7.5c-1.2 0-2.3-.3-3.3-.8L4.5 19.5l1.3-4.4A7.5 7.5 0 1 1 20.5 11.5z" />
      <path d="M9.5 10h7M9.5 13.2h4.5" />
    </>
  ),
  agents: (
    <>
      <path d="M11 3.5l1.7 4.6 4.6 1.7-4.6 1.7L11 16.1l-1.7-4.6-4.6-1.7 4.6-1.7z" />
      <path d="M18.5 14.5l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8z" />
    </>
  ),
  templates: (
    <>
      <rect x="3.5" y="3.5" width="7" height="7" rx="1.6" />
      <rect x="13.5" y="3.5" width="7" height="7" rx="1.6" />
      <rect x="3.5" y="13.5" width="7" height="7" rx="1.6" />
      <path d="M17 14v6M14 17h6" />
    </>
  ),
  automations: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 7.5V12l3 2" />
    </>
  ),
  playbooks: (
    <>
      <path d="M5 5.5A2.5 2.5 0 0 1 7.5 3H19v14H7.5A2.5 2.5 0 0 0 5 19.5z" />
      <path d="M5 19.5A2.5 2.5 0 0 0 7.5 22H19v-5" />
      <path d="M9 7.5h6M9 11h4" />
    </>
  ),
  memory: (
    <>
      <path d="M6 6.5h10.5a2 2 0 0 1 2 2V20H8a2 2 0 0 1-2-2z" />
      <path d="M9 3.5h9.5a2 2 0 0 1 2 2V17" />
      <path d="M9.5 11h5.5M9.5 14.5h3.5" />
    </>
  ),
  runs: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M10.2 8.6v6.8l5.6-3.4z" />
    </>
  ),
  environment: (
    <>
      <rect x="3.5" y="4" width="17" height="6.5" rx="1.8" />
      <rect x="3.5" y="13.5" width="17" height="6.5" rx="1.8" />
      <path d="M7.5 7.25h.01M7.5 16.75h.01M11 7.25h5M11 16.75h5" />
    </>
  ),
  usage: (
    <>
      <path d="M4 20h16" />
      <path d="M7 16.5v-4M12 16.5V7M17 16.5v-7" />
    </>
  ),
  inbox: (
    <>
      <path d="M6 16.5V11a6 6 0 1 1 12 0v5.5l1.5 1.5h-15z" />
      <path d="M10 20.5a2 2 0 0 0 4 0" />
    </>
  ),
  plus: <path d="M12 5v14M5 12h14" />,
  sparkle: (
    <>
      <path d="M12 3.5l1.9 5.1 5.1 1.9-5.1 1.9L12 17.5l-1.9-5.1-5.1-1.9 5.1-1.9z" />
      <path d="M19 16.5l.6 1.4 1.4.6-1.4.6-.6 1.4-.6-1.4-1.4-.6 1.4-.6z" />
    </>
  ),
  play: <path d="M8 5.5v13l10.5-6.5z" />,
  flask: (
    <>
      <path d="M9.5 3.5h5M10.5 3.5v5.2L5.3 18a1.7 1.7 0 0 0 1.5 2.5h10.4a1.7 1.7 0 0 0 1.5-2.5l-5.2-9.3V3.5" />
      <path d="M7.5 14.5h9" />
    </>
  ),
  code: <path d="M9 7l-5 5 5 5M15 7l5 5-5 5" />,
  transfer: (
    <>
      <path d="M7 4.5v13M3.5 14l3.5 3.5 3.5-3.5" />
      <path d="M17 19.5v-13M13.5 10L17 6.5l3.5 3.5" />
    </>
  ),
  bookmark: <path d="M7 3.5h10a1 1 0 0 1 1 1V20l-6-3.8L6 20V4.5a1 1 0 0 1 1-1z" />,
  gauge: (
    <>
      <path d="M4 16a8 8 0 1 1 16 0" />
      <path d="M12 16l3.5-4.5" />
      <path d="M4 19.5h16" />
    </>
  ),
  trash: (
    <>
      <path d="M4.5 7h15M9.5 7V4.5h5V7" />
      <path d="M6.5 7l.9 12.2a1.5 1.5 0 0 0 1.5 1.3h6.2a1.5 1.5 0 0 0 1.5-1.3L17.5 7" />
    </>
  ),
  plug: (
    <>
      <path d="M9 3.5v4M15 3.5v4" />
      <path d="M6.5 7.5h11v3a5.5 5.5 0 0 1-11 0z" />
      <path d="M12 16v4.5" />
    </>
  ),
  key: (
    <>
      <circle cx="8" cy="15.5" r="4" />
      <path d="M11 12.5l8.5-8.5M16 7.5l3 3" />
    </>
  ),
  check: <path d="M5 12.5l4.5 4.5L19 7.5" />,
  search: (
    <>
      <circle cx="11" cy="11" r="6.5" />
      <path d="M16 16l4.5 4.5" />
    </>
  ),
  home: (
    <>
      <path d="M3.5 11 12 4l8.5 7" />
      <path d="M6 9.5V20h4.5v-5.5h3V20H18V9.5" />
    </>
  ),
  file: (
    <>
      <path d="M6.5 3.5h7l4 4v12a1 1 0 0 1-1 1h-10a1 1 0 0 1-1-1v-15a1 1 0 0 1 1-1z" />
      <path d="M13.5 3.5v4h4M9 12.5h6M9 16h6" />
    </>
  ),
  image: (
    <>
      <rect x="3.5" y="4.5" width="17" height="15" rx="2" />
      <circle cx="9" cy="10" r="1.8" />
      <path d="m4 17.5 5-4.5 3.5 3 3-2.5 4.5 4" />
    </>
  ),
  video: (
    <>
      <rect x="3.5" y="6" width="12" height="12" rx="2" />
      <path d="m15.5 10.5 5-3v9l-5-3" />
    </>
  ),
  audio: (
    <>
      <path d="M9 17.5V6l10-2v11.5" />
      <circle cx="6.5" cy="17.5" r="2.5" />
      <circle cx="16.5" cy="15.5" r="2.5" />
    </>
  ),
  folder: (
    <path d="M3.5 7a1.5 1.5 0 0 1 1.5-1.5h4.5l2 2.5H19a1.5 1.5 0 0 1 1.5 1.5v8.5A1.5 1.5 0 0 1 19 19.5H5A1.5 1.5 0 0 1 3.5 18z" />
  ),
  clock: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 7.5V12l3 2" />
    </>
  ),
  undo: <path d="M8.5 5 4 9.5 8.5 14M4.5 9.5H14a5 5 0 0 1 0 10h-3.5" />,
  redo: <path d="M15.5 5 20 9.5 15.5 14M19.5 9.5H10a5 5 0 0 0 0 10h3.5" />,
  history: (
    <>
      <path d="M4 5v4.5h4.5" />
      <path d="M4.3 9.5a8.5 8.5 0 1 1-.7 4" />
      <path d="M12 7.5V12l3 2" />
    </>
  ),
  eye: (
    <>
      <path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z" />
      <circle cx="12" cy="12" r="2.8" />
    </>
  ),
  pulse: <path d="M3 12h4l2.5-6 4 12 2.5-6H21" />,
  arrowRight: <path d="M5 12h14M13 6l6 6-6 6" />,
  alert: (
    <>
      <path d="M12 4 2.8 19.5h18.4z" />
      <path d="M12 10v4M12 16.8v.2" />
    </>
  ),
  checkCircle: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M8.2 12.3l2.6 2.6 5-5.4" />
    </>
  ),
  command: (
    <path d="M9 9V6.5A2.5 2.5 0 1 0 6.5 9H9zm0 0h6m-6 0v6m6-6V6.5A2.5 2.5 0 1 1 17.5 9H15zm0 0v6m0 0h-6m6 0v2.5a2.5 2.5 0 1 0 2.5-2.5H15zm-6 0v2.5A2.5 2.5 0 1 1 6.5 15H9z" />
  ),
  settings: (
    <>
      <circle cx="12" cy="12" r="3" />
      <path d="M12 2.8v2.4M12 18.8v2.4M21.2 12h-2.4M5.2 12H2.8M18.5 5.5l-1.7 1.7M7.2 16.8l-1.7 1.7M18.5 18.5l-1.7-1.7M7.2 7.2 5.5 5.5" />
      <circle cx="12" cy="12" r="6.6" />
    </>
  ),
  more: (
    <>
      <circle cx="5.5" cy="12" r="1.3" />
      <circle cx="12" cy="12" r="1.3" />
      <circle cx="18.5" cy="12" r="1.3" />
    </>
  ),
  users: (
    <>
      <circle cx="9" cy="8.5" r="3.2" />
      <path d="M3.5 19.5a5.5 5.5 0 0 1 11 0" />
      <path d="M15.5 5.6a3.2 3.2 0 0 1 0 5.8M17 14.4a5.5 5.5 0 0 1 3.5 5.1" />
    </>
  ),
  briefcase: (
    <>
      <rect x="3.5" y="7" width="17" height="12.5" rx="2" />
      <path d="M9 7V5.2A1.2 1.2 0 0 1 10.2 4h3.6A1.2 1.2 0 0 1 15 5.2V7M3.5 12.5h17" />
    </>
  ),
  compass: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="m15.5 8.5-2 5-5 2 2-5z" />
    </>
  ),
  megaphone: (
    <>
      <path d="M4 10v4a1 1 0 0 0 1 1h2l8 4.5V4.5L7 9H5a1 1 0 0 0-1 1z" />
      <path d="M7.5 15l1 4.5M18.5 9.5a3.5 3.5 0 0 1 0 5" />
    </>
  ),
  pen: (
    <>
      <path d="M15.5 4.5l4 4L8 20H4v-4z" />
      <path d="M13.5 6.5l4 4" />
    </>
  ),
  book: (
    <>
      <path d="M12 6.5c-2-1.6-4.8-2-8-1.5v13c3.2-.5 6 0 8 1.5 2-1.5 4.8-2 8-1.5V5c-3.2-.5-6-.1-8 1.5z" />
      <path d="M12 6.5v13" />
    </>
  ),
  chart: (
    <>
      <path d="M4 19.5h16" />
      <path d="M5.5 15l4.5-5 3.5 3 5-6.5" />
      <path d="M15 6.5h3.5V10" />
    </>
  ),
  palette: (
    <>
      <path d="M12 3.5a8.5 8.5 0 0 0 0 17c1.4 0 2-1 1.6-2.1-.5-1.3.3-2.4 1.7-2.4H18a2.5 2.5 0 0 0 2.5-2.5A8.5 8.5 0 0 0 12 3.5z" />
      <circle cx="7.8" cy="11" r="1.1" />
      <circle cx="10.5" cy="7.3" r="1.1" />
      <circle cx="15" cy="7.8" r="1.1" />
    </>
  ),
  target: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <circle cx="12" cy="12" r="4.5" />
      <circle cx="12" cy="12" r="0.9" />
    </>
  ),
  headset: (
    <>
      <path d="M4.5 14v-2a7.5 7.5 0 0 1 15 0v2" />
      <rect x="3.5" y="13.5" width="4" height="5.5" rx="1.5" />
      <rect x="16.5" y="13.5" width="4" height="5.5" rx="1.5" />
      <path d="M18.5 19a3.5 3.5 0 0 1-3.5 2.5h-2" />
    </>
  ),
  plane: (
    <path d="M10.5 13.5 4 11l1.5-1.5 6.5.5 4.5-4.5a2 2 0 0 1 3 3L15 13l.5 6.5L14 21l-2.5-6.5-3 3V20L7 21l-1-3-3-1 1.5-1.5h2.5z" />
  ),
  dumbbell: (
    <>
      <path d="M8 12h8" />
      <rect x="4.5" y="7.5" width="3.5" height="9" rx="1" />
      <rect x="16" y="7.5" width="3.5" height="9" rx="1" />
      <path d="M2.5 10.5v3M21.5 10.5v3" />
    </>
  ),
  receipt: (
    <>
      <path d="M6 3.5h12v17l-2.4-1.6-2.4 1.6-2.4-1.6L8.4 20.5 6 18.9z" />
      <path d="M9 8.5h6M9 12h6M9 15.5h3" />
    </>
  ),
  bed: (
    <>
      <path d="M3.5 19V6M3.5 16h17M20.5 19v-5.5a3 3 0 0 0-3-3H10V16" />
      <circle cx="6.7" cy="11.5" r="1.7" />
    </>
  ),
  help: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M9.6 9.6a2.5 2.5 0 1 1 3.5 2.3c-.7.3-1.1.8-1.1 1.6v.3" />
      <path d="M12 16.6v.01" />
    </>
  ),
  store: (
    <>
      <path d="M4 9.5 5.5 4.5h13L20 9.5" />
      <path d="M4 9.5a2.7 2.7 0 0 0 5.3 0 2.7 2.7 0 0 0 5.4 0 2.7 2.7 0 0 0 5.3 0" />
      <path d="M5.5 12v7.5h13V12M10 19.5v-4.5h4v4.5" />
    </>
  ),
  factory: (
    <>
      <path d="M3.5 20V10l5 3V10l5 3V5.5h3l1 7.5h3V20z" />
      <path d="M7.5 16.5h2M12 16.5h2" />
    </>
  ),
  terminal: (
    <>
      <rect x="3" y="4.5" width="18" height="15" rx="2" />
      <path d="m7 9.5 3 2.5-3 2.5M12.5 15h4.5" />
    </>
  ),
  shield: (
    <>
      <path d="M12 3.5 19 6v5.5c0 4.3-3 7.5-7 9-4-1.5-7-4.7-7-9V6z" />
      <path d="m9 12 2.2 2.2L15.5 10" />
    </>
  ),
  wand: (
    <>
      <path d="m4 20 11-11M13 7l2-2 4 4-2 2" />
      <path d="M8 3.5v3M6.5 5h3M18.5 14.5v3M17 16h3" />
    </>
  ),
};

/** Whether a name read from data (a catalog, a setting) is a drawn icon. */
export function isIconName(name: string): name is IconName {
  return Object.hasOwn(PATHS, name);
}

export function Icon({
  name,
  size = 18,
  className,
}: {
  name: IconName;
  size?: number;
  className?: string;
}): React.JSX.Element {
  return (
    <svg
      className={`icon${className === undefined ? '' : ` ${className}`}`}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.7}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {PATHS[name]}
    </svg>
  );
}

/** The Orchevia mark: an orchestration ring with three connected agents. */
export function BrandMark(): React.JSX.Element {
  return (
    <svg viewBox="0 0 64 64" aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id="brand-bg" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#2f6fed" />
          <stop offset="0.55" stopColor="#6d64f6" />
          <stop offset="1" stopColor="#a855f7" />
        </linearGradient>
      </defs>
      <rect x="1" y="1" width="62" height="62" rx="15" fill="url(#brand-bg)" />
      <circle
        cx="32"
        cy="32"
        r="18.5"
        fill="none"
        stroke="#fff"
        strokeOpacity="0.85"
        strokeWidth="3.4"
      />
      <circle cx="32" cy="32" r="6.5" fill="#fff" />
      <circle cx="32" cy="13.5" r="5.2" fill="#34d399" stroke="#fff" strokeWidth="1.8" />
      <circle cx="16" cy="41.5" r="5.2" fill="#6ea8fe" stroke="#fff" strokeWidth="1.8" />
      <circle cx="48" cy="41.5" r="5.2" fill="#f472b6" stroke="#fff" strokeWidth="1.8" />
    </svg>
  );
}
