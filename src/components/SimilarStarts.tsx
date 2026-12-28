import { useMemo } from 'react';
import { choiceTitle, findAppChoices } from '../lib/app-choices';
import { startWithAction } from '../lib/app-start';
import { mayEdit } from '../lib/backend';
import { shown } from '../lib/language';
import { similarStarts } from '../lib/similar';
import { useAppStore } from '../store';
import { BrandIcon } from './BrandIcon';
import { useAppConnections } from './useAppConnections';

/** How many ready actions show beside a task. */
const FEW = 3;

/** Ready actions of business apps that fit the task. Each makes a workflow. */
export function FittingActions({ goal }: { goal: string }): React.JSX.Element | null {
  const { connections } = useAppConnections();
  const choices = useMemo(() => {
    if (!mayEdit()) return [];
    const found = findAppChoices(goal, connections ?? []);
    return found.choices
      .filter(({ weak }) => weak !== true || found.named.length > 0)
      .slice(0, FEW);
  }, [goal, connections]);
  if (choices.length === 0) return null;
  return (
    <div className="similar-starts" role="group" aria-label="Ready actions without AI">
      <span className="field-hint">Ready without AI:</span>
      {choices.map((choice) => (
        <button
          key={choice.id}
          type="button"
          className="filter-chip"
          title="Makes a workflow with this step and opens it. Nothing runs yet"
          onClick={() => void startWithAction(choice)}
        >
          <BrandIcon kind="mcp" id={choice.app.id} name={choice.app.name} size={16} />
          {choiceTitle(choice)}
        </button>
      ))}
    </div>
  );
}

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
