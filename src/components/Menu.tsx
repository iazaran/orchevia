import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { useSimple } from '../lib/ui-mode';
import { Icon, type IconName } from './Icon';

export interface MenuItem {
  id: string;
  label: string;
  onSelect: () => void;
  icon?: IconName;
  title?: string;
  disabled?: boolean;
  /** Destructive: red on hover, after a divider. */
  danger?: boolean;
  /** Few people need it: in the simple view it waits behind “Show all”. */
  rare?: boolean;
}

/** How far a menu stays from the edges of the page. */
const EDGE = 8;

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
  children,
}: {
  /** The button's accessible name, e.g. "More workflow actions". */
  label: string;
  items: MenuItem[];
  /** Which items to offer; all of them unless the caller says otherwise. */
  allowed?: (item: MenuItem) => boolean;
  disabled?: boolean;
  className?: string;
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
  // edge of the page it moves over, or opens above the button.
  useLayoutEffect(() => {
    const menu = list.current;
    const anchor = button.current;
    if (!open || menu === null || anchor === null) return;
    menu.style.transform = '';
    menu.classList.remove('opens-up');
    const box = menu.getBoundingClientRect();
    const from = anchor.getBoundingClientRect();
    const right = document.documentElement.clientWidth - EDGE;
    const floor =
      anchor.closest('.view')?.getBoundingClientRect().bottom ?? window.innerHeight;
    if (box.bottom > floor && from.top - box.height > EDGE)
      menu.classList.add('opens-up');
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
      {item.label}
    </button>
  );

  return (
    <span className="menu-anchor">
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
