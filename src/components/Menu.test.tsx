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
