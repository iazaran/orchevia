import { useContext, useEffect } from 'react';
import { LeaveQuestions, type LeaveQuestion } from '../lib/windows';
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
 * the corner button ask first. The form's own Cancel button does not ask. A
 * question of its own is a constant, so that it is not asked anew on each render.
 */
export function useUnsaved(changed: boolean, ask: LeaveQuestion = askToLeave): void {
  const questions = useContext(LeaveQuestions);
  useEffect(() => {
    if (!changed || questions === null) return;
    const all = questions.current;
    all.add(ask);
    return () => {
      all.delete(ask);
    };
  }, [changed, questions, ask]);
}

/** The same for a window that has no component of its own for the form in it. */
export function Unsaved({
  changed,
  ask,
}: {
  changed: boolean;
  ask?: LeaveQuestion;
}): null {
  useUnsaved(changed, ask);
  return null;
}
