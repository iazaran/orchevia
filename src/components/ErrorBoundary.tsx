import { Component, type ReactNode } from 'react';
import { errorMessage } from '../lib/errors';
import { Notice } from './Notice';

/**
 * Last-resort crash net: when a page or a window throws while it is drawn, say
 * so and offer a way on instead of an empty app. A page is keyed by its view, so
 * going to another one resets it. A window goes away with `onClose`.
 */
export class ViewErrorBoundary extends Component<
  { children: ReactNode; onClose?: () => void },
  { error: string | null }
> {
  state: { error: string | null } = { error: null };

  static getDerivedStateFromError(err: unknown): { error: string | null } {
    return { error: errorMessage(err) };
  }

  render(): ReactNode {
    const { error } = this.state;
    const { children, onClose } = this.props;
    if (error === null) return children;
    return (
      <div className={onClose ? 'window-problem' : 'view'}>
        {/* In its place: the app that shows messages may be what is gone. */}
        <Notice variant="error" inline>
          <strong>
            {onClose
              ? 'This window could not be shown.'
              : 'This page could not be shown.'}
          </strong>
          <p>
            Everything that you saved is still there. Load Orchevia again. If this comes
            back, report it with the details below.
          </p>
          <div className="step-row">
            <button
              className="btn btn-primary"
              onClick={() => {
                window.location.reload();
              }}
            >
              Load Orchevia again
            </button>
            {onClose && (
              <button className="btn" onClick={onClose}>
                Close
              </button>
            )}
          </div>
          <details className="problem-details">
            <summary>Details</summary>
            <code dir="ltr">{error}</code>
          </details>
        </Notice>
      </div>
    );
  }
}
