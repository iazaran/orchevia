// Where a template gets its list from: a table file, or a business app
// (v1.3.0). Shown in the setup of a template that offers apps.
import { useId } from 'react';
import { businessApp } from '../lib/business-apps';
import type { WorkflowTemplate } from '../lib/generation';
import type { ChosenSource, TemplateSource } from '../lib/template-source';
import { ConnectionField } from './AppStepEditor';
import { useAppConnections } from './useAppConnections';

/** The list of the app needs a connection before the workflow is made. */
export const sourceMissing = (source: ChosenSource | null): boolean =>
  source !== null && source.account.trim() === '';

function AppConnectionOf({
  from,
  chosen,
  onChange,
}: {
  from: TemplateSource;
  chosen: ChosenSource;
  onChange: (chosen: ChosenSource) => void;
}): React.JSX.Element | null {
  const { connections, reload } = useAppConnections();
  const action = from.nodes.find((node) => node.config.appAction)?.config.appAction;
  const app = businessApp(from.app);
  const deed = app?.actions.find((one) => one.id === action?.action);
  if (app === undefined || deed === undefined || connections === null) return null;
  return (
    <ConnectionField
      app={app}
      deeds={[deed]}
      account={chosen.account}
      connections={connections}
      reload={reload}
      required
      onChange={(account) => onChange({ app: from.app, account })}
    />
  );
}

export function TemplateSourceField({
  template,
  source,
  onChange,
}: {
  template: WorkflowTemplate;
  source: ChosenSource | null;
  onChange: (source: ChosenSource | null) => void;
}): React.JSX.Element | null {
  const id = useId();
  const sources = template.sources ?? [];
  const from = sources.find((one) => one.app === source?.app);
  if (sources.length === 0) return null;
  return (
    <>
      <div className="field">
        <label className="field-label" htmlFor={id}>
          Where are your invoices?
        </label>
        <select
          id={id}
          className="input"
          value={source?.app ?? ''}
          aria-describedby={`${id}-help`}
          onChange={(e) =>
            onChange(e.target.value === '' ? null : { app: e.target.value, account: '' })
          }
        >
          <option value="">A table file</option>
          {sources.map(({ app }) => (
            <option key={app} value={app}>
              {businessApp(app)?.name ?? app}
            </option>
          ))}
        </select>
        <span className="field-hint" id={`${id}-help`}>
          {source === null
            ? 'A CSV file. Spreadsheets and most programs for invoices can save one.'
            : 'Orchevia only reads the unpaid invoices there. It changes nothing in the app.'}
        </span>
      </div>
      {source !== null && from !== undefined && (
        <AppConnectionOf
          key={source.app}
          from={from}
          chosen={source}
          onChange={onChange}
        />
      )}
    </>
  );
}
