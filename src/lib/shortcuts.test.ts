import { describe, expect, it } from 'vitest';
import {
  NAV_SHORTCUT_VIEWS,
  isTypingTarget,
  shortcutFor,
  shortcutRows,
  type ShortcutKeyEvent,
} from './shortcuts';

function press(key: string, mods: Partial<ShortcutKeyEvent> = {}): ShortcutKeyEvent {
  return { key, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...mods };
}

describe('shortcutFor', () => {
  it('opens the sidebar pages with Ctrl + 1–5 and Settings with Ctrl + ,', () => {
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
    expect(shortcutFor(press('6', { ctrlKey: true }), false, false)).toBeNull();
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
});

describe('shortcutRows', () => {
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
