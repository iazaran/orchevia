import type { View } from '../store';

/**
 * App-wide keys, beside Ctrl/⌘ + K for search: Ctrl/⌘ + 1–6 open the
 * sidebar pages, Ctrl/⌘ + , opens Settings, and ? lists them all. Kept pure
 * so the keys and the sheet that lists them cannot drift apart.
 */
export const NAV_SHORTCUT_VIEWS: View[] = [
  'home',
  'workflows',
  'templates',
  'runs',
  'automations',
  'assistants',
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
    : /^Digit([1-9])$/.exec(event.code ?? '')?.[1];
  if (digit === undefined) return null;
  const index = Number(digit);
  const view = NAV_SHORTCUT_VIEWS[index - 1];
  return view === undefined ? null : { kind: 'view', view };
}

/**
 * Undo and redo in the workflow editor: Ctrl/⌘ + Z, Ctrl/⌘ + Shift + Z, and
 * Ctrl + Y where that is the custom (on macOS ⌘ + Y belongs to the system).
 */
export function undoShortcutFor(
  event: ShortcutKeyEvent,
  mac: boolean,
): 'undo' | 'redo' | null {
  const mod = mac ? event.metaKey : event.ctrlKey;
  const other = mac ? event.ctrlKey : event.metaKey;
  if (!mod || other || event.altKey) return null;
  // The printed letter counts. Layouts without Latin letters use the place.
  const letter = /^[a-z]$/i.test(event.key)
    ? event.key.toLowerCase()
    : event.key.length === 1 && event.key > '\u007f'
      ? /^Key([A-Z])$/.exec(event.code ?? '')?.[1]?.toLowerCase()
      : undefined;
  if (letter === 'z') return event.shiftKey ? 'redo' : 'undo';
  return letter === 'y' && !mac && !event.shiftKey ? 'redo' : null;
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

/** A place where text is written, with its own undo. A list is not one. */
export function isTextField(target: EventTarget | null): boolean {
  return isTypingTarget(target) && !(target instanceof HTMLSelectElement);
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
        { keys: [mod, '6'], label: 'Assistants' },
        { keys: [mod, ','], label: 'Settings' },
        { keys: ['?'], label: 'These shortcuts' },
        { keys: ['Esc'], label: 'Close a dialog' },
      ],
    },
    {
      title: 'In the workflow editor',
      rows: [
        { keys: [mod, 'Z'], label: 'Undo the last change' },
        {
          keys: [mod, 'Shift', 'Z'],
          label: mac ? 'Redo' : 'Redo (also Ctrl + Y)',
        },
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
