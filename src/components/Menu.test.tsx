import { expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MenuButton } from './Menu';

function setup(): { first: ReturnType<typeof vi.fn>; last: ReturnType<typeof vi.fn> } {
  const first = vi.fn();
  const last = vi.fn();
  render(
    <>
      <MenuButton
        label="More actions"
        items={[
          { id: 'a', label: 'Copy', onSelect: first },
          { id: 'b', label: 'Locked', onSelect: vi.fn(), disabled: true },
          { id: 'c', label: 'Delete…', onSelect: last, danger: true },
        ]}
      />
      <button>Elsewhere</button>
    </>,
  );
  return { first, last };
}

it('opens on click, moves with the arrow keys and closes with Escape', async () => {
  const { last } = setup();
  const user = userEvent.setup();
  const button = screen.getByRole('button', { name: 'More actions' });
  expect(button).toHaveAttribute('aria-expanded', 'false');
  await user.click(button);
  expect(button).toHaveAttribute('aria-expanded', 'true');
  expect(screen.getByRole('menuitem', { name: 'Copy' })).toHaveFocus();
  // Disabled items are skipped; the list wraps.
  await user.keyboard('{ArrowDown}');
  expect(screen.getByRole('menuitem', { name: 'Delete…' })).toHaveFocus();
  await user.keyboard('{ArrowDown}');
  expect(screen.getByRole('menuitem', { name: 'Copy' })).toHaveFocus();
  await user.keyboard('{End}');
  expect(screen.getByRole('menuitem', { name: 'Delete…' })).toHaveFocus();
  await user.keyboard('{Escape}');
  expect(screen.queryByRole('menu')).toBeNull();
  expect(button).toHaveFocus();
  expect(last).not.toHaveBeenCalled();
});

it('runs an item after giving focus back to the button', async () => {
  const { first } = setup();
  const user = userEvent.setup();
  const button = screen.getByRole('button', { name: 'More actions' });
  first.mockImplementation(() => {
    expect(button).toHaveFocus();
  });
  await user.click(button);
  await user.click(screen.getByRole('menuitem', { name: 'Copy' }));
  expect(first).toHaveBeenCalledOnce();
  expect(screen.queryByRole('menu')).toBeNull();
});

it('closes when the person clicks elsewhere', async () => {
  setup();
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'More actions' }));
  await user.click(screen.getByRole('button', { name: 'Elsewhere' }));
  expect(screen.queryByRole('menu')).toBeNull();
});

it('stays inside the page near its edges', async () => {
  const user = userEvent.setup();
  const box = (left: number, top: number, width: number, height: number): DOMRect =>
    new DOMRect(left, top, width, height);
  vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(375);
  vi.stubGlobal('innerHeight', 700);
  const places = vi
    .spyOn(Element.prototype, 'getBoundingClientRect')
    .mockImplementation(function (this: Element) {
      return this.getAttribute('role') === 'menu'
        ? box(-120, 640, 220, 120)
        : box(20, 600, 60, 40);
    });
  render(
    <MenuButton label="More" items={[{ id: 'a', label: 'One', onSelect: vi.fn() }]} />,
  );
  await user.click(screen.getByRole('button', { name: 'More' }));
  const menu = screen.getByRole('menu');
  expect(menu).toHaveStyle({ transform: 'translateX(128px)' });
  expect(menu).toHaveClass('opens-up');
  places.mockRestore();
  vi.unstubAllGlobals();
});

it('takes the larger side and scrolls where neither has the room', async () => {
  const user = userEvent.setup();
  vi.stubGlobal('innerHeight', 700);
  // The list of steps on a phone: it begins below the bar at the top.
  const places = vi
    .spyOn(Element.prototype, 'getBoundingClientRect')
    .mockImplementation(function (this: Element) {
      if (this.getAttribute('role') === 'menu') return new DOMRect(100, 420, 220, 300);
      if (this.id === 'steps') return new DOMRect(0, 130, 360, 550);
      return new DOMRect(300, 380, 40, 40);
    });
  render(
    <div id="steps" style={{ overflowY: 'auto' }}>
      <MenuButton
        label="More"
        items={[{ id: 'a', label: 'Move up', onSelect: vi.fn() }]}
      />
    </div>,
  );
  await user.click(screen.getByRole('button', { name: 'More' }));
  const menu = screen.getByRole('menu');
  // 680 - 420 - 14 below, 380 - 130 - 14 above.
  expect(menu).not.toHaveClass('opens-up');
  expect(menu).toHaveStyle({ maxHeight: '246px' });
  places.mockRestore();
  vi.unstubAllGlobals();
});

it('says in the menu why an item is off', async () => {
  render(
    <MenuButton
      label="Change"
      items={[
        { id: 'a', label: 'Copy', title: 'Makes a second one', onSelect: vi.fn() },
        {
          id: 'b',
          label: 'Move up',
          title: 'It is the first one here',
          disabled: true,
          onSelect: vi.fn(),
        },
      ]}
    />,
  );
  await userEvent.setup().click(screen.getByRole('button', { name: 'Change' }));
  expect(screen.getByText('It is the first one here')).toBeVisible();
  expect(screen.getByRole('menuitem', { name: 'Move up' })).toHaveAccessibleDescription(
    'It is the first one here',
  );
  expect(screen.queryByText('Makes a second one')).toBeNull();
});
