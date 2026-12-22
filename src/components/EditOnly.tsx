import { useState } from 'react';
import { accessLevel, mayEdit } from '../lib/backend';
import { ACCESS_LEVELS } from '../lib/access';
import { readLocal, writeLocal } from '../lib/storage';
import { Notice } from './Notice';

const READ = 'orchevia.access-note.v1';

/** Settings that a browser without full control sees but cannot change. */
export function EditOnly({ children }: { children: React.ReactNode }): React.JSX.Element {
  if (mayEdit()) return <>{children}</>;
  return (
    <fieldset className="edit-only" disabled>
      {children}
    </fieldset>
  );
}

/**
 * Tells the person in a paired browser why some buttons are not there. It takes
 * much of a phone, so it can be closed. Settings keeps it, and so does a new level.
 */
export function AccessNote({ keep }: { keep: boolean }): React.JSX.Element | null {
  const [read, setRead] = useState(() => readLocal(READ));
  const level = ACCESS_LEVELS.find((item) => item.value === accessLevel());
  if (level === undefined || level.value === 'full') return null;
  if (!keep && read === level.value) return null;
  const close = (): void => {
    writeLocal(READ, level.value);
    setRead(level.value);
  };
  return (
    <Notice
      inline
      className="access-note"
      dismissLabel="Close the note about access"
      {...(keep ? {} : { onDismiss: close })}
    >
      <strong>{level.label}.</strong>{' '}
      {level.value === 'view'
        ? 'This browser shows everything here, but does not start or change anything.'
        : 'This browser starts, cancels and approves runs, but does not change workflows or settings.'}{' '}
      Give it more access on the computer, in Connected devices.
    </Notice>
  );
}
