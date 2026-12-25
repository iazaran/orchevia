import { getBackend } from '../lib/backend';
import { matchingApps, type AppDiscovery } from '../lib/generation';
import { MCP_SETUP_GUIDE, TICKET_TOOLS } from '../lib/integrations';
import { stepName } from '../lib/run-report';
import type { WorkflowNode } from '../lib/workflow';
import { useAppStore } from '../store';

/** The same explicit account choice for draft review and template setup. */
export function StepAppPicker({
  node,
  discovery,
  busy,
  value,
  onChange,
  showStep = false,
}: {
  node: WorkflowNode;
  discovery: AppDiscovery;
  busy: boolean;
  value: string;
  onChange: (value: string) => void;
  showStep?: boolean;
}): React.JSX.Element {
  const servers = useAppStore((s) => s.mcpServers);
  const label = stepName(node.id, node);
  if (node.type === 'workflow')
    return (
      <div className="draft-binding">
        {showStep && <span className="field-label">{label}</span>}
        <small>Choose the workflow that it runs later, in the step.</small>
      </div>
    );
  if (node.type === 'mcp' && !node.config.mcpTool?.trim())
    return (
      <div className="draft-binding">
        {showStep && <span className="field-label">{label}</span>}
        <small>Choose the app and its tool later, in the step.</small>
      </div>
    );
  const apps = matchingApps(node, discovery, servers);
  return (
    <div className="draft-binding">
      <span className="field-label">{showStep ? label : 'Connected app'}</span>
      <select
        className="select"
        aria-label={`App for ${label}`}
        disabled={busy || !apps.length}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      >
        <option value="">
          {apps.length
            ? 'Choose an app or set up later'
            : showStep && !discovery.mcpSources?.length
              ? 'Check an app or set up later'
              : 'No matching app found'}
        </option>
        {apps.map((server) => (
          <option key={server.id} value={server.id}>
            {server.name} ·{' '}
            {discovery.mcpTools?.[server.id]
              ?.filter((t) =>
                node.type === 'ticket'
                  ? TICKET_TOOLS.some((tool) => tool === t)
                  : node.config.mcpTool === t,
              )
              .join(', ')}
          </option>
        ))}
      </select>
      {value !== '' && apps.length === 1 && (
        <small>The only checked app that offers this.</small>
      )}
      {!value && (
        <small>
          Before running, choose an app that offers{' '}
          {node.type === 'ticket'
            ? 'Jira or Shortcut ticket lookup'
            : node.config.mcpTool}
          . Add or check connections in Settings → Apps.{' '}
          <button
            type="button"
            className="btn btn-ghost btn-inline"
            onClick={() => {
              void getBackend()
                .openExternalUrl(MCP_SETUP_GUIDE)
                .catch(() => undefined);
            }}
          >
            Connection guide
          </button>
        </small>
      )}
    </div>
  );
}
