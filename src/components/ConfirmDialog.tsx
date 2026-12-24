import { useLayoutEffect, useRef, useState } from 'react';
import { Modal } from './Modal';
import { NameList } from './NameList';

export interface ConfirmOptions {
  title: string;
  message: string;
  /** Names that the message shortens, all of them. */
  names?: readonly string[];
  confirmLabel?: string;
  /** What the button that says no reads; Cancel unless given. */
  cancelLabel?: string;
  danger?: boolean;
}

type Pending = { opts: ConfirmOptions; resolve: (v: boolean) => void };

let requestHandler:
  ((opts: ConfirmOptions, resolve: (v: boolean) => void) => void) | null = null;

/**
 * In-app confirmation with a real title. When the host is not mounted yet
 * (e.g. a call during first render), it resolves `false` — cancelling the
 * action — instead of falling back to a native dialog. Orchevia never shows
 * `window.confirm`/`window.prompt`/`alert` anywhere.
 */
export function confirmDialog(opts: ConfirmOptions): Promise<boolean> {
  if (requestHandler === null) {
    console.warn(`confirmDialog without host, cancelling: ${opts.title}`);
    return Promise.resolve(false);
  }
  return new Promise((resolve) => {
    requestHandler?.(opts, resolve);
  });
}

export function ConfirmHost(): React.JSX.Element | null {
  const [pending, setPending] = useState<Pending | null>(null);
  const current = useRef<Pending | null>(null);

  // The first visible view can request confirmation before passive effects run.
  useLayoutEffect(() => {
    requestHandler = (opts, resolve) => {
      // A newer question replaces an open one, which counts as cancelled so
      // its caller does not wait forever.
      current.current?.resolve(false);
      current.current = { opts, resolve };
      setPending(current.current);
    };
    return () => {
      requestHandler = null;
      current.current?.resolve(false);
      current.current = null;
    };
  }, []);

  if (pending === null) return null;
  const close = (v: boolean): void => {
    pending.resolve(v);
    current.current = null;
    setPending(null);
  };
  const { opts } = pending;
  return (
    <Modal
      label={opts.title}
      role="alertdialog"
      onBackdrop={() => {
        close(false);
      }}
      maxWidth={480}
    >
      <h3 className="modal-title" title={opts.title}>
        {opts.title}
      </h3>
      <div className="modal-body">
        <p className="field-hint">{opts.message}</p>
        <NameList names={opts.names ?? []} />
      </div>
      <div className="modal-footer">
        <button className="btn" onClick={() => close(false)}>
          {opts.cancelLabel ?? 'Cancel'}
        </button>
        <button
          className={opts.danger === true ? 'btn btn-danger' : 'btn btn-primary'}
          onClick={() => close(true)}
          autoFocus
        >
          {opts.confirmLabel ?? 'Confirm'}
        </button>
      </div>
    </Modal>
  );
}
