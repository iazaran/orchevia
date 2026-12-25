import { useState } from 'react';
import { Notice } from './Notice';

/**
 * Validation that waits for the first Save. While a form is being filled in,
 * nothing complains about fields the user has not reached yet; the first
 * Save with a problem shows it next to the button and keeps it up to date
 * from then on. Save stays clickable so that first attempt can happen.
 */
export function useSubmitValidation(errors: readonly string[]): {
  /** The first problem, once a Save was attempted; otherwise null. */
  error: string | null;
  /** Run `save` when the form is valid; otherwise reveal the problem, and go to the
   * first answer that is missing in `form`. */
  attempt: (save: () => void, form?: Element | null) => void;
} {
  const [attempted, setAttempted] = useState(false);
  return {
    error: attempted ? (errors[0] ?? null) : null,
    attempt: (save, form) => {
      setAttempted(true);
      if (errors.length === 0) save();
      else goToMissing(form);
    },
  };
}

/** Goes to the first empty answer that `form` needs. In a long form it can be far from
 * the button that names it. */
export function goToMissing(form: Element | null | undefined): void {
  const asked = form?.querySelectorAll<HTMLInputElement>(
    '[aria-required="true"], [data-needs]',
  );
  const first = Array.from(asked ?? []).find((field) => {
    if (field.dataset.needs !== undefined) return true;
    return field.type === 'checkbox' ? !field.checked : field.value.trim() === '';
  });
  const needs = first?.dataset.needs;
  const missing = needs === undefined ? first : document.getElementById(needs);
  if (missing === undefined || missing === null) return;
  missing.focus({ preventScroll: true });
  (missing as Partial<Element>).scrollIntoView?.({ block: 'center' });
}

/** The revealed problem, shown in the form next to its Save button. */
export function FormError({ error }: { error: string | null }): React.JSX.Element | null {
  if (error === null) return null;
  return (
    <Notice inline variant="error" role="alert" style={{ marginBottom: 12 }}>
      {error}
    </Notice>
  );
}
