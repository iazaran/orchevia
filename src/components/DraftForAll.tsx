import type { Workflow } from '../lib/workflow';

/** What a draft sets for all of its steps: a copy of the project for each run,
 * and what every AI step reads first. */
export function DraftForAll({ draft }: { draft: Workflow }): React.JSX.Element | null {
  const rules = (draft.defaults?.aiRules ?? '').trim();
  const copy = draft.defaults?.worktree === true;
  if (rules === '' && !copy) return null;
  return (
    <section className="preview-section" aria-label="For all steps">
      <strong>For all steps</strong>
      {copy && (
        <p>
          Each run works in its own copy of the project when that is a Git repository, so
          your files stay as they are. What you did not commit is not in the copy.
          Orchevia removes it once Git has all of the work.
        </p>
      )}
      {rules !== '' && (
        <details className="preview-details">
          <summary>Rules that every AI step reads before its task</summary>
          <p dir="auto">{rules}</p>
        </details>
      )}
    </section>
  );
}
