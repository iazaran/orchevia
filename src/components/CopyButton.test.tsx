import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { CopyButton } from './CopyButton';

const write = vi.fn<(text: string) => Promise<void>>();

beforeEach(() => {
  vi.useFakeTimers();
  write.mockReset().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: write },
  });
});
afterEach(() => {
  vi.useRealTimers();
  Reflect.deleteProperty(navigator, 'clipboard');
});

const press = (): Promise<void> =>
  act(async () => {
    fireEvent.click(screen.getByRole('button'));
    await Promise.resolve();
  });
const said = (): string | null | undefined =>
  document.querySelector('[aria-live="polite"]')?.textContent;

it('shows the check mark for two seconds, and a screen reader hears it', async () => {
  render(<CopyButton text="one" label="Copy link" />);
  expect(said()).toBe('');
  await press();
  expect(write).toHaveBeenLastCalledWith('one');
  expect(screen.getByRole('button')).toHaveTextContent('Copied ✓');
  expect(said()).toBe('Copied');
  // A second press begins its own two seconds.
  await act(() => vi.advanceTimersByTimeAsync(1500));
  await press();
  await act(() => vi.advanceTimersByTimeAsync(1500));
  expect(screen.getByRole('button')).toHaveTextContent('Copied ✓');
  await act(() => vi.advanceTimersByTimeAsync(600));
  expect(screen.getByRole('button')).toHaveTextContent('Copy link');
  expect(said()).toBe('');
});

it('says when nothing was copied, until the next press', async () => {
  write.mockRejectedValueOnce(new Error('denied'));
  render(<CopyButton text="one" />);
  await press();
  expect(screen.getByRole('button')).toHaveTextContent('Not copied. Try again');
  expect(said()).toBe('Not copied. Try again');
  await act(() => vi.advanceTimersByTimeAsync(5000));
  expect(screen.getByRole('button')).toHaveTextContent('Not copied. Try again');
  await press();
  expect(screen.getByRole('button')).toHaveTextContent('Copied ✓');
});

it('says it too when the page may not copy at all', async () => {
  Reflect.deleteProperty(navigator, 'clipboard');
  render(<CopyButton text="one" />);
  await press();
  expect(screen.getByRole('button')).toHaveTextContent('Not copied. Try again');
});

it('copies what a function gives, and nothing when there is nothing yet', async () => {
  const make = vi
    .fn<() => Promise<string | null>>()
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce('two');
  const done = vi.fn();
  render(<CopyButton text={make} onCopied={done} />);
  await press();
  expect(write).not.toHaveBeenCalled();
  expect(screen.getByRole('button')).toHaveTextContent('Copy');
  expect(done).not.toHaveBeenCalled();
  await press();
  expect(write).toHaveBeenCalledWith('two');
  expect(done).toHaveBeenCalledOnce();
});
