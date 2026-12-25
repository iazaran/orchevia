import { describe, expect, it } from 'vitest';
import {
  NAV_SHORTCUT_VIEWS,
  isTextField,
  isTypingTarget,
  shortcutFor,
  shortcutRows,
  undoShortcutFor,
  type ShortcutKeyEvent,
} from './shortcuts';

function press(key: string, mods: Partial<ShortcutKeyEvent> = {}): ShortcutKeyEvent {
  return { key, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...mods };
}

describe('shortcutFor', () => {
  it('opens the sidebar pages with Ctrl + 1–6 and Settings with Ctrl + ,', () => {
    expect(shortcutFor(press('1', { ctrlKey: true }), false, false)).toEqual({
      kind: 'view',
      view: 'home',
    });
    expect(shortcutFor(press('4', { ctrlKey: true }), false, true)).toEqual({
      kind: 'view',
      view: 'runs',
    });
    expect(shortcutFor(press(',', { ctrlKey: true }), false, false)).toEqual({
      kind: 'view',
      view: 'settings',
    });
    expect(shortcutFor(press('6', { ctrlKey: true }), false, false)).toEqual({
      kind: 'view',
      view: 'assistants',
    });
    expect(shortcutFor(press('7', { ctrlKey: true }), false, false)).toBeNull();
    expect(shortcutFor(press('0', { ctrlKey: true }), false, false)).toBeNull();
  });

  it('reads the digit key itself on AZERTY layouts', () => {
    expect(
      shortcutFor(press('&', { ctrlKey: true, code: 'Digit1' }), false, false),
    ).toEqual({ kind: 'view', view: 'home' });
    expect(
      shortcutFor(press('é', { ctrlKey: true, code: 'Digit2' }), false, false),
    ).toEqual({ kind: 'view', view: 'workflows' });
    expect(
      shortcutFor(press('a', { ctrlKey: true, code: 'KeyQ' }), false, false),
    ).toBeNull();
    // Ctrl+End on a keypad with Num Lock off is End, not a view switch.
    expect(
      shortcutFor(press('End', { ctrlKey: true, code: 'Numpad1' }), false, false),
    ).toBeNull();
  });

  it('uses ⌘ on macOS and leaves Ctrl alone there', () => {
    expect(shortcutFor(press('2', { metaKey: true }), true, false)).toEqual({
      kind: 'view',
      view: 'workflows',
    });
    expect(shortcutFor(press('2', { ctrlKey: true }), true, false)).toBeNull();
    expect(shortcutFor(press('2', { metaKey: true }), false, false)).toBeNull();
  });

  it('keeps combinations it does not own', () => {
    expect(shortcutFor(press('1'), false, false)).toBeNull();
    expect(shortcutFor(press('1', { ctrlKey: true, shiftKey: true }), false, false)).toBe(
      null,
    );
    expect(shortcutFor(press('1', { ctrlKey: true, altKey: true }), false, false)).toBe(
      null,
    );
    expect(shortcutFor(press('k', { ctrlKey: true }), false, false)).toBeNull();
  });

  it('lists the keys with ? except while typing', () => {
    expect(shortcutFor(press('?', { shiftKey: true }), false, false)).toEqual({
      kind: 'shortcuts',
    });
    expect(shortcutFor(press('?', { shiftKey: true }), false, true)).toBeNull();
    expect(shortcutFor(press('?', { ctrlKey: true }), false, false)).toBeNull();
  });
});

describe('undoShortcutFor', () => {
  it('undoes with Z, redoes with Shift + Z, and with Y outside macOS', () => {
    const ctrl = { ctrlKey: true };
    expect(undoShortcutFor(press('z', ctrl), false)).toBe('undo');
    expect(undoShortcutFor(press('Z', { ...ctrl, shiftKey: true }), false)).toBe('redo');
    // Caps Lock changes the letter, not the meaning.
    expect(undoShortcutFor(press('Z', ctrl), false)).toBe('undo');
    expect(undoShortcutFor(press('y', ctrl), false)).toBe('redo');
    expect(undoShortcutFor(press('z', { metaKey: true }), true)).toBe('undo');
    expect(undoShortcutFor(press('z', { metaKey: true, shiftKey: true }), true)).toBe(
      'redo',
    );
    expect(undoShortcutFor(press('y', { metaKey: true }), true)).toBeNull();
    expect(undoShortcutFor(press('z', ctrl), true)).toBeNull();
    expect(undoShortcutFor(press('z', { metaKey: true }), false)).toBeNull();
    expect(undoShortcutFor(press('z'), false)).toBeNull();
    expect(undoShortcutFor(press('z', { ...ctrl, altKey: true }), false)).toBeNull();
  });

  it('follows the printed letter, and the place of the key without Latin letters', () => {
    const ctrl = { ctrlKey: true };
    // QWERTZ: the key printed Z sits where Y is on QWERTY.
    expect(undoShortcutFor(press('z', { ...ctrl, code: 'KeyY' }), false)).toBe('undo');
    expect(undoShortcutFor(press('y', { ...ctrl, code: 'KeyZ' }), false)).toBe('redo');
    expect(undoShortcutFor(press('я', { ...ctrl, code: 'KeyZ' }), false)).toBe('undo');
    expect(undoShortcutFor(press('w', { ...ctrl, code: 'KeyZ' }), false)).toBeNull();
  });
});

describe('isTypingTarget', () => {
  it('counts text fields, not buttons or checkboxes', () => {
    const text = document.createElement('input');
    const box = document.createElement('input');
    box.type = 'checkbox';
    expect(isTypingTarget(text)).toBe(true);
    expect(isTypingTarget(document.createElement('textarea'))).toBe(true);
    expect(isTypingTarget(document.createElement('select'))).toBe(true);
    expect(isTypingTarget(box)).toBe(false);
    expect(isTypingTarget(document.createElement('button'))).toBe(false);
    expect(isTypingTarget(null)).toBe(false);
  });

  it('leaves undo to text fields only, not to lists', () => {
    expect(isTextField(document.createElement('textarea'))).toBe(true);
    expect(isTextField(document.createElement('select'))).toBe(false);
    expect(isTextField(document.createElement('button'))).toBe(false);
  });
});

describe('shortcutRows', () => {
  it('lists undo and redo of the workflow editor', () => {
    const editor = (mac: boolean): string[] =>
      shortcutRows(mac)
        .find((group) => group.title === 'In the workflow editor')
        ?.rows.map((row) => row.keys.join('+')) ?? [];
    expect(editor(false)).toEqual(['Ctrl+Z', 'Ctrl+Shift+Z']);
    expect(editor(true)).toEqual(['⌘+Z', '⌘+Shift+Z']);
  });

  it('lists every page key the handler knows', () => {
    const anywhere = shortcutRows(false)[0]?.rows ?? [];
    NAV_SHORTCUT_VIEWS.forEach((_view, index) => {
      expect(
        anywhere.some((row) => row.keys.join('+') === `Ctrl+${String(index + 1)}`),
      ).toBe(true);
    });
    expect(shortcutRows(true)[0]?.rows[0]?.keys).toEqual(['⌘', 'K']);
  });
});
