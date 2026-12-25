import { useMemo } from 'react';
import { shown } from '../lib/language';
import { similarStarts } from '../lib/similar';
import { useAppStore } from '../store';

/** What is already there for this goal, before an AI drafts something new. */
export function SimilarStarts({
  goal,
  onOpenWorkflow,
}: {
  goal: string;
  onOpenWorkflow: (id: string) => void;
}): React.JSX.Element | null {
  const workflows = useAppStore((s) => s.workflows);
  const builtin = useAppStore((s) => s.builtinTemplates);
  const own = useAppStore((s) => s.userTemplates);
  const setTemplateQuery = useAppStore((s) => s.setTemplateQuery);
  const setTemplateDomain = useAppStore((s) => s.setTemplateDomain);
  const setView = useAppStore((s) => s.setView);
  const starts = useMemo(
    () => similarStarts(goal, workflows, [...own, ...builtin]),
    [goal, workflows, own, builtin],
  );
  if (starts.length === 0) return null;
  return (
    <div className="similar-starts">
      <span className="field-hint">Already there:</span>
      {starts.map(({ kind, id, name }) => (
        <button
          key={`${kind}-${id}`}
          type="button"
          className="filter-chip"
          onClick={() => {
            if (kind === 'workflow') onOpenWorkflow(id);
            else {
              setTemplateDomain('all');
              setTemplateQuery(name);
              setView('templates');
            }
          }}
        >
          {kind === 'workflow' ? 'Open' : 'Template'}:{' '}
          {kind === 'workflow' ? name : shown(name)}
        </button>
      ))}
    </div>
  );
}
