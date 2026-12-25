import { describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ViewErrorBoundary } from './ErrorBoundary';

function Boom(): React.JSX.Element {
  throw new Error('canvas exploded');
}

describe('view error boundary', () => {
  it('renders children when nothing throws', () => {
    render(
      <ViewErrorBoundary>
        <span>all good</span>
      </ViewErrorBoundary>,
    );
    expect(screen.getByText('all good')).toBeDefined();
  });

  it('shows a recoverable message instead of a blank window', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      render(
        <ViewErrorBoundary>
          <Boom />
        </ViewErrorBoundary>,
      );
      expect(screen.getByRole('alert')).toBeDefined();
      expect(screen.getByText('This page could not be shown.')).toBeVisible();
      expect(screen.getByRole('button', { name: 'Load Orchevia again' })).toBeVisible();
      expect(screen.queryByRole('button', { name: 'Close' })).toBeNull();
      expect(screen.getByText('canvas exploded')).toBeInTheDocument();
    } finally {
      vi.restoreAllMocks();
    }
  });

  it('says it also when the whole app is gone, with its messages', () => {
    // Nothing else is on the page: neither the app nor its place for messages.
    cleanup();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      render(
        <ViewErrorBoundary>
          <Boom />
        </ViewErrorBoundary>,
      );
      expect(screen.getByRole('alert')).toHaveTextContent(
        'This page could not be shown.',
      );
      expect(screen.getByRole('button', { name: 'Load Orchevia again' })).toBeVisible();
    } finally {
      vi.restoreAllMocks();
    }
  });

  it('lets a window go away and keeps the rest of the app', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const close = vi.fn();
    try {
      render(
        <>
          <span>the page behind it</span>
          <ViewErrorBoundary onClose={close}>
            <Boom />
          </ViewErrorBoundary>
        </>,
      );
      expect(screen.getByText('This window could not be shown.')).toBeVisible();
      expect(screen.getByText('the page behind it')).toBeVisible();
      fireEvent.click(screen.getByRole('button', { name: 'Close' }));
      expect(close).toHaveBeenCalledOnce();
    } finally {
      vi.restoreAllMocks();
    }
  });
});
