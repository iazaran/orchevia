import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { useSimple } from '../lib/ui-mode';
import { Icon, type IconName } from './Icon';

export interface MenuItem {
  id: string;
  label: string;
  onSelect: () => void;
  icon?: IconName;
  /** What it does, or why it is off: that stands under the name. */
  title?: string;
  disabled?: boolean;
  /** Destructive: red on hover, after a divider. */
  danger?: boolean;
  /** Few people need it: in the simple view it waits behind “Show all”. */
  rare?: boolean;
}

/** How far a menu stays from the edges of the page. */
const EDGE = 8;
/** Between the button and its menu, as in the styles. */
const GAP = 6;

/** What can be seen of the page around this button, from top to bottom. */
function seen(anchor: Element): { top: number; bottom: number } {
  let top = 0;
  let bottom =
    anchor.closest('.view')?.getBoundingClientRect().bottom ?? window.innerHeight;
  for (let part = anchor.parentElement; part !== null; part = part.parentElement) {
    if (!/auto|scroll|hidden|clip/.test(getComputedStyle(part).overflowY)) continue;
    const box = part.getBoundingClientRect();
    if (part === document.body || box.height === 0) continue;
    top = Math.max(top, box.top);
    bottom = Math.min(bottom, box.bottom);
  }
  return { top, bottom };
}

/**
 * A button that opens a short list of actions: the place for what most
 * people rarely need. Arrow keys, Home and End move between items, Escape
 * and Tab close it, and choosing an item gives focus back to the button
 * first, so a dialog the item opens returns focus there when it closes.
 */
export function MenuButton({
  label,
  items: all,
  allowed,
  disabled,
  className = 'btn btn-ghost',
  help,
  children,
}: {
  /** The button's accessible name, e.g. "More workflow actions". */
  label: string;
  items: MenuItem[];
  /** Which items to offer; all of them unless the caller says otherwise. */
  allowed?: (item: MenuItem) => boolean;
  disabled?: boolean;
  className?: string;
  /** What the help of the page finds in this menu (`data-help`). */
  help?: string | undefined;
  children?: React.ReactNode;
}): React.JSX.Element {
  const simple = useSimple();
  const [open, setOpen] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const offered = allowed === undefined ? all : all.filter(allowed);
  const hides = simple && !showAll && offered.some((item) => item.rare === true);
  const items = hides ? offered.filter((item) => item.rare !== true) : offered;
  const plain = items.filter((item) => item.danger !== true);
  const risky = items.filter((item) => item.danger === true);
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const id = useId();

  const enabled = (): HTMLButtonElement[] =>
    Array.from(
      list.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? [],
    ).filter((item) => !item.disabled);

  useEffect(() => {
    if (!open) return;
    list.current
      ?.querySelector<HTMLButtonElement>('[role="menuitem"]:not(:disabled)')
      ?.focus();
    const onPointer = (event: MouseEvent): void => {
      const target = event.target as Node | null;
      if (
        target !== null &&
        !list.current?.contains(target) &&
        !button.current?.contains(target)
      )
        setOpen(false);
    };
    document.addEventListener('mousedown', onPointer);
    return () => {
      document.removeEventListener('mousedown', onPointer);
    };
  }, [open]);

  // It opens below its button, with the ends of both at the same side. Near an
  // edge of the page it moves over, or opens above the button. Where neither
  // side has the room, it takes the larger one and scrolls.
  useLayoutEffect(() => {
    const menu = list.current;
    const anchor = button.current;
    if (!open || menu === null || anchor === null) return;
    menu.style.transform = '';
    menu.style.maxHeight = '';
    menu.classList.remove('opens-up');
    const box = menu.getBoundingClientRect();
    const from = anchor.getBoundingClientRect();
    const right = document.documentElement.clientWidth - EDGE;
    const { top, bottom } = seen(anchor);
    const above = from.top - GAP - EDGE - top;
    const below = bottom - from.bottom - GAP - EDGE;
    if (box.height > below) {
      if (above > below) menu.classList.add('opens-up');
      const room = Math.max(above, below);
      if (box.height > room && room > 0)
        menu.style.maxHeight = `${String(Math.max(room, 2 * from.height))}px`;
    }
    const over = box.left < EDGE ? EDGE - box.left : Math.min(0, right - box.right);
    if (over !== 0) menu.style.transform = `translateX(${String(over)}px)`;
  }, [open, showAll]);

  // Each time it opens, it is short again.
  const toggle = (next: boolean): void => {
    setShowAll(false);
    setOpen(next);
  };
  const close = (): void => {
    setOpen(false);
    button.current?.focus();
  };

  const onKeyDown = (event: React.KeyboardEvent): void => {
    const items = enabled();
    const index = items.findIndex((item) => item === document.activeElement);
    const move = (next: number): void => {
      event.preventDefault();
      items[(next + items.length) % items.length]?.focus();
    };
    if (event.key === 'ArrowDown') move(index + 1);
    else if (event.key === 'ArrowUp') move(index - 1);
    else if (event.key === 'Home') move(0);
    else if (event.key === 'End') move(items.length - 1);
    else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close();
    } else if (event.key === 'Tab') setOpen(false);
  };

  const entry = (item: MenuItem, divider = false): React.JSX.Element => (
    <button
      key={item.id}
      type="button"
      role="menuitem"
      tabIndex={-1}
      className={`menu-item${item.danger === true ? ' is-danger' : ''}${
        divider ? ' has-divider' : ''
      }`}
      title={item.title}
      disabled={item.disabled}
      onClick={() => {
        close();
        item.onSelect();
      }}
    >
      <span className="menu-item-icon" aria-hidden="true">
        {item.icon !== undefined && <Icon name={item.icon} size={15} />}
      </span>
      {item.disabled === true && item.title !== undefined ? (
        // A finger shows no tooltip. For a screen reader the title says it.
        <span className="menu-item-text">
          {item.label}
          <small aria-hidden="true">{item.title}</small>
        </span>
      ) : (
        item.label
      )}
    </button>
  );

  return (
    <span className="menu-anchor" data-help={help}>
      <button
        ref={button}
        type="button"
        className={className}
        aria-label={label}
        title={label}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        disabled={disabled}
        onClick={() => {
          toggle(!open);
        }}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown' && !open) {
            event.preventDefault();
            toggle(true);
          }
        }}
      >
        {children ?? <Icon name="more" size={17} />}
      </button>
      {open && (
        <div
          ref={list}
          id={id}
          className="menu-list"
          role="menu"
          aria-label={label}
          onKeyDown={onKeyDown}
        >
          {plain.map((item) => entry(item))}
          {hides && (
            <button
              type="button"
              role="menuitem"
              tabIndex={-1}
              className="menu-item has-divider"
              onClick={() => {
                const next = plain.length;
                setShowAll(true);
                // The first of the new ones is where the eyes go next.
                setTimeout(() =>
                  enabled()[Math.min(next, enabled().length - 1)]?.focus(),
                );
              }}
            >
              <span className="menu-item-icon" aria-hidden="true">
                <Icon name="more" size={15} />
              </span>
              Show all
            </button>
          )}
          {risky.map((item, i) => entry(item, i === 0 && items.length > 1))}
        </div>
      )}
    </span>
  );
}
