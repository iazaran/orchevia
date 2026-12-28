import { useContext, useEffect } from 'react';
import { LeaveQuestions } from '../lib/windows';
import { confirmDialog } from './ConfirmDialog';

/** Ask before what somebody changed in a form is lost. */
export const askToLeave = (): Promise<boolean> =>
  confirmDialog({
    title: 'Leave this form?',
    message: 'What you changed in it is not saved yet.',
    confirmLabel: 'Leave',
    cancelLabel: 'Stay',
  });

/**
 * For a form in a `Modal`: while `changed` is true, a click outside, Escape and
 * the corner button ask first. The form's own Cancel button does not ask.
 */
export function useUnsaved(changed: boolean): void {
  const questions = useContext(LeaveQuestions);
  useEffect(() => {
    if (!changed || questions === null) return;
    const all = questions.current;
    all.add(askToLeave);
    return () => {
      all.delete(askToLeave);
    };
  }, [changed, questions]);
}
