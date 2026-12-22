import { accessLevel, mayEdit } from '../lib/backend';
import { ACCESS_LEVELS } from '../lib/access';
import { Notice } from './Notice';

/** Settings that a browser without full control sees but cannot change. */
export function EditOnly({ children }: { children: React.ReactNode }): React.JSX.Element {
  if (mayEdit()) return <>{children}</>;
  return (
    <fieldset className="edit-only" disabled>
      {children}
    </fieldset>
  );
}

/** Tells the person in a paired browser why some buttons are not there. */
export function AccessNote(): React.JSX.Element | null {
  const level = ACCESS_LEVELS.find((item) => item.value === accessLevel());
  if (level === undefined || level.value === 'full') return null;
  return (
    <Notice inline className="access-note">
      <strong>{level.label}.</strong>{' '}
      {level.value === 'view'
        ? 'This browser shows everything here, but does not start or change anything.'
        : 'This browser starts, cancels and approves runs, but does not change workflows or settings.'}{' '}
      Give it more access on the computer, in Connected devices.
    </Notice>
  );
}
