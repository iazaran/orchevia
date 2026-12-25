import { act, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ThemeToggle } from './ThemeToggle';

afterEach(() => vi.unstubAllGlobals());

/** A system whose choice can change while the page is open. */
function system(light: boolean): (next: boolean) => void {
  const listeners = new Set<() => void>();
  const list = {
    matches: light,
    addEventListener: (_: string, tell: () => void) => listeners.add(tell),
    removeEventListener: (_: string, tell: () => void) => listeners.delete(tell),
  };
  vi.stubGlobal('matchMedia', () => list);
  return (next) => {
    list.matches = next;
    act(() => listeners.forEach((tell) => tell()));
  };
}

it('says on Auto whether it is dark or light now, and follows the system', () => {
  const turn = system(false);
  render(<ThemeToggle theme="system" setTheme={() => {}} />);
  expect(screen.getByRole('radio', { name: 'Auto · Dark' })).toBeChecked();
  turn(true);
  expect(screen.getByRole('radio', { name: 'Auto · Light' })).toBeChecked();
});

it('says only Auto while another one is chosen', () => {
  system(true);
  render(<ThemeToggle theme="dark" setTheme={() => {}} />);
  expect(screen.getByRole('radio', { name: 'Auto' })).not.toBeChecked();
});
