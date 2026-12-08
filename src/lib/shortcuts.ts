import type { View } from '../store';

/**
 * App-wide keys, beside Ctrl/⌘ + K for search: Ctrl/⌘ + 1–5 open the
 * sidebar pages, Ctrl/⌘ + , opens Settings, and ? lists them all. Kept pure
 * so the keys and the sheet that lists them cannot drift apart.
 */
export const NAV_SHORTCUT_VIEWS: View[] = [
  'home',
  'workflows',
  'templates',
  'runs',
  'automations',
];

export type ShortcutAction = { kind: 'view'; view: View } | { kind: 'shortcuts' };

export interface ShortcutKeyEvent {
  key: string;
  /** The physical key: on AZERTY layouts Ctrl + the 1 key reports key "&". */
  code?: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}

/**
 * What a key press does, or null. `typing` is true in a text field, where ?
 * is just a character; the Ctrl/⌘ keys still work there.
 */
export function shortcutFor(
  event: ShortcutKeyEvent,
  mac: boolean,
  typing: boolean,
): ShortcutAction | null {
  const mod = mac ? event.metaKey : event.ctrlKey;
  const other = mac ? event.ctrlKey : event.metaKey;
  if (event.key === '?' && !mod && !other && !event.altKey) {
    return typing ? null : { kind: 'shortcuts' };
  }
  if (!mod || other || event.altKey || event.shiftKey) return null;
  if (event.key === ',') return { kind: 'view', view: 'settings' };
  const digit = /^[1-9]$/.test(event.key)
    ? event.key
    : /^(?:Digit|Numpad)([1-9])$/.exec(event.code ?? '')?.[1];
  if (digit === undefined) return null;
  const index = Number(digit);
  const view = NAV_SHORTCUT_VIEWS[index - 1];
  return view === undefined ? null : { kind: 'view', view };
}

/** Whether a key press lands in a place that takes text. */
export function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  if (target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement)
    return true;
  if (target instanceof HTMLInputElement) {
    return !['checkbox', 'radio', 'button', 'submit', 'reset', 'range', 'color'].includes(
      target.type,
    );
  }
  return false;
}

export interface ShortcutRow {
  keys: string[];
  label: string;
}

/** The sheet ? opens: every key above, plus the ones single fields keep. */
export function shortcutRows(mac: boolean): { title: string; rows: ShortcutRow[] }[] {
  const mod = mac ? '⌘' : 'Ctrl';
  return [
    {
      title: 'Anywhere',
      rows: [
        { keys: [mod, 'K'], label: 'Search views, workflows, templates and runs' },
        { keys: [mod, '1'], label: 'Home' },
        { keys: [mod, '2'], label: 'Workflows' },
        { keys: [mod, '3'], label: 'Templates' },
        { keys: [mod, '4'], label: 'Runs' },
        { keys: [mod, '5'], label: 'Automations' },
        { keys: [mod, ','], label: 'Settings' },
        { keys: ['?'], label: 'These shortcuts' },
        { keys: ['Esc'], label: 'Close a dialog' },
      ],
    },
    {
      title: 'While writing',
      rows: [
        { keys: [mod, 'Enter'], label: 'Draft the workflow you described on Home' },
        { keys: [mod, 'Enter'], label: 'Send feedback on a step' },
      ],
    },
  ];
}
