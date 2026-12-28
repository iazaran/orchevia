import type { AppConnection } from '../lib/business-apps';
import { appsOfDraft, draftConnection } from '../lib/draft-connections';
import { andList } from '../lib/language';
import { stepName } from '../lib/run-report';
import type { Workflow, WorkflowNode } from '../lib/workflow';
import { ConnectionField } from './AppStepEditor';

const stepNames = (steps: readonly WorkflowNode[]): string =>
  andList(steps.map((step) => `“${stepName(step.id, step)}”`));

/** Which connection the steps of a draft use, once for each app (v1.3.0). */
export function DraftConnections({
  draft,
  base,
  connections,
  chosen,
  busy,
  reload,
  onChoose,
}: {
  draft: Workflow;
  /** The workflow that is changed. Its steps keep their connections. */
  base: Workflow | null;
  connections: AppConnection[];
  chosen: ReadonlyMap<string, string>;
  busy: boolean;
  reload: () => Promise<void>;
  onChoose: (app: string, connection: string) => void;
}): React.JSX.Element | null {
  const apps = appsOfDraft(draft, base);
  if (apps.length === 0) return null;
  return (
    <section className="preview-section" aria-label="Connections of this draft">
      <strong>Connections of this draft</strong>
      <p className="field-hint">
        Choose them now, or later in the steps. The AI that wrote the draft does not see
        them.
      </p>
      {apps.map(({ app, steps, deeds }) => (
        <fieldset key={app.id} className="draft-connection" disabled={busy}>
          <legend>{app.name}</legend>
          <span className="field-hint">
            {steps.length === 1
              ? `For the step ${stepNames(steps)}`
              : `For the steps ${stepNames(steps)}`}
          </span>
          <ConnectionField
            app={app}
            deeds={deeds}
            account={draftConnection(app, connections, chosen)}
            connections={connections}
            reload={reload}
            onChange={(connection) => onChoose(app.id, connection)}
          />
        </fieldset>
      ))}
    </section>
  );
}
